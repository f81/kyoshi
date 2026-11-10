/** Agent list client: lists the agents in Kyoshi's own `agents.json` (hosted in the Kyoshi
 * GitHub repo, seeded from the ACP registry and maintained by hand) with the command that runs
 * each one on this machine. Kyoshi never installs or downloads agents: a listed agent runs only
 * when its CLI is already on PATH, and is reported as not installed otherwise.
 *
 * - npm agents run through the executable their package installs (`npx.bin`).
 * - Binary agents run through the basename of this platform's `cmd`.
 * - Python agents run through `uvx`, which fetches the package itself.
 * - `system` agents run through their listed executable. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { RegistryAgent } from "../shared/workspace-agent.ts";

/** The maintained agent list, served from the repo's default branch. */
export const AGENTS_URL = "https://raw.githubusercontent.com/f81/kyoshi/main/agents.json";

/** The copy shipped with this Kyoshi install, used when the hosted list can't be fetched. */
const BUNDLED_AGENTS = fileURLToPath(new URL("../../agents.json", import.meta.url));

/** The list is re-fetched at most this often. */
const CACHE_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;

type Env = Record<string, string>;
/** An executable with the arguments and environment that start it in ACP mode. */
type Launch = { args: string[]; env: Env };
type PackageDistribution = Launch & { package: string };
/** An npm distribution; `bin` is the executable the package installs. */
type NpmDistribution = Launch & { bin: string };
type BinaryTarget = Launch & { cmd: string };

/** One `agents.json` entry: the ACP registry's agent format plus `npx.bin` and `system`. */
export interface RegistryEntry {
	id: string;
	name: string;
	/** Empty when the list has none. */
	version: string;
	description?: string;
	website?: string;
	repository?: string;
	distribution: {
		npx?: NpmDistribution;
		uvx?: PackageDistribution;
		binary?: Record<string, BinaryTarget>;
		/** A CLI installed by its publisher's own installer. */
		system?: Launch & { executable: string };
	};
}

export interface AgentRegistryOptions {
	/** Agent list URL; defaults to AGENTS_URL. */
	url?: string;
	/** PATH lookup; returns the executable's path or null. */
	which?: (command: string) => string | null;
	/** Platform key, e.g. `darwin-aarch64`; null when unsupported. */
	platform?: string | null;
}

/** This machine's registry platform key, e.g. `darwin-aarch64` or `linux-x86_64`. */
export function currentPlatform(): string | null {
	const os = { darwin: "darwin", linux: "linux", win32: "windows" }[process.platform as string];
	const arch = { arm64: "aarch64", x64: "x86_64" }[process.arch as string];
	return os && arch ? `${os}-${arch}` : null;
}

/** Quotes one argument so `splitAgentCommand` reads it back unchanged. */
export function quoteArg(arg: string): string {
	if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
	return `'${arg.replaceAll("'", `'\\''`)}'`;
}

/** A command line, with registry-specified environment variables set through `env`. */
function commandLine(executable: string, launch: Launch): string {
	const assignments = Object.entries(launch.env).map(([name, value]) => `${name}=${value}`);
	return [...(assignments.length ? ["env", ...assignments] : []), executable, ...launch.args].map(quoteArg).join(" ");
}

/** Narrows parsed JSON to an object whose fields can be read and checked. */
function record(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function args(value: unknown): string[] | null {
	if (value === undefined) return [];
	return Array.isArray(value) && value.every((arg) => typeof arg === "string") ? value : null;
}

function env(value: unknown): Env | null {
	if (value === undefined) return {};
	const fields = record(value);
	if (!fields) return null;
	const out: Env = {};
	for (const [name, v] of Object.entries(fields)) {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || typeof v !== "string") return null;
		out[name] = v;
	}
	return out;
}

/** The non-empty string field `key` plus the entry's `args` and `env`, or null when malformed. */
function launch<K extends string>(value: unknown, key: K): (Launch & Record<K, string>) | null {
	const fields = record(value);
	const named = fields?.[key];
	if (typeof named !== "string" || !named) return null;
	const argv = args(fields!.args);
	const vars = env(fields!.env);
	return argv && vars ? ({ [key]: named, args: argv, env: vars } as Launch & Record<K, string>) : null;
}

/** Keeps well-formed entries; an entry without a `distribution` is a manual one (no known launch command). */
export function parseRegistry(data: unknown): RegistryEntry[] {
	const agents = record(data)?.agents;
	if (!Array.isArray(agents)) throw new Error("the agent list has no agents array");
	const entries: RegistryEntry[] = [];
	for (const raw of agents) {
		const entry = record(raw);
		if (!entry) continue;
		const { id, version, name } = entry;
		if (typeof id !== "string" || !id || typeof name !== "string") continue;
		const dist = record(entry.distribution) ?? {};
		const distribution: RegistryEntry["distribution"] = {};
		const npx = launch(dist.npx, "bin");
		if (npx && /^[\w.@+-]+$/.test(npx.bin)) distribution.npx = npx;
		const uvx = launch(dist.uvx, "package");
		if (uvx) distribution.uvx = uvx;
		const targets = Object.entries(record(dist.binary) ?? {}).flatMap(([platform, target]) => {
			const parsed = launch(target, "cmd");
			return parsed ? [[platform, parsed] as const] : [];
		});
		if (targets.length) distribution.binary = Object.fromEntries(targets);
		const system = launch(dist.system, "executable");
		if (system) distribution.system = system;
		// A declared distribution that doesn't parse is a broken entry, not a manual one.
		if (Object.keys(dist).length > 0 && Object.keys(distribution).length === 0) continue;
		const text = (value: unknown) => (typeof value === "string" ? value : undefined);
		entries.push({
			id,
			name,
			version: typeof version === "string" ? version : "",
			description: text(entry.description),
			website: text(entry.website),
			repository: text(entry.repository),
			distribution,
		});
	}
	return entries.sort((a, b) => a.name.localeCompare(b.name));
}

export class AgentRegistry {
	private readonly url: string;
	private readonly which: (command: string) => string | null;
	private readonly platform: string | null;
	private cache: { at: number; entries: RegistryEntry[] } | null = null;
	private loading: Promise<RegistryEntry[]> | null = null;

	constructor(options: AgentRegistryOptions = {}) {
		this.url = options.url ?? AGENTS_URL;
		this.which = options.which ?? ((command) => Bun.which(command));
		this.platform = options.platform === undefined ? currentPlatform() : options.platform;
	}

	/** The agent list, fetched at most once per hour. When the hosted list can't be fetched, the
	 * copy shipped with this install is used (and the fetch is retried on the next call). */
	async entries(): Promise<RegistryEntry[]> {
		if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.entries;
		this.loading ??= (async () => {
			try {
				const response = await fetch(this.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				const entries = parseRegistry(await response.json());
				this.cache = { at: Date.now(), entries };
				return entries;
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				console.error(`kyoshi: couldn't fetch the agent list from ${this.url} (${reason}); using the bundled copy`);
				try {
					return parseRegistry(JSON.parse(await readFile(BUNDLED_AGENTS, "utf8")));
				} catch (bundled) {
					throw new Error(`Couldn't load the agent list: ${reason}; bundled copy: ${bundled instanceof Error ? bundled.message : String(bundled)}`);
				}
			} finally {
				this.loading = null;
			}
		})();
		return this.loading;
	}

	async list(): Promise<RegistryAgent[]> {
		return (await this.entries()).map((entry) => this.describe(entry));
	}

	private target(entry: RegistryEntry): BinaryTarget | null {
		const targets = entry.distribution.binary;
		if (!targets || !this.platform) return null;
		return targets[this.platform] ?? targets[`${this.platform}-musl`] ?? null;
	}

	private describe(entry: RegistryEntry): RegistryAgent {
		const homepage = entry.website ?? entry.repository ?? null;
		const base = { id: entry.id, name: entry.name, version: entry.version, description: entry.description ?? "", homepage };
		/** Runs `executable` from PATH, or reports it as not installed. */
		const onPath = (distribution: "npm" | "binary" | "system", executable: string, how: Launch): RegistryAgent =>
			this.which(executable)
				? { ...base, distribution, command: commandLine(executable, how), missing: null, unavailable: null }
				: {
						...base,
						distribution,
						command: null,
						missing: executable,
						unavailable: `${executable} is not installed${homepage ? `; get it from ${homepage}` : ""}`,
					};
		const { npx, uvx, system } = entry.distribution;
		if (system) return onPath("system", system.executable, system);
		if (npx) return onPath("npm", npx.bin, npx);
		const target = this.target(entry);
		if (target) return onPath("binary", path.posix.basename(target.cmd), target);
		if (uvx) {
			const ready = this.which("uvx") !== null;
			return {
				...base,
				distribution: "python",
				command: ready ? commandLine("uvx", { ...uvx, args: [uvx.package, ...uvx.args] }) : null,
				missing: ready ? null : "uvx",
				unavailable: ready ? null : "needs uv (the uvx command) on PATH",
			};
		}
		if (entry.distribution.binary) {
			return {
				...base,
				distribution: "binary",
				command: null,
				missing: null,
				unavailable: `no build for ${this.platform ?? `${process.platform}-${process.arch}`}`,
			};
		}
		return {
			...base,
			distribution: "manual",
			command: null,
			missing: null,
			unavailable: "no launch command is listed yet; enter its ACP command below",
		};
	}
}
