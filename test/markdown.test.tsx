import { expect, test } from "bun:test";
import { fromMarkdown } from "mdast-util-from-markdown";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "../web/src/md/Markdown";
import { linkSourceMentions, normalizeSourceCitations } from "../web/src/md/mentions";

const render = (source: string) => renderToStaticMarkup(<Markdown mode="static">{source}</Markdown>);

interface AstNode {
	type: string;
	url?: string;
	value?: string;
	children?: AstNode[];
}

/** Inspect rendered link destinations without depending on component styling. */
const mentionLinks = (source: string) => {
	const tree = fromMarkdown(linkSourceMentions(source)) as unknown as AstNode;
	const urls: string[] = [];
	const visit = (node: AstNode) => {
		if (node.type === "link" && node.url) urls.push(node.url);
		node.children?.forEach(visit);
	};
	visit(tree);
	return urls;
};

test("titled callouts preserve their title and mathematical body without leaking the marker", () => {
	const html = render(
		"> [!warning] Threshold rule\n> Use $\\alpha_{\\mathrm{enter}} \\le \\alpha_{\\mathrm{remove}}$.\n>\n> Entry **0.20**, removal **0.15**.",
	);
	expect(html).toContain('data-alert-kind="warning"');
	expect(html).toContain('class="md-callout-title">Threshold rule</div>');
	expect(html).toContain('class="katex"');
	expect(html).toContain("0.20");
	expect(html).not.toContain("[!warning]");
});

test("callout titles retain inline formatting and stop before the body", () => {
	const html = render("> [!definition] Meaning of $\\beta_j$ and **slope**\n> Body starts here.");
	expect(html).toContain('data-alert-kind="definition"');
	const title = html.match(/class="md-callout-title">([\s\S]*?)<\/div>/)?.[1];
	expect(title).toContain('class="katex"');
	expect(title).toContain("slope");
	expect(title).not.toContain("Body starts here.");
	expect(html).toMatch(/<p[^>]*>\s*Body starts here\.<\/p>/);
	expect(html).not.toContain("[!definition]");
});

test("untitled callouts keep their first body line and ordinary quotes stay quotes", () => {
	const html = render("> [!tip]\n> First body line.\n> Second body line.");
	expect(html).toContain('data-alert-kind="tip"');
	expect(html).toContain("First body line.");
	expect(html).toContain("Second body line.");
	expect(html).not.toContain("md-callout-title");
	expect(html).not.toContain("[!tip]");
	const quote = render("> Plain **quote**.");
	expect(quote).toContain("<blockquote");
	expect(quote).toContain("Plain ");
	expect(quote).toContain("quote");
	expect(quote).not.toContain("md-callout");
});

test("complete picker references become filename chips linking the full path", () => {
	const html = render('Open @"project2/submitted.sas" now.');
	expect(html).toContain('class="source-mention-link mention-chip"');
	expect(html).toContain('href="/source/project2%2Fsubmitted.sas"');
	expect(html).toContain('title="Preview project2/submitted.sas"');
	expect(html).toContain('<span class="mention-chip-name">submitted.sas</span>');
	expect(html).not.toContain("@&quot;");
});

test("incomplete or malformed references stay plain while streaming", () => {
	const partial = render('Open @"project2/submit');
	expect(partial).not.toContain("source-mention-link");
	expect(partial).toContain("project2/submit");
	const malformed = render('Open @"bad\\q.md"');
	expect(malformed).not.toContain("source-mention-link");
});

test("references keep JSON and Markdown-significant filename characters", () => {
	const html = render('Read @"notes/[draft] *题目*.md" next.');
	expect(html).toContain('href="/source/notes%2F%5Bdraft%5D%20*%E9%A2%98%E7%9B%AE*.md"');
	expect(html).toContain("notes/[draft] *题目*.md");
	expect(html).not.toContain("<em>");
});

test("an existing link keeps its destination and never nests anchors", () => {
	const html = render('[see @"project2/submitted.sas"](/docs/readme.md)');
	expect(html).toContain('href="/docs/readme.md"');
	expect(html).not.toContain("source-mention-link");
	expect(html.match(/<a /g)?.length).toBe(1);
});

test("headings, tables and callout bodies link references", () => {
	const heading = render('## Read @"project2/submitted.sas"');
	expect(heading).toContain("<h2");
	expect(heading).toContain("source-mention-link");
	const table = render('| File |\n| --- |\n| @"project2/submitted.sas" |');
	expect(table).toContain("<table");
	expect(table).toContain("source-mention-link");
	const callout = render('> [!note] Sources\n> See @"project2/submitted.sas".');
	expect(callout).toContain('data-alert-kind="note"');
	expect(callout).toContain("source-mention-link");
	expect(callout).not.toContain("[!note]");
});

test("inline code keeps its text and gains a clickable reference", () => {
	const html = render('Run `%include @"project2/submitted.sas";` first.');
	expect(html).toContain('data-streamdown="inline-code"');
	expect(html).toContain('href="/source/project2%2Fsubmitted.sas"');
	expect(html).toContain("%include ");
});

test("fenced and inline code are not rewritten at the AST level", () => {
	expect(mentionLinks('```sas\n%include @"project2/submitted.sas";\n```')).toEqual([]);
	expect(mentionLinks('`@"project2/submitted.sas"`')).toEqual([]);
	expect(mentionLinks('Open @"project2/submitted.sas" now.')).toEqual(["/source/project2%2Fsubmitted.sas"]);
});

test("literal blocks, multiline code, wiki aliases and existing math keep their exact source", () => {
	const ref = '@"notes/[draft] *x* $5$.md"';
	for (const source of [
		`    ${ref}\n`, `> ~~~text\n> ${ref}\n> ~~~`,
		`\`first\n${ref}\nlast\``, `[[overview|${ref}]]`,
		`[${ref}](https://example.com)`, `$\\text{${ref}}$`,
		`<a href="https://example.com">${ref}</a>`,
	]) expect(linkSourceMentions(source)).toBe(source);
});

test("JSON escapes and literal math punctuation in filenames survive Markdown", () => {
	const path = 'notes/[draft] *题目* "quoted" #50% $5$ (v2).md';
	const reference = `@${JSON.stringify(path)}`;
	expect(mentionLinks(`Read ${reference}.`)).toEqual([`/source/${encodeURIComponent(path)}`]);
	const html = render(`Read ${reference}.`);
	expect(html).not.toContain('class="katex"');
	expect(html).not.toContain("<em>");
	expect(html).toContain("$5$");
	expect(html).toContain('<span class="mention-chip-name">[draft] *题目* &quot;quoted&quot; #50% $5$ (v2).md</span>');
});

test("escaped markers and inline-code link labels do not gain another destination", () => {
	expect(render('Escaped \\@"notes/file.md"')).not.toContain('href="/source/');
	const html = render('[`@"notes/file.md"`](https://example.com)');
	expect(html.match(/<a /g)?.length).toBe(1);
	expect(html).not.toContain('href="/source/');
});

test("source citations with bare spaces render their label and preserve line and page targets", () => {
	for (const mode of ["static", "streaming"] as const) {
		for (const fragment of ["L27-L42", "page=6"]) {
			const source = `See ([Ch. 6 **model**](/source/vault/Chapter 6 - Multiple Linear Regression.md#${fragment})).`;
			const html = renderToStaticMarkup(<Markdown mode={mode}>{source}</Markdown>);
			expect(html).toContain(`title="Open vault/Chapter 6 - Multiple Linear Regression.md (#${fragment})"`);
			expect(html).not.toContain("](/source/");
		}
	}
});

test("source citation repair handles parentheses, encoded paths and adjacent links", () => {
	const html = render('[first](/source/notes/Week 1 (revised).md#L2-L4) and [second](/source/notes/Week%202.md#page=3)');
	expect(html).toContain('title="Open notes/Week 1 (revised).md (#L2-L4)"');
	expect(html).toContain('title="Open notes/Week 2.md (#page=3)"');
	expect(html).not.toContain("](/source/");
});

test("literal citation examples and unfinished destinations are not repaired", () => {
	const citation = '[model](/source/Chapter 6.md#L27-L42)';
	for (const source of [
		`\`${citation}\``, `\`\`\`text\n${citation}\n\`\`\``, `    ${citation}\n`,
		`\\${citation}`, `$\\text{${citation}}$`, `<code>${citation}</code>`,
		'[model](/source/Chapter 6.md#L27', '[web](https://example.com/Chapter 6)',
	]) expect(normalizeSourceCitations(source)).toBe(source);
});

test("citation labels retain math, inline code and nested brackets", () => {
	const html = render('[Model [A] and $\\beta$ and `code`](/source/Chapter 6.md#L27-L42 "Read model")');
	expect(html).toContain('title="Open Chapter 6.md (#L27-L42)"');
	expect(html).toContain("Model [A]");
	expect(html).toContain('class="katex"');
	expect(html).toContain('data-streamdown="inline-code"');
	expect(html).not.toContain("Read model");
});
