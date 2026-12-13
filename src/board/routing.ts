import { App, MarkdownView, Plugin, TFile, ViewState, WorkspaceLeaf } from 'obsidian';
import { CHILD_VIEW_TYPE, ChildView } from './child-view';
import { NoteKind, noteKind } from './resolve';
import { ROOT_VIEW_TYPE, RootView } from './root-view';

const MARKDOWN_VIEW_TYPE = 'markdown';
const BOARD_ICON = 'layout-dashboard';
const OPEN_AS_BOARD = 'Open as board';
const ROUTED_TYPES: readonly string[] = [MARKDOWN_VIEW_TYPE, ROOT_VIEW_TYPE, CHILD_VIEW_TYPE];

/** The view type each kind of note opens in. Unindexed notes keep what they asked for. */
function viewTypeFor(kind: NoteKind, requested: string): string {
	switch (kind) {
		case 'root':
			return ROOT_VIEW_TYPE;
		case 'child':
			return CHILD_VIEW_TYPE;
		case 'plain':
			return MARKDOWN_VIEW_TYPE;
		case 'unindexed':
			return requested;
	}
}

/**
 * Opens every note in the view that matches its kind, in every tab, by
 * wrapping `WorkspaceLeaf.setViewState`. History entries and restored
 * layouts pass through the same wrapper, so Back and Forward land on the
 * right view without the views switching themselves. A tab can ask to see
 * a board note's Markdown; that choice lasts until the tab opens another file.
 */
export class RootRouting {
	/** Tabs showing a board note as Markdown, mapped to that note's path. */
	private readonly markdownOverrides = new WeakMap<WorkspaceLeaf, string>();
	/** The "Open as board" header action of each Markdown view that has one. */
	private readonly boardButtons = new Map<MarkdownView, HTMLElement>();
	/** The last known kind of each note, so saves that don't change it skip the button sync. */
	private readonly knownKinds = new Map<string, NoteKind>();

	constructor(private readonly app: App) {}

	/** Installs the wrapper. The plugin restores the original on unload. */
	install(plugin: Plugin): void {
		// eslint-disable-next-line @typescript-eslint/unbound-method -- always re-invoked with the leaf as `this` via call().
		const original = WorkspaceLeaf.prototype.setViewState;
		const route = (leaf: WorkspaceLeaf, state: ViewState): ViewState => this.route(leaf, state);
		WorkspaceLeaf.prototype.setViewState = function (this: WorkspaceLeaf, state: ViewState, eState?: unknown) {
			return original.call(this, route(this, state), eState);
		};
		plugin.register(() => {
			WorkspaceLeaf.prototype.setViewState = original;
		});
		plugin.register(() => this.removeBoardButtons());
		this.app.workspace.onLayoutReady(() => this.routeOpenLeaves());
	}

	private fileOf(state: ViewState): TFile | null {
		const path = state.state?.file;
		if (typeof path !== 'string') return null;
		const file = this.app.vault.getAbstractFileByPath(path);
		return file instanceof TFile ? file : null;
	}

	private route(leaf: WorkspaceLeaf, state: ViewState): ViewState {
		if (!ROUTED_TYPES.includes(state.type)) return state;
		const file = this.fileOf(state);
		if (!file) return state;
		const override = this.markdownOverrides.get(leaf);
		if (override === file.path) return { ...state, type: MARKDOWN_VIEW_TYPE };
		if (override !== undefined) this.markdownOverrides.delete(leaf);
		const type = viewTypeFor(noteKind(this.app, file), state.type);
		return type === state.type ? state : { ...state, type };
	}

	private routeOpenLeaves(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(MARKDOWN_VIEW_TYPE)) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView) || !view.file) continue;
			const kind = noteKind(this.app, view.file);
			if (kind === 'root' || kind === 'child') void leaf.setViewState(leaf.getViewState());
		}
	}

	/** Switches a tab between the board view and the Markdown of its board note. */
	async toggle(leaf: WorkspaceLeaf): Promise<void> {
		const view = leaf.view;
		if ((view instanceof RootView || view instanceof ChildView) && view.file) {
			this.markdownOverrides.set(leaf, view.file.path);
			await leaf.setViewState({ type: MARKDOWN_VIEW_TYPE, state: { file: view.file.path } });
			return;
		}
		if (view instanceof MarkdownView && view.file) {
			this.markdownOverrides.delete(leaf);
			const type = viewTypeFor(noteKind(this.app, view.file), MARKDOWN_VIEW_TYPE);
			await leaf.setViewState({ type, state: { file: view.file.path } });
		}
	}

	/**
	 * Gives every Markdown view of a board note one "Open as board" header
	 * action, and takes it away from views showing anything else. A tab keeps
	 * its view when it opens another file, so this runs on every layout change.
	 */
	syncBoardButtons(): void {
		for (const [view, button] of this.boardButtons) {
			if (!button.isConnected) this.boardButtons.delete(view);
		}
		for (const leaf of this.app.workspace.getLeavesOfType(MARKDOWN_VIEW_TYPE)) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView)) continue;
			const button = this.boardButtons.get(view);
			const wanted = this.canToggle(leaf);
			if (wanted && !button) {
				this.boardButtons.set(view, view.addAction(BOARD_ICON, OPEN_AS_BOARD, () => void this.toggle(leaf)));
			} else if (!wanted && button) {
				button.remove();
				this.boardButtons.delete(view);
			}
		}
	}

	/** Re-syncs the buttons when a saved note became, or stopped being, a board note. */
	noteChanged(file: TFile): void {
		const kind = noteKind(this.app, file);
		if (this.knownKinds.get(file.path) === kind) return;
		this.knownKinds.set(file.path, kind);
		this.syncBoardButtons();
	}

	private removeBoardButtons(): void {
		for (const button of this.boardButtons.values()) button.remove();
		this.boardButtons.clear();
	}

	/** True when the tab shows a board note, as a board or as Markdown. */
	canToggle(leaf: WorkspaceLeaf): boolean {
		const view = leaf.view;
		if (view instanceof RootView || view instanceof ChildView) return view.file !== null;
		if (!(view instanceof MarkdownView) || !view.file) return false;
		const kind = noteKind(this.app, view.file);
		return kind === 'root' || kind === 'child';
	}
}
