/** A plain-text field whose picker references show as filename chips.
 *
 * The value is the ordinary draft string (each reference stays `@"path"`);
 * the DOM is a projection of it: text nodes, atomic chip spans carrying their
 * exact reference source, and a trailing filler <br> so an empty field or a
 * final newline still has a line box. Native typing/deleting edits the DOM,
 * which is then read back; anything non-canonical (pasted markup, a reference
 * typed by hand, browser-inserted <br>/<div>) is re-projected. Selection
 * offsets are positions in the value, a chip spanning its whole source.
 * Undo/redo are owned here because re-projection invalidates native history. */
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type ClipboardEvent, type DragEvent, type FocusEvent, type HTMLAttributes, type KeyboardEvent, type Ref } from "react";
import { mentionChipClass, mentionName, sourceMentions } from "../source-mentions";
import { useSourceOpen } from "../source-context";

export interface MentionInputHandle {
	focus(options?: FocusOptions): void;
	/** Value offsets of the current selection, or null when it is elsewhere. */
	selection(): { start: number; end: number } | null;
	select(start: number, end?: number): void;
	/** Replace the whole value as one undoable edit, placing the caret. */
	edit(value: string, caret: number): void;
}

type Snapshot = { value: string; start: number; end: number };

const isChip = (node: Node): node is HTMLElement => node instanceof HTMLElement && node.dataset.mention !== undefined;
const isFiller = (node: Node | null): boolean => node instanceof HTMLElement && node.tagName === "BR" && node.dataset.filler !== undefined;

function textOf(node: Node): string {
	if (node.nodeType === Node.TEXT_NODE) return (node as Text).data;
	if (isChip(node)) return node.dataset.mention!;
	if (node instanceof HTMLElement && node.tagName === "BR") return isFiller(node) ? "" : "\n";
	let text = node instanceof HTMLElement && (node.tagName === "DIV" || node.tagName === "P") && node.previousSibling ? "\n" : "";
	for (const child of node.childNodes) text += textOf(child);
	return text;
}

function project(root: HTMLElement, value: string) {
	const nodes: Node[] = [];
	let offset = 0;
	for (const mention of sourceMentions(value)) {
		if (mention.start > offset) nodes.push(document.createTextNode(value.slice(offset, mention.start)));
		const chip = document.createElement("span");
		chip.className = mentionChipClass(mention.path);
		chip.contentEditable = "false";
		chip.dataset.mention = value.slice(mention.start, mention.end);
		chip.dataset.path = mention.path;
		chip.title = `Preview ${mention.path}`;
		const name = document.createElement("span");
		name.className = "mention-chip-name";
		name.textContent = mentionName(mention.path);
		chip.append(name);
		nodes.push(chip);
		offset = mention.end;
	}
	if (offset < value.length) nodes.push(document.createTextNode(value.slice(offset)));
	const filler = document.createElement("br");
	filler.dataset.filler = "";
	nodes.push(filler);
	root.replaceChildren(...nodes);
}

/** Flat text and chips ending in the filler, with chips exactly where the value's references are. */
function isCanonical(root: HTMLElement, value: string): boolean {
	const children = root.childNodes;
	if (!isFiller(root.lastChild)) return false;
	const mentions = sourceMentions(value);
	let offset = 0;
	let next = 0;
	for (let i = 0; i < children.length - 1; i++) {
		const child = children[i]!;
		if (child.nodeType === Node.TEXT_NODE) {
			offset += (child as Text).data.length;
		} else if (isChip(child)) {
			if (mentions[next++]?.start !== offset) return false;
			offset += child.dataset.mention!.length;
		} else return false;
	}
	return next === mentions.length;
}

function offsetOf(root: HTMLElement, container: Node, offset: number): number {
	const range = document.createRange();
	range.setStart(root, 0);
	range.setEnd(container, offset);
	return textOf(range.cloneContents()).length;
}

/** DOM position for a value offset; an offset inside a chip lands after it. */
function positionAt(root: HTMLElement, target: number): [Node, number] {
	const children = root.childNodes;
	let remaining = target;
	for (let i = 0; i < children.length; i++) {
		const child = children[i]!;
		if (isFiller(child)) return [root, i];
		const length = textOf(child).length;
		if (child.nodeType === Node.TEXT_NODE) {
			if (remaining <= length) return [child, remaining];
		} else if (remaining === 0) return [root, i];
		else if (remaining < length) return [root, i + 1];
		remaining -= length;
	}
	return [root, children.length];
}

export function MentionInput({
	ref,
	value,
	onChange,
	onSelectionChange,
	onKeyDown,
	onFocus,
	placeholder,
	className,
	...rest
}: {
	ref?: Ref<MentionInputHandle>;
	value: string;
	onChange: (value: string) => void;
	onSelectionChange?: (start: number, end: number) => void;
	onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
	onFocus?: (event: FocusEvent<HTMLDivElement>) => void;
	placeholder?: string;
	className?: string;
} & Omit<HTMLAttributes<HTMLDivElement>, "onChange" | "onKeyDown" | "onFocus" | "onSelect" | "children" | "contentEditable" | "dangerouslySetInnerHTML">) {
	const rootRef = useRef<HTMLDivElement>(null);
	/** The value the DOM currently projects; null before the first projection. */
	const shown = useRef<string | null>(null);
	const history = useRef({ undo: [] as Snapshot[], redo: [] as Snapshot[], kind: "", at: 0 });
	const openSource = useSourceOpen();
	const latest = useRef({ onChange, onSelectionChange });
	latest.current = { onChange, onSelectionChange };

	const readSelection = (): { start: number; end: number } | null => {
		const root = rootRef.current;
		const selection = document.getSelection();
		if (!root || !selection?.rangeCount) return null;
		const range = selection.getRangeAt(0);
		if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
		return { start: offsetOf(root, range.startContainer, range.startOffset), end: offsetOf(root, range.endContainer, range.endOffset) };
	};
	const writeSelection = (start: number, end = start) => {
		const root = rootRef.current;
		const selection = document.getSelection();
		if (!root || !selection) return;
		const range = document.createRange();
		range.setStart(...positionAt(root, start));
		range.setEnd(...positionAt(root, end));
		selection.removeAllRanges();
		selection.addRange(range);
	};
	const reportSelection = () => {
		const selection = readSelection();
		if (selection) latest.current.onSelectionChange?.(selection.start, selection.end);
	};
	const snapshot = (): Snapshot => {
		const text = shown.current ?? "";
		const selection = readSelection() ?? { start: text.length, end: text.length };
		return { value: text, ...selection };
	};
	/** Typing of one kind within a second coalesces into one undo step. */
	const record = (kind: string) => {
		const h = history.current;
		const now = Date.now();
		if (!kind || kind !== h.kind || now - h.at > 1000) {
			h.undo.push(snapshot());
			if (h.undo.length > 200) h.undo.shift();
		}
		h.kind = kind;
		h.at = now;
		h.redo = [];
	};
	/** Replace the whole value and caret programmatically. */
	const apply = (next: Snapshot) => {
		const root = rootRef.current;
		if (!root) return;
		project(root, next.value);
		shown.current = next.value;
		latest.current.onChange(next.value);
		writeSelection(next.start, next.end);
		reportSelection();
	};
	const replaceSelection = (text: string) => {
		const selection = readSelection();
		const current = shown.current ?? "";
		if (!selection) return;
		record("");
		const caret = selection.start + text.length;
		apply({ value: current.slice(0, selection.start) + text + current.slice(selection.end), start: caret, end: caret });
	};
	const travel = (from: "undo" | "redo") => {
		const h = history.current;
		const target = h[from].pop();
		if (!target) return;
		h[from === "undo" ? "redo" : "undo"].push(snapshot());
		h.kind = "";
		apply(target);
	};
	/** Read back a native edit, re-projecting anything non-canonical. */
	const sync = () => {
		const root = rootRef.current;
		if (!root) return;
		const next = textOf(root);
		if (!isCanonical(root, next)) {
			const selection = readSelection();
			project(root, next);
			if (selection) writeSelection(selection.start, selection.end);
		}
		shown.current = next;
		latest.current.onChange(next);
		reportSelection();
	};

	useImperativeHandle(ref, () => ({
		focus: (options) => rootRef.current?.focus(options),
		selection: readSelection,
		select: writeSelection,
		edit: (next, caret) => {
			record("");
			apply({ value: next, start: caret, end: caret });
		},
	}), []);

	// Outside changes (send clears, picker inserts, starters) re-project; the
	// caller places the caret afterwards when it cares.
	useLayoutEffect(() => {
		const root = rootRef.current;
		if (!root || value === shown.current) return;
		const focused = document.activeElement === root;
		if (shown.current !== null) record("");
		project(root, value);
		shown.current = value;
		if (focused) writeSelection(value.length);
	}, [value]);

	useEffect(() => {
		const root = rootRef.current!;
		const beforeInput = (event: InputEvent) => {
			const kind = event.inputType;
			if (kind === "historyUndo" || kind === "historyRedo") {
				event.preventDefault();
				travel(kind === "historyUndo" ? "undo" : "redo");
			} else if (kind === "insertParagraph" || kind === "insertLineBreak") {
				event.preventDefault();
				replaceSelection("\n");
			} else if (kind.startsWith("format")) {
				event.preventDefault();
			} else if (!event.isComposing) {
				record(kind.startsWith("delete") ? "delete" : "insert");
			}
		};
		const selectionChange = () => {
			if (document.activeElement === root) reportSelection();
		};
		root.addEventListener("beforeinput", beforeInput);
		document.addEventListener("selectionchange", selectionChange);
		return () => {
			root.removeEventListener("beforeinput", beforeInput);
			document.removeEventListener("selectionchange", selectionChange);
		};
	}, []);

	const copy = (event: ClipboardEvent<HTMLDivElement>, cut: boolean) => {
		const selection = readSelection();
		if (!selection || selection.start === selection.end) return;
		event.preventDefault();
		event.clipboardData.setData("text/plain", (shown.current ?? "").slice(selection.start, selection.end));
		if (cut) replaceSelection("");
	};
	const drop = (event: DragEvent<HTMLDivElement>) => {
		const text = event.dataTransfer.getData("text/plain");
		event.preventDefault();
		if (!text) return;
		const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
		if (range) {
			rootRef.current?.focus({ preventScroll: true });
			document.getSelection()?.removeAllRanges();
			document.getSelection()?.addRange(range);
		}
		replaceSelection(text);
	};

	return (
		<div
			ref={rootRef}
			{...rest}
			className={className}
			contentEditable
			suppressContentEditableWarning
			role={rest.role ?? "textbox"}
			aria-multiline="true"
			aria-placeholder={placeholder}
			data-placeholder={placeholder}
			data-empty={value === "" ? "" : undefined}
			spellCheck
			onInput={(event) => {
				if ((event.nativeEvent as InputEvent).isComposing) {
					shown.current = textOf(event.currentTarget);
					latest.current.onChange(shown.current);
				} else sync();
			}}
			onCompositionEnd={sync}
			onKeyDown={(event) => {
				const mod = event.metaKey || event.ctrlKey;
				const key = event.key.toLowerCase();
				if (mod && !event.altKey && (key === "z" || (key === "y" && event.ctrlKey && !event.metaKey))) {
					event.preventDefault();
					travel(key === "z" && !event.shiftKey ? "undo" : "redo");
					return;
				}
				onKeyDown?.(event);
			}}
			onFocus={(event) => {
				reportSelection();
				onFocus?.(event);
			}}
			onPaste={(event) => {
				event.preventDefault();
				replaceSelection(event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n"));
			}}
			onCopy={(event) => copy(event, false)}
			onCut={(event) => copy(event, true)}
			onDrop={drop}
			onMouseDown={(event) => {
				// Chips are atomic: clicking previews the file instead of placing a caret inside.
				if ((event.target as Element).closest("[data-mention]")) event.preventDefault();
			}}
			onClick={(event) => {
				const chip = (event.target as Element).closest("[data-mention]") as HTMLElement | null;
				if (chip?.dataset.path) openSource(chip.dataset.path);
			}}
		/>
	);
}
