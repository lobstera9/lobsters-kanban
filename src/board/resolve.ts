import { App, Editor, MarkdownView, TFile, parseLinktext } from 'obsidian';
import { extractLinkpath, isDoneSection, normalizeLineEndings, parseBoard, sliceBoard, ticketsOf } from './parser';
import type { CountedTicket, TicketSource } from './progress';
import type { Board, BoardLocator, BoardRef, ResolvedTicket } from './types';

/** Frontmatter key that marks a board note, root or child. */
export const ROOT_KEY = 'kanban-board';
/** Value of {@link ROOT_KEY} for root boards. */
export const ROOT_VALUE = 'root';
/** Value of {@link ROOT_KEY} for child notes. */
export const CHILD_VALUE = 'child';
/** Frontmatter key that links a child note to the board it belongs to. */
export const PARENT_KEY = 'parent';

const MARKDOWN_EXTENSION = 'md';
const WIKILINK = /^\[\[([^\]]+)\]\]$/;

function frontmatterOf(app: App, file: TFile): Record<string, unknown> | undefined {
	return app.metadataCache.getFileCache(file)?.frontmatter;
}

/** True when the note is a root board. */
export function isRootNote(app: App, file: TFile): boolean {
	return frontmatterOf(app, file)?.[ROOT_KEY] === ROOT_VALUE;
}

/** True when the note is a child board note. */
export function isChildNote(app: App, file: TFile): boolean {
	return frontmatterOf(app, file)?.[ROOT_KEY] === CHILD_VALUE;
}

/** What kind of note a file is. `unindexed` means Obsidian hasn't read it yet. */
export type NoteKind = 'root' | 'child' | 'plain' | 'unindexed';

/** Works out the kind of a note from its frontmatter. */
export function noteKind(app: App, file: TFile): NoteKind {
	if (file.extension !== MARKDOWN_EXTENSION) return 'plain';
	if (!app.metadataCache.getFileCache(file)) return 'unindexed';
	if (isRootNote(app, file)) return 'root';
	return isChildNote(app, file) ? 'child' : 'plain';
}

/** The link path written in a note's `parent` property, or null. */
export function parentLinkpath(app: App, file: TFile): string | null {
	const raw = frontmatterOf(app, file)?.[PARENT_KEY];
	if (typeof raw !== 'string' || !raw.trim()) return null;
	const inner = WIKILINK.exec(raw.trim())?.[1] ?? raw.trim();
	const target = inner.split('|')[0] ?? '';
	const path = parseLinktext(target).path.trim();
	return path || null;
}

/** The note a child note belongs to, or null when it has none. */
export function resolveParent(app: App, file: TFile): TFile | null {
	const linkpath = parentLinkpath(app, file);
	if (linkpath === null) return null;
	return app.metadataCache.getFirstLinkpathDest(linkpath, file.path);
}

/** True for root boards and child board notes. */
export function isBoardNote(app: App, file: TFile): boolean {
	return isRootNote(app, file) || isChildNote(app, file);
}

/** The `[[link]]` that points from a note to a file. */
export function linkTo(app: App, target: TFile, sourcePath: string): string {
	return `[[${app.metadataCache.fileToLinktext(target, sourcePath, true)}]]`;
}

/**
 * Works out what a ticket line is. A link to a child note of this board is a
 * board ticket; a link to a child of another note is owned elsewhere; any
 * other link, including a child with no parent, is a link ticket.
 */
export function resolveTicket(app: App, boardFile: TFile, text: string): ResolvedTicket {
	const linkpath = extractLinkpath(text);
	if (linkpath === null) return { kind: 'text' };
	const target = app.metadataCache.getFirstLinkpathDest(linkpath, boardFile.path);
	if (!target || target.extension !== MARKDOWN_EXTENSION || !isChildNote(app, target)) {
		return { kind: 'link', target, linkpath };
	}
	const owner = resolveParent(app, target);
	if (!owner) return { kind: 'link', target, linkpath };
	if (owner.path === boardFile.path) return { kind: 'board', target };
	return { kind: 'owned', target, owner };
}

/** The editor of a note open in source or live preview mode, if any. */
export function findOpenEditor(app: App, file: TFile): Editor | null {
	for (const leaf of app.workspace.getLeavesOfType('markdown')) {
		const view = leaf.view;
		if (view instanceof MarkdownView && view.file?.path === file.path && view.getMode() === 'source') {
			return view.editor;
		}
	}
	return null;
}

/** The latest text of a note, with `\n` line endings: the open editor's text, or the cached file. */
export async function readNoteText(app: App, file: TFile): Promise<string> {
	const raw = findOpenEditor(app, file)?.getValue() ?? (await app.vault.cachedRead(file));
	return normalizeLineEndings(raw).text;
}

/** Where a note keeps its board, or null for notes that aren't boards. */
export function locatorFor(app: App, file: TFile): BoardLocator | null {
	if (isRootNote(app, file)) return { kind: 'root' };
	return isChildNote(app, file) ? { kind: 'child' } : null;
}

/** A board read from a note. */
export interface LoadedBoard {
	readonly ref: BoardRef;
	readonly board: Board;
}

/** Reads and parses the board of a note, or null when it has none. */
export async function readBoard(app: App, file: TFile): Promise<LoadedBoard | null> {
	const locator = locatorFor(app, file);
	if (!locator) return null;
	const slice = sliceBoard(await readNoteText(app, file), locator);
	if (!slice) return null;
	return { ref: { file, locator }, board: parseBoard(slice.text) };
}

/** The tickets of a board that count toward progress (owned-elsewhere cards are left out). */
export function countedTickets(app: App, file: TFile, board: Board): CountedTicket[] {
	const counted: CountedTicket[] = [];
	board.sections.forEach((section, sectionIndex) => {
		const done = isDoneSection(board, sectionIndex);
		for (const ticket of ticketsOf(section)) {
			const resolved = resolveTicket(app, file, ticket.text);
			if (resolved.kind === 'owned') continue;
			counted.push({ done, childKey: resolved.kind === 'board' ? resolved.target.path : null });
		}
	});
	return counted;
}

/** A {@link TicketSource} that reads boards from the vault, keyed by file path. */
export function vaultTicketSource(app: App): TicketSource {
	return async (path) => {
		const file = app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return null;
		const loaded = await readBoard(app, file);
		return loaded ? countedTickets(app, file, loaded.board) : null;
	};
}
