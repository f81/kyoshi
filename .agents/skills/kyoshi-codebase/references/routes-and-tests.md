# Routes, events, tests

## HTTP routes (`src/server/http.ts`)

Every non-GET request needs an `Origin` whose host matches `Host`. `Host` must be `localhost`, `127.0.0.1` or `*.localhost`. Errors come back as `{error}` with the `TurnError` status.

| Method | Path | Handler / purpose |
|---|---|---|
| GET | any non-`/api` path | static `dist/web`, SPA fallback to `index.html` |
| GET | `/api/workspace` | `{root, name, notebooks}` |
| GET/PATCH | `/api/workspace/settings` | `{agentCommand}` (`null` until chosen); PATCH `{agentCommand}` or `{agentId}` (listed agent already on PATH; Kyoshi never installs); atomically save and replace idle agents; 409 if workspace busy |
| GET | `/api/agents` | `agents.json` agents with how each runs here (`RegistryAgent[]`); 502 when no list loads |
| POST | `/api/notebooks` | create notebook → 201 |
| GET | `/api/notebooks/:id` | load notebook |
| PATCH | `/api/notebooks/:id` | `{title?, teachingMode?}` → `TurnRunner.updateMetadata` (mode change replaces the agent session) |
| DELETE | `/api/notebooks/:id` | 409 if busy; kills agent, removes json/md/session record/attachments → 204 |
| POST | `/api/notebooks/:id/prompt` | `{text, parentId?, quote?, attachments?:[{name,mimeType,data}]}` → `startPrompt` (stores files in `.kyoshi/attachments/<id>/`) → 202 `{turnId}`; 409 `agent_not_configured` with no agent |
| POST | `/api/notebooks/:id/abort` | abort running turn → 204 |
| POST | `/api/notebooks/:id/cells/:cellId/response` | question answer → `TurnRunner.answer` → updated cell |
| GET | `/api/notebooks/:id/events` | SSE: `snapshot`, then `ServerEvent`s, `: ping` every 15 s |
| GET/PATCH | `/api/notebooks/:id/agent` | live ACP status/capabilities / `{model?, thinking?, fast?}` |
| GET | `/api/notebooks/:id/agent/models` | advertised agent model catalog |
| POST | `/api/notebooks/:id/agent/default` | persist current model/effort to `.kyoshi/config.json` |
| GET | `/api/sources` | workspace file list `{path, size, modified}` (skips dotfiles, node_modules; max 5000) |
| GET | `/api/sources/raw?path=` | raw file with sandbox CSP (HTML as text/plain attachment; PDF unsandboxed, see KYOSHI_PLAN.md) |
| GET | `/api/sources/assets/<path>` | asset types only, for sandboxed HTML previews |
| GET | `/api/attachments/<nbId>/<file>` | stored prompt attachment (same CSP/type handling as assets) |

## ServerEvent (`src/shared/types.ts`)

`snapshot{notebook}` · `cell{cell}` (upsert by id) · `turn{turn}` · `meta{meta}` · `agent{agent}`. The client reducer is `useNotebook.ts`; a new cell kind needs no new event — `cell` carries any `Cell`.

## ACP (`src/server/acp.ts`, `mcp.ts`, `mcp-bridge.ts`)

Launch the workspace's `agentCommand` directly as quoted argv in the workspace root. Initialize ACP v1; load a matching saved session when supported or create one with Kyoshi's MCP stdio server. Session setup is bounded; loading replay cannot create duplicate cells. New sessions receive the selected teacher prompt and current notebook JSON. Text/tool updates normalize into the turn runner's events; model/thinking/fast controls map only advertised ACP config options.

MCP stdio requests reach a bearer-protected loopback handler, then `runHostTool`. No notebook mutations outside an active uncancelled prompt. Cancel sends `session/cancel`; an agent that ignores it is killed after five seconds. Graceful close ends stdin with a bounded kill fallback. Session records include command and teaching mode so another provider cannot reuse the wrong conversation.

## Tests (`bun test`)

| File | Covers |
|---|---|
| `workspace.test.ts` | init idempotence/refusals, `--agent` seeding, `findWorkspace`, config errors, `openSource` guards |
| `agent-registry.test.ts` | list parsing guards, PATH lookup (binary, `npx.bin`, `system`) vs not installed, manual entries, bundled-list fallback, platform availability |
| `store.test.ts` | Markdown export shape (per kind via `cellModels`), json+md round trip, legacy defaults, malformed files, delete |
| `outline.test.ts` | headings outside fences, thread exclusion, `threadCount` |
| `grading.test.ts` | MQ grammar, `gradeMcq`/`gradeShort`, `validateQuestion` |
| `acp.test.ts` | real child stdio/MCP, capabilities, session replay, cancel/exit/auth, file containment, tool errors, prompt attachments (stored files, image/resource_link blocks, paths in text) |
| `obsidian.test.ts` | source-pane wikilinks/embeds/frontmatter |
| `file-tree.test.ts` | file-finder tree: folders first, natural order, in-place expansion, sort keys |
| `turns.test.ts` | `FakeAgent` replaying frames (incl. `host_tool_call`) into `TurnRunner`; content splitting; answers turn; mode-change races |
| `http.test.ts` | guards, CRUD, SSE, sources/CSP, busy/abort/delete, mcq round trip, agent prefs, no-agent refusal + listed-agent choice |

Fixtures: `fixtures/rpc-turn.jsonl` (historical normalized events), `fixtures/fake-acp.ts` (deterministic ACP/MCP agent for transport/HTTP tests), `fixtures/capture.ts` (records normalized events from a real configured ACP command).

Test style: drive behavior through public entry points (`TurnRunner` with hand-written frames, `renderNotebookMarkdown`, `extractOutline`, HTTP). Don't pin wording or wiring.
