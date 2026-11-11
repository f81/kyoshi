# Working on Kyoshi

Kyoshi is a Bun CLI and local web app that teaches a folder of course material through any ACP agent. The spec is `KYOSHI_PLAN.md`; keep it in sync when behavior changes.

Read the project skills in `.agents/skills/` before editing (`.claude/skills` links to the same files):

- `kyoshi-codebase/SKILL.md` — layout, data flow, conventions, verification. Read before changing `src/`, `web/`, `prompts/`, or `test/`.
- `kyoshi-cells/SKILL.md` — adding or changing a notebook cell kind.

Checks before calling work done: `bun run typecheck`, `bun test`, `bun run build:web`, then look at the change in a browser in light and dark mode. Users install from `main`, so commit the rebuilt `dist/web` together with any change to `web/` or `src/shared`.
