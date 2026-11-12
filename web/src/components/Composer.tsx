/** The composer: Enter sends, Shift+Enter newline; the input grows with
 * its content and shows picked files as filename chips; while a turn runs
 * Send becomes Stop (/abort); a 409 shows `Kyoshi is still answering`
 * inline; quoted asks revise a cell in place;
 * parent-only anchors continue older threads. The agent toolbar sits
 * under the input. The draft is owned by the caller so the empty
 * state can prefill it. */
import { useLayoutEffect, useState, type KeyboardEvent, type RefObject } from "react";
import { ArrowUp, Square, X } from "lucide-react";
import type { AgentStatus, CellId } from "@shared/types";
import { AGENT_NOT_CONFIGURED } from "@shared/workspace-agent";
import { postAbort, postPrompt } from "../api";
import { type AskAnchor } from "../ask";
import { AgentControls } from "./AgentControls";
import type { RevisionSubmission } from "../cells/CellRevision";
import { useFileMentions } from "./FileMentions";
import { MentionInput, type MentionInputHandle } from "./MentionInput";
import { MentionText } from "./SourceMentions";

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
	onRevisionSubmission,
	onNeedAgent,
}: {
	notebookId: string;
	text: string;
	setText: (text: string) => void;
	inputRef: RefObject<MentionInputHandle | null>;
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
	onRevisionSubmission: (submission: RevisionSubmission | null) => void;
	/** Called when a send fails because the workspace has no agent yet. */
	onNeedAgent: () => void;
}) {
	const [conflict, setConflict] = useState(false);
	const [busy, setBusy] = useState(false);
	const [sendError, setSendError] = useState<string | null>(null);
	// Revisions wrap the request in edit instructions, so commands could never reach the agent there.
	const commands = anchor?.quote ? [] : agent?.commands ?? [];
	const mentions = useFileMentions(text, inputRef, commands);

	// Typing a reply to an anchor should not need an extra click.
	useLayoutEffect(() => {
		if (anchor) inputRef.current?.focus({ preventScroll: true });
	}, [anchor, inputRef]);

	const send = async () => {
		const body = text.trim();
		if (!body || running || busy || modeSaving) return;
		setBusy(true);
		setConflict(false);
		setSendError(null);
		const revision = anchor?.quote ? { cellId: anchor.quote.cellId, quote: anchor.quote.text, request: body } : null;
		if (revision) onRevisionSubmission(revision);
		try {
			await postPrompt(notebookId, {
				text: body,
				parentId: anchor?.parentId,
				quote: anchor?.quote,
			});
			setText("");
			onClearAnchor();
			if (revision) onRevisionSubmission(null);
			if (anchor && !anchor.quote) {
				// Scroll to the thread the reply joined.
				document
					.getElementById(`cell-${anchor.parentId}`)
					?.scrollIntoView({ behavior: "smooth", block: "start" });
			}
		} catch (err) {
			const noAgent = !!err && typeof err === "object" && "error" in err && err.error === AGENT_NOT_CONFIGURED;
			const conflict = !noAgent && !!err && typeof err === "object" && "status" in err && err.status === 409;
			const message = noAgent
				? "Choose an agent in workspace settings first. Your draft is still here."
				: conflict ? "Kyoshi is still answering. Try again when it finishes." : "Couldn’t send your question. Your draft is still here; try again.";
			setConflict(conflict);
			setSendError(conflict ? null : message);
			if (revision) onRevisionSubmission({ ...revision, error: message });
			if (noAgent) onNeedAgent();
		} finally {
			setBusy(false);
		}
	};

	const stop = () => {
		void postAbort(notebookId).catch(() => {});
	};

	const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		if (mentions.onKeyDown(e)) return;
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
	// The quote keeps its exact source text so completed references parse and
	// copy faithfully; CSS clamps it to one ellipsized line.
	const anchorText = anchor?.quote?.text ?? null;

	return (
		<div className={`composer chrome ${docked ? "composer-docked" : "composer-hero"}`}>
			{conflict && <div className="composer-note composer-conflict">Kyoshi is still answering</div>}
			{sendError && <div className="composer-note" role="alert">{sendError}</div>}
			{modeSaving && (
				<div className="composer-note" role="status">
					Saving ADHD mode before your next reply…
				</div>
			)}
			<div className="composer-box">
				{mentions.menu}
				{anchor && (
					<div className="composer-anchor">
						<div className="composer-anchor-body">
							<div className="composer-anchor-label">
								{anchor.quote ? "Revise in place" : "Replying in thread"} {anchorIndex !== undefined ? `[${anchorIndex}]` : ""}
							</div>
							{anchorText && (
								<div className="composer-anchor-quote">
									<MentionText>{anchorText}</MentionText>
								</div>
							)}
						</div>
						<button type="button" className="icon-btn" aria-label="Cancel question" title="Cancel (Esc)" onClick={onClearAnchor}>
							<X size={15} />
						</button>
					</div>
				)}
				<div className="composer-row">
					<MentionInput
						ref={inputRef}
						{...mentions.inputProps}
						className="composer-input"
						placeholder={anchor?.quote ? "What should be clearer here?" : anchor ? "Ask a follow-up…" : docked ? "Ask a follow-up, or request a new lesson…" : "Ask for a lesson or practice… Type @ to mention a file"}
						value={text}
						onChange={(next) => {
							setText(next);
							setConflict(false);
							setSendError(null);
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
				<kbd>@</kbd> to mention a file · {commands.length > 0 && <><kbd>/</kbd> for agent commands · </>}<kbd>Enter</kbd> to send · <kbd>Shift</kbd>+<kbd>Enter</kbd> new line · {anchor?.quote ? "revises this cell without adding a thread" : "select text in any cell to clarify it in place"}
			</div>
		</div>
	);
}
