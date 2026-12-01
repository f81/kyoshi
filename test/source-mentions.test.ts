import { expect, test } from "bun:test";
import { mentionName, sourceMentionHref, sourceMentions } from "../web/src/source-mentions.ts";

test("completed references retain exact offsets and decode picker JSON filenames", () => {
	const paths = ["project2/submitted.sas", 'notes/a "quote" \\ b # 50%.md', "notes/[draft] *题目*.md", "notes/😀.md"];
	const references = paths.map((path) => `@${JSON.stringify(path)}`);
	const text = `Read (${references[0]}), then ${references.slice(1).join(" and ")}.`;
	const found = sourceMentions(text);
	expect(found.map((mention) => mention.path)).toEqual(paths);
	expect(found.map((mention) => text.slice(mention.start, mention.end))).toEqual(references);
	expect(sourceMentions('@"notes/\\u0041.md"')[0]?.path).toBe("notes/A.md");
});

test("partial, malformed, non-standalone and inaccessible paths stay literal", () => {
	for (const text of [
		'@"project2/submitted.sas', '@"bad\\q.md"', '@""', 'email@"notes.md"', '\\@"notes.md"',
		'@"/etc/passwd"', '@"../secret.md"', '@"notes/../secret.md"', '@".kyoshi/config.json"',
		'@"notes/.private/data.md"', '@"C:\\\\notes.md"', '@"line\\nfeed.md"', '@"\\ud800.md"', '@"/"', '@"notes//"', '@".git/"',
	]) expect(sourceMentions(text)).toEqual([]);
	expect(sourceMentions('Ignore @"bad\\q.md", open @"notes/good.md".').map((m) => m.path)).toEqual(["notes/good.md"]);
});

test("a trailing slash references a folder, labelled by its own name", () => {
	const [folder] = sourceMentions('Summarize @"lectures/week 1/" please');
	expect(folder?.path).toBe("lectures/week 1/");
	expect(mentionName(folder!.path)).toBe("week 1");
	expect(mentionName("notes/a.md")).toBe("a.md");
});

test("source links encode literal URL punctuation rather than navigating fragments or queries", () => {
	expect(sourceMentionHref('notes/Week 1 #50%?.md')).toBe('/source/notes%2FWeek%201%20%2350%25%3F.md');
});
