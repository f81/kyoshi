/** Question cells: mcq (radio/checkbox option cards), short (mono input with a
 * live KaTeX preview via MQ), free (auto-growing mono textarea with a debounced
 * Markdown preview), and parts (labelled sub-questions, each with one of those
 * inputs, under one Check). After answering: verdicts and explanations, and for
 * written answers the teacher's feedback and a model answer disclosure. */
import { useEffect, useMemo, useRef, useState } from "react";
import katex from "katex";
import {
	hasWrittenPart,
	partLabel,
	partsVerdict,
	type Feedback,
	type FreeQuestion,
	type InputAnswer,
	type McqQuestion,
	type PartResponse,
	type PartsQuestion,
	type QuestionCell,
	type QuestionPart,
	type QuestionResponse,
	type ShortQuestion,
	type Verdict,
} from "@shared/cells/question";
import MQ from "@shared/grading/mq.js";
import { Markdown } from "../../md/Markdown";
import { MentionPreviews, MentionText } from "../../components/SourceMentions";
import { useNotebookActions } from "../../actions";
import type { CellViewProps } from "../registry";
import { CellNumber } from "../CellNumber";
import "./question.css";

const VERDICT_LABEL: Record<Verdict, string> = { correct: "Correct", partial: "Partially correct", incorrect: "Incorrect" };
const TYPE_LABEL = { mcq: "Multiple choice", short: "Short answer", free: "Written answer" } as const;
const WRITE_PLACEHOLDER = "Write your answer… ($…$ renders live)";

function VerdictBadge({ verdict }: { verdict: Verdict }) {
	return <span className={`verdict-badge verdict-${verdict}`}>{VERDICT_LABEL[verdict]}</span>;
}

function Explanation({ text }: { text: string }) {
	return (
		<div className="explanation-callout" data-testid="explanation">
			<Markdown>{text}</Markdown>
		</div>
	);
}

function CheckButton({ disabled, saving, onClick }: { disabled: boolean; saving?: boolean; onClick: () => void }) {
	return (
		<button type="button" className="check-btn" disabled={disabled} onClick={onClick}>
			{saving ? "Saving mode…" : "Check"}
		</button>
	);
}

/** Option cards: radios when exactly one option is correct, otherwise checkboxes.
 * Once answered, chosen rows are marked right or wrong and missed correct rows revealed. */
function McqOptions({ name, q, selected, answered, onChange }: { name: string; q: McqQuestion; selected: number[]; answered: boolean; onChange: (selected: number[]) => void }) {
	const multi = q.options.filter((o) => o.correct).length !== 1;
	return (
		<>
			{multi && <div className="multi-hint">Select all that apply</div>}
			<div className="option-list" role={multi ? "group" : "radiogroup"}>
				{q.options.map((option, i) => {
					const chosen = selected.includes(i);
					let cls = "option-row";
					if (answered && chosen && option.correct) cls += " option-correct";
					else if (answered && chosen) cls += " option-incorrect";
					else if (answered && option.correct) cls += " option-reveal";
					return (
						<label key={i} className={cls}>
							<input
								type={multi ? "checkbox" : "radio"}
								name={name}
								checked={chosen}
								disabled={answered}
								onChange={() => onChange(multi ? (chosen ? selected.filter((x) => x !== i) : [...selected, i]) : [i])}
							/>
							<Markdown className="option-text">{option.text}</Markdown>
							{answered && option.correct && <span className="option-mark option-mark-correct">✓</span>}
							{answered && chosen && !option.correct && <span className="option-mark option-mark-wrong">✕</span>}
						</label>
					);
				})}
			</div>
		</>
	);
}

/** One-line mono input with a live KaTeX preview of the parsed expression. */
function ShortField({ q, value, disabled, onChange, onEnter }: { q: ShortQuestion; value: string; disabled: boolean; onChange: (input: string) => void; onEnter: () => void }) {
	const base = q.log === "2" ? 2 : q.log === "10" ? 10 : Math.E;
	const preview = useMemo(() => {
		if (!value.trim()) return "";
		try {
			return katex.renderToString(MQ.tex(MQ.parse(value), base), { throwOnError: false });
		} catch {
			return "";
		}
	}, [value, base]);

	return (
		<>
			<div className="short-row">
				<input
					type="text"
					className="short-input"
					value={value}
					disabled={disabled}
					placeholder="Your answer…"
					onChange={(e) => onChange(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter") onEnter();
					}}
				/>
				{preview && <span className="short-preview" dangerouslySetInnerHTML={{ __html: preview }} />}
			</div>
			<MentionPreviews text={value} />
		</>
	);
}

/** Verdict, accepted keys (short) and explanation of an auto-graded item. */
function GradedKey({ item, correct }: { item: McqQuestion | ShortQuestion; correct: boolean }) {
	return (
		<>
			<VerdictBadge verdict={correct ? "correct" : "incorrect"} />
			{item.type === "short" && (
				<div className="accepted-keys">
					Accepted: {item.answers.map((a) => (
						<code key={a}>
							<MentionText>{a}</MentionText>
						</code>
					))}
				</div>
			)}
			<Explanation text={item.explanation} />
		</>
	);
}

function McqBody({ cellId, q, response }: { cellId: string; q: McqQuestion; response?: Extract<QuestionResponse, { type: "mcq" }> }) {
	const { respond } = useNotebookActions();
	const [selected, setSelected] = useState<number[]>([]);
	return (
		<div>
			<McqOptions name={cellId} q={q} selected={response?.selected ?? selected} answered={response !== undefined} onChange={setSelected} />
			{response ? (
				<GradedKey item={q} correct={response.correct} />
			) : (
				<CheckButton disabled={selected.length === 0} onClick={() => respond(cellId, { type: "mcq", selected })} />
			)}
		</div>
	);
}

function ShortBody({ cellId, q, response }: { cellId: string; q: ShortQuestion; response?: Extract<QuestionResponse, { type: "short" }> }) {
	const { respond } = useNotebookActions();
	const [input, setInput] = useState("");
	const submit = () => {
		if (input.trim()) respond(cellId, { type: "short", input });
	};
	return (
		<div>
			<ShortField q={q} value={response?.input ?? input} disabled={response !== undefined} onChange={setInput} onEnter={submit} />
			{response ? <GradedKey item={q} correct={response.correct} /> : <CheckButton disabled={!input.trim()} onClick={submit} />}
		</div>
	);
}

/** Auto-growing mono textarea with a debounced 150 ms Markdown preview, so
 * LaTeX renders while typing. `Mod+Enter` calls `onSubmit`. */
function FreeInput({ value, onChange, onSubmit, placeholder }: { value: string; onChange: (text: string) => void; onSubmit: () => void; placeholder: string }) {
	const [previewText, setPreviewText] = useState(value);
	const taRef = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		const t = window.setTimeout(() => setPreviewText(value), 150);
		return () => window.clearTimeout(t);
	}, [value]);

	useEffect(() => {
		const ta = taRef.current;
		if (ta) {
			ta.style.height = "auto";
			ta.style.height = `${ta.scrollHeight}px`;
		}
	}, [value]);

	return (
		<>
			<textarea
				ref={taRef}
				className="free-input"
				rows={2}
				value={value}
				placeholder={placeholder}
				onChange={(e) => onChange(e.target.value)}
				onKeyDown={(e) => {
					if ((e.metaKey || e.ctrlKey) && e.key === "Enter") onSubmit();
				}}
			/>
			{previewText.trim() && (
				<div className="free-preview">
					<div className="section-label">Preview</div>
					<Markdown>{previewText}</Markdown>
				</div>
			)}
		</>
	);
}

function WrittenAnswer({ text }: { text: string }) {
	return (
		<div className="free-answer">
			<div className="section-label">Your answer</div>
			{text.trim() ? <Markdown>{text}</Markdown> : <p className="question-blank">No answer</p>}
		</div>
	);
}

/** The teacher's verdict and feedback on written work (`Awaiting feedback…`
 * until graded), plus the model answer disclosure. */
function WrittenFeedback({ feedback, modelAnswer }: { feedback?: Feedback; modelAnswer: string }) {
	const [showModel, setShowModel] = useState(false);
	return (
		<>
			{feedback ? (
				<>
					<VerdictBadge verdict={feedback.verdict} />
					<Explanation text={feedback.markdown} />
				</>
			) : (
				<div className="cell-footer">Awaiting feedback…</div>
			)}
			<button type="button" className="ghost-btn" onClick={() => setShowModel((v) => !v)}>
				{showModel ? "Hide model answer" : "Show model answer"}
			</button>
			{showModel && (
				<div className="model-answer">
					<Markdown>{modelAnswer}</Markdown>
				</div>
			)}
		</>
	);
}

function FreeBody({ cellId, q, response }: { cellId: string; q: FreeQuestion; response?: Extract<QuestionResponse, { type: "free" }> }) {
	const { respond, modeSaving } = useNotebookActions();
	const [text, setText] = useState("");
	const ready = text.trim() !== "" && !modeSaving;
	const submit = () => {
		if (ready) respond(cellId, { type: "free", text });
	};

	if (response) {
		return (
			<div>
				<WrittenAnswer text={response.text} />
				<WrittenFeedback feedback={response.feedback} modelAnswer={q.modelAnswer} />
			</div>
		);
	}
	return (
		<div>
			<FreeInput value={text} onChange={setText} onSubmit={submit} placeholder={WRITE_PLACEHOLDER} />
			<CheckButton disabled={!ready} saving={modeSaving} onClick={submit} />
		</div>
	);
}

/** One part's input; once answered, its graded result (graded parts carry `correct`). */
function PartInput({ name, part, answer, answered, onChange, onSubmit }: { name: string; part: QuestionPart; answer: InputAnswer | PartResponse; answered: boolean; onChange: (answer: InputAnswer) => void; onSubmit: () => void }) {
	if (part.type === "mcq" && answer.type === "mcq") {
		return (
			<>
				<McqOptions name={name} q={part} selected={answer.selected} answered={answered} onChange={(selected) => onChange({ type: "mcq", selected })} />
				{"correct" in answer && <GradedKey item={part} correct={answer.correct} />}
			</>
		);
	}
	if (part.type === "short" && answer.type === "short") {
		return (
			<>
				<ShortField q={part} value={answer.input} disabled={answered} onChange={(input) => onChange({ type: "short", input })} onEnter={onSubmit} />
				{"correct" in answer && <GradedKey item={part} correct={answer.correct} />}
			</>
		);
	}
	if (answer.type !== "free") return null;
	return answered ? (
		<WrittenAnswer text={answer.text} />
	) : (
		<FreeInput value={answer.text} onChange={(text) => onChange({ type: "free", text })} onSubmit={onSubmit} placeholder={WRITE_PLACEHOLDER} />
	);
}

/** Labelled sub-questions under one Check. The button needs one answered part
 * (blank ones are named beside it); Enter / Mod+Enter submit only a complete check. */
function PartsBody({ cellId, q, response }: { cellId: string; q: PartsQuestion; response?: Extract<QuestionResponse, { type: "parts" }> }) {
	const { respond, modeSaving } = useNotebookActions();
	const written = hasWrittenPart(q);
	const [answers, setAnswers] = useState<InputAnswer[]>(() =>
		q.parts.map((part): InputAnswer =>
			part.type === "mcq" ? { type: "mcq", selected: [] } : part.type === "short" ? { type: "short", input: "" } : { type: "free", text: "" },
		),
	);
	const blank = answers.flatMap((a, i) => {
		const filled = a.type === "mcq" ? a.selected.length > 0 : (a.type === "short" ? a.input : a.text).trim() !== "";
		return filled ? [] : [partLabel(i)];
	});
	const saving = written && modeSaving;
	const ready = blank.length < answers.length && !saving;
	const submit = () => {
		if (ready) respond(cellId, { type: "parts", answers });
	};
	const verdict = response && !written ? partsVerdict(q, response) : undefined;

	return (
		<div>
			{q.parts.map((part, i) => (
				<div key={i} className="question-part">
					<div className="question-part-prompt prose-k">
						<span className="question-part-label">{partLabel(i)}</span>
						<Markdown>{part.prompt}</Markdown>
					</div>
					<PartInput
						name={`${cellId}-${i}`}
						part={part}
						answer={response?.answers[i] ?? answers[i]!}
						answered={response !== undefined}
						onChange={(answer) => setAnswers((prev) => prev.map((a, j) => (j === i ? answer : a)))}
						onSubmit={() => {
							if (blank.length === 0) submit();
						}}
					/>
				</div>
			))}
			{!response ? (
				<div className="question-parts-check">
					<CheckButton disabled={!ready} saving={saving} onClick={submit} />
					{ready && blank.length > 0 && <span className="question-parts-blank">{blank.join(", ")} left blank</span>}
				</div>
			) : (
				<div className="question-parts-total">
					{written ? <WrittenFeedback feedback={response.feedback} modelAnswer={q.modelAnswer ?? ""} /> : verdict && <VerdictBadge verdict={verdict} />}
				</div>
			)}
		</div>
	);
}

export function QuestionView({ cell, number }: CellViewProps<QuestionCell>) {
	const q = cell.question;
	const r = cell.response;
	return (
		<div className="question-cell">
			<div className="section-label">
				<CellNumber number={number} />
				Practice · {q.type === "parts" ? `${q.parts.length} parts` : TYPE_LABEL[q.type]}
				{r ? " · answered" : ""}
			</div>
			<div className="question-prompt prose-k">
				<Markdown>{q.prompt}</Markdown>
			</div>
			{q.type === "mcq" && <McqBody cellId={cell.id} q={q} response={r?.type === "mcq" ? r : undefined} />}
			{q.type === "short" && <ShortBody cellId={cell.id} q={q} response={r?.type === "short" ? r : undefined} />}
			{q.type === "free" && <FreeBody cellId={cell.id} q={q} response={r?.type === "free" ? r : undefined} />}
			{q.type === "parts" && <PartsBody cellId={cell.id} q={q} response={r?.type === "parts" ? r : undefined} />}
		</div>
	);
}
