/** Question cells. Inputs: mcq (radio/checkbox option cards), short (mono input
 * with a live KaTeX preview via MQ), grid (a bracketed matrix or labelled table
 * of such inputs, typeset while not focused), order (rows dragged, or moved
 * with ↑/↓, into sequence), match (one choice per item, as pills or letters),
 * free (auto-growing textarea with a debounced Markdown preview), and parts
 * (labelled sub-questions under one Check). After answering: marks, verdicts
 * and explanations; for written answers the teacher's feedback and a model answer. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import katex from "katex";
import { GripVertical } from "lucide-react";
import {
	autoVerdict,
	hasWrittenPart,
	isInputCell,
	partLabel,
	partsVerdict,
	type AutoItem,
	type AutoResponse,
	type Feedback,
	type FreeQuestion,
	type GridQuestion,
	type InputAnswer,
	type MatchQuestion,
	type McqQuestion,
	type OrderQuestion,
	type PartResponse,
	type PartsQuestion,
	type Question,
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
const WRITE_PLACEHOLDER = "Write your answer… ($…$ renders live)";
const LEFT_BLANK = "left blank";

function typeLabel(q: Question): string {
	switch (q.type) {
		case "mcq":
			return "Multiple choice";
		case "short":
			return "Short answer";
		case "grid":
			if (q.layout === "table") return q.colLabels ? "Fill in the table" : "Values";
			return q.rows[0]?.length === 1 ? "Vector" : "Matrix";
		case "order":
			return "Put in order";
		case "match":
			return "Match";
		case "free":
			return "Written answer";
		case "parts":
			return `${q.parts.length} parts`;
	}
}

function logBase(log: ShortQuestion["log"]): number {
	return log === "2" ? 2 : log === "10" ? 10 : Math.E;
}

/** KaTeX HTML of an expression in the short-answer grammar; "" when it does not parse. */
function texOf(src: string, base: number): string {
	if (!src.trim()) return "";
	try {
		return katex.renderToString(MQ.tex(MQ.parse(src), base), { throwOnError: false });
	} catch {
		return "";
	}
}

/** A deterministic shuffle of `0…n-1` seeded by `seed`, never the identity: an
 * order question never starts solved and keeps its arrangement across reloads. */
function shuffledOrder(seed: string, n: number): number[] {
	let state = 2166136261;
	for (let i = 0; i < seed.length; i++) state = Math.imul(state ^ seed.charCodeAt(i), 16777619);
	const random = () => {
		state = (state + 0x6d2b79f5) | 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const order = Array.from({ length: n }, (_, i) => i);
	for (let i = n - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[order[i], order[j]] = [order[j]!, order[i]!];
	}
	return order.every((x, i) => x === i) ? [...order.slice(1), order[0]!] : order;
}

function emptyAnswer(item: QuestionPart, seed: string): InputAnswer {
	switch (item.type) {
		case "mcq":
			return { type: "mcq", selected: [] };
		case "short":
			return { type: "short", input: "" };
		case "grid":
			return { type: "grid", inputs: item.rows.map((row) => row.map(() => "")) };
		case "order":
			return { type: "order", order: shuffledOrder(seed, item.sequence.length) };
		case "match":
			return { type: "match", selected: item.items.map(() => null) };
		case "free":
			return { type: "free", text: "" };
	}
}

/** `"left blank"`, how much of a grid or match is still empty, or `undefined`
 * once complete. An order is always complete: its arrangement is the answer. */
function blankNote(item: QuestionPart, a: InputAnswer): string | undefined {
	let empty: number;
	let of = 1;
	switch (a.type) {
		case "mcq":
			empty = a.selected.length > 0 ? 0 : 1;
			break;
		case "short":
			empty = a.input.trim() ? 0 : 1;
			break;
		case "free":
			empty = a.text.trim() ? 0 : 1;
			break;
		case "order":
			empty = 0;
			break;
		case "match":
			empty = a.selected.filter((s) => s === null).length;
			of = a.selected.length;
			break;
		case "grid": {
			const cells = item.type === "grid" ? item.rows.flatMap((row, i) => row.flatMap((cell, j) => (isInputCell(cell) ? [a.inputs[i]?.[j] ?? ""] : []))) : [];
			empty = cells.filter((x) => !x.trim()).length;
			of = cells.length;
		}
	}
	if (empty === 0) return undefined;
	if (empty === of) return LEFT_BLANK;
	return `${empty} ${a.type === "grid" ? "cell" : "item"}${empty === 1 ? "" : "s"} ${LEFT_BLANK}`;
}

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
	const base = logBase(q.log);
	const preview = useMemo(() => texOf(value, base), [value, base]);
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

/** One grid input. It shows its typeset value until focused; once answered a
 * wrong cell shows its first accepted key beneath. */
function GridInput({ inputRef, label, value, base, disabled, mark, answer, onChange, onEnter }: {
	inputRef: (el: HTMLInputElement | null) => void;
	label: string;
	value: string;
	base: number;
	disabled: boolean;
	mark?: boolean;
	answer: string;
	onChange: (value: string) => void;
	onEnter: () => void;
}) {
	const [focused, setFocused] = useState(false);
	const tex = useMemo(() => texOf(value, base), [value, base]);
	const keyTex = useMemo(() => (mark === false ? texOf(answer, base) : ""), [mark, answer, base]);
	// A focused input that becomes disabled on submit gets no blur event.
	const typeset = (disabled || !focused) && tex !== "";
	let cls = "question-grid-cell";
	if (typeset) cls += " is-typeset";
	if (mark === true) cls += " is-correct";
	if (mark === false) cls += " is-wrong";
	return (
		<div className={cls}>
			<input
				ref={inputRef}
				type="text"
				aria-label={label}
				value={value}
				disabled={disabled}
				size={Math.min(24, Math.max(4, value.length + 1))}
				spellCheck={false}
				autoComplete="off"
				onFocus={() => setFocused(true)}
				onBlur={() => setFocused(false)}
				onChange={(e) => onChange(e.target.value)}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						onEnter();
					}
				}}
			/>
			{typeset && <span className="question-grid-math" aria-hidden="true" dangerouslySetInnerHTML={{ __html: tex }} />}
			{mark === false && (
				keyTex
					? <span className="question-grid-key" title={`Accepted: ${answer}`} dangerouslySetInnerHTML={{ __html: keyTex }} />
					: <span className="question-grid-key" title="Accepted">{answer.replace(/^"(.*)"$/, "$1")}</span>
			)}
		</div>
	);
}

/** Accessible name of a grid input: its labels, else its row and column. */
function cellName(q: GridQuestion, i: number, j: number): string {
	const row = q.rowLabels?.[i] ?? `row ${i + 1}`;
	const col = q.colLabels?.[j] ?? (q.rows[0]!.length > 1 ? `column ${j + 1}` : "");
	return col ? `${row}, ${col}` : row;
}

/** A bracketed vector or matrix, or a labelled table, of short-answer inputs.
 * Enter moves to the next input cell and submits from the last. */
function GridField({ q, inputs, marks, disabled, onChange, onSubmit }: { q: GridQuestion; inputs: string[][]; marks?: boolean[][]; disabled: boolean; onChange: (inputs: string[][]) => void; onSubmit: () => void }) {
	const refs = useRef(new Map<string, HTMLInputElement>());
	const base = logBase(q.log);
	const slots = q.rows.flatMap((row, i) => row.flatMap((cell, j) => (isInputCell(cell) ? [`${i},${j}`] : [])));
	const next = (slot: string) => {
		const target = slots[slots.indexOf(slot) + 1];
		if (target === undefined) onSubmit();
		else refs.current.get(target)?.focus();
	};
	return (
		<div className={`question-grid question-grid-${q.layout}`}>
			<div className="question-grid-frame">
				<table>
					{q.colLabels && (
						<thead>
							<tr>
								{q.rowLabels && <th />}
								{q.colLabels.map((label, j) => (
									<th key={j} scope="col">
										<Markdown className="question-grid-label">{label}</Markdown>
									</th>
								))}
							</tr>
						</thead>
					)}
					<tbody>
						{q.rows.map((row, i) => (
							<tr key={i}>
								{q.rowLabels && (
									<th scope="row">
										<Markdown className="question-grid-label">{q.rowLabels[i]!}</Markdown>
									</th>
								)}
								{row.map((cell, j) => {
									const slot = `${i},${j}`;
									return (
										<td key={j}>
											{isInputCell(cell) ? (
												<GridInput
													inputRef={(el) => {
														if (el) refs.current.set(slot, el);
														else refs.current.delete(slot);
													}}
													label={cellName(q, i, j)}
													value={inputs[i]?.[j] ?? ""}
													base={base}
													disabled={disabled}
													mark={marks?.[i]?.[j]}
													answer={cell.answers[0]!}
													onChange={(value) => onChange(inputs.map((r, a) => (a === i ? r.map((x, b) => (b === j ? value : x)) : r)))}
													onEnter={() => next(slot)}
												/>
											) : (
												<Markdown className="question-grid-given">{cell.given}</Markdown>
											)}
										</td>
									);
								})}
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}

/** Rows dragged (anywhere on the row) or moved with ↑/↓ on the focused grip.
 * Once answered, the rows stand in the correct order, each marked with where
 * the learner had placed it. */
function OrderList({ q, order, answered, onChange }: { q: OrderQuestion; order: number[]; answered: boolean; onChange: (order: number[]) => void }) {
	const rows = useRef<(HTMLLIElement | null)[]>([]);
	const grips = useRef<(HTMLButtonElement | null)[]>([]);
	const [dragging, setDragging] = useState<number | null>(null);
	const [refocus, setRefocus] = useState<number | null>(null);

	const moveTo = (item: number, to: number) => {
		if (to < 0 || to >= order.length || to === order.indexOf(item)) return;
		const next = order.filter((x) => x !== item);
		next.splice(to, 0, item);
		onChange(next);
	};

	useEffect(() => {
		if (refocus === null) return;
		grips.current[order.indexOf(refocus)]?.focus();
		setRefocus(null);
	}, [refocus, order]);

	useEffect(() => {
		if (dragging === null) return;
		const move = (e: PointerEvent) => {
			// The dragged row goes below every other row whose midpoint is above the pointer.
			let to = 0;
			order.forEach((item, pos) => {
				const box = rows.current[pos]?.getBoundingClientRect();
				if (box && item !== dragging && e.clientY > box.top + box.height / 2) to++;
			});
			moveTo(dragging, to);
		};
		const stop = () => setDragging(null);
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", stop);
		window.addEventListener("pointercancel", stop);
		return () => {
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", stop);
			window.removeEventListener("pointercancel", stop);
		};
	});

	if (answered) {
		return (
			<ol className="question-order">
				{q.sequence.map((text, k) => {
					const placed = order.indexOf(k);
					const right = placed === k;
					return (
						<li key={k} className={`question-order-row ${right ? "option-correct" : "option-incorrect"}`}>
							<span className="question-order-pos">{k + 1}</span>
							<Markdown className="option-text">{text}</Markdown>
							<span className={`option-mark ${right ? "option-mark-correct" : "option-mark-wrong"}`}>{right ? "✓" : `you had #${placed + 1}`}</span>
						</li>
					);
				})}
			</ol>
		);
	}
	return (
		<>
			<div className="multi-hint">Drag the items into order</div>
			<ol className={`question-order${dragging !== null ? " is-dragging" : ""}`}>
				{order.map((item, pos) => (
					<li
						key={item}
						ref={(el) => {
							rows.current[pos] = el;
						}}
						className={`question-order-row${dragging === item ? " is-dragging" : ""}`}
						onPointerDown={(e) => {
							if (e.button !== 0) return;
							e.preventDefault();
							setDragging(item);
						}}
					>
						<button
							type="button"
							className="question-order-grip"
							aria-label={`Move item ${pos + 1}; use the up and down arrow keys`}
							ref={(el) => {
								grips.current[pos] = el;
							}}
							onKeyDown={(e) => {
								const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
								if (step === 0) return;
								e.preventDefault();
								moveTo(item, pos + step);
								setRefocus(item);
							}}
						>
							<GripVertical size={15} />
						</button>
						<span className="question-order-pos">{pos + 1}</span>
						<Markdown className="option-text">{q.sequence[item]!}</Markdown>
					</li>
				))}
			</ol>
		</>
	);
}

/** Every item picks one of the shared choices: pills holding the choices when
 * they are short, otherwise a lettered legend above pills holding letters. */
function MatchList({ name, q, selected, answered, onChange }: { name: string; q: MatchQuestion; selected: (number | null)[]; answered: boolean; onChange: (selected: (number | null)[]) => void }) {
	const lettered = q.choices.some((c) => c.length > 24 || c.includes("\n"));
	const letter = (j: number) => String.fromCharCode(65 + j);
	return (
		<>
			{lettered && (
				<ol className="question-match-legend">
					{q.choices.map((choice, j) => (
						<li key={j}>
							<span className="question-match-letter">{letter(j)}</span>
							<Markdown className="option-text">{choice}</Markdown>
						</li>
					))}
				</ol>
			)}
			<div className="question-match">
				{q.items.map((item, i) => {
					const chosen = selected[i] ?? null;
					return (
						<div key={i} className="question-match-row">
							<Markdown className="question-match-item">{item.text}</Markdown>
							<div className="question-match-choices" role="radiogroup">
								{q.choices.map((choice, j) => {
									let cls = "question-match-choice";
									if (!answered && chosen === j) cls += " is-chosen";
									if (answered && chosen === j) cls += j === item.answer ? " option-correct" : " option-incorrect";
									else if (answered && j === item.answer) cls += " option-reveal";
									return (
										<label key={j} className={cls} title={lettered ? choice : undefined}>
											<input
												type="radio"
												name={`${name}-${i}`}
												checked={chosen === j}
												disabled={answered}
												onChange={() => onChange(selected.map((s, k) => (k === i ? j : s)))}
											/>
											{lettered ? letter(j) : <Markdown className="option-text">{choice}</Markdown>}
										</label>
									);
								})}
							</div>
						</div>
					);
				})}
			</div>
		</>
	);
}

/** Verdict, accepted keys (short) and explanation of an auto-graded item. */
function GradedKey({ item, response }: { item: AutoItem; response: AutoResponse }) {
	return (
		<>
			<VerdictBadge verdict={autoVerdict(item, response)} />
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

/** One item's input; once answered, its graded result (graded inputs carry `correct`). */
function ItemInput({ name, item, answer, answered, onChange, onSubmit }: { name: string; item: QuestionPart; answer: InputAnswer | PartResponse; answered: boolean; onChange: (answer: InputAnswer) => void; onSubmit: () => void }) {
	if (item.type === "free") {
		if (answer.type !== "free") return null;
		return answered ? (
			<WrittenAnswer text={answer.text} />
		) : (
			<FreeInput value={answer.text} onChange={(text) => onChange({ type: "free", text })} onSubmit={onSubmit} placeholder={WRITE_PLACEHOLDER} />
		);
	}
	let input: ReactNode = null;
	if (item.type === "mcq" && answer.type === "mcq") {
		input = <McqOptions name={name} q={item} selected={answer.selected} answered={answered} onChange={(selected) => onChange({ type: "mcq", selected })} />;
	} else if (item.type === "short" && answer.type === "short") {
		input = <ShortField q={item} value={answer.input} disabled={answered} onChange={(input) => onChange({ type: "short", input })} onEnter={onSubmit} />;
	} else if (item.type === "grid" && answer.type === "grid") {
		const marks = "marks" in answer ? answer.marks : undefined;
		input = <GridField q={item} inputs={answer.inputs} marks={marks} disabled={answered} onChange={(inputs) => onChange({ type: "grid", inputs })} onSubmit={onSubmit} />;
	} else if (item.type === "order" && answer.type === "order") {
		input = <OrderList q={item} order={answer.order} answered={answered} onChange={(order) => onChange({ type: "order", order })} />;
	} else if (item.type === "match" && answer.type === "match") {
		input = <MatchList name={name} q={item} selected={answer.selected} answered={answered} onChange={(selected) => onChange({ type: "match", selected })} />;
	}
	return (
		<>
			{input}
			{"correct" in answer && <GradedKey item={item} response={answer} />}
		</>
	);
}

/** A single auto-graded input. Check needs some answer; a partly empty grid or
 * match says what is left; Enter submits only a complete answer. */
function AutoBody({ cellId, q, response }: { cellId: string; q: AutoItem; response?: AutoResponse }) {
	const { respond } = useNotebookActions();
	const [answer, setAnswer] = useState(() => emptyAnswer(q, cellId));
	const note = blankNote(q, answer);
	const submit = () => {
		if (note !== LEFT_BLANK) respond(cellId, answer);
	};
	return (
		<div>
			<ItemInput
				name={cellId}
				item={q}
				answer={response ?? answer}
				answered={response !== undefined}
				onChange={setAnswer}
				onSubmit={() => {
					if (note === undefined) submit();
				}}
			/>
			{!response && (
				<div className="question-check">
					<CheckButton disabled={note === LEFT_BLANK} onClick={submit} />
					{note && note !== LEFT_BLANK && <span className="question-blank-note">{note}</span>}
				</div>
			)}
		</div>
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

/** Labelled sub-questions under one Check. The button needs one answered part
 * (what is still empty is named beside it); Enter / Mod+Enter submit only a complete check. */
function PartsBody({ cellId, q, response }: { cellId: string; q: PartsQuestion; response?: Extract<QuestionResponse, { type: "parts" }> }) {
	const { respond, modeSaving } = useNotebookActions();
	const written = hasWrittenPart(q);
	const [answers, setAnswers] = useState<InputAnswer[]>(() => q.parts.map((part, i) => emptyAnswer(part, `${cellId}-${i}`)));
	const notes = answers.map((a, i) => blankNote(q.parts[i]!, a));
	const saving = written && modeSaving;
	const ready = notes.some((n) => n !== LEFT_BLANK) && !saving;
	const submit = () => {
		if (ready) respond(cellId, { type: "parts", answers });
	};
	const verdict = response && !written ? partsVerdict(q, response) : undefined;
	const pending = notes.flatMap((n, i) => (n ? [`${partLabel(i)} ${n}`] : [])).join(", ");

	return (
		<div>
			{q.parts.map((part, i) => (
				<div key={i} className="question-part">
					<div className="question-part-prompt prose-k">
						<span className="question-part-label">{partLabel(i)}</span>
						<Markdown>{part.prompt}</Markdown>
					</div>
					<ItemInput
						name={`${cellId}-${i}`}
						item={part}
						answer={response?.answers[i] ?? answers[i]!}
						answered={response !== undefined}
						onChange={(answer) => setAnswers((prev) => prev.map((a, j) => (j === i ? answer : a)))}
						onSubmit={() => {
							if (pending === "") submit();
						}}
					/>
				</div>
			))}
			{!response ? (
				<div className="question-check question-parts-check">
					<CheckButton disabled={!ready} saving={saving} onClick={submit} />
					{ready && pending && <span className="question-blank-note">{pending}</span>}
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
				Practice · {typeLabel(q)}
				{r ? " · answered" : ""}
			</div>
			<div className="question-prompt prose-k">
				<Markdown>{q.prompt}</Markdown>
			</div>
			{q.type === "free" ? (
				<FreeBody cellId={cell.id} q={q} response={r?.type === "free" ? r : undefined} />
			) : q.type === "parts" ? (
				<PartsBody cellId={cell.id} q={q} response={r?.type === "parts" ? r : undefined} />
			) : (
				<AutoBody cellId={cell.id} q={q} response={r && r.type !== "free" && r.type !== "parts" && r.type === q.type ? r : undefined} />
			)}
		</div>
	);
}
