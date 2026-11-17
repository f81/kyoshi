/** Tensor diagram cell: a titled tube/ribbon architecture diagram the teacher
 * shows with `show_tensor_diagram`. `source` is the language in
 * `../tensor-diagram.ts`; the web view lays it out. */
import type { CellBase } from "../types.ts";
import type { CellModel } from "./index.ts";

export interface TensorCell extends CellBase {
	kind: "tensor";
	title: string;
	/** Tensor-diagram source (validated by `parseTensorDiagram` before the cell is created). */
	source: string;
	/** Optional Markdown caption. */
	caption?: string;
}

export const tensorModel: CellModel<TensorCell> = {
	sourceText: (cell) => cell.source,
	revisable: { field: "caption", get: (cell) => cell.caption ?? "", set: (cell, caption) => ({ ...cell, caption }) },
	toMarkdown: (cell) => [
		`**${cell.title}**`,
		``,
		"```tensor",
		cell.source,
		"```",
		``,
		...(cell.caption ? [cell.caption, ``] : []),
	],
	outline: (cell) => [{ level: 2, kind: "figure", text: cell.title.slice(0, 60), anchor: `cell-${cell.id}` }],
};
