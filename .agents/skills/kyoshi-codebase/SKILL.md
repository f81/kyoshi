---
name: kyoshi-codebase
description: Map of Kyoshi (Bun CLI + HTTP server driving workspace-configured ACP agents, React notebook web app). Read before changing src/, web/, prompts/ or test/ — data flow, layout, conventions, verification and gotchas.
---

# Kyoshi codebase

Kyoshi is a global Bun/TS CLI (`kyoshi init`, `kyoshi serve`) serving a per-workspace notebook teacher. Each notebook drives one ACP stdio agent; the workspace's `.kyoshi/config.json` selects `agentCommand`. There is no default agent: it is `null` until chosen from Kyoshi's agent list (`agents.json`, fetched from the repo's `main` branch with the bundled copy as fallback) in the web app, with `kyoshi init --agent`, or as a custom command. Keep the code harness-neutral (no agent-specific defaults or names). The spec is `KYOSHI_PLAN.md`; keep it in sync when behavior changes.

Building or changing a notebook cell kind → also read `skill://kyoshi-cells`.

## Layout

```
bin/kyoshi.ts            CLI entry → src/cli/main.ts (init / serve / help)
src/server/              Bun HTTP server (runs only under Bun)
  http.ts                routes, Host/Origin guards, SSE, static dist/web
  turns.ts               TurnRunner: agent events into cells, answers, persistence, broadcasts
  acp.ts                 AcpProcess: configured command, ACP sessions, model/config capabilities
  agent-registry.ts      AgentRegistry: agents.json listing + the command each runs here (never installs)
  agent.ts               normalized transport-independent events and host-tool types
  mcp.ts, mcp-bridge.ts   protected loopback tool handler + ACP-launched stdio MCP bridge
  tools.ts               host tools the agent can call (pose_question, grade_response, show_slide in decks)
  store.ts               NotebookStore: .kyoshi/notebooks/<id>.json + Markdown export <id>.md
  sources.ts             workspace file listing / raw / assets for the preview pane
  workspace.ts           .kyoshi/ init, config.json, server.lock
src/shared/              browser-safe; imported by server AND web (alias @shared)
  types.ts               Notebook, Turn, Cell union, ServerEvent, AgentStatus…
  workspace-agent.ts     agent setting constants, AGENT_NOT_CONFIGURED, settings/registry payload types
  cells/                 one module per cell kind (type + CellModel) + registry
  outline.ts             left-rail outline (delegates per kind to cellModels)
  deck.ts                decks: groupSlides, slideStatus, validateSlide
  grading/               gradeMcq, gradeShort, validateQuestion, mq.js (math answer grammar)
  math/                  $-delimiter reader/normalizer shared with the web renderer
web/src/                 Vite + React 19 + Tailwind v4 app
  main.tsx, App.tsx      shell: WorkspacePanes(LeftRail | notebook | SourcePane), cell list, threads, composer
  useNotebook.ts         EventSource → reducer over ServerEvent
  api.ts                 fetch wrappers for every route
  actions.tsx            NotebookActions context: ask, askSelection, respond, setAnchor
  ask.ts                 AskAnchor, rootIdOf
  cells/                 cell chrome + one folder per kind (view + css) + registry.ts
  deck/                  DeckView: one-slide-at-a-time stage for `format: "deck"` notebooks
  components/            Header, WorkspaceSettings, AgentControls, LeftRail, Composer, SourcePane, FileFinder…
  md/                    Markdown (Streamdown + KaTeX + shiki + mermaid), md-blocks, obsidian source renderer
  styles.css             design tokens, base, prose (.prose-k), shell, composer, panes
prompts/                 teacher.md / teacher-adhd.md, sent with new ACP sessions' first prompt; deck.md appended in decks
test/                    bun suites + fixtures (fake ACP agent, historical normalized rpc-turn.jsonl)
```

Workspace data: `.kyoshi/config.json`, `.kyoshi/notebooks/<id>.json` (authoritative) + `<id>.md` (rewritten export), `.kyoshi/sessions/<nbId>/acp-session.json` (session identity). Agents own their transcripts. UI command changes close idle agents without a restart or cell loss; changing commands while any notebook is busy returns 409.

## Data flow: one learner prompt

1. `Composer` → `postPrompt` (`web/src/api.ts`) → `POST /api/notebooks/:id/prompt` (`http.ts`).
2. `TurnRunner.startPrompt` creates a running turn and prompt cell (or stages an Ask revision), saves/broadcasts, ensures the configured agent, then sends the prompt.
3. `AcpProcess` performs ACP initialization/session setup, exposes notebook tools as MCP, and normalizes streamed updates; `TurnRunner.onFrame` folds them:
   - `message_update`/`text_delta` → appends to the current streaming content cell (`dirty()` batches `cell` broadcasts every 50 ms, persist every 1 s).
   - `tool_execution_*` → `turn.activity` (the "Consulted N sources" line).
   - MCP `tools/call` → `runHostTool(call, turnRunner)` (`tools.ts`) → e.g. `addQuestion` creates a question cell and closes the streaming content cell.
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

After web changes: `bun run build:web` and reload the page — no server restart needed. Server changes need a restart. `dist/web` is committed (users install from `main` with `bun add -g github:f81/kyoshi`); commit the rebuild with any change to `web/` or `src/shared`, or the `Web build` GitHub Action fails.

## Conventions

- Tabs, double quotes, TS strict, no emit. Server/test imports use explicit `.ts` extensions (`"../shared/types.ts"`); web imports use `@shared/...` without extension.
- `src/shared` must stay browser-safe (no `node:` imports) — it is bundled into the web app.
- Cell kinds are modular: logic in `src/shared/cells/<kind>.ts`, view + CSS in `web/src/cells/<kind>/`. Never add `if (cell.kind === …)` dispatch in shared code; extend the kind's `CellModel` instead. Turn-protocol code in `turns.ts` and `App.tsx` may still special-case `prompt`/`content`/`question`.
- CSS: plain CSS with design tokens (`var(--strong)`, `--mut`, `--line`, `--raise`, `--you-bg`, `--divider`…; `.dark` overrides on `<html>`). Colocate component CSS and import it from the component. Tailwind utilities are fine inline in JSX; no `@apply`. Light AND dark must both look right.
- Markdown anywhere goes through `<Markdown>` (`web/src/md/Markdown.tsx`): `$…$` inline, `$$` on its own lines for display, ```` ```mermaid ```` fences render diagrams, `> [!note]` callouts, `/source/<path>#L1-L5` links open the preview pane.
- Mutating server state: change the in-memory notebook, `await this.save()` (serialized through `saveChain`), then `broadcast(...)`. Never write the notebook file directly.
- `TurnRunner.busy` includes queued/pending answers and mode/agent changes; mutations that race the agent must respect it and return `TurnError(409, …)`.

## Verification (expected before calling work done)

1. `bunx tsc -p .` and `bun test` green.
2. `bun run build:web`.
3. Serve a real workspace and look at it: open `http://127.0.0.1:<port>/#/nb/<id>` in a browser, screenshot light and dark (`localStorage.theme = "dark"` then reload). Notebooks live in `<workspace>/.kyoshi/notebooks/*.json`; pick one containing the cell kinds you touched.
4. Update `KYOSHI_PLAN.md` when behavior/spec changes.

## Gotchas

- Decks (`notebook.format === "deck"`, fixed at creation) reuse the notebook data model: a `slide` cell starts each slide and owns the cells after it. `TurnRunner.deckTurn` holds prose in prompt/Continue turns, enforces one `show_slide` per turn, and stages a composer question (`slideId`) until the agent revises the slide or shows a detour slide. Spec: `KYOSHI_PLAN.md` §5.1.

- Heading anchors `${cellId}-h${i}` are assigned in `ContentView` after render and must match `contentModel.outline`; other kinds anchor at `cell-<id>`.
- Threads are one level deep; outline and export only number top-level cells.
- `normalizeNotebook` (store.ts) backfills fields on legacy notebooks at every load boundary — add defaults there when you add a required notebook field.
- `Markdown` rewrites single-line `$$x$$` to the multi-line form; Streamdown tables have an inline 300 px max-height overridden in styles.css.
- Hitting `/events` or a runner for an unknown notebook id creates a fresh "Untitled notebook".
- ACP has no portable system-prompt override: teaching instructions and notebook context go in the first prompt of a new session. The configured agent retains its own system rules/tools and runs with local user permissions; this is not a sandbox. Only advertised model/thinking/fast controls are shown.
