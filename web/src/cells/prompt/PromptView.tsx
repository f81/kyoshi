/** A learner prompt: uppercase YOU label, the text in --mut2 15px/500, any
 * quoted cell rendered first as a blockquote, attachments last (images as
 * thumbnails). Completed @\"path\" references open the source preview pane
 * in place. */
import type { PromptCell } from "@shared/cells/prompt";
import { attachmentUrl } from "../../api";
import { AttachmentTile } from "../../components/Attachments";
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
			{cell.text && (
				<div className="prompt-text">
					<MentionText>{cell.text}</MentionText>
				</div>
			)}
			{cell.attachments && cell.attachments.length > 0 && (
				<div className="attachments">
					{cell.attachments.map((a) => {
						const url = attachmentUrl(a.path);
						return <AttachmentTile key={a.path} name={a.name} mimeType={a.mimeType} size={a.size} src={url} href={url} />;
					})}
				</div>
			)}
		</div>
	);
}
