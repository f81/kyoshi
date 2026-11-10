---
name: kyoshi-codebase
description: Map of the kyoshi repo (Bun CLI + HTTP server driving `omp --mode rpc`, React notebook web app). Read before changing anything in src/, web/, omp/ or test/ — covers data flow, where things live, commands, conventions, verification and gotchas.
---

# Kyoshi codebase

Kyoshi is a global Bun/TS CLI (`kyoshi init`, `kyoshi serve`) that serves a per-workspace, notebook-style teacher web app. Each notebook drives one `omp --mode rpc` agent process over JSON lines. The spec is `KYOSHI_PLAN.md`; keep it in sync when behavior changes.

Building or changing a notebook cell kind → also read `skill://kyoshi-cells`.

## Layout

```
bin/kyoshi.ts            CLI entry → src/cli/main.ts (init / serve / help)
src/server/              Bun HTTP server (runs only under Bun)
  http.ts                routes, Host/Origin guards, SSE, static dist/web
  turns.ts               TurnRunner: one per notebook; folds omp frames into cells, answers, saves, broadcasts
  omp.ts                 OmpProcess: spawns omp, JSON-lines RPC, host-tool dispatch
  tools.ts               host tools the agent can call (pose_question, grade_response)
  store.ts               NotebookStore: .kyoshi/notebooks/<id>.json + Markdown export <id>.md
  sources.ts             course-file listing / raw / assets for the preview pane
  workspace.ts           .kyoshi/ init, config.json, server.lock
src/shared/              browser-safe; imported by server AND web (alias @shared)
  types.ts               Notebook, Turn, Cell union, ServerEvent, AgentStatus…
  cells/                 one module per cell kind (type + CellModel) + registry
  outline.ts             left-rail outline (delegates per kind to cellModels)
  grading/               gradeMcq, gradeShort, validateQuestion, mq.js (math answer grammar)
  math/                  $-delimiter reader/normalizer shared with the web renderer
web/src/                 Vite + React 19 + Tailwind v4 app
  main.tsx, App.tsx      shell: WorkspacePanes(LeftRail | notebook | SourcePane), cell list, threads, composer
  useNotebook.ts         EventSource → reducer over ServerEvent
  api.ts                 fetch wrappers for every route
  actions.tsx            NotebookActions context: ask, askSelection, respond, setAnchor
  ask.ts                 AskAnchor, rootIdOf
  cells/                 cell chrome + one folder per kind (view + css) + registry.ts
  components/            Header, LeftRail, Composer, SourcePane, WorkspacePanes, EmptyState…
  md/                    Markdown (Streamdown + KaTeX + shiki + mermaid), md-blocks, obsidian source renderer
  styles.css             design tokens, base, prose (.prose-k), shell, composer, panes
omp/                     loaded into omp with `-e <pkg>`
  prompts/teacher.md, teacher-adhd.md   system prompts (chosen by notebook.teachingMode)
  agents/librarian.md, examiner.md      subagents (examiner output schema mirrors pose_question)
test/                    bun test suites + fixtures (fake omp, recorded rpc-turn.jsonl)
```

Workspace data (in the user's course folder, not this repo): `.kyoshi/config.json`, `.kyoshi/notebooks/<id>.json` (authoritative) + `<id>.md` (export, rewritten every save), `.kyoshi/sessions/<nbId>/` (omp session).

## Data flow: one learner prompt

1. `Composer` → `postPrompt` (`web/src/api.ts`) → `POST /api/notebooks/:id/prompt` (`http.ts`).
2. `TurnRunner.startPrompt` creates a `Turn{kind:"prompt"}` + prompt cell, saves, broadcasts `cell`/`turn`/`meta`, ensures omp, sends the text.
3. `OmpProcess` (spawned with `--system-prompt omp/prompts/<mode>.md --tools read,grep,glob,task,web_search -e <pkg>`) streams frames; `TurnRunner.onFrame` folds them:
   - `message_update`/`text_delta` → appends to the current streaming content cell (`dirty()` batches `cell` broadcasts every 50 ms, persist every 1 s).
   - `tool_execution_*` → `turn.activity` (the "Consulted N sources" line).
   - `host_tool_call` → `runHostTool(call, turnRunner)` (`tools.ts`) → e.g. `addQuestion` creates a question cell and closes the streaming content cell so later text starts a new one.
4. `finishTurn` settles statuses, drops empty content cells, saves, broadcasts.
5. `GET /api/notebooks/:id/events` (SSE) sends a `snapshot`, then every `ServerEvent`; `useNotebook` upserts cells by id; `App` renders top-level cells in `CellFrame` and children in `Thread`.
6. Answers: `respond` → `POST /cells/:cellId/response` → `TurnRunner.answer` grades, saves, broadcasts; when every question of the turn is answered, an `answers` turn sends the agent a `[kyoshi] The learner answered…` message.

Full route table and test inventory: `references/routes-and-tests.md`.

## Commands

| Task | Command |
|---|---|
| Tests | `bun test` |
| Typecheck (server + web + tests) | `bunx tsc -p .` |
| Build web (served by `kyoshi serve` from `dist/web`) | `bun run build:web` |
| Web dev server (proxies `/api` → 127.0.0.1:4777) | `bun run dev:web` |
| Run against a workspace | `bun /path/to/kyoshi/bin/kyoshi.ts serve --port 4790` with cwd = a folder containing `.kyoshi/` |

After web changes: `bun run build:web` and reload the page — no server restart needed. Server changes need a restart.

## Conventions

- Tabs, double quotes, TS strict, no emit. Server/test imports use explicit `.ts` extensions (`"../shared/types.ts"`); web imports use `@shared/...` without extension.
- `src/shared` must stay browser-safe (no `node:` imports) — it is bundled into the web app.
- Cell kinds are modular: logic in `src/shared/cells/<kind>.ts`, view + CSS in `web/src/cells/<kind>/`. Never add `if (cell.kind === …)` dispatch in shared code; extend the kind's `CellModel` instead. Turn-protocol code in `turns.ts` and `App.tsx` may still special-case `prompt`/`content`/`question`.
- CSS: plain CSS with design tokens (`var(--strong)`, `--mut`, `--line`, `--raise`, `--you-bg`, `--divider`…; `.dark` overrides on `<html>`). Colocate component CSS and import it from the component. Tailwind utilities are fine inline in JSX; no `@apply`. Light AND dark must both look right.
- Markdown anywhere goes through `<Markdown>` (`web/src/md/Markdown.tsx`): `$…$` inline, `$$` on its own lines for display, ```` ```mermaid ```` fences render diagrams, `> [!note]` callouts, `/source/<path>#L1-L5` links open the preview pane.
- Mutating server state: change the in-memory notebook, `await this.save()` (serialized through `saveChain`), then `broadcast(...)`. Never write the notebook file directly.
- `TurnRunner.busy` covers more than a running turn (queued/pending answers, mode/agent changes); new mutations that race omp should respect it and return `TurnError(409, …)`.

## Verification (expected before calling work done)

1. `bunx tsc -p .` and `bun test` green.
2. `bun run build:web`.
3. Serve a real workspace and look at it: open `http://127.0.0.1:<port>/#/nb/<id>` in a browser, screenshot light and dark (`localStorage.theme = "dark"` then reload). Notebooks live in `<workspace>/.kyoshi/notebooks/*.json`; pick one containing the cell kinds you touched.
4. Update `KYOSHI_PLAN.md` when behavior/spec changes.

## Gotchas

- Heading anchors `${cellId}-h${i}` are assigned in `ContentView` after render and must match `contentModel.outline`; other kinds anchor at `cell-<id>`.
- Threads are one level deep; outline and export only number top-level cells.
- `normalizeNotebook` (store.ts) backfills fields on legacy notebooks at every load boundary — add defaults there when you add a required notebook field.
- `Markdown` rewrites single-line `$$x$$` to the multi-line form; Streamdown tables have an inline 300 px max-height overridden in styles.css.
- Hitting `/events` or a runner for an unknown notebook id creates a fresh "Untitled notebook".
- omp is spawned with `--no-skills --no-rules --no-extensions` except `-e <pkg>`: the teacher only knows what `omp/prompts/*.md`, `omp/agents/*.md` and host-tool descriptions tell it.
