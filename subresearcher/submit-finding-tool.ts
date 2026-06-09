/**
 * The `submit_finding` tool, registered ONLY in the spawned Sub-researcher
 * process (gated by `PI_DEEP_RESEARCH_ROLE=subresearcher`). The pi `--tools`
 * flag restricts the LLM's tool allowlist, so this tool plus web_search +
 * web_fetch are the only tools the Sub-researcher can call.
 *
 * `terminate: true` on the execute return ends the agent loop on this call,
 * saving an extra LLM turn (mirrors examples/extensions/structured-output.ts).
 */

import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";

const SubmitFindingParams = Type.Object({
	finding: Type.String({
		description:
			"Comprehensive, factual answer synthesizing what you found for this knowledge gap. Be specific (numbers, dates, names). Plain prose.",
	}),
	sources: Type.Array(
		Type.Object({
			url: Type.String({ description: "Exact source URL." }),
			title: Type.String({ description: "Page title." }),
			excerpt: Type.String({
				description:
					"Verbatim quote from the source supporting the finding (~300 chars max).",
			}),
		}),
		{
			description:
				"Sources supporting the finding. Aim for ≥2 independent authoritative sources per key claim.",
		},
	),
	unresolved: Type.String({
		description:
			"What remains unanswered or uncertain. Empty string if nothing.",
	}),
	confidence: Type.Number({
		minimum: 0,
		maximum: 1,
		description:
			"Confidence 0.0–1.0. Use ≥0.8 only for well-sourced, unambiguous findings.",
	}),
});

export function registerSubmitFindingTool(pi: ExtensionAPI): void {
	pi.registerTool({
		name: "submit_finding",
		label: "Submit Finding",
		description:
			"Submit your final research finding for the assigned Knowledge Gap. MUST be called as your final action. After this call the sub-researcher process ends.",
		parameters: SubmitFindingParams,
		async execute(_id, params) {
			return {
				content: [
					{
						type: "text" as const,
						text: `Finding submitted (${params.sources.length} sources, confidence ${params.confidence.toFixed(2)}).`,
					},
				],
				details: params,
				terminate: true,
			};
		},
	});
}
