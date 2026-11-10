/** Completed picker references, kept separate from the unfinished @ search query. */
export interface SourceMention {
	start: number;
	end: number;
	path: string;
}

export function sourceMentions(text: string): SourceMention[] {
	const mentions: SourceMention[] = [];
	for (const match of text.matchAll(/@"(?:[^"\\\r\n]|\\[^\r\n])*"/g)) {
		const start = match.index;
		// Not an email address, escaped marker, or part of another word.
		if (start > 0 && /[\p{L}\p{N}_@\\]/u.test(text[start - 1]!)) continue;
		let path: string;
		try {
			path = JSON.parse(match[0].slice(1)) as string;
		} catch {
			continue;
		}
		// Match the source reader's workspace-relative, non-hidden path boundary.
		if (!path || /^[A-Za-z]:[\\/]/.test(path) || /[\x00-\x1f\x7f]/.test(path)
			|| path.split(/[\\/]+/).some((part) => !part || part.startsWith("."))
			|| /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(path)) continue;
		mentions.push({ start, end: start + match[0].length, path });
	}
	return mentions;
}

/** Chip label: the filename; the full path stays in the title and href. */
export function mentionName(path: string): string {
	return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

/** Encode the entire path: literal #, %, quotes and ? are filename characters. */
export function sourceMentionHref(path: string): string {
	return `/source/${encodeURIComponent(path)}`;
}
