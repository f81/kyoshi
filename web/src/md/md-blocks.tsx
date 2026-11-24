/**
 * Streamdown component overrides, ported from learnharness
 * components/md-blocks.tsx — only the code-block override with its copy
 * button, the .katex-display copy-TeX corner (CopyCorner, copyText), the
 * mermaid interception, the callout (GitHub-style alert) blockquote, and
 * the /source/ citation link. chartSize/useSessionMermaid are replaced by
 * max-width:100% (styles.css), Hint by a title attribute, and
 * focus-hygiene is dropped.
 */
import { cloneElement, isValidElement, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import {
	CodeBlock,
	useIsCodeFenceIncomplete,
} from "streamdown";
import type { ExtraProps } from "streamdown";
import { renderMermaid } from "./mermaid-render";
import { MermaidError } from "./mermaid-error";
import { useSourceOpen } from "../source-context";
import { MentionLinkLabel, MentionPreviews, MentionText, SourceMentionLink } from "../components/SourceMentions";
import { sourceHrefPath } from "./mentions";

// ─── The one affordance: the hover-reveal corner copy ────────────────────────

/** Clipboard write with a fallback: navigator.clipboard can reject (missing
 *  permission, stale API); the hidden-textarea execCommand path is the belt
 *  under it. Returns whether the copy landed (drives the copied state). */
async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		/* fall through to the legacy path */
	}
	try {
		const ta = document.createElement("textarea");
		ta.value = text;
		ta.setAttribute("readonly", "");
		ta.style.position = "fixed";
		ta.style.opacity = "0";
		document.body.appendChild(ta);
		ta.select();
		const ok = document.execCommand("copy");
		ta.remove();
		return ok;
	} catch {
		return false;
	}
}

/** A small muted copy icon for a block's top-right corner. The CONSUMER'S
 *  wrapper carries `group/md relative` (a NAMED group) and positions this
 *  via className; the icon self-hides until hover. */
export function CopyCorner({
	getText,
	label,
	className,
}: {
	getText: () => string;
	label: string;
	className?: string;
}) {
	const [copied, setCopied] = useState(false);
	const timerRef = useRef<number | undefined>(undefined);
	useEffect(() => () => window.clearTimeout(timerRef.current), []);
	return (
		// A caller's className carries its own position (absolute); appending it
		// to `relative` let `relative` win in Tailwind's order, leaving the corner
		// in flow, where it pushed the code block down by a line.
		<span className={"inline-flex " + (className ?? "relative")}>
			<button
				type="button"
				aria-label={label}
				title={label}
				data-testid="md-copy"
				className="flex size-6 items-center justify-center rounded-md text-[var(--mut)] opacity-0 transition-opacity hover:bg-[var(--hover-fill)] hover:text-[var(--foreground)] focus-visible:opacity-100 group-hover/md:opacity-100"
				onClick={() => {
					void copyText(getText()).then((ok) => {
						if (!ok) return;
						setCopied(true);
						window.clearTimeout(timerRef.current);
						timerRef.current = window.setTimeout(() => setCopied(false), 1500);
					});
				}}
			>
				{copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
			</button>
		</span>
	);
}

// ─── Code + mermaid fences (the Streamdown `code` override) ──────────────────

/** The fence source from a code element's children — a bare string in the
 *  common case; an element wrapping a string when rehype nests it. Pure. */
export function codeSource(children: ReactNode): string {
	if (typeof children === "string") return children;
	if (typeof children === "number") return String(children);
	if (isValidElement(children)) {
		const inner = (children.props as { children?: ReactNode }).children;
		if (typeof inner === "string") return inner;
	}
	return "";
}

/** Mermaid, in the message flow: the bare chart, the hover corner with
 *  copy, the house error fallback. No container chrome. While the fence is
 *  still streaming (the trailing open fence), a quiet skeleton instead of a
 *  doomed parse. The chart is capped at max-width:100% (styles.css). */
function MermaidInline({ chart }: { chart: string }) {
	const [svg, setSvg] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [attempt, setAttempt] = useState(0);
	const incomplete = useIsCodeFenceIncomplete();

	useEffect(() => {
		if (incomplete) return;
		let cancelled = false;
		setSvg(null);
		setError(null);
		renderMermaid(chart)
			.then((s) => {
				if (!cancelled) setSvg(s);
			})
			.catch((e) => {
				if (!cancelled) setError(e instanceof Error ? e.message : String(e));
			});
		return () => {
			cancelled = true;
		};
	}, [chart, attempt, incomplete]);

	if (incomplete || (svg === null && error === null)) {
		return (
			<div data-testid="md-mermaid" className="my-4 flex justify-center p-4" aria-busy="true">
				<span className="inline-block size-4 animate-spin rounded-full border border-current border-b-2 text-[var(--mut)]" />
			</div>
		);
	}
	if (error !== null) {
		return (
			<>
				<MermaidError chart={chart} error={error} retry={() => setAttempt((a) => a + 1)} />
				<MentionPreviews text={chart} />
			</>
		);
	}
	return (
		<div data-testid="md-mermaid" data-streamdown="mermaid" className="group/md relative my-4">
			<div
				className="mx-auto flex w-full justify-center"
				style={{ maxWidth: "100%" }}
				dangerouslySetInnerHTML={{ __html: svg ?? "" }}
			/>
			<div className="absolute top-0 right-0 flex items-start gap-0.5">
				<CopyCorner getText={() => chart} label="Copy diagram source" />
			</div>
			<MentionPreviews text={chart} />
		</div>
	);
}

/** The Streamdown `code` override: inline code passes through; block fences
 *  split — mermaid renders as the bare chart above, everything else
 *  delegates to streamdown's exported CodeBlock (shiki highlighting + line
 *  numbers preserved) inside a hover-copy wrapper, with NO children so its
 *  sticky button row never mounts. */
export function MarkdownCode(props: ComponentProps<"code"> & ExtraProps) {
	const incomplete = useIsCodeFenceIncomplete();
	const { children, className, node, ...rest } = props;

	// Inline code: no data-block (the pre handler stamps block fences only).
	if (!("data-block" in props)) {
		const inline = typeof children === "string" ? children : typeof children === "number" ? String(children) : null;
		return (
			<code className={"md-inline-code " + (className ?? "")} data-streamdown="inline-code" {...rest}>
				{inline === null ? children : <MentionText>{inline}</MentionText>}
			</code>
		);
	}

	const language = /language-([^\s]+)/.exec(className ?? "")?.[1] ?? "";
	const meta = (node?.properties?.metastring as string | undefined) ?? "";
	const source = codeSource(children);

	if (language === "mermaid") return <MermaidInline chart={source} />;

	const startMatch = /startLine=(\d+)/.exec(meta);
	const startLine = startMatch ? Number.parseInt(startMatch[1]!, 10) : undefined;
	const lineNumbers = !/\bnoLineNumbers\b/.test(meta);
	return (
		<div className="md-code group/md relative" data-testid="md-code">
			<CopyCorner className="absolute top-[9px] right-2 z-10" getText={() => source} label="Copy code" />
			<CodeBlock
				code={source}
				language={language}
				className={className}
				isIncomplete={incomplete}
				startLine={startLine !== undefined && startLine >= 1 ? startLine : undefined}
				lineNumbers={lineNumbers}
			/>
			<MentionPreviews text={source} />
		</div>
	);
}

// ─── Callouts (the Streamdown `blockquote` override) ──────────────────────────

/** Obsidian/GitHub alert markers, including the teacher's custom kinds.
 * The rest of the first line is an optional Markdown title. */
const ALERT_MARKER_RE = /^\[!([a-z-]+)\][ \t]*/i;

export interface ParsedAlert {
	kind: string;
	title: ReactNode;
	/** The blockquote children with the marker line stripped — prose intact. */
	children: ReactNode;
}

const significant = (c: ReactNode) => c !== null && c !== undefined && c !== "" && !(typeof c === "string" && c.trim() === "");

/** The element's markdown tag — Streamdown wraps every block in its own
 *  styled component, so the React type is rarely the raw "p": the hast node
 *  carried in props tells the truth. */
function markdownTag(el: React.ReactElement): string | null {
	if (typeof el.type === "string") return el.type;
	const node = (el.props as { node?: { tagName?: string } }).node;
	return node?.tagName ?? null;
}

/** Strip the marker and separate the title from the body at the first line
 * break, retaining rendered inline Markdown (including math) in both. */
export function parseAlertMarker(children: ReactNode): ParsedAlert | null {
	const list = Array.isArray(children) ? children : [children];
	const para = list.find(significant);
	if (!isValidElement(para) || markdownTag(para) !== "p") return null;
	const inner = (para.props as { children?: ReactNode }).children;
	const innerList = Array.isArray(inner) ? inner : [inner];
	const lead = innerList.find(significant);
	if (typeof lead !== "string") return null;
	const match = ALERT_MARKER_RE.exec(lead);
	if (!match) return null;
	const kind = match[1]!.toLowerCase();
	const title: ReactNode[] = [];
	const body: ReactNode[] = [];
	const leadIdxInner = innerList.indexOf(lead);
	let inBody = false;
	for (let i = leadIdxInner; i < innerList.length; i++) {
		const part = i === leadIdxInner ? lead.slice(match[0].length) : innerList[i];
		if (inBody) {
			body.push(part);
		} else if (isValidElement(part) && markdownTag(part) === "br") {
			inBody = true;
		} else if (typeof part === "string" && part.includes("\n")) {
			const end = part.indexOf("\n");
			title.push(part.slice(0, end));
			body.push(part.slice(end + 1));
			inBody = true;
		} else {
			title.push(part);
		}
	}
	const rebuiltPara = body.some(significant) ? cloneElement(para, {}, ...body) : null;
	const leadIdx = list.indexOf(para);
	const restChildren = [...list.slice(0, leadIdx), ...(rebuiltPara ? [rebuiltPara] : []), ...list.slice(leadIdx + 1)];
	return { kind, title: title.some(significant) ? title : null, children: restChildren };
}

/** The callout card: a 0.75rem-radius card on the tokens, with a 12px
 *  uppercase kind label (styled in styles.css via [data-testid="md-callout"]). */
export function MarkdownBlockquote(props: ComponentProps<"blockquote"> & ExtraProps) {
	const { children, node, ...rest } = props;
	const alert = parseAlertMarker(children);
	if (!alert) {
		// Plain quote — Streamdown's own styling, restored by hand.
		return (
			<blockquote
				{...rest}
				className="my-4 border-l-2 border-[var(--timeline-line)] pl-4 text-[var(--mut2)]"
				data-streamdown="blockquote"
			>
				{children}
			</blockquote>
		);
	}
	return (
		<div
			data-testid="md-callout"
			data-alert-kind={alert.kind}
			className="w-fit max-w-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
		>
			{alert.title && <div className="md-callout-title">{alert.title}</div>}
			{alert.children}
		</div>
	);
}

// ─── Display math (the Streamdown `span` override) ────────────────────────────

/** KaTeX display equations are wrapped in a SPAN.katex-display (rehype-katex
 *  renders them as spans with display:block CSS — NOT divs). They gain the
 *  corner copy (the raw TeX — KaTeX embeds it in the MathML <annotation>;
 *  read from the DOM on click, no re-parse). Every other span passes
 *  through untouched. */
export function MathDisplay(props: ComponentProps<"span"> & ExtraProps) {
	const { children, className, node, ...rest } = props;
	const ref = useRef<HTMLSpanElement>(null);
	if (!className?.includes("katex-display")) {
		return (
			<span className={className} {...rest}>
				{children}
			</span>
		);
	}
	return (
		// BLOCK, not inline: the katex-display child is itself display:block,
		// and an inline wrapper around a block child gets FRAGMENTED by the
		// anonymous-block rules — the corner then has no containing block.
		<span className="group/md relative block z-0" data-testid="md-math">
			<CopyCorner
				className="absolute top-0 right-0 z-10"
				label="Copy equation source"
				getText={() => ref.current?.querySelector("annotation")?.textContent ?? ""}
			/>
			<span ref={ref} className={className} {...rest}>
				{children}
			</span>
		</span>
	);
}

// ─── /source/ citation links ─────────────────────────────────────────────────

/** A citation link to a workspace source: href `/source/<path>` with an
 *  optional `#L<a>-L<b>` or `#page=<n>` fragment opens the file preview pane via
 *  SourceOpenContext. Rendered as a button-styled link. Any other href is a
 *  plain external link. */
export function MarkdownA(props: ComponentProps<"a"> & ExtraProps) {
	const { children, className, node, href, ...rest } = props;
	const openSource = useSourceOpen();
	// Picker references are `/source/<encoded>` with no fragment; the shared
	// link component owns their click handling (and row-action isolation).
	const mention = sourceHrefPath(href);
	if (mention !== null) return <SourceMentionLink path={mention}>{children}</SourceMentionLink>;
	if (href?.startsWith("/source/")) {
		const rest2 = href.slice("/source/".length);
		const hash = rest2.indexOf("#");
		const rawPath = hash === -1 ? rest2 : rest2.slice(0, hash);
		const fragment = hash === -1 ? undefined : rest2.slice(hash + 1);
		const path = decodeURIComponent(rawPath);
		return (
			<button
				type="button"
				className="inline font-medium text-[var(--strong)] underline decoration-[var(--border-line)] decoration-1 underline-offset-[3px] hover:decoration-current"
				title={`Open ${path}${fragment ? ` (#${fragment})` : ""}`}
				onClick={(e) => {
					e.preventDefault();
					openSource(path, fragment);
				}}
			>
				<MentionLinkLabel>{children}</MentionLinkLabel>
			</button>
		);
	}
	return (
		<a className={className} href={href} target="_blank" rel="noreferrer" {...rest}>
			<MentionLinkLabel>{children}</MentionLinkLabel>
		</a>
	);
}

// ─── The stable override set (module identity: Streamdown is memoized) ────────

export const mdComponents = {
	code: MarkdownCode,
	span: MathDisplay,
	blockquote: MarkdownBlockquote,
	a: MarkdownA,
};
