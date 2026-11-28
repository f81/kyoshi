/** Deck stage: one slide at a time with its check and feedback, a footer with
 * ← / →, a progress bar (one segment per slide, coloured by its answers) and
 * Continue / Skip on the last slide. Slides are written one per turn by the
 * teacher (`show_slide`), so the deck only grows when the learner moves on,
 * answers, or asks. Cells render through the notebook's own chrome. */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { groupSlides, slideStatus, type Slide, type SlideStatus } from "@shared/deck";
import type { Cell, CellId, Notebook, Turn } from "@shared/types";
import { continueDeck } from "../api";
import { CellContent, CellFrame } from "../cells/CellFrame";
import { ActivityLine } from "../cells/ActivityLine";
import { MentionText } from "../components/SourceMentions";
import { AGENT_NOT_CONFIGURED } from "@shared/workspace-agent";
import "./deck.css";

const storageKey = (id: string) => `kyoshi.deck:${id}`;

function readSaved(id: string): string | null {
	try {
		return localStorage.getItem(storageKey(id));
	} catch {
		return null;
	}
}

/** The slide being viewed. It follows new slides while the learner is on the last one,
 * stays put while they browse back (reporting `hasNew`), and persists per notebook. */
export function useDeckPosition(notebook: Notebook | null) {
	const slides = useMemo(() => (notebook?.format === "deck" ? groupSlides(notebook.cells) : []), [notebook]);
	const notebookId = notebook?.id ?? null;
	const [state, setState] = useState<{ notebookId: string | null; current: CellId | null }>({ notebookId: null, current: null });
	const lastId = slides.at(-1)?.slide.id ?? null;
	const previousLast = useRef<{ notebookId: string | null; id: CellId | null }>({ notebookId: null, id: null });
	const [hasNew, setHasNew] = useState(false);

	let current = state.notebookId === notebookId ? state.current : null;
	if (current === null || !slides.some((s) => s.slide.id === current)) {
		const saved = notebookId ? readSaved(notebookId) : null;
		current = saved && slides.some((s) => s.slide.id === saved) ? saved : lastId;
	}

	useEffect(() => {
		const before = previousLast.current;
		previousLast.current = { notebookId, id: lastId };
		if (before.notebookId !== notebookId || before.id === lastId || lastId === null) return;
		// A new slide arrived: follow it from the old last slide, otherwise announce it.
		if (current === before.id || before.id === null) setState({ notebookId, current: lastId });
		else setHasNew(true);
	}, [notebookId, lastId, current]);

	useEffect(() => {
		if (current === lastId) setHasNew(false);
		if (!notebookId || !current) return;
		try {
			localStorage.setItem(storageKey(notebookId), current);
		} catch {
			/* Storage may be disabled. */
		}
	}, [notebookId, current, lastId]);

	const index = slides.findIndex((s) => s.slide.id === current);
	const go = useCallback((id: CellId) => setState({ notebookId, current: id }), [notebookId]);
	return { slides, index, current: index >= 0 ? slides[index]! : null, go, hasNew };
}

/** The slide holding `cellId` (its slide cell, "You asked" chip, or an attached cell). */
export function slideOfCell(slides: Slide[], cellId: CellId): Slide | undefined {
	return slides.find((s) => s.slide.id === cellId || s.asked?.id === cellId || s.cells.some((c) => c.id === cellId));
}

const STATUS_LABEL: Record<SlideStatus, string> = {
	plain: "",
	open: "check open",
	pending: "awaiting feedback",
	correct: "correct",
	partial: "partly correct",
	incorrect: "incorrect",
};

function isEditable(target: EventTarget | null): boolean {
	return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || !!target.closest("[contenteditable='true']"));
}

export function DeckView({
	notebook,
	position,
	firstAssistantOfTurn,
	onNeedAgent,
	composer,
}: {
	notebook: Notebook;
	position: ReturnType<typeof useDeckPosition>;
	firstAssistantOfTurn: Map<string, string>;
	onNeedAgent: () => void;
	/** The docked composer, pinned with the footer so the controls never hide behind it. */
	composer: ReactNode;
}) {
	const { slides, index, current, go, hasNew } = position;
	const [sending, setSending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const stage = useRef<HTMLDivElement>(null);

	const turns = notebook.turns;
	const runningTurn = useMemo(() => Object.values(turns).find((t) => t.status === "running"), [turns]);
	const running = runningTurn !== undefined;
	const atLast = index === slides.length - 1;
	const status = current ? slideStatus(current) : "plain";
	// A turn writing a slide (Continue, a prompt, or an answer's retry slide not yet shown).
	const preparing = runningTurn && !runningTurn.edit && runningTurn.kind !== "answers";

	const move = useCallback((delta: number) => {
		const next = slides[index + delta];
		if (next) go(next.slide.id);
	}, [slides, index, go]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || isEditable(event.target)) return;
			if (event.key === "ArrowLeft") move(-1);
			else if (event.key === "ArrowRight") move(1);
			else return;
			event.preventDefault();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [move]);

	// Each slide starts at the top of the pane.
	const currentId = current?.slide.id;
	useEffect(() => {
		stage.current?.closest(".notebook-main")?.scrollTo({ top: 0 });
		setError(null);
	}, [currentId]);

	const advance = () => {
		if (!current || running || sending) return;
		setSending(true);
		setError(null);
		continueDeck(notebook.id, current.slide.id)
			.catch((err) => {
				const noAgent = !!err && typeof err === "object" && "error" in err && err.error === AGENT_NOT_CONFIGURED;
				const busy = !!err && typeof err === "object" && "status" in err && err.status === 409;
				setError(noAgent ? "Choose an agent in workspace settings first." : busy ? "Kyoshi is still answering." : "Couldn’t get the next slide. Try again.");
				if (noAgent) onNeedAgent();
			})
			.finally(() => setSending(false));
	};

	const renderCell = (cell: Cell) => {
		const turn: Turn | undefined = turns[cell.turnId];
		const firstAssistant = firstAssistantOfTurn.get(cell.turnId) === cell.id;
		const thinking = turn?.status === "running" && !(cell.kind === "content" && cell.status === "streaming");
		return (
			<div key={cell.id} className="deck-cell">
				<CellFrame cell={cell}>
					{firstAssistant && turn && turn.kind !== "continue" && turn.activity.length > 0 && <ActivityLine turn={turn} thinking={false} />}
					<CellContent cell={cell} turnError={turn?.status === "error" && cell.kind !== "slide" ? turn.error : undefined} />
				</CellFrame>
				{thinking && cell.kind === "question" && runningTurn?.kind === "answers" && runningTurn.after === cell.id && !firstAssistantOfTurn.has(runningTurn.id) && (
					<div className="deck-pending"><ActivityLine turn={runningTurn} thinking /></div>
				)}
			</div>
		);
	};

	if (!current) {
		// The first slide is still being written; show what the learner asked.
		const asked = notebook.cells.filter((c) => c.kind === "prompt" && !c.parentId);
		const failed = !running ? Object.values(turns).find((t) => t.status === "error") : undefined;
		return (
			<div className="deck" ref={stage}>
				<div className="deck-stage">
					{asked.map((c) => c.kind === "prompt" && <AskedChip key={c.id} text={c.text} />)}
					{runningTurn ? <ActivityLine turn={runningTurn} thinking /> : failed && <div className="deck-error">{failed.error ?? "Something went wrong."}</div>}
				</div>
				<div className="deck-dock">{composer}</div>
			</div>
		);
	}

	const lastTurnError = atLast && !running ? (() => {
		const last = Object.values(turns).at(-1);
		return last && last.status === "error" && !last.edit && last.kind !== "answers" ? last.error : undefined;
	})() : undefined;

	return (
		<div className="deck" ref={stage}>
			<div className="deck-stage" key={current.slide.id}>
				{current.asked && <AskedChip text={current.asked.text} />}
				{renderCell(current.slide)}
				{current.cells.map(renderCell)}
				{hasNew && !atLast && (
					<button type="button" className="deck-new-pill ghost-btn" onClick={() => go(slides.at(-1)!.slide.id)}>
						New slide <ArrowRight size={13} />
					</button>
				)}
			</div>
			<div className="deck-dock">
			<nav className="deck-footer chrome" aria-label="Slides">
				<div className="deck-progress" role="list">
					{slides.map((s, i) => {
						const st = slideStatus(s);
						return (
							<button
								key={s.slide.id}
								type="button"
								role="listitem"
								className={`deck-segment deck-segment-${st}${i === index ? " deck-segment-current" : ""}`}
								aria-current={i === index ? "step" : undefined}
								aria-label={`Slide ${i + 1}: ${s.slide.title}${STATUS_LABEL[st] ? ` (${STATUS_LABEL[st]})` : ""}`}
								title={s.slide.title}
								onClick={() => go(s.slide.id)}
							/>
						);
					})}
				</div>
				<div className="deck-controls">
					<button type="button" className="icon-btn deck-arrow" aria-label="Previous slide" title="Previous slide (←)" disabled={index <= 0} onClick={() => move(-1)}>
						<ArrowLeft size={16} />
					</button>
					<span className="deck-count" aria-live="polite">{index + 1} / {slides.length}</span>
					<button type="button" className="icon-btn deck-arrow" aria-label="Next slide" title="Next slide (→)" disabled={atLast} onClick={() => move(1)}>
						<ArrowRight size={16} />
					</button>
					<div className="deck-action">
						{error && <span className="deck-error" role="alert">{error}</span>}
						{lastTurnError && !error && <span className="deck-error" role="alert">{lastTurnError}</span>}
						{atLast && preparing ? (
							<span className="deck-preparing" role="status"><span className="running-dot" /> Preparing the next slide…</span>
						) : atLast ? (
							<button type="button" className={`deck-continue${status === "open" ? " deck-skip" : ""}`} disabled={running || sending} onClick={advance}>
								{status === "open" ? "Skip" : "Continue"} <ArrowRight size={15} />
							</button>
						) : (
							<button type="button" className="deck-continue deck-next" onClick={() => move(1)}>
								Next <ArrowRight size={15} />
							</button>
						)}
					</div>
				</div>
			</nav>
			{composer}
			</div>
		</div>
	);
}

function AskedChip({ text }: { text: string }) {
	return (
		<div className="deck-asked">
			<span className="section-label">You asked</span>
			<div className="deck-asked-text"><MentionText>{text}</MentionText></div>
		</div>
	);
}
