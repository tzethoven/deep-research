/**
 * deep-research extension entry point.
 *
 * Role-gated registration:
 *   - PI_DEEP_RESEARCH_ROLE=subresearcher → register only `submit_finding`.
 *     This is the spawned Sub-researcher subprocess (see orchestrator/spawn.ts).
 *   - default                              → register `deep_research` (the
 *     user-facing tool) plus the slash command prompt directory.
 *
 * See /workspace/CONTEXT.md for terminology.
 */

import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import {
	type DeepResearchDetails,
	type DeepResearchResult,
	QUICK_BUDGET,
	type RunBudget,
	type RunConfig,
	type StrategyName,
	STANDARD_BUDGET,
} from "./types.js";
import { runDeepResearch } from "./orchestrator/runDeepResearch.js";
import { resolveModels } from "./orchestrator/resolve-models.js";
import { renderCall, renderResult } from "./ui/render.js";
import { registerSubmitFindingTool } from "./subresearcher/submit-finding-tool.js";

const baseDir = path.dirname(fileURLToPath(import.meta.url));

const DeepResearchParams = Type.Object({
	query: Type.String({
		description: "The research question or topic to investigate.",
	}),
	quick: Type.Optional(
		Type.Boolean({
			description:
				"Use the quick preset (lower budgets: ~3 iters, ~8 sub-researchers, $3, 5min). Default: false.",
			default: false,
		}),
	),
	resume: Type.Optional(
		Type.String({
			description:
				"Path to a previous run directory (e.g. ./deep-research/2025-...). Skips Phase 1 and continues the loop.",
		}),
	),
	maxCostUSD: Type.Optional(
		Type.Number({
			description: "Override the maxCostUSD budget for this run.",
		}),
	),
	maxIterations: Type.Optional(
		Type.Number({
			description: "Override the maxIterations budget for this run.",
		}),
	),
	maxSubResearchers: Type.Optional(
		Type.Number({
			description: "Override the maxSubResearchersTotal budget for this run.",
		}),
	),
	outputDir: Type.Optional(
		Type.String({
			description: "Directory for run artifacts. Default: ./deep-research",
		}),
	),
	strategy: Type.Optional(
		Type.Union(
			[
				Type.Literal("knowledge-gap"),
				Type.Literal("tree-decomposition"),
				Type.Literal("hypothesis-driven"),
			],
			{
				description:
					"Research Strategy. 'knowledge-gap' (default) decomposes the brief into a flat list of sub-questions and synthesises a narrative report. 'tree-decomposition' decomposes the brief into independent sub-topics researched in parallel and produces a sectioned-survey report (best fit for surveys and explicit comparisons). 'hypothesis-driven' verifies specific claims via literature review (no experiments) and produces a verdict-shaped report; aborts cleanly if the brief has no falsifiable claims. Ignored when --resume is used (strategy is read from meta.json).",
			},
		),
	),
	model: Type.Optional(
		Type.String({
			description:
				"Override the model used by the supervisor / sub-researchers / writer, in 'provider/modelId' form (e.g. 'amazon-bedrock/eu.anthropic.claude-sonnet-4-5-20250929-v1:0'). When unset, deep-research uses the model active in the surrounding pi session — so it inherits whichever provider you're already authenticated with. Also settable via PI_DEEP_RESEARCH_MODEL.",
		}),
	),
	fastModel: Type.Optional(
		Type.String({
			description:
				"Override the model used by the clarifier and brief generator (the 'fast' tier), in 'provider/modelId' form. Falls back to `model` / the session model if unset. Also settable via PI_DEEP_RESEARCH_FAST_MODEL.",
		}),
	),
});

function buildBudget(args: any): RunBudget {
	const base = args?.quick ? QUICK_BUDGET : STANDARD_BUDGET;
	return {
		...base,
		...(typeof args?.maxIterations === "number" ? { maxIterations: args.maxIterations } : {}),
		...(typeof args?.maxSubResearchers === "number"
			? { maxSubResearchersTotal: args.maxSubResearchers }
			: {}),
		...(typeof args?.maxCostUSD === "number" ? { maxCostUSD: args.maxCostUSD } : {}),
	};
}

export default function deepResearchExtension(pi: ExtensionAPI): void {
	if (process.env.PI_DEEP_RESEARCH_ROLE === "subresearcher") {
		registerSubmitFindingTool(pi);
		return;
	}

	pi.on("resources_discover", () => ({
		promptPaths: [path.join(baseDir, "prompts")],
	}));

	pi.registerTool({
		name: "deep_research",
		label: "Deep Research",
		description: [
			"Run a deep-research session: clarify, scope, then iteratively dispatch parallel web Sub-researchers",
			"to close Knowledge Gaps until the topic is sufficiently covered or a budget is hit. Produces a cited",
			"markdown Report under ./deep-research/{timestamp}-{slug}/report.md.",
		].join(" "),
		parameters: DeepResearchParams,

		async execute(_id, params, signal, onUpdate, ctx) {
			const budget = buildBudget(params);
			const models = resolveModels({
				modelOverride: params.model,
				fastModelOverride: params.fastModel,
				sessionModel: ctx.model,
			});
			const config: RunConfig = {
				budget,
				clarifierModel: models.clarifier,
				briefModel: models.brief,
				supervisorModel: models.supervisor,
				subResearcherModel: models.subResearcher,
				writerModel: models.writer,
				outputDir: params.outputDir ?? path.join(ctx.cwd, "deep-research"),
				resume: params.resume,
				strategy: params.strategy as StrategyName | undefined,
			};

			let lastDetails: DeepResearchDetails | undefined;
			const emitUpdate = (details: DeepResearchDetails) => {
				lastDetails = details;
				if (onUpdate) {
					let perStrategyPart = "";
					if (details.kind === "knowledge-gap") {
						perStrategyPart =
							`gaps ${details.gapsOpen}o/${details.gapsInProgress}r/${details.gapsClosed}c/${details.gapsAbandoned}a, `;
					} else if (details.kind === "tree-decomposition") {
						perStrategyPart =
							`topics ${details.topicsOpen}o/${details.topicsInProgress}r/${details.topicsResearched}d/${details.topicsAbandoned}a, `;
					} else if (details.kind === "hypothesis-driven") {
						perStrategyPart =
							`hyp ${details.hypothesesActive}a/${details.hypothesesSupported}s/${details.hypothesesFalsified}f/${details.hypothesesAbandoned}d, ` +
							`inv ${details.investigationsOpen}o/${details.investigationsComplete}c/${details.investigationsAbandoned}a, `;
					}
					onUpdate({
						content: [
							{
								type: "text",
								text: `[${details.phase}] iter ${details.iteration}/${details.maxIterations}, ` +
									perStrategyPart +
									`subs ${details.subResearchersUsed}/${details.maxSubResearchersTotal}, ` +
									`$${details.accumulatedCostUSD.toFixed(4)}`,
							},
						],
						details,
					});
				}
			};

			try {
				const result: DeepResearchResult = await runDeepResearch({
					query: params.query,
					config,
					ctx: { ...ctx, signal: signal ?? ctx.signal } as any,
					onUpdate: emitUpdate,
				});

				const doneSummary = (() => {
					if (result.aborted) return "";
					if (result.kind === "knowledge-gap") {
						return (
							`${result.gapsClosed} closed, ${result.gapsAbandoned} abandoned, ` +
							`${result.gapsOpenAtEnd} open`
						);
					}
					if (result.kind === "tree-decomposition") {
						return (
							`${result.topicsResearched} researched, ${result.topicsAbandoned} abandoned, ` +
							`${result.topicsOpenAtEnd} open`
						);
					}
					if (result.kind === "hypothesis-driven") {
						return (
							`${result.hypothesesSupported} supported, ${result.hypothesesFalsified} falsified, ` +
							`${result.hypothesesAbandoned} abandoned · ` +
							`${result.investigationsComplete} investigations`
						);
					}
					return "";
				})();

				const summary =
					result.aborted
						? `aborted (${result.abortReason ?? "?"}) · $${result.totalCostUSD.toFixed(4)} · ${result.iterations} iters`
						: (result.isPartial ? `⚠ partial (${result.budgetStopReason}) ` : "") +
							`${doneSummary} · $${result.totalCostUSD.toFixed(4)} · ` +
							`${result.iterations} iters · ${result.subResearchersUsed} sub-researchers`;

				const body = result.aborted
					? `${summary}\n\nThis run was aborted before producing a report.\n${result.abortReason ?? ""}\n\nrunDir: ${result.runDir}`
					: `${summary}\n\nReport: ${result.reportPath}\n\n${result.report}`;

				return {
					content: [
						{
							type: "text" as const,
							text: body,
						},
					],
					details: lastDetails ?? {
						kind: "knowledge-gap" as const,
						phase: result.aborted ? "aborted" : "done",
						iteration: result.iterations,
						maxIterations: budget.maxIterations,
						gapsOpen: result.kind === "knowledge-gap" ? result.gapsOpenAtEnd : 0,
						gapsInProgress: 0,
						gapsClosed: result.kind === "knowledge-gap" ? result.gapsClosed : 0,
						gapsAbandoned: result.kind === "knowledge-gap" ? result.gapsAbandoned : 0,
						activeSubResearchers: [],
						subResearcherResults: [],
						accumulatedCostUSD: result.totalCostUSD,
						maxCostUSD: budget.maxCostUSD,
						subResearchersUsed: result.subResearchersUsed,
						maxSubResearchersTotal: budget.maxSubResearchersTotal,
						startTime: Date.now() - result.wallClockSec * 1000,
						wallClockSec: result.wallClockSec,
						maxWallClockMin: budget.maxWallClockMinutes,
						runDir: result.runDir,
						result,
					},
				};
			} catch (err) {
				const errorMessage = (err as Error).message;
				const details: DeepResearchDetails =
					lastDetails ?? {
						kind: "knowledge-gap" as const,
						phase: "error",
						iteration: 0,
						maxIterations: budget.maxIterations,
						gapsOpen: 0,
						gapsInProgress: 0,
						gapsClosed: 0,
						gapsAbandoned: 0,
						activeSubResearchers: [],
						subResearcherResults: [],
						accumulatedCostUSD: 0,
						maxCostUSD: budget.maxCostUSD,
						subResearchersUsed: 0,
						maxSubResearchersTotal: budget.maxSubResearchersTotal,
						startTime: Date.now(),
						wallClockSec: 0,
						maxWallClockMin: budget.maxWallClockMinutes,
					};
				details.phase = "error";
				details.errorMessage = errorMessage;
				return {
					content: [{ type: "text" as const, text: `deep_research failed: ${errorMessage}` }],
					details,
					isError: true,
				};
			}
		},

		renderCall: (args, theme) => renderCall(args, theme),
		renderResult: (result, options, theme) => renderResult(result, options, theme),
	});
}
