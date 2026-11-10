/** Markdown-export helpers shared by cell models. */

/** An Obsidian callout block: `> [!type]- title` followed by `> ` body lines. */
export function callout(type: string, title: string, body: string[], collapsed = false): string[] {
	const head = `> [!${type}]${collapsed ? "-" : ""}${title ? ` ${title}` : ""}`;
	return [head, ...body.map((l) => `> ${l}`)];
}
