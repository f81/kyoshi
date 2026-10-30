/** The composer pinned to the bottom of the notebook column: Enter sends,
 * Shift+Enter newline; while a turn runs Send becomes Stop (/abort); a 409
 * shows `Kyoshi is still answering` inline; the ask anchor renders as a
 * dismissible chip. */
import { useState, type KeyboardEvent } from "react";
import type { CellId } from "@shared/types";
import { postAbort, postPrompt } from "../api";
import { clip, type AskAnchor } from "../ask";

export function Composer({
	notebookId,
	anchor,
	indexOfCell,
	onClearAnchor,
	running,
}: {
	notebookId: string;
	anchor: AskAnchor | null;
	/** Map of cellId → 1-based top-level index for the chip label. */
	indexOfCell: Map<CellId, number>;
	onClearAnchor: () => void;
	running: boolean;
}) {
	const [text, setText] = useState("");
	const [conflict, setConflict] = useState(false);
	const [busy, setBusy] = useState(false);

	const send = async () => {
		const body = text.trim();
		if (!body || running || busy) return;
		setBusy(true);
		setConflict(false);
		try {
			await postPrompt(notebookId, {
				text: body,
				parentId: anchor?.parentId,
				quote: anchor?.quote,
			});
			setText("");
			onClearAnchor();
			if (anchor) {
				// Scroll to the thread the reply joined.
				document
					.getElementById(`cell-${anchor.parentId}`)
					?.scrollIntoView({ behavior: "smooth", block: "start" });
			}
		} catch (err) {
			if (err && typeof err === "object" && "status" in err && typeof err.status === "number" && err.status === 409) setConflict(true);
			else throw err;
		} finally {
			setBusy(false);
		}
	};

	const stop = () => {
		void postAbort(notebookId).catch(() => {});
	};

	const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
			e.preventDefault();
			if (running) {
				setConflict(true);
				return;
			}
			void send();
		}
	};

	const anchorIndex = anchor ? indexOfCell.get(anchor.parentId) : undefined;
	const anchorText = anchor?.quote ? clip(anchor.quote.text, 40) : null;

	return (
		<div className="composer chrome">
			{anchor && (
				<div className="composer-chip-row">
					<span className="composer-chip">
						Asking about [{anchorIndex ?? "?"}]"{anchorText ?? ""}"
					</span>
					<button
						type="button"
						className="composer-chip-x"
						aria-label="Dismiss anchor"
						onClick={onClearAnchor}
					>
						×
					</button>
				</div>
			)}
			{conflict && <div className="composer-conflict">Kyoshi is still answering</div>}
			<div className="composer-row">
				<textarea
					className="composer-input"
					rows={1}
					placeholder="Ask anything…"
					value={text}
					onChange={(e) => {
						setText(e.target.value);
						setConflict(false);
					}}
					onKeyDown={onKeyDown}
				/>
				{running ? (
					<button type="button" className="composer-send composer-stop" onClick={stop}>
						Stop
					</button>
				) : (
					<button
						type="button"
						className="composer-send"
						disabled={!text.trim() || busy}
						onClick={() => void send()}
					>
						Send
					</button>
				)}
			</div>
		</div>
	);
}
