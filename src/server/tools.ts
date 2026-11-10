/** Host tool definitions and dispatch (step 6 of KYOSHI_PLAN.md). */
import { validateQuestion, type QuestionArgs } from "../shared/grading/index.ts";
import type { Question } from "../shared/cells/question.ts";
import type { HostToolResult, RpcHostToolDefinition } from "./omp.ts";

const POSE_QUESTION_PARAMETERS = {
	type: "object",
	properties: {
		type: { type: "string", enum: ["mcq", "short", "free"], description: "Question type." },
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
			description: "mcq only: the answer options.",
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
			description: "short only: numeric tolerance.",
		},
		log: {
			type: "string",
			enum: ["e", "2", "10"],
			description: "short only: logarithm base for log() in keys.",
		},
		explanation: { type: "string", description: "mcq/short: shown after answering." },
		rubric: { type: "string", description: "free only: grading rubric." },
		modelAnswer: { type: "string", description: "free only: model answer." },
	},
	required: ["type", "prompt"],
} as const;

export const TOOL_DEFS: RpcHostToolDefinition[] = [
	{
		name: "pose_question",
		label: "Pose question",
		description:
			"Add a practice question cell to the notebook. The learner answers it in the UI; answers arrive in a later [kyoshi] message. Pose 1-5 questions per set, then end your turn.",
		parameters: POSE_QUESTION_PARAMETERS,
	},
	{
		name: "grade_response",
		label: "Grade response",
		description:
			"Record verdict and feedback for a free-response question the learner answered.",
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
];

export interface HostToolTarget {
	addQuestion(q: Question): string;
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
		const id = target.addQuestion(question);
		return { text: `Question posed as cell ${id}.` };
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
	return { text: `Unknown host tool ${call.toolName}`, isError: true };
}

