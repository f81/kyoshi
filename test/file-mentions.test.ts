import { expect, test } from "bun:test";
import { fileMentionAt, insertFileMention, matchingFiles, mentionTargets } from "../web/src/file-mentions.ts";

test("mentions only open at a standalone @ and a collapsed caret", () => {
	for (const text of ["student@example.com", '@"notes/Week 1.pdf" ', "text without mention", "@notes\nnext line"]) {
		expect(fileMentionAt(text, text.length)).toBeNull();
	}
	expect(fileMentionAt("@notes", 1, 6)).toBeNull();
	expect(fileMentionAt("teach @Week 1", 13)).toEqual({ start: 6, end: 13, query: "Week 1" });
	expect(fileMentionAt("@", 1)).toEqual({ start: 0, end: 1, query: "" });
});

test("completing mid-prompt preserves surrounding prose and replaces the unfinished token", () => {
	const text = "Compare @notess with last week";
	const mention = fileMentionAt(text, 12)!;
	const next = insertFileMention(text, mention, "lectures/Week 1.pdf");
	expect(next.text).toBe('Compare @"lectures/Week 1.pdf" with last week');
	expect(next.text.slice(next.caret)).toBe("with last week");
	expect(fileMentionAt(next.text, next.caret)).toBeNull();
});

test("multiple references preserve exact filenames including quotes and backslashes", () => {
	const first = insertFileMention("Read @", fileMentionAt("Read @", 6)!, 'notes/a "quote" \\ b.md');
	expect(JSON.parse(first.text.slice(6).trim())).toBe('notes/a "quote" \\ b.md');
	const text = first.text + "and @second";
	const next = insertFileMention(text, fileMentionAt(text, text.length)!, "second.pdf");
	expect(next.text).toBe(first.text + 'and @"second.pdf" ');
	expect(next.caret).toBe(next.text.length);
});

test("search ranks filenames before directory matches and distinguishes duplicate names", () => {
	const files = ["notes/archive.pdf", "week2/notes.pdf", "week1/Notes.pdf", "slides/Linear Algebra.pdf"].map((path) => ({ path, size: 1, modified: 0 }));
	expect(matchingFiles(files, "NOTES").map((f) => f.path)).toEqual(["week1/Notes.pdf", "week2/notes.pdf", "notes/archive.pdf"]);
	expect(matchingFiles(files, "slides algebra").map((f) => f.path)).toEqual(["slides/Linear Algebra.pdf"]);
	expect(matchingFiles(files, "lnralg").map((f) => f.path)).toEqual(["slides/Linear Algebra.pdf"]);
	expect(matchingFiles(files, "no-such-file")).toEqual([]);
});

test("folders holding listed files are mention targets and insert with a trailing slash", () => {
	const files = ["lectures/week 1/notes.pdf", "lectures/week 1/slides.pdf", "syllabus.pdf"].map((path) => ({ path, size: 1, modified: 0 }));
	const targets = mentionTargets(files);
	expect(targets.filter((t) => t.folder).map((t) => t.path)).toEqual(["lectures", "lectures/week 1"]);
	expect(matchingFiles(targets, "week").map((t) => t.path)).toEqual(["lectures/week 1", "lectures/week 1/notes.pdf", "lectures/week 1/slides.pdf"]);
	expect(insertFileMention("Read @wee", fileMentionAt("Read @wee", 9)!, "lectures/week 1/").text).toBe('Read @"lectures/week 1/" ');
});
