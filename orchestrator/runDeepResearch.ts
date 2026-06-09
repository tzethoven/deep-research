/**
 * Top-level run() function. Phases:
 *   1. Scope: clarifier (optional, interactive) + brief generator.
 *      Strategy selection happens here too (tool param / picker / meta on resume).
 *   2. Research loop: iterative supervisor + parallel sub-researchers (strategy-agnostic).
 *   3. Writer: per-strategy one-shot report generator (skipped on abort).
 */

import * as path from "node:path";
import {
	AuthStorage,
	type ExtensionContext,
	type ModelRegistry,
} from "@mariozechner/pi-coding-agent";
import {
	type DeepResearchDetails,
	type DeepResearchDetailsBase,
	type DeepResearchResult,
	type RunBudget,
	type RunConfig,
	type RunState,
	type StrategyName,
} from "../types.js";
import { DEFAULT_STRATEGY, getStrategy, isStrategyName, STRATEGIES } from "../strategies/index.js";
import { findModel } from "./llm.js";
import {
	initRunDir,
	loadBrief,
	loadMeta,
	loadStrategyState,
	makeRunDir,
	saveBrief,
	saveMeta,
	saveReport,
	saveSources,
	saveStrategyState,
} from "./persistence.js";
import { runResearchLoop } from "./research-loop.js";
import { clarify, generateBrief } from "./scope.js";

export interface RunDeepResearchInput {
	query: string;
	config: RunConfig;
	ctx: ExtensionContext;
	onUpdate?: (details: DeepResearchDetails) => void;
}

function emptyDetailsBase(budget: RunBudget): DeepResearchDetailsBase {
	return {
		phase: "scope",
		iteration: 0,
		maxIterations: budget.maxIterations,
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
}

/**
 * Resolve strategy name from (in order of precedence):
 *   --resume → meta.json#strategy
 *   tool param `strategy`
 *   interactive picker (when hasUI and not resume and param unset)
 *   default "knowledge-gap"
 */
async function resolveStrategy(
	config: RunConfig,
	ctx: ExtensionContext,
	resumeMeta?: { strategy?: string },
): Promise<StrategyName> {
	if (config.resume) {
		const name = resumeMeta?.strategy;
		if (name && isStrategyName(name)) return name;
		return DEFAULT_STRATEGY;
	}
	if (config.strategy && isStrategyName(config.strategy)) return config.strategy;
	if (ctx.hasUI && ctx.ui?.select) {
		const labels = (Object.values(STRATEGIES) as Array<(typeof STRATEGIES)[StrategyName]>).map(
			(s) => `${s.pickerLabel} — ${s.pickerDescription}`,
		);
		const choice = await ctx.ui.select("Pick a research strategy", labels);
		if (choice) {
			const idx = labels.indexOf(choice);
			if (idx >= 0) {
				const name = (Object.keys(STRATEGIES) as StrategyName[])[idx];
				return name;
			}
		}
	}
	return DEFAULT_STRATEGY;
}

export async function runDeepResearch(
	input: RunDeepResearchInput,
): Promise<DeepResearchResult> {
	const { query, config, ctx } = input;
	const budget = config.budget;
	const cwd = ctx.cwd;
	const signal = ctx.signal;

	const authStorage = AuthStorage.create();
	const modelRegistry: ModelRegistry = ctx.modelRegistry;
	const briefModelObj = findModel(modelRegistry, config.briefModel.provider, config.briefModel.modelId);
	const clarifierModelObj = findModel(modelRegistry, config.clarifierModel.provider, config.clarifierModel.modelId);
	const supervisorModelObj = findModel(modelRegistry, config.supervisorModel.provider, config.supervisorModel.modelId);
	const writerModelObj = findModel(modelRegistry, config.writerModel.provider, config.writerModel.modelId);
	findModel(modelRegistry, config.subResearcherModel.provider, config.subResearcherModel.modelId);

	let runDir: string;
	let brief: string;
	let strategyName: StrategyName;
	let state: RunState<any>;

	const isResume = Boolean(config.resume);
	const detailsBase = emptyDetailsBase(budget);

	const emit = (patch: Partial<DeepResearchDetails> = {}) => {
		Object.assign(detailsBase, patch);
		detailsBase.wallClockSec = Math.floor((Date.now() - detailsBase.startTime) / 1000);
		if (state) {
			detailsBase.iteration = state.iteration;
			detailsBase.subResearchersUsed = state.subResearchersUsed;
			detailsBase.accumulatedCostUSD = state.accumulatedCostUSD;
			detailsBase.runDir = state.runDir;
			detailsBase.brief = state.brief;
		}
		// Build strategy-tagged details via the seam. Before a strategy is
		// resolved (very early scope phase), fall back to the default's empty
		// state so the details union stays inhabited.
		const strategyForDetails = state && strategyName
			? getStrategy(strategyName)
			: getStrategy(DEFAULT_STRATEGY);
		const strategyStateForDetails = state
			? state.strategyState
			: strategyForDetails.initialState("");
		const summary = strategyForDetails.summarize(strategyStateForDetails);
		const details: DeepResearchDetails = strategyForDetails.buildDetails(
			{ ...(detailsBase as DeepResearchDetailsBase) },
			summary,
			strategyStateForDetails,
		);
		input.onUpdate?.(details);
	};

	if (isResume) {
		runDir = path.resolve(config.resume!);
		const meta = await loadMeta(runDir);
		strategyName =
			meta.strategy && isStrategyName(meta.strategy) ? meta.strategy : DEFAULT_STRATEGY;
		const strategy = getStrategy(strategyName);
		brief = await loadBrief(runDir);
		const initialStrategyState = strategy.initialState(brief);
		const loadedStrategyState = await loadStrategyState(
			runDir,
			strategy.persistence.files,
			initialStrategyState,
		);
		state = {
			runId: meta.runId,
			runDir,
			brief,
			strategy: strategyName,
			strategyState: loadedStrategyState,
			iteration: meta.iterations ?? 0,
			subResearchersUsed: meta.subResearchersUsed ?? 0,
			accumulatedCostUSD: meta.totalCostUSD ?? 0,
			startTime: Date.now(),
			isPartial: false,
			lastResults: [],
		};
		detailsBase.startTime = state.startTime;
		emit({ phase: "researching" });
	} else {
		emit({ phase: "scope" });

		// Strategy selection first (before clarifier, per ADR-0006).
		strategyName = await resolveStrategy(config, ctx);
		const strategy = getStrategy(strategyName);

		const clarifications: Array<{ question: string; answer: string }> = [];
		if (ctx.hasUI) {
			try {
				const { questions, cost } = await clarify(query, clarifierModelObj, {
					authStorage,
					modelRegistry,
					signal,
					cwd,
				});
				detailsBase.accumulatedCostUSD += cost;
				for (const q of questions) {
					const answer = await ctx.ui.input?.(q, "");
					if (answer && answer.trim()) clarifications.push({ question: q, answer: answer.trim() });
					else clarifications.push({ question: q, answer: "(skipped)" });
				}
			} catch {
				// Clarifier failure is non-fatal — proceed with raw query.
			}
		}

		const { brief: generatedBrief, cost: briefCost } = await generateBrief(
			query,
			clarifications,
			briefModelObj,
			{ authStorage, modelRegistry, signal, cwd },
		);
		brief = generatedBrief;
		detailsBase.accumulatedCostUSD += briefCost;

		runDir = makeRunDir(query, config.outputDir);
		await initRunDir(runDir);
		await saveBrief(runDir, brief);

		const initialStrategyState = strategy.initialState(brief);
		state = {
			runId: path.basename(runDir),
			runDir,
			brief,
			strategy: strategyName,
			strategyState: initialStrategyState,
			iteration: 0,
			subResearchersUsed: 0,
			accumulatedCostUSD: detailsBase.accumulatedCostUSD,
			startTime: detailsBase.startTime,
			isPartial: false,
			lastResults: [],
		};
		await saveStrategyState(runDir, strategy.persistence.files, state.strategyState);
		await saveMeta(runDir, {
			runId: state.runId,
			query,
			strategy: strategyName,
			startedAt: new Date(state.startTime).toISOString(),
			budget,
			models: {
				clarifier: config.clarifierModel,
				brief: config.briefModel,
				supervisor: config.supervisorModel,
				subResearcher: config.subResearcherModel,
				writer: config.writerModel,
			},
		});
	}

	const strategy = getStrategy(strategyName);
	emit({ phase: "researching", brief, runDir: state.runDir });

	// Phase 2: Research loop.
	const outcome = await runResearchLoop(
		state,
		strategy,
		budget,
		{
			authStorage,
			modelRegistry,
			supervisorModel: supervisorModelObj,
			subResearcherModel: config.subResearcherModel,
			cwd,
			signal,
		},
		(patch) => emit(patch),
	);

	// Abort path: no writer, no report.md, mark run aborted in meta.
	if (outcome.aborted) {
		try {
			const meta = await loadMeta(state.runDir);
			meta.finishedAt = new Date().toISOString();
			meta.totalCostUSD = state.accumulatedCostUSD;
			meta.iterations = state.iteration;
			meta.subResearchersUsed = state.subResearchersUsed;
			meta.aborted = true;
			meta.abortReason = outcome.abortReason;
			await saveMeta(state.runDir, meta);
		} catch {
			/* ignore */
		}
		emit({ phase: "aborted", abortReason: outcome.abortReason });

		const summary = strategy.summarize(state.strategyState);
		const result: DeepResearchResult = strategy.buildResult(
			{
				report: "",
				reportPath: "",
				runDir: state.runDir,
				isPartial: false,
				aborted: true,
				abortReason: outcome.abortReason,
				totalCostUSD: state.accumulatedCostUSD,
				iterations: state.iteration,
				subResearchersUsed: state.subResearchersUsed,
				wallClockSec: Math.floor((Date.now() - state.startTime) / 1000),
			},
			summary,
			state.strategyState,
		);
		return result;
	}

	// Phase 3: Writer (per-strategy).
	emit({ phase: "writing" });
	const allSources = strategy.aggregateSources(state.strategyState);
	await saveSources(state.runDir, allSources);

	const { report, cost: writerCost } = await strategy.writeReport(
		{
			state: state.strategyState,
			brief: state.brief,
			isPartial: state.isPartial,
			budgetStopReason: state.budgetStopReason,
			sources: allSources,
		},
		{
			authStorage,
			modelRegistry,
			writerModel: writerModelObj,
			cwd,
			signal,
		},
	);
	state.accumulatedCostUSD += writerCost;
	const reportPath = await saveReport(state.runDir, report);

	const summary = strategy.summarize(state.strategyState);

	const result: DeepResearchResult = strategy.buildResult(
		{
			report,
			reportPath,
			runDir: state.runDir,
			isPartial: state.isPartial,
			budgetStopReason: state.budgetStopReason,
			doneReason: outcome.doneReason,
			totalCostUSD: state.accumulatedCostUSD,
			iterations: state.iteration,
			subResearchersUsed: state.subResearchersUsed,
			wallClockSec: Math.floor((Date.now() - state.startTime) / 1000),
		},
		summary,
		state.strategyState,
	);

	try {
		const meta = await loadMeta(state.runDir);
		meta.finishedAt = new Date().toISOString();
		meta.totalCostUSD = result.totalCostUSD;
		meta.iterations = result.iterations;
		meta.subResearchersUsed = result.subResearchersUsed;
		meta.isPartial = result.isPartial;
		meta.budgetStopReason = result.budgetStopReason;
		meta.doneReason = result.doneReason;
		await saveMeta(state.runDir, meta);
	} catch {
		/* ignore */
	}

	emit({ phase: "done", result });
	return result;
}
