import { Component, FileView, Keymap, MarkdownRenderer, Notice, TFile, WorkspaceLeaf } from 'obsidian';
import { addBoardSection } from './notes';
import { parseBoard, sliceBoard, textAboveBoard } from './parser';
import { BoardRenderer, OpenBoard, trackOpenBoard, untrackOpenBoard } from './renderer';
import { readNoteText, resolveParent } from './resolve';
import type { KanbanServices } from './types';

/** View type id of the child note view. */
export const CHILD_VIEW_TYPE = 'lobsters-kanban-child';

const MAX_BREADCRUMB_DEPTH = 20;
const BREADCRUMB_SEPARATOR = '›';
const INTERNAL_LINK = 'a.internal-link';
const LINK_TARGET_ATTR = 'data-href';

/** The chain of notes from the topmost board down to this note. */
function breadcrumbChain(services: KanbanServices, file: TFile): TFile[] {
	const chain: TFile[] = [file];
	const visited = new Set<string>([file.path]);
	let current = resolveParent(services.app, file);
	while (current && !visited.has(current.path) && chain.length < MAX_BREADCRUMB_DEPTH) {
		chain.unshift(current);
		visited.add(current.path);
		current = resolveParent(services.app, current);
	}
	return chain;
}

function formatProperty(value: unknown): string {
	return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/**
 * Full-screen view of a child note: header with breadcrumb and properties,
 * the note's own text rendered read-only, then its board at full width.
 */
export class ChildView extends FileView implements OpenBoard {
	private headerEl: HTMLElement | null = null;
	private topEl: HTMLElement | null = null;
	private boardEl: HTMLElement | null = null;
	/** Owns the rendered top part; replaced on each render so children never pile up. */
	private topComponent: Component | null = null;
	/** The top text last rendered, so card moves don't re-render Mermaid. */
	private renderedTopText: string | null = null;
	/** Increases on each draw so an older, slower draw never overwrites a newer one. */
	private drawToken = 0;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly services: KanbanServices,
		private readonly onToggle: (leaf: WorkspaceLeaf) => void,
	) {
		super(leaf);
		this.navigation = true;
	}

	getViewType(): string {
		return CHILD_VIEW_TYPE;
	}

	getDisplayText(): string {
		return this.file?.basename ?? 'Kanban note';
	}

	getIcon(): string {
		return 'layout-list';
	}

	canAcceptExtension(extension: string): boolean {
		return extension === 'md';
	}

	async onOpen(): Promise<void> {
		this.addAction('file-text', 'Open as Markdown', () => this.onToggle(this.leaf));
		this.contentEl.addClass('lk-child-view');
		this.registerDomEvent(this.contentEl, 'click', (event) => this.handleLinkClick(event));
		this.registerDomEvent(this.contentEl, 'mouseover', (event) => this.handleLinkHover(event));
		trackOpenBoard(this);
		await super.onOpen();
	}

	async onClose(): Promise<void> {
		untrackOpenBoard(this);
		await super.onClose();
	}

	async onLoadFile(file: TFile): Promise<void> {
		await super.onLoadFile(file);
		this.buildSkeleton();
		await this.draw(file);
	}

	async onUnloadFile(file: TFile): Promise<void> {
		this.unloadTop();
		this.contentEl.empty();
		this.headerEl = null;
		this.topEl = null;
		this.boardEl = null;
		await super.onUnloadFile(file);
	}

	/** Redraws from the latest note text. */
	refresh(): void {
		if (this.file) void this.draw(this.file);
	}

	private buildSkeleton(): void {
		this.contentEl.empty();
		this.headerEl = this.contentEl.createDiv({ cls: 'lk-child-header' });
		this.topEl = this.contentEl.createDiv({ cls: 'lk-child-top markdown-rendered' });
		this.boardEl = this.contentEl.createDiv({ cls: 'lk-child-board' });
	}

	private unloadTop(): void {
		if (this.topComponent) this.removeChild(this.topComponent);
		this.topComponent = null;
		this.renderedTopText = null;
	}

	private async draw(file: TFile): Promise<void> {
		const token = ++this.drawToken;
		const text = await readNoteText(this.services.app, file);
		if (token !== this.drawToken || this.file?.path !== file.path) return;
		this.renderHeader(file);
		await this.renderTop(file, textAboveBoard(text));
		if (token !== this.drawToken) return;
		this.renderBoard(file, text);
	}

	private renderHeader(file: TFile): void {
		const headerEl = this.headerEl;
		if (!headerEl) return;
		headerEl.empty();
		const barEl = headerEl.createDiv({ cls: 'lk-child-bar' });
		this.renderBreadcrumb(barEl, file);
		const editButton = barEl.createEl('button', { cls: 'lk-edit-button', text: 'Edit' });
		editButton.addEventListener('click', () => this.onToggle(this.leaf));

		headerEl.createEl('h1', { cls: 'lk-child-title', text: file.basename });
		const frontmatter = this.services.app.metadataCache.getFileCache(file)?.frontmatter;
		const propsEl = headerEl.createEl('dl', { cls: 'lk-props' });
		const parent = resolveParent(this.services.app, file);
		propsEl.createEl('dt', { text: 'Parent' });
		const parentEl = propsEl.createEl('dd');
		if (parent) this.createNoteLink(parentEl, parent);
		else parentEl.createSpan({ cls: 'lk-muted', text: 'None' });
		propsEl.createEl('dt', { text: 'Status' });
		propsEl.createEl('dd').createSpan({ cls: 'lk-chip', text: formatProperty(frontmatter?.status) || 'None' });
		propsEl.createEl('dt', { text: 'Created' });
		propsEl.createEl('dd', { text: formatProperty(frontmatter?.created) });
		propsEl.createEl('dt', { text: 'Completed' });
		const completed = formatProperty(frontmatter?.completed);
		propsEl.createEl('dd', { cls: completed ? '' : 'lk-muted', text: completed || 'Not yet' });
	}

	private renderBreadcrumb(barEl: HTMLElement, file: TFile): void {
		const navEl = barEl.createEl('nav', { cls: 'lk-breadcrumb', attr: { 'aria-label': 'Board path' } });
		const chain = breadcrumbChain(this.services, file);
		chain.forEach((note, index) => {
			if (index > 0) navEl.createSpan({ cls: 'lk-breadcrumb-sep', text: BREADCRUMB_SEPARATOR });
			if (index === chain.length - 1) navEl.createSpan({ cls: 'lk-breadcrumb-here', text: note.basename });
			else this.createNoteLink(navEl, note);
		});
	}

	private createNoteLink(parentEl: HTMLElement, note: TFile): void {
		const link = parentEl.createEl('a', { text: note.basename, href: '#' });
		link.addEventListener('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			void this.leaf.openFile(note);
		});
	}

	private async renderTop(file: TFile, topText: string): Promise<void> {
		const topEl = this.topEl;
		if (!topEl || topText === this.renderedTopText) return;
		this.unloadTop();
		this.renderedTopText = topText;
		const component = this.addChild(new Component());
		this.topComponent = component;
		topEl.empty();
		await MarkdownRenderer.render(this.services.app, topText, topEl, file.path, component);
	}

	private renderBoard(file: TFile, text: string): void {
		const boardEl = this.boardEl;
		if (!boardEl) return;
		const slice = sliceBoard(text, { kind: 'child' });
		if (!slice) {
			this.renderNoBoard(boardEl, file);
			return;
		}
		new BoardRenderer(boardEl, { services: this.services, ref: { file, locator: { kind: 'child' } }, isRoot: false }).render(
			parseBoard(slice.text),
		);
	}

	private renderNoBoard(boardEl: HTMLElement, file: TFile): void {
		boardEl.empty();
		const emptyEl = boardEl.createDiv({ cls: 'lk-no-board' });
		emptyEl.createEl('h2', { text: 'This note has no board yet' });
		emptyEl.createEl('p', { text: 'Add one to track tickets below the note text.' });
		const button = emptyEl.createEl('button', { cls: 'mod-cta', text: 'Add board' });
		button.addEventListener('click', () => {
			addBoardSection(this.services, file).catch((error: unknown) => {
				console.error('Lobsters Kanban: could not add the board', error);
				new Notice('Could not add the board. See the console for details.');
			});
		});
	}

	private linkTargetOf(event: MouseEvent): { link: HTMLElement; target: string } | null {
		if (!(event.target instanceof Element) || !this.topEl?.contains(event.target)) return null;
		const link = event.target.closest(INTERNAL_LINK);
		if (!(link instanceof HTMLElement)) return null;
		const target = link.getAttr(LINK_TARGET_ATTR) ?? link.getAttr('href');
		return target ? { link, target } : null;
	}

	private handleLinkClick(event: MouseEvent): void {
		const found = this.linkTargetOf(event);
		if (!found || !this.file) return;
		event.preventDefault();
		void this.app.workspace.openLinkText(found.target, this.file.path, Keymap.isModEvent(event));
	}

	private handleLinkHover(event: MouseEvent): void {
		const found = this.linkTargetOf(event);
		if (!found || !this.file) return;
		this.app.workspace.trigger('hover-link', {
			event,
			source: CHILD_VIEW_TYPE,
			hoverParent: this,
			targetEl: found.link,
			linktext: found.target,
			sourcePath: this.file.path,
		});
	}
}
