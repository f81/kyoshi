# Kyoshi: a per-workspace notebook teacher with configurable ACP agents

## Context
Build `kyoshi`, a global Bun CLI. `kyoshi init` creates `.kyoshi/` in the current folder. `kyoshi serve` starts a local web app where the learner talks to a teacher agent. The conversation is a **notebook of cells**, not a chat log:
- The agent writes lessons, examples and practice questions as markdown cells, with first-class KaTeX.
- An outline lets the learner jump to any earlier cell and ask about it, or about a selected passage. Ask integrates the clarification into the relevant passage of that existing cell; it does not append a reply or create a thread.

Kyoshi has no default agent or preferred harness. Each workspace chooses an ACP command in `.kyoshi/config.json` (`agentCommand`, `null` until chosen): picked from Kyoshi's own agent list (`agents.json`) in the web app (only agents already installed on this machine can be chosen; Kyoshi never installs or downloads agents), set with `kyoshi init --agent "<command>"`, or typed as any ACP command (e.g. `opencode acp`, `grok agent stdio`, `omp acp`). The agent retrieves course material from the workspace folder. Commands and quoted arguments are launched directly, not interpreted as shell scripts.

What to take from each source:
- **mcpq** (`mcpq.py`): the per-folder state model, the math short-answer grader, and the question-writing doctrine.
- **learnharness**: the Streamdown + KaTeX pipeline and the teacher prompt corpus.
- **Portfolio** (`portfolio-hugo`): visual design, fonts and tokens.

## Verified facts this plan relies on

**ACP compatibility.** The installed OMP 18.16.0 and OpenCode 2.2.2 both accept ACP v1 `initialize`, `session/new`, and `session/load`. Their model and thinking selectors are advertised through `configOptions`; model IDs are opaque strings and may contain slashes. Kyoshi uses the official `@agentclientprotocol/sdk` stable v1 entrypoint. Grok uses `grok agent stdio`; initialization and session creation are verified with four advertised models and thinking controls.

**Notebook tools.** ACP sessions receive an MCP stdio server named `kyoshi`. Its bridge calls an authenticated loopback server in the Kyoshi process, where tools create questions, record grading feedback, show tensor diagrams, and stage Ask revisions. No agent-specific extension or private RPC protocol is required.

**Agent list.** `agents.json` was seeded from the ACP registry (`cdn.agentclientprotocol.com/registry/v1/latest/registry.json`, 45 agents) and the agents page (`agentclientprotocol.com/get-started/agents`, adding 27 agents absent from the registry, with commands where the page gives them), plus omp; Kyoshi no longer reads either source. Registry distributions are `npx` (an npm package and args), `uvx` (a Python package and args), or `binary` (per-platform `{archive, cmd, args?, env?, sha256?}` keyed `darwin-aarch64`, `linux-x86_64`, `windows-x86_64`, …). Kyoshi uses only the launch fields (`npx.bin`, a binary target's `cmd` basename, `args`, `env`); `archive` and `sha256` are informational. Verified: `grok agent stdio`, `mcode acp`, `omp acp` answer ACP `initialize`.


**mcpq grader** (`mcpq.py:1337-1880`, the `MATH_JS` raw string):
- It is an IIFE: `const MQ = (() => { … return {parse, describe, grade, keys, keyTex, checkKey, logName, evaluate, tex, toPy, valueTex, MathError}; })();`. It has no DOM dependency.
- `grade(q, input) -> {ok, exact, error?, msg?, empty?}`, where `q = {id, answers: string[], tolerance?: {abs}|{rel}, log?: "e"|"2"|"10"}`.
- `checkKey(src, log) -> null | errorString`.
- `tex(ast, logBase)`.
- The key grammar is in the `SPEC` short-answer section (`mcpq.py:35-424`): quoted text keys, numeric keys, and symbolic single-letter variables.

**learnharness rendering:**
- `components/ai-elements/message.tsx:330-400` defines `streamdownPlugins = { cjk:{…remarkPluginsAfter:[…, remarkBreaks]}, code, math: createMathPlugin({ singleDollarTextMath: true }) }`. It wraps `<Streamdown plugins components={mdComponents}>{transformMathDelimiters(children)}</Streamdown>`.
- Pure helpers:
  - `src/core/math-delims.ts` (121 lines): `transformMathDelimiters`, `repairMathForDisplay`.
  - `src/core/content-reader.ts` (215 lines): imports `katex`, `mdast-util-from-markdown`, `mdast-util-math`, `micromark-extension-math`.
- `components/md-blocks.tsx` (472 lines) imports app-only modules: `session-overlay`, `ui/hint`, `focus-hygiene`.
- `components/mermaid-render.ts` is 42 lines.

**Portfolio design:**
- Everything lives in `assets/css/main.css`: tokens `:root` at 13-62 and `.dark` at 64-110; base rules at 113-190.
- Fonts are in `assets/fonts/`: `geist-sans-latin-{400,500,600}-normal.woff2` and `jetbrains-mono-latin-{400,500}-normal.woff2`.
- Dark mode is a `.dark` class on `<html>`, stored in `localStorage.theme` and applied by a pre-paint script. Light is the default.
- Look: a 48rem column, no shadows, 0.75rem-radius cards with a 1px `--card-border`, a 70px grid background (`layouts/partials/grid-background.html`), uppercase 12px section labels with `0.1em` tracking, and 600-weight titles with `-0.025em` tracking.

## Approach
Runtime is Bun ≥1.2 with a `#!/usr/bin/env bun` shebang, and nothing else. The package is named `@f81/kyoshi` but is not on the npm registry: users install it globally straight from the GitHub repo's `main` branch (`bun add -g github:f81/kyoshi`, updated with `bun update -g @f81/kyoshi`), or `bun link` from a checkout; the command is `kyoshi` either way. Bun runs no build step for git installs, so the built web app `dist/web` is committed (see step 1). Do the steps in order; each one leaves `bun test` green.

### 1. Repo skeleton and package
- **`package.json`:**
  - `"name":"@f81/kyoshi"`, `"type":"module"`, `"bin":{"kyoshi":"bin/kyoshi.ts"}`, `"engines":{"bun":">=1.2"}`, plus `repository`/`homepage`/`bugs` pointing at `github.com/f81/kyoshi`.
  - Scripts: `"dev:web":"vite --config web/vite.config.ts"`, `"build:web":"vite build --config web/vite.config.ts"`, `"typecheck":"tsc -p ."`, `"test":"bun test"`.
  - Dependencies: only `@agentclientprotocol/sdk` — the one package the server imports at runtime. Everything the web app uses is bundled into `dist/web` at build time, so it is a dev dependency.
  - Dev dependencies: `vite`, `@vitejs/plugin-react`, `tailwindcss@^4`, `@tailwindcss/vite`, `typescript`, `@types/bun`, `@types/react`, `@types/react-dom`, and the web bundle's `react@^19`, `react-dom@^19`, `streamdown@^2.5`, `@streamdown/math@^1.0.2`, `@streamdown/code@^1.1.1`, `@streamdown/cjk@^1.0.3`, `remark-breaks@^4`, `katex`, `mermaid@^11`, `mdast-util-from-markdown@2.0.3`, `mdast-util-gfm`, `mdast-util-math@3.0.0`, `micromark-extension-gfm`, `micromark-extension-math@3.1.0`, `yaml`, `lucide-react`.
  - Keep the `katex` pin and `"overrides":{"katex":"$katex"}`, which pins katex 0.18.2 for `@streamdown/math`.
- **`dist/web` is committed.** A git install gets the repository as committed and Bun installs no dev dependencies for it, so `main` must carry a current build: after any change the web app bundles (`web/`, `src/shared`), run `bun run build:web` and commit `dist/web` with it. The build is deterministic; `.github/workflows/web-build.yml` rebuilds on every push to `main` and pull request and fails when the committed `dist/web` differs.
- **`tsconfig.json`:** strict, `moduleResolution:"bundler"`, `jsx:"react-jsx"`, path alias `@shared/*` → `src/shared/*`.
- **`bin/kyoshi.ts`:** the shebang, then `import { main } from "../src/cli/main.ts"; process.exit(await main(process.argv.slice(2)));`.
- **`.gitignore`:** `node_modules`, `dist`, `*.tgz`, `.DS_Store`, `graphify-out`.

Layout:
```
bin/kyoshi.ts
src/cli/main.ts             # argv dispatch: init | serve | help | --version
src/server/workspace.ts     # initWorkspace, findWorkspace, readConfig, lock
src/server/store.ts         # notebook CRUD, atomic writes, markdown export
src/server/acp.ts           # AcpProcess: configured stdio agent, sessions, capability mapping
src/server/agent-registry.ts # AgentRegistry: agents.json listing + the command each agent runs on this machine
agents.json                 # maintained agent list, fetched from the repo's main branch
src/server/agent.ts         # normalized transport-independent events and tool types
src/server/mcp.ts           # protected loopback host-tool dispatch
src/server/mcp-bridge.ts    # MCP stdio entrypoint launched by ACP agents
src/server/turns.ts         # TurnRunner: agent events -> cells, SSE fan-out, answer batching
src/server/mcq-verifier.ts  # verifyMcq: fresh ACP blind solve + key/explanation review
src/server/tools.ts         # TOOL_DEFS + handlers (pose_question, grade_response, show_tensor_diagram, revise_cell, show_slide)
src/server/http.ts          # Bun.serve routes, host/origin guard, static SPA
src/server/sources.ts       # workspace file listing + guarded raw reads
src/shared/types.ts         # browser-safe types
src/shared/grading/mq.js    # ported mcpq MATH_JS (+ mq.d.ts)
src/shared/grading/index.ts # gradeMcq, gradeShort, validateQuestion
src/shared/outline.ts       # extractOutline (server export + UI)
src/shared/math/{math-delims.ts,content-reader.ts}  # ported from learnharness
prompts/teacher.md, prompts/teacher-adhd.md   # teaching instructions sent to every agent
prompts/deck.md             # appended to the teaching instructions in decks
src/shared/deck.ts          # groupSlides, slideStatus, validateSlide (decks)
web/src/deck/               # DeckView: the one-slide-at-a-time stage
web/                        # Vite root: index.html, vite.config.ts, src/**, public/fonts/*.woff2
dist/web/                   # build output served by `kyoshi serve`
test/**                     # bun tests + fixtures
```

### 2. Workspace: `kyoshi init` and discovery (`src/server/workspace.ts`, `src/cli/main.ts`)
- **`initWorkspace(dir)`** creates:
  ```
  .kyoshi/
    .gitignore     # "*\n" (hides .kyoshi from git and from agents' gitignore-aware search)
    config.json    # {"version":1,"model":null,"thinking":"medium","port":4777,"agentCommand":null}
    notebooks/     # <id>.json (source of truth) + <id>.md (export)
    sessions/      # <notebookId>/acp-session.json identifies the agent-owned conversation
    attachments/   # <notebookId>/<a_id>.<ext>: files pasted or dropped into the composer (created on first use)
  ```
  - It is idempotent: it creates only what is missing and never overwrites `config.json`, except that `--agent "<command>"` replaces the command of an existing config (other fields kept). An invalid `--agent` command fails before anything is written.
  - It prints `Initialized kyoshi workspace in <abs>/.kyoshi` or `Kyoshi workspace already exists at <abs>/.kyoshi`, and exits 0.
  - If `dir` is `$HOME` or `/`, it prints `Refusing to init in <dir>: pick a folder of course material.` and exits 1.
  - `kyoshi init [dir] [--agent "<command>"]` defaults to the cwd. Without `--agent`, a new workspace prints that the web app will ask for an agent.
- **`findWorkspace(cwd)`** walks up the ancestors to the first directory containing `.kyoshi/config.json` and returns `{root, kyoshiDir, config}`. If none is found, it prints `No kyoshi workspace found. Run \`kyoshi init\` in your course folder.` and exits 1.
- **Config:** bad JSON or an unknown `version` is an error naming the file. A missing or `null` `agentCommand` means no agent has been chosen. A present command must be a nonempty string, at most 4096 characters, with no NUL. Model/effort defaults apply only when the connected agent advertises the matching model and accepted effort; notebook overrides take precedence.
- **Lock:** `serve` writes `.kyoshi/server.lock` = `{"pid":N,"url":"…"}`.
  - If the lock exists and `process.kill(pid, 0)` succeeds, print `kyoshi is already serving this workspace at <url>` and exit 1.
  - A stale lock is overwritten.
  - The lock is removed on SIGINT, SIGTERM and normal exit.
- **CLI:** argv is parsed by hand, with no dependencies. Commands: `kyoshi init [dir] [--agent "<command>"]`, `kyoshi serve [--port N] [--open]`, `kyoshi help`, `kyoshi --version`. `init` rejects `--port`/`--open`; `serve` rejects `--agent`.
- **`serve`:**
  - Start the web app without requiring any agent binary, or any agent being chosen. Agent startup is lazy and failures are shown in the UI, where the workspace agent remains editable.
  - Port: `--port`, then `config.port`. If it is taken, try the next 19, then any free port the OS assigns.
  - Print `Kyoshi serving <root> at <url>`.
  - `--open` runs `open` on darwin and `xdg-open` elsewhere.

### 3. Shared types (`src/shared/types.ts`)
```ts
export type CellId = string; // "c_" + Date.now().toString(36) + "_" + 6 random hex; notebook ids use "nb_" + same
export interface NotebookMeta { id: string; title: string; teachingMode: "standard" | "adhd"; format: "notebook" | "deck"; createdAt: string; updatedAt: string }
export interface Notebook extends NotebookMeta { version: 1; cells: Cell[]; turns: Record<string, Turn> }
export interface Turn { id: string; kind: "prompt" | "answers" | "continue"; parentId?: CellId;
  status: "running" | "completed" | "aborted" | "error"; error?: string; answersReported?: boolean /* legacy */; after?: CellId /* answered question */;
  edit?: { cellId: CellId; quote?: string; request: string; updated?: boolean };
  activity: { toolCallId: string; tool: string; label: string; status: "running" | "done" | "error" }[] }
interface CellBase { id: CellId; createdAt: string; turnId: string; parentId?: CellId }
export type Cell =
  | (CellBase & { kind: "prompt"; text: string; quote?: { cellId: CellId; text: string } })
  | (CellBase & { kind: "content"; markdown: string; status: "streaming" | "done" | "aborted" | "error" })
  | (CellBase & { kind: "question"; question: Question; response?: QuestionResponse });
export type Question =
  | { type: "mcq"; prompt: string; options: { text: string; correct: boolean }[]; explanation: string }
  | { type: "short"; prompt: string; answers: string[]; tolerance?: { abs: number } | { rel: number }; log?: "e" | "2" | "10"; explanation: string }
  | { type: "grid"; prompt: string; layout: "matrix" | "table"; rows: ({ answers: string[] } | { given: string })[][]; rowLabels?: string[]; colLabels?: string[]; tolerance?; log?; explanation: string } // labels only on a table
  | { type: "order"; prompt: string; sequence: string[]; explanation: string } // sequence in its correct order
  | { type: "match"; prompt: string; choices: string[]; items: { text: string; answer: number }[]; explanation: string } // answer indexes choices
  | { type: "free"; prompt: string; rubric: string; modelAnswer: string }
  | { type: "parts"; prompt: string; parts: QuestionPart[]; rubric?: string; modelAnswer?: string }; // rubric/modelAnswer iff a part is free
export type QuestionPart = AutoItem | { type: "free"; prompt: string }; // AutoItem: the mcq, short, grid, order, and match shapes above
export type QuestionResponse =
  | (AutoResponse & { at: string })
  | { type: "free"; text: string; at: string; feedback?: Feedback }
  | { type: "parts"; answers: PartResponse[]; at: string; feedback?: Feedback };
type AutoResponse = // correct: fully right
  | { type: "mcq"; selected: number[]; correct: boolean }
  | { type: "short"; input: string; correct: boolean }
  | { type: "grid"; inputs: string[][]; marks: boolean[][]; correct: boolean } // given cells: input "", mark true
  | { type: "order"; order: number[]; correct: boolean } // item indexes as arranged
  | { type: "match"; selected: (number | null)[]; correct: boolean }; // one choice per item
type PartResponse = AutoResponse | { type: "free"; text: string };
type Feedback = { verdict: "correct" | "partial" | "incorrect"; markdown: string };
export type ServerEvent =
  | { type: "snapshot"; notebook: Notebook } | { type: "cell"; cell: Cell }
  | { type: "turn"; turn: Turn } | { type: "meta"; meta: NotebookMeta };
```
Cell ordering, revisions, and legacy threading:
- `cells` is kept in insertion order.
- A top-level cell has no `parentId`.
- The thread of cell X is every cell with `parentId === X`, in array order, rendered under X.
- `Turn.edit` records an Ask revision's target, optional selected passage, request, and, only after the revised source commits, `updated:true` with `previous` (the revisable source it replaced). The target keeps its original id, `createdAt`, `turnId`, parent, and array position.
- Ask from a legacy thread revises that exact cell, not its root. Explicit replies using `parentId` without `quote` still reuse the thread root, so legacy threads remain one level deep.

### 4. ACP bridge (`src/server/acp.ts`, `agent.ts`, `mcp.ts`, `mcp-bridge.ts`)
`AcpProcess` runs one configured stdio agent per notebook, with the workspace root as its working directory. Quoted executable paths and quoted/empty arguments are supported; shell expansion, pipelines, and environment assignments are not interpreted (use an executable wrapper or `env NAME=value agent acp` when needed).

**Connection and session lifecycle:**
- Initialize ACP v1, then create a session with the workspace `cwd` and Kyoshi's MCP stdio server. Initialization and session setup have 20-second timeouts. Startup/authentication errors include useful agent stderr; authenticate agents using their own CLI before using them in Kyoshi. The agent process gets `OMP_MCP_TIMEOUT_MS=300000` unless the environment already sets it: some agents' MCP deadline (omp's is 30 s) is shorter than MCQ verification (up to 120 s), and a timed-out `pose_question` still lands while the agent retries.
- Store the session ID, exact command, and teaching mode in `.kyoshi/sessions/<notebookId>/acp-session.json`. Reload only when the command and mode match and the agent advertises `loadSession`; suppress replayed history so it cannot duplicate cells. A failed load is reported to the server log and creates a new session with notebook context.
- A new session's first prompt contains the selected teaching instructions and current notebook JSON before the learner's request. This preserves visible lessons, answers, and grading when changing agents or using one without session loading. ACP has no portable system-prompt override; agent-specific system policies remain in force.
- Text and tool updates are normalized into the turn runner's events. Only notifications for the active session and prompt can affect the running turn. Model/config updates refresh supported controls and context usage where advertised.
- Abort sends `session/cancel`, disables notebook tools immediately, and reports an aborted turn. If the agent does not settle within five seconds, kill it before accepting another turn. Shutdown/command changes close stdin with a bounded grace period; do not delete the agent-owned transcript.

**Notebook MCP tools:**
- The agent launches `bun src/server/mcp-bridge.ts` via its standard ACP `mcpServers` list. The bridge exposes `initialize`, `tools/list`, `tools/call`, and `ping` over newline-delimited JSON-RPC.
- A random bearer token authenticates requests to a loopback-only server. Tools dispatch into the live turn runner only during an active, uncancelled prompt. Invalid/unknown tool calls return MCP errors, not fake success.
- Kyoshi advertises workspace-contained read-only file access and approves read/search/fetch/thought or notebook-tool permission requests once; mutating/execute requests are rejected. Agents that mount MCP tools as shell commands ask for an `execute` grant; Kyoshi approves one only when the command line is a single plain command (no operators, redirections, substitutions, or expansions outside single quotes; quoted arguments may span lines) whose bare program name is a notebook tool, possibly MCP-prefixed (`mcp__kyoshi_pose_question`). The command may end in one quoted heredoc (`mcp__kyoshi_pose_question - <<'EOF'` … `EOF`) whose terminator is the last line, so the JSON arguments arrive on stdin unexpanded; the teaching prompt tells agents to pass arguments this way instead of through a temporary file, and to read the tool's name from their command catalog instead of probing for it with `which`/`type`, which Kyoshi rejects. The file handler shares the source preview's realpath/hidden-path guard. **This is not an agent sandbox:** commands run locally with the user's permissions, and an agent may execute its own tools without consulting the client. Configure only trusted agents.

**Workspace agent setting:**
- Open the header's **Workspace agent settings** gear; it works even when the current command is missing/broken, and the app opens it on load while `agentCommand` is `null`.
- The dialog shows the current command (or "None yet"), then the **Agents** list (search box over name, id, description, and command; agents that run here first, then the rest; each row: name, version, description, the command it runs when known, and a badge — `Current`, `Ready`, `Not installed`, `No command yet`, or `Unavailable` with the reason in place of the description), then an "Or any ACP command" field with Save. Below the agent controls (shown even while settings load or fail), a **Display** section holds a "Show notebook title in header" switch, on by default; turning it off hides the header title (and its rename control) on this browser only, persisted in `localStorage["kyoshi.hide-title"]`. Only `Current`/`Ready` rows can be chosen; choosing never installs or downloads anything. Choosing a row sends `{agentId}` and shows `Saving…` until the server answers; a list load failure shows the reason with Try again, and the custom command still works. No external icons or links load in the dialog.
- With no agent chosen, `POST /prompt` and the notebook agent routes return 409 `agent_not_configured` before creating a turn or cell; the composer keeps the draft and opens the picker. MCQ verification with no agent fails closed.
- `GET /api/workspace/settings` returns `{agentCommand}` (`null` until chosen). `PATCH` accepts `{agentCommand}` or `{agentId}`; it validates the command (or looks up the listed agent's command, refusing one that isn't installed), closes idle agents, atomically preserves other config fields, and applies the new command across all workspace notebooks. Return 409 `workspace_busy` if any notebook is answering or changing agent state. A command update does not delete cells, reload the page, or move notebook scroll position.
- Settings saved through the UI require no server restart. Manual edits to `config.json` are read on the next `kyoshi serve` startup. Existing installations need one restart after upgrading Kyoshi's server code.

**Agent list (`agents.json`, `src/server/agent-registry.ts`):**
- `AgentRegistry` fetches `https://raw.githubusercontent.com/f81/kyoshi/main/agents.json` at most hourly (15 s timeout). When that fails, it logs the reason and uses the `agents.json` shipped in the package, retrying the fetch on the next call. Entries keep the registry format plus two Kyoshi keys: `npx.bin` (the executable the package installs, required for `npx`) and `system {executable, args}` (a CLI from its publisher's own installer). An entry without `distribution` is a manual entry. Parsing requires a non-empty `id`, well-formed args, env names `[A-Za-z_][A-Za-z0-9_]*`, and the launch field (`npx.bin`, binary `cmd`, `uvx.package`, `system.executable`), and drops an entry whose declared distributions all fail.
- `GET /api/agents` lists `RegistryAgent {id, name, version, description, homepage, distribution: "npm"|"python"|"binary"|"system"|"manual", command, missing, unavailable}`. Kyoshi never installs or downloads agents. `command` is set only when the agent runs here: its CLI is on `PATH` (`npx.bin`, e.g. `grok agent stdio` for Grok Build and `mcode acp` for MiniMax Code; this platform's binary target `cmd` basename, falling back to the `-musl` key; a `system` executable), or `uvx <package> <args>` when `uvx` exists. Otherwise `missing` names the executable not on `PATH` and `unavailable` explains it (`omp is not installed; get it from https://omp.sh`), or `unavailable` explains a missing platform build or a manual entry. Listed `env` becomes an `env NAME=value` prefix; arguments are quoted so `splitAgentCommand` reads them back. The picker shows each row's command, searches it, and labels rows with `missing` `Not installed` and manual ones `No command yet`.

**Notebook controls:**
- `GET /api/notebooks/:id/agent` returns model, thinking, fast mode, context usage, prefs/defaults, and advertised capabilities; it starts the configured agent when necessary.
- `GET /api/notebooks/:id/agent/models` returns the agent's advertised model choices. Provider identifies the ACP agent; model ID remains opaque. No per-model thinking efforts are invented.
- `PATCH /api/notebooks/:id/agent {model?:{provider,id}, thinking?, fast?}` applies supported settings in that order and persists notebook overrides. Unsupported/stale choices are rejected or dropped on reconnect. Controls unsupported by the connected agent are hidden.
- `POST /api/notebooks/:id/agent/default` promotes the selected model and effort to workspace defaults. Serialized atomic config writes prevent this from overwriting concurrent command changes.

**Fixtures:** `test/fixtures/fake-acp.ts` is a deterministic stdio ACP agent with real MCP bridge calls; `test/acp.test.ts` covers transport behavior. `capture.ts` records a real ACP turn as normalized events for the historical `rpc-turn.jsonl` replay fixture (override its command with `KYOSHI_AGENT_COMMAND`).


### 5. Turn runner (`src/server/turns.ts`)
`class TurnRunner` has one instance per notebook, kept in a `Map` in `http.ts`. It holds the in-memory `Notebook`, its `AcpProcess`, and the SSE subscribers.

**`startPrompt({text, parentId?, quote?})`:**
- Return 409 `{error:"turn_running"}` while the runner is busy. Reject unknown referenced cells with 400.
- Without `quote`, create `Turn {kind:"prompt", parentId, status:"running", activity:[]}` and a prompt cell, persist, broadcast, and send the model `text`. A `parentId` without a quote retains legacy thread behavior. If the title is still `Untitled notebook`, derive it from the first 60 chars of `text`, cut at a word boundary.
- Presence of `quote` instead creates an edit turn: `Turn {kind:"prompt", edit:{cellId:quote.cellId, quote?:quote.text, request:text}, status:"running", activity:[]}`. An empty selection omits `edit.quote`. Do not create a prompt cell, assistant content cell, or thread, and do not retitle the notebook.
- Resolve the target's full current editable source without truncation: `content.markdown`, `prompt.text`, `question.question.prompt`, or `tensor.caption` (empty when absent). Supply the agent that source and field, the selection, and request, with explicit instructions to integrate its answer using `revise_cell` and preserve unrelated text and learner changes. Do not expose question answers or grading fields as editable source.
- Stage replacements separately from the live notebook. Neither streaming text, intermediate persistence, nor SSE may expose an uncommitted replacement. Ignore assistant text and reject creation/feedback host tools during edit turns.
- On successful model completion with a changed source, persist the replacement and `edit.updated:true` together, then update the live target and broadcast its `cell` before the completed `turn`. Only the allowed source field changes; metadata, other cells, question options/keys/rubrics/responses/feedback, and diagram source remain intact.
- Before committing a changed `question.question.prompt` of a question with options (an `mcq` or `match`, or a `parts` check with such parts), run `verifyQuestion` on the staged question — the revised prompt with the existing options, keys, and explanations — under the turn's abort signal. A rejection fails the edit with `Could not commit revision; the original cell was kept: MCQ verification failed: <error>` and leaves the live notebook untouched. A verifier error, timeout, or unreadable result rejects the same way; there is no fail-open path. "Only the supplied field is editable" still holds, so a prompt revision can only clarify wording, never change the givens or answer to fit the key.
- A completed turn with no effective change becomes an error. A rejected edit with no later successful change, model error, abort, or failed commit leaves the original source intact; surface errors through the edit turn. Stop discards staged replacements, including after several successful tool calls.

**Event fold for ordinary turns.** Every new cell inherits `turn.parentId`. Edit turns retain tool activity but suppress assistant text and `message_end` content creation.
- `message_update` + `assistantMessageEvent.type==="text_delta"`: append `delta` to the turn's current content cell, creating `{kind:"content",status:"streaming",markdown:""}` if there is none.
- An assistant `message_end` with a non-empty current cell: append `"\n\n"`.
- A successful `pose_question` host call:
  - Mark the current content cell `done` and clear the current pointer.
  - Append the question cell. An identical question (same normalized fields) already posted in the running turn is not posted again; the call returns the existing cell id, so an agent retrying a timed-out call cannot duplicate it. The check runs before and after MCQ verification.
  - If the agent has already streamed non-whitespace prose in this turn, close prose for the rest of the turn: ignore later text deltas and `message_end` recaps rather than creating a duplicate reply. Additional practice questions still work. If no prose preceded the question, retain the agent's subsequent explanation so question-first agents do not lose their only reply, and place it above the turn's first question so the question stays the turn's last cell (and its answer is never treated as an earlier question). Reset the prose boundary before starting the next turn.
- `tool_execution_start`, for non-host tools only: push `{toolCallId, tool, label, status:"running"}`.
  - `label` is `read <args.path>`, `grep "<args.pattern>"`, `glob <args.pattern>`, `task <args.agent ?? "task">`, or else the tool name.
- `tool_execution_end`: set `done`, or `error` when `isError`.
- `thinking_delta`: ignored. The UI shows `thinking…` itself.
- When the prompt resolves:
  - Set `turn.status` (`completed`, `aborted`, or `error` with `error.message`) and close the streaming cell as `done`, `aborted` or `error` to match.
  - Delete content cells whose markdown is empty after trim.
  - Persist, broadcast, then run the answer-batch check.
- Coalescing:
  - Send streaming `cell` events at most every 50 ms.
  - Persist at most once per second during streaming, and always at turn end.

**`abort()`:** if a turn is running, cancel the connected agent's prompt. Return 204 either way.

**`answer(cellId, payload)`:**
- 404 if the cell is unknown or not a question.
- 409 `{error:"already_answered"}` if it already has a response. Each question accepts one locked submission.
- 400 `payload does not match question` if the payload type differs from the question's, a `parts` payload has the wrong number of answers or a part answer of the wrong type, an mcq selection holds an index outside the options, grid inputs do not have the grid's shape, an order is not a permutation of the items, or a match selection has the wrong length or an index outside the choices.
- Grade it with `gradeAnswer` (step 7), store it, persist, broadcast.

**Per-answer rule:**
- Every answered question gets its own `answers` turn; nothing waits for the rest of its set.
- After each answer, queue (in notebook order) every answered question not yet reported. Reported = an `answers` turn with `after` = that question, or legacy `turns[question.turnId].answersReported` (old whole-set turns). The sweep also reports answers left waiting under the former whole-set rule.
- Start the next queued answers turn now if idle; otherwise when the running turn resolves.

**`answers` turn:**
- `Turn {kind:"answers", parentId: <question's parentId>, after: <question id>}`, with no prompt cell. Its cells are inserted in place: directly after the question (then after its own latest cell), in the same parent/thread, even when later cells exist. Other turns append. Every `cell` SSE event carries `after` (preceding cell id, `null` = first) so clients insert new cells at the server's position; the web "Thinking…" row also renders below `after`, and auto-scroll only follows growth at the notebook's end.
- Model message:
  ```
  [kyoshi] The learner answered a question.
  Cell <id> (mcq): "<prompt, 200 chars>" — chose: "<chosen option texts joined ' | '>" — <correct|incorrect>; correct: "<correct option texts>"
  | Cell <id> (short): "<prompt>" — answered: `<input>` — <correct|incorrect>; key: <answers joined ', '>
  | Cell <id> (grid): "<prompt, 200 chars>" — <right>/<inputs> cells correct:
     <row label or "row i">[, <column label or "column j">]: `<input>` — <correct|incorrect>; key: <answers joined ', '>   (one line per input cell)
  | Cell <id> (order): "<prompt, 200 chars>" — arranged: "<item>" → "<item>" → … — <correct|incorrect>[; correct order: "<item>" → …]
  | Cell <id> (match): "<prompt, 200 chars>" — <right>/<items> matched:
     "<item>" — chose "<choice>" — correct | incorrect; correct: "<choice>"   (one line per item; "left blank" when unmatched)
  | Cell <id> (free): "<prompt>" — wrote:
     <text, indented 3 spaces>
     → Grade this with grade_response before writing feedback.
  | Cell <id> (parts): "<prompt>"
     (a) mcq: "<part prompt>" — chose: "…" — <correct|incorrect>; correct: "…"     (one line per part, in the single-question formats; a blank
     (b) free: "<part prompt>" — wrote:                                             pick/value/text reads "left blank"; written text indented 6 spaces)
        <text>
     → Grade the written parts with grade_response before writing feedback: one verdict for the whole check, counting the parts graded above.   (only when a part is free)
  Your reply is inserted directly below this question. Say what was right or wrong and why. A correct pick (mcq, match, or order) alone is weak evidence (it may be a guess); it is not proof the step landed. Do not end with a menu of options.
  then exactly one of:
  - <N> other question(s) of this set … still unanswered. Give feedback on this answer only — re-explain the idea if it was missed — and do not continue the lesson or pose new questions yet.
  - This question is earlier in the notebook, above <N> later cell(s) the learner has already seen. Keep the reply about this answer — … Do not continue the lesson past what follows or repeat it.   (N counts later same-parent cells outside the set's own turn and its answers turns)
  - Then continue per your teaching mode — next step if it landed, re-explain differently or break it into smaller steps if it did not.
  ```

### 5.1 Decks (`format: "deck"`)
A deck is a notebook shown one slide at a time (inspired by regexlearn's lessons): one idea, at most one check, then Continue. The format is chosen at creation (`POST /api/notebooks {format}`), fixed for the notebook's life, independent of the teaching mode, and backfilled to `"notebook"` on load. The data model is the same notebook of cells; a `slide` cell (`{title, body}`) starts each slide and owns the cells after it up to the next slide (its check, diagrams, and answer feedback). `groupSlides` (`src/shared/deck.ts`) groups top-level cells this way; a prompt cell becomes the "You asked" chip of the slide after it.

Slides are never written ahead. The runner enforces it:
- **`show_slide`** (deck-only; notebooks' agents don't get it, `hostToolsFor`): `validateSlide` rejects a title over 60 characters, more than 120 words of prose (fenced blocks and display math not counted), or more than one mermaid diagram or display-math block, telling the agent to split the idea. **One slide per turn**; a second call is rejected. A slide is always appended at the end of the notebook, even from an in-place answers turn.
- **Prompt and Continue turns** hold streamed prose off the notebook and reject `pose_question`/`show_tensor_diagram` until `show_slide` is called. Held prose is discarded once a slide is shown; a completed turn that showed none turns its prose into the slide (title from its first heading, else `Notes`), or fails with `The teacher showed no slide.` when there is no prose. Prose after a slide is dropped.
- **Answers turns** keep their feedback prose under the answered question on its slide. The answer message tells the agent that a landed answer stops there (the learner presses Continue) and a miss gets one retry slide with a new check; a question on an earlier slide gets feedback only.
- **Continue / Skip** (`POST /api/notebooks/:id/continue {slideId}` → `TurnRunner.continueDeck`): 409 while busy, 400 for a notebook or unknown slide. A `continue` turn with no prompt cell sends `[kyoshi] The learner finished slide <id> "<title>" and pressed Continue.`, or, with an unanswered check on that slide, `…skipped the check on … (cell <id>) without answering and pressed Skip. Move on, but do not treat that step as learned.`, then asks for the next slide.
- **Composer prompts decide between revising and a detour.** `POST /prompt` with `slideId` (the slide being viewed; no quote, parent, attachments, or leading `/`) stages the prompt cell instead of creating it and pre-stages a revision of that slide's body. The message gives the slide and request and asks the agent to either weave a short answer into the slide with `revise_cell` (e.g. a `> [!note] Refresher` callout) or show a detour slide. The first `revise_cell` sets `turn.edit = {cellId: slideId, request}` (broadcast, so the slide shows its revision card) and the turn commits like an Ask revision, with no prompt cell. The first `show_slide` drops the staged revision, appends the prompt cell, then the slide; `revise_cell` is rejected after that. A turn that does neither keeps the prompt cell.
- Explicit Ask (cell toolbar or selected text) is an ordinary Ask revision of that slide or cell.
- The ACP session record stores `format`; a session is reloaded only when command, teaching mode, and format match. `prompts/deck.md` is appended to the teaching prompt for decks.

### 6. Host tools (`src/server/tools.ts`)
`TOOL_DEFS`:
1. **`pose_question`** (label `Pose question`)
   - Description: `Add a question cell to the notebook. The learner answers it in the UI; answers arrive in a later [kyoshi] message. While teaching, pose exactly one check after the step's explanation; a practice set may hold up to 5. Then end your turn. Give every answer the simplest input that still shows the idea, and written text only when the words are the point: never make the learner type a pick they could click, several values into one box, or a matrix as text. Every mcq and match, including those inside parts, is verified blind before it is published.` (plus the newline-escaping note).
   - Parameters (JSON Schema): `{type:"mcq"|"match"|"order"|"short"|"grid"|"free"|"parts" (required; described as the simplest input that captures the answer, written text last), prompt:string (required, markdown+LaTeX), options?:[{text:string, correct:boolean}], answers?:string[], tolerance?:{abs:number}|{rel:number}, log?:"e"|"2"|"10", layout?:"matrix"|"table", rows?:[[{answers?:string[], given?:string}]], rowLabels?:string[], colLabels?:string[], sequence?:string[], choices?:string[], items?:[{text:string, answer:string}], explanation?:string, parts?:[{type:<any but parts>, prompt, …that type's fields}] (2–6), rubric?:string, modelAnswer?:string}`.
   - Handler: run `validateQuestion`.
     - If there are problems, return `isError:true` with `Invalid question: <problems joined "; ">`.
     - Otherwise `await TurnRunner.addQuestion(question)`, which first runs `verifyQuestion`: `verifyMcq` on every pick (`mcqItems`: an `mcq` as it is; a `match` as a select-all mcq whose options pair every item with every choice (`<item> → <choice>`, correct where the key pairs them) under the prompt plus a note that each item takes exactly one choice; inside `parts`, each `mcq` or `match` part with prompt `<shared setup>\n\n<part prompt>`), in parallel; the first rejection aborts the others. A rejected or failed verification throws before any question cell exists. The tool returns `isError:true` with `Question not published: MCQ verification failed: <error>. Correct the entire question and try again, or use a short/free question.`, where `<error>` starts with `part (b): ` for a part. Nothing is persisted or broadcast.
     - On success return `Question posed as cell <id>; the learner sees it now. Unless you are posing more questions of a practice set, stop: end your turn without writing anything else — no confirmation that you posted it, no note on what comes next.` When no prose preceded the question, the result instead says later text is placed above the question: write the teaching or feedback it follows from (no confirmation), then end the turn once any remaining practice-set questions are posed.
2. **`grade_response`** (label `Grade response`)
   - Description: records the verdict and feedback for a question with written answers: a `free` question, or a `parts` check with a `free` part (one verdict for the whole check, counting its auto-graded parts).
   - Parameters: `{cellId:string, verdict:"correct"|"partial"|"incorrect", feedback:string}`, all required.
   - Errors, each returned with `isError`: `No question with a written answer has id <cellId>; picks and values are graded automatically` (also for a `parts` check without a `free` part) and `Question <cellId> has no answer yet`.
   - Otherwise set `response.feedback = {verdict, markdown: feedback}`, persist, broadcast, and return `Recorded.`

3. **`show_tensor_diagram`** (label `Show tensor diagram`)
   - Parameters: `{title:string, source:string, caption?:string}`; title and source required.
   - Description: when to use it plus `TENSOR_DIAGRAM_SYNTAX` (`src/shared/tensor-diagram.ts`), the full language reference, so the agent needs no other docs.
   - Handler: `parseTensorDiagram(source)`; any errors return `isError` with `Invalid tensor diagram source:` and one `line N: <problem>  →  <line, cut at 80 chars>` per error, so the agent can fix and retry. Parser limits (`TENSOR_DIAGRAM_LIMITS`): 120 lines / 6000 chars, 60 ops, 6 axes per tensor, names ≤ 16 chars, box labels ≤ 24, axis labels ≤ 12. A parsed program is then laid out with `layoutTensorDiagram`; a drawing over 2400×1400 px is rejected with `Tensor diagram too large to read: …` and a hint to split it. Otherwise `TurnRunner.addTensorDiagram` (shares `appendToolCell` with `addQuestion`: closes the streaming content cell, appends, saves, broadcasts) and returns `Tensor diagram shown as cell <id>.`


4. **`revise_cell`** (label `Revise cell`)
   - Parameters: `{oldText:string, newText:string}`, both required; no caller-selected target or field. It is available only during a running Ask revision and always targets that turn's `edit.cellId` and allowed field.
   - Require one unique exact match of `oldText` in the current staged source, including overlapping matches when checking ambiguity. Reject missing/ambiguous matches and identical old/new text with `isError:true`. Empty `oldText` is allowed only for an empty source, such as a tensor with no caption.
   - Replace that passage in the staged source. Multiple calls compose against earlier staged changes, without mutating, saving, or broadcasting the live target. Successful tool output asks the agent to end its turn without a separate reply; final completion performs the commit described above.
   - During a revision, reject `pose_question`, `show_tensor_diagram`, and `grade_response` before they can mutate the notebook.

5. **`show_slide`** (label `Show slide`, decks only): `{title:string, body:string}`, both required. Rules in §5.1. Success returns `Slide shown as cell <id>; the learner sees it now. Pose at most one check for it with pose_question, then end your turn without writing anything else.`

`TurnRunner` is the `onHostToolCall` handler and dispatches on `toolName`. An unknown name returns `isError` with `Unknown host tool <name>`.

### 6.1 Independent MCQ verification (`src/server/mcq-verifier.ts`)
Structural validation (`validateQuestion`) cannot catch a key or explanation that disagrees with the prompt — for example a revised prompt with a stale number, or a distractor that is also defensible. An independent reader that solves the question without the key is the cheapest check for that class of error before the learner sees it.

`verifyMcq(question: Extract<Question, { type: "mcq" }>, options: VerifyMcqOptions): Promise<McqVerification>` is the only runtime export. `VerifyMcqOptions` is `{root, command, signal, timeoutMs?, createAgent?}` with `timeoutMs` a test/advanced override of the 120 s total budget and `createAgent` a test/DI seam that replaces the fresh ACP process; the file also exports the `McqVerification`, `VerifyMcqOptions`, `McqVerifierAgent`, and `McqVerifierAgentOptions` types.

- **Gate placement.** `TurnRunner.addQuestion` awaits `verifyQuestion` (every `mcq` and `match` item, see above) before appending the cell, so no options reach the learner unverified. The Ask revision commit awaits the same check on the staged question — revised prompt with the existing options, key, and explanation — before persisting. `short`, `grid`, `order`, `free`, and `parts` checks without such parts never reach the verifier.
- **Fresh agent, no teaching context.** Each check creates a new `AcpProcess` with the workspace's configured `agentCommand`, a fresh temporary session directory (no history), `hostTools: []` (no Kyoshi/MCP notebook tools), and an empty first-prompt prefix (no teacher prompt). It runs with the user's native agent permissions and is told to use no tools or internet; this is an independent reviewer, not a sandbox. The process is killed and closed, and the temp directory removed, on every exit path.
- **Two phases, no authored key first.** The blind solve gets only the prompt and indexed option texts — no `correct` flags or explanation — and must return `{correctIndexes, solution, ambiguous}`; an empty or out-of-range index set, a repeated index, a missing solution, `ambiguous:true`, or a set different from the authored key set is a rejection. The review then gets the prompt, options, key, and explanation and must return `{valid, reason}`; it rejects a wrong or unjustified key, an explanation that disagrees with the key or implies another answer, options that give the answer away, or multiple defensible answers to a single-answer question. Explicit select-all questions may have multiple correct options; the solver's complete set must match the key.
- **Fail closed.** Empty/malformed output, a missing or invalid field, spawn/agent failure, timeout, abort, ambiguity, solver/key disagreement, or a review rejection all return `ok:false` with a raw reason; `verifyMcq` itself never throws. The caller throws `Error("MCQ verification failed: <reason>")`; `pose_question` surfaces `Question not published: MCQ verification failed: <reason>. Correct the entire question and try again, or use a short/free question.`; the revision path surfaces `Could not commit revision; the original cell was kept: MCQ verification failed: <reason>`. No cell is persisted or broadcast, and no path falls back to publishing unverified.
- **Best effort.** The check catches inconsistencies an independent reader can see; it cannot prove the mathematics or the pedagogy. The prompts say so and require solve-first authoring; this is a second line, not a guarantee.

### 7. Grading (`src/shared/grading/`)
**`mq.js`:**
- Copy `mcpq.py` from line 1337 (after `r"""`) through line 1880 (`})();`) verbatim.
- Change the first line to `export const MQ = (() => {` and append `export default MQ;`.
- Add a header comment citing the source lines.
- **`mq.d.ts`** declares:
  - `grade(q:{id:string;answers:string[];tolerance?:object;log?:string}, input:string): {ok:boolean;exact?:boolean;error?:string;msg?:string;empty?:boolean}`
  - `checkKey(src:string, log?:string): string|null`
  - `parse(src:string): unknown`
  - `tex(ast:unknown, logBase:number): string`

**`index.ts`:**
- `gradeMcq(q, selected)` = `q.options.every((o,i) => o.correct === selected.includes(i))`, i.e. an exact set match like mcpq's `isRight`.
- `gradeShort(cellId, q, input)` = `MQ.grade({id: cellId, answers: q.answers, tolerance: q.tolerance, log: q.log}, input).ok`.
- `gradeAnswer(cellId, question, payload, at)` grades a submission into a `QuestionResponse`, or `undefined` when the payload does not fit. A `parts` payload holds one answer per part; picks use `gradeMcq`, values `gradeShort` with id `<cellId>#<index>` (blank input is incorrect), grid cells `gradeShort` with id `<itemId>@<row>,<col>` and the grid's tolerance/log (blank incorrect; `correct` when every input cell is), an order is correct when it is the identity, a match when every item has its key choice; written text is stored for `grade_response`. `autoVerdict` reads a grid or match with some cells/items right as `partial`; a parts check without written parts is `correct` when every part is, `incorrect` when every part is, else `partial`.
- `validateQuestion(args): {question?: Question; problems: string[]}`:
  - Every type needs a non-empty `prompt`; every type but `free` (and `parts`) needs an `explanation`.
  - mcq: needs ≥2 options with non-empty text, ≥1 correct (`no option is marked correct`). Rejected when the shortest correct option is ≥1.25× and ≥12 characters longer than the longest wrong option (`the correct option is clearly the longest …`), so length is not a giveaway.
  - short: needs ≥1 answer, and each answer must satisfy `MQ.checkKey(a, log) === null`; otherwise report `answer "<a>": <err>`. `log` is kept on the question.
  - grid: `layout` `matrix` or `table`; 1–8 rows of equal length 1–6; each cell exactly one of `{answers}` (keys checked like short, problems prefixed `row i, column j: `) or a non-empty `{given}`; at least two input cells. A matrix takes no labels; a table needs `rowLabels` or `colLabels`, each one per row/column.
  - order: 3–8 distinct non-empty items.
  - match: 2–5 distinct non-empty choices, 2–8 distinct items, each `answer` equal (trimmed) to one choice's text; stored as the choice's index.
  - free: needs `rubric` and `modelAnswer`; `parts` is rejected (`free takes no parts; …`).
  - parts: 2–6 sub-questions (`parts needs 2–6 sub-questions`), each an object validated like its type (no nesting); a `free` part is only its prompt. Part problems are prefixed `part (a): `. `rubric` and `modelAnswer` are required when a part is free and dropped otherwise.
  - A `short` or `free` prompt (or part) is rejected when it matches "which [word] of these / those / the following" (a typed pick: use an mcq, or a match when each listed item takes one of the same choices, plus a free part when the reasoning must be written), or when lines open with `(a)` and later `(b)` (labelled sub-questions behind one input: use a parts check, or a grid for values answered together).
- The server grades authoritatively. The client imports `MQ` only for the live preview.

### 8. Persistence and export (`src/server/store.ts`, `src/shared/outline.ts`)
**Store:**
- `listNotebooks()` reads `notebooks/*.json` and returns metas sorted by `updatedAt` descending.
  - A malformed file is skipped with a stderr warning naming it, and is never deleted.
- `createNotebook()` sets the title to `Untitled notebook`.
- `saveNotebook(nb)` writes `<id>.json.tmp` and then renames it over `<id>.json` (2-space JSON). It also rewrites `<id>.md`.
- `deleteNotebook(id)` kills the notebook's agent, then removes `<id>.json`, `<id>.md`, `sessions/<id>/` and `attachments/<id>/`.

**`renderNotebookMarkdown(nb)`** produces Obsidian-readable markdown that mcpq can parse:
- Frontmatter `title:`.
- Then the top-level cells in order:
  - prompt → `> [!question] You` followed by the quoted text.
  - content → the markdown verbatim.
  - question → `## Q<n>`, then the prompt, then:
    - mcq: `- [x]`/`- [ ]` options and a `> [!explanation]` block.
    - short: `answer: <answers joined ", ">` and the explanation callout.
    - grid: a Markdown table — row labels (or numbers) down the side, column labels (or numbers) across, input cells as their keys in code joined ` or `, given cells as written — and the explanation callout.
    - order: the items as a numbered list in the correct order, and the explanation callout.
    - match: `- <item> → **<choice>**` per item, and the explanation callout.
    - free: `> [!example]- Model answer`.
    - parts: each part as `**(a)** <part>`, followed by its key and explanation for auto-graded parts; then the model answer when a part is free.
    - If answered: `> [!note] Your answer` with a summary (one `**(a)** …` line per part).
- Legacy notebooks: `normalizeNotebook` upgrades a `free` question with string `parts` into a `parts` check of written parts, splitting its joined answer (`**(a)** <part>\n\n<answer>` blocks, `_No answer._` for blanks) back into per-part answers and keeping its feedback. An answer that no longer splits keeps the single written form with the parts listed in the prompt.
- A thread renders after its root as a `> [!quote]- Thread` callout, with each line prefixed `> `.

**`extractOutline(nb): OutlineItem[]`**, where `OutlineItem = {cellId, level:1|2|3, kind:"prompt"|"heading"|"question", text, anchor, threadCount?}`:
- prompt cells: level 1, the first 60 chars, anchor `cell-<id>`.
- content cells: every `^#{1,3} ` heading outside ``` fences, with level equal to the depth, markdown stripped from the text, and anchor `${cellId}-h${i}` (0-based within the cell).
- question cells: level 2, `Q · ` plus the first 50 chars, anchor `cell-<id>`.
- Thread cells are excluded. The root's first item carries `threadCount`.

### 9. HTTP (`src/server/http.ts`, `src/server/sources.ts`)
**Server:** `Bun.serve({hostname:"127.0.0.1", port, idleTimeout:0})`.

**Guard** (ported from mcpq `_host_allowed`, `mcpq.py:5716`):
- The `Host` hostname must be `localhost`, `127.0.0.1` or `*.localhost`; otherwise 403.
- Non-GET requests need an `Origin` host equal to the `Host`; otherwise 403.

**Routes.** Errors are `{error}`.

| Route | Behaviour |
|---|---|
| `GET /api/workspace` | `{root, name: basename(root), notebooks: NotebookMeta[]}` |
| `GET /api/workspace/settings` | `{agentCommand}` for this workspace; `null` until an agent is chosen |
| `PATCH /api/workspace/settings` | `{agentCommand}` or `{agentId}` (`agents.json` id whose CLI is already installed) → persisted settings; 400 invalid command/id type, unknown id, or agent not runnable here; 502 list failure; 409 `workspace_busy` |
| `GET /api/agents` | `{agents: RegistryAgent[]}` from the agent list; 502 with the reason when neither the hosted nor the bundled list loads |
| `POST /api/notebooks` | optional `{format: "notebook" \| "deck"}` → 201 `Notebook`; 400 for another format |
| `GET /api/notebooks/:id` | `Notebook` or 404 |
| `PATCH /api/notebooks/:id` | `{title}` 1-120 chars, else 400 → meta |
| `DELETE /api/notebooks/:id` | 204; 409 while a turn is running |
| `POST /api/notebooks/:id/prompt` | `{text (0-20000 chars; ≥1 without attachments), parentId?, quote?:{cellId,text}, attachments?:[{name,mimeType,data(base64)}], slideId? (decks, §5.1)}` → 202 `{turnId}`; 400 for bad/oversized attachments (max 10, 20 MB each, 50 MB total) or an unknown referenced cell; 409 `turn_running` or `agent_not_configured`; 502 `agent_start_failed: <msg>` |
| `GET /api/attachments/:notebookId/:file` | a stored prompt attachment, with the same sandbox CSP/type handling as `/api/sources/assets` |
| `POST /api/notebooks/:id/continue` | `{slideId}` → 202 `{turnId}` (decks, §5.1); 400 not a deck / unknown slide; 409 `turn_running` or `agent_not_configured` |
| `POST /api/notebooks/:id/abort` | 204 |
| `POST /api/notebooks/:id/cells/:cellId/response` | `{type:"mcq",selected:number[]}` \| `{type:"short",input}` \| `{type:"grid",inputs:string[][]}` \| `{type:"order",order:number[]}` \| `{type:"match",selected:(number\|null)[]}` \| `{type:"free",text}` \| `{type:"parts",answers:(one of the others per part)[]}` → updated cell; 400 `payload does not match question` |
| `GET /api/notebooks/:id/events` | SSE: `snapshot` first, then `ServerEvent`s as `data: <json>\n\n`; `: ping` every 15 s |
| `GET /api/sources` | `{files:[{path,size}], truncated}`, recursive; skips dot-names and `node_modules`; caps at 5000 |
| `GET /api/sources/raw?path=` | `Bun.file` bytes with its content type. The path must stay under `root` after `realpath`, have no segment starting with `.`, and be a file; else 404 |
| `GET /*` | Static files from `<pkg>/dist/web`. Any other non-`/api` path → `index.html`. If `dist/web` is missing → 500 `Web build missing: run bun run build:web` |

### 10. Prompts (`prompts/teacher.md`, `teacher-adhd.md`)
`teacher.md` (standard mode), in order:

1. Preamble: Kyoshi works inside the course folder; its job is to read the material and teach it back, not to point at it.
2. **Mode routing table** by request: *Teach* → tutoring loop; *Answer* → full answer without a mandatory check; *Practice* → up to 5 questions; *Notes* → reference document. An explicit `[kyoshi]` Ask revision overrides these modes: call `revise_cell` to integrate the clarification into the existing passage, preserve unrelated text, and write no separate reply or quiz.
3. **Sources: retrieve, then rewrite.** Use the connected agent's available file-search/read tools; delegate retrieval only when that agent provides subagents. Rewrite in teaching order with course notation; never replace an explanation with a reading list. Inline `/source/<path>#L…` / `#page=` links provide provenance. Never read `.kyoshi/`.
4. The method, condensed from learnharness `system-prompt.md` and `teacher/05-method.md`: understanding over recall, unconditional truths first, "how could I have discovered this?".
5. **Teach mode — the tutoring loop** (from learnharness `teacher/{10-planning,20-teaching,30-question-principles}.md`, without predictions): read everything first; plan a chain of single-idea steps; for multi-step requests open with a short `## Plan: <subject>` list (no approval wait); every reply teaches one complete step (motivation, idea, worked example, pitfall) and then poses exactly one applied, diagnostic `pose_question` check and ends the turn. Branch on the answer: right → next step; right but shaky → fix, new check on the same step; wrong → name the wrong model, re-explain differently, new check; wrong again / don't know → split into sub-steps or back up to a missing prerequisite. No next-step menus; "skip"/"next"/"no quiz" honored; close with `## Summary`.
6. Answer / Practice / Notes mode rules; voice (`shared/10-voice.md`); accuracy (`shared/15-accuracy.md`); answers as the learner model (`shared/16-mental-model.md`, adapted to every input type); formatting (LaTeX incl. the JSON-string `\\` rule, callouts — not foldable —, mermaid, `show_tensor_diagram`).
7. Question fields per type and the short-answer key grammar (short answers and grid cells) in tool-argument form (`answers`, `tolerance`, `log`). **The answer's shape picks the input; written text is the last resort**: one pick among named things → `mcq` (select-all when several apply); several items each taking one of the same choices → `match`; a sequence → `order`; one value → `short`; several values answered together (named quantities, a vector or matrix, a table to complete) → `grid`; reasoning, definitions, derivations, code → `free`, only when the words are the point; several of these in one step → one `parts` check, each part its own type. Never make the learner type a pick, put two values in one box, or write a matrix as text. A pick alone shows no reasoning, so when the reasoning matters add a `free` part; no more than two pick-only checks in a row. Rubrics grade only what the prompt asks.
8. **Question authoring and verification.** Work the problem before writing options, using tools for arithmetic, and make every field follow from that one solution (givens, options, correct flags, keys, explanation, rubric, model answer); a value belongs in `short` (several in a `grid`), never among options. Every `mcq` and `match` (a match as the select-all question of its pairings), including each such part read after its shared setup, is published only after a fresh configured agent — no teacher prompt, notebook history, or Kyoshi tools — solves it blind and then reviews the options, key, and explanation. Publication is fail-closed: any disagreement, ambiguity, verifier error, timeout, or unreadable result rejects it and nothing is added. The same re-verification gates a prompt revision of a question with options against the unchanged options/key/explanation. A rejection is an authoring error: correct the whole question or switch to `short`/`free`; never retrofit the givens to defend a key or treat the rejected question as a learner misconception. The prompt states explicitly that this check is not a guarantee.

`teacher-adhd.md` (ADHD mode) keeps the same tools and contract with smaller cells and lighter presentation, and includes the same teach loop ("one step, one check, then adapt") sized to its cell limits; outside teach mode it teaches directly without mandatory checks. Both prompts explicitly teach the in-place Ask protocol, exact replacement rules, editable-field limits, preservation of learner work, staged commit/abort behavior, prohibition on new cells or grading during revisions, and the solve-first, fail-closed MCQ publication/revision contract above. Both require formal, textbook-style headings (short noun phrases naming the concept; no conversational "you/we", questions, or clause-style titles) in every mode.

`deck.md` is appended to either teaching prompt in decks: a slide is one teach-loop step cut smaller (one idea, about 40–100 words, at most one example, diagram, or display-math block, at most one check); exactly one `show_slide` per turn with no prose outside tools and no teasers of later slides; an optional overview slide of at most five bullets; Continue/Skip/answer branching (right → stop after feedback; wrong → retry slide that re-explains differently; wrong again → smaller sub-step or prerequisite); the revise-in-place vs. detour choice for typed questions; a short summary slide at the end. Both teacher prompts say `show_slide` exists only in decks.

Neither teaching mode requires agent-private subagents or a `task` tool. Notebook tool definitions remain centralized in `src/server/tools.ts` and are exposed through MCP for every ACP agent.

### 11. Web app (`web/`)
**Vite config:** `root:"web"`, `build.outDir:"../dist/web"`, `emptyOutDir:true`, plugins `react()` and `tailwindcss()`, and a dev proxy from `/api` to `http://127.0.0.1:4777`.

**Theme** (`web/src/styles.css`):
- Start with `@import "tailwindcss";` and `@custom-variant dark (&:where(.dark, .dark *));`.
- Paste the portfolio `:root` and `.dark` token blocks verbatim (`main.css:13-110`).
- Paste the base rules from `main.css:113-190` (reset, body, selection, scrollbar, `.container`). Scope `ul, ol {list-style:none}` to `.chrome`, so that prose lists keep their markers.
- `@theme inline`:
  - `--font-sans: "Geist Sans", ui-sans-serif, system-ui, sans-serif`
  - `--font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`
  - Color aliases `--color-background`, `-foreground`, `-strong`, `-body` (`--body-text`), `-mut`, `-mut2`, `-card` (`--card-bg`), `-card-border` and `-divider`, all pointing at the tokens.
- Fonts:
  - Five `@font-face` rules: weights 400/500/600 for Geist Sans and 400/500 for JetBrains Mono, with `font-display:swap` and the same Latin `unicode-range` as `portfolio-hugo/layouts/partials/head.html`. Sources are `/fonts/<file>.woff2`.
  - Copy the five woff2 files from `portfolio-hugo/assets/fonts/` into `web/public/fonts/`.
- `web/index.html` gets the pre-paint script: `if (localStorage.getItem('theme')==='dark') document.documentElement.classList.add('dark')`.
- `.prose-k` (notebook typography):
  - Text: 16px with line-height 1.7, color `var(--body-text)`.
  - Headings: `h1/h2/h3` in `var(--strong)`, weight 600, tracking `-0.025em`, sizes 1.5/1.25/1.05rem, margin-top 2/1.75/1.25rem. `p+p` gets margin-top 1rem.
  - Links: `var(--strong)`, with a 1px underline in `var(--border-line)` at `text-underline-offset:3px` that becomes `currentColor` on hover.
  - Inline `code`: mono 0.875em on `--hover-fill`, with a 1px `--card-border` border, 4px radius and padding `0 .3em`.
  - `pre`: 0.75rem radius, a `--card-border` border, a `--card-bg` background, 1rem padding.
  - `blockquote`: a 1px `--timeline-line` left border, 1rem left padding, color `--mut2`. `hr`: 1px `--divider`.
  - Lists: `disc`/`decimal` markers in `#71717a`. Also set `.katex-display{overflow-x:auto;overflow-y:hidden}`.
  - Callouts (`> [!type] Optional title`): card style, with a 12px uppercase kind label at `0.1em` tracking in `--section-label`. Optional first-line titles render below the label in semibold; titles and bodies retain inline Markdown and math. Untitled callouts and ordinary blockquotes keep their existing behavior. Notebook callouts are not foldable.
- Accents use only the portfolio hues:
  - correct: `#34d399`, with a dot ring `0 0 0 4px rgba(52,211,153,.15)`;
  - incorrect or partial: `#d97706` in light mode, `#fbbf24` in dark;
  - the running-turn dot reuses the portfolio's 1.8s blink, disabled under `prefers-reduced-motion`.
- A fixed 70×70 SVG grid background, ported from `layouts/partials/grid-background.html`.

**Markdown** (`web/src/md/`):
- Port `streamdownPlugins` and `MessageResponse` from `learnharness/components/ai-elements/message.tsx:330-400` as `Markdown({children})`. Drop the message action buttons.
- All rich notebook text uses the same `<Markdown>` pipeline: lesson content, question prompts/options, explanations, feedback, written-answer previews/submissions, model answers, and diagram captions. Source-note previews extend that renderer for Obsidian syntax rather than duplicating Markdown/math support.
- Normalize agent-written `/source/` citation destinations containing bare spaces before Markdown parsing, including balanced parentheses in filenames. Preserve labels (including math/code), encoded paths, quoted titles, and `#L…` / `#page=` fragments. Code/math examples, escaped links, ordinary URLs, and unfinished streaming destinations remain untouched. This is rendering-only: stored/copied/exported source and editable inputs keep their original text.
- Port `math-delims.ts` and `content-reader.ts` into `src/shared/math/` unchanged, except for import paths.
- From `components/md-blocks.tsx`, port only:
  - the code-block override with its copy button;
  - the `.katex-display` copy-TeX corner (`CopyCorner`, `copyText`);
  - the mermaid interception, together with `mermaid-render.ts` and `mermaid-error.tsx`.
  - Replace `chartSize`/`useSessionMermaid` with `max-width:100%`, replace `Hint` with a `title` attribute, and drop `focus-hygiene`.
- Add an `a` override:
  - An href starting with `/source/` calls `openSource(path, fragment)` from React context.
  - Any other href opens with `target="_blank" rel="noreferrer"`.
- Import `katex/dist/katex.min.css` in `main.tsx`.

**Layout** (`App.tsx`; chrome elements carry `.chrome`):
- **Top bar:** fixed, 4rem tall, with the portfolio `.nav` + `.nav-fade` gradient mask.
  - Left: the workspace name as an uppercase section label.
  - Right: a theme toggle (lucide `Moon`/`Sun`, 17px, rotates `-12deg` on hover) that writes `localStorage.theme`.
- **Navigation pane:** starts at 16.5rem, with a resizable right divider (200–360px). Becomes a toggle drawer below 1024px. The header's sidebar button (lucide `PanelLeft`) and ⌘/Super+B fold the docked pane to zero width (animated, `inert` while folded, persisted as `localStorage["kyoshi.navigation-collapsed"]`) or, below 1024px, open/close the drawer.
  - Below the course name, a centred VS Code-style icon tab strip (`role="tablist"`, ←/→/Home/End move between tabs) switches the pane between two views; the active tab gets `var(--strong)` and a 2px underline, and the choice persists as `localStorage["kyoshi.navigation-tab"]`.
  - **Notebooks** tab (lucide `NotebookText`): a `NOTEBOOKS` label, a `+ New notebook` button, then the list by `updatedAt`. Double-click a name to rename it inline (calls PATCH).
  - **Outline** tab (lucide `TableOfContents`): an `OUTLINE` label, then the `extractOutline` items, indented by level, with prompt items muted and a thread-count badge on items that have threads; an empty notebook shows `No headings or questions yet.`
  - The active item, tracked by an IntersectionObserver on the anchors, gets `var(--strong)` and a 1px underline bar.
  - Clicking an item runs `getElementById(anchor).scrollIntoView({behavior:"smooth", block:"start"})` and flashes the cell's background with `--hover-fill` for 800 ms.
- **Notebook search** (`SearchPalette.tsx`, ranking in `web/src/search.ts`): ⌘/Super+K toggles a centred palette; the header's **Search ⌘K** button (lucide `Search` + `kbd` hint, icon-only below 640px) opens it too. An empty query lists the outline headings. Typing fuzzy-matches (fzf-style subsequence scoring, case-insensitive, any separator interchangeable) against outline headings and against every run of consecutive words in the rendered cells (top-level and thread, read from the DOM when the palette opens; math is matched as rendered).
  - Order: headings containing every typed word verbatim first, then all heading and word matches by score, then shorter text, then document order. A word-match row shows the matched word, its context snippet, and the `[n]` of its top-level cell. The list caps at 50.
  - ↑↓ / Ctrl+N/P move, Enter jumps, Esc or backdrop click closes. Headings jump like outline clicks. Words scroll to the centre and are painted with the CSS Highlight API (`::highlight(kyoshi-search)`) until the next click or key press. Cells re-rendered since opening fall back to the cell anchor.
  - A query starting with `@` mentions one course file instead: the rest of the query ranks `/api/sources` paths like the composer's `@` picker (`matchingFiles`, capped at 50), and Enter or click closes the palette and opens that file in the preview pane. The placeholder (`Jump to a heading or word… or type @ to open a file`) and the empty-query status line advertise it.
- **Workspace panes** (`WorkspacePanes.tsx`): a viewport-bounded grid for navigation, notebook, and optional file preview. Splitters redistribute actual layout space, so notebook text, header, and composer reflow rather than being covered. The notebook and preview scroll independently; notebook outline tracking and auto-scroll use the notebook scroll container.
  - The notebook retains at least 360px in side-by-side mode. Preview starts at 480px, clamps to the available space, and returns that space to the notebook when closed. Pane sizes persist locally. Dividers support pointer/touch dragging, arrow keys in 32px steps, Home/End for bounds, and double-click to reset.
  - Below 800px, notebook and preview stack vertically with a horizontal divider; vertical sizing is stored separately. Navigation stays accessible through the sidebar toggle.
- **File preview pane:** opened by `openSource` or the left rail's **Workspace files** button, with a single header bar holding the Workspace files / Open file tabs, the open file's path chip, and the close button. It participates in the workspace grid rather than floating over the notebook. Whether it is open, the open file (with its fragment), and the active tab live in app state that survives switching notebooks and persist across reloads as `localStorage["kyoshi.preview:<workspace root>"]` (removed on close). The key is per workspace because every workspace served on the same port shares one origin; the saved pane is restored once `/api/workspace` returns the root.
  - `.md` / `.markdown` and `.html` / `.htm` always open in **Preview**, even for `#L<a>-L<b>` citations. **Source** is an explicit choice; selecting it scrolls to and highlights cited lines. Line citations are not interpreted as rendered heading targets.
  - Obsidian reading syntax: `[[Note|label]]`, heading/block links, relative Markdown links/images, `![[Note]]`, heading/block embeds, image dimensions, YAML properties, `==highlights==`, `%%comments%%`, tags, footnotes, and callouts with custom titles and `+` / `-` folding. Existing math, Mermaid, code highlighting, GFM tables and task lists remain available. Code/math syntax is not rewritten as note syntax.
  - The workspace acts as the vault. Note resolution tries the current directory, vault paths, then an unambiguous basename. Missing/ambiguous notes and failed loads show errors rather than guessing. Note embeds stop at cycles or eight ancestry levels; only Markdown and images embed inline. Obsidian plugins/app runtime, backlinks/graph UI, and YAML alias-based note discovery are not provided.
  - `.html` / `.htm` render as static documents in an opaque, script-disabled sandbox, also with Source access. Relative local CSS/images/fonts load through `/api/sources/assets/<path>`. Scripts, submissions, popups, nested documents, non-fragment navigation, and remote/root-relative resources are disabled. Raw HTML is served as a plain-text attachment; resource routes retain workspace containment and hidden-file protections.
  - `.pdf` files use `<iframe src="/api/sources/raw?path=…#page=n">`; images use `<img>`. Other text stays line-numbered. Raw PDFs are served as `application/pdf` with `default-src 'none'; frame-ancestors 'self'` but no CSP `sandbox`, because WebKit (Safari, Tern) renders sandboxed PDFs as a blank frame.
  - The **Workspace files** tab is a Finder-style list view (`FileFinder.tsx`, tree built client-side from `/api/sources` by `web/src/file-tree.ts`). Columns: Name, Modified (folders show their newest file), Size (folders show their item count); the Modified column hides below 26rem. Folders sort before files; clicking a column header sorts by it and clicking again reverses. Clicking a folder expands it in place; double-click (or ⌘/Ctrl+↓) makes it the list root, and the breadcrumb bar and ↑ button (⌘/Ctrl+↑) return to enclosing folders. Clicking a file opens it. Keyboard: ↑/↓/Home/End move, →/← expand, collapse or step to the parent, Enter/Space toggles a folder or opens a file. Search spans the whole workspace with the `@`-mention ranking, shows each match's folder, and Esc clears it before closing the pane. Folder position, expansions, sort and query persist across tab switches; opening a file expands to and highlights it.

**Cells** — one module per kind, split into a browser-safe model and a view:
- `src/shared/cells/<kind>.ts`: the cell's data type plus a `CellModel` (`sourceText` for Ask/Copy, `toMarkdown` for the `.md` export, `outline` for the left rail, `numbered` for `## Q<n>`). `src/shared/cells/index.ts` holds the exhaustive `cellModels` registry; `Cell` in `src/shared/types.ts` is the union of the kind types.
- `web/src/cells/<kind>/`: the view component and its CSS (imported by the view), registered in the exhaustive `cellViews` map in `web/src/cells/registry.ts`. Kind-agnostic chrome (frame, toolbar, threads, activity line) lives in `web/src/cells/` with `cells.css`.
- Adding a kind: type + model, add to the `Cell` union, register in both maps (tsc flags a missing entry), then create the cell where it originates (host tool / `TurnRunner`).
- **Shared frame:** each top-level cell is `<section id="cell-<id>">`, separated by 1px `--divider` rules.
  - A mono chip `[n]` (the 1-based top-level index, `tabular-nums`, `--dot`) floats to the top-right inside the cell: in the section-label row (inside the card for question/diagram cells) or the first prose line of content cells. It never hangs outside the column, so it can't overflow into the navigation pane, and it fades while the hover toolbar occupies that corner.
  - A hover toolbar has ghost buttons `Ask` and `Copy markdown` in the portfolio `.project-link-btn` style at 12px.
- **`PromptView`:** an uppercase `YOU` label, then the text in `--mut2` at 15px weight 500. If the cell has a `quote`, render it first as a blockquote.
- **`ContentView`:** `<Markdown>` inside `.prose-k`.
  - After each render, a `useEffect` sets ids `${cellId}-h${i}` on the cell's `h1,h2,h3` in DOM order.
  - While streaming, show a blinking caret.
  - `aborted` adds a muted footer `Stopped`; `error` adds the turn's error text.
- **Activity line:** above the first assistant cell of each turn, one collapsible 12px `--mut` line, `consulted N sources ▸`, which expands to the labels. While the turn runs with no streaming cell, it reads `thinking…` with the running dot.
- **`QuestionView`:** the prompt renders through `<Markdown>`.
  - **mcq:**
    - Options are card rows. Use radios when exactly one option is correct; otherwise checkboxes, with the label `Select all that apply`.
    - Render option text through `<Markdown>` too, so inline/display LaTeX and Markdown formatting work before and after answering.
    - A `Check` button submits.
    - Once answered, mark the chosen rows correct or incorrect, mark the correct rows, and show the explanation as a callout card.
  - **short:**
    - A one-line mono input with a live KaTeX preview: `katex.renderToString(MQ.tex(MQ.parse(input), base))`, where `base` is 2 or 10 when the question's `log` is `"2"` or `"10"`, else `Math.E`. Wrap it in try/catch and render nothing on error.
    - A `Check` button submits; so does Enter once the input is filled.
    - Once answered, show the verdict, the accepted keys, and the explanation.
  - **grid:** the section label reads `Matrix`/`Vector` (layout matrix, by column count), `Values` (a table without column labels), or `Fill in the table`. A matrix is a table of inputs between CSS square brackets; a table has its Markdown row labels down the left and column headers centered above, ruled between rows. Each input cell is a mono input that grows with its text and, while not focused (or once answered), shows its value typeset by KaTeX in place (the short-answer preview); `given` cells render their Markdown. Enter moves to the next input cell and submits from the last when every cell is filled. Once answered, cells are bordered right (green) or wrong (amber), a wrong cell shows its first accepted key typeset beneath, then the verdict (`Partially correct` for a mix) and the explanation.
  - **order:** `Put in order`, with the hint `Drag the items into order`. Rows start in a deterministic shuffle seeded by the cell (and part) id, never already in order. A row drags anywhere along it (pointer events); its grip button moves it with ↑/↓ and keeps focus. Once answered, the rows stand in the correct order, each marked ✓ or `you had #k`, then the verdict and explanation.
  - **match:** `Match`. Items are rows in a ruled card, each with one pill per choice (hidden radio inputs, one group per item). When any choice is longer than 24 characters, the choices appear above as a lettered legend (A, B, …) and the pills show letters. The Check button names unmatched items (`1 item left blank`). Once answered, a chosen pill is green when right and amber when wrong, and the key's pill is outlined dashed when missed; then the verdict (`Partially correct` for a mix) and the explanation.
  - **free:**
    - An auto-growing mono `textarea` (`Mod+Enter` submits), with a live `<Markdown>` preview below it, debounced 150 ms, so LaTeX in `$…$` renders while typing.
    - Once answered, the input is replaced by the rendered answer, then `Awaiting feedback…` until `feedback` arrives, then the verdict badge and the feedback markdown, plus a `Show model answer` disclosure.
  - **parts:** the section label reads `Practice · <n> parts`. Under the shared prompt, each part is a labelled sub-question (`(a)`, `(b)`, …) followed by its own input from those above. One `Check` submits every part; it needs at least one answered part and names what is still empty beside it (`(b) left blank`, `(a) 2 cells left blank`), and Enter / Mod+Enter in a part submit only when every part is complete. Once answered, auto-graded parts show their marks, verdict, keys, and explanation in place; written parts show the rendered answer. Below a divider, a check with a written part shows the teacher's feedback flow (as free); otherwise the overall verdict (`Correct` when every part is right, `Incorrect` when every part is wrong, else `Partially correct`).
- **`TensorView`** (`kind:"tensor"`, `{title, source, caption?}`): a "Graphical einops" (arXiv:2605.31485) tube diagram.
  - Language (`src/shared/tensor-diagram.ts`, shared with the tool validator): `axis` declarations (colour/label/desc) and one SSA statement per line: `input`, `map`/`softmax` (pointwise, optional `over` axis), `box` (tube-to-tube, e.g. a linear layer), `einsum … -> axes` (× then Σ over dropped axes), `mul`/`add` (broadcasting), `reduce`, `repeat`, `rearrange`, `cat`/`split` (pants/copants), `perm` (spectacles).
  - Layout (`src/shared/tensor-layout.ts`, browser-safe so the tool can size-check): columns by longest path, dummy segments for long edges, barycentric sweeps + isotonic regression for rows; a column gap widens with the steepest ribbon crossing it (capped) so fan-outs stay legible. Each axis is a nested band (outermost widest) with a coloured upper rim; ops morph the stack when axes appear or vanish. Unconsumed values are outputs on the right edge.
  - Sizing: the SVG fills the column, never above 100% and never below 70% (`TENSOR_DIAGRAM_MIN_SCALE`); wider diagrams scroll horizontally inside the card, with a fade on whichever side is clipped. Height follows the aspect ratio; the page never scrolls sideways.
  - Below the SVG: an axis legend and the Markdown caption. Unparseable source (hand-edited notebooks) shows the errors and the source. Export: title + a ```` ```tensor ```` fence + caption; outline entry kind `figure`.
- **`SlideView`** (`kind:"slide"`, `{title, body}`): a `Slide` section label, the title as a 1.5rem h2, and the body through `<Markdown>` in `.prose-k` (math, mermaid, callouts, code all work). Revisable field: `body`. Export: `---`, `## <title>`, the body. Outline: level 1, kind `slide`.
- **Deck stage** (`web/src/deck/DeckView.tsx`, replaces the cell list when `format === "deck"`): one slide at a time, entering with a 220 ms slide/fade (none under `prefers-reduced-motion`). Its "You asked" chip, slide and attached cells render through the usual `CellFrame` + `CellContent` (no `[n]` numbers), so Ask, Copy, selection "Ask about this", revision cards and change marks work unchanged; the slide reads larger (1.875rem title, 17.5px body). A sticky footer above the composer holds a progress bar (one segment per slide, clickable, green when its latest check is right, amber when wrong or partial, muted while open or awaiting feedback, outlined when current), ← / `n / N` / →, and on the last slide **Continue** (or a secondary **Skip** while its check is open; disabled while a turn runs, replaced by `Preparing the next slide…` while one is written). On earlier slides it reads **Next**. ←/→ keys move outside inputs. The viewed slide persists in `localStorage["kyoshi.deck:<id>"]`; it follows a new slide when the learner was on the last one, otherwise a `New slide →` pill appears. Outline/search jumps select the slide holding the anchor first; word search only covers the rendered slide. The composer sends the viewed `slideId` (placeholder `Ask about this slide, or anything else…`). The Notebooks tab has `+ New notebook` and `+ New deck` side by side, and decks carry a small deck icon in the list.
- **Thread:** below its root, a container indented 1.5rem with a 1px `--timeline-line` left border. Thread cells use the same components without cell numbers. The footer has a `Reply in thread` button.

**Ask flow:**
- `Ask` on a cell anchors the composer to that exact cell using `quote:{cellId,text:""}`; the request identifies the relevant passage and the server supplies the full editable source. A whole-cell Ask is not permission to rewrite unrelated material.
- Selecting text inside a cell shows a floating `Ask about this` button that uses that exact cell id and selection as `quote.text`, including inside a legacy thread.
- The composer shows a dismissible anchor chip. Sending posts `/prompt` with `quote`, clears the submitted anchor, and keeps the view at the existing cell rather than scrolling to a new thread or the notebook bottom.
- The target shows submission/running, revised, stopped, or error feedback for its edit turn in a status card at the top of the cell (sticky only while running; a card opening the cell shares its title row with the hover Ask/Copy toolbar, which always stays above it). Its original content remains rendered until a successful commit; failures keep the original visible. Edit turns must not create pending assistant/thread rows.
- After a committed revision that recorded `previous`, the cell marks what changed: the web app renders the cell once more, offscreen, with the previous source, diffs the rendered words of both versions, highlights inserted or rewritten words (CSS Highlight API, `::highlight(kyoshi-revised)`), and draws a gutter bar beside every changed line, including where text was only removed. The card's `Hide changes`/`Show changes` toggles the marks; they cover the latest revision of each cell and survive reloads.
- Without an anchor, cells append at the end. The view auto-scrolls only if it was already within 200px of the bottom.

**Composer:**
- Message field (plain-text contenteditable): Enter sends, Shift+Enter inserts a newline. Pasted/dropped text is plain text; copy/cut of a chip copies its `@"path"` reference. Undo/redo are handled by the field.
- Attachments: pasting files (screenshots, copied images, copied Finder files) or dropping files anywhere on the window attaches them to the draft instead of inserting text; a window-wide file drag outlines the composer with "Drop files to attach". Pending files show above the input (image thumbnails, otherwise name + size chips) with a remove button; at most 10 files, 20 MB each, refused files explain why. A message may be attachments alone. On send the server stores each file under `.kyoshi/attachments/<notebookId>/` and records `{name, mimeType, size, path}` on the prompt cell, which shows images as thumbnails and other files as chips, both opening the stored file; the Markdown export links them relative to `notebooks/`. The agent always gets each file's name, type and absolute path appended to the message text, so any agent with file tools can read it; PNG/JPEG/GIF/WebP images also travel as ACP `image` blocks when the agent advertises `promptCapabilities.image`, everything else as `resource_link` blocks with a `file://` URI. Slash commands keep their text verbatim and carry only the blocks.
- Type a standalone `@` to search the workspace's existing `/api/sources` list by filename or path (case-insensitive, including abbreviated paths). Folders are candidates too: every folder holding a listed file, ranked by its own name like a filename. Show names with their directories (folders with a folder icon and trailing `/`) so duplicates are distinguishable; report loading, empty, failed, and truncated lists. The picker renders below the empty-state composer and above the docked composer, with a bounded, independently scrolling result list.
- Up/Down navigate; Enter or Tab inserts the selected file without submitting; Escape closes only the picker. Mouse selection retains input focus. Shift+Enter still inserts a newline; email addresses and completed references do not open the picker. The active row inverts (background `--strong`, text `--background`, filename at weight 600) so keyboard selection is unmistakable; forced-colors mode maps it to `Highlight`/`HighlightText`.
- Slash commands: agents may advertise commands with ACP `available_commands_update` (during `session/new`/`session/load` or any time after; each update replaces the list). `AcpProcess` keeps the latest list, `AgentStatus.commands` exposes `{name, description, hint?}`, and each update re-broadcasts the `agent` event. A `/` at the very start of the draft, with the caret still in the command name, opens the same picker listing matching commands (name prefix, then name substring), with the input hint beside the name and the description below; Enter/Tab inserts `/name `, and Enter on an already fully typed name sends it. A leading `/` matching no command is ordinary text. Commands are not offered while revising a cell in place (the request is wrapped in edit instructions). Sending is ordinary `session/prompt` text: a message whose first token names an advertised command goes verbatim, and on a fresh session the teaching prompt and notebook context wait for the first non-command message. The prompt and the agent's reply appear as a normal prompt cell and lesson content.
- Insert a JSON-quoted workspace-relative reference, e.g. `@"notes/Week 1.pdf"`, at the caret, preserving surrounding prose; a folder reference ends in `/`, e.g. `@"lectures/week 1/"`. The draft text keeps that reference verbatim, but the field shows it as an atomic filename chip (file or folder icon + basename, full path in the tooltip; Backspace removes it whole; clicking previews the file, or opens a folder in the preview pane's Workspace files tab, keeping any open file's tab). Typing or pasting a complete reference also becomes a chip. References are retained on failed sends and sent unchanged through the existing prompt/revision path; the agent reads the referenced local files and folders with its own tools (no file upload or inline content duplication).
- Completed references render as the same filename chip (`.mention-chip`): a keyboard-accessible link opening the existing side preview pane, including old notebook prompts/quotes, lesson Markdown and inline code, questions/answers/feedback, revision requests, activity/diagram labels, notebook titles/outline, and Markdown/raw-text source previews. The chip shows the decoded basename; the tooltip and href carry the full decoded workspace-relative path, including spaces, JSON escapes, Unicode, and literal `#`/`%` characters; incomplete/malformed references stay plain. A Markdown link whose label is exactly its own reference also renders as a chip; other authored labels keep their text.
- Other editable inputs (answers, titles) keep their raw text and show deduplicated file chips alongside; syntax-highlighted/diagram blocks keep their source and expose chips beneath. Search exposes the selected result's file chips outside its listbox. Previewing never sends a draft, selects an answer, renames a notebook, or triggers the enclosing navigation action. Existing authored links retain their destinations, code-copy text stays unchanged, and sandboxed HTML/PDF/image documents retain their native preview behavior.
- While a turn is running, the Send button becomes `Stop` and calls `/abort`.
- A 409 shows `Kyoshi is still answering` inline.

**State:**
- `useNotebook(id)` uses an `EventSource` on `/events`:
  - `snapshot` replaces the state;
  - `cell` and `turn` upsert by id;
  - `meta` updates the title.
- Reconnects rely on EventSource's built-in retry, and the server sends a fresh snapshot each time.
- The selected notebook is `#/nb/<id>`. With an empty hash, select the newest notebook, creating one if there are none.

## Critical files & anchors
- `mcpq.py:1337-1880`: `MATH_JS`, ported verbatim into `src/shared/grading/mq.js`.
- `mcpq.py:35-780`: `SPEC` and `SKILL`, the source text for the teacher and examiner prompts.
- learnharness `components/ai-elements/message.tsx:330-400` and `src/core/math-delims.ts`: the Streamdown + KaTeX config to port.
- learnharness `src/agent/prompts/`: the teacher corpus; the selection is in step 10.
- portfolio-hugo `assets/css/main.css:13-190` and `assets/fonts/`: tokens, base rules and fonts.

## Verification
Prerequisites:
- In the repo checkout, run `bun install && bun run build:web && bun link`.
- The configured ACP command must be installed and authenticated to exercise teaching. The settings UI itself must remain usable without a working agent.

1. **`bun test`:**
   - `test/grading.test.ts`:
     - Key `"1/2"`: input `"0.5"` → true, `"2/4"` → true, `"0.6"` → false.
     - Key `"2x"` with input `"x+x"` → true.
     - Key `"\"Major\""` with input `major.` → true.
     - `gradeMcq` with options [T,F,T]: selection [0] → false, [0,2] → true.
     - `validateQuestion` on a short question with answer `"2**"` reports `answer "2**"`.
     - An mcq with no correct option reports `no option is marked correct`.
     - An mcq whose correct option is clearly the longest is rejected; a slightly longer correct option, or a select-all set with a short correct option, passes.
     - A short question keeps its `log` base. A `parts` check validates each part by its own type with `part (a): ` prefixes, needs a rubric only with a free part, rejects nesting and `free` with `parts`; a `short`/`free` "which of these…" prompt or part is rejected while an mcq one passes; a `short`/`free` prompt with `(a)` and `(b)` lines is rejected while inline `f(a) - f(b)` passes.
     - A grid builds a matrix (no labels) or a table (labels, tolerance, log kept), and reports ragged rows, bad keys and both-kinds cells by row and column, fewer than two inputs, labels on a matrix, an unlabelled table, and a wrong label count. An order rejects two items and duplicates; a match stores each copied choice as an index and rejects an answer that is not a choice. `mcqItems` turns a match into its item → choice pairings (key pairings correct), labelled and prefixed by the setup inside parts.
     - `gradeAnswer` grades a parts submission per part (blank value incorrect, written text stored) and rejects a wrong answer count, a wrong part type, an out-of-range option, or a single answer to a parts check. A grid is marked per cell (symmetric alternative keys, blank wrong, given cells stored blank and right; a mix is `partial`), an order by position, a match per item (`null` wrong; some right is `partial`, none `incorrect`); a grid of the wrong shape, an order that is not a permutation, or a match of the wrong length or with an out-of-range choice is rejected.
   - `test/mcq-verifier.test.ts` (fake ACP injected through `createAgent`):
     - A fresh disposable session solves blind from prompt+indexed options (no key), then reviews the key and explanation; local defects, solver/key disagreement, ambiguity, malformed output, agent refusal/error/abort, cancellation, timeout, and creation failure all return `ok:false` with a reason — never throw.
     - Every exit path kills/closes the agent and removes the temporary session directory; a single surrounding Markdown JSON fence is tolerated.
   - `test/turns.test.ts`:
     - Replay historical normalized events through an injected fake agent. Expect one prompt cell, concatenated text deltas, a completed turn, and one activity entry per non-host tool call.
     - A rejected mcq publishes no cell in memory, SSE, or storage and returns `Question not published: MCQ verification failed: …`; an accepted one publishes exactly once. `short`/`free` publish without running the verifier.
     - Stop during verification (publication or revision) aborts, and a late `{ok:true}` verdict publishes nothing. An mcq prompt revision rejected by verification keeps the original prompt and learner answer and fails the edit with `Could not commit revision; the original cell was kept: …`; a wording-only revision that verifies commits and exports.
     - MCQ submission yields one feedback/lesson cell followed by its next question; a post-tool recap adds no duplicate content, SSE cell, or Markdown export. The following turn can stream normally. Question-first recorded turns retain their only explanation, placed above the question. A retried identical `pose_question` is verified and posted once, and its answer prompt carries no earlier-question placement note.
     - Answering both questions of a 2-question turn sends exactly one `answers` prompt, containing both cell ids.
     - Answering again returns 409.
     - A `parts` check verifies its mcq part with prompt `<setup>\n\n<part>`, a rejection names the part and publishes nothing, the answer message lists every part, and `grade_response` records feedback for its written part. A match part reaches the verifier as its pairings after the setup, and the answer message reports match items, the arranged order with the correct one, and grid cells by label with their keys.
     - Ask revises the selected passage in its existing cell, provides the full current source to the agent, preserves unrelated learner annotations and original `turnId`, and persists/exports the new source with no extra cells or thread.
     - Exercise each allowed field, including answered questions and empty tensor captions; options, answers, responses, feedback, diagram source, and legacy thread parents stay unchanged.
     - Ambiguous (including overlapping), missing, empty-on-nonempty, malformed, or no-op edits fail without changes. Abort after staged replacements, model error, and failed persistence all retain the original; completed-without-change reports an error. `parentId` without `quote` still creates an ordinary legacy reply.
   - `test/store.test.ts`: the export renders a parts check (part options, explanation, model answer, per-part summary) and grid (table of keys and given values), order (numbered list), and match (`item → **choice**`) parts with their answer summaries; loading upgrades legacy string `parts` into a parts check, splitting an answered one's joined text per part and folding an unsplittable one into a single written question.
   - `test/deck.test.ts`: `groupSlides` attaches checks and feedback to their slide and prompt cells to the next slide; `slideStatus` reads open/latest verdict/pending; `validateSlide` limits words, diagrams and display math but not fenced code.
   - Deck turns (`test/turns.test.ts`): one slide per turn, checks need the slide first, oversized slides and held prose are rejected/dropped; prose without a slide becomes the slide; Continue/Skip create no prompt cell (Skip names the open check) and only decks continue; a wrong answer keeps feedback under the question and adds a retry slide; a typed question becomes an in-place slide revision (lazy `turn.edit`, no prompt cell) or a detour slide after its prompt cell (then `revise_cell` is rejected); only decks get `show_slide`.
   - `test/store.test.ts` / `test/http.test.ts`: legacy notebooks load as `format:"notebook"`; slide export; `POST /api/notebooks {format:"deck"}`, a bad format is 400, `/continue` is 400 on a notebook, an unknown slide, or a missing id.
   - `test/outline.test.ts`: markdown ``"## A\n```\n## not\n```\n### B"`` gives `A` (level 2, `-h0`) and `B` (level 3, `-h1`). A thread cell is excluded, and its root has `threadCount: 1`.
   - `test/workspace.test.ts`:
     - A second `initWorkspace` leaves `config.json` unchanged.
     - `findWorkspace(tmp/a/b)` returns `tmp`.
     - The sources guard rejects `../x`, `.kyoshi/config.json` and a symlink pointing outside the root.
     - A config without `agentCommand`, or with `null`, has no agent; `initWorkspace(dir, command)` seeds a new config or replaces only the command of an existing one.
   - `test/agent-registry.test.ts`: malformed launch fields are dropped; listed CLIs on `PATH` run from it (binary, `npx.bin`, `system`) and others list as not installed with no command; agents without a build for this platform are unavailable; manual entries list without a command; an unreachable hosted list falls back to the bundled `agents.json`.
   - `test/http.test.ts`: with no agent, prompts and agent routes return 409 `agent_not_configured` without creating a turn; choosing an unknown or not-installed listed agent returns 400 and saves nothing; choosing an installed one by id saves its command and the next prompt teaches.
2. **CLI:**
   - Setup: `mkdir -p /tmp/kdemo && cd /tmp/kdemo`, then write a `notes.md` containing `## Bayes' theorem`, `$$P(A\mid B)=\frac{P(B\mid A)P(A)}{P(B)}$$` and a worked example.
   - `kyoshi serve` prints `No kyoshi workspace found…` and exits 1.
   - `kyoshi init` prints `Initialized kyoshi workspace in /tmp/kdemo/.kyoshi` and that the web app will ask for an agent; `.kyoshi/.gitignore` contains `*`. `kyoshi init --agent "<command>"` prints the saved command.
   - Running `kyoshi init` again prints `already exists`.
   - `kyoshi serve --port 4777` prints `Kyoshi serving /tmp/kdemo at http://127.0.0.1:4777`.
   - A second `kyoshi serve` in another shell prints `already serving`.
3. **Browser** at `http://127.0.0.1:4777`, using the browser tool:
   - Send the prompt `Teach me Bayes' theorem from my notes, then give me one multiple-choice, one short-answer and one free-response question.` Expect:
     - the activity line includes `read notes.md`;
     - a content cell with a `## ` heading and rendered `.katex-display`, with no raw `$$` left;
     - a `/source/notes.md#L…` citation that opens the rendered preview; selecting Source highlights the cited lines;
     - three question cells;
     - the outline shows the heading and three `Q ·` items;
     - the notebook title equals the start of the prompt.
   - Answer the mcq wrongly and the short answer correctly. Type `$P(A\mid B)$ is …` into the free answer and check that the preview renders KaTeX.
   - After the third submission, exactly one `answers` turn runs, and the free cell shows a verdict and feedback. This proves `grade_response`.
   - Select a phrase in the first content cell, use `Ask about this`, and send `why is the denominator there?`. The cell shows revision progress and then integrates the explanation at that passage. No reply cells/thread/badge are added, the view stays at the original cell, and unrelated text and learner annotations remain intact. Reload and inspect the JSON/Markdown export to confirm the same revised source.
   - Press `Stop` mid-answer: the footer reads `Stopped`.
   - Stop an Ask revision after it has begun: its original source remains unchanged and its cell shows the stopped state. An invalid/no-change revision instead shows its error without changing source.
   - Toggle dark mode: the dark tokens apply and survive a reload.
4. **Persistence:**
   - Press Ctrl-C: `.kyoshi/server.lock` is removed.
   - Run `kyoshi serve` again: the notebook reloads with all cells and responses.
   - Continue a prior lesson after reconnecting: verify session loading produces no duplicate cells and the next reply retains notebook context.
   - `.kyoshi/notebooks/<id>.md` contains `## Q1` with `- [x]` lines, and `mcpq check .kyoshi/notebooks/<id>.md` exits 0.

## Assumptions & contingencies
Defaults (each can be overridden):
- **Storage:** JSON is the source of truth, with a `.md` export rewritten on every save.
- **Asking about an earlier cell:** revise the relevant passage in that existing cell; legacy threads remain readable and explicit unquoted thread replies are supported.
- **Stack:** Bun + Vite React, installed as a global CLI.
- **Question types:** all three. Free response has a live LaTeX preview.
- **ACP:** one configured agent process and one session record per notebook; the command is workspace-wide. No agent is chosen by default.

Compatibility limits:
- ACP agents must support stdio JSON-RPC and MCP stdio servers. Agent-specific flags belong in `agentCommand`.
- Model/effort/fast controls depend on the agent's advertised configuration; absent capabilities are not simulated.
- Agents without session loading start a new conversation seeded with visible notebook content. Agent-private thoughts/tool history are not portable across providers.
- Notebooks created through the earlier omp RPC transport are not converted into ACP sessions; existing notebook content/answers remain intact and seed the first ACP conversation.
- Authenticate with the selected agent's CLI. Kyoshi does not host provider login flows or isolate untrusted agent commands.
- **MCQ verification is best effort, not a proof.** It uses that same configured agent (fresh session, no teacher prompt/history/notebook tools, native permissions) under a 120 s bound. Verifier failure, timeout, ambiguity, or disagreement rejects publication and MCQ prompt revisions (fail closed), but an unsound question the verifier cannot detect can still publish; the teacher is instructed to solve first and keep every field consistent.
