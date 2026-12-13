import { FileView, TFile, WorkspaceLeaf } from 'obsidian';
import { deleteEmptyBoard } from './notes';
import { BoardRenderer, OpenBoard, trackOpenBoard, untrackOpenBoard } from './renderer';
import { readBoard } from './resolve';
import type { KanbanServices } from './types';

/** View type id of the full-screen root board. */
export const ROOT_VIEW_TYPE = 'lobsters-kanban-root';

/** Full-screen board for a root board note. Routing decides which notes open here. */
export class RootView extends FileView implements OpenBoard {
	private boardEl: HTMLElement | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly services: KanbanServices,
		private readonly onToggle: (leaf: WorkspaceLeaf) => void,
	) {
		super(leaf);
		this.navigation = true;
	}

	getViewType(): string {
		return ROOT_VIEW_TYPE;
	}

	getDisplayText(): string {
		return this.file?.basename ?? 'Kanban board';
	}

	getIcon(): string {
		return 'layout-dashboard';
	}

	canAcceptExtension(extension: string): boolean {
		return extension === 'md';
	}

	async onOpen(): Promise<void> {
		this.addAction('file-text', 'Open as Markdown', () => this.onToggle(this.leaf));
		this.addAction('trash-2', 'Delete board', () => {
			if (this.file) void deleteEmptyBoard(this.services, this.file);
		});
		this.contentEl.addClass('lk-root-view');
		trackOpenBoard(this);
		await super.onOpen();
	}

	async onClose(): Promise<void> {
		untrackOpenBoard(this);
		await super.onClose();
	}

	async onLoadFile(file: TFile): Promise<void> {
		await super.onLoadFile(file);
		await this.draw(file);
	}

	async onUnloadFile(file: TFile): Promise<void> {
		this.contentEl.empty();
		this.boardEl = null;
		await super.onUnloadFile(file);
	}

	/** Redraws the board from the latest note text. */
	refresh(): void {
		if (this.file) void this.draw(this.file);
	}

	private async draw(file: TFile): Promise<void> {
		const loaded = await readBoard(this.services.app, file);
		if (this.file?.path !== file.path) return;
		if (!this.boardEl) {
			this.contentEl.empty();
			this.boardEl = this.contentEl.createDiv({ cls: 'lk-root' });
		}
		if (!loaded) {
			this.boardEl.setText('This note has no board.');
			return;
		}
		new BoardRenderer(this.boardEl, { services: this.services, ref: loaded.ref, isRoot: true }).render(loaded.board);
	}
}
