/** Assistant content: Markdown in .prose-k, heading anchors assigned after
 * each render, blinking caret while streaming, Stopped / error footers. */
import { useEffect, useRef } from "react";
import type { Cell, Turn } from "@shared/types";
import { Markdown } from "../md/Markdown";

export function ContentCell({
	cell,
	turnError,
}: {
	cell: Extract<Cell, { kind: "content" }>;
	turnError?: string;
}) {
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
