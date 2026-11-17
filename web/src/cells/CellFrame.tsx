/** Shared cell frame: `<section id="cell-<id>">` with a 1px divider and a
 * hover toolbar with ghost Ask / Copy markdown buttons. The `[n]` number of a
 * top-level cell is passed to its view (`CellViewProps.number`), which renders
 * it inside the cell via `<CellNumber>`; thread cells get none. */
import { useState, type ReactNode } from "react";
import { cellSourceText } from "@shared/cells";
import type { Cell } from "@shared/types";
import { useNotebookActions } from "../actions";
import "./cells.css";
import { viewOf } from "./registry";
import { CellRevision } from "./CellRevision";

export function CellFrame({
	cell,
	children,
}: {
	cell: Cell;
	children: ReactNode;
}) {
	const { ask } = useNotebookActions();
	const [copied, setCopied] = useState(false);

	const copyMarkdown = () => {
		void navigator.clipboard.writeText(cellSourceText(cell)).then(() => {
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1200);
		});
	};

	return (
		<section id={`cell-${cell.id}`} className="cell group">
			{children}
			<div className="cell-toolbar">
				<button type="button" className="ghost-btn" onClick={() => ask(cell)}>
					Ask
				</button>
				<button type="button" className="ghost-btn" onClick={copyMarkdown}>
					{copied ? "Copied" : "Copy markdown"}
				</button>
			</div>
		</section>
	);
}

/** Renders one cell by kind (without the frame/thread chrome). `number` is the
 * 1-based top-level index; omit it for thread cells. */
export function CellContent({
	cell,
	number,
	turnError,
}: {
	cell: Cell;
	number?: number;
	turnError?: string;
}) {
	const View = viewOf(cell);
	return <CellRevision cell={cell} render={(shown) => <View cell={shown} number={number} turnError={turnError} />} />;
}
