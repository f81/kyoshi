import { existsSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { AGENT_COMMAND_MAX_LENGTH } from "../shared/workspace-agent.ts";

export interface KyoshiConfig {
	version: 1;
	model: string | null;
	thinking: string;
	port: number;
	/** Command (plus arguments) that speaks ACP for this workspace; null until one is chosen. */
	agentCommand: string | null;
}

export interface InitResult {
	status: "created" | "exists" | "refused";
	root: string;
	kyoshiDir?: string;
}

export interface Workspace {
	root: string;
	kyoshiDir: string;
	config: KyoshiConfig;
}

export interface LockResult {
	ok: boolean;
	url?: string;
}

const DEFAULT_CONFIG: KyoshiConfig = {
	version: 1,
	model: null,
	thinking: "medium",
	port: 4777,
	agentCommand: null,
};

/** Validates an agent command: a non-empty, trimmed string of at most 4096
 * characters without NUL bytes. Throws a message the UI can show. */
export function normalizeAgentCommand(value: unknown): string {
	if (typeof value !== "string") throw new Error("agentCommand must be a string");
	const command = value.trim();
	if (command.length === 0) throw new Error("agentCommand must not be empty");
	if (command.length > AGENT_COMMAND_MAX_LENGTH) {
		throw new Error(`agentCommand must be at most ${AGENT_COMMAND_MAX_LENGTH} characters`);
	}
	if (command.includes("\u0000")) throw new Error("agentCommand must not contain NUL characters");
	return command;
}

function configPath(kyoshiDir: string): string {
	return path.join(kyoshiDir, "config.json");
}

export async function readConfig(kyoshiDir: string): Promise<KyoshiConfig> {
	const file = configPath(kyoshiDir);
	let raw: string;
	try {
		raw = await readFile(file, "utf8");
	} catch (err) {
		throw new Error(`Cannot read kyoshi config at ${file}: ${String(err)}`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new Error(`Invalid JSON in ${file}`);
	}
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		!("version" in parsed) ||
		parsed.version !== 1
	) {
		throw new Error(`Unsupported kyoshi config version in ${file}`);
	}
	// A missing or null command means no agent has been chosen yet. A command that
	// is present but malformed is a real error, reported against the file.
	const stored = "agentCommand" in parsed ? parsed.agentCommand : null;
	let agentCommand: string | null = null;
	if (stored !== null && stored !== undefined) {
		try {
			agentCommand = normalizeAgentCommand(stored);
		} catch (err) {
			throw new Error(`Invalid agentCommand in ${file}: ${(err as Error).message}`);
		}
	}
	// Version already checked; the remaining fields are the config boundary.
	const config = parsed as Omit<KyoshiConfig, "agentCommand">;
	return { ...config, agentCommand };
}

/** Writers queue per config file so concurrent read-modify-write cycles
 * (defaults and the agent command) cannot lose each other's fields. */
const writeQueues = new Map<string, Promise<void>>();

async function writeConfigFile(kyoshiDir: string, config: KyoshiConfig): Promise<void> {
	const file = configPath(kyoshiDir);
	const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
	await writeFile(tmp, JSON.stringify(config, null, 2) + "\n");
	await rename(tmp, file);
}

function writeConfig(kyoshiDir: string, mutate: (config: KyoshiConfig) => KyoshiConfig): Promise<void> {
	const key = path.resolve(kyoshiDir);
	const previous = writeQueues.get(key) ?? Promise.resolve();
	const run = previous
		.catch(() => {
			// A failed earlier write must not block later ones.
		})
		.then(async () => {
			await writeConfigFile(key, mutate(await readConfig(key)));
		});
	writeQueues.set(key, run);
	return run.finally(() => {
		if (writeQueues.get(key) === run) writeQueues.delete(key);
	});
}

/** Rewrites the workspace's default model and thinking level, keeping every other config field. */
export async function writeAgentDefaults(
	kyoshiDir: string,
	defaults: { model: string | null; thinking: string },
): Promise<void> {
	await writeConfig(kyoshiDir, (config) => ({
		...config,
		model: defaults.model,
		thinking: defaults.thinking,
	}));
}

/** Rewrites the workspace's agent command, keeping every other config field.
 * `kyoshiDir` is the workspace's `.kyoshi` directory, like `writeAgentDefaults`. */
export async function writeAgentCommand(kyoshiDir: string, command: string): Promise<void> {
	const agentCommand = normalizeAgentCommand(command);
	await writeConfig(kyoshiDir, (config) => ({ ...config, agentCommand }));
}

/** Creates `.kyoshi/` in `dir`. `agentCommand` is written into a new config, or replaces the
 * command of an existing one; every other existing field is kept. */
export async function initWorkspace(dir: string, agentCommand?: string): Promise<InitResult> {
	const root = path.resolve(dir);
	if (root === "/" || root === homedir()) {
		return { status: "refused", root };
	}
	const command = agentCommand === undefined ? null : normalizeAgentCommand(agentCommand);
	const kyoshiDir = path.join(root, ".kyoshi");
	const status = existsSync(path.join(kyoshiDir, "config.json")) ? "exists" : "created";
	await mkdir(path.join(kyoshiDir, "notebooks"), { recursive: true });
	await mkdir(path.join(kyoshiDir, "sessions"), { recursive: true });
	const gitignore = path.join(kyoshiDir, ".gitignore");
	try {
		await writeFile(gitignore, "*\n", { flag: "wx" });
	} catch {
		// already present
	}
	try {
		await writeFile(configPath(kyoshiDir), JSON.stringify({ ...DEFAULT_CONFIG, agentCommand: command }, null, 2) + "\n", {
			flag: "wx",
		});
	} catch {
		// never overwrite an existing config.json; only its command changes on request
		if (command !== null) await writeAgentCommand(kyoshiDir, command);
	}
	return { status, root, kyoshiDir };
}

export async function findWorkspace(cwd: string): Promise<Workspace | null> {
	let dir = path.resolve(cwd);
	for (;;) {
		const kyoshiDir = path.join(dir, ".kyoshi");
		try {
			await readFile(configPath(kyoshiDir), "utf8");
		} catch {
			const parent = path.dirname(dir);
			if (parent === dir) return null;
			dir = parent;
			continue;
		}
		const config = await readConfig(kyoshiDir);
		return { root: dir, kyoshiDir, config };
	}
}

function lockPath(kyoshiDir: string): string {
	return path.join(kyoshiDir, "server.lock");
}

export async function acquireLock(kyoshiDir: string, url: string): Promise<LockResult> {
	const file = lockPath(kyoshiDir);
	let existing: { pid?: number; url?: string } | null = null;
	try {
		existing = JSON.parse(await readFile(file, "utf8"));
	} catch {
		existing = null;
	}
	if (existing && typeof existing.pid === "number") {
		let alive = true;
		try {
			process.kill(existing.pid, 0);
		} catch (err) {
			alive = (err as NodeJS.ErrnoException).code === "EPERM";
		}
		if (alive && existing.pid !== process.pid) {
			return { ok: false, url: existing.url };
		}
	}
	await writeFile(file, JSON.stringify({ pid: process.pid, url }));
	return { ok: true };
}

export async function releaseLock(kyoshiDir: string): Promise<void> {
	const file = lockPath(kyoshiDir);
	try {
		const existing = JSON.parse(await readFile(file, "utf8")) as { pid?: number };
		if (existing && existing.pid === process.pid) {
			await unlink(file);
		}
	} catch {
		// absent or unreadable: nothing to release
	}
}
