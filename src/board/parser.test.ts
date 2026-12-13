import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
	addSection,
	applyEdit,
	computeEdit,
	countTickets,
	extractDescription,
	extractLinkpath,
	findBoardHeading,
	findTicket,
	firstDoneSectionIndex,
	firstOpenSectionIndex,
	insertTicket,
	moveSection,
	moveTicketTo,
	newBoardText,
	normalizeLineEndings,
	parseBoard,
	readFrontmatterValue,
	removeTicketAt,
	renameSection,
	replaceTicketText,
	restoreLineEndings,
	sectionIndexByName,
	serializeBoard,
	setSectionDone,
	sliceBoard,
	textAboveBoard,
	ticketsOf,
} from './parser';
import type { Board } from './types';

const BOARD_TEXT = [
	'done-sections: [Done]',
	'',
	'## Todo',
	'- [[Backend API]]',
	'- Write release notes',
	'  indented note',
	'',
	'## Doing',
	'',
	'## Done',
	'- [[Brand kit]]',
].join('\n');

function sectionTexts(board: Board, sectionIndex: number): string[] {
	const section = board.sections[sectionIndex];
	return section ? ticketsOf(section).map((ticket) => ticket.text) : [];
}

function mustBoard(board: Board | null): Board {
	assert.ok(board, 'expected a board');
	return board;
}

void describe('parseBoard and serializeBoard', () => {
	void test('given board text, when parsed, then sections, tickets and done sections are read', () => {
		const board = parseBoard(BOARD_TEXT);
		assert.deepEqual(
			board.sections.map((section) => section.name),
			['Todo', 'Doing', 'Done'],
		);
		assert.deepEqual(board.doneSections, ['Done']);
		assert.deepEqual(sectionTexts(board, 0), ['[[Backend API]]', 'Write release notes']);
	});

	void test('given an indented line under a ticket, when parsed, then it stays with that ticket', () => {
		const ticket = ticketsOf(parseBoard(BOARD_TEXT).sections[0] ?? { name: '', entries: [] })[1];
		assert.deepEqual(ticket?.continuation, ['  indented note']);
	});

	void test('given canonical board text, when parsed and serialized, then the text is unchanged', () => {
		assert.equal(serializeBoard(parseBoard(BOARD_TEXT)), BOARD_TEXT);
	});

	void test('given a quoted done-sections list without brackets, when parsed, then names are cleaned', () => {
		const board = parseBoard('done-sections: "Done", Shipped\n## Done\n## Shipped');
		assert.deepEqual(board.doneSections, ['Done', 'Shipped']);
	});

	void test('given new board text, when parsed, then it has the default sections with Done marked', () => {
		const board = parseBoard(newBoardText(['Todo', 'Doing', 'Done'], ['Done']));
		assert.deepEqual(
			board.sections.map((section) => section.name),
			['Todo', 'Doing', 'Done'],
		);
		assert.equal(firstDoneSectionIndex(board), 2);
	});
});

void describe('ticket operations', () => {
	const board = parseBoard(BOARD_TEXT);
	const backend = { sectionIndex: 0, ticketIndex: 0, text: '[[Backend API]]' };

	void test('given a ticket, when moved to another section, then it is appended there', () => {
		const moved = mustBoard(moveTicketTo(board, backend, 2, null));
		assert.deepEqual(sectionTexts(moved, 0), ['Write release notes']);
		assert.deepEqual(sectionTexts(moved, 2), ['[[Brand kit]]', '[[Backend API]]']);
	});

	void test('given a ticket, when moved within its section, then the order changes', () => {
		const moved = mustBoard(moveTicketTo(board, backend, 0, 1));
		assert.deepEqual(sectionTexts(moved, 0), ['Write release notes', '[[Backend API]]']);
	});

	void test('given a stale address, when moving, then nothing changes', () => {
		assert.equal(moveTicketTo(board, { ...backend, text: '[[Renamed]]' }, 2, null), null);
		assert.equal(findTicket(board, { ...backend, ticketIndex: 9 }), null);
	});

	void test('given an empty section, when a ticket is inserted, then it is the only ticket', () => {
		const next = mustBoard(insertTicket(board, 1, null, { text: 'New', continuation: [] }));
		assert.deepEqual(sectionTexts(next, 1), ['New']);
	});

	void test('given a ticket, when removed, then the removed ticket is returned', () => {
		const removed = removeTicketAt(board, backend);
		assert.equal(removed?.ticket.text, '[[Backend API]]');
		assert.deepEqual(sectionTexts(removed?.board ?? board, 0), ['Write release notes']);
	});

	void test('given a text ticket, when its text is replaced, then indented lines are kept', () => {
		const address = { sectionIndex: 0, ticketIndex: 1, text: 'Write release notes' };
		const next = mustBoard(replaceTicketText(board, address, '[[Write release notes]]'));
		const ticket = findTicket(next, { ...address, text: '[[Write release notes]]' });
		assert.deepEqual(ticket?.continuation, ['  indented note']);
	});
});

void describe('section operations', () => {
	const board = parseBoard(BOARD_TEXT);

	void test('given a done section, when renamed, then its done mark follows', () => {
		const next = mustBoard(renameSection(board, 2, 'Shipped'));
		assert.deepEqual(next.doneSections, ['Shipped']);
	});

	void test('given a taken name, when adding or renaming, then it is refused', () => {
		assert.equal(addSection(board, 'Todo'), null);
		assert.equal(renameSection(board, 0, 'Doing'), null);
	});

	void test('given a section, when moved past the edge, then it is refused', () => {
		assert.equal(moveSection(board, 0, -1), null);
		assert.deepEqual(
			mustBoard(moveSection(board, 0, 1)).sections.map((section) => section.name),
			['Doing', 'Todo', 'Done'],
		);
	});

	void test('given a section, when marked and unmarked done, then the done list follows', () => {
		const marked = mustBoard(setSectionDone(board, 1, true));
		assert.deepEqual(marked.doneSections, ['Done', 'Doing']);
		assert.deepEqual(mustBoard(setSectionDone(marked, 2, false)).doneSections, ['Doing']);
	});

	void test('given no done section, when asked for the first one, then -1 is returned', () => {
		assert.equal(firstDoneSectionIndex(mustBoard(setSectionDone(board, 2, false))), -1);
	});
});

void describe('extractLinkpath', () => {
	void test('given a lone wikilink with alias and heading, when read, then the path is returned', () => {
		assert.equal(extractLinkpath('[[Specs/Q3 API spec.pdf|spec]]'), 'Specs/Q3 API spec.pdf');
		assert.equal(extractLinkpath('[[Backend API#Architecture]]'), 'Backend API');
	});

	void test('given text around a link, when read, then it is not a link ticket', () => {
		assert.equal(extractLinkpath('See [[Backend API]]'), null);
		assert.equal(extractLinkpath('Write release notes'), null);
	});
});

const CHILD_NOTE = [
	'---',
	'kanban-board: child',
	'# Board',
	'---',
	'Public REST API for launch.',
	'',
	'## Architecture',
	'```markdown',
	'# Board',
	'```',
	'# Board #',
	'done-sections: [Done]',
	'## Todo',
	'- [[Rate limiting]]',
	'# Board',
	'# Notes',
].join('\n');

void describe('the # Board region of a child note', () => {
	void test('given a frontmatter comment and a fenced heading, when searched, then the first real heading wins', () => {
		assert.equal(findBoardHeading(CHILD_NOTE.split('\n')), 10);
	});

	void test('given a child note, when sliced, then the board runs from after the heading to the end', () => {
		const slice = sliceBoard(CHILD_NOTE, { kind: 'child' });
		assert.deepEqual(slice, {
			startLine: 11,
			endLine: 16,
			text: 'done-sections: [Done]\n## Todo\n- [[Rate limiting]]\n# Board\n# Notes',
		});
	});

	void test('given a later level-1 heading, when parsed, then it stays a raw line of the last section', () => {
		const slice = sliceBoard(CHILD_NOTE, { kind: 'child' });
		const board = parseBoard(slice?.text ?? '');
		assert.deepEqual(sectionTexts(board, 0), ['[[Rate limiting]]']);
		assert.equal(serializeBoard(board), slice?.text);
	});

	void test('given a note without the heading, when sliced, then there is no board', () => {
		assert.equal(sliceBoard('---\nkanban-board: child\n---\nJust text\n## Board', { kind: 'child' }), null);
		assert.equal(findBoardHeading(['# board']), -1);
	});

	void test('given a child note, when the text above the board is read, then frontmatter and board are left out', () => {
		assert.equal(textAboveBoard(CHILD_NOTE), 'Public REST API for launch.\n\n## Architecture\n```markdown\n# Board\n```');
	});

	void test('given a child slice, when the board is replaced, then the text above is kept', () => {
		const slice = sliceBoard(CHILD_NOTE, { kind: 'child' });
		assert.ok(slice);
		const next = applyEdit(CHILD_NOTE, computeEdit(CHILD_NOTE, slice, 'done-sections: []\n## Later'));
		assert.equal(next, `${CHILD_NOTE.split('\n').slice(0, 11).join('\n')}\ndone-sections: []\n## Later`);
	});
});

void describe('code fences inside a board', () => {
	void test('given a fenced block in a section, when parsed, then its lines are neither sections nor tickets', () => {
		const board = parseBoard('## Todo\n- Real ticket\n```\n## Not a section\n- not a ticket\n```\n- Second ticket');
		assert.equal(board.sections.length, 1);
		assert.deepEqual(sectionTexts(board, 0), ['Real ticket', 'Second ticket']);
	});

	void test('given a fenced block, when parsed and serialized, then the text is unchanged', () => {
		const text = 'done-sections: []\n## Todo\n~~~\n- not a ticket\n~~~';
		assert.equal(serializeBoard(parseBoard(text)), text);
	});
});

void describe('line endings', () => {
	void test('given CRLF text, when normalized and restored, then the original text comes back', () => {
		const raw = '## Todo\r\n- [[Backend API]]\r\n';
		const normalized = normalizeLineEndings(raw);
		assert.equal(normalized.text, '## Todo\n- [[Backend API]]\n');
		assert.equal(restoreLineEndings(normalized), raw);
	});

	void test('given CRLF board text, when normalized and parsed, then tickets are found', () => {
		const board = parseBoard(normalizeLineEndings('## Todo\r\n- [[Backend API]]').text);
		assert.deepEqual(sectionTexts(board, 0), ['[[Backend API]]']);
	});

	void test('given LF text, when restored, then nothing changes', () => {
		assert.equal(restoreLineEndings(normalizeLineEndings('a\nb')), 'a\nb');
	});
});

void describe('root notes', () => {
	void test('given a root note, when sliced, then the body after frontmatter is the board', () => {
		const slice = sliceBoard('---\nkanban-board: root\n---\n## Todo\n', { kind: 'root' });
		assert.deepEqual(slice, { startLine: 3, endLine: 5, text: '## Todo\n' });
	});

	void test('given a root body, when replaced, then the frontmatter is kept', () => {
		const content = '---\nkanban-board: root\n---\n## Todo';
		const slice = sliceBoard(content, { kind: 'root' });
		assert.ok(slice);
		assert.equal(applyEdit(content, computeEdit(content, slice, '## Doing')), '---\nkanban-board: root\n---\n## Doing');
	});

	void test('given a note that is only frontmatter, when the root body is written, then it is appended', () => {
		const content = '---\nkanban-board: root\n---';
		const slice = sliceBoard(content, { kind: 'root' });
		assert.ok(slice);
		assert.equal(applyEdit(content, computeEdit(content, slice, '## Todo')), `${content}\n## Todo`);
	});
});

void describe('extractDescription', () => {
	void test('given a child note, when read, then the first plain line above the board is the description', () => {
		const content = '---\nstatus: Todo\n---\n\n## Context\n```mermaid\ngraph LR\n```\nPublic REST API for launch.\n# Board\n- Later';
		assert.equal(extractDescription(content), 'Public REST API for launch.');
	});

	void test('given a note whose only text is on the board, when read, then the description is empty', () => {
		assert.equal(extractDescription('---\nstatus: Todo\n---\n\n# Board\nPlain board line'), '');
	});
});

void describe('section lookups', () => {
	const board = parseBoard('done-sections: [Done]\n## Done\n## Doing\n## Later');

	void test('given a done first section, when asked for the first open section, then the next one is returned', () => {
		assert.equal(firstOpenSectionIndex(board), 1);
	});

	void test('given only done sections, when asked for the first open section, then -1 is returned', () => {
		assert.equal(firstOpenSectionIndex(parseBoard('done-sections: [Done]\n## Done')), -1);
	});

	void test('given section names, when looked up, then exact matches are found and others are -1', () => {
		assert.equal(sectionIndexByName(board, 'Later'), 2);
		assert.equal(sectionIndexByName(board, 'later'), -1);
	});
});

void describe('readFrontmatterValue', () => {
	const note = '---\nkanban-board: child\ndone-from: "In progress"\ncompleted:\n---\ndone-from: Body';

	void test('given a quoted value, when read, then the quotes are removed', () => {
		assert.equal(readFrontmatterValue(note, 'done-from'), 'In progress');
	});

	void test('given an empty or missing key, when read, then null is returned', () => {
		assert.equal(readFrontmatterValue(note, 'completed'), null);
		assert.equal(readFrontmatterValue(note, 'status'), null);
	});

	void test('given no frontmatter, when read, then body lines are ignored', () => {
		assert.equal(readFrontmatterValue('done-from: Body', 'done-from'), null);
	});
});

void describe('countTickets', () => {
	void test('given a new board with only empty sections, when counted, then the count is 0', () => {
		assert.equal(countTickets(parseBoard(newBoardText(['Todo', 'Doing', 'Done'], ['Done']))), 0);
	});

	void test('given sections with only raw lines, when counted, then the raw lines do not count', () => {
		const board = parseBoard('done-sections: [Done]\nSome preamble\n## Todo\nA plain line\n\n## Done\n### Notes');
		assert.equal(countTickets(board), 0);
	});

	void test('given tickets across sections, when counted, then every ticket counts once', () => {
		assert.equal(countTickets(parseBoard(BOARD_TEXT)), 3);
	});

	void test('given a single link line, when counted, then it counts as one ticket', () => {
		assert.equal(countTickets(parseBoard('## Todo\n- [[Pick a domain name]]')), 1);
	});
});
