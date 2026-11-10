/**
 * Step 4 fixture: runs one real omp prompt in a temp workspace and writes
 * every stdout frame to test/fixtures/rpc-turn.jsonl (step 4 of KYOSHI_PLAN.md).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OmpProcess, type RpcFrame } from "../../src/server/omp.ts";
import { runHostTool, TOOL_DEFS, type HostToolTarget } from "../../src/server/tools.ts";
import type { Question } from "../../src/shared/cells/question.ts";
import { newId } from "../../src/shared/types.ts";

const TIMEOUT_MS = 180_000;
const TEACHER_WAIT_MS = 300_000;

function isMissingTeacher(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return message.includes("teacher.md");
}

async function waitForTeacher(): Promise<void> {
	const path = new URL("../../omp/prompts/teacher.md", import.meta.url).pathname;
	const deadline = Date.now() + TEACHER_WAIT_MS;
	while (Date.now() < deadline) {
		if (await Bun.file(path).exists()) return;
		await Bun.sleep(5_000);
	}
}

function makeTarget(frames: RpcFrame[]): HostToolTarget {
	const questions = new Map<string, Question>();
	return {
		addQuestion(q: Question): string {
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
		recordFeedback(): { ok: false; error: string } {
			return { ok: false, error: "fixture has no notebook" };
		},
	};
}

async function runOnce(root: string, sessionDir: string): Promise<RpcFrame[]> {
	const frames: RpcFrame[] = [];
	const omp = new OmpProcess({
		root,
		sessionDir,
		teachingMode: "standard",
		hostTools: TOOL_DEFS,
		onFrame: (frame) => frames.push(frame),
	});
	omp.onHostToolCall((call) => runHostTool(call, makeTarget(frames)));
	await omp.start();
	const prompt = omp.prompt(
		"Read notes.md, then teach me Bayes' theorem in one short section with one worked example. " +
			"End with one short-answer practice question via pose_question.",
	);
	const timer = setTimeout(() => omp.abort(), TIMEOUT_MS);
	let outcome: { status: string; error?: string };
	try {
		outcome = await prompt;
	} finally {
		clearTimeout(timer);
	}
	frames.push({ type: "notebook_event", event: "prompt_outcome", ...outcome });
	omp.kill();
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

	if (!(await Bun.file(new URL("../../omp/prompts/teacher.md", import.meta.url).pathname).exists())) {
		console.error("omp/prompts/teacher.md missing; waiting for sibling agent...");
		await waitForTeacher();
	}

	let frames: RpcFrame[] | null = null;
	let lastError: unknown = null;
	for (let attempt = 0; attempt < 3 && frames === null; attempt++) {
		if (attempt > 0) await Bun.sleep(20_000);
		try {
			frames = await runOnce(root, join(root, ".kyoshi", "sessions", "capture"));
		} catch (error) {
			lastError = error;
			if (!isMissingTeacher(error)) throw error;
			console.error(`attempt ${attempt + 1} failed (teacher prompt missing?), retrying...`);
			await waitForTeacher();
		}
	}
	if (frames === null) throw lastError;

	const out = new URL("rpc-turn.jsonl", import.meta.url).pathname;
	writeFileSync(out, frames.map((frame) => JSON.stringify(frame)).join("\n") + "\n");

	const counts = new Map<string, number>();
	for (const frame of frames) counts.set(frame.type, (counts.get(frame.type) ?? 0) + 1);
	console.log(`wrote ${frames.length} frames to test/fixtures/rpc-turn.jsonl`);
	for (const [type, count] of [...counts.entries()].sort()) console.log(`  ${type}: ${count}`);
} finally {
	rmSync(root, { recursive: true, force: true });
}
