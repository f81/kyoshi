# Worked example: a `figure` cell (Mermaid diagram + title + caption)

Everything below was applied to a copy of the repo and checked: `bunx tsc -p .` clean, `bun test` 54/54 including the new test, `bun run build:web` OK, and the cell rendered in the browser (diagram, caption math, outline entry `kind-figure`). It is **not** applied to the repo; use it as the template for a real kind.

Goal: the teacher calls a `show_figure` host tool; a figure cell appears in the notebook between the surrounding text, is exported to Markdown as a mermaid fence, and gets an outline entry.

## 1. Shared type + model — `src/shared/cells/figure.ts` (new)

````ts
/** Figure cell: a titled Mermaid diagram the teacher shows with `show_figure`. */
import type { CellBase } from "../types.ts";
import type { CellModel } from "./index.ts";

export interface FigureCell extends CellBase {
	kind: "figure";
	title: string;
	/** Mermaid source, without the ``` fence. */
	mermaid: string;
	caption?: string;
}

export const figureModel: CellModel<FigureCell> = {
	sourceText: (cell) => cell.mermaid,
	revisable: { field: "caption", get: (cell) => cell.caption ?? "", set: (cell, caption) => ({ ...cell, caption }) },
	toMarkdown: (cell) => [
		`**${cell.title}**`,
		``,
		"```mermaid",
		cell.mermaid,
		"```",
		``,
		...(cell.caption ? [cell.caption, ``] : []),
	],
	outline: (cell) => [{ level: 2, kind: "figure", text: cell.title.slice(0, 60), anchor: `cell-${cell.id}` }],
};
````

## 2. Union — `src/shared/types.ts`

````ts
import type { FigureCell } from "./cells/figure.ts";
// …
export type Cell = PromptCell | ContentCell | QuestionCell | FigureCell;
````

## 3. Model registry — `src/shared/cells/index.ts`

````ts
import { figureModel } from "./figure.ts";
// …
export const cellModels: { [K in CellKind]: CellModel<CellOf<K>> } = {
	prompt: promptModel,
	content: contentModel,
	question: questionModel,
	figure: figureModel,
};
````

## 4. Outline kind — `src/shared/outline.ts`

````ts
kind: "prompt" | "heading" | "question" | "figure";
````

## 5. View + CSS — `web/src/cells/figure/`

`FigureView.tsx`:

````tsx
/** Figure: title label, the Mermaid diagram (via the shared Markdown
 * pipeline, so theming/zoom/copy match diagrams in prose), optional caption. */
import type { FigureCell } from "@shared/cells/figure";
import { Markdown } from "../../md/Markdown";
import type { CellViewProps } from "../registry";
import "./figure.css";

export function FigureView({ cell }: CellViewProps<FigureCell>) {
	return (
		<figure className="figure-cell">
			<div className="section-label">Figure · {cell.title}</div>
			<Markdown>{"```mermaid\n" + cell.mermaid + "\n```"}</Markdown>
			{cell.caption && (
				<figcaption className="figure-caption prose-k">
					<Markdown>{cell.caption}</Markdown>
				</figcaption>
			)}
		</figure>
	);
}
````

`figure.css`:

````css
/* Figure cell. Tokens only — both themes come for free. */
.figure-cell {
	margin: 0;
	padding: 1rem 1.125rem;
	border: 1px solid var(--line);
	border-radius: 0.875rem;
	background: var(--raise);
}
.figure-caption {
	margin-top: 0.5rem;
	font-size: 13.5px;
	color: var(--mut);
}
````

Register in `web/src/cells/registry.ts`:

````ts
import { FigureView } from "./figure/FigureView";
// …
	question: QuestionView,
	figure: FigureView,
````

## 6. Host tool — `src/server/tools.ts`

Append to `TOOL_DEFS`:

````ts
	{
		name: "show_figure",
		label: "Show figure",
		description:
			"Add a figure cell with a Mermaid diagram (flowchart, sequence, state…) to the notebook. Use for structure the learner should look at; plain prose explanations stay in your message.",
		parameters: {
			type: "object",
			properties: {
				title: { type: "string", description: "Short figure title." },
				mermaid: { type: "string", description: "Mermaid source without ``` fences." },
				caption: { type: "string", description: "Optional Markdown caption." },
			},
			required: ["title", "mermaid"],
		},
	},
````

Extend the target interface and dispatch (validate here; return `isError` so the model can retry):

````ts
export interface HostToolTarget {
	addFigure(figure: { title: string; mermaid: string; caption?: string }): string;
	// …existing members
}

// in runHostTool, before the "Unknown host tool" fallback:
	if (call.toolName === "show_figure") {
		const args = (call.arguments ?? {}) as { title?: unknown; mermaid?: unknown; caption?: unknown };
		if (typeof args.title !== "string" || !args.title.trim() || typeof args.mermaid !== "string" || !args.mermaid.trim()) {
			return { text: "Invalid figure: title and mermaid are required", isError: true };
		}
		const caption = typeof args.caption === "string" && args.caption.trim() ? args.caption : undefined;
		const id = target.addFigure({ title: args.title, mermaid: args.mermaid, ...(caption ? { caption } : {}) });
		return { text: `Figure shown as cell ${id}.` };
	}
````

`TOOL_DEFS` is exposed to every ACP agent through Kyoshi's MCP server when a session starts, so no other wiring is needed. Restart `kyoshi serve` (new agent sessions pick it up) to use it.

## 7. TurnRunner — `src/server/turns.ts`

The first new host-created kind should extract the generic part of `addQuestion` into a helper (do this refactor once; later kinds reuse it):

````ts
import type { FigureCell } from "../shared/cells/figure.ts";
import type { Question, QuestionCell, QuestionResponse } from "../shared/cells/question.ts";
// and add `type CellBase` to the ../shared/types.ts import

	/** Appends a cell created by a host tool to the running turn. Closes the
	 * streaming content cell first so text after the tool call starts a new
	 * content cell below this one (keeps notebook order = agent order). */
	private appendToolCell<C extends Cell>(fields: Omit<C, keyof CellBase>): C {
		const turn = this.turn;
		const turnId = turn?.id ?? Object.keys(this.notebook.turns).at(-1) ?? newId("t_");
		if (this.currentContentId) {
			const cell = this.notebook.cells.find((c) => c.id === this.currentContentId);
			if (cell && cell.kind === "content" && cell.status === "streaming") cell.status = "done";
			this.currentContentId = null;
		}
		const cell = {
			id: newId("c_"),
			createdAt: new Date().toISOString(),
			turnId,
			parentId: turn?.parentId,
			...fields,
		} as C;
		this.notebook.cells.push(cell);
		void this.save();
		this.broadcast({ type: "cell", cell });
		return cell;
	}

	addQuestion(q: Question): CellId {
		return this.appendToolCell<QuestionCell>({ kind: "question", question: q }).id;
	}

	addFigure(figure: { title: string; mermaid: string; caption?: string }): CellId {
		return this.appendToolCell<FigureCell>({ kind: "figure", ...figure }).id;
	}
````

`test/fixtures/capture.ts` also implements `HostToolTarget`; add a stub so tsc passes:

````ts
		addFigure(): string {
			return newId("c_");
		},
````

## 8. Teach the teacher

Add one bullet near the `pose_question` bullets in **both** `prompts/teacher.md` and `prompts/teacher-adhd.md`, e.g.:

````md
- Use `show_figure` for a diagram the learner should study on its own (pipelines, dependency chains, state machines). Small inline sketches can stay as ```mermaid fences in your text.
````

## 9. Test — `test/turns.test.ts` (inside `describe("TurnRunner")`)

````ts
test("show_figure adds a figure cell between the surrounding text cells", async () => {
	const kyoshiDir = await tempDir();
	const store = new NotebookStore(kyoshiDir);
	const notebook = await store.createNotebook();
	const frames: RpcFrame[] = [
		{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Before " } },
		{
			type: "host_tool_call",
			id: "h1",
			toolCallId: "tc1",
			toolName: "show_figure",
			arguments: { title: "Pipeline", mermaid: "flowchart LR\n  A --> B" },
		},
		{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "after" } },
		{ type: "prompt_result", status: "completed" },
	];
	const { runner } = makeRunner(notebook, kyoshiDir, frames, store);
	await runner.startPrompt({ text: "draw it" });
	await (runner["connection"] as FakeAgent).play();
	await awaitTurnEnd(runner);

	expect(notebook.cells.map((c) => c.kind)).toEqual(["prompt", "content", "figure", "content"]);
	const md = await Bun.file(path.join(kyoshiDir, "notebooks", `${notebook.id}.md`)).text();
	expect(md).toContain("**Pipeline**\n\n```mermaid\nflowchart LR\n  A --> B\n```");
});
````

## 10. Spec + verification

- `KYOSHI_PLAN.md` → Cells: add a **`FigureView`** bullet (what it shows) and the `show_figure` tool in the host-tools section.
- `bunx tsc -p .`, `bun test`, `bun run build:web`.
- Visual check without the agent: copy a notebook JSON into a temp workspace (`<tmp>/.kyoshi/{config.json,notebooks/,sessions/}`), append
  `{"id":"c_fig_000001","createdAt":"…","turnId":"<an existing turn id>","kind":"figure","title":"Regression pipeline","mermaid":"flowchart LR\n  A[MSE] --> B[SE] --> C[t] --> D[CI]"}`
  to `cells`, run `bun <repo>/bin/kyoshi.ts serve --port 4791` in that folder, open `#/nb/<id>`, screenshot light and dark.
