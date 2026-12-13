import { TFile } from 'obsidian';
import { CardMove, DONE_FROM_KEY, writeMoveMeta } from './notes';
import { isDoneSection, moveTicketTo, parseBoard, readFrontmatterValue, sliceBoard, ticketsOf } from './parser';
import { ChildCompletion, isFullyDone, planCompletionMove } from './progress';
import { PARENT_KEY, countedTickets, isChildNote, locatorFor, readNoteText, resolveParent, resolveTicket } from './resolve';
import type { Board, KanbanServices, TicketAddress } from './types';

/** Cascades deeper than this stop, in case parents were linked into a loop by hand. */
const MAX_CASCADE_DEPTH = 20;

/** What the tracker remembers about a child board between checks. */
interface ChildMemory {
	/** Hash of the `# Board` text, or null when the note has no board. */
	readonly hash: number | null;
	readonly fullyDone: boolean;
}

/** A child board as read fresh from its note. */
interface ChildSnapshot extends ChildMemory {
	readonly hasTickets: boolean;
	readonly doneFrom: string | null;
	/** The note's text names a parent, whether or not Obsidian can resolve it yet. */
	readonly namesParent: boolean;
}

const UNSEEN: ChildMemory = { hash: null, fullyDone: false };

function hashText(text: string): number {
	let hash = 5381;
	for (let index = 0; index < text.length; index++) {
		hash = ((hash << 5) + hash + text.charCodeAt(index)) | 0;
	}
	return hash;
}

/** Finds the parent board's ticket for a child note, in any section. */
function findTicketFor(services: KanbanServices, parent: TFile, board: Board, child: TFile): TicketAddress | null {
	for (let sectionIndex = 0; sectionIndex < board.sections.length; sectionIndex++) {
		const section = board.sections[sectionIndex];
		if (!section) continue;
		const tickets = ticketsOf(section);
		for (let ticketIndex = 0; ticketIndex < tickets.length; ticketIndex++) {
			const text = tickets[ticketIndex]?.text ?? '';
			const resolved = resolveTicket(services.app, parent, text);
			if (resolved.kind === 'board' && resolved.target.path === child.path) return { sectionIndex, ticketIndex, text };
		}
	}
	return null;
}

/**
 * Keeps board cards in step with their child boards, both ways. Every check
 * runs in one plugin-wide queue and reads the child fresh. Nothing happens
 * unless the child's `# Board` text changed since it was last seen, so typing
 * in a note, frontmatter writes and repeated events never move a card.
 */
export class CompletionTracker {
	private readonly memory = new Map<string, ChildMemory>();
	private readonly pendingDepth = new Map<string, number>();
	private queue: Promise<void> = Promise.resolve();
	private seeded = false;

	constructor(private readonly services: KanbanServices) {}

	/** Reads every child note once, so the first check after startup knows the earlier state. */
	seed(): void {
		this.enqueue(async () => {
			for (const file of this.services.app.vault.getMarkdownFiles()) {
				if (!isChildNote(this.services.app, file)) continue;
				const snapshot = await this.readSnapshot(file);
				this.memory.set(file.path, { hash: snapshot.hash, fullyDone: snapshot.fullyDone });
			}
			this.seeded = true;
		});
	}

	/** Queues a check of a child note's card on its parent. */
	trigger(file: TFile): void {
		if (!this.seeded || !isChildNote(this.services.app, file)) return;
		this.enqueue(() => this.check(file));
	}

	private enqueue(task: () => Promise<void>): void {
		this.queue = this.queue.then(task).catch((error: unknown) => {
			console.error('Lobsters Kanban: completion check failed', error);
		});
	}

	private async readSnapshot(file: TFile): Promise<ChildSnapshot> {
		const { app } = this.services;
		const text = await readNoteText(app, file);
		const doneFrom = readFrontmatterValue(text, DONE_FROM_KEY);
		const namesParent = Boolean(readFrontmatterValue(text, PARENT_KEY));
		const slice = sliceBoard(text, { kind: 'child' });
		if (!slice) return { hash: null, fullyDone: false, hasTickets: false, doneFrom, namesParent };
		const counted = countedTickets(app, file, parseBoard(slice.text));
		return {
			hash: hashText(slice.text),
			fullyDone: isFullyDone(counted),
			hasTickets: counted.length > 0,
			doneFrom,
			namesParent,
		};
	}

	private async check(file: TFile): Promise<void> {
		const depth = this.pendingDepth.get(file.path) ?? 0;
		this.pendingDepth.delete(file.path);
		if (depth > MAX_CASCADE_DEPTH) return;

		const current = await this.readSnapshot(file);
		// Right after a write, Obsidian may not have re-read the note yet. Leave the
		// memory as it is: the metadata "changed" event that follows checks again.
		const cacheReady = this.services.app.metadataCache.getFileCache(file) !== null;
		const parentReady = !current.namesParent || resolveParent(this.services.app, file) !== null;
		if (!cacheReady || !parentReady) {
			if (depth > 0) this.pendingDepth.set(file.path, depth);
			return;
		}
		const previous = this.memory.get(file.path) ?? UNSEEN;
		this.memory.set(file.path, { hash: current.hash, fullyDone: current.fullyDone });
		if (current.hash === previous.hash) return;

		const child: ChildCompletion = {
			fullyDone: current.fullyDone,
			flippedToDone: current.fullyDone && !previous.fullyDone,
			hasTickets: current.hasTickets,
		};
		await this.moveCard(file, child, current.doneFrom, depth);
	}

	private async moveCard(file: TFile, child: ChildCompletion, doneFrom: string | null, depth: number): Promise<void> {
		const { app } = this.services;
		const parent = resolveParent(app, file);
		const locator = parent ? locatorFor(app, parent) : null;
		if (!parent || !locator) return;

		const result: { move: CardMove | null } = { move: null };
		await this.services.writer.updateBoard({ file: parent, locator }, (board) => {
			const address = findTicketFor(this.services, parent, board, file);
			if (!address) return null;
			const target = planCompletionMove(board, address.sectionIndex, child, doneFrom);
			if (target === null || target === address.sectionIndex) return null;
			const next = moveTicketTo(board, address, target, null);
			const fromSection = board.sections[address.sectionIndex];
			const toSection = next?.sections[target];
			if (!next || !fromSection || !toSection) return null;
			result.move = {
				fromName: fromSection.name,
				fromDone: isDoneSection(board, address.sectionIndex),
				toName: toSection.name,
				toDone: isDoneSection(next, target),
			};
			// The parent's own commit queues its check; this tells it how deep the cascade is.
			this.pendingDepth.set(parent.path, depth + 1);
			return next;
		});
		if (result.move) await writeMoveMeta(this.services, file, result.move);
	}
}
