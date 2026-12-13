import { Notice, Plugin, WorkspaceLeaf, debounce } from 'obsidian';
import { CompletionTracker } from './board/auto-done';
import { CHILD_VIEW_TYPE, ChildView } from './board/child-view';
import { TextPromptModal, createRootNote, deleteEmptyBoard } from './board/notes';
import { refreshOpenBoards } from './board/renderer';
import { isBoardNote, isRootNote } from './board/resolve';
import { ROOT_VIEW_TYPE, RootView } from './board/root-view';
import { RootRouting } from './board/routing';
import type { KanbanServices } from './board/types';
import { BoardWriter } from './board/writer';
import {
	DEFAULT_SETTINGS,
	LobstersKanbanSettings,
	LobstersKanbanSettingTab,
} from './settings';

const REFRESH_DELAY_MS = 150;

/**
 * The plugin's entry point. Obsidian creates one instance of this class
 * when the plugin is enabled and calls {@link LobstersKanbanPlugin.onload}.
 */
export default class LobstersKanbanPlugin extends Plugin {
	/** The current settings, loaded in {@link LobstersKanbanPlugin.onload}. */
	settings!: LobstersKanbanSettings;

	/**
	 * Called when the plugin is enabled. Register commands, views and
	 * event handlers here, so Obsidian can remove them when the plugin
	 * is disabled.
	 */
	async onload() {
		await this.loadSettings();
		this.registerKanban();
		this.addSettingTab(new LobstersKanbanSettingTab(this.app, this));
	}

	/** Registers the kanban views, the listeners and the commands. */
	private registerKanban(): void {
		const completion: { tracker: CompletionTracker | null } = { tracker: null };
		const services: KanbanServices = {
			app: this.app,
			writer: new BoardWriter(this.app, (file) => completion.tracker?.trigger(file)),
			progressMode: () => this.settings.progressMode,
		};
		const tracker = new CompletionTracker(services);
		completion.tracker = tracker;
		this.app.workspace.onLayoutReady(() => tracker.seed());
		const routing = new RootRouting(this.app);
		const toggle = (leaf: WorkspaceLeaf): void => void routing.toggle(leaf);
		this.registerView(ROOT_VIEW_TYPE, (leaf) => new RootView(leaf, services, toggle));
		this.registerView(CHILD_VIEW_TYPE, (leaf) => new ChildView(leaf, services, toggle));
		this.registerHoverLinkSource(CHILD_VIEW_TYPE, { display: 'Kanban note', defaultMod: true });
		routing.install(this);

		const refresh = debounce(refreshOpenBoards, REFRESH_DELAY_MS, true);
		this.registerEvent(
			this.app.metadataCache.on('changed', (file) => {
				routing.noteChanged(file);
				if (!isBoardNote(this.app, file)) return;
				refresh();
				tracker.trigger(file);
			}),
		);
		this.registerEvent(this.app.workspace.on('layout-change', () => routing.syncBoardButtons()));
		this.registerEvent(this.app.workspace.on('file-open', () => routing.syncBoardButtons()));
		this.addCommand({
			id: 'new-board',
			name: 'New board',
			callback: () => {
				new TextPromptModal(this.app, 'New board', 'Create', (title) => {
					if (title !== null) void this.createBoard(title);
				}).open();
			},
		});
		this.addCommand({
			id: 'delete-board',
			name: 'Delete board',
			checkCallback: (checking: boolean) => {
				const file = this.app.workspace.getActiveFile();
				if (!file || !isRootNote(this.app, file)) return false;
				if (!checking) void deleteEmptyBoard(services, file);
				return true;
			},
		});
		this.addCommand({
			id: 'toggle-board-view',
			name: 'Toggle kanban/Markdown view',
			checkCallback: (checking: boolean) => {
				const leaf = this.app.workspace.getMostRecentLeaf();
				if (!leaf || !routing.canToggle(leaf)) return false;
				if (!checking) toggle(leaf);
				return true;
			},
		});
	}

	private async createBoard(title: string): Promise<void> {
		try {
			const file = await createRootNote(this.app, title);
			await this.app.workspace.getLeaf(false).setViewState({ type: ROOT_VIEW_TYPE, state: { file: file.path } });
		} catch (error) {
			console.error('Lobsters Kanban: could not create the board', error);
			new Notice('Could not create the board. See the console for details.');
		}
	}

	/**
	 * Called when the plugin is disabled. Anything registered with the
	 * `register*` helpers is cleaned up automatically.
	 */
	onunload() {}

	/**
	 * Loads the saved settings, filling in a default for every value that
	 * has not been saved yet.
	 */
	async loadSettings() {
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			(await this.loadData()) as Partial<LobstersKanbanSettings>,
		);
	}

	/** Saves the current settings to the plugin's `data.json`. */
	async saveSettings() {
		await this.saveData(this.settings);
	}
}
