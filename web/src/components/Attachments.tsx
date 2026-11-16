/** Prompt attachments: the composer's pending files (pasted or dropped) and
 * the tiles that show them there and in sent prompt cells. Images show a
 * thumbnail; other files a name and size. */
import { useEffect, useRef, useState } from "react";
import { FileText, X } from "lucide-react";
import type { PromptUpload } from "../api";
import "./Attachments.css";

export const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export interface PendingFile {
	id: number;
	file: File;
	/** Object URL for image previews; revoked when the file leaves the draft. */
	preview: string | null;
}

function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readBase64(file: File): Promise<string> {
	const { promise, resolve, reject } = Promise.withResolvers<string>();
	const reader = new FileReader();
	reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(",") + 1));
	reader.onerror = () => reject(reader.error);
	reader.readAsDataURL(file);
	return promise;
}

/** The composer's attached files. `add` returns an error for files it refused. */
export function usePendingFiles() {
	const [files, setFiles] = useState<PendingFile[]>([]);
	const nextId = useRef(0);
	const latest = useRef(files);
	latest.current = files;

	useEffect(() => () => {
		for (const f of latest.current) if (f.preview) URL.revokeObjectURL(f.preview);
	}, []);

	const add = (incoming: File[]): string | null => {
		const room = MAX_ATTACHMENTS - latest.current.length;
		const tooBig = incoming.filter((file) => file.size > MAX_ATTACHMENT_BYTES);
		const accepted = incoming.filter((file) => file.size <= MAX_ATTACHMENT_BYTES).slice(0, Math.max(0, room));
		const next = accepted.map((file) => ({
			id: nextId.current++,
			file,
			preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
		}));
		if (next.length > 0) setFiles((current) => [...current, ...next]);
		if (tooBig.length > 0) return `${tooBig[0]!.name || "That file"} is larger than 20 MB.`;
		if (accepted.length < incoming.length - tooBig.length) return `You can attach up to ${MAX_ATTACHMENTS} files.`;
		return null;
	};
	const remove = (id: number) => {
		setFiles((current) => current.filter((f) => {
			if (f.id !== id) return true;
			if (f.preview) URL.revokeObjectURL(f.preview);
			return false;
		}));
	};
	const clear = () => {
		for (const f of latest.current) if (f.preview) URL.revokeObjectURL(f.preview);
		setFiles([]);
	};
	const encode = (): Promise<PromptUpload[]> =>
		Promise.all(latest.current.map(async ({ file }) => ({
			name: file.name || "file",
			mimeType: file.type || "application/octet-stream",
			data: await readBase64(file),
		})));

	return { files, add, remove, clear, encode };
}

/** One attachment: a thumbnail for images, otherwise a file chip. Sent
 * attachments link to the stored file; pending ones can be removed. */
export function AttachmentTile({ name, mimeType, size, src, href, onRemove }: {
	name: string;
	mimeType: string;
	size: number;
	src: string | null;
	href?: string;
	onRemove?: () => void;
}) {
	const image = mimeType.startsWith("image/") && src;
	const body = image ? (
		<img className="attachment-thumb" src={src} alt={name} />
	) : (
		<span className="attachment-file">
			<FileText size={16} aria-hidden />
			<span className="attachment-meta">
				<span className="attachment-name">{name}</span>
				<span className="attachment-size">{formatSize(size)}</span>
			</span>
		</span>
	);
	return (
		<span className={`attachment ${image ? "attachment-image" : ""}`} title={name}>
			{href ? <a href={href} target="_blank" rel="noreferrer">{body}</a> : body}
			{onRemove && (
				<button type="button" className="attachment-remove" aria-label={`Remove ${name}`} title="Remove" onClick={onRemove}>
					<X size={12} />
				</button>
			)}
		</span>
	);
}
