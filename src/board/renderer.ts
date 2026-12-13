import { Menu, Notice, TFile, setIcon } from 'obsidian';
import { FileSuggestModal } from './file-suggest';
import {
	addBoardTicket,
	addLinkTicket,
	addTextTicket,
	convertToBoard,
	moveTicket,
	moveToFirstDone,
	removeTicket,
	syncSectionStatus,
	toggleSectionDone,
} from './notes';
import { addSection, extractDescription, isDoneSection, moveSection, renameSection, ticketsOf } from './parser';
import { countProgress } from './progress';
import { readNoteText, resolveTicket, vaultTicketSource } from './resolve';
import type { Board, BoardRef, KanbanServices, ResolvedTicket, TicketAddress } from './types';

/** Something on screen that shows a board and can redraw itself. */
export interface OpenBoard {
	refresh(): void;
}

const openBoards = new Set<OpenBoard>();
const scrollPositions = new Map<string, number>();
const ownedNoticesShown = new Set<string>();
const LONG_PRESS_MS = 350;
const MOVE_TOLERANCE_PX = 6;
const EDGE_SCROLL_ZONE_PX = 48;
const EDGE_SCROLL_STEP_PX = 16;

/** Adds a board to the set redrawn when board notes change. */
export function trackOpenBoard(board: OpenBoard): void {
	openBoards.add(board);
}

/** Removes a board from the redraw set. */
export function untrackOpenBoard(board: OpenBoard): void {
	openBoards.delete(board);
}

/** Redraws every open board, for example after a note or a setting changed. */
export function refreshOpenBoards(): void {
	for (const board of openBoards) board.refresh();
}

/** A card being dragged after a long press. */
interface PointerDrag {
	readonly address: TicketAddress;
	readonly cardEl: HTMLElement;
	readonly ghostEl: HTMLElement;
	readonly offsetX: number;
	readonly offsetY: number;
	targetList: HTMLElement | null;
}

type AddKind = 'board' | 'text' | 'link';

/** Formats a date property for display; anything that isn't text or a number shows as empty. */
function formatDate(value: unknown): string {
	return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/** Options for one rendered board. */
export interface BoardRenderOptions {
	readonly services: KanbanServices;
	readonly ref: BoardRef;
	/** Root boards only create board tickets. */
	readonly isRoot: boolean;
}

/** Draws a board with its sections and cards, shared by the root view and the child view. */
export class BoardRenderer {
	private columnsEl: HTMLElement | null = null;
	/** Set after a drag, so the click that ends it doesn't open the card. */
	private suppressNextClick = false;
	/** Last pointer height during a drag, used to pick the drop position. */
	private dropY = 0;
	/** True while a card is being dragged, so the cards' touch guards block scrolling and Obsidian's swipe gestures. */
	private touchDragActive = false;
	/** Section names of the board last rendered, for the card menu's move items. */
	private sectionNames: readonly string[] = [];

	constructor(
		private readonly containerEl: HTMLElement,
		private readonly options: BoardRenderOptions,
	) {}

	private get services(): KanbanServices {
		return this.options.services;
	}

	private get ref(): BoardRef {
		return this.options.ref;
	}

	/** Replaces the container's content with the board. */
	render(board: Board): void {
		this.containerEl.empty();
		this.sectionNames = board.sections.map((section) => section.name);
		const boardEl = this.containerEl.createDiv({ cls: 'lk-board' });
		const columnsEl = boardEl.createDiv({ cls: 'lk-columns' });
		this.columnsEl = columnsEl;
		board.sections.forEach((_, sectionIndex) => this.renderSection(columnsEl, board, sectionIndex));
		this.renderAddSection(columnsEl);
		this.restoreScroll(columnsEl);
	}

	private restoreScroll(columnsEl: HTMLElement): void {
		const key = this.ref.file.path;
		columnsEl.addEventListener('scroll', () => scrollPositions.set(key, columnsEl.scrollLeft));
		const saved = scrollPositions.get(key);
		if (saved === undefined) return;
		window.requestAnimationFrame(() => {
			columnsEl.scrollLeft = saved;
		});
	}

	private renderSection(columnsEl: HTMLElement, board: Board, sectionIndex: number): void {
		const section = board.sections[sectionIndex];
		if (!section) return;
		const done = isDoneSection(board, sectionIndex);
		const sectionEl = columnsEl.createEl('section', { cls: 'lk-section' });
		sectionEl.toggleClass('is-done', done);
		sectionEl.setAttr('aria-label', section.name);

		const tickets = ticketsOf(section);
		const headEl = sectionEl.createDiv({ cls: 'lk-section-head' });
		const titleEl = headEl.createEl('h3', { cls: 'lk-section-title', text: section.name });
		headEl.createSpan({ cls: 'lk-count', text: String(tickets.length) });
		const doneButton = headEl.createEl('button', {
			cls: 'lk-done-toggle',
			text: done ? 'Done' : 'Mark done',
			attr: { 'aria-pressed': String(done), title: 'Counts as completed' },
		});
		doneButton.addEventListener('click', () => {
			void this.run(toggleSectionDone(this.services, this.ref, sectionIndex, !done));
		});
		const menuButton = headEl.createEl('button', { cls: 'lk-icon-button', attr: { 'aria-label': 'Section menu' } });
		setIcon(menuButton, 'more-horizontal');
		menuButton.addEventListener('click', (event) => this.openSectionMenu(event, board, sectionIndex, titleEl));

		const listEl = sectionEl.createEl('ul', { cls: 'lk-cards', attr: { 'data-section-index': String(sectionIndex) } });
		if (tickets.length === 0) listEl.createEl('li', { cls: 'lk-empty', text: 'Drop a ticket here' });
		tickets.forEach((ticket, ticketIndex) => {
			this.renderCard(listEl, { sectionIndex, ticketIndex, text: ticket.text }, done);
		});
		this.renderAddTicket(sectionEl, sectionIndex);
	}

	private openSectionMenu(event: MouseEvent, board: Board, sectionIndex: number, titleEl: HTMLElement): void {
		const menu = new Menu();
		menu.addItem((item) => item.setTitle('Rename').setIcon('pencil').onClick(() => this.startRename(titleEl, sectionIndex)));
		menu.addItem((item) =>
			item
				.setTitle('Move left')
				.setIcon('arrow-left')
				.setDisabled(sectionIndex === 0)
				.onClick(() => void this.run(this.services.writer.updateBoard(this.ref, (b) => moveSection(b, sectionIndex, -1)))),
		);
		menu.addItem((item) =>
			item
				.setTitle('Move right')
				.setIcon('arrow-right')
				.setDisabled(sectionIndex === board.sections.length - 1)
				.onClick(() => void this.run(this.services.writer.updateBoard(this.ref, (b) => moveSection(b, sectionIndex, 1)))),
		);
		menu.showAtMouseEvent(event);
	}

	private startRename(titleEl: HTMLElement, sectionIndex: number): void {
		const original = titleEl.getText();
		titleEl.empty();
		const input = titleEl.createEl('input', { type: 'text', value: original, cls: 'lk-input' });
		input.focus();
		input.select();
		const finish = (save: boolean): void => {
			const name = input.value.trim();
			if (!save || !name || name === original) {
				titleEl.setText(original);
				return;
			}
			void this.run(this.renameAndSync(sectionIndex, name, original));
		};
		input.addEventListener('keydown', (event) => {
			if (event.key === 'Enter') finish(true);
			if (event.key === 'Escape') finish(false);
		});
		input.addEventListener('blur', () => finish(true), { once: true });
	}

	private async renameAndSync(sectionIndex: number, name: string, oldName: string): Promise<void> {
		const changed = await this.services.writer.updateBoard(this.ref, (board) => renameSection(board, sectionIndex, name));
		if (!changed) {
			new Notice('A section with that name already exists.');
			return;
		}
		await syncSectionStatus(this.services, this.ref, sectionIndex, oldName);
	}

	private renderCard(listEl: HTMLElement, address: TicketAddress, inDoneSection: boolean): void {
		const resolved = resolveTicket(this.services.app, this.ref.file, address.text);
		const cardEl = listEl.createEl('li', { cls: ['lk-card', `lk-card--${resolved.kind}`], attr: { tabindex: '0' } });
		cardEl.toggleClass('is-done', inDoneSection);
		const bodyEl = cardEl.createDiv({ cls: 'lk-card-body' });
		this.renderCardBody(bodyEl, resolved, address);
		const menuButton = cardEl.createEl('button', { cls: 'lk-icon-button lk-card-menu', attr: { 'aria-label': 'Ticket menu' } });
		setIcon(menuButton, 'more-horizontal');
		menuButton.addEventListener('click', (event) => {
			event.stopPropagation();
			this.openCardMenu(event, resolved, address);
		});
		this.attachOpenOnClick(cardEl, resolved);
		this.attachLongPressDrag(cardEl, address);
	}

	/** A click (or Enter) opens the card's note or file in a new tab. */
	private attachOpenOnClick(cardEl: HTMLElement, resolved: ResolvedTicket): void {
		const target = resolved.kind === 'board' || resolved.kind === 'link' ? resolved.target : null;
		const open = (event: Event): void => {
			event.preventDefault();
			if (target) void this.openFile(target);
		};
		cardEl.addEventListener('click', (event) => {
			if (this.suppressNextClick) {
				this.suppressNextClick = false;
				event.preventDefault();
				return;
			}
			open(event);
		});
		cardEl.addEventListener('keydown', (event) => {
			if (event.key === 'Enter' && event.target === cardEl) open(event);
		});
	}

	private renderCardBody(bodyEl: HTMLElement, resolved: ResolvedTicket, address: TicketAddress): void {
		switch (resolved.kind) {
			case 'text':
				bodyEl.createDiv({ cls: 'lk-card-text', text: address.text });
				return;
			case 'link':
				this.renderLinkCard(bodyEl, resolved.target, resolved.linkpath);
				return;
			case 'owned':
				this.renderOwnedCard(bodyEl, resolved.target, resolved.owner);
				return;
			case 'board':
				this.renderBoardCard(bodyEl, resolved.target);
				return;
		}
	}

	private renderLinkCard(bodyEl: HTMLElement, target: TFile | null, linkpath: string): void {
		bodyEl.createEl('a', { cls: 'lk-card-link', text: target ? target.basename : linkpath, href: '#' });
		if (target && target.extension !== 'md') bodyEl.createSpan({ cls: 'lk-card-ext', text: `.${target.extension}` });
		if (!target) bodyEl.createDiv({ cls: 'lk-card-hint', text: 'File not found' });
	}

	private renderOwnedCard(bodyEl: HTMLElement, target: TFile, owner: TFile | null): void {
		const ownerName = owner?.basename ?? 'another board';
		bodyEl.createDiv({ cls: 'lk-card-text', text: `[[${target.basename}]]` });
		bodyEl.createDiv({
			cls: 'lk-card-hint',
			text: `Owned by ${ownerName}. Remove it from that board to use it here.`,
		});
		const key = `${this.ref.file.path}->${target.path}`;
		if (ownedNoticesShown.has(key)) return;
		ownedNoticesShown.add(key);
		new Notice(`Can't use ${target.basename} here: it belongs to ${ownerName}.`);
	}

	private renderBoardCard(bodyEl: HTMLElement, target: TFile): void {
		bodyEl.createEl('a', { cls: 'lk-card-title', text: target.basename, href: '#' });
		const descEl = bodyEl.createDiv({ cls: 'lk-card-desc' });
		const metaEl = bodyEl.createDiv({ cls: 'lk-card-meta' });
		const frontmatter = this.services.app.metadataCache.getFileCache(target)?.frontmatter;
		const completed = formatDate(frontmatter?.completed);
		const created = formatDate(frontmatter?.created);
		const dateText = completed ? `Done ${completed}` : created;
		metaEl.createSpan({ cls: 'lk-card-date', text: dateText });
		const barEl = metaEl.createDiv({ cls: 'lk-progress' });
		const badgeEl = metaEl.createSpan({ cls: 'lk-badge' });
		void this.fillBoardCard(target, descEl, barEl, badgeEl);
	}

	private async fillBoardCard(target: TFile, descEl: HTMLElement, barEl: HTMLElement, badgeEl: HTMLElement): Promise<void> {
		const { app } = this.services;
		const [content, progress] = await Promise.all([
			readNoteText(app, target),
			countProgress(target.path, this.services.progressMode(), vaultTicketSource(app)),
		]);
		descEl.setText(extractDescription(content));
		if (progress.total === 0) {
			badgeEl.setText('No sub-tickets');
			barEl.hide();
			return;
		}
		const full = progress.done === progress.total;
		barEl.setCssProps({ '--lk-progress': `${Math.round((progress.done / progress.total) * 100)}%` });
		barEl.toggleClass('is-full', full);
		badgeEl.toggleClass('is-full', full);
		badgeEl.setText(`${progress.done}/${progress.total}`);
		badgeEl.setAttr('aria-label', `${progress.done} of ${progress.total} done`);
	}

	private openCardMenu(event: MouseEvent, resolved: ResolvedTicket, address: TicketAddress): void {
		const menu = new Menu();
		const target = resolved.kind === 'text' ? null : resolved.target;
		if (target) {
			menu.addItem((item) => item.setTitle('Open in new tab').setIcon('file-plus').onClick(() => void this.openFile(target)));
		}
		menu.addItem((item) =>
			item
				.setTitle('Move to done section')
				.setIcon('check')
				.onClick(() => void this.run(moveToFirstDone(this.services, this.ref, address))),
		);
		this.sectionNames.forEach((name, sectionIndex) => {
			if (sectionIndex === address.sectionIndex) return;
			menu.addItem((item) =>
				item
					.setTitle(`Move to ${name}`)
					.setIcon('arrow-right')
					.onClick(() => void this.run(moveTicket(this.services, this.ref, address, sectionIndex, null))),
			);
		});
		if (resolved.kind === 'text' && !this.options.isRoot) {
			menu.addItem((item) =>
				item
					.setTitle('Convert to board')
					.setIcon('layout-dashboard')
					.onClick(() => void this.run(convertToBoard(this.services, this.ref, address))),
			);
		}
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle(resolved.kind === 'board' ? 'Remove from board (keeps note)' : 'Remove from board')
				.setIcon('x')
				.onClick(() => void this.run(removeTicket(this.services, this.ref, address))),
		);
		menu.showAtMouseEvent(event);
	}

	/** Holding a card still for {@link LONG_PRESS_MS} picks it up; moving earlier cancels. */
	private attachLongPressDrag(cardEl: HTMLElement, address: TicketAddress): void {
		// Browsers decide at touch start whether a gesture can be blocked, so this guard must exist before the drag begins.
		cardEl.addEventListener(
			'touchmove',
			(event) => {
				if (!this.touchDragActive) return;
				event.preventDefault();
				event.stopPropagation();
			},
			{ passive: false },
		);
		// Android fires contextmenu during a long press, which would cancel the drag.
		cardEl.addEventListener('contextmenu', (event) => event.preventDefault());
		cardEl.addEventListener('pointerdown', (down) => {
			this.suppressNextClick = false;
			if (down.button !== 0) return;
			if (down.target instanceof Element && down.target.closest('button')) return;
			let lastX = down.clientX;
			let lastY = down.clientY;
			const onMove = (move: PointerEvent): void => {
				lastX = move.clientX;
				lastY = move.clientY;
				if (Math.hypot(lastX - down.clientX, lastY - down.clientY) > MOVE_TOLERANCE_PX) stop();
			};
			const stop = (): void => {
				window.clearTimeout(timer);
				cardEl.removeEventListener('pointermove', onMove);
				cardEl.removeEventListener('pointerup', stop);
				cardEl.removeEventListener('pointercancel', stop);
				cardEl.removeEventListener('pointerleave', stop);
			};
			const timer = window.setTimeout(() => {
				stop();
				this.startDrag(cardEl, address, down.pointerId, lastX, lastY);
			}, LONG_PRESS_MS);
			cardEl.addEventListener('pointermove', onMove);
			cardEl.addEventListener('pointerup', stop);
			cardEl.addEventListener('pointercancel', stop);
			cardEl.addEventListener('pointerleave', stop);
		});
	}

	private startDrag(cardEl: HTMLElement, address: TicketAddress, pointerId: number, x: number, y: number): void {
		const ghostEl = cardEl.cloneNode(true);
		if (!ghostEl.instanceOf(HTMLElement)) return;
		const box = cardEl.getBoundingClientRect();
		const drag: PointerDrag = { address, cardEl, ghostEl, offsetX: x - box.left, offsetY: y - box.top, targetList: null };
		ghostEl.addClass('lk-drag-ghost');
		ghostEl.setCssProps({ '--lk-ghost-width': `${box.width}px` });
		activeDocument.body.appendChild(ghostEl);
		activeDocument.body.addClass('lk-is-dragging');
		cardEl.addClass('is-dragging');
		this.touchDragActive = true;
		this.suppressNextClick = true;
		this.moveDrag(drag, x, y);

		const onMove = (event: PointerEvent): void => this.moveDrag(drag, event.clientX, event.clientY);
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === 'Escape') finish(false);
		};
		const finish = (drop: boolean): void => {
			cardEl.removeEventListener('pointermove', onMove);
			cardEl.removeEventListener('pointerup', onUp);
			cardEl.removeEventListener('lostpointercapture', onLost);
			activeDocument.removeEventListener('keydown', onKey);
			ghostEl.remove();
			activeDocument.body.removeClass('lk-is-dragging');
			cardEl.removeClass('is-dragging');
			this.touchDragActive = false;
			this.clearDropMarks();
			if (drop) this.dropDrag(drag);
		};
		const onUp = (event: PointerEvent): void => {
			this.moveDrag(drag, event.clientX, event.clientY);
			finish(true);
		};
		const onLost = (): void => finish(false);
		cardEl.addEventListener('pointermove', onMove);
		cardEl.addEventListener('pointerup', onUp);
		cardEl.addEventListener('lostpointercapture', onLost);
		activeDocument.addEventListener('keydown', onKey);
		cardEl.setPointerCapture(pointerId);
	}

	private moveDrag(drag: PointerDrag, x: number, y: number): void {
		this.dropY = y;
		drag.ghostEl.setCssProps({
			'--lk-ghost-x': `${x - drag.offsetX}px`,
			'--lk-ghost-y': `${y - drag.offsetY}px`,
		});
		this.scrollNearEdge(x);
		const under = activeDocument.elementFromPoint(x, y)?.closest('.lk-cards') ?? null;
		const list = under instanceof HTMLElement && this.columnsEl?.contains(under) ? under : null;
		if (list === drag.targetList) return;
		this.clearDropMarks();
		list?.addClass('is-drop-target');
		drag.targetList = list;
	}

	private scrollNearEdge(x: number): void {
		const columnsEl = this.columnsEl;
		if (!columnsEl) return;
		const box = columnsEl.getBoundingClientRect();
		if (x < box.left + EDGE_SCROLL_ZONE_PX) columnsEl.scrollLeft -= EDGE_SCROLL_STEP_PX;
		else if (x > box.right - EDGE_SCROLL_ZONE_PX) columnsEl.scrollLeft += EDGE_SCROLL_STEP_PX;
	}

	private dropDrag(drag: PointerDrag): void {
		const list = drag.targetList;
		if (!list) return;
		const sectionIndex = Number(list.getAttr('data-section-index'));
		if (!Number.isInteger(sectionIndex)) return;
		const toIndex = this.dropIndex(list, this.dropY, drag.cardEl);
		const sameSpot = drag.address.sectionIndex === sectionIndex && drag.address.ticketIndex === toIndex;
		if (sameSpot) return;
		void this.run(moveTicket(this.services, this.ref, drag.address, sectionIndex, toIndex));
	}

	private dropIndex(listEl: HTMLElement, clientY: number, draggedEl: HTMLElement): number {
		const cards = Array.from(listEl.querySelectorAll<HTMLElement>('.lk-card')).filter((card) => card !== draggedEl);
		const index = cards.findIndex((card) => {
			const box = card.getBoundingClientRect();
			return clientY < box.top + box.height / 2;
		});
		return index === -1 ? cards.length : index;
	}

	private clearDropMarks(): void {
		this.columnsEl?.querySelectorAll('.is-drop-target').forEach((el) => el.removeClass('is-drop-target'));
	}

	private renderAddTicket(sectionEl: HTMLElement, sectionIndex: number): void {
		const addButton = sectionEl.createEl('button', { cls: 'lk-add', text: 'Add ticket' });
		addButton.addEventListener('click', () => {
			addButton.hide();
			this.renderAddForm(sectionEl, sectionIndex, addButton);
		});
	}

	private renderAddForm(sectionEl: HTMLElement, sectionIndex: number, addButton: HTMLElement): void {
		const formEl = sectionEl.createEl('form', { cls: 'lk-add-form' });
		let kind: AddKind = 'board';
		const close = (): void => {
			formEl.remove();
			addButton.show();
		};
		if (!this.options.isRoot) {
			const segmentEl = formEl.createDiv({ cls: 'lk-segment', attr: { role: 'group', 'aria-label': 'Ticket type' } });
			const kinds: { kind: AddKind; label: string }[] = [
				{ kind: 'board', label: 'Board' },
				{ kind: 'text', label: 'Text' },
				{ kind: 'link', label: 'Link' },
			];
			for (const option of kinds) {
				const button = segmentEl.createEl('button', {
					text: option.label,
					attr: { type: 'button', 'aria-pressed': String(option.kind === kind) },
				});
				button.addEventListener('click', () => {
					if (option.kind === 'link') {
						close();
						new FileSuggestModal(this.services.app, (file) => {
							void this.run(addLinkTicket(this.services, this.ref, sectionIndex, file));
						}).open();
						return;
					}
					kind = option.kind;
					segmentEl.querySelectorAll('button').forEach((el) => el.setAttr('aria-pressed', String(el === button)));
				});
			}
		}
		const input = formEl.createEl('input', {
			type: 'text',
			cls: 'lk-input',
			attr: { placeholder: 'Ticket title', 'aria-label': 'Ticket title' },
		});
		const rowEl = formEl.createDiv({ cls: 'lk-add-row' });
		rowEl.createEl('button', { cls: 'mod-cta', text: 'Add', attr: { type: 'submit' } });
		const cancel = rowEl.createEl('button', { text: 'Cancel', attr: { type: 'button' } });
		cancel.addEventListener('click', close);
		input.addEventListener('keydown', (event) => {
			if (event.key === 'Escape') close();
		});
		formEl.addEventListener('submit', (event) => {
			event.preventDefault();
			const value = input.value;
			if (!value.trim()) return;
			close();
			const task =
				kind === 'text'
					? addTextTicket(this.services, this.ref, sectionIndex, value)
					: addBoardTicket(this.services, this.ref, sectionIndex, value);
			void this.run(task);
		});
		input.focus();
	}

	private renderAddSection(columnsEl: HTMLElement): void {
		const button = columnsEl.createEl('button', { cls: 'lk-add lk-add-section', text: 'Add section' });
		button.addEventListener('click', () => {
			button.empty();
			const input = button.createEl('input', { type: 'text', cls: 'lk-input', attr: { 'aria-label': 'Section name' } });
			input.focus();
			input.addEventListener('keydown', (event) => {
				if (event.key === 'Escape') this.refreshFromFile();
				if (event.key !== 'Enter') return;
				const name = input.value;
				void this.run(
					this.services.writer.updateBoard(this.ref, (board) => addSection(board, name)).then((changed) => {
						if (!changed) new Notice('Enter a new section name.');
					}),
				);
			});
		});
	}

	private refreshFromFile(): void {
		refreshOpenBoards();
	}

	private async openFile(file: TFile): Promise<void> {
		await this.services.app.workspace.getLeaf('tab').openFile(file);
	}

	private async run(task: Promise<unknown>): Promise<void> {
		try {
			await task;
		} catch (error) {
			console.error('Lobsters Kanban:', error);
			new Notice('The board could not be saved. See the console for details.');
		}
	}
}
