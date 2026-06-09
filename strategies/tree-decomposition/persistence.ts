/**
 * Tree-decomposition persistence (Issue 2).
 *
 * Single file `subtopics.json` storing the entire `TreeDecompositionState`.
 * Older runs (from the Issue 2 stub) wrote a bare `SubTopic[]` array; we
 * accept that shape on load too.
 */

import type { PersistenceFile } from "../types.js";
import {
	emptyTreeDecompositionState,
	type SubTopic,
	type TreeDecompositionState,
} from "./state.js";

interface PersistedShape {
	subTopics: SubTopic[];
	decomposed: boolean;
	reflectSignalledDone: boolean;
	lastDoneReason?: string;
	comparisonShaped?: boolean;
}

export const subTopicsFile: PersistenceFile<TreeDecompositionState> = {
	filename: "subtopics.json",
	save(state) {
		const out: PersistedShape = {
			subTopics: state.subTopics,
			decomposed: state.decomposed,
			reflectSignalledDone: state.reflectSignalledDone,
			lastDoneReason: state.lastDoneReason,
			comparisonShaped: state.comparisonShaped,
		};
		return out;
	},
	load(raw, state) {
		const next: TreeDecompositionState = { ...emptyTreeDecompositionState(), ...state };
		if (Array.isArray(raw)) {
			// Legacy stub layout: bare SubTopic[].
			next.subTopics = raw as SubTopic[];
			next.decomposed = next.subTopics.length > 0;
			return next;
		}
		if (raw && typeof raw === "object") {
			const r = raw as Partial<PersistedShape>;
			next.subTopics = Array.isArray(r.subTopics) ? r.subTopics : [];
			next.decomposed = Boolean(r.decomposed) || next.subTopics.length > 0;
			next.reflectSignalledDone = Boolean(r.reflectSignalledDone);
			next.lastDoneReason = r.lastDoneReason;
			next.comparisonShaped = r.comparisonShaped;
		}
		return next;
	},
};
