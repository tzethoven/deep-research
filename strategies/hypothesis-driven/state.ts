/**
 * Hypothesis-driven strategy state shape and helpers (Issue 3).
 *
 * Best fit: truth-seeking and verification ("Is claim Z really true?",
 * "Does A cause B?"). Scope is literature-review only — Sub-researchers
 * gather web evidence, they do not propose or run experiments.
 *
 * Two-level state:
 *   - `Hypothesis` records: long-lived items being JUDGED by the supervisor.
 *     Lifecycle: active → supported | falsified | abandoned.
 *   - `Investigation` records: units of work being RUN. Lifecycle:
 *     open → in-progress → complete | abandoned. One hypothesis may be
 *     probed by multiple investigations across iterations.
 *
 * Done predicate: every hypothesis terminal AND most recent reflect call
 * returned `done: true`. Confidence thresholds for `supported`/`falsified`
 * are PROMPT-LEVEL concerns, never magic constants in code.
 *
 * See /workspace/CONTEXT.md for terminology.
 */

import type {
	DeepResearchDetailsBase,
	DeepResearchResultBase,
	Source,
	SubResearcherResult,
} from "../../types.js";

export type HypothesisStatus = "active" | "supported" | "falsified" | "abandoned";
export type InvestigationStatus = "open" | "in-progress" | "complete" | "abandoned";
export type InvestigationIntent = "confirm" | "falsify" | "explore";

export interface Hypothesis {
	id: string; // "hyp-1", "hyp-2", ...
	claim: string;
	status: HypothesisStatus;
	/** -1 = leaning falsified, 0 = unknown, +1 = leaning supported. */
	confidence: number;
	/** Supervisor's running summary of why confidence is where it is. */
	rationale: string;
	investigationIds: string[];
	spawnedInIteration: number;
	resolvedInIteration?: number;
}

export interface Investigation {
	id: string; // "inv-1", "inv-2", ...
	hypothesisId: string;
	query: string;
	intent: InvestigationIntent;
	status: InvestigationStatus;
	/** Markdown blob with VERDICT/EVIDENCE FOR/EVIDENCE AGAINST/CONFIDENCE sections. */
	finding?: string;
	sources?: Source[];
	confidence?: number;
	unresolved?: string;
	abandonReason?: string;
	/** One-line summary the supervisor wrote during reflect, used to compress prior investigations. */
	outcomeSummary?: string;
	spawnedInIteration: number;
}

export interface HypothesisState {
	hypotheses: Hypothesis[];
	investigations: Investigation[];
	bootstrapped: boolean;
	/** Whether the most recent reflect decision returned `done: true`. */
	reflectSignalledDone: boolean;
	lastDoneReason?: string;
}

/** Bootstrap-mode supervisor decision (iteration 1). */
export interface BootstrapDecision {
	kind: "bootstrap";
	hypotheses: Array<{ claim: string }>;
	initialInvestigations: Array<{
		hypothesisIndex: number; // index into the proposed hypotheses array
		query: string;
		intent: InvestigationIntent;
	}>;
}

/** Reflect-mode supervisor decision (iteration ≥ 2). */
export interface ReflectDecision {
	kind: "reflect";
	hypothesisUpdates: Array<{
		id: string;
		confidence: number;
		rationale: string;
		status?: HypothesisStatus;
	}>;
	newInvestigations: Array<{
		hypothesisId: string;
		query: string;
		intent: InvestigationIntent;
	}>;
	abandonInvestigations: string[];
	outcomeSummaries: Array<{ investigationId: string; summary: string }>;
	done: boolean;
	doneReason?: string;
}

export type HypothesisDecision = BootstrapDecision | ReflectDecision;

export interface HypothesisDrivenDetails extends DeepResearchDetailsBase {
	kind: "hypothesis-driven";
	hypothesesActive: number;
	hypothesesSupported: number;
	hypothesesFalsified: number;
	hypothesesAbandoned: number;
	investigationsOpen: number;
	investigationsInProgress: number;
	investigationsComplete: number;
	investigationsAbandoned: number;
}

export interface HypothesisDrivenResult extends DeepResearchResultBase {
	kind: "hypothesis-driven";
	hypothesesSupported: number;
	hypothesesFalsified: number;
	hypothesesAbandoned: number;
	hypothesesActiveAtEnd: number;
	investigationsComplete: number;
	investigationsAbandoned: number;
	investigationsOpenAtEnd: number;
	/** Full hypothesis + investigation tables at run end — rendered as a
	 *  two-level tree in the done-expanded view. Persisted on disk in
	 *  hypotheses.json + investigations.json; carried on the result envelope
	 *  so the TUI can render it without re-reading state. */
	hypotheses: Hypothesis[];
	investigations: Investigation[];
}

export function emptyHypothesisState(): HypothesisState {
	return {
		hypotheses: [],
		investigations: [],
		bootstrapped: false,
		reflectSignalledDone: false,
	};
}

export function nextHypothesisId(existing: Hypothesis[]): number {
	let max = 0;
	for (const h of existing) {
		const m = /^hyp-(\d+)$/.exec(h.id);
		if (m) max = Math.max(max, Number(m[1]));
	}
	return max + 1;
}

export function nextInvestigationId(existing: Investigation[]): number {
	let max = 0;
	for (const i of existing) {
		const m = /^inv-(\d+)$/.exec(i.id);
		if (m) max = Math.max(max, Number(m[1]));
	}
	return max + 1;
}

export function partitionHypotheses(hyps: Hypothesis[]): {
	active: Hypothesis[];
	supported: Hypothesis[];
	falsified: Hypothesis[];
	abandoned: Hypothesis[];
} {
	const active: Hypothesis[] = [];
	const supported: Hypothesis[] = [];
	const falsified: Hypothesis[] = [];
	const abandoned: Hypothesis[] = [];
	for (const h of hyps) {
		if (h.status === "active") active.push(h);
		else if (h.status === "supported") supported.push(h);
		else if (h.status === "falsified") falsified.push(h);
		else abandoned.push(h);
	}
	return { active, supported, falsified, abandoned };
}

export function partitionInvestigations(invs: Investigation[]): {
	open: Investigation[];
	inProgress: Investigation[];
	complete: Investigation[];
	abandoned: Investigation[];
} {
	const open: Investigation[] = [];
	const inProgress: Investigation[] = [];
	const complete: Investigation[] = [];
	const abandoned: Investigation[] = [];
	for (const i of invs) {
		if (i.status === "open") open.push(i);
		else if (i.status === "in-progress") inProgress.push(i);
		else if (i.status === "complete") complete.push(i);
		else abandoned.push(i);
	}
	return { open, inProgress, complete, abandoned };
}

/**
 * The "all hypotheses terminal" half of the done predicate.
 */
export function allHypothesesTerminal(hyps: Hypothesis[]): boolean {
	if (hyps.length === 0) return false;
	return hyps.every(
		(h) => h.status === "supported" || h.status === "falsified" || h.status === "abandoned",
	);
}

/**
 * Apply a HypothesisDecision to the current state.
 *
 * - Bootstrap: creates hypotheses and the initial investigations.
 * - Reflect: applies hypothesis updates, abandons investigations, attaches
 *   outcome summaries, creates new investigations, records the done signal.
 *
 * Returns a new HypothesisState reference.
 */
export function applyDecision(
	state: HypothesisState,
	decision: HypothesisDecision,
	iteration: number,
): HypothesisState {
	if (decision.kind === "bootstrap") {
		if (state.bootstrapped) {
			// Defensive: the supervisor shouldn't re-bootstrap.
			return state;
		}
		let h = nextHypothesisId(state.hypotheses);
		const newHyps: Hypothesis[] = decision.hypotheses.map((dh) => ({
			id: `hyp-${h++}`,
			claim: dh.claim,
			status: "active" as const,
			confidence: 0,
			rationale: "",
			investigationIds: [],
			spawnedInIteration: iteration,
		}));

		let i = nextInvestigationId(state.investigations);
		const newInvs: Investigation[] = [];
		for (const dInv of decision.initialInvestigations) {
			const idx = dInv.hypothesisIndex;
			if (idx < 0 || idx >= newHyps.length) continue;
			const hyp = newHyps[idx];
			const invId = `inv-${i++}`;
			newInvs.push({
				id: invId,
				hypothesisId: hyp.id,
				query: dInv.query,
				intent: dInv.intent,
				status: "open",
				spawnedInIteration: iteration,
			});
			hyp.investigationIds.push(invId);
		}

		return {
			...state,
			hypotheses: [...state.hypotheses, ...newHyps],
			investigations: [...state.investigations, ...newInvs],
			bootstrapped: true,
		};
	}

	// Reflect mode.
	const hypById = new Map(state.hypotheses.map((h) => [h.id, h]));
	const invById = new Map(state.investigations.map((i) => [i.id, i]));

	for (const upd of decision.hypothesisUpdates) {
		const h = hypById.get(upd.id);
		if (!h) continue;
		// Don't un-resolve a terminal hypothesis.
		if (h.status !== "active" && upd.status === undefined) continue;
		h.confidence = clamp(upd.confidence, -1, 1);
		h.rationale = upd.rationale;
		if (upd.status && upd.status !== h.status) {
			h.status = upd.status;
			if (upd.status !== "active") h.resolvedInIteration = iteration;
		}
	}

	for (const id of decision.abandonInvestigations) {
		const inv = invById.get(id);
		if (!inv) continue;
		if (inv.status === "complete") continue; // can't un-complete
		inv.status = "abandoned";
		inv.abandonReason = inv.abandonReason ?? "supervisor abandoned";
	}

	for (const os of decision.outcomeSummaries) {
		const inv = invById.get(os.investigationId);
		if (!inv) continue;
		inv.outcomeSummary = os.summary;
	}

	let i = nextInvestigationId(state.investigations);
	const newInvs: Investigation[] = [];
	for (const newInv of decision.newInvestigations) {
		const hyp = hypById.get(newInv.hypothesisId);
		if (!hyp) continue;
		// Don't spawn investigations under terminal hypotheses.
		if (hyp.status !== "active") continue;
		const invId = `inv-${i++}`;
		newInvs.push({
			id: invId,
			hypothesisId: hyp.id,
			query: newInv.query,
			intent: newInv.intent,
			status: "open",
			spawnedInIteration: iteration,
		});
		hyp.investigationIds.push(invId);
	}

	return {
		...state,
		investigations: [...state.investigations, ...newInvs],
		reflectSignalledDone: decision.done,
		lastDoneReason: decision.doneReason ?? state.lastDoneReason,
	};
}

/**
 * Integrate sub-researcher results into investigation state.
 *
 * Successful submissions transition `open|in-progress → complete`. Failures
 * transition to `abandoned` with a reason recorded in `abandonReason`.
 */
export function integrateFindings(
	state: HypothesisState,
	results: SubResearcherResult[],
): HypothesisState {
	const byId = new Map(state.investigations.map((i) => [i.id, i]));
	for (const r of results) {
		const inv = byId.get(r.id);
		if (!inv) continue;
		if (r.submission) {
			inv.finding = r.submission.finding;
			inv.sources = r.submission.sources;
			inv.confidence = r.submission.confidence;
			inv.unresolved = r.submission.unresolved;
			inv.status = "complete";
		} else {
			inv.status = "abandoned";
			inv.abandonReason =
				`Sub-researcher failed to submit a finding ` +
				`(exit ${r.exitCode}${r.stopReason ? `, ${r.stopReason}` : ""})` +
				(r.errorMessage ? `: ${r.errorMessage.slice(0, 200)}` : "");
		}
	}
	return state;
}

function clamp(n: number, lo: number, hi: number): number {
	if (Number.isNaN(n)) return 0;
	return Math.max(lo, Math.min(hi, n));
}
