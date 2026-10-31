import { expect, test } from "bun:test";
import { frontmatter, makeSourceIndex, resolveTarget, selectEmbed } from "../web/src/md/obsidian";

const index = makeSourceIndex(["notes/Current.md", "notes/Other.md", "archive/Unique.md", "a/Duplicate.md", "b/Duplicate.md", "notes/picture.svg"], false);

test("note links resolve relative paths, vault paths, and unique basenames without guessing duplicates", () => {
	expect(resolveTarget("Other#Section", "notes/Current.md", index, true)).toEqual({ path: "notes/Other.md", fragment: "Section" });
	expect(resolveTarget("archive/Unique", "notes/Current.md", index, true)).toEqual({ path: "archive/Unique.md", fragment: undefined });
	expect(resolveTarget("Unique#^block", "notes/Current.md", index, true)).toEqual({ path: "archive/Unique.md", fragment: "^block" });
	expect(resolveTarget("Duplicate", "notes/Current.md", index, true)).toHaveProperty("error");
	expect(resolveTarget("Unique", "notes/Current.md", makeSourceIndex(["archive/Unique.md"], true), true)).toHaveProperty("error");
});

test("existing source citations remain vault-rooted and unsafe paths cannot become local links", () => {
	expect(resolveTarget("/source/notes%2FOther.md#L2-L4", "notes/Current.md", index, false)).toEqual({ path: "notes/Other.md", fragment: "L2-L4" });
	for (const target of ["../../outside.md", "javascript:alert(1)", "//example.com/note", "notes\\Other.md"]) {
		expect(resolveTarget(target, "notes/Current.md", index, true)).toHaveProperty("error");
	}
});

test("heading embeds stop at the next peer heading while retaining referenced definitions", () => {
	const selected = selectEmbed("# Note\n\n## Included\n\n[Reference][ref]\n\n### Nested\n\nNested content.\n\n## Excluded\n\nOutside content.\n\n[ref]: https://example.com\n", "Included");
	expect(selected.error).toBeUndefined();
	expect(selected.text).toContain("Nested content.");
	expect(selected.text).toContain("[ref]: https://example.com");
	expect(selected.text).not.toContain("Outside content.");
});

test("block embeds select the referenced paragraph and do not match code examples", () => {
	const text = "First paragraph. ^first\n\nSecond paragraph. ^second\n\n```txt\nExample ^fake\n```\n";
	const selected = selectEmbed(text, "^second");
	expect(selected.error).toBeUndefined();
	expect(selected.text).toContain("Second paragraph.");
	expect(selected.text).not.toContain("First paragraph.");
	expect(selectEmbed(text, "^fake")).toHaveProperty("error");
});

test("frontmatter is displayed separately and invalid YAML is reported without losing the body", () => {
	expect(frontmatter("---\ntags: [one, two]\n---\n# Note")).toEqual({ body: "# Note", properties: { tags: ["one", "two"] } });
	const invalid = frontmatter("---\ntitle: first\ntitle: second\n---\nReadable body");
	expect(invalid.error).toContain("Invalid frontmatter");
	expect(invalid.body).toBe("Readable body");
});
