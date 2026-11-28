---
name: kyoshi-cells
description: How notebook cells work in kyoshi and how to build a new cell kind (e.g. figure/mermaid, animation, executable code) or a new Markdown block or question type. Use whenever touching src/shared/cells, web/src/cells, host tools that create cells, or cell styling.
---

# Kyoshi notebook cells

Codebase map, commands and verification: `skill://kyoshi-codebase`.

## Pick the right extension point first

| You want… | Build | Where |
|---|---|---|
| A richer rendering of something the teacher writes inline in prose (a diagram, a chart, an embed) with no state of its own | **Markdown block**: a fenced-code language handled by the renderer | `web/src/md/md-blocks.tsx` → `MarkdownCode` (see how ```` ```mermaid ```` is intercepted) |
| A new kind of practice question graded like the others | **Question type**: extend `Question`/`QuestionResponse` | `references/interactive-cells.md` § New question type |
| A standalone notebook item with its own fields, chrome, outline entry, export format, or learner interaction (figure with title/caption, animation player, runnable code) | **Cell kind** | this skill |

Mermaid already renders inside content cells via ```` ```mermaid ```` fences. Make a separate kind only when the item needs its own data, behaviour or placement.

## Anatomy of a cell kind

A kind has two halves. The `kind` string is the discriminator everywhere.

```
src/shared/cells/<kind>.ts          browser-safe; used by server AND web
  interface XCell extends CellBase { kind: "x"; …fields }   persisted JSON shape
  export const xModel: CellModel<XCell>                     non-visual behaviour
src/shared/cells/index.ts           cellModels registry (exhaustive over CellKind) + modelOf, cellSourceText
src/shared/types.ts                 Cell = PromptCell | ContentCell | QuestionCell | …  (the union)
web/src/cells/<kind>/XView.tsx      React view: ({ cell, turnError }: CellViewProps<XCell>)
web/src/cells/<kind>/<kind>.css     its styles, imported by XView.tsx
web/src/cells/registry.ts           cellViews registry (exhaustive over CellKind) + viewOf
```

`CellBase` = `{ id, createdAt, turnId, parentId? }`. A cell belongs to a turn and optionally to a thread (`parentId` = root cell).

`CellModel<C>`:

| Member | Used by | Contract |
|---|---|---|
| `sourceText(cell)` | "Ask" quote + "Copy markdown" (sliced to 1500 chars) | the cell's own text/source |
| `toMarkdown(cell, { number })` | `.kyoshi/notebooks/<id>.md` export (`store.ts`) | lines, ending with a blank `""`; thread cells are prefixed with `> ` automatically |
| `outline(cell)` | left-rail Contents (`outline.ts`) | entries `{ level, kind, text, anchor }` for top-level cells; may be `[]`. `anchor` must be an element id on the page: `cell-<id>` (the frame) or ids your view sets |
| `revisable` | Ask revisions (`turns.ts`) + the web "what changed" marks (`CellRevision`) | `{ field, get, set }` for the one text field an Ask may rewrite in place; `set` returns a new cell |
| `numbered?` | export `## Q<n>` numbering | only question-like kinds |

What you get for free from the chrome (`CellFrame`, `Thread`, `App`): the `<section id="cell-<id>">` frame, the `number` prop (top-level index, rendered by your view), hover Ask/Copy toolbar, divider lines, thread rendering, SSE live updates (`cell` events upsert any `Cell`), persistence, and the activity line ("Consulted N sources") above a turn's first non-prompt cell.

## Adding a kind — checklist

Fully worked, compiled and tested example (a `figure` cell created by a `show_figure` host tool): **`references/worked-example-figure.md`**. Follow it as the template.

1. **Shared type + model**: `src/shared/cells/<kind>.ts`. Import types with `.ts` extensions; no `node:` imports.
2. **Union**: add `XCell` to `Cell` in `src/shared/types.ts`.
3. **Register model**: `x: xModel` in `cellModels` (`src/shared/cells/index.ts`). tsc fails until every kind is registered in both maps.
4. **Outline kind** (if `outline` returns entries): add the string to `OutlineItem.kind` in `src/shared/outline.ts`; the rail gets class `kind-<kind>` for optional styling in `styles.css`.
5. **View + CSS**: `web/src/cells/<kind>/XView.tsx` importing `./<kind>.css`; register `x: XView` in `web/src/cells/registry.ts`.
6. **Creation path** — cells only exist if something creates them:
   - Agent-created (usual): a host tool in `src/server/tools.ts` (`TOOL_DEFS` entry + `runHostTool` branch + `HostToolTarget` method) implemented on `TurnRunner` via `appendToolCell` (already extracted; `addQuestion` and `addTensorDiagram` use it — skip that refactor step of the worked example). Also implement the new `HostToolTarget` method in `test/fixtures/capture.ts`. Live reference: the `tensor` kind (`show_tensor_diagram`, source validated by a shared parser so the tool returns line-numbered errors).
   - Tell the teacher: one bullet in `prompts/teacher.md` **and** `prompts/teacher-adhd.md` saying when to use the tool. These instructions accompany new ACP sessions; the tool description is advertised through MCP.
   - Learner-created or server-computed: a route in `http.ts` + `TurnRunner` method; see `references/interactive-cells.md`.
7. **Interaction** (if the learner acts on the cell): `references/interactive-cells.md`.
8. **Tests**: one `turns.test.ts` case feeding a `host_tool_call` frame through `FakeAgent` and asserting cell order + export text (example in the worked example). Add a `store.test.ts`/`outline.test.ts` case only if the export/outline logic has real branches.
9. **Docs**: add the kind to the **Cells** section of `KYOSHI_PLAN.md`.
10. **Verify**: `bunx tsc -p .`, `bun test`, `bun run build:web`, then serve a workspace containing a notebook with the new cell (hand-append one to a copy of a notebook JSON in a temp workspace if the agent path isn't wired yet) and screenshot light + dark.

## View rules

- Signature: `export function XView({ cell, number, turnError }: CellViewProps<XCell>)`. `turnError` is set when the cell's turn failed; show it only if meaningful for your kind. `number` is the top-level `[n]` index (undefined in threads): render `<CellNumber number={number} />` (`web/src/cells/CellNumber.tsx`) as the first child of your `.section-label` so it floats to the top-right inside the cell.
- Render Markdown/math through `<Markdown>` from `web/src/md/Markdown`, and wrap prose in `.prose-k` for notebook typography. Mermaid: pass a ```` ```mermaid ```` fence to `<Markdown>` to reuse light/dark theming (`web/src/md/mermaid-render.ts`), the copy-source corner and the error/retry fallback.
- Start with a `.section-label` heading line (`"Practice · Multiple choice"`, `"Figure · …"`) to match existing kinds; card-like kinds use `border: 1px solid var(--line); border-radius: 0.875rem; background: var(--raise)` like `.question-cell`.
- Never set fixed colors without a `.dark` counterpart; prefer tokens (`--strong`, `--body-text`, `--mut`, `--mut2`, `--line`, `--line-strong`, `--raise`, `--you-bg`, `--hover-fill`, `--selected`). Fonts: `var(--font-mono)` for code/inputs.
- Prefix every class with the kind (`.figure-*`, `.question-*`/`.option-*`) — all cell CSS lands in one global bundle.
- Actions needing the notebook id (submit, run) go through `useNotebookActions()` (`web/src/actions.tsx`); views never fetch on their own.
- Streaming: if the agent fills your cell incrementally, update it via `TurnRunner.dirty(cell)` (50 ms batched broadcasts) and keep the view cheap to re-render (`Markdown` is memoized by `children`).
- Heavy libraries (animation engines, notebook renderers): load them with `import()` inside the view or a `useEffect` so the main bundle (already >500 kB, mermaid is imported statically) doesn't grow further.

## Things that still special-case kinds (by design)

These encode turn semantics, not rendering — leave them alone unless your kind changes the turn model:

- `App.tsx` / `Thread.tsx`: `prompt` is learner-authored; any other kind counts as assistant output for the activity line; "Thinking…" checks for a streaming `content` cell.
- `turns.ts`: streams text only into `content` cells; answers/grading only for `question` cells.
- `store.ts` export header and thread quoting are kind-agnostic.
- Decks: `turns.ts` places `slide` cells at the end of the notebook and holds prose in deck prompt/Continue turns; `src/shared/deck.ts` groups cells into slides (a slide owns the cells after it), and `web/src/deck/DeckView.tsx` renders the current slide's cells through the same `CellFrame`/`CellContent`. A new kind works in decks automatically; it only needs `show_slide`-style rules if it should start a slide.

## Ideas mapped to this structure

- **Mermaid/figure** — worked example; Markdown-fence alternative already exists.
- **Animation renderer** — inline: new fence language in `MarkdownCode` (e.g. ```` ```anim ````) rendering a lazily imported player; standalone: `animation` kind with `{ title, source, format }`, `toMarkdown` exporting the source in a fence, created by a `show_animation` host tool.
- **Executable (Jupyter-like) cell** — kind with `{ language, source, outputs[], status }`; a learner "Run" action → new route → `TurnRunner` method that runs code server-side (child process / kernel), streams outputs with `dirty(cell)`, and saves; see the design notes in `references/interactive-cells.md`. Code runs on the learner's machine with the server's permissions — the route must keep the Host/Origin guards and should require an explicit learner click.
