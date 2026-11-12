/** CLI argv dispatch: init | serve | help | --version (step 2 of KYOSHI_PLAN.md). */
import { spawn } from "node:child_process";
import pkg from "../../package.json";
import type { KyoshiServer } from "../server/http.ts";
import { startServer } from "../server/http.ts";
import { acquireLock, findWorkspace, initWorkspace, releaseLock, type InitResult } from "../server/workspace.ts";

const HELP = `kyoshi — per-workspace notebook teacher

Usage:
  kyoshi init [dir] [--agent "<command>"]
                        Create .kyoshi/ in dir (default: current directory).
                        --agent sets the ACP agent command, e.g. "opencode acp";
                        without it, choose an agent in the web app.
  kyoshi serve [--port N] [--open]
                        Serve the notebook web app for this workspace
  kyoshi help           Show this help
  kyoshi --version      Show version`;

function fail(message: string, code = 1): never {
	console.error(message);
	process.exit(code);
}

function parseArgs(argv: string[]): { flags: Map<string, string>; positional: string[] } {
	const flags = new Map<string, string>();
	const positional: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]!;
		const valued = ["port", "agent"].find((name) => a === `--${name}` || a.startsWith(`--${name}=`));
		if (valued) {
			const v = a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[++i];
			if (v === undefined) fail(`--${valued} requires a value`);
			flags.set(valued, v);
		} else if (a === "--open") {
			flags.set("open", "1");
		} else if (a.startsWith("-")) {
			fail(`Unknown option ${a}\n\n${HELP}`);
		} else {
			positional.push(a);
		}
	}
	return { flags, positional };
}

async function cmdInit(dirArg: string | undefined, agentCommand: string | undefined): Promise<void> {
	const dir = dirArg ? (dirArg.startsWith("/") ? dirArg : `${process.cwd()}/${dirArg}`) : process.cwd();
	let result: InitResult;
	try {
		result = await initWorkspace(dir, agentCommand);
	} catch (error) {
		fail(error instanceof Error ? error.message : String(error));
	}
	if (result.status === "refused") {
		fail(`Refusing to init in ${dir}: pick a folder of course material.`);
	}
	console.log(
		result.status === "created"
			? `Initialized kyoshi workspace in ${result.kyoshiDir}`
			: `Kyoshi workspace already exists at ${result.kyoshiDir}`,
	);
	if (agentCommand !== undefined) console.log(`Agent command: ${agentCommand.trim()}`);
	else if (result.status === "created") console.log("No agent chosen yet: `kyoshi serve` will ask you to pick one.");
	process.exit(0);
}

async function cmdServe(flags: Map<string, string>): Promise<void> {
	const ws = await findWorkspace(process.cwd());
	if (!ws) {
		fail("No kyoshi workspace found. Run `kyoshi init` in your course folder.");
	}

	const basePort = (() => {
		if (flags.has("port")) {
			const n = Number(flags.get("port"));
			if (!Number.isInteger(n) || n < 1 || n > 65535) fail(`Invalid port ${flags.get("port")}`);
			return n;
		}
		return ws.config.port;
	})();

	// Try the preferred port and the next 19, then let the OS pick any free one.
	const candidates = Array.from({ length: 20 }, (_, i) => basePort + i).filter((p) => p <= 65535);
	candidates.push(0);
	let server: KyoshiServer | undefined;
	for (const port of candidates) {
		try {
			server = await startServer({ root: ws.root, kyoshiDir: ws.kyoshiDir, config: { ...ws.config, port } });
			break;
		} catch (err) {
			// Bun's message is "Failed to start server. Is port N in use?"; the code is the reliable signal.
			const inUse = err instanceof Error && "code" in err && err.code === "EADDRINUSE";
			if (!inUse) throw err;
		}
	}
	if (!server) fail("No free port found");
	if (server.port !== basePort) console.log(`Port ${basePort} is in use; using ${server.port}`);

	const url = `http://127.0.0.1:${server.port}`;
	const lock = await acquireLock(ws.kyoshiDir, url);
	if (!lock.ok) {
		server.shutdown();
		fail(`kyoshi is already serving this workspace at ${lock.url}`);
	}

	console.log(`Kyoshi serving ${ws.root} at ${url}`);

	if (flags.has("open")) {
		const opener = process.platform === "darwin" ? "open" : "xdg-open";
		spawn(opener, [url], { stdio: "ignore" }).unref();
	}

	let closing = false;
	const shutdown = async () => {
		if (closing) return;
		closing = true;
		await releaseLock(ws.kyoshiDir);
		server!.shutdown();
		process.exit(0);
	};
	process.on("SIGINT", () => void shutdown());
	process.on("SIGTERM", () => void shutdown());
	process.on("exit", () => {
		if (!closing) {
			server?.shutdown();
		}
	});
	await new Promise(() => {});
}

export async function main(argv: string[]): Promise<number> {
	const [command, ...rest] = argv;
	const { flags, positional } = parseArgs(rest);
	switch (command) {
		case undefined:
		case "help":
		case "--help":
		case "-h":
			console.log(HELP);
			return 0;
		case "--version":
		case "-v":
			console.log(pkg.version);
			return 0;
		case "init":
			if (flags.has("port") || flags.has("open")) fail(`init takes only [dir] and --agent\n\n${HELP}`);
			await cmdInit(positional[0], flags.get("agent"));
			return 0;
		case "serve":
			if (flags.has("agent")) fail(`serve does not take --agent; run \`kyoshi init --agent "<command>"\` or choose one in the web app.`);
			await cmdServe(flags);
			return 0;
		default:
			fail(`Unknown command ${command}\n\n${HELP}`);
	}
}
