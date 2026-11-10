/** The Streamdown pipeline, ported from learnharness
 * components/ai-elements/message.tsx:330-400 — plugins and the message
 * renderer, without the message action buttons. */
import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { createMathPlugin } from "@streamdown/math";
import type { ComponentProps } from "react";
import { memo } from "react";
import remarkBreaks from "remark-breaks";
import { Streamdown, type PluginConfig } from "streamdown";
import { transformMathDelimiters } from "@shared/math/math-delims";
import { mdComponents } from "./md-blocks";
import { linkSourceMentions, normalizeSourceCitations } from "./mentions";

export type MarkdownProps = ComponentProps<typeof Streamdown>;

// Type-only version skew: @streamdown/code bundles shiki@3 types while
// streamdown@2.5 expects shiki@4 types. Both work at runtime; the cast
// papers over the .d.ts mismatch.
//
// Standard dollar authoring: $...$ inline, $$ on separate lines for
// display. transformMathDelimiters stays as the compatibility reader for
// old \(...\)/\[...\] content; its two-dollar output remains valid
// alongside native single-dollar math.
//
// remark-breaks rides in the cjk plugin's remarkPluginsAfter slot (public
// PluginConfig API): Streamdown's bare `remarkPlugins` PROP would REPLACE
// the defaults ([remark-gfm, codeMeta]), silently dropping GFM. The slot
// appends after the defaults, which is the standard remark-gfm →

/** micromark only parses the multi-line form as block math; a single-line
 * `$$x$$` paragraph would degrade to inline math. Normalize block-position
 * single-line display spans (code fences untouched). */
function normalizeDisplayMath(md: string): string {
	let inFence = false;
	return md
		.split("\n")
		.map((line) => {
			if (/^\s*(```|~~~)/.test(line)) {
				inFence = !inFence;
				return line;
			}
			if (inFence) return line;
			const m = line.match(/^(\s*)\$\$([^$]+)\$\$\s*$/);
			if (m && m[2].trim().length > 0) return `${m[1]}$$\n${m[2].trim()}\n$$`;
			return line;
		})
		.join("\n");
}

export const streamdownPlugins = {
	cjk: {
		...cjk,
		remarkPluginsAfter: [...cjk.remarkPluginsAfter, remarkBreaks],
	},
	code,
	math: createMathPlugin({ singleDollarTextMath: true }),
} as unknown as PluginConfig;

export const Markdown = memo(
	({ className, children, ...props }: MarkdownProps) => {
		// Normalize legacy math first: escaping a filename's brackets before
		// that pass would turn them into legacy display-math delimiters.
		const content = typeof children === "string"
			? linkSourceMentions(normalizeSourceCitations(normalizeDisplayMath(transformMathDelimiters(children))))
			: children;

		return (
			<Streamdown
				className={className}
				components={mdComponents}
				plugins={streamdownPlugins}
				{...props}
			>
				{content}
			</Streamdown>
		);
	},
	(prevProps, nextProps) =>
		prevProps.children === nextProps.children &&
		nextProps.isAnimating === prevProps.isAnimating,
);

Markdown.displayName = "Markdown";
