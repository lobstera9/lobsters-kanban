# Lobsters Kanban

An Obsidian plugin that turns notes into kanban boards. Every ticket is its own note, and any ticket can hold a board of its own, so boards nest as deep as you need.

Boards are plain Markdown. Obsidian indexes the links, keeps them up to date when you rename a note, and shows them in the graph and backlinks.

## Features

- **Root boards.** A note with `kanban-board: root` in its frontmatter opens as a full-screen board.
- **Tickets as notes.** "Add ticket" creates a child note next to its board. The child note records its parent, status, created date and completed date in frontmatter.
- **Nested boards.** A child note opens in its own view: your text at the top and its board below, with a breadcrumb back to its parents. A card shows a progress badge for the tickets on its board.
- **Moving cards.** Drag a card with a long press (mouse or touch), or use the ticket menu ("Move to <section>", "Move to done section"). Moving a card updates the note's `status` and `completed`.
- **Auto done.** When every ticket on a child board is done, its card moves to the parent's done section. When the child board is reopened, the card moves back to the section it came from.
- **Sections.** Rename a section or move it left or right from the section menu. "Mark done" in the section header makes it a done section.
- **Markdown when you want it.** "Open as Markdown" and "Open as board" switch between the two views of the same note.
- **Delete board.** An empty root board can be moved to the trash after you confirm.

## Commands

- **New board:** asks for a title and creates a root board.
- **Delete board:** deletes the active root board, but only if it has no tickets.
- **Toggle kanban/Markdown view:** switches the active board note between the board and Markdown.

## Settings

- **Progress counting:** *Recursive* counts every ticket at every depth. *Direct* counts only the board's own tickets.

## Note format

A root board:

```markdown
---
kanban-board: root
---
done-sections: [Done]

## Todo
- [[Write the README]]

## Doing

## Done
```

A child note keeps your text above a `# Board` heading. The plugin only changes the part below that heading and the frontmatter.

```markdown
---
kanban-board: child
parent: "[[Project]]"
status: Todo
created: 2026-12-13
completed:
---
Your notes about this ticket.

# Board
done-sections: [Done]

## Todo

## Doing

## Done
```

## Install by hand

1. Run `npm run build`.
2. Copy `main.js`, `manifest.json` and `styles.css` to `<vault>/.obsidian/plugins/lobsters-kanban/`.
3. Reload Obsidian and turn on **Lobsters Kanban** under Settings → Community plugins.

The plugin needs Obsidian 1.6.6 or later and runs on desktop and mobile.

On a phone or tablet, put the same three files in the vault's `.obsidian/plugins/lobsters-kanban/` folder, either by syncing the vault or by copying them yourself. Then turn the plugin on under Settings → Community plugins.

## Using it on mobile

- **Scroll** the board by swiping. A quick swipe never moves a card.
- **Drag a card** by holding it still for about half a second, then moving it. While you drag, the page doesn't scroll. Move to the left or right edge to scroll the columns.
- **Open the ticket menu** with the "⋯" button. On touch screens it's always shown on each card.
- **Open a ticket** by tapping the card.

## Development

You need Node.js 18 or later.

- `npm install`: installs the dependencies.
- `npm run dev`: compiles `src/main.ts` to `main.js` and recompiles when you save.
- `npm run build`: type-checks the code and writes a production `main.js`.
- `npm test`: runs the unit tests for the parser and the progress count.
- `npm run lint`: runs ESLint with `eslint-plugin-obsidianmd`.

The code lives in `src/`. `src/main.ts` holds the plugin's lifecycle, and `src/board/` holds the views, the parser and the writers.

## Releasing

1. Update `minAppVersion` in `manifest.json` if it needs to change.
2. Run `npm version patch`, `npm version minor` or `npm version major`. This bumps `manifest.json` and `package.json` and adds an entry to `versions.json`.
3. Create a GitHub release whose tag is the exact version number, with no `v` prefix.
4. Attach `manifest.json`, `main.js` and `styles.css` to the release.

## License

0BSD. See `LICENSE`.
