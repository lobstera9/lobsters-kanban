import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parseBoard } from './parser';
import { ChildCompletion, CountedTicket, TicketSource, countProgress, isFullyDone, planCompletionMove } from './progress';

function sourceFrom(boards: Record<string, readonly CountedTicket[]>): TicketSource {
	return (key) => Promise.resolve(boards[key] ?? null);
}

// Mirrors brief test 3: Backend API holds Auth service (a board), a text and a link
// ticket; Auth service holds two text tickets.
const BRIEF_BOARDS: Record<string, readonly CountedTicket[]> = {
	backend: [
		{ done: false, childKey: 'auth' },
		{ done: false, childKey: null },
		{ done: false, childKey: null },
	],
	auth: [
		{ done: false, childKey: null },
		{ done: false, childKey: null },
	],
};

void describe('countProgress', () => {
	void test('given a nested board, when counted recursively, then every ticket at every depth counts', async () => {
		assert.deepEqual(await countProgress('backend', 'recursive', sourceFrom(BRIEF_BOARDS)), { done: 0, total: 5 });
	});

	void test('given a nested board, when counted directly, then only its own tickets count', async () => {
		assert.deepEqual(await countProgress('backend', 'direct', sourceFrom(BRIEF_BOARDS)), { done: 0, total: 3 });
	});

	void test('given every direct ticket done, when counted, then recursive shows open child tickets', async () => {
		const boards = {
			...BRIEF_BOARDS,
			backend: (BRIEF_BOARDS.backend ?? []).map((ticket) => ({ ...ticket, done: true })),
		};
		assert.deepEqual(await countProgress('backend', 'recursive', sourceFrom(boards)), { done: 3, total: 5 });
		assert.deepEqual(await countProgress('backend', 'direct', sourceFrom(boards)), { done: 3, total: 3 });
	});

	void test('given boards that link to each other, when counted recursively, then each board counts once', async () => {
		const boards = {
			a: [{ done: true, childKey: 'b' }],
			b: [{ done: false, childKey: 'a' }],
		};
		assert.deepEqual(await countProgress('a', 'recursive', sourceFrom(boards)), { done: 1, total: 2 });
	});

	void test('given a board that cannot be read, when counted, then it counts as empty', async () => {
		assert.deepEqual(await countProgress('missing', 'recursive', sourceFrom({})), { done: 0, total: 0 });
	});
});

void describe('isFullyDone', () => {
	void test('given no tickets, when checked, then the board is not done', () => {
		assert.equal(isFullyDone([]), false);
	});

	void test('given one open ticket, when checked, then the board is not done', () => {
		assert.equal(isFullyDone([{ done: true, childKey: null }, { done: false, childKey: null }]), false);
	});

	void test('given all tickets done, when checked, then the board is done', () => {
		assert.equal(isFullyDone([{ done: true, childKey: 'x' }, { done: true, childKey: null }]), true);
	});
});

// Launch plan: Backlog (0), Doing (1), Done (2, done), Shipped (3, done).
const PARENT = parseBoard('done-sections: [Done, Shipped]\n## Backlog\n## Doing\n## Done\n## Shipped');
const FLIPPED: ChildCompletion = { fullyDone: true, flippedToDone: true, hasTickets: true };
const STILL_DONE: ChildCompletion = { fullyDone: true, flippedToDone: false, hasTickets: true };
const OPEN: ChildCompletion = { fullyDone: false, flippedToDone: false, hasTickets: true };
const EMPTY: ChildCompletion = { fullyDone: false, flippedToDone: false, hasTickets: false };

void describe('planCompletionMove', () => {
	void test('given a child that just became fully done, when its card is open, then it goes to the first done section', () => {
		assert.equal(planCompletionMove(PARENT, 1, FLIPPED, null), 2);
	});

	void test('given a child that was already fully done, when its card was moved out of done by hand, then it stays', () => {
		assert.equal(planCompletionMove(PARENT, 1, STILL_DONE, null), null);
	});

	void test('given a child that just became fully done, when its card is already done, then it stays', () => {
		assert.equal(planCompletionMove(PARENT, 3, FLIPPED, 'Doing'), null);
	});

	void test('given an open child, when its card is done, then it returns to its done-from section', () => {
		assert.equal(planCompletionMove(PARENT, 2, OPEN, 'Doing'), 1);
	});

	void test('given an open child, when done-from is missing or now a done section, then it goes to the first open section', () => {
		assert.equal(planCompletionMove(PARENT, 2, OPEN, 'In progress'), 0);
		assert.equal(planCompletionMove(PARENT, 2, OPEN, 'Shipped'), 0);
		assert.equal(planCompletionMove(PARENT, 2, OPEN, null), 0);
	});

	void test('given an open child, when the parent has no open section, then the card stays', () => {
		const allDone = parseBoard('done-sections: [Done]\n## Done');
		assert.equal(planCompletionMove(allDone, 0, OPEN, 'Doing'), null);
	});

	void test('given an open child, when its card is already open, then it stays', () => {
		assert.equal(planCompletionMove(PARENT, 0, OPEN, null), null);
	});

	void test('given an empty child board, when its card is done, then nothing moves', () => {
		assert.equal(planCompletionMove(PARENT, 2, EMPTY, 'Doing'), null);
	});

	void test('given a fully done child, when the parent has no done section, then nothing moves', () => {
		const noDone = parseBoard('done-sections: []\n## Todo\n## Doing');
		assert.equal(planCompletionMove(noDone, 0, FLIPPED, null), null);
	});
});
