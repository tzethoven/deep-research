/**
 * Knowledge-gap strategy state shape and helpers.
 *
 * The strategy's `TState` is `KnowledgeGapState`, currently a thin wrapper over
 * `gaps: KnowledgeGap[]`. The supervisor's decision (`SupervisorDecision`)
 * returns the COMPLETE updated gap list each iteration plus a dispatch list.
 *
 * See /workspace/CONTEXT.md for terminology.
 */

import type {
	DeepResearchDetailsBase,
	DeepResearchResultBase,
	GapStatus,
	Source,
	SubResearcherResult,
} from "../../types.js";

export interface KnowledgeGap {
	id: string;
	question: string;
	status: GapStatus;
	priority: number;
	parentGapId?: string;
	/** Iteration in which this gap was last touched (for diff-style supervisor context). */
	closedInIteration?: number;
	/** Populated when status === "closed" or after a finding has been integrated. */
	finding?: string;
	sources?: Source[];
	closingSummary?: string;
	abandonReason?: string;
	confidence?: number;
	unresolved?: string;
}

export interface SupervisorDecisionGap {
	id: string;
	question: string;
	priority: number;
	status: GapStatus;
	parentGapId?: string;
	closingSummary?: string;
	abandonReason?: string;
}

export interface SupervisorDecision {
	gaps: SupervisorDecisionGap[];
	dispatch: string[];
	done: boolean;
	doneReason?: string;
}

export interface KnowledgeGapState {
	gaps: KnowledgeGap[];
}

export interface KnowledgeGapDetails extends DeepResearchDetailsBase {
	kind: "knowledge-gap";
	gapsOpen: number;
	gapsInProgress: number;
	gapsClosed: number;
	gapsAbandoned: number;
}

export interface KnowledgeGapResult extends DeepResearchResultBase {
	kind: "knowledge-gap";
	gapsClosed: number;
	gapsAbandoned: number;
	gapsOpenAtEnd: number;
}

export function emptyKnowledgeGapState(): KnowledgeGapState {
	return { gaps: [] };
}

export function nextGapId(existing: KnowledgeGap[]): number {
	let max = 0;
	for (const g of existing) {
		const m = /^gap-(\d+)$/.exec(g.id);
		if (m) max = Math.max(max, Number(m[1]));
	}
	return max + 1;
}

/**
 * Apply a SupervisorDecision to the run's authoritative gap list.
 *
 * - Renumbers any 'new-N' IDs to 'gap-N' using the next available number.
 * - Preserves carried fields (finding/sources/confidence/unresolved) from the
 *   existing gap when the supervisor closes it.
 * - Records `closedInIteration` when the supervisor closes a gap this iteration.
 *
 * Returns the new gap list and a map from decision-id (incl. 'new-N') to final id.
 */
export function applyDecision(
	existing: KnowledgeGap[],
	decision: SupervisorDecision,
	iteration: number,
): { gaps: KnowledgeGap[]; idMap: Map<string, string> } {
	const byId = new Map(existing.map((g) => [g.id, g]));
	const idMap = new Map<string, string>();
	let nextId = nextGapId(existing);

	const out: KnowledgeGap[] = [];
	for (const dg of decision.gaps) {
		let finalId = dg.id;
		if (dg.id.startsWith("new-")) {
			finalId = `gap-${nextId++}`;
		}
		idMap.set(dg.id, finalId);

		const prev = byId.get(finalId);
		const merged: KnowledgeGap = {
			id: finalId,
			question: dg.question,
			priority: dg.priority,
			status: dg.status,
			parentGapId: dg.parentGapId ?? prev?.parentGapId,
			finding: prev?.finding,
			sources: prev?.sources,
			confidence: prev?.confidence,
			unresolved: prev?.unresolved,
			closingSummary: dg.closingSummary ?? prev?.closingSummary,
			abandonReason: dg.abandonReason ?? prev?.abandonReason,
			closedInIteration: prev?.closedInIteration,
		};

		if (dg.status === "closed" && prev?.status !== "closed") {
			merged.closedInIteration = iteration;
		}
		out.push(merged);
	}

	return { gaps: out, idMap };
}

/**
 * Integrate sub-researcher results into the gap list.
 *
 * Per ADR-0005: the orchestrator does NOT close gaps — only the supervisor
 * does. So when a finding comes back successfully we store it on the gap and
 * leave the status as 'open' so the supervisor sees it next iteration. When
 * the sub-researcher fails to submit, we mark 'abandoned'.
 */
export function integrateFindings(
	gaps: KnowledgeGap[],
	results: SubResearcherResult[],
): KnowledgeGap[] {
	const byId = new Map(gaps.map((g) => [g.id, g]));
	for (const r of results) {
		const gap = byId.get(r.id);
		if (!gap) continue;
		if (r.submission) {
			gap.finding = r.submission.finding;
			gap.sources = r.submission.sources;
			gap.confidence = r.submission.confidence;
			gap.unresolved = r.submission.unresolved;
			gap.status = "open";
		} else {
			gap.status = "abandoned";
			gap.abandonReason =
				`Sub-researcher failed to submit a finding ` +
				`(exit ${r.exitCode}${r.stopReason ? `, ${r.stopReason}` : ""})` +
				(r.errorMessage ? `: ${r.errorMessage.slice(0, 200)}` : "");
		}
	}
	return gaps;
}

export function findGap(gaps: KnowledgeGap[], id: string): KnowledgeGap | undefined {
	return gaps.find((g) => g.id === id);
}

export function partitionGaps(gaps: KnowledgeGap[]): {
	open: KnowledgeGap[];
	inProgress: KnowledgeGap[];
	closed: KnowledgeGap[];
	abandoned: KnowledgeGap[];
} {
	const open: KnowledgeGap[] = [];
	const inProgress: KnowledgeGap[] = [];
	const closed: KnowledgeGap[] = [];
	const abandoned: KnowledgeGap[] = [];
	for (const g of gaps) {
		if (g.status === "open") open.push(g);
		else if (g.status === "in-progress") inProgress.push(g);
		else if (g.status === "closed") closed.push(g);
		else abandoned.push(g);
	}
	return { open, inProgress, closed, abandoned };
}
