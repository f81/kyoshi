import { expect, test } from "bun:test";
import { fuzzyMatch, searchNotebook, wordsOf } from "../web/src/search.ts";

const passage = (text: string) => ({ text, words: wordsOf(text) });

test("a heading outranks the same word in body text", () => {
	const results = searchNotebook("eigen", [{ text: "Eigenvalues" }], [passage("We now compute eigenvalues of A.")], 10);
	expect(results.map((r) => r.type)).toEqual(["heading", "text"]);
});

test("an exact word beats a heading the query only scatters across", () => {
	const results = searchNotebook("graph", [{ text: "Gradient approach handbook" }], [passage("Draw the graph first.")], 10);
	expect(results[0]).toMatchObject({ type: "text", start: 9, end: 14 });
	expect(results[1]?.type).toBe("heading");
});

test("prefix and whole-word matches rank before mid-word subsequences", () => {
	const text = "parsing spare sparse parse";
	const results = searchNotebook("pars", [], [passage(text)], 10);
	expect(results.map((r) => r.type === "text" && text.slice(r.start, r.end))).toEqual(["parse", "parsing", "sparse"]);
});

test("multi-word queries match consecutive words once per occurrence", () => {
	const text = "A linear map. Linear algebra is about linear algebra.";
	const results = searchNotebook("linear alg", [], [passage(text)], 10);
	expect(results.map((r) => r.type === "text" && text.slice(r.start, r.end))).toEqual(["Linear algebra", "linear algebra"]);
});

test("dashes and spaces are interchangeable separators between query words", () => {
	const text = "Compare Breusch–Pagan with Brown-Forsythe.";
	const found = (query: string) => searchNotebook(query, [], [passage(text)], 10).map((r) => r.type === "text" && text.slice(r.start, r.end));
	expect(found("breusch pag")).toEqual(["Breusch–Pagan"]);
	expect(found("brown-fors")).toEqual(["Brown-Forsythe"]);
});

test("matching ignores case and whitespace kind, reports exact positions, and rejects non-subsequences", () => {
	expect(fuzzyMatch("ab c", "xAb\ncd")?.positions).toEqual([1, 2, 3, 4]);
	expect(fuzzyMatch("cab", "abc")).toBeNull();
	expect(searchNotebook("   ", [{ text: "Anything" }], [passage("anything")], 10)).toEqual([]);
});
