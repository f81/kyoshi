/** Link picker references without reserializing Markdown or changing literal code. */
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import { sourceMentionHref, sourceMentions } from "../source-mentions";

type MarkdownNode = {
	type: string;
	position?: { start: { offset?: number }; end: { offset?: number } };
	children?: MarkdownNode[];
};
const literalTypes: Record<string, true> = {
	code: true, inlineCode: true, link: true, linkReference: true,
	image: true, imageReference: true, definition: true, html: true,
	math: true, inlineMath: true,
};
function literalRanges(markdown: string): { start: number; end: number }[] {
	const ranges: { start: number; end: number }[] = [];
	const pending: MarkdownNode[] = [fromMarkdown(markdown, {
		extensions: [gfm(), math({ singleDollarTextMath: true })],
		mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
	})];
	while (pending.length) {
		const node = pending.pop()!;
		if (literalTypes[node.type]) {
			const start = node.position?.start.offset, end = node.position?.end.offset;
			if (start !== undefined && end !== undefined) ranges.push({ start, end });
		} else if (node.children) pending.push(...node.children);
	}
	// Obsidian aliases and inline HTML anchors are not CommonMark containers.
	for (const match of markdown.matchAll(/!?\[\[[^\r\n]*?\]\]|<(a|code|pre|script|style|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>/gi)) {
		ranges.push({ start: match.index, end: match.index + match[0].length });
	}
	return ranges;
}

/** Only source ranges change: CommonMark owns nesting, fences and indentation.
 * A construct beginning INSIDE a quoted filename belongs to that filename,
 * not to Markdown (e.g. the dollar pair in @"price $5$.md"). */
export function linkSourceMentions(markdown: string): string {
	const mentions = sourceMentions(markdown);
	if (!mentions.length) return markdown;
	const ranges = literalRanges(markdown);
	let result = "";
	let offset = 0;
	for (const mention of mentions) {
		if (ranges.some((range) => range.start <= mention.start && range.end > mention.start)) continue;
		const label = markdown.slice(mention.start, mention.end).replace(/[\\`*_[\]<&~|$!]/g, "\\$&");
		result += markdown.slice(offset, mention.start) + `[${label}](<${sourceMentionHref(mention.path)}>)`;
		offset = mention.end;
	}
	return result + markdown.slice(offset);
}

function escaped(markdown: string, index: number): boolean {
	let slashes = 0;
	while (index > 0 && markdown[--index] === "\\") slashes++;
	return slashes % 2 === 1;
}

/** Agents sometimes emit local destinations with bare spaces. Repair them
 * before parsing, once for every Markdown surface; leave literal examples,
 * ordinary URLs, valid links and unfinished streaming destinations alone. */
export function normalizeSourceCitations(markdown: string): string {
	if (!markdown.includes("](/source/")) return markdown;
	const ranges = literalRanges(markdown);
	let result = "", offset = 0;
	for (const match of markdown.matchAll(/\]\(\/source\//g)) {
		if (match.index < offset || escaped(markdown, match.index)) continue;
		let label = match.index - 1, depth = 0;
		for (; label >= 0; label--) {
			const char = markdown[label];
			if (char === "\n" || char === "\r") break;
			if (escaped(markdown, label)) continue;
			if (char === "]") depth++;
			if (char === "[" && depth-- === 0) break;
		}
		if (label < 0 || markdown[label] !== "[" || escaped(markdown, label) || markdown[label - 1] === "!") continue;
		if (ranges.some((range) => range.start <= label && range.end > label)) continue;
		const start = match.index + 2;
		let end = start;
		depth = 0;
		for (; end < markdown.length; end++) {
			const char = markdown[end];
			if (char === "\n" || char === "\r") break;
			if (escaped(markdown, end)) continue;
			if (char === "(") depth++;
			if (char === ")" && depth-- === 0) break;
		}
		if (markdown[end] !== ")") continue;
		const raw = markdown.slice(start, end);
		// Keep optional quoted Markdown titles outside the destination.
		const title = raw.match(/[ \t]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')[ \t]*$/);
		const destination = (title ? raw.slice(0, title.index) : raw).trimEnd();
		if (!/[ \t]/.test(destination)) continue;
		const url = destination.replace(/[ \t<>]/g, (char) => encodeURIComponent(char));
		result += markdown.slice(offset, start) + `<${url}>` + (title?.[0] ?? "");
		offset = end;
	}
	return result + markdown.slice(offset);
}

/** Literal # and ? in filenames are encoded; unencoded fragments remain citations. */
export function sourceHrefPath(href: string | undefined): string | null {
	if (!href?.startsWith("/source/")) return null;
	const rest = href.slice("/source/".length);
	if (!rest || rest.includes("#") || rest.includes("?")) return null;
	try {
		return decodeURIComponent(rest);
	} catch {
		return null;
	}
}
