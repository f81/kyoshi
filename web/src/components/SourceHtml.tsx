import { useMemo } from "react";

const ASSET_ROOT = "/api/sources/assets/";

/** Parse in the template's inert owner document: unlike a live document,
 * resource attributes cannot make requests before the preview CSP is in place. */
function previewDocument(text: string, path: string): string {
	const template = document.createElement("template");
	const root = template.content.ownerDocument.createElement("html");
	root.innerHTML = text;

	function sanitize(container: ParentNode): void {
		for (const element of container.querySelectorAll("*")) {
			const name = element.localName.toLowerCase();
			if (["script", "base", "iframe", "frame", "frameset", "object", "embed", "portal", "fencedframe", "noscript", "animate", "animatemotion", "animatetransform", "set", "discard"].includes(name)
				|| (name === "meta" && element.hasAttribute("http-equiv"))
				|| (name === "link" && element.getAttribute("rel")?.toLowerCase() !== "stylesheet")) {
				element.remove();
				continue;
			}
			for (const attribute of [...element.attributes]) {
				const key = attribute.name.toLowerCase();
				if (key.startsWith("on") || ["action", "formaction", "target", "formtarget", "ping", "download", "srcdoc"].includes(key)) {
					element.removeAttributeNode(attribute);
				} else if (attribute.localName === "href" && name !== "link" && name !== "image" && name !== "use") {
					// CSP does not consistently restrict navigation. Keep in-document
					// anchors independent of the asset base, but never navigate to APIs.
					if (attribute.value.startsWith("#")) attribute.value = `about:srcdoc${attribute.value}`;
					else element.removeAttributeNode(attribute);
				}
			}
			if (name === "template") sanitize((element as HTMLTemplateElement).content);
		}
	}
	sanitize(root);

	const assetRoot = new URL(ASSET_ROOT, window.location.origin).href;
	const fileUrl = assetRoot + path.split("/").map(encodeURIComponent).join("/");
	const head = root.querySelector("head") ?? root.insertBefore(root.ownerDocument.createElement("head"), root.firstChild);
	const base = root.ownerDocument.createElement("base");
	base.href = fileUrl;
	head.prepend(base);
	const csp = root.ownerDocument.createElement("meta");
	csp.httpEquiv = "Content-Security-Policy";
	csp.content = [
		"default-src 'none'",
		"script-src 'none'",
		`style-src 'unsafe-inline' ${assetRoot}`,
		`img-src data: ${assetRoot}`,
		`font-src data: ${assetRoot}`,
		"connect-src 'none'",
		"frame-src 'none'",
		"object-src 'none'",
		"form-action 'none'",
		`base-uri ${assetRoot}`,
	].join("; ");
	head.prepend(csp);
	return `<!doctype html>\n${root.outerHTML}`;
}

/** Static document preview. Intentionally no scripts, same-origin privileges,
 * submissions, nested browsing contexts, popups, or external navigation. */
export function SourceHtml({ text, path }: { text: string; path: string }) {
	const srcDoc = useMemo(() => previewDocument(text, path), [text, path]);
	return <iframe className="source-html" title={path} sandbox="" referrerPolicy="no-referrer" srcDoc={srcDoc} />;
}
