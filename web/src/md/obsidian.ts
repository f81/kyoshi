import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import { parseDocument } from "yaml";
import type { Root } from "mdast";

const parseOptions = { extensions: [gfm(), math()], mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()] };

/** The preview owns these transforms; notebook Markdown stays unchanged. */
interface Node {
	type: string;
	value?: string;
	url?: string;
	alt?: string;
	depth?: number;
	identifier?: string;
	children?: Node[];
	data?: { hName?: string; hProperties?: Record<string, unknown> };
	position?: { start: { offset?: number }; end: { offset?: number } };
}

export interface SourceIndex {
	paths: Set<string>;
	basenames: Map<string, string[]>;
	truncated: boolean;
}

export function makeSourceIndex(paths: string[], truncated: boolean): SourceIndex {
	const index: SourceIndex = { paths: new Set(paths), basenames: new Map(), truncated };
	for (const path of paths) {
		const name = path.slice(path.lastIndexOf("/") + 1).toLocaleLowerCase();
		const matches = index.basenames.get(name) ?? [];
		matches.push(path);
		index.basenames.set(name, matches);
	}
	return index;
}

export function decodeTarget(value: string): string {
	try { return decodeURIComponent(value); } catch { return value; }
}

export function headingAnchor(value: string): string {
	return decodeTarget(value).normalize("NFC").trim().toLocaleLowerCase()
		.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => alias ?? target)
		.replace(/[*_`~=$]/g, "").replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s+/g, "-");
}

function normalizePath(path: string): string | null {
	const parts: string[] = [];
	for (const part of path.split("/")) {
		if (!part || part === ".") continue;
		if (part === "..") {
			if (!parts.length) return null;
			parts.pop();
		} else parts.push(part);
	}
	return parts.join("/");
}

export function externalUrl(target: string, image = false): string | null {
	if (/^https?:\/\//i.test(target)) return target;
	if (!image && /^(?:mailto:|tel:)/i.test(target)) return target;
	return null;
}

export type ResolvedTarget = { path: string; fragment?: string } | { error: string };

export function resolveTarget(target: string, currentPath: string, index: SourceIndex | null, wiki: boolean): ResolvedTarget {
	const hash = target.indexOf("#");
	const encodedPath = hash < 0 ? target : target.slice(0, hash);
	const rawPath = decodeTarget(encodedPath.startsWith("/source/") ? "/" + encodedPath.slice("/source/".length) : encodedPath);
	const fragment = hash < 0 ? undefined : decodeTarget(target.slice(hash + 1));
	if (!rawPath) return { path: currentPath, fragment };
	if (/[\u0000-\u001f\\]/.test(rawPath) || /^[a-z][a-z\d+.-]*:/i.test(rawPath) || rawPath.startsWith("//")) {
		return { error: "This link protocol or path is not supported in the reader." };
	}
	const directory = currentPath.slice(0, currentPath.lastIndexOf("/") + 1);
	const relative = normalizePath(rawPath.startsWith("/") ? rawPath.slice(1) : directory + rawPath);
	const root = normalizePath(rawPath.replace(/^\//, ""));
	if (relative === null || (wiki && root === null && !rawPath.startsWith("."))) return { error: "Link escapes the workspace vault." };
	const extensionless = !/\.[^/]+$/.test(rawPath);
	const candidates = (path: string) => extensionless ? [path + ".md", path + ".markdown", path] : [path];
	const choices = [...candidates(relative), ...(wiki && root !== null && !rawPath.startsWith(".") ? candidates(root) : [])];
	if (index) {
		for (const path of choices) if (index.paths.has(path)) return { path, fragment };
		if (wiki && !rawPath.includes("/")) {
			const names = candidates(rawPath).map((name) => name.toLocaleLowerCase());
			const matches = [...new Set(names.flatMap((name) => index.basenames.get(name) ?? []))];
			if (matches.length === 1 && !index.truncated) return { path: matches[0], fragment };
			if (matches.length > 1) return { error: `Ambiguous note name: ${rawPath}. Use its vault path.` };
		}
		return { error: index.truncated ? `The source list is truncated; ${rawPath} could not be resolved safely.` : `Source not found: ${rawPath}` };
	}
	if (!wiki && !extensionless) return { path: relative, fragment };
	return { error: "The vault source index is not available yet." };
}

export function frontmatter(text: string): { body: string; properties?: Record<string, unknown>; error?: string } {
	const match = /^(?:\uFEFF)?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
	if (!match) return { body: text };
	const body = text.slice(match[0].length);
	try {
		const document = parseDocument(match[1] ?? "", { uniqueKeys: true });
		if (document.errors.length) throw new Error(document.errors[0].message);
		const value: unknown = document.toJS({ maxAliasCount: 50 });
		if (value === null) return { body, properties: {} };
		if (typeof value !== "object" || Array.isArray(value)) throw new Error("Properties must be a YAML mapping.");
		return { body, properties: value as Record<string, unknown> };
	} catch (error) {
		return { body, error: `Invalid frontmatter: ${error instanceof Error ? error.message : String(error)}` };
	}
}

function plainText(node: Node): string {
	return node.value ?? node.children?.map(plainText).join("") ?? "";
}

function custom(name: string, properties: Record<string, unknown>, children: Node[] = []): Node {
	return { type: "paragraph", children, data: { hName: `obsidian-${name}`, hProperties: properties } };
}

function text(value: string): Node { return { type: "text", value }; }

function marker(node: Node): string | undefined {
	if (node.type === "code" || node.type === "inlineCode" || node.type === "math" || node.type === "inlineMath") return;
	const last = node.children?.at(-1);
	return last?.type === "text" ? /(?:^|\s)\^([\w-]+)\s*$/.exec(last.value ?? "")?.[1] : undefined;
}

function stripMarker(node: Node): void {
	const last = node.children?.at(-1);
	if (last?.type === "text") last.value = (last.value ?? "").replace(/(?:^|\s)\^[\w-]+\s*$/, "");
}

function stripComments(tree: Node, boundaries?: Map<number, boolean>): void {
	let inComment = false;
	function visit(node: Node) {
		if (node.position?.start.offset !== undefined) boundaries?.set(node.position.start.offset, inComment);
		if (node.type === "text") {
			const pieces = (node.value ?? "").split("%%");
			let value = "";
			for (let i = 0; i < pieces.length; i++) {
				if (!inComment) value += pieces[i];
				if (i < pieces.length - 1) inComment = !inComment;
			}
			node.value = value;
		} else if (["code", "inlineCode", "math", "inlineMath", "html"].includes(node.type)) {
			if (inComment) { node.type = "text"; node.value = ""; delete node.children; }
		} else node.children?.forEach(visit);
		if (node.position?.end.offset !== undefined) boundaries?.set(node.position.end.offset, inComment);
	}
	visit(tree);
}

/** Select source ranges rather than serializing an AST, preserving fence/math syntax. */
export function selectEmbed(text: string, fragment?: string): { text: string; error?: string } {
	const body = frontmatter(text).body;
	if (!fragment) return { text };
	const tree = fromMarkdown(body, parseOptions) as unknown as Node;
	const boundaries = new Map<number, boolean>();
	stripComments(tree, boundaries);
	const nodes = tree.children ?? [];
	const definitions = nodes.filter((node) => node.type === "definition" || node.type === "footnoteDefinition");
	function visibleRange(start: number, end: number): string {
		// A heading/block may begin or end in a comment opened outside its range.
		const prefix = boundaries.get(start) ? "%%\n" : "";
		const suffix = boundaries.get(end) ? "\n%%" : "";
		return prefix + body.slice(start, end) + suffix;
	}
	function range(start: number, end: number): { text: string } {
		const references = definitions.filter((node) => (node.position?.start.offset ?? 0) < start || (node.position?.start.offset ?? 0) >= end)
			.map((node) => visibleRange(node.position?.start.offset ?? 0, node.position?.end.offset ?? body.length));
		return { text: visibleRange(start, end) + (references.length ? `\n\n${references.join("\n\n")}` : "") };
	}
	const key = decodeTarget(fragment);
	if (!key.startsWith("^")) {
		const seen = new Map<string, number>();
		const start = nodes.findIndex((node) => {
			if (node.type !== "heading") return false;
			const anchor = headingAnchor(plainText(node));
			const count = seen.get(anchor) ?? 0;
			seen.set(anchor, count + 1);
			return (count ? `${anchor}-${count}` : anchor) === headingAnchor(key);
		});
		if (start >= 0) {
			let end = start + 1;
			while (end < nodes.length && !(nodes[end].type === "heading" && nodes[end].depth! <= nodes[start].depth!)) end++;
			return range(nodes[start].position?.start.offset ?? 0, nodes[end]?.position?.start.offset ?? body.length);
		}
	} else {
		let found: { start: number; end: number } | undefined;
		function find(parent: Node) {
			parent.children?.forEach((node, i, siblings) => {
				if (found) return;
				if (marker(node) === key.slice(1)) {
					const selected = plainText(node).trim() === key && i > 0 ? siblings[i - 1] : node;
					found = { start: selected.position?.start.offset ?? 0, end: node.position?.end.offset ?? body.length };
				} else if (node.type !== "code" && node.type !== "inlineCode") find(node);
			});
		}
		find(tree);
		if (found) return range(found.start, found.end);
	}
	return { text: "", error: `Embedded ${key.startsWith("^") ? "block" : "heading"} not found: ${key}` };
}

/** Runs after GFM so named footnotes, tables and task lists retain their defaults. */
export function remarkObsidian() {
	return (root: Root) => {
		const tree = root as unknown as Node;
		stripComments(tree);
		const footnotes: Node[] = [];
		const headings = new Map<string, number>();
		function formattedFootnotes(children: Node[]): Node[] {
			if (!children.some((child) => child.type === "text" && child.value?.includes("^["))) return children;
			const result: Node[] = [];
			let active: Node[] | null = null;
			let depth = 0;
			for (const child of children) {
				if (child.type !== "text") { (active ?? result).push(child); continue; }
				const value = child.value ?? "";
				let cursor = 0;
				for (const match of value.matchAll(/\^\[|[\[\]]/g)) {
					(active ?? result).push(text(value.slice(cursor, match.index)));
					if (!active && match[0] === "^[") {
						active = [];
						depth = 1;
					} else if (active && match[0] === "]" && --depth === 0) {
						const identifier = `obsidian-inline-${footnotes.length + 1}`;
						footnotes.push({ type: "footnoteDefinition", identifier, children: [{ type: "paragraph", children: active }] });
						result.push({ type: "footnoteReference", identifier });
						active = null;
					} else {
						if (active && match[0].endsWith("[")) depth++;
						(active ?? result).push(text(match[0]));
					}
					cursor = match.index! + match[0].length;
				}
				(active ?? result).push(text(value.slice(cursor)));
			}
			if (active) result.push(text("^["), ...active);
			return result;
		}
		function transform(node: Node) {
			if (["code", "inlineCode", "math", "inlineMath", "html"].includes(node.type)) return;
			if (node.type === "heading") {
				const anchor = headingAnchor(plainText(node));
				const count = headings.get(anchor) ?? 0;
				headings.set(anchor, count + 1);
				node.data = { hName: "obsidian-heading", hProperties: { anchor: count ? `${anchor}-${count}` : anchor, level: node.depth } };
			}
			if (node.type === "link" || node.type === "image") {
				const image = node.type === "image";
				node.data = { hName: image ? "obsidian-image" : "obsidian-link", hProperties: { target: node.url ?? "", alt: node.alt ?? "", wiki: "false" } };
			}
			if (node.type === "blockquote") {
				const paragraph = node.children?.[0];
				const lead = paragraph?.type === "paragraph" ? paragraph.children?.[0] : undefined;
				const match = lead?.type === "text" ? /^\[!([\w-]+)\]([+-])?[ \t]*([^\n]*)(?:\n|$)/.exec(lead.value ?? "") : null;
				if (match && lead) {
					lead.value = (lead.value ?? "").slice(match[0].length);
					// Preserve formatted custom titles, which GFM represents as siblings.
					const title: Node[] = [text(match[3])];
					if (!match[0].endsWith("\n") && paragraph?.children) {
						while (paragraph.children.length > 1) {
							const next = paragraph.children[1];
							if (next.type === "break") { paragraph.children.splice(1, 1); break; }
							if (next.type === "text" && (next.value ?? "").includes("\n")) {
								const newline = next.value!.indexOf("\n");
								title.push(text(next.value!.slice(0, newline)));
								next.value = next.value!.slice(newline + 1);
								break;
							}
							title.push(...paragraph.children.splice(1, 1));
						}
					}
					node.data = { hName: "obsidian-callout", hProperties: { kind: match[1].toLowerCase(), fold: match[2] ?? "" } };
					node.children!.unshift(custom("callout-title", {}, title.some((part) => plainText(part).trim()) ? title : [text(match[1].replace(/-/g, " "))]));
				}
			}
			if (!node.children) return;
			const result: Node[] = [];
			let highlight: Node[] | null = null;
			const push = (child: Node) => (highlight ?? result).push(child);
			for (let i = 0; i < node.children.length; i++) {
				const child = node.children[i];
				const block = marker(child);
				if (block) {
					stripMarker(child);
					const anchor = custom("anchor", { anchor: `^${block}` });
					if (!plainText(child).trim() && result.length) {
						const previous = result.at(-1)!;
						if (previous.children) previous.children.push(anchor);
						else result.push(anchor);
					} else child.children?.push(anchor);
				}
				if (child.type !== "text" || node.type === "link" || node.type === "image") { transform(child); push(child); continue; }
				const value = child.value ?? "";
				const tokens = /!?\[\[([^\]\n]+)\]\]|\^\[([^\]\n]+)\]|==|(^|[\s(])#([\p{L}\p{N}_/-]+)/gu;
				let cursor = 0;
				for (const match of value.matchAll(tokens)) {
					push(text(value.slice(cursor, match.index)));
					if (match[0] === "==") {
						if (highlight) { result.push(custom("highlight", {}, highlight)); highlight = null; } else highlight = [];
					} else if (match[1] !== undefined) {
						const [target, ...aliases] = match[1].replace(/\\\|/g, "|").split("|");
						const embed = match[0].startsWith("!");
						push(custom(embed ? "embed" : "link", { target, wiki: "true", alt: aliases.join("|") }, [text(aliases.join("|") || target)]));
					} else if (match[2] !== undefined) {
						const identifier = `obsidian-inline-${footnotes.length + 1}`;
						const inline = fromMarkdown(match[2], parseOptions) as unknown as Node;
						footnotes.push({ type: "footnoteDefinition", identifier, children: [{ type: "paragraph", children: inline.children?.[0]?.children ?? [text(match[2])] }] });
						push({ type: "footnoteReference", identifier });
					} else {
						push(text(match[3]));
						const tag = match[4];
						push(/[^\d/]/.test(tag) ? custom("tag", { tag }, [text(`#${tag}`)]) : text(`#${tag}`));
					}
					cursor = match.index! + match[0].length;
				}
				push(text(value.slice(cursor)));
			}
			if (highlight) result.push(text("=="), ...highlight);
			node.children = formattedFootnotes(result);
			if (node.type === "paragraph" && !node.data && result.some((child) => child.data?.hName === "obsidian-embed")) node.data = { hName: "obsidian-paragraph" };
		}
		transform(tree);
		tree.children!.push(...footnotes);
	};
}
