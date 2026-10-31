/** Fake omp RPC binary for HTTP tests: emits ready, acks setup commands, completes or hangs on prompt,
 * and serves a tiny model catalog whose `get_available_models` response is always v2-chunked. */

import { existsSync } from "node:fs";
import path from "node:path";

// Hang the prompt while the marker file exists (the omp cwd is the workspace root).
const HANG = existsSync(path.join(process.cwd(), ".kyoshi", "HANG"));

const MODELS = [
	{ provider: "fake", id: "plain", name: "Plain" },
	{ provider: "fake", id: "thinker", name: "Thinker", thinking: { mode: "effort", efforts: ["low", "high"] } },
];
let model = MODELS[0]!;
let thinkingLevel: string | undefined;
let fast = false;
let negotiated = false;

function write(frame: unknown): void {
	process.stdout.write(JSON.stringify(frame) + "\n");
}

/** Splits one logical frame into three rpc_chunk frames, as omp does for oversized v2 output. */
function writeChunked(frame: unknown): void {
	const bytes = Buffer.from(JSON.stringify(frame), "utf8");
	const size = Math.ceil(bytes.byteLength / 3);
	for (let index = 0; index < 3; index++) {
		write({
			type: "rpc_chunk",
			chunkId: "rpc-1",
			index,
			count: 3,
			byteLength: bytes.byteLength,
			data: bytes.subarray(index * size, (index + 1) * size).toString("base64"),
		});
	}
}

write({ type: "ready", protocolVersion: 1, supportedProtocolVersions: [1, 2], maxFrameBytes: 1048576 });

let buffer = "";
let pendingPromptId: string | null = null;

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
	buffer += chunk;
	let nl: number;
	while ((nl = buffer.indexOf("\n")) !== -1) {
		const line = buffer.slice(0, nl).trim();
		buffer = buffer.slice(nl + 1);
		if (!line) continue;
		let cmd: { id?: string; type?: string; provider?: string; modelId?: string; level?: string; enabled?: boolean };
		try {
			cmd = JSON.parse(line);
		} catch {
			continue;
		}
		const id = cmd.id;
		switch (cmd.type) {
			case "set_event_filter":
			case "open_session":
			case "set_host_tools":
				write({ id, type: "response", command: cmd.type, success: true, data: {} });
				break;
			case "negotiate_protocol":
				negotiated = true;
				write({ id, type: "response", command: cmd.type, success: true, data: { protocolVersion: 2 } });
				break;
			case "get_available_models": {
				const response = { id, type: "response", command: cmd.type, success: true, data: { models: MODELS } };
				if (negotiated) writeChunked(response);
				else write({ id, type: "response", command: cmd.type, success: false, error: "RPC response exceeded the transport limit" });
				break;
			}
			case "get_state":
				write({ id, type: "response", command: cmd.type, success: true, data: { model, thinkingLevel, fastModeEnabled: fast, fastModeActive: fast } });
				break;
			case "get_available_thinking_levels":
				write({ id, type: "response", command: cmd.type, success: true, data: { levels: ["off", ...(model.thinking?.efforts ?? [])] } });
				break;
			case "set_model": {
				const next = MODELS.find((m) => m.provider === cmd.provider && m.id === cmd.modelId);
				if (!next) {
					write({ id, type: "response", command: cmd.type, success: false, error: `Model not found: ${cmd.provider}/${cmd.modelId}` });
					break;
				}
				model = next;
				if (!model.thinking) thinkingLevel = undefined;
				write({ id, type: "response", command: cmd.type, success: true, data: model });
				break;
			}
			case "set_thinking_level":
				thinkingLevel = cmd.level;
				write({ id, type: "response", command: cmd.type, success: true });
				break;
			case "set_fast_mode":
				if (cmd.enabled && model.id !== "thinker") {
					write({ id, type: "response", command: cmd.type, success: false, error: "Fast mode is unavailable for the current model." });
					break;
				}
				fast = cmd.enabled === true;
				write({ id, type: "response", command: cmd.type, success: true, data: { enabled: fast, active: fast } });
				break;
			case "abort":
				write({ id, type: "response", command: "abort", success: true, data: {} });
				if (pendingPromptId !== null) {
					write({ id: pendingPromptId, type: "prompt_result", agentInvoked: true, status: "aborted" });
					pendingPromptId = null;
				}
				break;
			case "prompt": {
				write({ id, type: "response", command: "prompt", success: true, data: { agentInvoked: true } });
				if (HANG) {
					pendingPromptId = id ?? null;
					break;
				}
				write({
					type: "message_update",
					assistantMessageEvent: { type: "text_delta", delta: "## Lesson\n\nHello from the fake teacher." },
				});
				write({ type: "message_end" });
				write({ id, type: "prompt_result", agentInvoked: true, status: "completed" });
				break;
			}
			default:
				break;
		}
	}
});
