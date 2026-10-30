/** Shared cell frame: `<section id="cell-<id>">` with a 1px divider, a mono
 * gutter chip `[n]` (top-level only) and a hover toolbar with ghost Ask /
 * Copy markdown buttons. Thread cells render without the gutter number. */
import { useState, type ReactNode } from "react";
import type { Cell } from "@shared/types";
import { useNotebookActions } from "../actions";
import { cellSourceText } from "../ask";
import { ContentCell } from "./ContentCell";
import { PromptCell } from "./PromptCell";
import { QuestionCell } from "./QuestionCell";

export function CellFrame({
	cell,
	index,
	children,
}: {
	cell: Cell;
	index?: number;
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
		<section id={`cell-${cell.id}`} className="cell group relative">
			{index !== undefined && <div className="cell-gutter">[{index}]</div>}
			<div className="cell-body">
				{children}
				<div className="cell-toolbar">
					<button type="button" className="ghost-btn" onClick={() => ask(cell)}>
						Ask
					</button>
					<button type="button" className="ghost-btn" onClick={copyMarkdown}>
						{copied ? "Copied" : "Copy markdown"}
					</button>
				</div>
			</div>
		</section>
	);
}

/** Renders one cell by kind (without the frame/thread chrome). */
export function CellContent({
	cell,
	turnError,
}: {
	cell: Cell;
	turnError?: string;
}) {
	if (cell.kind === "prompt") {
		return <PromptCell cell={cell} />;
	}
	if (cell.kind === "content") {
		return <ContentCell cell={cell} turnError={turnError} />;
	}
	return <QuestionCell cell={cell} />;
}
