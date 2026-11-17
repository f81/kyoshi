import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, LoaderCircle, AlertCircle } from "lucide-react";
import { modelOf } from "@shared/cells";
import type { Cell, Turn } from "@shared/types";
import { MentionText } from "../components/SourceMentions";
import { markChanges, renderedWords, revisedHighlight } from "./revision-marks";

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

/** A gutter bar beside changed lines, in px from the top of the revision body. */
interface Bar {
	top: number;
	height: number;
}

/** Status belongs to the edited cell, including cells in older threads. After a
 * committed revision, the changed words are highlighted with a bar in the
 * gutter: the cell is rendered once more, offscreen, with its pre-revision
 * source, so both sides of the word diff come from the same view (and later
 * changes to the cell, like an answer, appear on both sides). */
export function CellRevision({ cell, render }: { cell: Cell; render: (cell: Cell) => ReactNode }) {
	const { turns, submission } = useContext(CellRevisionContext);
	const cellId = cell.id;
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

	// Changes of the latest committed revision, until the learner hides them.
	const previous = !pending && turn?.status === "completed" && turn.edit?.updated ? turn.edit.previous : undefined;
	const [showChanges, setShowChanges] = useState(true);
	const [before, setBefore] = useState<{ cell: Cell; source: string; words: string[] } | null>(null);
	const [bars, setBars] = useState<Bar[]>([]);
	const offscreen = useRef<HTMLDivElement>(null);
	const current = before?.cell === cell && before.source === previous;
	const measuring = previous !== undefined && showChanges && !current;
	const marking = previous !== undefined && showChanges && current ? before.words : null;

	useLayoutEffect(() => {
		if (!measuring || previous === undefined || !offscreen.current) return;
		setBefore({ cell, source: previous, words: renderedWords(offscreen.current) });
	}, [measuring, cell, previous]);

	useEffect(() => {
		const root = body.current;
		const highlight = revisedHighlight();
		if (!marking || !root) {
			setBars((old) => old.length ? [] : old);
			return;
		}
		let ranges: Range[] = [];
		let frame = 0;
		const paint = () => {
			frame = 0;
			for (const range of ranges) highlight?.delete(range);
			const { inserted, removed } = markChanges(root, marking);
			ranges = inserted;
			for (const range of ranges) highlight?.add(range);
			const origin = root.getBoundingClientRect().top;
			const spans = [...inserted, ...removed]
				.map((range) => range.getBoundingClientRect())
				.filter((rect) => rect.height > 0)
				.map((rect) => ({ top: rect.top - origin, bottom: rect.bottom - origin }))
				.sort((a, b) => a.top - b.top);
			const merged: Bar[] = [];
			for (const span of spans) {
				const last = merged.at(-1);
				if (last && span.top <= last.top + last.height + 4) last.height = Math.max(last.height, span.bottom - last.top);
				else merged.push({ top: span.top, height: span.bottom - span.top });
			}
			setBars((old) => JSON.stringify(old) === JSON.stringify(merged) ? old : merged);
		};
		const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };
		paint();
		// Late renders (code highlighting, fonts, width changes) move or replace text nodes.
		const mutations = new MutationObserver((records) => {
			if (records.some((record) => !(record.target instanceof Element && record.target.closest(".cell-revision-marks")))) schedule();
		});
		mutations.observe(root, { childList: true, characterData: true, subtree: true });
		const resize = new ResizeObserver(schedule);
		resize.observe(root);
		return () => {
			cancelAnimationFrame(frame);
			mutations.disconnect();
			resize.disconnect();
			for (const range of ranges) highlight?.delete(range);
		};
	}, [marking]);

	return (
		<div ref={body} className={busy ? "cell-revision cell-revision-busy" : "cell-revision"} aria-busy={busy}>
			{edit && (
				<div
					className={`cell-revision-status chrome${busy ? " cell-revision-status-busy" : ""}${error || aborted ? " cell-revision-error" : ""}`}
					role="status"
					aria-live="polite"
				>
					<div className="cell-revision-title">
						{busy ? <LoaderCircle size={14} className="cell-revision-spinner" /> : error || aborted ? <AlertCircle size={14} /> : <Check size={14} />}
						<strong>{pending && !error ? "Sending your question…" : busy ? "Revising this passage…" : error ? "Couldn’t revise · original kept" : aborted ? "Revision stopped · original kept" : "Passage revised"}</strong>
						{previous !== undefined && (
							<button type="button" className="cell-revision-toggle" aria-pressed={showChanges} onClick={() => setShowChanges((show) => !show)}>
								{showChanges ? "Hide changes" : "Show changes"}
							</button>
						)}
					</div>
					<div className="cell-revision-request">
						<MentionText>{edit.request}</MentionText>
					</div>
					{error && <div className="cell-revision-detail">{error}</div>}
				</div>
			)}
			{render(cell)}
			{bars.length > 0 && (
				<div className="cell-revision-marks" aria-hidden>
					{bars.map((bar, i) => <span key={i} style={{ top: bar.top, height: bar.height }} />)}
				</div>
			)}
			{measuring && (
				<div ref={offscreen} className="cell-revision-before" aria-hidden inert>
					{previous !== undefined && render(modelOf(cell).revisable.set(cell, previous))}
				</div>
			)}
		</div>
	);
}
