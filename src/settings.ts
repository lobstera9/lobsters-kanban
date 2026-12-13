import { App, PluginSettingTab, Setting } from 'obsidian';
import LobstersKanbanPlugin from './main';
import { PROGRESS_MODES, ProgressMode } from './board/progress';
import { refreshOpenBoards } from './board/renderer';

/** The settings this plugin saves. */
export interface LobstersKanbanSettings {
	/** How progress badges count tickets. */
	progressMode: ProgressMode;
}

/** The value of each setting until the user changes it. */
export const DEFAULT_SETTINGS: LobstersKanbanSettings = {
	progressMode: 'recursive',
};

const PROGRESS_MODE_LABELS: Record<ProgressMode, string> = {
	recursive: 'Recursive: every ticket at every depth',
	direct: "Direct: only the board's own tickets",
};

function isProgressMode(value: string): value is ProgressMode {
	return (PROGRESS_MODES as readonly string[]).includes(value);
}

/** The plugin's tab in the Obsidian settings window. */
export class LobstersKanbanSettingTab extends PluginSettingTab {
	plugin: LobstersKanbanPlugin;

	constructor(app: App, plugin: LobstersKanbanPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	/** Builds the tab's content each time the user opens it. */
	display(): void {
		const { containerEl } = this;

		containerEl.empty();

		new Setting(containerEl)
			.setName('Progress counting')
			.setDesc('How the badge on a board ticket counts its tickets.')
			.addDropdown((dropdown) => {
				for (const mode of PROGRESS_MODES) dropdown.addOption(mode, PROGRESS_MODE_LABELS[mode]);
				dropdown.setValue(this.plugin.settings.progressMode).onChange(async (value) => {
					if (!isProgressMode(value)) return;
					this.plugin.settings.progressMode = value;
					await this.plugin.saveSettings();
					refreshOpenBoards();
				});
			});
	}
}
