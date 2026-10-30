import { describe, expect, test } from "bun:test";
import { TOOL_DEFS } from "../src/server/tools.ts";

describe("examiner agent schema", () => {
	test("frontmatter output schema matches the pose_question parameters", async () => {
		const text = await Bun.file("omp/agents/examiner.md").text();
		const lines = text.split("\n");
		const first = lines.indexOf("---");
		const second = lines.indexOf("---", first + 1);
		expect(first).toBe(0);
		expect(second).toBeGreaterThan(0);

		const outputLine = lines.slice(first + 1, second).find((l) => l.startsWith("output: "));
		expect(outputLine).toBeDefined();
		const schema = JSON.parse(outputLine!.slice("output: ".length));

		expect(schema).toEqual({
			type: "object",
			properties: { questions: { type: "array", items: TOOL_DEFS[0].parameters } },
			required: ["questions"],
		});
	});
});
