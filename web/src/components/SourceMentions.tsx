import { createContext, Fragment, useContext, type ReactNode } from "react";
import { mentionChipClass, mentionName, sourceMentionHref, sourceMentions } from "../source-mentions";
import { useSourceOpen } from "../source-context";
import "./SourceMentions.css";

/** Link labels may contain inline code, but must never gain nested links. */
const MentionLinksDisabled = createContext(false);
export function MentionLinkLabel({ children }: { children: ReactNode }) {
	return <MentionLinksDisabled.Provider value={true}>{children}</MentionLinksDisabled.Provider>;
}

/** True when a link's label is exactly the picker reference for its own path. */
function isReferenceLabel(children: ReactNode, path: string): boolean {
	const text = typeof children === "string" ? children
		: Array.isArray(children) && children.every((child) => typeof child === "string") ? children.join("")
		: null;
	if (text === null) return false;
	const [mention, extra] = sourceMentions(text);
	return !!mention && !extra && mention.start === 0 && mention.end === text.length && mention.path === path;
}

/** Picker references (no label, or a label that is the reference itself) show
 * as a filename chip; authored labels keep their text. */
export function SourceMentionLink({ path, children }: { path: string; children?: ReactNode }) {
	const openSource = useSourceOpen();
	const chip = children === undefined || isReferenceLabel(children, path);
	return <a
		className={chip ? `source-mention-link ${mentionChipClass(path)}` : "source-mention-link"}
		href={sourceMentionHref(path)}
		title={`Preview ${path}`}
		onClick={(event) => {
			event.preventDefault();
			event.stopPropagation();
			openSource(path);
		}}
		onDoubleClick={(event) => event.stopPropagation()}
		onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") event.stopPropagation(); }}
	>{chip ? <span className="mention-chip-name">{mentionName(path)}</span> : <MentionLinkLabel>{children}</MentionLinkLabel>}</a>;
}

/** Preserve whitespace and all non-reference text; this is not a Markdown renderer.
 * `inert` renders references as plain chips (no link) for labels inside
 * another control, e.g. sidebar navigation buttons, so the whole row clicks through. */
export function MentionText({ children, inert = false }: { children: string; inert?: boolean }) {
	const disabled = useContext(MentionLinksDisabled);
	if (disabled) return children;
	const mentions = sourceMentions(children);
	if (!mentions.length) return children;
	let offset = 0;
	return <>{mentions.map((mention) => {
		const before = children.slice(offset, mention.start);
		offset = mention.end;
		return <Fragment key={mention.start}>{before}{inert
			? <span className={`${mentionChipClass(mention.path)} mention-chip-inert`}><span className="mention-chip-name">{mentionName(mention.path)}</span></span>
			: <SourceMentionLink path={mention.path} />}</Fragment>;
	})}{children.slice(offset)}</>;
}

/** Textareas and syntax-highlighted code keep their source intact; links sit alongside. */
export function MentionPreviews({ text }: { text: string }) {
	const paths = [...new Set(sourceMentions(text).map((mention) => mention.path))];
	if (!paths.length) return null;
	return <div className="source-mention-previews" aria-label="Referenced files">
		{paths.map((path) => <SourceMentionLink key={path} path={path} />)}
	</div>;
}
