/** A learner prompt: uppercase YOU label, the text in --mut2 15px/500, any
 * quoted cell rendered first as a blockquote. */
import type { Cell } from "@shared/types";

export function PromptCell({ cell }: { cell: Extract<Cell, { kind: "prompt" }> }) {
	return (
		<div className="prompt-cell">
			<div className="section-label">You</div>
			{cell.quote && (
				<blockquote className="prompt-quote">{cell.quote.text}</blockquote>
			)}
			<div className="prompt-text">{cell.text}</div>
		</div>
	);
}
