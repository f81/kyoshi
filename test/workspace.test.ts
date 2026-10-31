import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { openSource, listSources } from "../src/server/sources.ts";
import { findWorkspace, initWorkspace, readConfig } from "../src/server/workspace.ts";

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
			const cfg = await readFile(path.join(root, ".kyoshi", "config.json"), "utf8");
			expect(JSON.parse(cfg)).toEqual({
				version: 1,
				model: null,
				thinking: "medium",
				port: 4777,
			});

			await writeFile(path.join(root, ".kyoshi", "config.json"), "CUSTOM");
			const second = await initWorkspace(root);
			expect(second.status).toBe("exists");
			expect(await readFile(path.join(root, ".kyoshi", "config.json"), "utf8")).toBe("CUSTOM");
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
