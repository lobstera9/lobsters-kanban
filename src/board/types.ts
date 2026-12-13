import type { App, TFile } from 'obsidian';
import type { ProgressMode } from './progress';
import type { BoardWriter } from './writer';

/** One `- ` line on a board, plus the indented lines that belong to it. */
export interface TicketLine {
	/** The text after the list marker, for example `[[Backend API]]`. */
	readonly text: string;
	/** Indented lines under the ticket, kept as they are. */
	readonly continuation: readonly string[];
}

/** A line inside a section: a ticket, or any other line kept untouched. */
export type SectionEntry =
	| { readonly kind: 'ticket'; readonly ticket: TicketLine }
	| { readonly kind: 'raw'; readonly line: string };

/** A `##` section (column) of a board. */
export interface Section {
	readonly name: string;
	readonly entries: readonly SectionEntry[];
}

/** The parsed board text of a root note body, or of a child note from `# Board` on. */
export interface Board {
	/** Lines before the first section, except the `done-sections` line. */
	readonly preamble: readonly string[];
	/** Names of the sections that count as completed. */
	readonly doneSections: readonly string[];
	readonly sections: readonly Section[];
}

/**
 * Points at one ticket. The text is checked on write, so a stale address
 * from an old render never changes the wrong line.
 */
export interface TicketAddress {
	readonly sectionIndex: number;
	readonly ticketIndex: number;
	readonly text: string;
}

/** Where the board text lives: a root note's whole body, or a child note's `# Board` region. */
export type BoardLocator = { readonly kind: 'root' } | { readonly kind: 'child' };

/** A board inside a specific note. */
export interface BoardRef {
	readonly file: TFile;
	readonly locator: BoardLocator;
}

/** A ticket after its link has been checked against the vault. */
export type ResolvedTicket =
	| { readonly kind: 'text' }
	| { readonly kind: 'link'; readonly target: TFile | null; readonly linkpath: string }
	| { readonly kind: 'board'; readonly target: TFile }
	| { readonly kind: 'owned'; readonly target: TFile; readonly owner: TFile | null };

/** Shared services handed to views, renderers and listeners. */
export interface KanbanServices {
	readonly app: App;
	readonly writer: BoardWriter;
	progressMode(): ProgressMode;
}
