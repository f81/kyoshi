/** Question cells: mcq (radio/checkbox option cards with Check), short
 * (mono input with live KaTeX preview via MQ), free (auto-growing mono
 * textarea with debounced Markdown preview). After answering, the verdict,
 * explanation and (for free) model answer disclosure. */
import { useEffect, useMemo, useRef, useState } from "react";
import katex from "katex";
import type { Question, QuestionCell, QuestionResponse } from "@shared/cells/question";
import MQ from "@shared/grading/mq.js";
import { Markdown } from "../../md/Markdown";
import { MentionPreviews, MentionText } from "../../components/SourceMentions";
import { useNotebookActions } from "../../actions";
import type { CellViewProps } from "../registry";
import { CellNumber } from "../CellNumber";
import "./question.css";

function VerdictBadge({ correct }: { correct: boolean }) {
	return (
		<span className={`verdict-badge ${correct ? "verdict-correct" : "verdict-incorrect"}`}>
			{correct ? "Correct" : "Incorrect"}
		</span>
	);
}

function Explanation({ text }: { text: string }) {
	return (
		<div className="explanation-callout" data-testid="explanation">
			<Markdown>{text}</Markdown>
		</div>
	);
}

function McqBody({ cellId, q, response }: { cellId: string; q: Extract<Question, { type: "mcq" }>; response?: Extract<QuestionResponse, { type: "mcq" }> }) {
	const { respond } = useNotebookActions();
	const answered = response !== undefined;
	const multi = q.options.filter((o) => o.correct).length !== 1;
	const [selected, setSelected] = useState<number[]>([]);
	const correct = response?.correct ?? false;

	const toggle = (i: number) => {
		setSelected((prev) =>
			multi ? (prev.includes(i) ? prev.filter((x) => x !== i) : [...prev, i]) : [i],
		);
	};

	return (
		<div>
			{multi && <div className="multi-hint">Select all that apply</div>}
			<div className="option-list" role={multi ? "group" : "radiogroup"}>
				{q.options.map((option, i) => {
					const chosen = (response?.selected ?? selected).includes(i);
					const isCorrect = option.correct;
					let cls = "option-row";
					if (answered && chosen && isCorrect) cls += " option-correct";
					else if (answered && chosen && !isCorrect) cls += " option-incorrect";
					else if (answered && isCorrect) cls += " option-reveal";
					return (
						<label key={i} className={cls}>
							<input
								type={multi ? "checkbox" : "radio"}
								name={cellId}
								checked={chosen}
								disabled={answered}
								onChange={() => toggle(i)}
							/>
							<Markdown className="option-text">{option.text}</Markdown>
							{answered && isCorrect && <span className="option-mark option-mark-correct">✓</span>}
							{answered && chosen && !isCorrect && <span className="option-mark option-mark-wrong">✕</span>}
						</label>
					);
				})}
			</div>
			{answered ? (
				<>
					<VerdictBadge correct={correct} />
					<Explanation text={q.explanation} />
				</>
			) : (
				<button
					type="button"
					className="check-btn"
					disabled={selected.length === 0}
					onClick={() => respond(cellId, { type: "mcq", selected })}
				>
					Check
				</button>
			)}
		</div>
	);
}

function ShortBody({ cellId, q, response }: { cellId: string; q: Extract<Question, { type: "short" }>; response?: Extract<QuestionResponse, { type: "short" }> }) {
	const { respond } = useNotebookActions();
	const answered = response !== undefined;
	const [input, setInput] = useState(response?.input ?? "");
	const correct = response?.correct ?? false;
	const base = q.log === "2" ? 2 : q.log === "10" ? 10 : Math.E;

	const preview = useMemo(() => {
		if (!input.trim()) return "";
		try {
			return katex.renderToString(MQ.tex(MQ.parse(input), base), { throwOnError: false });
		} catch {
			return "";
		}
	}, [input, base]);

	return (
		<div>
			<div className="short-row">
				<input
					type="text"
					className="short-input"
					value={input}
					disabled={answered}
					placeholder="Your answer…"
					onChange={(e) => setInput(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && input.trim()) {
							respond(cellId, { type: "short", input });
						}
					}}
				/>
				{preview && <span className="short-preview" dangerouslySetInnerHTML={{ __html: preview }} />}
			</div>
			<MentionPreviews text={input} />
			{answered ? (
				<>
					<VerdictBadge correct={correct} />
					<div className="accepted-keys">
						Accepted: {q.answers.map((a) => (
							<code key={a}>
								<MentionText>{a}</MentionText>
							</code>
						))}
					</div>
					<Explanation text={q.explanation} />
				</>
			) : (
				<button
					type="button"
					className="check-btn"
					disabled={!input.trim()}
					onClick={() => respond(cellId, { type: "short", input })}
				>
					Check
				</button>
			)}
		</div>
	);
}

function FreeBody({ cellId, q, response }: { cellId: string; q: Extract<Question, { type: "free" }>; response?: Extract<QuestionResponse, { type: "free" }> }) {
	const { respond, modeSaving } = useNotebookActions();
	const answered = response !== undefined;
	const feedback = response?.feedback;
	const [text, setText] = useState(response?.text ?? "");
	const [previewText, setPreviewText] = useState(text);
	const taRef = useRef<HTMLTextAreaElement>(null);
	const [showModel, setShowModel] = useState(false);

	// Debounced 150 ms live preview so LaTeX renders while typing.
	useEffect(() => {
		const t = window.setTimeout(() => setPreviewText(text), 150);
		return () => window.clearTimeout(t);
	}, [text]);

	const autogrow = () => {
		const ta = taRef.current;
		if (ta) {
			ta.style.height = "auto";
			ta.style.height = `${ta.scrollHeight}px`;
		}
	};
	useEffect(autogrow, [text]);

	return (
		<div>
			<textarea
				ref={taRef}
				className="free-input"
				rows={2}
				value={text}
				disabled={answered}
				placeholder="Write your answer… ($…$ renders live)"
				onChange={(e) => setText(e.target.value)}
				onKeyDown={(e) => {
					if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && text.trim() && !modeSaving) {
						respond(cellId, { type: "free", text });
					}
				}}
			/>
			{!answered && previewText.trim() && (
				<div className="free-preview">
					<div className="section-label">Preview</div>
					<Markdown>{previewText}</Markdown>
				</div>
			)}
			{answered ? (
				<>
					<div className="free-answer">
						<div className="section-label">Your answer</div>
						<Markdown>{response.text}</Markdown>
					</div>
					{!feedback ? (
						<div className="cell-footer">Awaiting feedback…</div>
					) : (
						<>
							<span className={`verdict-badge verdict-${feedback.verdict}`}>
								{feedback.verdict === "correct" ? "Correct" : feedback.verdict === "partial" ? "Partially correct" : "Incorrect"}
							</span>
							<Explanation text={feedback.markdown} />
						</>
					)}
					<button type="button" className="ghost-btn" onClick={() => setShowModel((v) => !v)}>
						{showModel ? "Hide model answer" : "Show model answer"}
					</button>
					{showModel && (
						<div className="model-answer">
							<Markdown>{q.modelAnswer}</Markdown>
						</div>
					)}
				</>
			) : (
				<button
					type="button"
					className="check-btn"
					disabled={!text.trim() || modeSaving}
					onClick={() => respond(cellId, { type: "free", text })}
				>
					{modeSaving ? "Saving mode…" : "Check"}
				</button>
			)}
		</div>
	);
}

export function QuestionView({ cell, number }: CellViewProps<QuestionCell>) {
	return (
		<div className="question-cell">
			<div className="section-label">
				<CellNumber number={number} />
				Practice · {cell.question.type === "mcq" ? "Multiple choice" : cell.question.type === "short" ? "Short answer" : "Written answer"}
				{cell.response ? " · answered" : ""}
			</div>
			<div className="question-prompt prose-k">
				<Markdown>{cell.question.prompt}</Markdown>
			</div>
			{cell.question.type === "mcq" && <McqBody cellId={cell.id} q={cell.question} response={cell.response?.type === "mcq" ? cell.response : undefined} />}
			{cell.question.type === "short" && <ShortBody cellId={cell.id} q={cell.question} response={cell.response?.type === "short" ? cell.response : undefined} />}
			{cell.question.type === "free" && <FreeBody cellId={cell.id} q={cell.question} response={cell.response?.type === "free" ? cell.response : undefined} />}
		</div>
	);
}
