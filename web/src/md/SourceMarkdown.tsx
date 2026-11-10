import { Children, createContext, createElement, isValidElement, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { ExtraProps } from "streamdown";
import { listSources, sourceRawUrl } from "../api";
import { useSourceOpen } from "../source-context";
import { MentionLinkLabel, SourceMentionLink } from "../components/SourceMentions";
import { Markdown, streamdownPlugins, type MarkdownProps } from "./Markdown";
import { mdComponents } from "./md-blocks";
import { sourceHrefPath } from "./mentions";
import { decodeTarget, externalUrl, frontmatter, headingAnchor, makeSourceIndex, remarkObsidian, resolveTarget, selectEmbed, type SourceIndex } from "./obsidian";

interface VaultState {
	index: SourceIndex | null;
	error: string | null;
}
interface DocumentState extends VaultState {
	path: string;
	ancestry: string[];
}
const DocumentContext = createContext<DocumentState>({ path: "", ancestry: [], index: null, error: null });
// Mentions are linked before the Obsidian transform so their text (which may
// contain `#`, `==`, `[`…) is inside an anchor and never re-tokenized as a
// tag, highlight or wiki link. The preview then renders those links with the
// workspace-root mention component instead of note-relative resolution.
const previewPlugins = {
	...streamdownPlugins,
	cjk: streamdownPlugins.cjk ? {
		...streamdownPlugins.cjk,
		remarkPluginsAfter: [...streamdownPlugins.cjk.remarkPluginsAfter, remarkObsidian],
	} : undefined,
};
const allowedTags = {
	"obsidian-link": ["target", "wiki", "alt"],
	"obsidian-image": ["target", "wiki", "alt"],
	"obsidian-embed": ["target", "wiki", "alt"],
	"obsidian-heading": ["anchor", "level"],
	"obsidian-anchor": ["anchor"],
	"obsidian-callout": ["kind", "fold"],
	"obsidian-callout-title": [],
	"obsidian-highlight": [],
	"obsidian-tag": ["tag"],
	"obsidian-paragraph": [],
};
type CustomProps = Record<string, unknown> & ExtraProps;

function revealAnchor(root: HTMLElement, fragment: string): boolean {
	const decoded = decodeTarget(fragment).replace(/^#/, "");
	const key = decoded.startsWith("^") ? decoded : headingAnchor(decoded);
	const anchors = root.querySelectorAll<HTMLElement>("[data-obsidian-anchor], [id]");
	const target = [...anchors].find((element) => {
		if (element.closest("[data-obsidian-document]") !== root) return false;
		return element.dataset.obsidianAnchor === key || element.id === decoded || element.id === `user-content-${decoded}`;
	});
	if (!target) return false;
	let ancestor = target.parentElement;
	while (ancestor && ancestor !== root) {
		if (ancestor instanceof HTMLDetailsElement) ancestor.open = true;
		ancestor = ancestor.parentElement;
	}
	target.scrollIntoView({ block: "start", behavior: "smooth" });
	return true;
}

function SourceLink(props: CustomProps) {
	const { path, index, error } = useContext(DocumentContext);
	const openSource = useSourceOpen();
	const target = typeof props.target === "string" ? props.target : "";
	const children = <MentionLinkLabel>{props.children as ReactNode}</MentionLinkLabel>;
	const id = typeof props.id === "string" ? props.id : undefined;
	const external = externalUrl(target);
	if (external) return <a href={external} target="_blank" rel="noopener noreferrer">{children}</a>;
	// GFM footnote/back-reference URLs and ordinary same-note links stay scoped.
	if (target.startsWith("#")) return <a id={id} href={target}>{children}</a>;
	const resolved = resolveTarget(target, path, index, props.wiki === "true");
	if ("error" in resolved) return <span className="source-link-unresolved" title={error ?? resolved.error} aria-disabled="true">{children}</span>;
	return <a
		href={`/source/${encodeURIComponent(resolved.path)}${resolved.fragment ? `#${encodeURIComponent(resolved.fragment)}` : ""}`}
		title={`Open ${resolved.path}${resolved.fragment ? `#${resolved.fragment}` : ""}`}
		onClick={(event) => {
			event.preventDefault();
			if (resolved.path === path && resolved.fragment) {
				const document = event.currentTarget.closest<HTMLElement>("[data-obsidian-document]");
				if (document && revealAnchor(document, resolved.fragment)) return;
			}
			openSource(resolved.path, resolved.fragment);
		}}
	>{children}</a>;
}

function SourceImage(props: CustomProps) {
	const { path, index, error } = useContext(DocumentContext);
	const target = typeof props.target === "string" ? props.target : "";
	const rawAlt = typeof props.alt === "string" ? props.alt : "";
	const pieces = rawAlt.split("|");
	const size = /^(\d+)(?:x(\d+))?$/.exec(pieces.at(-1)?.trim() ?? "");
	const alt = size ? pieces.slice(0, -1).join("|") : rawAlt;
	const remote = externalUrl(target, true);
	const resolved = remote ? null : resolveTarget(target, path, index, props.wiki === "true");
	const [failed, setFailed] = useState(false);
	const src = remote ?? (resolved && "path" in resolved ? sourceRawUrl(resolved.path) : null);
	useEffect(() => setFailed(false), [src]);
	if (!src && !index && !error && props.wiki === "true") return <span className="source-preview-loading" role="status">Resolving image…</span>;
	if (!src || failed) return <span className="source-preview-error" role="status">Image unavailable: {alt || target}{resolved && "error" in resolved ? ` (${resolved.error})` : ""}</span>;
	return <img
		className="source-image"
		src={src}
		alt={alt || target.split("/").at(-1) || "Image"}
		width={size ? Math.max(1, Number(size[1])) : undefined}
		height={size?.[2] ? Math.max(1, Number(size[2])) : undefined}
		style={{ maxWidth: "100%", ...(size?.[2] ? {} : { height: "auto" }) }}
		loading="lazy"
		referrerPolicy="no-referrer"
		onError={() => setFailed(true)}
	/>;
}

function SourceEmbed(props: CustomProps) {
	const state = useContext(DocumentContext);
	const target = typeof props.target === "string" ? props.target : "";
	const resolved = resolveTarget(target, state.path, state.index, true);
	const path = "path" in resolved ? resolved.path : "";
	const fragment = "path" in resolved ? resolved.fragment : undefined;
	const image = /\.(?:apng|avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i.test(path || target.split("#")[0]);
	const note = /\.(?:md|markdown)$/i.test(path);
	const identity = `${path}#${fragment ?? ""}`;
	const cycle = state.ancestry.includes(identity);
	const depth = state.ancestry.length >= 8;
	const [loaded, setLoaded] = useState<{ path: string; text?: string; error?: string } | null>(null);
	useEffect(() => {
		if (!path || image || !note || cycle || depth) return;
		const controller = new AbortController();
		fetch(sourceRawUrl(path), { signal: controller.signal })
			.then(async (response) => {
				if (!response.ok) throw new Error(`Could not load ${path} (${response.status}).`);
				return response.text();
			})
			.then((text) => setLoaded({ path, text }))
			.catch((error: unknown) => {
				if (!controller.signal.aborted) setLoaded({ path, error: error instanceof Error ? error.message : String(error) });
			});
		return () => controller.abort();
	}, [path, image, note, cycle, depth]);
	if (!state.index && !state.error && !externalUrl(target, true)) return <span className="source-preview-loading" role="status">Resolving embed…</span>;
	if (image || externalUrl(target, true)) return <SourceImage {...props} />;
	let error = "error" in resolved ? state.error ?? resolved.error : cycle ? "Cyclic note embed stopped." : depth ? "Note embed depth limit (8) reached." : !note ? "Only Markdown notes and images can be embedded. Open this file to preview it." : loaded?.path === path ? loaded.error : undefined;
	const selected = !error && loaded?.path === path && loaded.text !== undefined ? selectEmbed(loaded.text, fragment) : null;
	error ??= selected?.error;
	return <section className="source-note-embed" aria-label={`Embedded ${target}`}>
		<header className="source-embed-title"><SourceLink target={target} wiki="true">{typeof props.alt === "string" && props.alt ? props.alt : target}</SourceLink></header>
		{error ? <div className="source-preview-error" role="status">{error}</div> : selected ? <div className="source-embed-body"><SourceDocument
			text={selected.text}
			state={{ ...state, path, ancestry: [...state.ancestry, identity] }}
		/></div> : <div className="source-preview-loading" role="status">Loading note…</div>}
	</section>;
}

function SourceCallout(props: CustomProps) {
	const children = Children.toArray(props.children as ReactNode);
	const titleIndex = children.findIndex((child) => isValidElement<ExtraProps>(child) && child.props.node?.tagName === "obsidian-callout-title");
	const title = titleIndex < 0 ? String(props.kind ?? "note") : children.splice(titleIndex, 1)[0];
	const fold = props.fold;
	const kind = typeof props.kind === "string" ? props.kind : "note";
	if (fold === "+" || fold === "-") return <details className="source-callout" data-callout-kind={kind} open={fold === "+"}>
		<summary className="source-callout-title">{title}</summary><div className="source-callout-body">{children}</div>
	</details>;
	return <aside className="source-callout" data-callout-kind={kind}>
		<header className="source-callout-title">{title}</header><div className="source-callout-body">{children}</div>
	</aside>;
}

const components: MarkdownProps["components"] = {
	...mdComponents,
	// The standard anchor handler also catches footnotes and raw safe HTML links.
	a: ({ href, children, id }: ComponentProps<"a"> & ExtraProps) => {
		// Picker references are workspace-root by construction; they must not
		// go through note-relative resolution.
		const mention = sourceHrefPath(href);
		if (mention !== null) return <SourceMentionLink path={mention}>{children}</SourceMentionLink>;
		return <SourceLink target={href ?? ""} id={id}>{children}</SourceLink>;
	},
	img: ({ src, alt }: ComponentProps<"img"> & ExtraProps) => <SourceImage target={typeof src === "string" ? src : ""} alt={alt ?? ""} />,
	"obsidian-link": (props: CustomProps) => {
		// The Obsidian transform converts our mention links into this node;
		// their `/source/<encoded>` target is already workspace-root.
		const target = typeof props.target === "string" ? props.target : "";
		const mention = sourceHrefPath(target);
		if (mention !== null) return <SourceMentionLink path={mention}>{props.children as ReactNode}</SourceMentionLink>;
		return <SourceLink {...props} />;
	},
	"obsidian-image": SourceImage,
	"obsidian-embed": SourceEmbed,
	"obsidian-callout": SourceCallout,
	"obsidian-callout-title": ({ children }: CustomProps) => <span>{children as ReactNode}</span>,
	"obsidian-highlight": ({ children }: CustomProps) => <mark className="source-highlight">{children as ReactNode}</mark>,
	"obsidian-tag": ({ children }: CustomProps) => <span className="source-tag">{children as ReactNode}</span>,
	"obsidian-paragraph": ({ children }: CustomProps) => <div className="source-paragraph">{children as ReactNode}</div>,
	"obsidian-anchor": ({ anchor }: CustomProps) => <span id={String(anchor ?? "")} data-obsidian-anchor={String(anchor ?? "")} aria-hidden="true" />,
	"obsidian-heading": ({ anchor, level, children }: CustomProps) => createElement(`h${Math.min(6, Math.max(1, Number(level) || 1))}`, { id: String(anchor ?? ""), "data-obsidian-anchor": String(anchor ?? "") }, children as ReactNode),
};

function propertyText(value: unknown): string {
	if (typeof value === "string") return value;
	const seen = new WeakSet<object>();
	try {
		return JSON.stringify(value, (_key, item: unknown) => {
			if (item && typeof item === "object") {
				if (seen.has(item)) return "[YAML alias]";
				seen.add(item);
			}
			return item;
		}) ?? "";
	} catch {
		return "Property could not be displayed.";
	}
}

function SourceDocument({ text, state, fragment }: { text: string; state: DocumentState; fragment?: string }) {
	const parsed = useMemo(() => frontmatter(text), [text]);
	const root = useRef<HTMLDivElement>(null);
	const [navigationError, setNavigationError] = useState<string | null>(null);
	useEffect(() => {
		setNavigationError(fragment && root.current && !revealAnchor(root.current, fragment) ? `Heading or block not found: ${decodeTarget(fragment)}` : null);
	}, [text, state.path, fragment]);
	return <DocumentContext.Provider value={state}>
		<div className="source-markdown source-md prose-k" data-obsidian-document={state.path} ref={root}
			onClick={(event) => {
				const anchor = event.target instanceof Element ? event.target.closest("a[href^='#']") : null;
				if (!anchor || !root.current || anchor.closest("[data-obsidian-document]") !== root.current) return;
				const href = anchor.getAttribute("href");
				if (href) {
					event.preventDefault();
					setNavigationError(revealAnchor(root.current, href.slice(1)) ? null : `Heading or block not found: ${decodeTarget(href.slice(1))}`);
				}
			}}>
			{parsed.properties && <details className="source-properties" open>
				<summary>Properties</summary>
				<dl className="source-properties-grid">{Object.entries(parsed.properties).map(([key, value]) => <div key={key}>
					<dt>{key}</dt><dd className="source-property-value">{propertyText(value)}</dd>
				</div>)}</dl>
			</details>}
			{parsed.error && <div className="source-preview-error" role="status">{parsed.error}</div>}
			{state.error && state.ancestry.length === 1 && <div className="source-preview-error" role="status">{state.error}</div>}
			{navigationError && <div className="source-preview-error" role="status">{navigationError}</div>}
			<Markdown key={state.path} mode="static" parseIncompleteMarkdown={false} components={components} plugins={previewPlugins} allowedTags={allowedTags}>
				{parsed.body}
			</Markdown>
		</div>
	</DocumentContext.Provider>;
}

export function SourceMarkdown({ text, path, fragment }: { text: string; path: string; fragment?: string }) {
	const [vault, setVault] = useState<VaultState>({ index: null, error: null });
	useEffect(() => {
		let active = true;
		listSources().then(({ files, truncated }) => {
			if (active) setVault({ index: makeSourceIndex(files.map((file) => file.path), truncated), error: null });
		}).catch((error: unknown) => {
			if (active) setVault({ index: null, error: `Could not list vault sources: ${error instanceof Error ? error.message : typeof error === "object" && error !== null && "error" in error ? String(error.error) : String(error)}` });
		});
		return () => { active = false; };
	}, []);
	const state = useMemo(() => ({ ...vault, path, ancestry: [`${path}#`] }), [vault, path]);
	return <SourceDocument text={text} state={state} fragment={fragment} />;
}
