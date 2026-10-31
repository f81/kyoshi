import { existsSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export interface KyoshiConfig {
	version: 1;
	model: string | null;
	thinking: string;
	port: number;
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

const DEFAULT_CONFIG: KyoshiConfig = { version: 1, model: null, thinking: "medium", port: 4777 };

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
	return parsed as KyoshiConfig;
}

/** Rewrites the workspace's default model and thinking level, keeping every other config field. */
export async function writeAgentDefaults(
	kyoshiDir: string,
	defaults: { model: string | null; thinking: string },
): Promise<void> {
	const config = { ...(await readConfig(kyoshiDir)), model: defaults.model, thinking: defaults.thinking };
	const file = configPath(kyoshiDir);
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	await writeFile(tmp, JSON.stringify(config, null, 2) + "\n");
	await rename(tmp, file);
}

export async function initWorkspace(dir: string): Promise<InitResult> {
	const root = path.resolve(dir);
	if (root === "/" || root === homedir()) {
		return { status: "refused", root };
	}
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
		await writeFile(configPath(kyoshiDir), JSON.stringify(DEFAULT_CONFIG, null, 2) + "\n", {
			flag: "wx",
		});
	} catch {
		// never overwrite an existing config.json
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
