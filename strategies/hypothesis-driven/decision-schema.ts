/**
 * Supervisor decision schema for the hypothesis-driven strategy (Issue 3).
 *
 * Three modes share one flat object schema with all fields optional and a
 * `kind` discriminant. Required fields per mode validated in the strategy's
 * `decide()` rather than at schema level (matches tree-decomposition's
 * pattern; sidesteps Anthropic-tool-schema quirks around top-level oneOf).
 *
 *   - kind="bootstrap" (iteration 1): hypotheses + initialInvestigations
 *   - kind="reflect"   (iteration ≥ 2): hypothesisUpdates, newInvestigations,
 *                                       abandonInvestigations, outcomeSummaries,
 *                                       done, doneReason
 *   - kind="abort"     (iteration 1, fallback): abortReason
 */

import { Type } from "typebox";

const Intent = Type.Union(
	[Type.Literal("confirm"), Type.Literal("falsify"), Type.Literal("explore")],
	{
		description:
			"How to frame the sub-researcher: 'confirm' (look for supporting evidence), " +
			"'falsify' (Popperian: try hard to refute), 'explore' (gather both sides).",
	},
);

const HypothesisStatus = Type.Union(
	[
		Type.Literal("active"),
		Type.Literal("supported"),
		Type.Literal("falsified"),
		Type.Literal("abandoned"),
	],
	{ description: "Hypothesis lifecycle state." },
);

const BootstrapHypothesis = Type.Object({
	claim: Type.String({
		description:
			"A FALSIFIABLE claim derived from the brief. Must be stated as a definite assertion that evidence could in principle support or contradict (e.g. 'X is faster than Y for use case Z'). Avoid open questions.",
	}),
});

const InitialInvestigation = Type.Object({
	hypothesisIndex: Type.Number({
		minimum: 0,
		description:
			"Zero-based index into the hypotheses array above. Identifies which hypothesis this investigation probes (we use index because the hypotheses don't have ids yet at bootstrap time).",
	}),
	query: Type.String({
		description:
			"Focused web-research question dispatched to a sub-researcher. Phrase as a search-able question, not a topic label.",
	}),
	intent: Intent,
});

const HypothesisUpdate = Type.Object({
	id: Type.String({ description: "Hypothesis id ('hyp-N')." }),
	confidence: Type.Number({
		minimum: -1,
		maximum: 1,
		description:
			"Updated confidence in [-1, +1]. -1 = strongly leaning falsified, 0 = unknown, +1 = strongly leaning supported.",
	}),
	rationale: Type.String({
		description:
			"Updated running rationale explaining why confidence is where it is, synthesising what investigations have shown so far.",
	}),
	status: Type.Optional(
		Type.Union(
			[
				Type.Literal("active"),
				Type.Literal("supported"),
				Type.Literal("falsified"),
				Type.Literal("abandoned"),
			],
			{
				description:
					"Resolve the hypothesis ONLY when the rationale is stable. Use 'abandoned' when the claim turned out unanswerable or off-topic. Leaving status field absent keeps it 'active'.",
			},
		),
	),
});

const NewInvestigation = Type.Object({
	hypothesisId: Type.String({
		description: "Hypothesis id ('hyp-N') this investigation probes.",
	}),
	query: Type.String({
		description: "Focused web-research question dispatched to a sub-researcher.",
	}),
	intent: Intent,
});

const OutcomeSummary = Type.Object({
	investigationId: Type.String({
		description: "Investigation id ('inv-N') whose finding this one-line summary compresses.",
	}),
	summary: Type.String({
		description:
			"One-sentence summary of the investigation's verdict + key evidence. Used to compress prior investigations in subsequent supervisor prompts.",
	}),
});

/**
 * Flat schema with optional fields. Required fields per mode:
 *   kind="bootstrap": hypotheses, initialInvestigations
 *   kind="reflect":   hypothesisUpdates, newInvestigations, abandonInvestigations,
 *                     outcomeSummaries, done (all required, can be empty arrays)
 *   kind="abort":     abortReason
 */
export const HypothesisDecisionSchema = Type.Object({
	kind: Type.Union(
		[
			Type.Literal("bootstrap"),
			Type.Literal("reflect"),
			Type.Literal("abort"),
		],
		{
			description:
				"REQUIRED. 'bootstrap' on iteration 1 when hypotheses are still being generated; " +
				"'reflect' on iterations ≥ 2; 'abort' (only on iteration 1) if the brief contains " +
				"NO falsifiable claims and the strategy is therefore unsuitable.",
		},
	),
	// Bootstrap-mode fields.
	hypotheses: Type.Optional(
		Type.Array(BootstrapHypothesis, {
			description:
				"REQUIRED when kind='bootstrap'. 2–6 falsifiable claims that together would answer the Brief.",
		}),
	),
	initialInvestigations: Type.Optional(
		Type.Array(InitialInvestigation, {
			description:
				"REQUIRED when kind='bootstrap'. 1–2 initial investigations per hypothesis (typically falsify-leaning).",
		}),
	),
	// Reflect-mode fields.
	hypothesisUpdates: Type.Optional(
		Type.Array(HypothesisUpdate, {
			description:
				"Used when kind='reflect'. Updated confidence + rationale (and optional status resolution) for hypotheses you reasoned about this iteration.",
		}),
	),
	newInvestigations: Type.Optional(
		Type.Array(NewInvestigation, {
			description:
				"Used when kind='reflect'. New investigations to spawn this iteration. Empty array if none.",
		}),
	),
	abandonInvestigations: Type.Optional(
		Type.Array(Type.String(), {
			description:
				"Used when kind='reflect'. Investigation ids ('inv-N') to abandon (won't dispatch). Empty array if none.",
		}),
	),
	outcomeSummaries: Type.Optional(
		Type.Array(OutcomeSummary, {
			description:
				"Used when kind='reflect'. One-sentence summaries for investigations completed THIS iteration. STRONGLY ENCOURAGED — they compress prior investigations for future iterations.",
		}),
	),
	done: Type.Optional(
		Type.Boolean({
			description:
				"Used when kind='reflect'. True when remaining hypotheses don't justify another iteration AND every hypothesis is (or will be after this decision applies) terminal.",
		}),
	),
	doneReason: Type.Optional(
		Type.String({ description: "Required when done=true." }),
	),
	// Abort-mode field.
	abortReason: Type.Optional(
		Type.String({
			description:
				"REQUIRED when kind='abort'. Actionable explanation: why the brief is unsuitable for hypothesis-driven research (no falsifiable claims) AND a concrete suggestion (e.g. 'Try --strategy=knowledge-gap for open-ended investigation, or rephrase as testable claims like X').",
		}),
	),
});

// Re-export so callers can reference it.
export { HypothesisStatus };
