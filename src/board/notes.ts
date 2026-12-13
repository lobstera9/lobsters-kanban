import { App, Modal, Notice, Setting, TFile, moment, normalizePath } from 'obsidian';
import {
	countTickets,
	findTicket,
	firstDoneSectionIndex,
	insertTicket,
	isDoneSection,
	moveTicketTo,
	newBoardText,
	readFrontmatterValue,
	removeTicketAt,
	replaceTicketText,
	setSectionDone,
	ticketsOf,
} from './parser';
import {
	CHILD_VALUE,
	PARENT_KEY,
	ROOT_KEY,
	ROOT_VALUE,
	isChildNote,
	isRootNote,
	linkTo,
	parentLinkpath,
	readBoard,
	readNoteText,
	resolveTicket,
} from './resolve';
import type { Board, BoardRef, KanbanServices, TicketAddress } from './types';

const BOARD_HEADING_LINE = '# Board';
/** Frontmatter keys the plugin writes on child notes. */
const STATUS_KEY = 'status';
const COMPLETED_KEY = 'completed';
/** The open section a card left when it entered a done section; where it reopens to. */
export const DONE_FROM_KEY = 'done-from';
const DEFAULT_SECTIONS: readonly string[] = ['Todo', 'Doing', 'Done'];
const DEFAULT_DONE_SECTIONS: readonly string[] = ['Done'];
const DATE_FORMAT = 'YYYY-MM-DD';
const INDEX_WAIT_MS = 2000;
const FORBIDDEN_TITLE_CHARS = /[\\/:*?"<>|#^[\]]/g;
const UNTITLED_BOARD = 'Untitled board';
const STALE_BOARD_MESSAGE = 'The board changed. Try again.';
const NOT_A_BOARD_MESSAGE = 'This note is not a board.';
const DELETE_FAILED_MESSAGE = 'Could not delete the board. See the console for details.';

/** Today's date as written in `created` and `completed`. */
function today(): string {
	return moment().format(DATE_FORMAT);
}

/** Removes characters that aren't allowed in note names or links. */
export function sanitizeTitle(raw: string): string {
	return raw.replace(FORBIDDEN_TITLE_CHARS, ' ').replace(/\s+/g, ' ').trim();
}

function availablePath(app: App, folderPath: string, title: string): string {
	const prefix = folderPath && folderPath !== '/' ? `${folderPath}/` : '';
	let candidate = normalizePath(`${prefix}${title}.md`);
	for (let number = 1; app.vault.getAbstractFileByPath(candidate); number++) {
		candidate = normalizePath(`${prefix}${title} ${number}.md`);
	}
	return candidate;
}

function childNoteText(parentLink: string, status: string, completed: string): string {
	return [
		'---',
		`${ROOT_KEY}: ${CHILD_VALUE}`,
		`${PARENT_KEY}: "${parentLink}"`,
		`status: ${status}`,
		`created: ${today()}`,
		`completed: ${completed}`,
		'---',
		'',
		boardSectionText(),
	].join('\n');
}

/** The `# Board` heading and a default board, as it appears at the end of a child note. */
function boardSectionText(): string {
	return [BOARD_HEADING_LINE, newBoardText(DEFAULT_SECTIONS, DEFAULT_DONE_SECTIONS), ''].join('\n');
}

function rootNoteText(): string {
	return ['---', `${ROOT_KEY}: ${ROOT_VALUE}`, '---', newBoardText(DEFAULT_SECTIONS, DEFAULT_DONE_SECTIONS), ''].join(
		'\n',
	);
}

/** Resolves once Obsidian has indexed the file, or after a short timeout. */
function waitForIndexed(app: App, file: TFile): Promise<void> {
	return new Promise((resolve) => {
		const ref = app.metadataCache.on('changed', (changed) => {
			if (changed.path === file.path) finish();
		});
		const timer = window.setTimeout(finish, INDEX_WAIT_MS);
		function finish(): void {
			window.clearTimeout(timer);
			app.metadataCache.offref(ref);
			resolve();
		}
	});
}

/** Creates a child board note next to its parent and waits until it is indexed. */
async function createChildNote(app: App, parent: TFile, title: string, board: Board, sectionIndex: number): Promise<TFile> {
	const status = board.sections[sectionIndex]?.name ?? '';
	const completed = isDoneSection(board, sectionIndex) ? today() : '';
	const path = availablePath(app, parent.parent?.path ?? '', title);
	const file = await app.vault.create(path, childNoteText(linkTo(app, parent, path), status, completed));
	await waitForIndexed(app, file);
	return file;
}

/** Appends a default `# Board` to a child note that has none. */
export async function addBoardSection(services: KanbanServices, file: TFile): Promise<void> {
	await services.writer.enqueue(file, () =>
		services.app.vault.process(file, (raw) => {
			const ending = raw.includes('\r\n') ? '\r\n' : '\n';
			const separator = raw.length === 0 || raw.endsWith('\n') ? '' : ending;
			return `${raw}${separator}${ending}${boardSectionText().replace(/\n/g, ending)}`;
		}),
	);
}

/** Creates a root board note and returns it. */
export async function createRootNote(app: App, title: string): Promise<TFile> {
	const folder = app.fileManager.getNewFileParent(app.workspace.getActiveFile()?.path ?? '');
	const name = sanitizeTitle(title) || UNTITLED_BOARD;
	const file = await app.vault.create(availablePath(app, folder.path, name), rootNoteText());
	await waitForIndexed(app, file);
	return file;
}

async function currentBoard(services: KanbanServices, ref: BoardRef): Promise<Board> {
	const loaded = await readBoard(services.app, ref.file);
	if (!loaded) throw new Error(`No board found in ${ref.file.path}`);
	return loaded.board;
}

/** Adds a board ticket: creates its note first, then writes the link line. */
export async function addBoardTicket(
	services: KanbanServices,
	ref: BoardRef,
	sectionIndex: number,
	rawTitle: string,
): Promise<void> {
	const title = sanitizeTitle(rawTitle);
	if (!title) {
		new Notice('Enter a title for the ticket.');
		return;
	}
	const board = await currentBoard(services, ref);
	const note = await createChildNote(services.app, ref.file, title, board, sectionIndex);
	const text = linkTo(services.app, note, ref.file.path);
	await services.writer.updateBoard(ref, (latest) => insertTicket(latest, sectionIndex, null, { text, continuation: [] }));
}

/** Adds a plain text ticket. */
export async function addTextTicket(
	services: KanbanServices,
	ref: BoardRef,
	sectionIndex: number,
	rawText: string,
): Promise<void> {
	const text = rawText.trim();
	if (!text) return;
	await services.writer.updateBoard(ref, (board) => insertTicket(board, sectionIndex, null, { text, continuation: [] }));
}

/**
 * Adds a ticket that links to any file in the vault. A picked child note
 * that has no parent is adopted: it gets this board as its parent first.
 */
export async function addLinkTicket(
	services: KanbanServices,
	ref: BoardRef,
	sectionIndex: number,
	target: TFile,
): Promise<void> {
	const { app } = services;
	const adoptable =
		target.path !== ref.file.path && isChildNote(app, target) && parentLinkpath(app, target) === null;
	if (adoptable) {
		const indexed = waitForIndexed(app, target);
		const parentLink = linkTo(app, ref.file, target.path);
		await services.writer.updateFrontmatter(target, (frontmatter) => {
			frontmatter[PARENT_KEY] = parentLink;
		});
		await indexed;
	}
	const text = linkTo(app, target, ref.file.path);
	await services.writer.updateBoard(ref, (board) => insertTicket(board, sectionIndex, null, { text, continuation: [] }));
}

/** Turns a text ticket into a board ticket with its own note. */
export async function convertToBoard(services: KanbanServices, ref: BoardRef, address: TicketAddress): Promise<void> {
	const title = sanitizeTitle(address.text);
	if (!title) {
		new Notice('This ticket has no text to use as a title.');
		return;
	}
	const board = await currentBoard(services, ref);
	if (!findTicket(board, address)) {
		new Notice(STALE_BOARD_MESSAGE);
		return;
	}
	const note = await createChildNote(services.app, ref.file, title, board, address.sectionIndex);
	const text = linkTo(services.app, note, ref.file.path);
	const changed = await services.writer.updateBoard(ref, (latest) => replaceTicketText(latest, address, text));
	if (!changed) new Notice(STALE_BOARD_MESSAGE);
}

/** Removes a ticket from the board. A board ticket's note is kept and loses its board properties. */
export async function removeTicket(services: KanbanServices, ref: BoardRef, address: TicketAddress): Promise<void> {
	const resolved = resolveTicket(services.app, ref.file, address.text);
	const changed = await services.writer.updateBoard(ref, (board) => removeTicketAt(board, address)?.board ?? null);
	if (!changed) {
		new Notice(STALE_BOARD_MESSAGE);
		return;
	}
	if (resolved.kind === 'board') {
		await services.writer.updateFrontmatter(resolved.target, (frontmatter) => {
			for (const key of [PARENT_KEY, STATUS_KEY, COMPLETED_KEY, DONE_FROM_KEY]) delete frontmatter[key];
		});
	}
}

/** Where a card was and where it went, by section name and done state. */
export interface CardMove {
	readonly fromName: string;
	readonly fromDone: boolean;
	readonly toName: string;
	readonly toDone: boolean;
}

function keepOrToday(value: unknown): unknown {
	return value === null || value === undefined || value === '' ? today() : value;
}

/**
 * Writes `status`, `completed` and `done-from` on a child note after its card
 * moved. Entering a done section from an open one records `done-from`;
 * moving between done sections keeps it; leaving done deletes both keys.
 */
export async function writeMoveMeta(services: KanbanServices, child: TFile, move: CardMove): Promise<void> {
	await services.writer.updateFrontmatter(child, (frontmatter) => {
		frontmatter[STATUS_KEY] = move.toName;
		if (!move.toDone) {
			delete frontmatter[COMPLETED_KEY];
			delete frontmatter[DONE_FROM_KEY];
			return;
		}
		frontmatter[COMPLETED_KEY] = keepOrToday(frontmatter[COMPLETED_KEY]);
		if (!move.fromDone) frontmatter[DONE_FROM_KEY] = move.fromName;
	});
}

/** Writes the move properties for a ticket line, when it is a board ticket. */
async function syncTicketMove(services: KanbanServices, boardFile: TFile, ticketText: string, move: CardMove): Promise<void> {
	const resolved = resolveTicket(services.app, boardFile, ticketText);
	if (resolved.kind === 'board') await writeMoveMeta(services, resolved.target, move);
}

/**
 * Writes `status` and `completed` for a board ticket whose section changed in
 * place (done toggle or rename). Leaving done also deletes `done-from`.
 */
async function syncSectionMeta(
	services: KanbanServices,
	boardFile: TFile,
	ticketText: string,
	sectionName: string,
	isDone: boolean,
): Promise<void> {
	const resolved = resolveTicket(services.app, boardFile, ticketText);
	if (resolved.kind !== 'board') return;
	await services.writer.updateFrontmatter(resolved.target, (frontmatter) => {
		frontmatter[STATUS_KEY] = sectionName;
		if (isDone) {
			frontmatter[COMPLETED_KEY] = keepOrToday(frontmatter[COMPLETED_KEY]);
			return;
		}
		delete frontmatter[COMPLETED_KEY];
		delete frontmatter[DONE_FROM_KEY];
	});
}

/** Moves a ticket and updates the moved note's status, dates and `done-from`. */
export async function moveTicket(
	services: KanbanServices,
	ref: BoardRef,
	from: TicketAddress,
	toSectionIndex: number,
	toIndex: number | null,
): Promise<void> {
	const result: { move: CardMove | null } = { move: null };
	const changed = await services.writer.updateBoard(ref, (board) => {
		const next = moveTicketTo(board, from, toSectionIndex, toIndex);
		const fromSection = board.sections[from.sectionIndex];
		const toSection = next?.sections[toSectionIndex];
		if (next && fromSection && toSection) {
			result.move = {
				fromName: fromSection.name,
				fromDone: isDoneSection(board, from.sectionIndex),
				toName: toSection.name,
				toDone: isDoneSection(next, toSectionIndex),
			};
		}
		return next;
	});
	if (!changed) {
		new Notice(STALE_BOARD_MESSAGE);
		return;
	}
	if (result.move) await syncTicketMove(services, ref.file, from.text, result.move);
}

/** Moves a ticket to the board's leftmost done section. */
export async function moveToFirstDone(services: KanbanServices, ref: BoardRef, from: TicketAddress): Promise<void> {
	const board = await currentBoard(services, ref);
	const doneIndex = firstDoneSectionIndex(board);
	if (doneIndex === -1) {
		new Notice('This board has no done section.');
		return;
	}
	await moveTicket(services, ref, from, doneIndex, null);
}

/** Marks or unmarks a section as done and updates `completed` on its board tickets. */
export async function toggleSectionDone(
	services: KanbanServices,
	ref: BoardRef,
	sectionIndex: number,
	done: boolean,
): Promise<void> {
	const result: { board: Board | null } = { board: null };
	await services.writer.updateBoard(ref, (board) => {
		result.board = setSectionDone(board, sectionIndex, done);
		return result.board;
	});
	const section = result.board?.sections[sectionIndex];
	if (!section) return;
	for (const ticket of ticketsOf(section)) {
		await syncSectionMeta(services, ref.file, ticket.text, section.name, done);
	}
}

/**
 * After a section rename: updates `status` on the section's board tickets,
 * and points every child of this board whose `done-from` named the old
 * section at the new name.
 */
export async function syncSectionStatus(
	services: KanbanServices,
	ref: BoardRef,
	sectionIndex: number,
	oldName: string,
): Promise<void> {
	const board = await currentBoard(services, ref);
	const section = board.sections[sectionIndex];
	if (!section) return;
	const done = isDoneSection(board, sectionIndex);
	for (const ticket of ticketsOf(section)) {
		await syncSectionMeta(services, ref.file, ticket.text, section.name, done);
	}
	for (const other of board.sections) {
		for (const ticket of ticketsOf(other)) {
			await renameDoneFrom(services, ref.file, ticket.text, oldName, section.name);
		}
	}
}

async function renameDoneFrom(
	services: KanbanServices,
	boardFile: TFile,
	ticketText: string,
	oldName: string,
	newName: string,
): Promise<void> {
	const resolved = resolveTicket(services.app, boardFile, ticketText);
	if (resolved.kind !== 'board') return;
	const current = readFrontmatterValue(await readNoteText(services.app, resolved.target), DONE_FROM_KEY);
	if (current !== oldName) return;
	await services.writer.updateFrontmatter(resolved.target, (frontmatter) => {
		frontmatter[DONE_FROM_KEY] = newName;
	});
}

/** Number of tickets on a root board, read fresh. Null when the note isn't a root board. */
async function rootTicketCount(app: App, file: TFile): Promise<number | null> {
	if (!isRootNote(app, file)) return null;
	const loaded = await readBoard(app, file);
	return loaded ? countTickets(loaded.board) : null;
}

/** Why a board can't be deleted, or null when it can (a root board with no tickets). */
function deleteBlockedReason(ticketCount: number | null): string | null {
	if (ticketCount === null) return NOT_A_BOARD_MESSAGE;
	if (ticketCount === 0) return null;
	return `Remove its ${ticketCount} ${ticketCount === 1 ? 'ticket' : 'tickets'} first.`;
}

/**
 * Deletes a root board after the user confirms, but only while it has no tickets.
 * A board with tickets is never deleted; a Notice says why instead.
 */
export async function deleteEmptyBoard(services: KanbanServices, file: TFile): Promise<void> {
	await reportingDeleteErrors(async () => {
		const blocked = deleteBlockedReason(await rootTicketCount(services.app, file));
		if (blocked) {
			new Notice(blocked);
			return;
		}
		const message = `Delete the board “${file.basename}”? It has no tickets.`;
		new ConfirmModal(services.app, 'Delete board', message, 'Delete', (confirmed) => {
			if (confirmed) void trashIfStillEmpty(services, file);
		}).open();
	});
}

/**
 * Runs in the note's write queue, so pending writes land first, and counts again:
 * a ticket may have been added while the confirm modal was open.
 */
async function trashIfStillEmpty(services: KanbanServices, file: TFile): Promise<void> {
	await reportingDeleteErrors(() =>
		services.writer.enqueue(file, async () => {
			const blocked = deleteBlockedReason(await rootTicketCount(services.app, file));
			if (blocked) {
				new Notice(blocked);
				return;
			}
			await services.app.fileManager.trashFile(file);
		}),
	);
}

/** Runs a step of the delete flow; a failure is logged and shown as a Notice instead of escaping. */
async function reportingDeleteErrors(step: () => Promise<void>): Promise<void> {
	try {
		await step();
	} catch (error) {
		console.error('Lobsters Kanban: could not delete the board', error);
		new Notice(DELETE_FAILED_MESSAGE);
	}
}

/** Asks the user to confirm a destructive action. Calls back with false when cancelled. */
export class ConfirmModal extends Modal {
	private confirmed = false;

	constructor(
		app: App,
		private readonly heading: string,
		private readonly message: string,
		private readonly actionLabel: string,
		private readonly onDone: (confirmed: boolean) => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.setTitle(this.heading);
		this.contentEl.createEl('p', { text: this.message });
		new Setting(this.contentEl)
			.addButton((button) => button.setButtonText('Cancel').onClick(() => this.close()))
			.addButton((button) =>
				button
					.setButtonText(this.actionLabel)
					.setWarning()
					.onClick(() => {
						this.confirmed = true;
						this.close();
					}),
			);
	}

	onClose(): void {
		this.contentEl.empty();
		this.onDone(this.confirmed);
	}
}

/** Asks for a single line of text. Resolves to null when cancelled. */
export class TextPromptModal extends Modal {
	private value = '';
	private submitted = false;

	constructor(
		app: App,
		private readonly heading: string,
		private readonly actionLabel: string,
		private readonly onDone: (value: string | null) => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.setTitle(this.heading);
		new Setting(this.contentEl).setName('Title').addText((text) => {
			text.onChange((value) => {
				this.value = value;
			});
			text.inputEl.addEventListener('keydown', (event) => {
				if (event.key === 'Enter') this.submit();
			});
			window.setTimeout(() => text.inputEl.focus(), 0);
		});
		new Setting(this.contentEl).addButton((button) =>
			button
				.setButtonText(this.actionLabel)
				.setCta()
				.onClick(() => this.submit()),
		);
	}

	private submit(): void {
		if (!this.value.trim()) return;
		this.submitted = true;
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
		this.onDone(this.submitted ? this.value.trim() : null);
	}
}
