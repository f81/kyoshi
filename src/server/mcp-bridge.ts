/** STDIO MCP bridge for Kyoshi's notebook tools.
 *
 * ACP gives the agent a command to spawn for MCP. This bridge is that command: it speaks
 * MCP's newline-delimited JSON-RPC over stdin/stdout and forwards every message to the
 * protected loopback handler in mcp.ts, authenticated with the per-session token. Keeping
 * the handler in the Kyoshi server means tool calls reach the live notebook turn runner.
 */
export {};
const url = process.env.KYOSHI_MCP_URL;
const token = process.env.KYOSHI_MCP_TOKEN;

if (!url || !token) {
	process.stderr.write(
		"kyoshi MCP bridge: KYOSHI_MCP_URL and KYOSHI_MCP_TOKEN must be set by the Kyoshi server\n",
	);
	process.exit(2);
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();
const stdout = Bun.stdout.writer();
let buffer = "";
let queue = Promise.resolve();

async function send(message: unknown): Promise<void> {
	stdout.write(encoder.encode(JSON.stringify(message) + "\n"));
	await stdout.flush();
}

async function sendFailure(id: string | number | null, message: string): Promise<void> {
	await send({ jsonrpc: "2.0", id, error: { code: -32603, message } });
}

async function forward(line: string): Promise<void> {
	let id: string | number | null = null;
	try {
		const message: unknown = JSON.parse(line);
		if (
			typeof message === "object" &&
			message !== null &&
			"id" in message &&
			(typeof message.id === "string" || typeof message.id === "number")
		) {
			id = message.id;
		}
	} catch {
		await sendFailure(null, "Kyoshi MCP bridge: invalid JSON from the agent");
		return;
	}
	try {
		const response = await fetch(url!, {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: line,
		});
		if (!response.ok) {
			await sendFailure(id, `Kyoshi MCP bridge: host tool server returned HTTP ${response.status}`);
			return;
		}
		const body = (await response.text()).trim();
		if (body) {
			stdout.write(encoder.encode(body + "\n"));
			await stdout.flush();
		}
	} catch (error) {
		await sendFailure(id, `Kyoshi MCP bridge: ${error instanceof Error ? error.message : String(error)}`);
	}
}

const stdin = Bun.stdin.stream().getReader();
try {
	for (;;) {
		const { done, value } = await stdin.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		let nl: number;
		while ((nl = buffer.indexOf("\n")) !== -1) {
			const line = buffer.slice(0, nl).trim();
			buffer = buffer.slice(nl + 1);
			if (!line) continue;
			queue = queue.then(() => forward(line));
		}
	}
} catch {
	// stdin closed by the agent; exit after the queued forwards finish.
}
if (buffer.trim()) queue = queue.then(() => forward(buffer.trim()));
await queue;
