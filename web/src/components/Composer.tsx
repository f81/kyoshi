/** The composer: Enter sends, Shift+Enter newline; the textarea grows with
 * its content; while a turn runs Send becomes Stop (/abort); a 409 shows
 * `Kyoshi is still answering` inline; the ask anchor renders as a quoted
 * "Replying to [n]" block; the agent toolbar (model, effort, fast) sits
 * under the input. The draft text is owned by the caller so the empty
 * state can prefill it. */
import { useLayoutEffect, useState, type KeyboardEvent, type RefObject } from "react";
import { ArrowUp, Square, X } from "lucide-react";
import type { AgentStatus, CellId } from "@shared/types";
import { postAbort, postPrompt } from "../api";
import { clip, type AskAnchor } from "../ask";
import { AgentControls } from "./AgentControls";

export function Composer({
	notebookId,
	text,
	setText,
	inputRef,
	anchor,
	indexOfCell,
	onClearAnchor,
	running,
	modeSaving,
	docked,
	agent,
	agentError,
	onAgent,
}: {
	notebookId: string;
	text: string;
	setText: (text: string) => void;
	inputRef: RefObject<HTMLTextAreaElement | null>;
	anchor: AskAnchor | null;
	/** Map of cellId → 1-based top-level index for the anchor label. */
	indexOfCell: Map<CellId, number>;
	onClearAnchor: () => void;
	running: boolean;
	modeSaving: boolean;
	/** Pinned to the bottom of the notebook column (vs. inline in the empty state). */
	docked: boolean;
	agent: AgentStatus | null;
	agentError: string | null;
	onAgent: (agent: AgentStatus) => void;
}) {
	const [conflict, setConflict] = useState(false);
	const [busy, setBusy] = useState(false);

	// Grow with content up to the CSS max-height.
	useLayoutEffect(() => {
		const el = inputRef.current;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${el.scrollHeight}px`;
	}, [text, inputRef]);

	// Typing a reply to an anchor should not need an extra click.
	useLayoutEffect(() => {
		if (anchor) inputRef.current?.focus();
	}, [anchor, inputRef]);

	const send = async () => {
		const body = text.trim();
		if (!body || running || busy || modeSaving) return;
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
		if (e.key === "Escape" && anchor) onClearAnchor();
	};

	const anchorIndex = anchor ? indexOfCell.get(anchor.parentId) : undefined;
	const anchorText = anchor?.quote ? clip(anchor.quote.text.replace(/\s+/g, " "), 140) : null;

	return (
		<div className={`composer chrome ${docked ? "composer-docked" : "composer-hero"}`}>
			{conflict && <div className="composer-note composer-conflict">Kyoshi is still answering</div>}
			{modeSaving && (
				<div className="composer-note" role="status">
					Saving ADHD mode before your next reply…
				</div>
			)}
			<div className="composer-box">
				{anchor && (
					<div className="composer-anchor">
						<div className="composer-anchor-body">
							<div className="composer-anchor-label">
								{anchor.quote ? "Asking about" : "Replying in thread"} {anchorIndex !== undefined ? `[${anchorIndex}]` : ""}
							</div>
							{anchorText && <div className="composer-anchor-quote">{anchorText}</div>}
						</div>
						<button type="button" className="icon-btn" aria-label="Cancel reply" title="Cancel (Esc)" onClick={onClearAnchor}>
							<X size={15} />
						</button>
					</div>
				)}
				<div className="composer-row">
					<textarea
						ref={inputRef}
						className="composer-input"
						rows={1}
						placeholder={anchor ? "Ask a follow-up…" : docked ? "Ask a follow-up, or request a new lesson…" : "Ask for a lesson, an explanation, or a practice set…"}
						value={text}
						onChange={(e) => {
							setText(e.target.value);
							setConflict(false);
						}}
						onKeyDown={onKeyDown}
					/>
					{running ? (
						<button type="button" className="composer-send composer-stop" aria-label="Stop" title="Stop" onClick={stop}>
							<Square size={12} fill="currentColor" />
						</button>
					) : (
						<button
							type="button"
							className="composer-send"
							aria-label="Send"
							title="Send (Enter)"
							disabled={!text.trim() || busy || modeSaving}
							onClick={() => void send()}
						>
							<ArrowUp size={16} />
						</button>
					)}
				</div>
				<AgentControls
					notebookId={notebookId}
					agent={agent}
					loadError={agentError}
					running={running}
					onAgent={onAgent}
				/>
			</div>
			<div className="composer-hint">
				<kbd>Enter</kbd> to send · <kbd>Shift</kbd>+<kbd>Enter</kbd> new line · select text in any cell to ask about it
			</div>
		</div>
	);
}
