# Kyoshi

Kyoshi turns any folder of course material into a local, interactive notebook teacher. Point it at your lecture notes, slides, PDFs, or problem sets; it starts a web app where an AI agent reads the material and teaches it back to you — step by step, with worked examples and practice questions it grades.

Kyoshi does not ship a model or favor a harness. It drives any coding agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com) (ACP): pick one from Kyoshi's agent list — Claude, Codex, Gemini CLI, GitHub Copilot, Grok, OpenCode, goose, Cursor, omp, and more — or enter any ACP command yourself.

## Features

- **A notebook, not a chat log.** Lessons, examples, and questions arrive as Markdown cells with KaTeX math, syntax-highlighted code, Mermaid diagrams, and callouts. An outline in the left rail lets you jump to any earlier cell.
- **Teaching that checks understanding.** In teach mode the agent explains one step, then poses one diagnostic question and adapts to your answer. Practice and notes modes are available too.
- **Three question types.** Multiple choice, short answer (numeric and symbolic answers graded by a math-aware checker, e.g. `x+x` matches `2x`), and free response with a live LaTeX preview.
- **Verified multiple choice.** Every MCQ is solved blind by a fresh agent session before you see it; any disagreement, ambiguity, or error rejects the question.
- **Ask about anything.** Select a passage and ask about it; the clarification is woven into that cell instead of piling up as replies.
- **Grounded in your files.** Citations link to the exact lines or page in a side-by-side preview of the source. Mention files with `@` in the composer; `⌘K` searches the notebook outline and course files.
- **Two teaching styles.** Standard, and an ADHD-friendly mode with smaller cells and lighter presentation.
- **Plain files.** Each notebook is stored as JSON with a Markdown export next to it, inside the folder you are studying.

## Requirements

- [Bun](https://bun.sh) 1.2 or newer.
- The agent you choose, installed and on your `PATH`, plus an account with it; sign in through that agent's own CLI before teaching. Kyoshi never installs agents. Python-based ones run through [uv](https://docs.astral.sh/uv/) (`uvx`).

## Install

```sh
bun add -g github:f81/kyoshi
```

This installs the latest commit on `main`; there are no releases to pick. Update with `bun update -g @f81/kyoshi`. The command is `kyoshi`.

## Quick start

```sh
cd ~/courses/linear-algebra
kyoshi init           # creates .kyoshi/ in this folder
kyoshi serve --open   # serves http://127.0.0.1:4777 and opens it
```

The first time, the web app asks you to choose an agent. Then ask something like *"Teach me chapter 3"*, *"Give me five practice problems on eigenvalues"*, or *"Write notes on the lecture-4 slides"*.

To set the agent from the terminal instead: `kyoshi init --agent "opencode acp"`.

## Commands

| Command | Description |
|---|---|
| `kyoshi init [dir] [--agent "<command>"]` | Create `.kyoshi/` in `dir` (default: the current directory). Refuses `$HOME` and `/`. Safe to re-run; `--agent` sets or replaces the workspace's agent command. |
| `kyoshi serve [--port N] [--open]` | Serve the workspace that contains the current directory. If the port is taken, the next 19 are tried, then any free port. `--open` opens the browser. |
| `kyoshi help` | Show usage. |
| `kyoshi --version` | Show the installed version. |

## Choosing an agent

Open the gear icon in the header (it opens by itself while no agent is chosen):

- **Agent list.** Kyoshi's own [`agents.json`](agents.json), fetched from this repository's `main` branch (the copy shipped with your install is used offline). Kyoshi never installs or downloads agents: a row is Ready when its CLI is on your `PATH` (e.g. Grok Build as `grok agent stdio`, MiniMax Code as `mcode acp`, OpenCode as `opencode acp`, omp as `omp acp`), or for Python agents when `uvx` is; otherwise it shows "Not installed" and can't be chosen until you install it yourself. Each Ready row shows the command it runs, and choosing it saves that command. Agents listed as "No command yet" need their ACP command entered by hand.

  An agent can still need its own login before it can teach.
- **Any ACP command.** Anything that speaks ACP v1 over stdio and accepts MCP stdio servers works, listed or not.

Changes apply to every notebook in the workspace without restarting Kyoshi. Model, effort, and fast-mode controls appear next to the composer when the agent advertises them.

## Configuration

`kyoshi init` writes `.kyoshi/config.json`:

```json
{
	"version": 1,
	"model": null,
	"thinking": "medium",
	"port": 4777,
	"agentCommand": null
}
```

| Field | Meaning |
|---|---|
| `agentCommand` | The ACP agent to launch, with arguments; `null` until one is chosen. It runs directly, not through a shell: quoting works, but pipes, variable expansion, and `NAME=value` prefixes do not (use `env NAME=value agent acp` or a wrapper script). |
| `model`, `thinking` | Workspace defaults. Applied only when the agent advertises a matching model and effort level. |
| `port` | Default port for `kyoshi serve`. |

Manual edits to `config.json` take effect on the next `kyoshi serve`.

## Workspace layout

```
your-course/
  .kyoshi/
    .gitignore                 # ignores everything in .kyoshi/
    config.json
    notebooks/<id>.json        # source of truth
    notebooks/<id>.md          # Markdown export, rewritten on every save
    sessions/<id>/acp-session.json
    server.lock                # present while `kyoshi serve` runs
  ...your course files
```

## Security

- The server listens on `127.0.0.1` only and rejects requests whose `Host` is not a loopback name, or whose `Origin` does not match for mutating requests.
- The source preview only serves files inside the workspace, excluding dot-paths and symlinks that escape it.
- Installable agents are downloaded from the publishers named in `agents.json`. Kyoshi verifies a checksum only when the list provides one.
- **Kyoshi is not a sandbox.** The agent runs as you, with your permissions, and may use its own tools without asking Kyoshi. Kyoshi approves read-only requests and rejects write/execute permission requests it is asked about, but only use agents you trust.

## Development

```sh
git clone https://github.com/f81/kyoshi.git
cd kyoshi
bun install
bun run build:web     # builds the web app into dist/web
bun link              # puts `kyoshi` on your PATH, pointing at this checkout
```

| Task | Command |
|---|---|
| Tests | `bun test` |
| Typecheck | `bun run typecheck` |
| Web dev server (proxies `/api` to `127.0.0.1:4777`) | `bun run dev:web` |

Server code lives in `src/server`, browser-safe code shared with the web app in `src/shared`, and the React app in `web/`. The teaching prompts sent to every agent are in `prompts/`. The full design spec is [`KYOSHI_PLAN.md`](KYOSHI_PLAN.md). Coding agents working on Kyoshi should start with [`AGENTS.md`](AGENTS.md) and the project skills in `.agents/skills/`.

### Shipping changes

Users install straight from `main`, so `main` must always carry a current build of the web app: `dist/web` is committed. After changing anything under `web/` (or `src/shared`, which the web app bundles), run `bun run build:web` and commit `dist/web` with the change. The build is deterministic, and the `Web build` GitHub Action fails when the committed `dist/web` doesn't match a fresh build. The only runtime dependency is `@agentclientprotocol/sdk`; the web app's libraries are bundled at build time.

### Maintaining the agent list

`agents.json` started as a copy of the ACP registry and the agents on [agentclientprotocol.com/get-started/agents](https://agentclientprotocol.com/get-started/agents); it is now maintained here. Kyoshi fetches it from `https://raw.githubusercontent.com/f81/kyoshi/main/agents.json` at most hourly, so a merged change reaches users without a release. Each entry has `id`, `name`, optional `version`, `description`, `website`/`repository`, and a `distribution` with one or more of:

Kyoshi never installs or downloads agents; each distribution only tells it which executable to look for on `PATH` and how to start it in ACP mode.

| Key | Meaning |
|---|---|
| `npx` | `{package, bin, args?, env?}` — npm package; `bin` (required) is the executable it installs, run from `PATH`. |
| `binary` | per-platform (`darwin-aarch64`, `linux-x86_64`, …) `{archive, cmd, args?, env?, sha256?}` — the basename of this platform's `cmd` is run from `PATH`; `archive`/`sha256` are informational. |
| `uvx` | `{package, args?, env?}` — Python package run through `uvx`. |
| `system` | `{executable, args}` — a CLI from its publisher's own installer; runs when `executable` is on `PATH`. |

An entry without `distribution` is listed with its website and "No command yet". Run `bun test test/agent-registry.test.ts` after editing; it also checks the bundled list loads.

## License

[MIT](LICENSE). The bundled Geist and JetBrains Mono fonts are licensed under the SIL Open Font License 1.1.
