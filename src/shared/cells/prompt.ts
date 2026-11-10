/** Learner prompt cell: the text the learner sent, optionally quoting a cell. */
import type { CellBase, CellId } from "../types.ts";
import type { CellModel } from "./index.ts";
import { callout } from "./markdown.ts";

export interface PromptCell extends CellBase {
	kind: "prompt";
	text: string;
	quote?: { cellId: CellId; text: string };
}

export const promptModel: CellModel<PromptCell> = {
	sourceText: (cell) => cell.text,
	toMarkdown(cell) {
		const body: string[] = [];
		if (cell.quote && cell.quote.text) body.push(cell.quote.text, "");
		body.push(cell.text);
		return [...callout("question", "You", body), ``];
	},
	outline: (cell) => [{ level: 1, kind: "prompt", text: cell.text.slice(0, 60), anchor: `cell-${cell.id}` }],
};
