import { App, TFile } from 'obsidian';
import {
	applyEdit,
	computeEdit,
	normalizeLineEndings,
	parseBoard,
	restoreLineEndings,
	serializeBoard,
	sliceBoard,
} from './parser';
import { findOpenEditor } from './resolve';
import type { Board, BoardRef } from './types';

/** Changes a board. Returns the new board, or null to leave the file as it is. */
export type BoardMutation = (board: Board) => Board | null;

/** Thrown when the board text can't be found in the note anymore. */
export class BoardNotFoundError extends Error {
	constructor(path: string) {
		super(`No board found in ${path}`);
		this.name = 'BoardNotFoundError';
	}
}

/**
 * Serialises every write to a file. Board edits go through the open editor
 * when there is one, so unsaved typing is kept, and through `vault.process`
 * otherwise. Both find the board again at write time.
 */
export class BoardWriter {
	private readonly tails = new Map<string, Promise<void>>();

	/**
	 * @param app - The Obsidian app.
	 * @param onCommitted - Called after a board write changed a file.
	 */
	constructor(
		private readonly app: App,
		private readonly onCommitted: (file: TFile) => void,
	) {}

	/** Runs a task after every earlier task for the same file has finished. */
	enqueue<T>(file: TFile, task: () => Promise<T>): Promise<T> {
		const previous = this.tails.get(file.path) ?? Promise.resolve();
		const run = previous.then(task);
		const tail: Promise<void> = run.then(
			() => this.clearTail(file.path, tail),
			() => this.clearTail(file.path, tail),
		);
		this.tails.set(file.path, tail);
		return run;
	}

	private clearTail(path: string, tail: Promise<void>): void {
		if (this.tails.get(path) === tail) this.tails.delete(path);
	}

	/** Applies a change to a board. Resolves to true when the file changed. */
	async updateBoard(ref: BoardRef, mutate: BoardMutation): Promise<boolean> {
		const changed = await this.enqueue(ref.file, () => this.writeBoard(ref, mutate));
		if (changed) this.onCommitted(ref.file);
		return changed;
	}

	/** Changes a note's frontmatter, queued with the note's other writes. */
	async updateFrontmatter(file: TFile, change: (frontmatter: Record<string, unknown>) => void): Promise<void> {
		await this.enqueue(file, () => this.app.fileManager.processFrontMatter(file, change));
	}

	private transform(ref: BoardRef, content: string, mutate: BoardMutation) {
		const slice = sliceBoard(content, ref.locator);
		if (!slice) throw new BoardNotFoundError(ref.file.path);
		const next = mutate(parseBoard(slice.text));
		if (!next) return null;
		return computeEdit(content, slice, serializeBoard(next));
	}

	private async writeBoard(ref: BoardRef, mutate: BoardMutation): Promise<boolean> {
		const editor = findOpenEditor(this.app, ref.file);
		if (editor) {
			// The editor works in lines, so edits made against `\n` text map onto it directly.
			const content = normalizeLineEndings(editor.getValue()).text;
			const edit = this.transform(ref, content, mutate);
			if (!edit) return false;
			editor.transaction({ changes: [edit] });
			return true;
		}
		let changed = false;
		await this.app.vault.process(ref.file, (raw) => {
			const normalized = normalizeLineEndings(raw);
			const edit = this.transform(ref, normalized.text, mutate);
			if (!edit) return raw;
			changed = true;
			return restoreLineEndings({ text: applyEdit(normalized.text, edit), lineEnding: normalized.lineEnding });
		});
		return changed;
	}
}
