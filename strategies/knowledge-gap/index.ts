/**
 * Knowledge-gap strategy (ADR-0004 / ADR-0006).
 *
 * Best fit: open-ended research where the topic decomposes into a flat list
 * of sub-questions whose answers compose into a synthesised report.
 *
 * The decide() implementation is the supervisor LLM call; applyDecision is
 * the existing renumber+merge; integrateFindings stores submissions on gaps;
 * the writer produces the synthesised narrative.
 */

import type { Static } from "typebox";
import { callForStructuredOutput } from "../../orchestrator/llm.js";
import { buildSubResearcherSystemPrompt } from "../../subresearcher/prompt.js";
import type { Source, SubResearcherResult } from "../../types.js";
import type {
	ApplyDecisionResult,
	DecideArgs,
	DecideOutcome,
	DispatchItem,
	Strategy,
	SubResearcherPromptParts,
	SupervisorServices,
	WriteReportArgs,
	WriterServices,
} from "../types.js";
import {
	GapDecisionSchema,
	SupervisorDecisionSchema,
} from "./decision-schema.js";
import { gapsFile } from "./persistence.js";
import {
	knowledgeGapDoneSummary,
	renderKnowledgeGapDoneExpanded,
	renderKnowledgeGapRunning,
} from "./renderer.js";
import {
	applyDecision,
	emptyKnowledgeGapState,
	integrateFindings,
	type KnowledgeGapState,
	partitionGaps,
	type SupervisorDecision,
} from "./state.js";
import {
	SUPERVISOR_SYSTEM_PROMPT,
	buildSupervisorUserPrompt,
} from "./supervisor-prompt.js";
import {
	aggregateKnowledgeGapSources,
	writeKnowledgeGapReport,
} from "./writer.js";

// Silence unused-import warnings — these are exposed for type cross-checks.
type _Schema = Static<typeof GapDecisionSchema>;

export const knowledgeGapStrategy: Strategy<KnowledgeGapState, SupervisorDecision> = {
	name: "knowledge-gap",
	pickerLabel: "Knowledge-gap (default)",
	pickerDescription:
		"Open-ended research that decomposes into a flat list of sub-questions; produces a synthesised narrative report.",

	initialState() {
		return emptyKnowledgeGapState();
	},

	async decide(
		args: DecideArgs<KnowledgeGapState>,
		services: SupervisorServices,
	): Promise<DecideOutcome<SupervisorDecision>> {
		const part = partitionGaps(args.state.gaps);
		const olderClosedGaps = part.closed.filter(
			(g) => (g.closedInIteration ?? 0) < args.iteration - 1,
		);

		// Latest findings — derive from `lastResults` plus current gap state.
		const latestFindings = args.latestResults
			.map((r) => {
				const gap = args.state.gaps.find((g) => g.id === r.id);
				return gap && r.submission ? { gap, submission: r.submission } : null;
			})
			.filter((x): x is NonNullable<typeof x> => x !== null);

		const userPrompt = buildSupervisorUserPrompt({
			brief: args.brief,
			openGaps: part.open,
			latestFindings,
			olderClosedGaps,
			abandonedGaps: part.abandoned,
			iteration: args.iteration,
			budget: args.budget,
			subResearchersRemaining: args.remaining.subResearchers,
			costRemainingUSD: args.remaining.costUSD,
		});

		const { value, cost } = await callForStructuredOutput(
			SUPERVISOR_SYSTEM_PROMPT,
			userPrompt,
			"supervisor_decision",
			"Return the next SupervisorDecision: updated gaps, dispatch list, done flag.",
			SupervisorDecisionSchema,
			services.supervisorModel,
			{
				authStorage: services.authStorage,
				modelRegistry: services.modelRegistry,
				signal: services.signal,
				cwd: services.cwd,
			},
		);
		return { kind: "decision", decision: value, cost };
	},

	applyDecision(
		state: KnowledgeGapState,
		decision: SupervisorDecision,
		iteration: number,
	): ApplyDecisionResult<KnowledgeGapState> {
		const { gaps, idMap } = applyDecision(state.gaps, decision, iteration);
		const nextState: KnowledgeGapState = { gaps };

		// Resolve dispatch IDs through the renumber map and filter to truly-open gaps.
		const requested = decision.dispatch.map((id) => idMap.get(id) ?? id);
		const dispatch: DispatchItem[] = [];
		for (const id of requested) {
			const gap = gaps.find((g) => g.id === id);
			if (!gap || gap.status !== "open") continue;
			dispatch.push({
				id: gap.id,
				question: gap.question,
				subResearcherPrompt: `Task: close knowledge gap '${gap.id}': ${gap.question}`,
			});
		}

		return {
			state: nextState,
			dispatch,
			done: decision.done,
			doneReason: decision.doneReason,
		};
	},

	integrateFindings(
		state: KnowledgeGapState,
		results: SubResearcherResult[],
	): KnowledgeGapState {
		integrateFindings(state.gaps, results);
		return state;
	},

	summarize(state: KnowledgeGapState) {
		const p = partitionGaps(state.gaps);
		return {
			open: p.open.length,
			inProgress: p.inProgress.length,
			done: p.closed.length,
			abandoned: p.abandoned.length,
		};
	},

	buildSubResearcherPrompt(
		brief: string,
		item: DispatchItem,
	): SubResearcherPromptParts {
		return {
			systemPrompt: buildSubResearcherSystemPrompt(brief),
			userMessage: item.subResearcherPrompt,
		};
	},

	async writeReport(
		args: WriteReportArgs<KnowledgeGapState>,
		services: WriterServices,
	) {
		return writeKnowledgeGapReport(
			{
				state: args.state,
				brief: args.brief,
				isPartial: args.isPartial,
				budgetStopReason: args.budgetStopReason,
				sources: args.sources,
			},
			services.writerModel,
			{
				authStorage: services.authStorage,
				modelRegistry: services.modelRegistry,
				signal: services.signal,
				cwd: services.cwd,
			},
		);
	},

	aggregateSources(state: KnowledgeGapState): Source[] {
		return aggregateKnowledgeGapSources(state);
	},

	renderRunning(details, theme) {
		return renderKnowledgeGapRunning(details, theme);
	},

	doneSummary(result) {
		return knowledgeGapDoneSummary(result);
	},

	renderDoneExpanded(result, theme) {
		return renderKnowledgeGapDoneExpanded(result, theme);
	},

	buildDetails(base, summary, _state) {
		return {
			...base,
			kind: "knowledge-gap",
			gapsOpen: summary.open,
			gapsInProgress: summary.inProgress,
			gapsClosed: summary.done,
			gapsAbandoned: summary.abandoned,
		};
	},

	buildResult(base, summary, _state) {
		return {
			...base,
			kind: "knowledge-gap",
			gapsClosed: summary.done,
			gapsAbandoned: summary.abandoned,
			gapsOpenAtEnd: summary.open + summary.inProgress,
		};
	},

	persistence: {
		files: [gapsFile],
	},
};

export { knowledgeGapDoneSummary } from "./renderer.js";
