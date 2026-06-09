/**
 * Tree-decomposition strategy state shape and helpers (Issue 2).
 *
 * Best fit: surveys and explicit comparisons. The supervisor decomposes the
 * brief into a flat list of independent sub-topics on iteration 1, then on
 * subsequent iterations may spawn follow-up sub-topics under existing ones
 * (forming a forest), abandon dead ends, attach `coverageSummary` strings to
 * researched topics for context compression, and signal `done`.
 *
 * Lifecycle per ADR-0006 / CONTEXT.md:
 *   open → in-progress (orchestrator) → researched | abandoned
 *
 * Note `researched`, not `closed`: tree-decomposition has no separate
 * supervisor "closure" step — a returned finding is sufficient.
 *
 * See /workspace/CONTEXT.md for terminology.
 */

import type {
	DeepResearchDetailsBase,
	DeepResearchResultBase,
	Source,
	SubResearcherResult,
} from "../../types.js";

export type SubTopicStatus = "open" | "in-progress" | "researched" | "abandoned";

export interface SubTopic {
	id: string; // "topic-1", "topic-2", ...
	question: string;
	status: SubTopicStatus;
	priority: number;
	parentTopicId?: string;
	finding?: string;
	sources?: Source[];
	confidence?: number;
	unresolved?: string;
	abandonReason?: string;
	/** One-line summary written by the supervisor during a reflect call (compresses prior topics). */
	coverageSummary?: string;
	spawnedInIteration: number;
}

export interface TreeDecompositionState {
	subTopics: SubTopic[];
	decomposed: boolean;
	/** Whether the most recent reflect decision returned `done: true`. Combined with
	 *  "all sub-topics terminal" to gate the run-end. */
	reflectSignalledDone: boolean;
	/** doneReason from the most recent reflect decision. */
	lastDoneReason?: string;
	/** Set when the supervisor's decompose call hinted that the brief is comparison-shaped. */
	comparisonShaped?: boolean;
}

/**
 * Decompose-mode supervisor decision (iteration 1).
 */
export interface DecomposeDecision {
	kind: "decompose";
	subTopics: Array<{ question: string; priority: number }>;
	/** Heuristic flag from the supervisor: brief is asking for an explicit comparison. */
	comparisonShaped?: boolean;
}

/**
 * Reflect-mode supervisor decision (iteration ≥ 2).
 */
export interface ReflectDecision {
	kind: "reflect";
	followUps: Array<{ question: string; parentTopicId: string; priority: number }>;
	abandons: Array<{ id: string; reason: string }>;
	coverageSummaries: Array<{ id: string; summary: string }>;
	done: boolean;
	doneReason?: string;
}

export type TreeDecision = DecomposeDecision | ReflectDecision;

export interface TreeDecompositionDetails extends DeepResearchDetailsBase {
	kind: "tree-decomposition";
	topicsOpen: number;
	topicsInProgress: number;
	topicsResearched: number;
	topicsAbandoned: number;
}

export interface TreeDecompositionResult extends DeepResearchResultBase {
	kind: "tree-decomposition";
	topicsResearched: number;
	topicsAbandoned: number;
	topicsOpenAtEnd: number;
	/** Full sub-topic forest at run end — rendered as an ASCII tree in the
	 *  done-expanded view. Persisted on disk in `subtopics.json`; carried on
	 *  the result envelope so the TUI can render it without re-reading state. */
	subTopics: SubTopic[];
}

export function emptyTreeDecompositionState(): TreeDecompositionState {
	return {
		subTopics: [],
		decomposed: false,
		reflectSignalledDone: false,
	};
}

export function nextTopicId(existing: SubTopic[]): number {
	let max = 0;
	for (const t of existing) {
		const m = /^topic-(\d+)$/.exec(t.id);
		if (m) max = Math.max(max, Number(m[1]));
	}
	return max + 1;
}

export function partitionSubTopics(topics: SubTopic[]): {
	open: SubTopic[];
	inProgress: SubTopic[];
	researched: SubTopic[];
	abandoned: SubTopic[];
} {
	const open: SubTopic[] = [];
	const inProgress: SubTopic[] = [];
	const researched: SubTopic[] = [];
	const abandoned: SubTopic[] = [];
	for (const t of topics) {
		if (t.status === "open") open.push(t);
		else if (t.status === "in-progress") inProgress.push(t);
		else if (t.status === "researched") researched.push(t);
		else abandoned.push(t);
	}
	return { open, inProgress, researched, abandoned };
}

/**
 * Apply a TreeDecision to the current state.
 *
 * - Decompose mode: creates sub-topic records for each proposed sub-topic;
 *   sets `state.decomposed = true`.
 * - Reflect mode: spawns follow-ups (linked via `parentTopicId`), marks
 *   abandons, attaches coverage summaries, records the done signal.
 *
 * Returns the next state (mutating-in-place for in-array fields is OK; we
 * return a fresh `TreeDecompositionState` reference for clarity).
 */
export function applyDecision(
	state: TreeDecompositionState,
	decision: TreeDecision,
	iteration: number,
): TreeDecompositionState {
	if (decision.kind === "decompose") {
		if (state.decomposed) {
			// Defensive: shouldn't happen, but if the supervisor re-decomposes,
			// we ignore it rather than wiping prior work.
			return state;
		}
		let n = nextTopicId(state.subTopics);
		const newTopics: SubTopic[] = decision.subTopics.map((s) => ({
			id: `topic-${n++}`,
			question: s.question,
			status: "open" as const,
			priority: s.priority,
			spawnedInIteration: iteration,
		}));
		return {
			...state,
			subTopics: [...state.subTopics, ...newTopics],
			decomposed: true,
			comparisonShaped: decision.comparisonShaped ?? state.comparisonShaped,
		};
	}

	// Reflect mode.
	const byId = new Map(state.subTopics.map((t) => [t.id, t]));

	for (const a of decision.abandons) {
		const t = byId.get(a.id);
		if (!t) continue;
		if (t.status === "researched") continue; // can't un-research
		t.status = "abandoned";
		t.abandonReason = a.reason;
	}

	for (const c of decision.coverageSummaries) {
		const t = byId.get(c.id);
		if (!t) continue;
		t.coverageSummary = c.summary;
	}

	let n = nextTopicId(state.subTopics);
	const followUps: SubTopic[] = decision.followUps.map((f) => ({
		id: `topic-${n++}`,
		question: f.question,
		status: "open" as const,
		priority: f.priority,
		parentTopicId: f.parentTopicId,
		spawnedInIteration: iteration,
	}));

	return {
		...state,
		subTopics: [...state.subTopics, ...followUps],
		reflectSignalledDone: decision.done,
		lastDoneReason: decision.doneReason ?? state.lastDoneReason,
	};
}

/**
 * Integrate sub-researcher results into sub-topic state.
 *
 * Successful submissions transition `open|in-progress → researched`. Failures
 * transition to `abandoned` with a reason recorded in `abandonReason`.
 */
export function integrateFindings(
	state: TreeDecompositionState,
	results: SubResearcherResult[],
): TreeDecompositionState {
	const byId = new Map(state.subTopics.map((t) => [t.id, t]));
	for (const r of results) {
		const t = byId.get(r.id);
		if (!t) continue;
		if (r.submission) {
			t.finding = r.submission.finding;
			t.sources = r.submission.sources;
			t.confidence = r.submission.confidence;
			t.unresolved = r.submission.unresolved;
			t.status = "researched";
		} else {
			t.status = "abandoned";
			t.abandonReason =
				`Sub-researcher failed to submit a finding ` +
				`(exit ${r.exitCode}${r.stopReason ? `, ${r.stopReason}` : ""})` +
				(r.errorMessage ? `: ${r.errorMessage.slice(0, 200)}` : "");
		}
	}
	return state;
}

/**
 * The "all sub-topics terminal" half of the done predicate (per the spec).
 * Combined with `state.reflectSignalledDone`, the orchestrator-visible
 * `applyDecision().done` gates run termination.
 */
export function allTerminal(topics: SubTopic[]): boolean {
	if (topics.length === 0) return false;
	return topics.every((t) => t.status === "researched" || t.status === "abandoned");
}
