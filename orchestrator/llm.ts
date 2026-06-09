/**
 * In-process LLM call helpers. Used by the orchestrator (clarifier, brief
 * generator, supervisor, writer). The Sub-researcher itself runs in a spawned
 * subprocess (see orchestrator/spawn.ts), not via these helpers.
 */

import {
	AuthStorage,
	createAgentSession,
	defineTool,
	DefaultResourceLoader,
	getAgentDir,
	ModelRegistry,
	SessionManager,
} from "@mariozechner/pi-coding-agent";
import type { Model } from "@mariozechner/pi-ai";
import type { Static, TSchema } from "typebox";

export interface CallOptions {
	authStorage: AuthStorage;
	modelRegistry: ModelRegistry;
	signal?: AbortSignal;
	cwd?: string;
}

interface AssistantUsage {
	cost?: { total?: number };
}

function makeLoader(systemPrompt: string, cwd: string): DefaultResourceLoader {
	return new DefaultResourceLoader({
		cwd,
		agentDir: getAgentDir(),
		noExtensions: true,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
		systemPromptOverride: () => systemPrompt,
	});
}

function lastAssistantText(messages: any[]): string {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m?.role !== "assistant") continue;
		const content = Array.isArray(m.content) ? m.content : [];
		for (const part of content) {
			if (part?.type === "text" && typeof part.text === "string") return part.text;
		}
	}
	return "";
}

/**
 * Call an LLM for free-form text output (no tools).
 * Used by: brief generator, writer.
 */
export async function callForText(
	systemPrompt: string,
	userPrompt: string,
	model: Model<any>,
	opts: CallOptions,
): Promise<{ text: string; cost: number }> {
	const cwd = opts.cwd ?? process.cwd();
	const loader = makeLoader(systemPrompt, cwd);
	await loader.reload();

	const { session } = await createAgentSession({
		cwd,
		model,
		authStorage: opts.authStorage,
		modelRegistry: opts.modelRegistry,
		noTools: "all",
		resourceLoader: loader,
		sessionManager: SessionManager.inMemory(),
	});

	let totalCost = 0;
	const unsub = session.subscribe((event: any) => {
		if (event.type === "message_end" && event.message?.role === "assistant") {
			const usage: AssistantUsage | undefined = event.message.usage;
			totalCost += usage?.cost?.total ?? 0;
		}
	});

	try {
		if (opts.signal?.aborted) throw new Error("Aborted before LLM call");
		await session.prompt(userPrompt);
		const text = lastAssistantText(session.agent.state.messages as any[]);
		return { text, cost: totalCost };
	} finally {
		unsub?.();
		session.dispose();
	}
}

/**
 * Call an LLM for structured output via a `terminate: true` capture tool.
 * The schema-typed parameters of the tool become the structured payload.
 * Used by: clarifier, supervisor.
 */
export async function callForStructuredOutput<S extends TSchema>(
	systemPrompt: string,
	userPrompt: string,
	toolName: string,
	toolDescription: string,
	schema: S,
	model: Model<any>,
	opts: CallOptions,
): Promise<{ value: Static<S>; cost: number }> {
	const cwd = opts.cwd ?? process.cwd();
	let captured: Static<S> | undefined;

	const captureTool = defineTool({
		name: toolName,
		label: toolName,
		description: toolDescription,
		parameters: schema,
		async execute(_id, params) {
			captured = params as Static<S>;
			return {
				content: [{ type: "text" as const, text: "Decision captured." }],
				details: {},
				terminate: true,
			};
		},
	});

	const loader = makeLoader(systemPrompt, cwd);
	await loader.reload();

	const { session } = await createAgentSession({
		cwd,
		model,
		authStorage: opts.authStorage,
		modelRegistry: opts.modelRegistry,
		tools: [toolName],
		customTools: [captureTool],
		resourceLoader: loader,
		sessionManager: SessionManager.inMemory(),
	});

	let totalCost = 0;
	const unsub = session.subscribe((event: any) => {
		if (event.type === "message_end" && event.message?.role === "assistant") {
			const usage: AssistantUsage | undefined = event.message.usage;
			totalCost += usage?.cost?.total ?? 0;
		}
	});

	try {
		if (opts.signal?.aborted) throw new Error("Aborted before LLM call");
		await session.prompt(userPrompt);
		if (captured === undefined) {
			throw new Error(
				`Structured output tool '${toolName}' was not called by the model. ` +
					`Last text: ${lastAssistantText(session.agent.state.messages as any[]).slice(0, 200)}`,
			);
		}
		return { value: captured, cost: totalCost };
	} finally {
		unsub?.();
		session.dispose();
	}
}

export function findModel(
	registry: ModelRegistry,
	provider: string,
	modelId: string,
): Model<any> {
	const m = registry.find(provider, modelId);
	if (!m) {
		throw new Error(
			`Model ${provider}/${modelId} is not available in this pi session. ` +
				`By default deep-research uses the model active in your current pi session — ` +
				`make sure that provider is authenticated (\`pi auth login\`) and the model is registered. ` +
				`To pin a different model, pass \`model\` / \`fastModel\` ("provider/modelId") to deep_research, ` +
				`or set PI_DEEP_RESEARCH_MODEL / PI_DEEP_RESEARCH_FAST_MODEL.`,
		);
	}
	return m;
}
