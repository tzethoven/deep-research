import { Type } from "typebox";

/**
 * Schema for one gap entry inside a SupervisorDecision.
 *
 * The supervisor returns the COMPLETE updated gap list each iteration (open,
 * closed, abandoned). It assigns id="new-1", "new-2", ... to gaps it is
 * adding this iteration; the orchestrator renumbers them to gap-N before
 * persisting.
 */
export const GapDecisionSchema = Type.Object({
	id: Type.String({
		description:
			"Gap ID. Use existing gap IDs ('gap-1', 'gap-2', ...) for known gaps. Use 'new-1', 'new-2', ... for new gaps you are introducing this iteration.",
	}),
	question: Type.String({ description: "The knowledge gap question." }),
	priority: Type.Number({
		minimum: 1,
		maximum: 5,
		description: "1=lowest, 5=highest. Drives dispatch ordering when budget tightens.",
	}),
	status: Type.Union(
		[Type.Literal("open"), Type.Literal("closed"), Type.Literal("abandoned")],
		{ description: "Lifecycle state. 'in-progress' is set by the orchestrator only." },
	),
	parentGapId: Type.Optional(
		Type.String({ description: "Parent gap if this gap was spawned by a finding." }),
	),
	closingSummary: Type.Optional(
		Type.String({
			description:
				"One-sentence summary of the finding that closes this gap. REQUIRED when status='closed'.",
		}),
	),
	abandonReason: Type.Optional(
		Type.String({
			description: "Why this gap is not worth pursuing. REQUIRED when status='abandoned'.",
		}),
	),
});

export const SupervisorDecisionSchema = Type.Object({
	gaps: Type.Array(GapDecisionSchema, {
		description:
			"COMPLETE updated gap list. Include ALL gaps (open, closed, abandoned). New gaps use id='new-1', 'new-2', ...",
	}),
	dispatch: Type.Array(Type.String(), {
		description:
			"IDs of OPEN gaps to dispatch as parallel sub-researchers in this iteration. Must be a subset of gaps with status='open'.",
	}),
	done: Type.Boolean({
		description:
			"True when no important open gaps remain and the existing findings are sufficient to write a good report.",
	}),
	doneReason: Type.Optional(
		Type.String({ description: "Why research is complete. Required when done=true." }),
	),
});
