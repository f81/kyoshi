import { expect, test } from "bun:test";
import { groupSlides, measureSlide, slideStatus, validateSlide } from "../src/shared/deck.ts";
import type { Cell } from "../src/shared/types.ts";

const base = { createdAt: "2026-01-01T00:00:00.000Z" };
const prompt = (id: string, turnId: string, text: string): Cell => ({ ...base, id, turnId, kind: "prompt", text });
const slide = (id: string, turnId: string, title = id): Cell => ({ ...base, id, turnId, kind: "slide", title, body: `About ${title}.` });
const question = (id: string, turnId: string, selected?: number[]): Cell => ({
	...base,
	id,
	turnId,
	kind: "question",
	question: { type: "mcq", prompt: "Pick", options: [{ text: "A", correct: true }, { text: "B", correct: false }], explanation: "A" },
	...(selected ? { response: { type: "mcq", selected, correct: selected.length === 1 && selected[0] === 0, at: base.createdAt } } : {}),
});
const content = (id: string, turnId: string, markdown: string): Cell => ({ ...base, id, turnId, kind: "content", markdown, status: "done" });

test("groupSlides attaches checks and feedback to their slide and prompts to the next slide", () => {
	const cells = [
		prompt("p1", "t1", "teach me"),
		slide("s1", "t1"),
		question("q1", "t1", [1]),
		content("f1", "t2", "Not quite."),
		slide("s2", "t2"),
		question("q2", "t2"),
		prompt("p2", "t3", "how about spam?"),
		slide("s3", "t3"),
	];
	const slides = groupSlides(cells);
	expect(slides.map((s) => [s.slide.id, s.asked?.id, s.cells.map((c) => c.id)])).toEqual([
		["s1", "p1", ["q1", "f1"]],
		["s2", undefined, ["q2"]],
		["s3", "p2", []],
	]);
	expect(slides.map(slideStatus)).toEqual(["incorrect", "open", "plain"]);
	expect(groupSlides([prompt("p", "t", "hi")])).toEqual([]);
});

test("slideStatus reads the latest check once every check is answered", () => {
	const [s] = groupSlides([slide("s", "t"), question("a", "t", [1]), question("b", "t2", [0])]);
	expect(slideStatus(s!)).toBe("correct");
	const free: Cell = { ...base, id: "f", turnId: "t", kind: "question", question: { type: "free", prompt: "Why?", rubric: "r", modelAnswer: "m" }, response: { type: "free", text: "because", at: base.createdAt } };
	expect(slideStatus(groupSlides([slide("s", "t"), free])[0]!)).toBe("pending");
});

test("validateSlide limits prose, diagrams and display math, but not fenced code", () => {
	expect(validateSlide({ title: "Prior", body: "One short idea." })).toEqual([]);
	expect(validateSlide({ title: "", body: "" })).toEqual(["title is required", "body is required"]);
	expect(validateSlide({ title: "x".repeat(61), body: "ok" })[0]).toContain("under 60");
	expect(validateSlide({ title: "Long", body: "word ".repeat(121) })[0]).toContain("121 words");
	const code = "Intro.\n\n```python\n" + "x = 1\n".repeat(80) + "```";
	expect(validateSlide({ title: "Code", body: code })).toEqual([]);
	const diagrams = "```mermaid\ngraph LR; A-->B\n```\n\n```mermaid\ngraph LR; B-->C\n```";
	expect(validateSlide({ title: "Two", body: diagrams })[0]).toContain("2 diagrams");
	const math = "$$\na=b\n$$\n\nThen\n\n$$c=d$$";
	expect(measureSlide(math)).toMatchObject({ displayMath: 2, words: 1 });
	expect(validateSlide({ title: "Math", body: math })[0]).toContain("display-math");
});
