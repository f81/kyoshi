import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { openSource, listSources } from "../src/server/sources.ts";
import {
	findWorkspace,
	initWorkspace,
	normalizeAgentCommand,
	readConfig,
	writeAgentCommand,
	writeAgentDefaults,
} from "../src/server/workspace.ts";

async function tmp(): Promise<string> {
	return mkdtemp(path.join(tmpdir(), "kyoshi-ws-"));
}

describe("initWorkspace", () => {
	test("creates structure and is idempotent", async () => {
		const root = await tmp();
		try {
			const first = await initWorkspace(root);
			expect(first.status).toBe("created");
			expect(first.kyoshiDir).toBe(path.join(root, ".kyoshi"));
			expect(await readFile(path.join(root, ".kyoshi", ".gitignore"), "utf8")).toBe("*\n");

			await writeFile(path.join(root, ".kyoshi", "config.json"), "CUSTOM");
			const second = await initWorkspace(root);
			expect(second.status).toBe("exists");
			expect(await readFile(path.join(root, ".kyoshi", "config.json"), "utf8")).toBe("CUSTOM");
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("an --agent command seeds a new config and replaces only the command of an existing one", async () => {
		const root = await tmp();
		try {
			await initWorkspace(root);
			expect((await readConfig(path.join(root, ".kyoshi"))).agentCommand).toBeNull();
			await writeAgentDefaults(path.join(root, ".kyoshi"), { model: "p/m", thinking: "high" });
			await initWorkspace(root, "  opencode acp ");
			const config = await readConfig(path.join(root, ".kyoshi"));
			expect(config.agentCommand).toBe("opencode acp");
			expect(config.model).toBe("p/m");
			expect(config.thinking).toBe("high");
			await expect(initWorkspace(root, "  ")).rejects.toThrow("agentCommand");
			expect((await readConfig(path.join(root, ".kyoshi"))).agentCommand).toBe("opencode acp");
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("refuses home and filesystem root", async () => {
		for (const dir of [homedir(), "/"]) {
			const res = await initWorkspace(dir);
			expect(res.status).toBe("refused");
			expect(res.root).toBe(dir);
		}
	});
});

describe("findWorkspace", () => {
	test("walks up to the workspace root", async () => {
		const root = await tmp();
		try {
			await mkdir(path.join(root, ".kyoshi"), { recursive: true });
			await writeFile(
				path.join(root, ".kyoshi", "config.json"),
				JSON.stringify({ version: 1, model: null, thinking: "medium", port: 4777 }),
			);
			const deep = path.join(root, "a", "b");
			await mkdir(deep, { recursive: true });
			const ws = await findWorkspace(deep);
			expect(ws?.root).toBe(root);
			expect(ws?.config.port).toBe(4777);
			expect(await findWorkspace(await tmp())).toBeNull();
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("readConfig throws naming the file", async () => {
		const root = await tmp();
		try {
			const dir = path.join(root, ".kyoshi");
			await mkdir(dir, { recursive: true });
			await writeFile(path.join(dir, "config.json"), "{nope");
			let message = "";
			try {
				await readConfig(dir);
			} catch (err) {
				message = String((err as Error).message);
			}
			expect(message).toContain(path.join(dir, "config.json"));
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});

describe("agentCommand", () => {
	test("configs without one, or with null, have no agent until one is chosen", async () => {
		const root = await tmp();
		try {
			const dir = path.join(root, ".kyoshi");
			await mkdir(dir, { recursive: true });
			const base = { version: 1, model: null, thinking: "medium", port: 4777 };
			await writeFile(path.join(dir, "config.json"), JSON.stringify(base));
			expect((await readConfig(dir)).agentCommand).toBeNull();
			await writeFile(path.join(dir, "config.json"), JSON.stringify({ ...base, agentCommand: null }));
			const config = await readConfig(dir);
			expect(config.agentCommand).toBeNull();
			expect(config.model).toBeNull();
			expect(config.port).toBe(4777);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("invalid commands are rejected naming the config file", async () => {
		const root = await tmp();
		try {
			const dir = path.join(root, ".kyoshi");
			await mkdir(dir, { recursive: true });
			const file = path.join(dir, "config.json");
			const base = { version: 1, model: null, thinking: "medium", port: 4777 };
			for (const agentCommand of ["", "   ", 42, "omp\u0000acp", "x".repeat(4097)]) {
				await writeFile(file, JSON.stringify({ ...base, agentCommand }));
				let message = "";
				try {
					await readConfig(dir);
				} catch (err) {
					message = String((err as Error).message);
				}
				expect(message).toContain(file);
				expect(message).toContain("agentCommand");
			}
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("normalizeAgentCommand trims and enforces limits", () => {
		expect(normalizeAgentCommand("  omp   acp ")).toBe("omp   acp");
		expect(normalizeAgentCommand("x".repeat(4096))).toBe("x".repeat(4096));
		expect(normalizeAgentCommand("opencode acp")).toBe("opencode acp");
		for (const bad of ["", " \t ", 42, null, "omp\u0000acp", "x".repeat(4097)]) {
			expect(() => normalizeAgentCommand(bad)).toThrow();
		}
	});

	test("saving a command keeps the rest of the config", async () => {
		const root = await tmp();
		try {
			await initWorkspace(root);
			const dir = path.join(root, ".kyoshi");
			await writeAgentDefaults(dir, { model: "provider/model", thinking: "high" });
			await writeAgentCommand(dir, "  opencode   acp ");
			const config = await readConfig(dir);
			expect(config.agentCommand).toBe("opencode   acp");
			expect(config.model).toBe("provider/model");
			expect(config.thinking).toBe("high");
			expect(config.port).toBe(4777);
			expect(config.version).toBe(1);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("concurrent defaults and command writes keep both", async () => {
		const root = await tmp();
		try {
			const dir = path.join(root, ".kyoshi");
			await mkdir(dir, { recursive: true });
			await writeFile(
				path.join(dir, "config.json"),
				JSON.stringify({ version: 1, model: null, thinking: "medium", port: 4777 }),
			);
			for (let i = 0; i < 5; i++) {
				await Promise.all([
					writeAgentDefaults(dir, { model: `provider/m${i}`, thinking: i % 2 ? "high" : "low" }),
					writeAgentCommand(dir, `agent-${i} acp`),
				]);
			}
			const config = await readConfig(dir);
			expect(config.model).toBe("provider/m4");
			expect(config.thinking).toBe("low");
			expect(config.agentCommand).toBe("agent-4 acp");
			expect(config.port).toBe(4777);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("workspaces keep their own command", async () => {
		const a = await tmp();
		const b = await tmp();
		try {
			await initWorkspace(a);
			await initWorkspace(b);
			const dirA = path.join(a, ".kyoshi");
			const dirB = path.join(b, ".kyoshi");
			await Promise.all([
				writeAgentCommand(dirA, "opencode acp"),
				writeAgentCommand(dirB, "grok agent stdio"),
			]);
			expect((await readConfig(dirA)).agentCommand).toBe("opencode acp");
			expect((await readConfig(dirB)).agentCommand).toBe("grok agent stdio");
			expect((await readConfig(dirA)).model).toBeNull();
		} finally {
			await rm(a, { recursive: true, force: true });
			await rm(b, { recursive: true, force: true });
		}
	});
});

describe("sources guard", () => {
	test("rejects escapes, dot paths and outside symlinks", async () => {
		const root = await tmp();
		try {
			const outside = await tmp();
			await writeFile(path.join(outside, "x"), "secret");
			await mkdir(path.join(root, ".kyoshi"), { recursive: true });
			await writeFile(path.join(root, ".kyoshi", "config.json"), "{}");
			await symlink(path.join(outside, "x"), path.join(root, "leak.md"));
			await symlink(path.join(root, ".kyoshi", "config.json"), path.join(root, "visible-config.json"));

			expect(await openSource(root, "../x")).toBeNull();
			expect(await openSource(root, ".kyoshi/config.json")).toBeNull();
			expect(await openSource(root, "leak.md")).toBeNull();
			expect(await openSource(root, "visible-config.json")).toBeNull();
			expect(await openSource(root, "missing.md")).toBeNull();

			await writeFile(path.join(root, "notes.md"), "# hi");
			const ok = await openSource(root, "notes.md");
			expect(ok).not.toBeNull();
			expect(await ok!.text()).toBe("# hi");

			const listing = await listSources(root);
			expect(listing.files.some((f) => f.path.startsWith(".kyoshi"))).toBe(false);
			expect(listing.files.some((f) => f.path === "notes.md")).toBe(true);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
