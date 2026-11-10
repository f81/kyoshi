# Kyoshi: a per-workspace notebook teacher on top of oh-my-pi

## Context
Build `kyoshi`, a global Bun CLI. `kyoshi init` creates `.kyoshi/` in the current folder. `kyoshi serve` starts a local web app where the learner talks to a teacher agent. The conversation is a **notebook of cells**, not a chat log:
- The agent writes lessons, examples and practice questions as markdown cells, with first-class KaTeX.
- An outline lets the learner jump to any earlier cell and ask about it, or about a selected passage. The answer is threaded inline under that cell.

The agent is `omp` (oh-my-pi v18.14.0, at `~/.local/bin/omp`), driven through `omp --mode rpc`. Its retrieval sources are the files in the workspace folder (lecture notes, PDFs).

What to take from each source:
- **mcpq** (`/Users/julian/Documents/mcpq/mcpq.py`): the per-folder state model, the math short-answer grader, and the question-writing doctrine.
- **learnharness** (`/Users/julian/Documents/learnharness`): the Streamdown + KaTeX pipeline and the teacher prompt corpus.
- **Portfolio** (`/Users/julian/Documents/portfolio-hugo`): visual design, fonts and tokens.

The repo is `/Users/julian/Documents/kyoshi`, currently empty.

## Verified facts this plan relies on

**omp CLI flags.** `omp --help` lists:
- `--mode=rpc`, `--cwd`, `--session-dir`
- `--system-prompt=<text|file>`, `--append-system-prompt`
- `--tools=<csv>`, `-e/--extension`, `--no-extensions` (explicit `-e` paths still load)
- `--no-skills`, `--no-rules`, `--no-lsp`, `--no-title`
- `--model`, `--thinking=off|minimal|low|medium|high|xhigh|max|auto`
- `--approval-mode=…|yolo`, `--allow-home`

**RPC probe.** Command: `printf '{"id":"1","type":"get_state"}\n' | omp --mode rpc --no-session --no-title --tools read,grep,glob,task,web_search`.
- The first line was `{"type":"ready","protocolVersion":1,…,"maxFrameBytes":1048576,…}`.
- The reply was `{"id":"1","type":"response","command":"get_state","success":true,"data":{…}}`.
- `data.dumpTools` names were exactly `read, grep, glob, task, web_search`.
- Without `--no-extensions`, the user's global extensions emit `extension_ui_request` frames (`setStatus`, `setWidget`).

**RPC protocol** (`omp://rpc.md`):
- Commands go to stdin as one JSON object per line. An optional `id` is echoed back.
- `prompt {message}` gets a `response` ack, then exactly one `{"type":"prompt_result","id","agentInvoked":true,"status":"completed"|"aborted"|"error","error?":{message}}`. The exception is when the ack itself has `data.agentInvoked:false`.
- `abort`.
- `open_session {sessionDir}` continues the newest session in that directory, or creates one. It returns `{sessionId,sessionFile,resumed}`.
- `set_event_filter {events:null, messageUpdates:"delta"}`.
- `set_host_tools {tools:[{name,label,description,parameters(JSON Schema)}]}`.
- Host tools: omp sends `host_tool_call {id,toolCallId,toolName,arguments}`; the host replies `host_tool_result {id,result:{content:[{type:"text",text}]},isError?}`; omp may send `host_tool_cancel {targetId}`.
- Events:
  - `message_update {assistantMessageEvent:{type:"text_delta"|"thinking_delta"|…,delta}}`
  - `message_end {message}`
  - `tool_execution_start {toolCallId,toolName,args}`
  - `tool_execution_end {toolCallId,toolName,isError?}`
  - `agent_end`

**Agent discovery** (`omp://task-agent-discovery.md:154-158`, `omp://extension-loading.md:213-223`):
- Each explicit `-e <dir>` extension root contributes `<dir>/agents/*.md`, even under `--no-extensions`.
- A directory root resolves `index.ts` first.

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
Runtime is Bun ≥1.2 with a `#!/usr/bin/env bun` shebang, and nothing else. The package is installed globally (`bun add -g kyoshi`, or `bun link` from the repo). Do the steps in order; each one leaves `bun test` green.

### 1. Repo skeleton and package
- **`package.json`:**
  - `"name":"kyoshi"`, `"type":"module"`, `"bin":{"kyoshi":"bin/kyoshi.ts"}`, `"files":["bin","src","omp","dist/web"]`.
  - Scripts: `"dev:web":"vite --config web/vite.config.ts"`, `"build:web":"vite build --config web/vite.config.ts"`, `"test":"bun test"`, `"prepublishOnly":"bun run build:web"`.
  - Dependencies: `react@^19`, `react-dom@^19`, `streamdown@^2.5`, `@streamdown/math@^1.0.2`, `@streamdown/code@^1.1.1`, `@streamdown/cjk@^1.0.3`, `remark-breaks@^4`, `katex`, `mermaid@^11`, `mdast-util-from-markdown@2.0.3`, `mdast-util-math@3.0.0`, `micromark-extension-math@3.1.0`, `lucide-react`.
  - Dev dependencies: `vite`, `@vitejs/plugin-react`, `tailwindcss@^4`, `@tailwindcss/vite`, `typescript`, `@types/bun`, `@types/react`, `@types/react-dom`.
  - Copy the `katex` pin/`overrides` block from `/Users/julian/Documents/learnharness/package.json`, which pins katex 0.18.2 for `@streamdown/math`.
- **`tsconfig.json`:** strict, `moduleResolution:"bundler"`, `jsx:"react-jsx"`, path alias `@shared/*` → `src/shared/*`.
- **`bin/kyoshi.ts`:** the shebang, then `import { main } from "../src/cli/main.ts"; process.exit(await main(process.argv.slice(2)));`.
- **`.gitignore`:** `node_modules`, `dist`.

Layout:
```
bin/kyoshi.ts
src/cli/main.ts             # argv dispatch: init | serve | help | --version
src/server/workspace.ts     # initWorkspace, findWorkspace, readConfig, lock
src/server/store.ts         # notebook CRUD, atomic writes, markdown export
src/server/omp.ts           # OmpProcess: spawn, framing, commands, host tools
src/server/turns.ts         # TurnRunner: RPC events -> cells, SSE fan-out, answer batching
src/server/tools.ts         # TOOL_DEFS + handlers (pose_question, grade_response)
src/server/http.ts          # Bun.serve routes, host/origin guard, static SPA
src/server/sources.ts       # workspace file listing + guarded raw reads
src/shared/types.ts         # browser-safe types
src/shared/grading/mq.js    # ported mcpq MATH_JS (+ mq.d.ts)
src/shared/grading/index.ts # gradeMcq, gradeShort, validateQuestion
src/shared/outline.ts       # extractOutline (server export + UI)
src/shared/math/{math-delims.ts,content-reader.ts}  # ported from learnharness
omp/index.ts                # extension-root anchor (step 4)
omp/agents/{librarian.md,examiner.md}
omp/prompts/teacher.md
web/                        # Vite root: index.html, vite.config.ts, src/**, public/fonts/*.woff2
dist/web/                   # build output served by `kyoshi serve`
test/**                     # bun tests + fixtures
```

### 2. Workspace: `kyoshi init` and discovery (`src/server/workspace.ts`, `src/cli/main.ts`)
- **`initWorkspace(dir)`** creates:
  ```
  .kyoshi/
    .gitignore     # "*\n" (hides .kyoshi from git and from omp's gitignore-aware grep/glob)
    config.json    # {"version":1,"model":null,"thinking":"medium","port":4777}
    notebooks/     # <id>.json (source of truth) + <id>.md (export)
    sessions/      # <notebookId>/ = that notebook's omp session dir
  ```
  - It is idempotent: it creates only what is missing and never overwrites `config.json`.
  - It prints `Initialized kyoshi workspace in <abs>/.kyoshi` or `Kyoshi workspace already exists at <abs>/.kyoshi`, and exits 0.
  - If `dir` is `$HOME` or `/`, it prints `Refusing to init in <dir>: pick a folder of course material.` and exits 1.
  - `kyoshi init [dir]` defaults to the cwd.
- **`findWorkspace(cwd)`** walks up the ancestors to the first directory containing `.kyoshi/config.json` and returns `{root, kyoshiDir, config}`. If none is found, it prints `No kyoshi workspace found. Run \`kyoshi init\` in your course folder.` and exits 1.
- **Config:** parsed strictly. A bad JSON file or an unknown `version` is an error that names the file. A non-null `model` is passed as `--model`, and `thinking` as `--thinking`.
- **Lock:** `serve` writes `.kyoshi/server.lock` = `{"pid":N,"url":"…"}`.
  - If the lock exists and `process.kill(pid, 0)` succeeds, print `kyoshi is already serving this workspace at <url>` and exit 1.
  - A stale lock is overwritten.
  - The lock is removed on SIGINT, SIGTERM and normal exit.
- **CLI:** argv is parsed by hand, with no dependencies. Commands: `kyoshi init [dir]`, `kyoshi serve [--port N] [--open]`, `kyoshi help`, `kyoshi --version`.
- **`serve`:**
  - Find omp via `KYOSHI_OMP_BIN`, else `Bun.which("omp")`. If it is missing, print `omp not found on PATH. Install oh-my-pi: https://github.com/can1357/oh-my-pi` and exit 1.
  - Port: `--port`, then `config.port`. If it is taken, try the next 19.
  - Print `Kyoshi serving <root> at <url>`.
  - `--open` runs `open` on darwin and `xdg-open` elsewhere.

### 3. Shared types (`src/shared/types.ts`)
```ts
export type CellId = string; // "c_" + Date.now().toString(36) + "_" + 6 random hex; notebook ids use "nb_" + same
export interface NotebookMeta { id: string; title: string; createdAt: string; updatedAt: string }
export interface Notebook extends NotebookMeta { version: 1; cells: Cell[]; turns: Record<string, Turn> }
export interface Turn { id: string; kind: "prompt" | "answers"; parentId?: CellId;
  status: "running" | "completed" | "aborted" | "error"; error?: string; answersReported?: boolean;
  activity: { toolCallId: string; tool: string; label: string; status: "running" | "done" | "error" }[] }
interface CellBase { id: CellId; createdAt: string; turnId: string; parentId?: CellId }
export type Cell =
  | (CellBase & { kind: "prompt"; text: string; quote?: { cellId: CellId; text: string } })
  | (CellBase & { kind: "content"; markdown: string; status: "streaming" | "done" | "aborted" | "error" })
  | (CellBase & { kind: "question"; question: Question; response?: QuestionResponse });
export type Question =
  | { type: "mcq"; prompt: string; options: { text: string; correct: boolean }[]; explanation: string }
  | { type: "short"; prompt: string; answers: string[]; tolerance?: { abs: number } | { rel: number }; log?: "e" | "2" | "10"; explanation: string }
  | { type: "free"; prompt: string; rubric: string; modelAnswer: string };
export type QuestionResponse =
  | { type: "mcq"; selected: number[]; correct: boolean; at: string }
  | { type: "short"; input: string; correct: boolean; at: string }
  | { type: "free"; text: string; at: string; feedback?: { verdict: "correct" | "partial" | "incorrect"; markdown: string } };
export type ServerEvent =
  | { type: "snapshot"; notebook: Notebook } | { type: "cell"; cell: Cell }
  | { type: "turn"; turn: Turn } | { type: "meta"; meta: NotebookMeta };
```
Threading rules:
- `cells` is kept in insertion order.
- A top-level cell has no `parentId`.
- The thread of cell X is every cell with `parentId === X`, in array order, rendered under X.
- Asking from inside a thread reuses that thread's root as `parentId`, so threads are exactly one level deep.

### 4. omp bridge (`src/server/omp.ts`)
`class OmpProcess` has one instance per notebook, created lazily on that notebook's first prompt.

**Spawn.** `Bun.spawn` with `cwd: root` and stdin, stdout and stderr all set to `"pipe"`:
```
omp --mode rpc --no-title --no-extensions --no-skills --no-rules --no-lsp
    --cwd <root> --session-dir <root>/.kyoshi/sessions/<notebookId>
    --tools read,grep,glob,task,web_search
    --system-prompt <pkg>/omp/prompts/teacher.md  -e <pkg>/omp
    --approval-mode yolo  [--model <config.model>]  --thinking <config.thinking>
```
- `<pkg>` = `new URL("../..", import.meta.url).pathname`.
- `yolo` is safe because every enabled tool is read-only.

**Framing:**
- Decode stdout as UTF-8, split on `\n`, and `JSON.parse` each non-empty line.
- Wait 20 s for `type:"ready"`. On timeout, throw `omp did not become ready: <stderr tail>`.
- If `ready.supportedProtocolVersions` includes 2, send `{"type":"negotiate_protocol","protocolVersion":2}` first and reassemble `rpc_chunk` sequences (validated `chunkId`/`index`/`count`/`byteLength`, strict UTF-8). The model catalog exceeds v1's 1 MiB frame cap.
- Then send these in order, awaiting each `response`:
  1. `{"type":"set_event_filter","events":null,"messageUpdates":"delta"}`
  2. `{"type":"open_session","sessionDir":"<same dir>"}`
  3. `{"type":"set_host_tools","tools":TOOL_DEFS}`
- `TurnRunner` then re-applies the notebook's `agent` overrides (`set_model`, `set_thinking_level`, `set_fast_mode`). An override omp rejects is dropped from the notebook and logged, so a removed model never blocks startup.
- Keep a ring buffer of the last 50 stderr lines.

**Agent controls** (model / effort / fast tier, per notebook):
- `GET /api/notebooks/:id/agent` → `AgentStatus` from `get_state` + `get_available_thinking_levels` (starts omp).
- `GET /api/notebooks/:id/agent/models` → `{models:[{provider,id,name,efforts}]}` from `get_available_models`, cached per process.
- `PATCH /api/notebooks/:id/agent {model?:{provider,id}, thinking?, fast?}` → applies in that order, validates `thinking` against the live model's levels (omp accepts unknown levels silently), saves `notebook.agent`, broadcasts `{type:"agent"}`. 409 while busy.
- `POST /api/notebooks/:id/agent/default` → writes the live model (`provider/id`) and effort to `config.json` for future spawns.
- After every turn the runner broadcasts fresh status (context usage) over SSE.

**API:**
- `send(cmd)`: auto-assigns `id: "k"+n`, resolves on the matching `response`, and rejects with `error` when `success:false`.
- `prompt(message): Promise<{status, error?}>`: resolves on an ack carrying `data.agentInvoked:false`, or on `prompt_result` with the same id.
- `abort()`: sends `{"type":"abort"}`.
- `onEvent(fn)`.
- `onHostToolCall(fn: call => Promise<{text, isError?}>)`: writes `{"type":"host_tool_result","id":call.id,"result":{"content":[{"type":"text","text":…}]},"isError":…}`. A `host_tool_cancel {targetId}` drops that pending call without writing a result.
- `kill()`.
- Ignore every other frame type, including `extension_ui_request`, `available_commands_update` and `notice`.

**Lifecycle:**
- If the process exits with a prompt pending, reject it with `omp exited (code N): <stderr tail>` and mark the instance dead. `TurnRunner` drops it, and the next prompt respawns.
- Kill a process after 15 min with no running turn.
- `serve`'s shutdown handler kills every instance.

**Extension anchor.** `omp/index.ts` is `export default function kyoshi(): void {}`, with a one-line comment saying it exists only so omp treats `omp/` as an extension root and loads `omp/agents/*.md`.

**Fixture.** `test/fixtures/capture.ts` runs one real prompt through `OmpProcess` in a temp workspace with a `notes.md`, and writes every frame to `test/fixtures/rpc-turn.jsonl`. Commit the output; step 5's tests replay it.

### 5. Turn runner (`src/server/turns.ts`)
`class TurnRunner` has one instance per notebook, kept in a `Map` in `http.ts`. It holds the in-memory `Notebook`, its `OmpProcess`, and the SSE subscribers.

**`startPrompt({text, parentId?, quote?})`:**
- Return 409 `{error:"turn_running"}` if any turn is `running`.
- Otherwise create `Turn {kind:"prompt", parentId, status:"running", activity:[]}` and a prompt cell, persist, broadcast, and send the model this message:
  ```
  The learner is asking about earlier notebook cell <cellId>. Quoted passage:
  > <quote.text lines, each prefixed "> ", truncated to 2000 chars>

  <text>
  ```
  The first block is included only when `quote` is present.
- If the title is still `Untitled notebook`, set it to the first 60 chars of `text`, cut at a word boundary, and broadcast `meta`.

**Event fold.** Every new cell inherits `turn.parentId`.
- `message_update` + `assistantMessageEvent.type==="text_delta"`: append `delta` to the turn's current content cell, creating `{kind:"content",status:"streaming",markdown:""}` if there is none.
- An assistant `message_end` with a non-empty current cell: append `"\n\n"`.
- A successful `pose_question` host call:
  - Mark the current content cell `done` and clear the current pointer.
  - Append the question cell.
  - Later text opens a new content cell.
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

**`abort()`:** if a turn is running, call `omp.abort()`. Return 204 either way.

**`answer(cellId, payload)`:**
- 404 if the cell is unknown or not a question.
- 409 `{error:"already_answered"}` if it already has a response. Each question accepts one locked submission.
- 400 if the payload type does not match the question.
- Grade it (step 7), store it, persist, broadcast.

**Batch rule:**
- `set` = every question cell sharing this cell's `turnId`.
- When every cell in `set` has a response and `turns[turnId].answersReported` is not true:
  - Set it to true.
  - Start an `answers` turn now if idle. Otherwise queue it and start it when the running turn resolves.

**`answers` turn:**
- `Turn {kind:"answers", parentId: <parentId of the question cells>}`, with no prompt cell. Its content cells render after the questions, in the same parent/thread.
- Model message:
  ```
  [kyoshi] The learner answered your question set.
  1. Cell <id> (mcq): "<prompt, 200 chars>" — chose: "<chosen option texts joined ' | '>" — <correct|incorrect>; correct: "<correct option texts>"
  2. Cell <id> (short): "<prompt>" — answered: `<input>` — <correct|incorrect>; key: <answers joined ', '>
  3. Cell <id> (free): "<prompt>" — wrote:
     <text, indented 3 spaces>
     → Grade this with grade_response before writing feedback.
  Give brief, targeted feedback on the mistakes (and confirm what was right in one line), then continue the lesson or offer next steps.
  ```

### 6. Host tools (`src/server/tools.ts`)
`TOOL_DEFS`:
1. **`pose_question`** (label `Pose question`)
   - Description: `Add a practice question cell to the notebook. The learner answers it in the UI; answers arrive in a later [kyoshi] message. Pose 1-5 questions per set, then end your turn.`
   - Parameters (JSON Schema): `{type:"mcq"|"short"|"free" (required), prompt:string (required, markdown+LaTeX), options?:[{text:string, correct:boolean}], answers?:string[], tolerance?:{abs:number}|{rel:number}, log?:"e"|"2"|"10", explanation?:string, rubric?:string, modelAnswer?:string}`.
   - Handler: run `validateQuestion`.
     - If there are problems, return `isError:true` with `Invalid question: <problems joined "; ">`.
     - Otherwise call `TurnRunner.addQuestion(question)` and return `Question posed as cell <id>.`
2. **`grade_response`** (label `Grade response`)
   - Parameters: `{cellId:string, verdict:"correct"|"partial"|"incorrect", feedback:string}`, all required.
   - Errors, each returned with `isError`: `No free-response question with id <cellId>` and `Question <cellId> has no answer yet`.
   - Otherwise set `response.feedback = {verdict, markdown: feedback}`, persist, broadcast, and return `Recorded.`

`TurnRunner` is the `onHostToolCall` handler and dispatches on `toolName`. An unknown name returns `isError` with `Unknown host tool <name>`.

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
- `validateQuestion(args): {question?: Question; problems: string[]}`:
  - Every type needs a non-empty `prompt`.
  - mcq: needs ≥2 options with non-empty text, ≥1 correct (`no option is marked correct`), and an `explanation`.
  - short: needs ≥1 answer, and each answer must satisfy `MQ.checkKey(a, log) === null`; otherwise report `answer "<a>": <err>`. Also needs an `explanation`.
  - free: needs `rubric` and `modelAnswer`.
- The server grades authoritatively. The client imports `MQ` only for the live preview.

### 8. Persistence and export (`src/server/store.ts`, `src/shared/outline.ts`)
**Store:**
- `listNotebooks()` reads `notebooks/*.json` and returns metas sorted by `updatedAt` descending.
  - A malformed file is skipped with a stderr warning naming it, and is never deleted.
- `createNotebook()` sets the title to `Untitled notebook`.
- `saveNotebook(nb)` writes `<id>.json.tmp` and then renames it over `<id>.json` (2-space JSON). It also rewrites `<id>.md`.
- `deleteNotebook(id)` kills omp, then removes `<id>.json`, `<id>.md` and `sessions/<id>/`.

**`renderNotebookMarkdown(nb)`** produces Obsidian-readable markdown that mcpq can parse:
- Frontmatter `title:`.
- Then the top-level cells in order:
  - prompt → `> [!question] You` followed by the quoted text.
  - content → the markdown verbatim.
  - question → `## Q<n>`, then the prompt, then:
    - mcq: `- [x]`/`- [ ]` options and a `> [!explanation]` block.
    - short: `answer: <answers joined ", ">` and the explanation callout.
    - free: `> [!example]- Model answer`.
    - If answered: `> [!note] Your answer` with a summary.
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
| `POST /api/notebooks` | 201 `Notebook` |
| `GET /api/notebooks/:id` | `Notebook` or 404 |
| `PATCH /api/notebooks/:id` | `{title}` 1-120 chars, else 400 → meta |
| `DELETE /api/notebooks/:id` | 204; 409 while a turn is running |
| `POST /api/notebooks/:id/prompt` | `{text (1-20000 chars), parentId?, quote?:{cellId,text}}` → 202 `{turnId}`; 400 if a referenced cell is unknown; 409 `turn_running`; 502 `omp_start_failed: <msg>` |
| `POST /api/notebooks/:id/abort` | 204 |
| `POST /api/notebooks/:id/cells/:cellId/response` | `{type:"mcq",selected:number[]}` \| `{type:"short",input}` \| `{type:"free",text}` → updated cell |
| `GET /api/notebooks/:id/events` | SSE: `snapshot` first, then `ServerEvent`s as `data: <json>\n\n`; `: ping` every 15 s |
| `GET /api/sources` | `{files:[{path,size}], truncated}`, recursive; skips dot-names and `node_modules`; caps at 5000 |
| `GET /api/sources/raw?path=` | `Bun.file` bytes with its content type. The path must stay under `root` after `realpath`, have no segment starting with `.`, and be a file; else 404 |
| `GET /*` | Static files from `<pkg>/dist/web`. Any other non-`/api` path → `index.html`. If `dist/web` is missing → 500 `Web build missing: run bun run build:web` |

### 10. Prompts (`omp/prompts/teacher.md`, `omp/agents/*.md`)
`teacher.md` is these sections, in order, joined with `\n\n---\n\n`:

1. A new preamble, verbatim:
   ```md
   You are Kyoshi, a teacher working inside the learner's course folder. Your current working directory IS the course material: lecture notes, slides, PDFs, problem sets. Ground every lesson in those files first; use general knowledge to fill gaps and say when you do.

   ## The notebook
   Everything you write becomes notebook cells the learner keeps and revisits. Write documents, not chat: start every substantive reply with a `## ` heading naming the idea (headings build the learner's outline), use `###` for sub-steps, keep each reply focused on one idea. Never narrate tool use ("let me search…").

   ## Sources
   - Before teaching a topic, find it in the workspace (`grep`/`glob`, then `read` the relevant range). For broad or multi-file questions, dispatch the `librarian` agent via `task`.
   - Cite claims taken from files as markdown links: `[label](/source/<relative path>#L<start>-L<end>)`, or for PDFs `[label](/source/<path>#page=<n>)`. Paths are relative to the workspace root.
   - Never read or cite anything under `.kyoshi/`.

   ## Questions
   - Use `pose_question` for practice: `mcq` for discriminating misconceptions, `short` for a computed value or expression (answer keys use the grammar below), `free` for explanations/proofs (give a rubric and model answer; you grade it later with `grade_response`).
   - After posing a set (1–5 questions), end your turn. Answers arrive as a `[kyoshi]` message; grade every free response with `grade_response` before giving feedback.
   - For a full practice set on a topic, you may dispatch the `examiner` agent and pose the questions it returns.

   ## Follow-ups on earlier cells
   When a message quotes an earlier cell, answer about exactly that passage; it will be shown as a thread under that cell. Be concise and do not repeat the whole lesson.
   ```
2. learnharness `src/agent/system-prompt.md`, with "learning harness" changed to "Kyoshi".
3. learnharness `src/agent/prompts/teacher/{05-method,20-teaching,28-predictions,30-question-principles}.md` and `shared/{10-voice,15-accuracy,16-mental-model,40-formatting}.md`, edited:
   - Replace the tool names `quiz`, `probe`, `explain`, `recall`, `ask_user_question`, `request_file_access` and `probe_done` with `pose_question`.
   - Delete sentences about plan blocks, the dock, the "Check your understanding" collapse, confidence rails, and jobs.
   - Keep the LaTeX rules in `40-formatting.md` verbatim, including the JSON-string `\\` rule.
4. From mcpq `SKILL` (`mcpq.py:426-780`): the "Writing lessons" and "Writing good questions" sections. From `SPEC`: the callout list (`definition`, `theorem`, `lemma`, `proof`, `example`, `intuition`, `mistake`, `summary`).
5. From mcpq `SPEC`: the short-answer key grammar subsection, under the heading `## Short-answer key grammar`.

Leave out these learnharness files, because each depends on learnharness-only tools or UI:
- `teacher/10-planning.md`, `40-jobs.md`, `50-demos.md`
- `shared/20-question-tools.md`, `25-confidence.md`, `30-learner-files.md`
- `prober/`, `practice/`

`omp/agents/librarian.md`:
```md
---
name: librarian
description: Finds and excerpts the passages in the learner's course folder relevant to a topic, with exact file/line or page citations.
tools: read, grep, glob
thinking-level: low
---
You search the current working directory (course materials) for everything relevant to the requested topic. Use glob to map files, grep for terms and synonyms, read the relevant ranges (PDFs: read by page). Never read `.kyoshi/`.
Return: for each relevant source, `path` + line range or page, a verbatim excerpt (≤25 lines), and one line on what it covers. Then list the notation/definitions the sources use, and any gaps (topic not covered). No teaching, no prose beyond that.
```

`omp/agents/examiner.md`:
- Frontmatter:
  - `name: examiner`
  - `description: Writes grounded practice question sets (mcq/short/free) from the course folder.`
  - `tools: read, grep, glob`
  - `thinking-level: medium`
  - `output:` the YAML form of `{type:"object", properties:{questions:{type:"array", items:<pose_question parameters schema>}}, required:["questions"]}`
- Body: write the requested number of questions on the topic, grounded in workspace files. Follow the mcpq "Writing good questions" rules (paste them in): plausible distractors, one idea per question, explanations that teach. Mix types as requested and put LaTeX in `$…$`. Paste in the short-answer key grammar subsection so that `short` keys are valid.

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
  - Callouts (`> [!type]`): card style, with a 12px uppercase label at `0.1em` tracking in `--section-label`.
- Accents use only the portfolio hues:
  - correct: `#34d399`, with a dot ring `0 0 0 4px rgba(52,211,153,.15)`;
  - incorrect or partial: `#d97706` in light mode, `#fbbf24` in dark;
  - the running-turn dot reuses the portfolio's 1.8s blink, disabled under `prefers-reduced-motion`.
- A fixed 70×70 SVG grid background, ported from `layouts/partials/grid-background.html`.

**Markdown** (`web/src/md/`):
- Port `streamdownPlugins` and `MessageResponse` from `learnharness/components/ai-elements/message.tsx:330-400` as `Markdown({children})`. Drop the message action buttons.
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
- **Navigation pane:** starts at 16.5rem, with a resizable right divider (200–360px). Becomes a toggle drawer below 1024px.
  - A `NOTEBOOKS` label, then the list by `updatedAt` with a `+ New` text button. Double-click a name to rename it inline (calls PATCH).
  - An `OUTLINE` label, then the `extractOutline` items, indented by level, with prompt items muted and a thread-count badge on items that have threads.
  - The active item, tracked by an IntersectionObserver on the anchors, gets `var(--strong)` and a 1px underline bar.
  - Clicking an item runs `getElementById(anchor).scrollIntoView({behavior:"smooth", block:"start"})` and flashes the cell's background with `--hover-fill` for 800 ms.
- **Workspace panes** (`WorkspacePanes.tsx`): a viewport-bounded grid for navigation, notebook, and optional file preview. Splitters redistribute actual layout space, so notebook text, header, and composer reflow rather than being covered. The notebook and preview scroll independently; notebook outline tracking and auto-scroll use the notebook scroll container.
  - The notebook retains at least 360px in side-by-side mode. Preview starts at 480px, clamps to the available space, and returns that space to the notebook when closed. Pane sizes persist locally. Dividers support pointer/touch dragging, arrow keys in 32px steps, Home/End for bounds, and double-click to reset.
  - Below 800px, notebook and preview stack vertically with a horizontal divider; vertical sizing is stored separately. Navigation stays accessible through the sidebar toggle.
- **File preview pane:** opened by `openSource`, with a path chip, file-browser tab, and close button. It participates in the workspace grid rather than floating over the notebook.
  - `.md` / `.markdown` and `.html` / `.htm` always open in **Preview**, even for `#L<a>-L<b>` citations. **Source** is an explicit choice; selecting it scrolls to and highlights cited lines. Line citations are not interpreted as rendered heading targets.
  - Obsidian reading syntax: `[[Note|label]]`, heading/block links, relative Markdown links/images, `![[Note]]`, heading/block embeds, image dimensions, YAML properties, `==highlights==`, `%%comments%%`, tags, footnotes, and callouts with custom titles and `+` / `-` folding. Existing math, Mermaid, code highlighting, GFM tables and task lists remain available. Code/math syntax is not rewritten as note syntax.
  - The workspace acts as the vault. Note resolution tries the current directory, vault paths, then an unambiguous basename. Missing/ambiguous notes and failed loads show errors rather than guessing. Note embeds stop at cycles or eight ancestry levels; only Markdown and images embed inline. Obsidian plugins/app runtime, backlinks/graph UI, and YAML alias-based note discovery are not provided.
  - `.html` / `.htm` render as static documents in an opaque, script-disabled sandbox, also with Source access. Relative local CSS/images/fonts load through `/api/sources/assets/<path>`. Scripts, submissions, popups, nested documents, non-fragment navigation, and remote/root-relative resources are disabled. Raw HTML is served as a plain-text attachment; resource routes retain workspace containment and hidden-file protections.
  - `.pdf` files use `<iframe src="/api/sources/raw?path=…#page=n">`; images use `<img>`. Other text stays line-numbered.
  - A **Course files** tab lists `/api/sources`; clicking a file opens it.

**Cells** — one module per kind, split into a browser-safe model and a view:
- `src/shared/cells/<kind>.ts`: the cell's data type plus a `CellModel` (`sourceText` for Ask/Copy, `toMarkdown` for the `.md` export, `outline` for the left rail, `numbered` for `## Q<n>`). `src/shared/cells/index.ts` holds the exhaustive `cellModels` registry; `Cell` in `src/shared/types.ts` is the union of the kind types.
- `web/src/cells/<kind>/`: the view component and its CSS (imported by the view), registered in the exhaustive `cellViews` map in `web/src/cells/registry.ts`. Kind-agnostic chrome (frame, toolbar, threads, activity line) lives in `web/src/cells/` with `cells.css`.
- Adding a kind: type + model, add to the `Cell` union, register in both maps (tsc flags a missing entry), then create the cell where it originates (host tool / `TurnRunner`).
- **Shared frame:** each top-level cell is `<section id="cell-<id>">`, separated by 1px `--divider` rules.
  - The left gutter has a mono chip `[n]` (the 1-based top-level index, `tabular-nums`, `--sub`).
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
    - A `Check` button submits.
    - Once answered, show the verdict, the accepted keys, and the explanation.
  - **free:**
    - An auto-growing mono `textarea` (`Mod+Enter` submits), with a live `<Markdown>` preview below it, debounced 150 ms, so LaTeX in `$…$` renders while typing.
    - Once answered, show the rendered answer, then `Awaiting feedback…` until `feedback` arrives, then the verdict badge and the feedback markdown, plus a `Show model answer` disclosure.
- **Thread:** below its root, a container indented 1.5rem with a 1px `--timeline-line` left border. Thread cells use the same components without gutter numbers. The footer has a `Reply in thread` button.

**Ask flow:**
- `Ask` on a cell sets the composer anchor to `{parentId: root of that cell, quote: {cellId, text: first 1500 chars of the cell's markdown/prompt/question prompt}}`.
- Selecting text inside a cell shows a floating `Ask about this` button that sets the anchor with `quote.text` equal to the selection.
- The composer shows a dismissible chip: `Asking about [n] "<first 40 chars>"`.
- Sending posts `/prompt` with `parentId` and `quote`, then scrolls to the thread.
- Without an anchor, cells append at the end. The view auto-scrolls only if it was already within 200px of the bottom.

**Composer:**
- Textarea: Enter sends, Shift+Enter inserts a newline.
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
- `/Users/julian/Documents/mcpq/mcpq.py:1337-1880`: `MATH_JS`, ported verbatim into `src/shared/grading/mq.js`.
- `/Users/julian/Documents/mcpq/mcpq.py:35-780`: `SPEC` and `SKILL`, the source text for the teacher and examiner prompts.
- `/Users/julian/Documents/learnharness/components/ai-elements/message.tsx:330-400` and `src/core/math-delims.ts`: the Streamdown + KaTeX config to port.
- `/Users/julian/Documents/learnharness/src/agent/prompts/`: the teacher corpus; the selection is in step 10.
- `/Users/julian/Documents/portfolio-hugo/assets/css/main.css:13-190` and `assets/fonts/`: tokens, base rules and fonts.

## Verification
Prerequisites:
- In `/Users/julian/Documents/kyoshi`, run `bun install && bun run build:web && bun link`.
- `omp` must work with its default model, since `config.model` is null.

1. **`bun test`:**
   - `test/grading.test.ts`:
     - Key `"1/2"`: input `"0.5"` → true, `"2/4"` → true, `"0.6"` → false.
     - Key `"2x"` with input `"x+x"` → true.
     - Key `"\"Major\""` with input `major.` → true.
     - `gradeMcq` with options [T,F,T]: selection [0] → false, [0,2] → true.
     - `validateQuestion` on a short question with answer `"2**"` reports `answer "2**"`.
     - An mcq with no correct option reports `no option is marked correct`.
   - `test/turns.test.ts`:
     - Replay `rpc-turn.jsonl` through a fake `OmpProcess` that has the same interface and emits the recorded frames. Expect one prompt cell, content markdown equal to the concatenated `text_delta`s, the turn `completed`, and one activity entry per recorded non-host `tool_execution_start`.
     - A synthetic `pose_question` `host_tool_call` mid-stream yields content → question → content.
     - Answering both questions of a 2-question turn sends exactly one `answers` prompt, containing both cell ids.
     - Answering again returns 409.
   - `test/outline.test.ts`: markdown ``"## A\n```\n## not\n```\n### B"`` gives `A` (level 2, `-h0`) and `B` (level 3, `-h1`). A thread cell is excluded, and its root has `threadCount: 1`.
   - `test/workspace.test.ts`:
     - A second `initWorkspace` leaves `config.json` unchanged.
     - `findWorkspace(tmp/a/b)` returns `tmp`.
     - The sources guard rejects `../x`, `.kyoshi/config.json` and a symlink pointing outside the root.
   - `test/examiner-schema.test.ts`: the examiner `output` items schema deep-equals the `pose_question` `parameters`.
2. **CLI:**
   - Setup: `mkdir -p /tmp/kdemo && cd /tmp/kdemo`, then write a `notes.md` containing `## Bayes' theorem`, `$$P(A\mid B)=\frac{P(B\mid A)P(A)}{P(B)}$$` and a worked example.
   - `kyoshi serve` prints `No kyoshi workspace found…` and exits 1.
   - `kyoshi init` prints `Initialized kyoshi workspace in /tmp/kdemo/.kyoshi`, and `.kyoshi/.gitignore` contains `*`.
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
   - Select a phrase in the first content cell, use `Ask about this`, and send `why is the denominator there?`. The reply renders as a thread under that cell (not at the bottom), and its outline item shows a thread badge.
   - Press `Stop` mid-answer: the footer reads `Stopped`.
   - Toggle dark mode: the dark tokens apply and survive a reload.
4. **Persistence:**
   - Press Ctrl-C: `.kyoshi/server.lock` is removed.
   - Run `kyoshi serve` again: the notebook reloads with all cells and responses.
   - Ask `what did I get wrong earlier?`: the reply names the mcq, which proves the omp session resumed from `.kyoshi/sessions/<id>/`.
   - `.kyoshi/notebooks/<id>.md` contains `## Q1` with `- [x]` lines, and `mcpq check .kyoshi/notebooks/<id>.md` exits 0.

## Assumptions & contingencies
Defaults (each can be overridden):
- **Storage:** JSON is the source of truth, with a `.md` export rewritten on every save.
- **Asking about an earlier cell:** the answer renders as an inline thread under that cell.
- **Stack:** Bun + Vite React, installed as a global CLI.
- **Question types:** all three. Free response has a live LaTeX preview.
- **omp:** one process and one session directory per notebook.

Contingencies if omp behaves differently at execution time:
- **Delta frames:** if the step 4 fixture shows `message_update` frames without `assistantMessageEvent.delta` under `messageUpdates:"delta"`, drop that `set_event_filter` and derive deltas by diffing `message.content` text per `messageId`.
- **Subagents not loading:** if `librarian`/`examiner` don't show up in the `task` tool description (check `get_state` → `data.systemPrompt`), copy `omp/agents/*.md` into `<root>/.kyoshi/ext/agents/` plus `ext/index.ts` at serve start, and pass `-e <root>/.kyoshi/ext` instead.
- **Tool use breaks under `--system-prompt`:** if the fixture run shows the model no longer using tools correctly, switch to `--append-system-prompt` with the same file.
- **Tool errors not surfaced:** if a `host_tool_result` with `isError:true` doesn't reach the model as an error, return the text without `isError`, prefixed `ERROR: `.
