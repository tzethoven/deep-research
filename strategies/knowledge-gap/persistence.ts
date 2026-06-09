/**
 * Knowledge-gap persistence files (ADR-0006).
 *
 * On-disk layout for this strategy is unchanged from v1: a single `gaps.json`
 * file holding the authoritative `KnowledgeGap[]`.
 */

import type { PersistenceFile } from "../types.js";
import type { KnowledgeGap, KnowledgeGapState } from "./state.js";

export const gapsFile: PersistenceFile<KnowledgeGapState> = {
	filename: "gaps.json",
	save(state) {
		return state.gaps;
	},
	load(raw, state) {
		const gaps = Array.isArray(raw) ? (raw as KnowledgeGap[]) : [];
		return { ...state, gaps };
	},
};
