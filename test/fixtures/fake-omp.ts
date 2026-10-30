/** Fake omp RPC binary for HTTP tests: emits ready, acks setup commands, completes or hangs on prompt. */

import { existsSync } from "node:fs";
import path from "node:path";

// Hang the prompt while the marker file exists (the omp cwd is the workspace root).
const HANG = existsSync(path.join(process.cwd(), ".kyoshi", "HANG"));

function write(frame: unknown): void {
	process.stdout.write(JSON.stringify(frame) + "\n");
}

write({ type: "ready", protocolVersion: 1, maxFrameBytes: 1048576 });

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
		let cmd: { id?: string; type?: string };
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
