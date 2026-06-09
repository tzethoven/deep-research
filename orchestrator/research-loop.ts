/**
 * Phase 2: the strategy-agnostic research loop.
 *
 * Per ADR-0002 the Supervisor is plain TS code making one structured LLM call
 * per Iteration; per ADR-0001 we own the spawn pattern locally; per ADR-0006
 * the loop calls through a `Strategy` interface and never branches on the
 * strategy name.
 *
 * Budgets are enforced HERE, in code, not by prompt.
 */

import type { AuthStorage, ModelRegistry } from "@mariozechner/pi-coding-agent";
import type { Model } from "@mariozechner/pi-ai";
import type {
	DeepResearchDetails,
	RunBudget,
	RunState,
	SubResearcherResult,
} from "../types.js";
import { findModel } from "./llm.js";
import { saveIterationArtifact, saveStrategyState } from "./persistence.js";
import { spawnSubResearcher } from "./spawn.js";
import type { DispatchItem, Strategy } from "../strategies/types.js";

export interface ResearchLoopServices {
	authStorage: AuthStorage;
	modelRegistry: ModelRegistry;
	supervisorModel: Model<any>;
	subResearcherModel: { provider: string; modelId: string };
	cwd: string;
	signal?: AbortSignal;
}

export type LoopUpdate = (details: Partial<DeepResearchDetails>) => void;

function elapsedMs(state: RunState): number {
	return Date.now() - state.startTime;
}

function checkBudget(state: RunState, budget: RunBudget): string | null {
	if (state.iteration >= budget.maxIterations) return "maxIterations";
	if (state.subResearchersUsed >= budget.maxSubResearchersTotal) return "maxSubResearchersTotal";
	if (state.accumulatedCostUSD >= budget.maxCostUSD) return "maxCostUSD";
	if (elapsedMs(state) / 60000 >= budget.maxWallClockMinutes) return "maxWallClockMinutes";
	return null;
}

async function mapWithConcurrencyLimit<TIn, TOut>(
	items: TIn[],
	concurrency: number,
	fn: (item: TIn, index: number) => Promise<TOut>,
): Promise<TOut[]> {
	if (items.length === 0) return [];
	const limit = Math.max(1, Math.min(concurrency, items.length));
	const results: TOut[] = new Array(items.length);
	let nextIndex = 0;
	const workers = new Array(limit).fill(null).map(async () => {
		while (true) {
			const i = nextIndex++;
			if (i >= items.length) return;
			results[i] = await fn(items[i], i);
		}
	});
	await Promise.all(workers);
	return results;
}

export interface ResearchLoopOutcome {
	doneReason?: string;
	aborted?: boolean;
	abortReason?: string;
}

/**
 * The strategy-agnostic research loop. Mutates run-state fields in place.
 *
 * Strategy hooks called per iteration:
 *   - `decide()`: supervisor LLM call (or abort sentinel)
 *   - `applyDecision()`: produce next state + dispatch list
 *   - persistence write of state files declared by `strategy.persistence.files`
 *   - parallel sub-researcher spawning via `buildSubResearcherPrompt()`
 *   - `integrateFindings()`: fold sub-researcher submissions back into state
 */
export async function runResearchLoop<TState, TDecision>(
	state: RunState<TState>,
	strategy: Strategy<TState, TDecision>,
	budget: RunBudget,
	services: ResearchLoopServices,
	onUpdate: LoopUpdate,
): Promise<ResearchLoopOutcome> {
	let doneReason: string | undefined;

	while (true) {
		const stopReason = checkBudget(state, budget);
		if (stopReason) {
			state.isPartial = true;
			state.budgetStopReason = stopReason;
			break;
		}
		if (services.signal?.aborted) {
			state.isPartial = true;
			state.budgetStopReason = "aborted";
			break;
		}

		state.iteration += 1;

		onUpdate({ phase: "researching", iteration: state.iteration });

		// Strategy decides: supervisor LLM call, or abort sentinel.
		const outcome = await strategy
			.decide(
				{
					brief: state.brief,
					state: state.strategyState,
					iteration: state.iteration,
					budget,
					remaining: {
						subResearchers: budget.maxSubResearchersTotal - state.subResearchersUsed,
						costUSD: Math.max(0, budget.maxCostUSD - state.accumulatedCostUSD),
					},
					latestResults: state.lastResults,
				},
				{
					authStorage: services.authStorage,
					modelRegistry: services.modelRegistry,
					supervisorModel: services.supervisorModel,
					cwd: services.cwd,
					signal: services.signal,
				},
			)
			.catch((err) => {
				return { kind: "error" as const, error: err as Error };
			});

		if ("kind" in outcome && outcome.kind === "error") {
			state.isPartial = true;
			state.budgetStopReason = `supervisor_error: ${outcome.error.message}`;
			break;
		}

		state.accumulatedCostUSD += outcome.cost;

		if (outcome.kind === "abort") {
			state.aborted = true;
			state.abortReason = outcome.reason;
			return { aborted: true, abortReason: outcome.reason };
		}

		// outcome.kind === "decision"
		const decision = outcome.decision;
		const applied = strategy.applyDecision(state.strategyState, decision, state.iteration);
		state.strategyState = applied.state;
		await saveStrategyState(state.runDir, strategy.persistence.files, state.strategyState);

		// Concurrency cap, then total cap.
		let dispatch: DispatchItem[] = applied.dispatch.slice(
			0,
			budget.maxConcurrentSubResearchers,
		);
		const remaining = budget.maxSubResearchersTotal - state.subResearchersUsed;
		dispatch = dispatch.slice(0, Math.max(0, remaining));

		const artifact = {
			iteration: state.iteration,
			decision: decision as unknown,
			dispatched: dispatch.map((d) => d.id),
			findings: [] as Array<{
				id: string;
				exitCode: number;
				submission: SubResearcherResult["submission"];
				stderr?: string;
				usage?: unknown;
				stopReason?: string;
				errorMessage?: string;
			}>,
			supervisorCostUSD: outcome.cost,
			subResearcherCostUSD: 0,
		};

		if (applied.done) {
			doneReason = applied.doneReason ?? "supervisor signalled done";
			await saveIterationArtifact(state.runDir, artifact);
			break;
		}
		if (dispatch.length === 0) {
			doneReason = "no further dispatch";
			await saveIterationArtifact(state.runDir, artifact);
			break;
		}

		const activeMeta = dispatch.map((d) => ({ id: d.id, question: d.question }));
		onUpdate({
			phase: "researching",
			iteration: state.iteration,
			activeSubResearchers: activeMeta,
		});

		const results: SubResearcherResult[] = await mapWithConcurrencyLimit(
			dispatch,
			budget.maxConcurrentSubResearchers,
			async (item) => {
				const prompts = strategy.buildSubResearcherPrompt(state.brief, item);
				return spawnSubResearcher({
					item: { ...item, subResearcherPrompt: prompts.userMessage },
					systemPrompt: prompts.systemPrompt,
					cwd: services.cwd,
					model: services.subResearcherModel,
					signal: services.signal,
					onProgress: () => onUpdate({}),
				});
			},
		);

		state.subResearchersUsed += dispatch.length;
		for (const r of results) state.accumulatedCostUSD += r.usage.cost;

		state.strategyState = strategy.integrateFindings(state.strategyState, results);
		state.lastResults = results;
		await saveStrategyState(state.runDir, strategy.persistence.files, state.strategyState);

		artifact.findings = results.map((r) => ({
			id: r.id,
			exitCode: r.exitCode,
			submission: r.submission,
			stderr: r.stderr,
			usage: r.usage,
			stopReason: r.stopReason,
			errorMessage: r.errorMessage,
		}));
		artifact.subResearcherCostUSD = results.reduce((sum, r) => sum + r.usage.cost, 0);
		await saveIterationArtifact(state.runDir, artifact);

		onUpdate({
			phase: "researching",
			iteration: state.iteration,
			activeSubResearchers: [],
			subResearcherResults: results,
		});
	}

	return { doneReason };
}

export function resolveSubResearcherModelRef(
	registry: ModelRegistry,
	ref: { provider: string; modelId: string },
): { provider: string; modelId: string } {
	findModel(registry, ref.provider, ref.modelId);
	return ref;
}
