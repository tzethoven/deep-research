import { Type } from "typebox";

/**
 * Supervisor decision schema for the tree-decomposition strategy (Issue 2).
 *
 * The supervisor's `decide()` runs in one of two modes, gated by
 * `state.decomposed`:
 *   - Decompose (iteration 1): propose 3–8 independent sub-topics.
 *   - Reflect   (iteration ≥ 2): spawn follow-ups, abandon dead-ends,
 *                                 attach coverage summaries, signal done.
 *
 * We use a single flat object with all fields optional and a `kind`
 * discriminant. This sidesteps Anthropic-tool-schema quirks around
 * top-level oneOf/anyOf and lets us validate the kind→fields invariant in
 * code rather than at schema level.
 */

const DecomposeSubTopic = Type.Object({
	question: Type.String({
		description:
			"A focused, researchable sub-question that covers one independent dimension of the brief.",
	}),
	priority: Type.Number({
		minimum: 1,
		maximum: 5,
		description: "1=lowest, 5=highest. Drives dispatch ordering when budget tightens.",
	}),
});

const FollowUp = Type.Object({
	question: Type.String({
		description:
			"A focused follow-up sub-question revealed by an existing sub-topic's finding.",
	}),
	parentTopicId: Type.String({
		description:
			"REQUIRED. The id of the existing sub-topic ('topic-N') this follow-up descends from.",
	}),
	priority: Type.Number({ minimum: 1, maximum: 5 }),
});

const Abandon = Type.Object({
	id: Type.String({ description: "Sub-topic id ('topic-N') to abandon." }),
	reason: Type.String({
		description:
			"Why this sub-topic is no longer worth pursuing — tangential, redundant, unanswerable, etc.",
	}),
});

const CoverageSummary = Type.Object({
	id: Type.String({
		description: "Sub-topic id whose finding this one-line summary compresses.",
	}),
	summary: Type.String({
		description:
			"One-sentence summary of the finding. Used to compress prior topics in subsequent supervisor prompts.",
	}),
});

/**
 * Flat schema with optional fields. Required fields per mode:
 *   kind="decompose": subTopics (required), comparisonShaped (optional)
 *   kind="reflect":   followUps, abandons, coverageSummaries, done (all required, can be empty arrays)
 */
export const TreeDecisionSchema = Type.Object({
	kind: Type.Union(
		[Type.Literal("decompose"), Type.Literal("reflect")],
		{
			description:
				"REQUIRED. Use 'decompose' on iteration 1 (when there are no sub-topics yet) and 'reflect' on iterations ≥ 2.",
		},
	),
	// Decompose-mode fields.
	subTopics: Type.Optional(
		Type.Array(DecomposeSubTopic, {
			description:
				"REQUIRED when kind='decompose'. 3–8 sub-topics that together cover the Brief, each researchable in isolation.",
		}),
	),
	comparisonShaped: Type.Optional(
		Type.Boolean({
			description:
				"Used when kind='decompose'. True iff the Brief asks for an explicit head-to-head comparison.",
		}),
	),
	// Reflect-mode fields.
	followUps: Type.Optional(
		Type.Array(FollowUp, {
			description:
				"Used when kind='reflect'. New child sub-topics to spawn. Empty array if none.",
		}),
	),
	abandons: Type.Optional(
		Type.Array(Abandon, {
			description:
				"Used when kind='reflect'. Sub-topics to abandon. Empty array if none.",
		}),
	),
	coverageSummaries: Type.Optional(
		Type.Array(CoverageSummary, {
			description:
				"Used when kind='reflect'. One-sentence summaries for sub-topics researched THIS iteration.",
		}),
	),
	done: Type.Optional(
		Type.Boolean({
			description:
				"Used when kind='reflect'. True when remaining open sub-topics don't justify another iteration.",
		}),
	),
	doneReason: Type.Optional(
		Type.String({ description: "Required when done=true." }),
	),
});
