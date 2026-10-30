/** CLI argv dispatch: init | serve | help | --version (step 2 of KYOSHI_PLAN.md). */
import { spawn } from "node:child_process";
import pkg from "../../package.json";
import type { KyoshiServer } from "../server/http.ts";
import { startServer } from "../server/http.ts";
import { acquireLock, findWorkspace, initWorkspace, releaseLock } from "../server/workspace.ts";

const HELP = `kyoshi — per-workspace notebook teacher

Usage:
  kyoshi init [dir]     Create .kyoshi/ in dir (default: current directory)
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
		if (a === "--port") {
			const v = argv[++i];
			if (v === undefined) fail("--port requires a number");
			flags.set("port", v);
		} else if (a.startsWith("--port=")) {
			flags.set("port", a.slice("--port=".length));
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

async function cmdInit(dirArg: string | undefined): Promise<void> {
	const dir = dirArg ? (dirArg.startsWith("/") ? dirArg : `${process.cwd()}/${dirArg}`) : process.cwd();
	const result = await initWorkspace(dir);
	if (result.status === "refused") {
		fail(`Refusing to init in ${dir}: pick a folder of course material.`);
	}
	console.log(
		result.status === "created"
			? `Initialized kyoshi workspace in ${result.kyoshiDir}`
			: `Kyoshi workspace already exists at ${result.kyoshiDir}`,
	);
	process.exit(0);
}

async function cmdServe(flags: Map<string, string>): Promise<void> {
	const ws = await findWorkspace(process.cwd());
	if (!ws) {
		fail("No kyoshi workspace found. Run `kyoshi init` in your course folder.");
	}
	const ompBin = process.env.KYOSHI_OMP_BIN ?? Bun.which("omp");
	if (!ompBin) {
		fail("omp not found on PATH. Install oh-my-pi: https://github.com/can1357/oh-my-pi");
	}

	const basePort = (() => {
		if (flags.has("port")) {
			const n = Number(flags.get("port"));
			if (!Number.isInteger(n) || n < 1 || n > 65535) fail(`Invalid port ${flags.get("port")}`);
			return n;
		}
		return ws.config.port;
	})();

	let server: KyoshiServer | undefined;
	let portUsed = 0;
	for (let offset = 0; offset < 20; offset++) {
		try {
			server = await startServer({
				root: ws.root,
				kyoshiDir: ws.kyoshiDir,
				config: { model: ws.config.model, thinking: ws.config.thinking, port: basePort + offset },
				ompBin,
			});
			portUsed = server.port;
			break;
		} catch (err) {
			const msg = String(err);
			if (!msg.includes("EADDRINUSE") && !msg.includes("Address already in use")) throw err;
		}
	}
	if (!server) fail(`No free port found in ${basePort}-${basePort + 19}`);

	const url = `http://127.0.0.1:${portUsed}`;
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
			await cmdInit(positional[0]);
			return 0;
		case "serve":
			await cmdServe(flags);
			return 0;
		default:
			fail(`Unknown command ${command}\n\n${HELP}`);
	}
}
