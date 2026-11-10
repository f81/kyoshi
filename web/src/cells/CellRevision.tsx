import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { Check, LoaderCircle, AlertCircle } from "lucide-react";
import type { Turn } from "@shared/types";
import { MentionText } from "../components/SourceMentions";

export interface RevisionSubmission {
	cellId: string;
	request: string;
	quote?: string;
	error?: string;
}

export const CellRevisionContext = createContext<{
	turns: Map<string, Turn>;
	submission: RevisionSubmission | null;
}>({ turns: new Map(), submission: null });

/** Status belongs to the edited cell, including cells in older threads. */
export function CellRevision({ cellId, children }: { cellId: string; children: ReactNode }) {
	const { turns, submission } = useContext(CellRevisionContext);
	const turn = turns.get(cellId);
	const pending = submission?.cellId === cellId ? submission : null;
	const edit = pending ?? turn?.edit;
	const busy = !!pending && !pending.error || !pending && turn?.status === "running";
	const error = pending?.error ?? (turn?.status === "error" ? turn.error ?? "The revision could not be completed." : null);
	const aborted = !pending && turn?.status === "aborted";
	const body = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!busy || !edit?.quote || !body.current) return;
		const quote = edit.quote.replace(/\s+/g, " ").trim();
		const blocks = [...body.current.querySelectorAll("p, li, pre, blockquote, h1, h2, h3, h4, h5, h6")];
		// Prefer the smallest rendered block containing the selected passage.
		const matching = blocks.filter((block) => block.textContent?.replace(/\s+/g, " ").includes(quote));
		const block = matching.at(-1);
		block?.classList.add("cell-edit-passage");
		return () => block?.classList.remove("cell-edit-passage");
	}, [busy, edit?.quote]);

	return (
		<div ref={body} className={busy ? "cell-revision cell-revision-busy" : "cell-revision"} aria-busy={busy}>
			{edit && (
				<div className={`cell-revision-status chrome ${error || aborted ? "cell-revision-error" : ""}`} role="status" aria-live="polite">
					{busy ? <LoaderCircle size={14} className="cell-revision-spinner" /> : error || aborted ? <AlertCircle size={14} /> : <Check size={14} />}
					<div>
						<strong>{pending && !error ? "Sending your question…" : busy ? "Revising this passage…" : error ? "Couldn’t revise · original kept" : aborted ? "Revision stopped · original kept" : "Passage revised"}</strong>
						<div className="cell-revision-request">
							<MentionText>{edit.request}</MentionText>
						</div>
						{error && <div className="cell-revision-detail">{error}</div>}
					</div>
				</div>
			)}
			{children}
		</div>
	);
}
