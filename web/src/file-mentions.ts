import type { AgentCommand } from "@shared/types";
import type { SourceFile } from "./api";

export interface FileMention {
	start: number;
	end: number;
	query: string;
}

/** Only a standalone @ at the caret opens the picker, never email addresses or completed quoted references. */
export function fileMentionAt(text: string, start: number, end = start): FileMention | null {
	if (start !== end) return null;
	const match = /(?:^|\s)@([^@\n"`]*)$/.exec(text.slice(0, start));
	if (!match) return null;
	const query = match[1]!;
	// Replace the rest of the current token too when completing in its middle.
	const suffix = /^[^\s@"`]*/.exec(text.slice(start))![0];
	return { start: start - query.length - 1, end: start + suffix.length, query };
}

export function insertFileMention(text: string, mention: FileMention, path: string): { text: string; caret: number } {
	const reference = `@${JSON.stringify(path)}`;
	const after = text.slice(mention.end);
	const inserted = reference + (after.startsWith(" ") ? "" : " ");
	return {
		text: text.slice(0, mention.start) + inserted + after,
		caret: mention.start + reference.length + 1,
	};
}

/** A / at the very start of the draft opens the command picker while the caret is in the command name. */
export function slashCommandAt(text: string, start: number, end = start): FileMention | null {
	if (start !== end) return null;
	const match = /^\/(\S*)$/.exec(text.slice(0, start));
	if (!match) return null;
	const suffix = /^\S*/.exec(text.slice(start))![0];
	return { start: 0, end: start + suffix.length, query: match[1]! };
}

export function insertSlashCommand(text: string, mention: FileMention, name: string): { text: string; caret: number } {
	const after = text.slice(mention.end);
	const inserted = `/${name}` + (after.startsWith(" ") ? "" : " ");
	return { text: inserted + after, caret: name.length + 2 };
}

/** Name prefixes first, then names containing the query; agent order within each. */
export function matchingCommands(commands: AgentCommand[], query: string): AgentCommand[] {
	const search = query.toLowerCase();
	const prefix: AgentCommand[] = [];
	const inner: AgentCommand[] = [];
	for (const command of commands) {
		const name = command.name.toLowerCase();
		if (name.startsWith(search)) prefix.push(command);
		else if (name.includes(search)) inner.push(command);
	}
	return [...prefix, ...inner];
}

export interface MentionTarget {
	path: string;
	folder: boolean;
}

/** Every listed file plus each folder holding one (bare path, no trailing slash). */
export function mentionTargets(files: SourceFile[]): MentionTarget[] {
	const targets: MentionTarget[] = [];
	const folders = new Set<string>();
	for (const { path } of files) {
		targets.push({ path, folder: false });
		for (let cut = path.indexOf("/"); cut !== -1; cut = path.indexOf("/", cut + 1)) folders.add(path.slice(0, cut));
	}
	for (const path of folders) targets.push({ path, folder: true });
	return targets;
}

/** Filename matches precede directory matches; subsequences support abbreviated paths. */
export function matchingFiles<T extends { path: string }>(files: T[], query: string): T[] {
	const search = query.trim().toLowerCase();
	const words = search.split(/\s+/);
	const ranked: { file: T; rank: number }[] = [];
	for (const file of files) {
		const path = file.path.toLowerCase();
		const name = path.slice(path.lastIndexOf("/") + 1);
		let rank: number;
		if (!search || name.startsWith(search)) rank = 0;
		else if (name.includes(search)) rank = 1;
		else if (words.every((word) => path.includes(word))) rank = 2;
		else {
			let position = 0;
			for (const char of search) {
				const found = path.indexOf(char, position);
				if (found === -1) { position = -1; break; }
				position = found + 1;
			}
			if (position === -1) continue;
			rank = 3;
		}
		ranked.push({ file, rank });
	}
	ranked.sort((a, b) => a.rank - b.rank || a.file.path.localeCompare(b.file.path));
	return ranked.map(({ file }) => file);
}
