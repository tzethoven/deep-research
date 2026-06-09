/**
 * Hypothesis-driven persistence (Issue 3).
 *
 * Two files with different lifecycles + different cardinalities, useful to
 * inspect separately post-hoc:
 *   - `hypotheses.json`     — the long-lived items being judged.
 *   - `investigations.json` — the units of work that probe them.
 *
 * Load order matters for cross-references. `hypotheses.json` doesn't
 * reference investigation ids (only the reverse, via Investigation.hypothesisId
 * + the denormalised Hypothesis.investigationIds cache). We declare
 * hypothesesFile first so it loads first; investigationsFile loads second
 * and the cache is reconciled in the load() call.
 */

import type { PersistenceFile } from "../types.js";
import {
	emptyHypothesisState,
	type Hypothesis,
	type HypothesisState,
	type Investigation,
} from "./state.js";

interface HypothesesPersistedShape {
	hypotheses: Hypothesis[];
	bootstrapped: boolean;
	reflectSignalledDone: boolean;
	lastDoneReason?: string;
}

export const hypothesesFile: PersistenceFile<HypothesisState> = {
	filename: "hypotheses.json",
	save(state) {
		const out: HypothesesPersistedShape = {
			hypotheses: state.hypotheses,
			bootstrapped: state.bootstrapped,
			reflectSignalledDone: state.reflectSignalledDone,
			lastDoneReason: state.lastDoneReason,
		};
		return out;
	},
	load(raw, state) {
		const next: HypothesisState = { ...emptyHypothesisState(), ...state };
		if (Array.isArray(raw)) {
			// Legacy stub layout: bare Hypothesis[].
			next.hypotheses = raw as Hypothesis[];
			next.bootstrapped = next.hypotheses.length > 0;
			return next;
		}
		if (raw && typeof raw === "object") {
			const r = raw as Partial<HypothesesPersistedShape>;
			next.hypotheses = Array.isArray(r.hypotheses) ? r.hypotheses : [];
			next.bootstrapped =
				Boolean(r.bootstrapped) || next.hypotheses.length > 0;
			next.reflectSignalledDone = Boolean(r.reflectSignalledDone);
			next.lastDoneReason = r.lastDoneReason;
		}
		return next;
	},
};

export const investigationsFile: PersistenceFile<HypothesisState> = {
	filename: "investigations.json",
	save(state) {
		return state.investigations;
	},
	load(raw, state) {
		const next: HypothesisState = { ...emptyHypothesisState(), ...state };
		next.investigations = Array.isArray(raw) ? (raw as Investigation[]) : [];

		// Rebuild the denormalised investigationIds cache on hypotheses from
		// the authoritative Investigation.hypothesisId pointers.
		const cache = new Map<string, string[]>();
		for (const inv of next.investigations) {
			const arr = cache.get(inv.hypothesisId) ?? [];
			arr.push(inv.id);
			cache.set(inv.hypothesisId, arr);
		}
		next.hypotheses = next.hypotheses.map((h) => ({
			...h,
			investigationIds: cache.get(h.id) ?? [],
		}));
		return next;
	},
};
