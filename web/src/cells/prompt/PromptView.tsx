/** A learner prompt: uppercase YOU label, the text in --mut2 15px/500, any
 * quoted cell rendered first as a blockquote. Completed @\"path\" references
 * open the source preview pane in place. */
import type { PromptCell } from "@shared/cells/prompt";
import { MentionText } from "../../components/SourceMentions";
import type { CellViewProps } from "../registry";
import { CellNumber } from "../CellNumber";
import "./prompt.css";

export function PromptView({ cell, number }: CellViewProps<PromptCell>) {
	return (
		<div className="prompt-cell">
			<div className="section-label"><CellNumber number={number} />You</div>
			{cell.quote && (
				<blockquote className="prompt-quote">
					<MentionText>{cell.quote.text}</MentionText>
				</blockquote>
			)}
			<div className="prompt-text">
				<MentionText>{cell.text}</MentionText>
			</div>
		</div>
	);
}
