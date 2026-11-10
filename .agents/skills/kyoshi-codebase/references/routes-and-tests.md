# Routes, events, tests

## HTTP routes (`src/server/http.ts`)

Every non-GET request needs an `Origin` whose host matches `Host`. `Host` must be `localhost`, `127.0.0.1` or `*.localhost`. Errors come back as `{error}` with the `TurnError` status.

| Method | Path | Handler / purpose |
|---|---|---|
| GET | any non-`/api` path | static `dist/web`, SPA fallback to `index.html` |
| GET | `/api/workspace` | `{root, name, notebooks}` |
| POST | `/api/notebooks` | create notebook → 201 |
| GET | `/api/notebooks/:id` | load notebook |
| PATCH | `/api/notebooks/:id` | `{title?, teachingMode?}` → `TurnRunner.updateMetadata` (mode change respawns omp on next prompt) |
| DELETE | `/api/notebooks/:id` | 409 if busy; kills omp, removes json/md/session → 204 |
| POST | `/api/notebooks/:id/prompt` | `{text, parentId?, quote?}` → `startPrompt` → 202 `{turnId}` |
| POST | `/api/notebooks/:id/abort` | abort running turn → 204 |
| POST | `/api/notebooks/:id/cells/:cellId/response` | question answer → `TurnRunner.answer` → updated cell |
| GET | `/api/notebooks/:id/events` | SSE: `snapshot`, then `ServerEvent`s, `: ping` every 15 s |
| GET/PATCH | `/api/notebooks/:id/agent` | live omp status / `{model?, thinking?, fast?}` |
| GET | `/api/notebooks/:id/agent/models` | omp model catalog |
| POST | `/api/notebooks/:id/agent/default` | persist current model/effort to `.kyoshi/config.json` |
| GET | `/api/sources` | course-file list (skips dotfiles, node_modules; max 5000) |
| GET | `/api/sources/raw?path=` | raw file with sandbox CSP (HTML as text/plain attachment) |
| GET | `/api/sources/assets/<path>` | asset types only, for sandboxed HTML previews |

## ServerEvent (`src/shared/types.ts`)

`snapshot{notebook}` · `cell{cell}` (upsert by id) · `turn{turn}` · `meta{meta}` · `agent{agent}`. The client reducer is `useNotebook.ts`; a new cell kind needs no new event — `cell` carries any `Cell`.

## omp RPC (`src/server/omp.ts`)

Spawn: `omp --mode rpc --no-title --no-extensions --no-skills --no-rules --no-lsp --cwd <root> --session-dir <dir> --tools read,grep,glob,task,web_search --system-prompt <pkg>/omp/prompts/<teacher|teacher-adhd>.md -e <pkg> --approval-mode yolo [--model] [--thinking]`.

`start()` waits for `ready`, then sends `set_event_filter`, `open_session`, `set_host_tools` (from `TOOL_DEFS`). Frames: `response` → pending sends; `prompt_result`/`session_settled` → prompt outcome; `host_tool_call` → handler → `host_tool_result`; everything else → `TurnRunner.onFrame`. Idle-killed after 15 min.

## Tests (`bun test`)

| File | Covers |
|---|---|
| `workspace.test.ts` | init idempotence/refusals, `findWorkspace`, config errors, `openSource` guards |
| `store.test.ts` | Markdown export shape (per kind via `cellModels`), json+md round trip, legacy defaults, malformed files, delete |
| `outline.test.ts` | headings outside fences, thread exclusion, `threadCount` |
| `grading.test.ts` | MQ grammar, `gradeMcq`/`gradeShort`, `validateQuestion` |
| `examiner-schema.test.ts` | `omp/agents/examiner.md` output schema equals pose_question params |
| `obsidian.test.ts` | source-pane wikilinks/embeds/frontmatter |
| `turns.test.ts` | `FakeOmp` replaying frames (incl. `host_tool_call`) into `TurnRunner`; content splitting; answers turn; mode-change races |
| `http.test.ts` | guards, CRUD, SSE, sources/CSP, busy/abort/delete, mcq round trip, agent prefs |

Fixtures: `fixtures/rpc-turn.jsonl` (recorded real turn), `fixtures/fake-omp.ts` (fake RPC binary used by http tests), `fixtures/capture.ts` (re-records the jsonl against real omp; implements `HostToolTarget` too).

Test style: drive behavior through public entry points (`TurnRunner` with hand-written frames, `renderNotebookMarkdown`, `extractOutline`, HTTP). Don't pin wording or wiring.
