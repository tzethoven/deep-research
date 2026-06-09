/**
 * Strategy plug-in seam (ADR-0006).
 *
 * A `Research Strategy` (CONTEXT.md) is a self-contained module that owns:
 *   - its own state shape (`TState`)
 *   - its own supervisor decision schema (`TDecision`) and prompt construction
 *   - its own sub-researcher prompt builder (task framing only — the
 *     `submit_finding` tool contract is universal)
 *   - its own persistence files
 *   - its own renderer (running + done views)
 *   - its own writer prompt
 *
 * The orchestrator owns brief generation, sub-researcher spawning, concurrency,
 * budget enforcement, persistence directory layout, sources aggregation,
 * iteration-artifact envelope, and `phase` lifecycle.
 *
 * The unit of work flowing supervisor → sub-researcher is a universal
 * `DispatchItem`: every strategy ultimately closes *something* by spawning a
 * sub-researcher, and the orchestrator only needs `{id, question, prompt}`.
 */

import type { AuthStorage, ModelRegistry } from "@mariozechner/pi-coding-agent";
import type { Model } from "@mariozechner/pi-ai";
import type { Container, Text } from "@mariozechner/pi-tui";
import type {
	DeepResearchDetails,
	DeepResearchResult,
	RunBudget,
	Source,
	SubResearcherResult,
} from "../types.js";

export type StrategyName =
	| "knowledge-gap"
	| "tree-decomposition"
	| "hypothesis-driven";

/**
 * One unit of work to dispatch to a sub-researcher this iteration. Every
 * strategy maps its current decision to a list of these.
 */
export interface DispatchItem {
	/** Stable id for this unit of work (e.g. `gap-3`, `topic-2`, `inv-5`). */
	id: string;
	/** Human-readable question shown in UI and used in the sub-researcher prompt. */
	question: string;
	/**
	 * Strategy-tailored task framing for the sub-researcher (used as the user
	 * message for the spawned subprocess). The system prompt is built
	 * separately by `buildSubResearcherPrompt(...)`.
	 */
	subResearcherPrompt: string;
}

export interface SupervisorServices {
	authStorage: AuthStorage;
	modelRegistry: ModelRegistry;
	supervisorModel: Model<any>;
	cwd: string;
	signal?: AbortSignal;
}

export interface WriterServices {
	authStorage: AuthStorage;
	modelRegistry: ModelRegistry;
	writerModel: Model<any>;
	cwd: string;
	signal?: AbortSignal;
}

export interface DecideArgs<TState> {
	brief: string;
	state: TState;
	iteration: number;
	budget: RunBudget;
	remaining: { subResearchers: number; costUSD: number };
	/** Findings just integrated this iteration (strategy may use for diff-style context). */
	latestResults: SubResearcherResult[];
}

export type DecideOutcome<TDecision> =
	| { kind: "decision"; decision: TDecision; cost: number }
	| { kind: "abort"; reason: string; cost: number };

export interface ApplyDecisionResult<TState> {
	state: TState;
	dispatch: DispatchItem[];
	done: boolean;
	doneReason?: string;
}

export interface StrategySummary {
	open: number;
	inProgress: number;
	done: number;
	abandoned: number;
}

export interface PersistenceFile<TState> {
	filename: string;
	/** Project current state to a JSON-serializable shape. */
	save(state: TState): unknown;
	/** Merge a previously-saved blob back into the accumulating state. */
	load(raw: unknown, state: TState): TState;
}

export interface WriteReportArgs<TState> {
	state: TState;
	brief: string;
	isPartial: boolean;
	budgetStopReason?: string;
	/** Pre-aggregated, de-duplicated sources from `state` (orchestrator-built). */
	sources: Source[];
}

export interface SubResearcherPromptParts {
	systemPrompt: string;
	userMessage: string;
}

/**
 * Strategy interface. `TState` is the strategy's authoritative in-memory state;
 * `TDecision` is whatever the supervisor LLM returns each iteration.
 *
 * `TDetails` and `TResult` are the strategy's `kind`-tagged variants of the
 * `DeepResearchDetails` / `DeepResearchResult` discriminated unions.
 */
export interface Strategy<TState, TDecision> {
	name: StrategyName;
	/** One-liner shown in the strategy picker. */
	pickerLabel: string;
	/** Short "best fit" description, sourced from ADR-0004. */
	pickerDescription: string;

	initialState(brief: string): TState;

	decide(
		args: DecideArgs<TState>,
		services: SupervisorServices,
	): Promise<DecideOutcome<TDecision>>;

	applyDecision(
		state: TState,
		decision: TDecision,
		iteration: number,
	): ApplyDecisionResult<TState>;

	integrateFindings(state: TState, results: SubResearcherResult[]): TState;

	summarize(state: TState): StrategySummary;

	buildSubResearcherPrompt(
		brief: string,
		item: DispatchItem,
	): SubResearcherPromptParts;

	writeReport(
		args: WriteReportArgs<TState>,
		services: WriterServices,
	): Promise<{ report: string; cost: number }>;

	/** Aggregate all sources visible in the current state for the writer + sources.json. */
	aggregateSources(state: TState): Source[];

	/**
	 * Render the strategy-specific BODY of the running view as a multi-line
	 * string. The orchestrator-side `ui/render.ts` prepends the chrome line
	 * (`${icon} ${title} ${phase}`) and joins; lines should be 2-space indented
	 * to match v1 output.
	 */
	renderRunning(details: DeepResearchDetails, theme: any): string;

	/**
	 * One-line summary used in both the collapsed-done line and the expanded
	 * header. Strategy-specific phrasing (knowledge-gap counts vs. tree
	 * sub-topics vs. hypothesis verdicts).
	 */
	doneSummary(result: DeepResearchResult): string;

	/**
	 * Strategy-specific component(s) appended to the expanded done view, after
	 * the chrome (icon, summary, runDir, ── Report ── separator).
	 */
	renderDoneExpanded(
		result: DeepResearchResult,
		theme: any,
	): Text | Container;

	/**
	 * Build the kind-tagged `DeepResearchDetails` variant for this strategy.
	 * Called every time the orchestrator emits a progress update; lets the
	 * orchestrator stay branch-free across strategies.
	 */
	buildDetails(
		base: import("../types.js").DeepResearchDetailsBase,
		summary: StrategySummary,
		state: TState,
	): DeepResearchDetails;

	/**
	 * Build the kind-tagged `DeepResearchResult` variant for this strategy.
	 * Called once at the end of a run (or on abort).
	 */
	buildResult(
		base: import("../types.js").DeepResearchResultBase,
		summary: StrategySummary,
		state: TState,
	): DeepResearchResult;

	persistence: { files: Array<PersistenceFile<TState>> };
}
