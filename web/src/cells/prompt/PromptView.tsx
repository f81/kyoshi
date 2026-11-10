/** A learner prompt: uppercase YOU label, the text in --mut2 15px/500, any
 * quoted cell rendered first as a blockquote. */
import type { PromptCell } from "@shared/cells/prompt";
import type { CellViewProps } from "../registry";
import "./prompt.css";

export function PromptView({ cell }: CellViewProps<PromptCell>) {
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
