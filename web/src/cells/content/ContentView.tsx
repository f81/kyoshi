/** Assistant content: Markdown in .prose-k, heading anchors assigned after
 * each render, blinking caret while streaming, Stopped / error footers. */
import { useEffect, useRef } from "react";
import type { ContentCell } from "@shared/cells/content";
import { Markdown } from "../../md/Markdown";
import type { CellViewProps } from "../registry";
import { CellNumber } from "../CellNumber";
import "./content.css";

export function ContentView({ cell, number, turnError }: CellViewProps<ContentCell>) {
	const ref = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const root = ref.current;
		if (!root) return;
		const headings = root.querySelectorAll("h1, h2, h3");
		headings.forEach((h, i) => {
			if (h.id !== `${cell.id}-h${i}`) h.id = `${cell.id}-h${i}`;
		});
	});

	return (
		<div className="content-cell">
			<CellNumber number={number} />
			<div ref={ref} className="prose-k relative">
				<Markdown>{cell.markdown}</Markdown>
				{cell.status === "streaming" && <span className="stream-caret" />}
			</div>
			{cell.status === "aborted" && <div className="cell-footer">Stopped</div>}
			{(cell.status === "error" || turnError) && (
				<div className="cell-footer cell-footer-error">{turnError ?? "Something went wrong"}</div>
			)}
		</div>
	);
}
