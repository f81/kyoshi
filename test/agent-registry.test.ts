import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { AgentRegistry, parseRegistry } from "../src/server/agent-registry.ts";

const PLATFORM = "darwin-aarch64";
let server: Bun.Server<undefined>;
let registry: unknown;

function entry(id: string, binary: Record<string, unknown>) {
	return { id, name: id, version: "1.0.0", description: `${id} agent`, distribution: { binary } };
}

beforeAll(() => {
	server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch(req) {
			if (new URL(req.url).pathname === "/registry.json") return Response.json(registry);
			return new Response("not found", { status: 404 });
		},
	});
});

afterAll(() => {
	server.stop(true);
});

function client(which: (command: string) => string | null = () => null, url = `http://127.0.0.1:${server.port}/registry.json`) {
	return new AgentRegistry({ url, which, platform: PLATFORM });
}

describe("parseRegistry", () => {
	test("drops entries with malformed launch fields", () => {
		const ok = { archive: "https://example.com/a.zip", cmd: "./a" };
		const parsed = parseRegistry({
			agents: [
				entry("good", { [PLATFORM]: ok }),
				entry("bad-env", { [PLATFORM]: { ...ok, env: { "A B": "x" } } }),
				entry("no-cmd", { [PLATFORM]: { archive: ok.archive } }),
				{ id: "no-bin", name: "no-bin", distribution: { npx: { package: "x@1" } } },
			],
		});
		expect(parsed.map((agent) => agent.id)).toEqual(["good"]);
		expect(() => parseRegistry({})).toThrow("no agents array");
	});
});

describe("AgentRegistry", () => {
	test("runs binary agents from PATH; reports them not installed otherwise, or without a build for this platform", async () => {
		registry = {
			agents: [
				entry("onpath", { [PLATFORM]: { archive: "https://example.com/x.zip", cmd: "./dist/onpath-cli", args: ["acp", "it's"], env: { MODE: "1" } } }),
				entry("absent", { [PLATFORM]: { archive: "https://example.com/z.zip", cmd: "./bin/absent-cli" } }),
				entry("elsewhere", { "linux-x86_64": { archive: "https://example.com/y.zip", cmd: "./y" } }),
			],
		};
		const listed = await client((command) => (command === "onpath-cli" ? "/usr/local/bin/onpath-cli" : null)).list();
		expect(listed.find((a) => a.id === "onpath")).toMatchObject({ command: "env MODE=1 onpath-cli acp 'it'\\''s'", missing: null, unavailable: null });
		expect(listed.find((a) => a.id === "absent")).toMatchObject({ distribution: "binary", command: null, missing: "absent-cli", unavailable: "absent-cli is not installed" });
		expect(listed.find((a) => a.id === "elsewhere")).toMatchObject({ command: null, missing: null, unavailable: `no build for ${PLATFORM}` });
	});

	test("runs listed CLIs already on PATH; lists agents without a known launch command as manual", async () => {
		registry = {
			agents: [
				{ id: "grok-build", name: "Grok Build", version: "1.0.80", distribution: { npx: { package: "@xai-official/grok@1.0.80", bin: "grok", args: ["agent", "stdio"] } } },
				{ id: "absent-npm", name: "Absent", version: "1.0.0", distribution: { npx: { package: "absent-agent@1.0.0", bin: "absent" } } },
				{ id: "omp", name: "omp", website: "https://omp.sh", distribution: { system: { executable: "omp", args: ["acp"] } } },
				{ id: "someday", name: "Someday", website: "https://example.com/someday" },
			],
		};
		const installed = new Set(["grok", "omp"]);
		const listed = await client((command) => (installed.has(command) ? `/bin/${command}` : null)).list();
		expect(listed.find((a) => a.id === "grok-build")).toMatchObject({ distribution: "npm", command: "grok agent stdio" });
		expect(listed.find((a) => a.id === "absent-npm")).toMatchObject({ distribution: "npm", command: null, missing: "absent", unavailable: "absent is not installed" });
		expect(listed.find((a) => a.id === "omp")).toMatchObject({ distribution: "system", version: "", command: "omp acp", unavailable: null });
		expect(listed.find((a) => a.id === "someday")).toMatchObject({ distribution: "manual", command: null, missing: null, homepage: "https://example.com/someday" });

		installed.clear();
		const missing = await client((command) => (installed.has(command) ? command : null)).list();
		expect(missing.find((a) => a.id === "omp")).toMatchObject({ command: null, missing: "omp", unavailable: "omp is not installed; get it from https://omp.sh" });
	});

	test("falls back to the agent list shipped with Kyoshi when the hosted one can't be fetched", async () => {
		const listed = await client(() => null, `http://127.0.0.1:${server.port}/missing.json`).list();
		expect(listed.find((a) => a.id === "omp")).toMatchObject({ distribution: "system" });
		expect(listed.find((a) => a.id === "grok-build")).toMatchObject({ distribution: "npm" });
	});
});
