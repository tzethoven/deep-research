/**
 * Shared types for the deep-research extension.
 *
 * Strategy-specific shapes live in `strategies/{name}/state.ts`. This file
 * defines orchestrator-level base types and discriminated unions that all
 * strategies populate variants of.
 *
 * See /workspace/CONTEXT.md for terminology, ADR-0006 for the seam shape.
 */

import type {
	KnowledgeGap,
	KnowledgeGapDetails,
	KnowledgeGapResult,
} from "./strategies/knowledge-gap/state.js";
import type {
	TreeDecompositionDetails,
	TreeDecompositionResult,
} from "./strategies/tree-decomposition/state.js";
import type {
	HypothesisDrivenDetails,
	HypothesisDrivenResult,
} from "./strategies/hypothesis-driven/state.js";
import type { StrategyName } from "./strategies/types.js";

export type { StrategyName } from "./strategies/types.js";

/** Status of a unit of work (gap / sub-topic / investigation). Not all strategies use all statuses. */
export type UnitStatus = "open" | "in-progress" | "closed" | "abandoned";

/** Legacy alias kept for the knowledge-gap strategy. */
export type GapStatus = UnitStatus;

export interface Source {
	url: string;
	title: string;
	excerpt: string;
}

export interface FindingSubmission {
	finding: string;
	sources: Source[];
	unresolved: string;
	confidence: number;
}

export interface RunBudget {
	maxIterations: number;
	maxSubResearchersTotal: number;
	maxConcurrentSubResearchers: number;
	maxCostUSD: number;
	maxWallClockMinutes: number;
}

export interface RunConfig {
	budget: RunBudget;
	clarifierModel: { provider: string; modelId: string };
	briefModel: { provider: string; modelId: string };
	supervisorModel: { provider: string; modelId: string };
	subResearcherModel: { provider: string; modelId: string };
	writerModel: { provider: string; modelId: string };
	outputDir: string;
	resume?: string;
	/** Selected strategy. Defaults to `"knowledge-gap"` if unset. */
	strategy?: StrategyName;
}

export interface SubResearcherUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	turns: number;
}

/**
 * Result returned by one spawned sub-researcher subprocess.
 *
 * `id` is the strategy-defined unit-of-work id (gap-N / topic-N / inv-N).
 * Renamed from `gapId` in v1 — see ADR-0006.
 */
export interface SubResearcherResult {
	id: string;
	question: string;
	exitCode: number;
	submission: FindingSubmission | null;
	stderr: string;
	usage: SubResearcherUsage;
	stopReason?: string;
	errorMessage?: string;
	durationMs: number;
}

/** Phase lifecycle. `aborted` is distinct from a budget-stopped partial run (ADR-0006). */
export type Phase =
	| "scope"
	| "researching"
	| "writing"
	| "done"
	| "error"
	| "aborted";

/** Strategy-agnostic chrome shared by every `DeepResearchDetails` variant. */
export interface DeepResearchDetailsBase {
	phase: Phase;
	runDir?: string;
	brief?: string;
	iteration: number;
	maxIterations: number;
	activeSubResearchers: Array<{ id: string; question: string }>;
	subResearcherResults: SubResearcherResult[];
	accumulatedCostUSD: number;
	maxCostUSD: number;
	subResearchersUsed: number;
	maxSubResearchersTotal: number;
	startTime: number;
	wallClockSec: number;
	maxWallClockMin: number;
	result?: DeepResearchResult;
	errorMessage?: string;
	abortReason?: string;
}

/** Strategy-agnostic chrome shared by every `DeepResearchResult` variant. */
export interface DeepResearchResultBase {
	report: string;
	reportPath: string;
	runDir: string;
	isPartial: boolean;
	budgetStopReason?: string;
	doneReason?: string;
	totalCostUSD: number;
	iterations: number;
	subResearchersUsed: number;
	wallClockSec: number;
	/** Whether the run aborted (no report produced). Mutually exclusive with isPartial. */
	aborted?: boolean;
	abortReason?: string;
}

/**
 * Discriminated union of per-strategy detail shapes. New strategies extend the
 * union by adding a `kind: "..."` variant.
 */
export type DeepResearchDetails =
	| KnowledgeGapDetails
	| TreeDecompositionDetails
	| HypothesisDrivenDetails;

/**
 * Discriminated union of per-strategy result shapes.
 */
export type DeepResearchResult =
	| KnowledgeGapResult
	| TreeDecompositionResult
	| HypothesisDrivenResult;

/**
 * Generic run-state envelope. Strategy-specific state lives at
 * `state.strategyState` and is opaque to the orchestrator.
 */
export interface RunState<TStrategyState = unknown> {
	runId: string;
	runDir: string;
	brief: string;
	strategy: StrategyName;
	strategyState: TStrategyState;
	iteration: number;
	subResearchersUsed: number;
	accumulatedCostUSD: number;
	startTime: number;
	isPartial: boolean;
	budgetStopReason?: string;
	aborted?: boolean;
	abortReason?: string;
	/** Findings integrated in the most recent iteration (passed back to `decide()`). */
	lastResults: SubResearcherResult[];
}

export const STANDARD_BUDGET: RunBudget = {
	maxIterations: 6,
	maxSubResearchersTotal: 20,
	maxConcurrentSubResearchers: 4,
	maxCostUSD: 20,
	maxWallClockMinutes: 15,
};

export const QUICK_BUDGET: RunBudget = {
	maxIterations: 3,
	maxSubResearchersTotal: 8,
	maxConcurrentSubResearchers: 3,
	maxCostUSD: 3,
	maxWallClockMinutes: 5,
};

/**
 * Last-resort fallback models, used only when no model override is given AND
 * the surrounding pi session has no active model (rare — e.g. some headless
 * RPC modes). Normal operation: the extension uses `ctx.model` from the
 * current pi session, so it inherits whichever provider is already
 * authenticated. See `orchestrator/resolve-models.ts`.
 */
export const DEFAULT_MODELS = {
	clarifier: { provider: "amazon-bedrock", modelId: "eu.anthropic.claude-haiku-4-5-20251001-v1:0" },
	brief: { provider: "amazon-bedrock", modelId: "eu.anthropic.claude-haiku-4-5-20251001-v1:0" },
	supervisor: { provider: "amazon-bedrock", modelId: "eu.anthropic.claude-sonnet-4-5-20250929-v1:0" },
	subResearcher: { provider: "amazon-bedrock", modelId: "eu.anthropic.claude-sonnet-4-5-20250929-v1:0" },
	writer: { provider: "amazon-bedrock", modelId: "eu.anthropic.claude-sonnet-4-5-20250929-v1:0" },
} as const;

// Re-export legacy knowledge-gap types so existing callers keep working.
export type { KnowledgeGap } from "./strategies/knowledge-gap/state.js";
export type {
	SupervisorDecision,
	SupervisorDecisionGap,
} from "./strategies/knowledge-gap/state.js";
