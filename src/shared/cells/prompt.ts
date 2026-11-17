/** Learner prompt cell: the text the learner sent, optionally quoting a cell,
 * plus any files they pasted or dropped into the composer. */
import type { CellBase, CellId } from "../types.ts";
import type { CellModel } from "./index.ts";
import { callout } from "./markdown.ts";

/** A file attached to a prompt, stored at `.kyoshi/<path>` and served at `/api/<path>`. */
export interface PromptAttachment {
	name: string;
	mimeType: string;
	size: number;
	/** `attachments/<notebookId>/<file>`, relative to `.kyoshi/`. */
	path: string;
}

export interface PromptCell extends CellBase {
	kind: "prompt";
	text: string;
	quote?: { cellId: CellId; text: string };
	attachments?: PromptAttachment[];
}

export const promptModel: CellModel<PromptCell> = {
	sourceText: (cell) => cell.text,
	revisable: { field: "text", get: (cell) => cell.text, set: (cell, text) => ({ ...cell, text }) },
	toMarkdown(cell) {
		const body: string[] = [];
		if (cell.quote && cell.quote.text) body.push(cell.quote.text, "");
		body.push(cell.text);
		// The export lives in `.kyoshi/notebooks/`, so attachments are one level up.
		for (const a of cell.attachments ?? []) {
			const label = a.name.replace(/[[\]\\]/g, "\\$&");
			body.push("", `${a.mimeType.startsWith("image/") ? "!" : ""}[${label}](../${encodeURI(a.path)})`);
		}
		return [...callout("question", "You", body), ``];
	},
	outline: (cell) => [{ level: 1, kind: "prompt", text: (cell.text || cell.attachments?.[0]?.name || "").slice(0, 60), anchor: `cell-${cell.id}` }],
};
