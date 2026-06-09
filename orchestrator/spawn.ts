/**
 * Sub-researcher subprocess spawning.
 *
 * Adapted from the pi `subagent` extension's `runSingleAgent`. We spawn a
 * `pi` process in JSON mode with `--no-session`, restrict tools to
 * `web_search,web_fetch,submit_finding`, and inject our system prompt via a
 * temp file. The `submit_finding` tool is registered in this same extension
 * but only when `PI_DEEP_RESEARCH_ROLE=subresearcher`, so we set that env var
 * for the spawned process.
 *
 * The Sub-researcher signals completion by calling `submit_finding` with
 * `terminate: true`; we extract the call's arguments as the Finding.
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Model } from "@mariozechner/pi-ai";
import { withFileMutationQueue } from "@mariozechner/pi-coding-agent";
import type { FindingSubmission, SubResearcherResult, SubResearcherUsage } from "../types.js";
import type { DispatchItem } from "../strategies/types.js";

const KILL_GRACE_MS = 5000;

async function writePromptToTempFile(prompt: string): Promise<{ dir: string; filePath: string }> {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-deepresearch-"));
	const filePath = path.join(tmpDir, "subresearcher-prompt.md");
	await withFileMutationQueue(filePath, async () => {
		await fs.promises.writeFile(filePath, prompt, { encoding: "utf-8", mode: 0o600 });
	});
	return { dir: tmpDir, filePath };
}

function getPiInvocation(args: string[]): { command: string; args: string[] } {
	const currentScript = process.argv[1];
	const isBunVirtualScript = currentScript?.startsWith("/$bunfs/root/");
	if (currentScript && !isBunVirtualScript && fs.existsSync(currentScript)) {
		return { command: process.execPath, args: [currentScript, ...args] };
	}
	const execName = path.basename(process.execPath).toLowerCase();
	const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
	if (!isGenericRuntime) return { command: process.execPath, args };
	return { command: "pi", args };
}

function extractSubmitFinding(messages: any[]): FindingSubmission | null {
	for (const msg of messages) {
		if (msg?.role !== "assistant") continue;
		const content = Array.isArray(msg.content) ? msg.content : [];
		for (const part of content) {
			if (part?.type === "toolCall" && part.name === "submit_finding") {
				const args = part.arguments;
				if (args && typeof args === "object") {
					return args as FindingSubmission;
				}
			}
		}
	}
	return null;
}

export interface SpawnSubResearcherOptions {
	/** Strategy-built unit of work (id + question + task framing). */
	item: DispatchItem;
	/** Strategy-built sub-researcher system prompt (brief context + role). */
	systemPrompt: string;
	cwd: string;
	model?: Model<any> | { provider: string; modelId: string };
	signal?: AbortSignal;
	onProgress?: (partial: { messages: any[]; usage: SubResearcherUsage }) => void;
}

export async function spawnSubResearcher(
	opts: SpawnSubResearcherOptions,
): Promise<SubResearcherResult> {
	const { item, systemPrompt, cwd, signal, onProgress } = opts;
	const startedAt = Date.now();

	const args: string[] = ["--mode", "json", "-p", "--no-session"];
	if (opts.model) {
		const modelStr =
			"provider" in opts.model && "modelId" in opts.model
				? `${(opts.model as any).provider}/${(opts.model as any).modelId}`
				: undefined;
		if (modelStr) args.push("--model", modelStr);
	}
	args.push("--tools", "web_search,web_fetch,submit_finding");

	const { dir: tmpDir, filePath: tmpPromptPath } = await writePromptToTempFile(systemPrompt);
	args.push("--append-system-prompt", tmpPromptPath);

	args.push(item.subResearcherPrompt);

	const messages: any[] = [];
	const usage: SubResearcherUsage = {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0,
		turns: 0,
	};
	let stderr = "";
	let stopReason: string | undefined;
	let errorMessage: string | undefined;
	let wasAborted = false;

	const exitCode = await new Promise<number>((resolve) => {
		const invocation = getPiInvocation(args);
		const proc = spawn(invocation.command, invocation.args, {
			cwd,
			shell: false,
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, PI_DEEP_RESEARCH_ROLE: "subresearcher" },
		});

		let buffer = "";

		const processLine = (line: string) => {
			if (!line.trim()) return;
			let event: any;
			try {
				event = JSON.parse(line);
			} catch {
				return;
			}
			if (event.type === "message_end" && event.message) {
				const msg = event.message;
				messages.push(msg);
				if (msg.role === "assistant") {
					usage.turns += 1;
					const u = msg.usage;
					if (u) {
						usage.input += u.input ?? 0;
						usage.output += u.output ?? 0;
						usage.cacheRead += u.cacheRead ?? 0;
						usage.cacheWrite += u.cacheWrite ?? 0;
						usage.cost += u.cost?.total ?? 0;
					}
					if (msg.stopReason) stopReason = msg.stopReason;
					if (msg.errorMessage) errorMessage = msg.errorMessage;
				}
				onProgress?.({ messages, usage });
			} else if (event.type === "tool_result_end" && event.message) {
				messages.push(event.message);
				onProgress?.({ messages, usage });
			}
		};

		proc.stdout.on("data", (data) => {
			buffer += data.toString();
			const lines = buffer.split("\n");
			buffer = lines.pop() ?? "";
			for (const line of lines) processLine(line);
		});

		proc.stderr.on("data", (data) => {
			stderr += data.toString();
		});

		proc.on("close", (code) => {
			if (buffer.trim()) processLine(buffer);
			resolve(code ?? 0);
		});

		proc.on("error", (err) => {
			stderr += `\n[spawn error] ${err.message}`;
			resolve(1);
		});

		if (signal) {
			const onAbort = () => {
				wasAborted = true;
				proc.kill("SIGTERM");
				setTimeout(() => {
					if (!proc.killed) proc.kill("SIGKILL");
				}, KILL_GRACE_MS);
			};
			if (signal.aborted) onAbort();
			else signal.addEventListener("abort", onAbort, { once: true });
		}
	});

	// Cleanup temp prompt file
	try {
		await fs.promises.unlink(tmpPromptPath);
	} catch {
		/* ignore */
	}
	try {
		await fs.promises.rmdir(tmpDir);
	} catch {
		/* ignore */
	}

	const submission = extractSubmitFinding(messages);

	return {
		id: item.id,
		question: item.question,
		exitCode,
		submission,
		stderr,
		usage,
		stopReason: wasAborted ? "aborted" : stopReason,
		errorMessage: wasAborted ? "Aborted" : errorMessage,
		durationMs: Date.now() - startedAt,
	};
}
