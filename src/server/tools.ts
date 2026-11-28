/** Host tool definitions and dispatch (step 6 of KYOSHI_PLAN.md). */
import { validateQuestion, type QuestionArgs } from "../shared/grading/index.ts";
import type { Question } from "../shared/cells/question.ts";
import { parseTensorDiagram, TENSOR_DIAGRAM_LIMITS, TENSOR_DIAGRAM_SYNTAX } from "../shared/tensor-diagram.ts";
import { layoutTensorDiagram } from "../shared/tensor-layout.ts";
import { SLIDE_LIMITS, validateSlide } from "../shared/deck.ts";
import type { NotebookFormat } from "../shared/types.ts";
import type { HostToolResult, RpcHostToolDefinition } from "./agent.ts";

/** Fields of one input: a whole question or one part of a `parts` check. */
const ITEM_PROPERTIES = {
	prompt: {
		type: "string",
		description: "The question text. Markdown with LaTeX in $…$ / $$…$$.",
	},
	options: {
		type: "array",
		items: {
			type: "object",
			properties: { text: { type: "string" }, correct: { type: "boolean" } },
			required: ["text", "correct"],
		},
		description: "mcq only: the answer options. Mark several correct for a select-all pick.",
	},
	answers: {
		type: "array",
		items: { type: "string" },
		description: "short only: accepted answer keys (short-answer key grammar).",
	},
	tolerance: {
		oneOf: [
			{ type: "object", properties: { abs: { type: "number" } }, required: ["abs"] },
			{ type: "object", properties: { rel: { type: "number" } }, required: ["rel"] },
		],
		description: "short and grid only: numeric tolerance.",
	},
	log: {
		type: "string",
		enum: ["e", "2", "10"],
		description: "short and grid only: logarithm base for log() in keys.",
	},
	layout: {
		type: "string",
		enum: ["matrix", "table"],
		description: "grid only. matrix: a bracketed vector or matrix, no labels. table: a ruled table labelled by rowLabels and/or colLabels (named values in one column, or a table to complete).",
	},
	rows: {
		type: "array",
		items: {
			type: "array",
			items: {
				type: "object",
				properties: {
					answers: { type: "array", items: { type: "string" }, description: "An input cell: accepted keys, graded like short." },
					given: { type: "string", description: "A cell shown filled in (Markdown)." },
				},
			},
		},
		description: "grid only: the cells row by row, every row the same length, at most 8 rows × 6 columns, at least two input cells. Each cell is {answers: [...]} or {given: \"...\"}.",
	},
	rowLabels: { type: "array", items: { type: "string" }, description: "grid table only: one Markdown label per row." },
	colLabels: { type: "array", items: { type: "string" }, description: "grid table only: one Markdown header per column." },
	sequence: {
		type: "array",
		items: { type: "string" },
		description: "order only: 3–8 items (Markdown) in their correct order. The learner sees them shuffled and drags them into place; exactly one order may be right.",
	},
	choices: {
		type: "array",
		items: { type: "string" },
		description: "match only: 2–5 choices every item picks from (e.g. Estimator / Transformer, true / false, agrees / disagrees).",
	},
	items: {
		type: "array",
		items: {
			type: "object",
			properties: { text: { type: "string" }, answer: { type: "string", description: "The correct choice, copied exactly from choices." } },
			required: ["text", "answer"],
		},
		description: "match only: 2–8 items, each with its correct choice.",
	},
	explanation: { type: "string", description: "Every type except free: shown after answering." },
} as const;

const POSE_QUESTION_PARAMETERS = {
	type: "object",
	properties: {
		type: {
			type: "string",
			enum: ["mcq", "match", "order", "short", "grid", "free", "parts"],
			description:
				"The simplest input that captures the answer; written text is the last resort. mcq: one pick, or select-all, among things the question names. match: each of several items takes one of the same choices (classify, true/false per statement). order: arrange steps or items into sequence. short: one value or expression. grid: several values answered together (named values, a vector or matrix, a table to complete). free: reasoning, a definition, a derivation or code, only when the words are the point. parts: one check of sub-questions, each with its own type.",
		},
		...ITEM_PROPERTIES,
		parts: {
			type: "array",
			minItems: 2,
			maxItems: 6,
			items: {
				type: "object",
				properties: {
					type: { type: "string", enum: ["mcq", "match", "order", "short", "grid", "free"], description: "This part's input." },
					...ITEM_PROPERTIES,
				},
				required: ["type", "prompt"],
			},
			description:
				"parts only: 2–6 sub-questions labelled (a), (b), …, each with its type's fields and explanation (a free part has only its prompt). Keep the shared setup in prompt and do not repeat the parts there.",
		},
		rubric: { type: "string", description: "free, or parts with a free part: grading rubric for the written answers. Grade only what the prompts ask." },
		modelAnswer: { type: "string", description: "free, or parts with a free part: model answer to the written parts, labelled (a), (b), … for parts." },
	},
	required: ["type", "prompt"],
} as const;

export const TOOL_DEFS: RpcHostToolDefinition[] = [
	{
		name: "pose_question",
		label: "Pose question",
		description:
			"Add a question cell to the notebook. The learner answers it in the UI; answers arrive in a later [kyoshi] message. While teaching, pose exactly one check after the step's explanation; a practice set may hold up to 5. Then end your turn. Give every answer the simplest input that still shows the idea, and written text only when the words are the point: never make the learner type a pick they could click, several values into one box, or a matrix as text. Every mcq and match, including those inside parts, is verified blind before it is published. String values are rendered as Markdown: escape newlines exactly once (`\\n`) inside the JSON you write; never double-escape them.",
		parameters: POSE_QUESTION_PARAMETERS,
	},
	{
		name: "grade_response",
		label: "Grade response",
		description:
			"Record verdict and feedback for a question with written answers the learner answered: a free question, or a parts check with a free part (one verdict for the whole check, counting its auto-graded parts).",
		parameters: {
			type: "object",
			properties: {
				cellId: { type: "string" },
				verdict: { type: "string", enum: ["correct", "partial", "incorrect"] },
				feedback: { type: "string" },
			},
			required: ["cellId", "verdict", "feedback"],
		},
	},
	{
		name: "show_tensor_diagram",
		label: "Show tensor diagram",
		description:
			"Add a tensor diagram cell: a left-to-right ribbon diagram of a model architecture or tensor program, where each tensor axis is a coloured tube around the data wire (Graphical einops style). Use it to show shapes flowing through layers (attention, MLPs, convolutions as einsums, reshapes, broadcasting). Invalid source returns line-numbered errors; fix them and call again.\n\n" +
			TENSOR_DIAGRAM_SYNTAX,
		parameters: {
			type: "object",
			properties: {
				title: { type: "string", description: "Short diagram title." },
				source: { type: "string", description: "Diagram source in the language above (newline-separated statements)." },
				caption: { type: "string", description: "Optional Markdown caption; may use $math$." },
			},
			required: ["title", "source"],
		},
	},
	{
		name: "revise_cell",
		label: "Revise cell",
		description:
			"During an Ask revision only, replace one unique exact oldText passage in the current target cell's editable source with newText. Use the full source supplied in the revision request; preserve unrelated text. Changes are staged until your turn completes successfully. Empty oldText is allowed only when that source is empty. Do not write a separate reply or create cells; end your turn after revising.",
		parameters: {
			type: "object",
			properties: {
				oldText: { type: "string", description: "An exact, unique passage in the current editable source." },
				newText: { type: "string", description: "Replacement Markdown for that passage." },
			},
			required: ["oldText", "newText"],
			additionalProperties: false,
		},
	},
	{
		name: "show_slide",
		label: "Show slide",
		description:
			`Decks only. Show the learner the next slide: one idea, about 40–100 words, at most one example, diagram (a \`\`\`mermaid fence) or display-math block. The body is Markdown with $…$ / $$…$$ math and > [!note] callouts. Show exactly one slide per turn, then pose at most one check for it with pose_question and end your turn; the learner presses Continue when ready for the next one, so never write slides ahead. A slide over ${SLIDE_LIMITS.words} words of prose, with more than one diagram or display-math block, or with a title over ${SLIDE_LIMITS.title} characters is rejected: split the idea into two steps and show the first. Escape newlines exactly once (\`\\n\`) inside the JSON you write.`,
		parameters: {
			type: "object",
			properties: {
				title: { type: "string", description: "A short formal title naming the idea (a noun phrase, no question)." },
				body: { type: "string", description: "The slide's Markdown." },
			},
			required: ["title", "body"],
			additionalProperties: false,
		},
	},
];

/** The tools a notebook's agent gets: `show_slide` only in decks. */
export function hostToolsFor(format: NotebookFormat): RpcHostToolDefinition[] {
	return format === "deck" ? TOOL_DEFS : TOOL_DEFS.filter((tool) => tool.name !== "show_slide");
}

export interface HostToolTarget {
	readonly editing: boolean;
	/** Whether the running turn wrote prose before its question (later prose is dropped). */
	readonly proseBeforeQuestion: boolean;
	reviseCell(oldText: string, newText: string): { ok: true } | { ok: false; error: string };
	addQuestion(q: Question): Promise<string>;
	addTensorDiagram(diagram: { title: string; source: string; caption?: string }): string;
	/** Deck turns that start without a slide (a prompt or Continue) must show one before any other cell. */
	readonly slideRequired: boolean;
	addSlide(slide: { title: string; body: string }): { ok: true; id: string } | { ok: false; error: string };
	recordFeedback(
		cellId: string,
		verdict: "correct" | "partial" | "incorrect",
		feedback: string,
	): { ok: true } | { ok: false; error: string };
}

export async function runHostTool(
	call: { toolName: string; arguments: unknown },
	target: HostToolTarget,
): Promise<HostToolResult> {
	if (target.editing && ["pose_question", "grade_response", "show_tensor_diagram", "show_slide"].includes(call.toolName)) {
		return { text: "An Ask revision may only revise its existing target cell; creating cells or recording feedback is not allowed.", isError: true };
	}
	if (call.toolName === "revise_cell") {
		const args = (call.arguments ?? {}) as { oldText?: unknown; newText?: unknown };
		if (typeof args.oldText !== "string" || typeof args.newText !== "string") {
			return { text: "Invalid revision: oldText and newText must be strings.", isError: true };
		}
		const result = target.reviseCell(args.oldText, args.newText);
		return result.ok
			? { text: "Revision staged for the existing cell. End your turn without a separate reply to commit it." }
			: { text: result.error, isError: true };
	}
	if (call.toolName === "show_slide") {
		const args = (call.arguments ?? {}) as { title?: unknown; body?: unknown };
		const problems = validateSlide(args);
		if (problems.length > 0) return { text: `Slide not shown: ${problems.join("; ")}. Split the idea into smaller steps and show the first.`, isError: true };
		const result = target.addSlide({ title: String(args.title).trim(), body: String(args.body).trim() });
		if (!result.ok) return { text: result.error, isError: true };
		return { text: `Slide shown as cell ${result.id}; the learner sees it now. Pose at most one check for it with pose_question, then end your turn without writing anything else.` };
	}
	if ((call.toolName === "pose_question" || call.toolName === "show_tensor_diagram") && target.slideRequired) {
		return { text: "This deck turn has no slide yet: call show_slide first, then add the check or diagram to it.", isError: true };
	}
	if (call.toolName === "pose_question") {
		const { question, problems } = validateQuestion(
			(call.arguments ?? {}) as QuestionArgs,
		);
		if (!question || problems.length > 0) {
			return {
				text: `Invalid question: ${problems.join("; ")}`,
				isError: true,
			};
		}
		try {
			const id = await target.addQuestion(question);
			if (!target.proseBeforeQuestion) {
				return { text: `Question posed as cell ${id}; the learner sees it now. You wrote no text before it, so any text you write now is placed above the question: write the teaching or feedback the question follows from (no confirmation that you posted it), then end your turn once any remaining practice-set questions are posed.` };
			}
			return { text: `Question posed as cell ${id}; the learner sees it now. Unless you are posing more questions of a practice set, stop: end your turn without writing anything else — no confirmation that you posted it, no note on what comes next.` };
		} catch (error) {
			return { text: `Question not published: ${error instanceof Error ? error.message : String(error)}. Correct the entire question and try again, or use a short/free question.`, isError: true };
		}
	}
	if (call.toolName === "grade_response") {
		const args = (call.arguments ?? {}) as {
			cellId?: unknown;
			verdict?: unknown;
			feedback?: unknown;
		};
		const result = target.recordFeedback(
			String(args.cellId),
			args.verdict === "partial" || args.verdict === "incorrect" ? args.verdict : "correct",
			String(args.feedback ?? ""),
		);
		if (!result.ok) return { text: result.error, isError: true };
		return { text: "Recorded." };
	}
	if (call.toolName === "show_tensor_diagram") {
		const args = (call.arguments ?? {}) as { title?: unknown; source?: unknown; caption?: unknown };
		if (typeof args.title !== "string" || !args.title.trim() || typeof args.source !== "string") {
			return { text: "Invalid tensor diagram: title and source are required strings", isError: true };
		}
		const { program, errors } = parseTensorDiagram(args.source);
		if (!program) return { text: `Invalid tensor diagram source:\n${errors.join("\n")}`, isError: true };
		const { width, height } = layoutTensorDiagram(program);
		const { maxWidth, maxHeight } = TENSOR_DIAGRAM_LIMITS;
		if (width > maxWidth || height > maxHeight) {
			const cause = [
				width > maxWidth ? `${Math.round(width)} px wide (max ${maxWidth}): too many steps in a row or very long labels` : "",
				height > maxHeight ? `${Math.round(height)} px tall (max ${maxHeight}): too many parallel branches or inputs` : "",
			].filter(Boolean);
			return {
				text: `Tensor diagram too large to read: ${cause.join("; ")}. Split it into several show_tensor_diagram calls (one block or stage each), or merge repeated parallel paths into an axis (e.g. heads as an axis instead of one branch per head).`,
				isError: true,
			};
		}
		const caption = typeof args.caption === "string" && args.caption.trim() ? args.caption : undefined;
		const id = target.addTensorDiagram({ title: args.title.trim(), source: args.source, ...(caption ? { caption } : {}) });
		return { text: `Tensor diagram shown as cell ${id}.` };
	}
	return { text: `Unknown host tool ${call.toolName}`, isError: true };
}

