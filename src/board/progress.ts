// This module is pure: no Obsidian imports, so it can be unit tested in Node.
import { firstDoneSectionIndex, firstOpenSectionIndex, isDoneSection, sectionIndexByName } from './parser';
import type { Board } from './types';

/** How badges count tickets. */
export type ProgressMode = 'recursive' | 'direct';

/** The progress modes, in the order the settings dropdown shows them. */
export const PROGRESS_MODES: readonly ProgressMode[] = ['recursive', 'direct'];

/** A ticket as progress counting sees it. Owned-elsewhere cards are left out before this. */
export interface CountedTicket {
	/** True when the ticket sits in a done section of its board. */
	readonly done: boolean;
	/** Key of the board this ticket opens, or null for text and link tickets. */
	readonly childKey: string | null;
}

/** Loads the counted tickets of a board, or null when it can't be read. */
export type TicketSource = (boardKey: string) => Promise<readonly CountedTicket[] | null>;

/** Done and total ticket counts. */
export interface Progress {
	readonly done: number;
	readonly total: number;
}

const EMPTY: Progress = { done: 0, total: 0 };

function add(left: Progress, right: Progress): Progress {
	return { done: left.done + right.done, total: left.total + right.total };
}

/**
 * Counts a board's progress. Direct counts only its own tickets. Recursive
 * also counts every ticket of every board below it; each board is visited
 * once, so cycles stop.
 */
export async function countProgress(
	boardKey: string,
	mode: ProgressMode,
	source: TicketSource,
): Promise<Progress> {
	return countBoard(boardKey, mode, source, new Set([boardKey]));
}

async function countBoard(
	boardKey: string,
	mode: ProgressMode,
	source: TicketSource,
	visited: Set<string>,
): Promise<Progress> {
	const tickets = await source(boardKey);
	if (!tickets) return EMPTY;
	let progress = EMPTY;
	for (const ticket of tickets) {
		progress = add(progress, { done: ticket.done ? 1 : 0, total: 1 });
		if (mode === 'direct' || ticket.childKey === null || visited.has(ticket.childKey)) continue;
		visited.add(ticket.childKey);
		progress = add(progress, await countBoard(ticket.childKey, mode, source, visited));
	}
	return progress;
}

/** A board is fully done when it has tickets and every one is in a done section. */
export function isFullyDone(tickets: readonly CountedTicket[]): boolean {
	return tickets.length > 0 && tickets.every((ticket) => ticket.done);
}

/** What changed on a child board, as the completion check sees it. */
export interface ChildCompletion {
	/** Every counted direct ticket is done, and there is at least one. */
	readonly fullyDone: boolean;
	/** The board was not fully done before this change and is now. */
	readonly flippedToDone: boolean;
	/** The board has at least one counted ticket. */
	readonly hasTickets: boolean;
}

/**
 * Decides where a child board's card should go on its parent board, or null
 * to leave it. Forward only when the child just became fully done; back when
 * the child has open tickets while its card sits in a done section.
 */
export function planCompletionMove(
	parentBoard: Board,
	cardSectionIndex: number,
	child: ChildCompletion,
	doneFrom: string | null,
): number | null {
	const cardInDone = isDoneSection(parentBoard, cardSectionIndex);
	if (child.flippedToDone && !cardInDone) {
		const doneIndex = firstDoneSectionIndex(parentBoard);
		return doneIndex === -1 ? null : doneIndex;
	}
	if (!child.hasTickets || child.fullyDone || !cardInDone) return null;
	const previous = doneFrom === null ? -1 : sectionIndexByName(parentBoard, doneFrom);
	if (previous !== -1 && !isDoneSection(parentBoard, previous)) return previous;
	const openIndex = firstOpenSectionIndex(parentBoard);
	return openIndex === -1 ? null : openIndex;
}
