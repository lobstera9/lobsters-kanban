import type {
	Board,
	BoardLocator,
	Section,
	SectionEntry,
	TicketAddress,
	TicketLine,
} from './types';

// This module is pure: no Obsidian imports, so it can be unit tested in Node.

const SECTION_HEADING = /^##\s+(.+?)\s*$/;
const DONE_SECTIONS_LINE = /^done-sections:\s*(.*)$/;
const LIST_ITEM = /^[-*+]\s+(.*)$/;
const INDENTED = /^\s+\S/;
const FENCE_OPEN = /^\s*(`{3,}|~{3,})/;
const BOARD_HEADING = /^#\s+Board\s*#*\s*$/;
const WIKILINK_ONLY = /^!?\[\[([^\]]+)\]\]$/;
const FRONTMATTER_DELIMITER = '---';

/** The fence marker a line opens with (for example ```` ``` ````), or null. */
function fenceMarker(line: string): string | null {
	return FENCE_OPEN.exec(line)?.[1] ?? null;
}

/** True when the line closes a fence opened with this marker. */
function closesFence(line: string, marker: string): boolean {
	const trimmed = line.trim();
	const fenceChar = marker.charAt(0);
	return trimmed.length >= marker.length && [...trimmed].every((char) => char === fenceChar);
}

/**
 * Parses board text (a root note body, or a child note from `# Board` on)
 * into a board. Lines inside code fences are kept as raw lines, so they never
 * become sections or tickets.
 */
export function parseBoard(text: string): Board {
	const preamble: string[] = [];
	let doneSections: string[] = [];
	const sections: { name: string; entries: SectionEntry[] }[] = [];
	let openFence: string | null = null;

	const keepRaw = (line: string): void => {
		const current = sections[sections.length - 1];
		if (current) current.entries.push({ kind: 'raw', line });
		else preamble.push(line);
	};

	for (const line of text.split('\n')) {
		if (openFence !== null) {
			if (closesFence(line, openFence)) openFence = null;
			keepRaw(line);
			continue;
		}
		const marker = fenceMarker(line);
		if (marker !== null) {
			openFence = marker;
			keepRaw(line);
			continue;
		}
		const heading = SECTION_HEADING.exec(line);
		if (heading?.[1] !== undefined) {
			sections.push({ name: heading[1], entries: [] });
			continue;
		}
		const current = sections[sections.length - 1];
		if (!current) {
			const done = DONE_SECTIONS_LINE.exec(line);
			if (done?.[1] !== undefined) {
				doneSections = parseNameList(done[1]);
			} else {
				preamble.push(line);
			}
			continue;
		}
		current.entries.push(...parseSectionLine(line, current.entries));
	}
	return { preamble, doneSections, sections };
}

function parseSectionLine(line: string, entries: SectionEntry[]): SectionEntry[] {
	const item = LIST_ITEM.exec(line);
	if (item?.[1] !== undefined) {
		return [{ kind: 'ticket', ticket: { text: item[1], continuation: [] } }];
	}
	const last = entries[entries.length - 1];
	if (INDENTED.test(line) && last?.kind === 'ticket') {
		entries[entries.length - 1] = {
			kind: 'ticket',
			ticket: { text: last.ticket.text, continuation: [...last.ticket.continuation, line] },
		};
		return [];
	}
	return [{ kind: 'raw', line }];
}

function parseNameList(value: string): string[] {
	return value
		.replace(/^\s*\[/, '')
		.replace(/\]\s*$/, '')
		.split(',')
		.map((name) => name.trim().replace(/^["']|["']$/g, ''))
		.filter((name) => name.length > 0);
}

/** Turns a board back into text. `parseBoard(serializeBoard(b))` equals `b`. */
export function serializeBoard(board: Board): string {
	const lines: string[] = [`done-sections: [${board.doneSections.join(', ')}]`, ...board.preamble];
	for (const section of board.sections) {
		lines.push(`## ${section.name}`);
		for (const entry of section.entries) {
			if (entry.kind === 'raw') {
				lines.push(entry.line);
			} else {
				lines.push(`- ${entry.ticket.text}`, ...entry.ticket.continuation);
			}
		}
	}
	return lines.join('\n');
}

/** Builds the text of a new board with the given sections. */
export function newBoardText(sectionNames: readonly string[], doneSections: readonly string[]): string {
	return serializeBoard({
		preamble: [''],
		doneSections,
		sections: sectionNames.map((name) => ({ name, entries: [{ kind: 'raw', line: '' }] })),
	});
}

/** Counts every ticket line on a board, in all sections. Raw lines don't count. */
export function countTickets(board: Board): number {
	return board.sections.reduce((total, section) => total + ticketsOf(section).length, 0);
}

/** Returns the tickets of a section, in order. */
export function ticketsOf(section: Section): TicketLine[] {
	const tickets: TicketLine[] = [];
	for (const entry of section.entries) {
		if (entry.kind === 'ticket') tickets.push(entry.ticket);
	}
	return tickets;
}

/** True when the section at this index is marked as completed. */
export function isDoneSection(board: Board, sectionIndex: number): boolean {
	const section = board.sections[sectionIndex];
	return section !== undefined && board.doneSections.includes(section.name);
}

/** Index of the leftmost done section, or -1 when there is none. */
export function firstDoneSectionIndex(board: Board): number {
	return board.sections.findIndex((section) => board.doneSections.includes(section.name));
}

/** Index of the leftmost section that is not done, or -1 when every section is done. */
export function firstOpenSectionIndex(board: Board): number {
	return board.sections.findIndex((section) => !board.doneSections.includes(section.name));
}

/** Index of the section with this exact name, or -1. */
export function sectionIndexByName(board: Board, name: string): number {
	return board.sections.findIndex((section) => section.name === name);
}

/** Returns the ticket at the address, or null when it moved or changed. */
export function findTicket(board: Board, address: TicketAddress): TicketLine | null {
	const section = board.sections[address.sectionIndex];
	if (!section) return null;
	const ticket = ticketsOf(section)[address.ticketIndex];
	return ticket?.text === address.text ? ticket : null;
}

/** Returns the link path when the text is exactly one wikilink, else null. */
export function extractLinkpath(text: string): string | null {
	const match = WIKILINK_ONLY.exec(text.trim());
	const inner = match?.[1];
	if (inner === undefined) return null;
	const target = inner.split('|')[0] ?? '';
	const path = target.split('#')[0]?.trim() ?? '';
	return path.length > 0 ? path : null;
}

function withSection(board: Board, sectionIndex: number, section: Section): Board {
	const sections = board.sections.map((current, index) => (index === sectionIndex ? section : current));
	return { ...board, sections };
}

function entryIndexForInsert(entries: readonly SectionEntry[], ticketIndex: number | null): number {
	const ticketPositions: number[] = [];
	entries.forEach((entry, index) => {
		if (entry.kind === 'ticket') ticketPositions.push(index);
	});
	if (ticketIndex !== null && ticketIndex < ticketPositions.length) {
		return ticketPositions[ticketIndex] ?? 0;
	}
	const lastTicket = ticketPositions[ticketPositions.length - 1];
	return lastTicket === undefined ? 0 : lastTicket + 1;
}

/** Inserts a ticket; a null index appends it after the last ticket. */
export function insertTicket(
	board: Board,
	sectionIndex: number,
	ticketIndex: number | null,
	ticket: TicketLine,
): Board | null {
	const section = board.sections[sectionIndex];
	if (!section) return null;
	const at = entryIndexForInsert(section.entries, ticketIndex);
	const entries = [...section.entries];
	entries.splice(at, 0, { kind: 'ticket', ticket });
	return withSection(board, sectionIndex, { ...section, entries });
}

/** Removes a ticket. Returns null when the address no longer matches. */
export function removeTicketAt(board: Board, address: TicketAddress): { board: Board; ticket: TicketLine } | null {
	const ticket = findTicket(board, address);
	const section = board.sections[address.sectionIndex];
	if (!ticket || !section) return null;
	const entries = section.entries.filter((entry) => !(entry.kind === 'ticket' && entry.ticket === ticket));
	return { board: withSection(board, address.sectionIndex, { ...section, entries }), ticket };
}

/**
 * Moves a ticket. `toIndex` counts tickets in the target section after the
 * ticket was taken out; null appends.
 */
export function moveTicketTo(
	board: Board,
	from: TicketAddress,
	toSectionIndex: number,
	toIndex: number | null,
): Board | null {
	const removed = removeTicketAt(board, from);
	if (!removed) return null;
	return insertTicket(removed.board, toSectionIndex, toIndex, removed.ticket);
}

/** Replaces a ticket's text, keeping its indented lines. */
export function replaceTicketText(board: Board, address: TicketAddress, text: string): Board | null {
	const ticket = findTicket(board, address);
	const section = board.sections[address.sectionIndex];
	if (!ticket || !section) return null;
	const entries = section.entries.map((entry) =>
		entry.kind === 'ticket' && entry.ticket === ticket
			? { kind: 'ticket' as const, ticket: { ...ticket, text } }
			: entry,
	);
	return withSection(board, address.sectionIndex, { ...section, entries });
}

/** Appends a new empty section. Returns null when the name is taken. */
export function addSection(board: Board, name: string): Board | null {
	const trimmed = name.trim();
	if (!trimmed || board.sections.some((section) => section.name === trimmed)) return null;
	return { ...board, sections: [...board.sections, { name: trimmed, entries: [{ kind: 'raw', line: '' }] }] };
}

/** Renames a section and keeps its done mark. Returns null on a clash. */
export function renameSection(board: Board, sectionIndex: number, name: string): Board | null {
	const trimmed = name.trim();
	const section = board.sections[sectionIndex];
	if (!section || !trimmed) return null;
	if (board.sections.some((other, index) => index !== sectionIndex && other.name === trimmed)) return null;
	const doneSections = board.doneSections.map((done) => (done === section.name ? trimmed : done));
	return { ...withSection(board, sectionIndex, { ...section, name: trimmed }), doneSections };
}

/** Moves a section left (negative) or right (positive). */
export function moveSection(board: Board, sectionIndex: number, offset: number): Board | null {
	const target = sectionIndex + offset;
	const section = board.sections[sectionIndex];
	if (!section || target < 0 || target >= board.sections.length) return null;
	const sections = [...board.sections];
	sections.splice(sectionIndex, 1);
	sections.splice(target, 0, section);
	return { ...board, sections };
}

/** Marks or unmarks a section as completed. */
export function setSectionDone(board: Board, sectionIndex: number, done: boolean): Board | null {
	const section = board.sections[sectionIndex];
	if (!section) return null;
	const others = board.doneSections.filter((name) => name !== section.name);
	return { ...board, doneSections: done ? [...others, section.name] : others };
}

/** Number of lines taken by a leading YAML frontmatter block, or 0. */
export function frontmatterLineCount(lines: readonly string[]): number {
	if (lines[0]?.trimEnd() !== FRONTMATTER_DELIMITER) return 0;
	const closing = lines.findIndex((line, index) => index > 0 && line.trimEnd() === FRONTMATTER_DELIMITER);
	return closing === -1 ? 0 : closing + 1;
}

/**
 * Reads a plain `key: value` line from a note's frontmatter, without quotes.
 * Returns null when the key is missing or empty.
 */
export function readFrontmatterValue(content: string, key: string): string | null {
	const lines = content.split('\n');
	const end = frontmatterLineCount(lines) - 1;
	const prefix = `${key}:`;
	for (let index = 1; index < end; index++) {
		const line = lines[index] ?? '';
		if (!line.startsWith(prefix)) continue;
		const value = line.slice(prefix.length).trim().replace(/^(["'])(.*)\1$/, '$2');
		return value || null;
	}
	return null;
}

/** The board text inside a note, by line range (end is exclusive). */
export interface BoardSlice {
	readonly startLine: number;
	readonly endLine: number;
	readonly text: string;
}

/**
 * Index of the `# Board` heading that starts a child note's board: the first
 * match after the frontmatter and outside code fences. -1 when there is none.
 */
export function findBoardHeading(lines: readonly string[]): number {
	let openFence: string | null = null;
	for (let index = frontmatterLineCount(lines); index < lines.length; index++) {
		const line = lines[index] ?? '';
		if (openFence !== null) {
			if (closesFence(line, openFence)) openFence = null;
			continue;
		}
		openFence = fenceMarker(line);
		if (openFence === null && BOARD_HEADING.test(line)) return index;
	}
	return -1;
}

/**
 * Finds the board text in a note. A root note's board is its whole body; a
 * child note's board runs from the line after `# Board` to the end.
 * Expects text with `\n` line endings.
 */
export function sliceBoard(content: string, locator: BoardLocator): BoardSlice | null {
	const lines = content.split('\n');
	if (locator.kind === 'root') {
		const startLine = frontmatterLineCount(lines);
		return { startLine, endLine: lines.length, text: lines.slice(startLine).join('\n') };
	}
	const heading = findBoardHeading(lines);
	if (heading === -1) return null;
	const startLine = heading + 1;
	return { startLine, endLine: lines.length, text: lines.slice(startLine).join('\n') };
}

/** A child note's own text: everything between the frontmatter and `# Board`. */
export function textAboveBoard(content: string): string {
	const lines = content.split('\n');
	const heading = findBoardHeading(lines);
	return lines.slice(frontmatterLineCount(lines), heading === -1 ? lines.length : heading).join('\n');
}

/** Text with `\n` line endings, plus the line ending it had. */
export interface NormalizedText {
	readonly text: string;
	readonly lineEnding: '\n' | '\r\n';
}

/** Converts `\r\n` to `\n`, remembering which ending the text used. */
export function normalizeLineEndings(raw: string): NormalizedText {
	return raw.includes('\r\n')
		? { text: raw.replace(/\r\n/g, '\n'), lineEnding: '\r\n' }
		: { text: raw, lineEnding: '\n' };
}

/** Puts the original line ending back on normalized text. */
export function restoreLineEndings(normalized: NormalizedText): string {
	return normalized.lineEnding === '\r\n' ? normalized.text.replace(/\n/g, '\r\n') : normalized.text;
}

/** A text change, in the same shape as an Obsidian `EditorChange`. */
export interface LineEdit {
	readonly from: { readonly line: number; readonly ch: number };
	readonly to: { readonly line: number; readonly ch: number };
	readonly text: string;
}

/** Computes the edit that replaces a board slice with new board text. */
export function computeEdit(content: string, slice: BoardSlice, newText: string): LineEdit {
	const lines = content.split('\n');
	if (slice.endLine < lines.length) {
		return {
			from: { line: slice.startLine, ch: 0 },
			to: { line: slice.endLine, ch: 0 },
			text: `${newText}\n`,
		};
	}
	const lastLine = lines.length - 1;
	const lastLength = lines[lastLine]?.length ?? 0;
	if (slice.startLine > lastLine) {
		return { from: { line: lastLine, ch: lastLength }, to: { line: lastLine, ch: lastLength }, text: `\n${newText}` };
	}
	return { from: { line: slice.startLine, ch: 0 }, to: { line: lastLine, ch: lastLength }, text: newText };
}

/** Applies an edit to text, the same way an editor transaction would. */
export function applyEdit(content: string, edit: LineEdit): string {
	const lines = content.split('\n');
	const offsetOf = (position: { line: number; ch: number }): number =>
		lines.slice(0, position.line).reduce((sum, line) => sum + line.length + 1, 0) + position.ch;
	return content.slice(0, offsetOf(edit.from)) + edit.text + content.slice(offsetOf(edit.to));
}

/** The first plain line above `# Board`, used as the note's card description. */
export function extractDescription(content: string): string {
	let inFence = false;
	for (const line of textAboveBoard(content).split('\n')) {
		const trimmed = line.trim();
		if (/^(`{3,}|~{3,})/.test(trimmed)) {
			inFence = !inFence;
			continue;
		}
		if (inFence || !trimmed || /^(#|%%|>|\||<!--)/.test(trimmed)) continue;
		return trimmed;
	}
	return '';
}
