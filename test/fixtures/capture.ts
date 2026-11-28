/**
 * Records a real ACP teaching turn as normalized notebook events for replay tests.
 * Run with KYOSHI_AGENT_COMMAND set to the ACP agent to capture, e.g.
 * `KYOSHI_AGENT_COMMAND="opencode acp" bun test/fixtures/capture.ts`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpProcess } from "../../src/server/acp.ts";
import { verifyMcq } from "../../src/server/mcq-verifier.ts";
import type { RpcFrame } from "../../src/server/agent.ts";
import { runHostTool, TOOL_DEFS, type HostToolTarget } from "../../src/server/tools.ts";
import { mcqItems, type Question } from "../../src/shared/cells/question.ts";
import { newId } from "../../src/shared/types.ts";

const TIMEOUT_MS = 180_000;
const COMMAND = process.env.KYOSHI_AGENT_COMMAND?.trim() ?? "";
if (!COMMAND) {
	console.error("Set KYOSHI_AGENT_COMMAND to the ACP agent command to capture.");
	process.exit(1);
}

function makeTarget(frames: RpcFrame[], root: string): HostToolTarget {
	const questions = new Map<string, Question>();
	return {
		editing: false,
		proseBeforeQuestion: true,
		reviseCell(): { ok: false; error: string } {
			return { ok: false, error: "fixture has no edit target" };
		},
		async addQuestion(q: Question): Promise<string> {
			for (const { mcq } of mcqItems(q)) {
				const result = await verifyMcq(mcq, { root, command: COMMAND, signal: AbortSignal.timeout(TIMEOUT_MS) });
				if (!result.ok) throw new Error(result.error);
			}
			const id = newId("c_");
			questions.set(id, q);
			frames.push({
				type: "notebook_event",
				event: "question_added",
				cellId: id,
				question: q,
			});
			return id;
		},
		addTensorDiagram(): string {
			return newId("c_");
		},
		slideRequired: false,
		addSlide(): { ok: true; id: string } {
			return { ok: true, id: newId("c_") };
		},
		recordFeedback(): { ok: false; error: string } {
			return { ok: false, error: "fixture has no notebook" };
		},
	};
}

async function runOnce(root: string, sessionDir: string): Promise<RpcFrame[]> {
	const frames: RpcFrame[] = [];
	const agent = new AcpProcess({
		root,
		sessionDir,
		command: COMMAND,
		teachingMode: "standard",
		hostTools: TOOL_DEFS,
		onFrame: (frame) => frames.push(frame),
	});
	agent.onHostToolCall((call) => runHostTool(call, makeTarget(frames, root)));
	await agent.start();
	const prompt = agent.prompt(
		"Read notes.md, then teach me Bayes' theorem in one short section with one worked example. " +
			"End with one short-answer practice question via pose_question.",
	);
	const timer = setTimeout(() => agent.abort(), TIMEOUT_MS);
	let outcome: { status: string; error?: string };
	try {
		outcome = await prompt;
	} finally {
		clearTimeout(timer);
	}
	frames.push({ type: "notebook_event", event: "prompt_outcome", ...outcome });
	agent.kill();
	return frames;
}

const root = mkdtempSync(join(tmpdir(), "kyoshi-capture-"));
try {
	writeFileSync(
		join(root, "notes.md"),
		[
			"# Notes",
			"",
			"## Bayes' theorem",
			"",
			"$$P(A\\mid B)=\\frac{P(B\\mid A)P(A)}{P(B)}$$",
			"",
			"Worked example: a test for a rare disease (1% prevalence) is 99% sensitive",
			"and 95% specific. A random person tests positive:",
			"",
			"$$P(D\\mid +)=\\frac{0.99\\cdot 0.01}{0.99\\cdot 0.01+0.05\\cdot 0.99}\\approx 0.167$$",
			"",
			"So only about a 17% chance of disease despite the positive test.",
			"",
		].join("\n"),
	);
	mkdirSync(join(root, ".kyoshi", "sessions"), { recursive: true });

	const frames = await runOnce(root, join(root, ".kyoshi", "sessions", "capture"));

	const out = new URL("rpc-turn.jsonl", import.meta.url).pathname;
	writeFileSync(out, frames.map((frame) => JSON.stringify(frame)).join("\n") + "\n");

	const counts = new Map<string, number>();
	for (const frame of frames) counts.set(frame.type, (counts.get(frame.type) ?? 0) + 1);
	console.log(`wrote ${frames.length} frames to test/fixtures/rpc-turn.jsonl`);
	for (const [type, count] of [...counts.entries()].sort()) console.log(`  ${type}: ${count}`);
} finally {
	rmSync(root, { recursive: true, force: true });
}
