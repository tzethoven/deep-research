/**
 * Hypothesis-driven strategy (ADR-0004 / ADR-0006, Issue 3).
 *
 * Best fit: truth-seeking and verification ("Is claim Z really true?",
 * "Does A cause B?"). Scope is LITERATURE-REVIEW ONLY — sub-researchers
 * gather web evidence, they do not propose or run experiments.
 *
 * Two-level state: hypotheses (long-lived items being judged) +
 * investigations (units of work probing them). Lifecycle:
 *   Hypothesis:    active → supported | falsified | abandoned (supervisor-judged)
 *   Investigation: open → in-progress → complete | abandoned   (orchestrator+integrate)
 *
 * Done predicate combines "every hypothesis terminal" with "the most recent
 * reflect call returned done=true". This issue is also the first real caller
 * of the seam's abort path: bootstrap may return kind="abort" when the brief
 * contains no falsifiable claims.
 */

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
import { HypothesisDecisionSchema } from "./decision-schema.js";
import { hypothesesFile, investigationsFile } from "./persistence.js";
import {
	hypothesisDrivenDoneSummary,
	renderHypothesisDrivenDoneExpanded,
	renderHypothesisDrivenRunning,
} from "./renderer.js";
import {
	allHypothesesTerminal,
	applyDecision as applyHypDecision,
	emptyHypothesisState,
	type HypothesisDecision,
	type HypothesisState,
	integrateFindings as integrateHypFindings,
	partitionHypotheses,
	partitionInvestigations,
} from "./state.js";
import { buildInvestigationUserMessage } from "./subresearcher-prompt.js";
import {
	SUPERVISOR_SYSTEM_PROMPT,
	buildSupervisorUserPrompt,
} from "./supervisor-prompt.js";
import {
	aggregateHypothesisDrivenSources,
	writeHypothesisDrivenReport,
} from "./writer.js";

export const hypothesisDrivenStrategy: Strategy<HypothesisState, HypothesisDecision> = {
	name: "hypothesis-driven",
	pickerLabel: "Hypothesis-driven",
	pickerDescription:
		"Verifies specific falsifiable claims via literature review (no experiments). Best fit for 'Is claim Z true?' or 'Does A cause B?' briefs; aborts cleanly if the brief has no falsifiable claims.",

	initialState() {
		return emptyHypothesisState();
	},

	async decide(
		args: DecideArgs<HypothesisState>,
		services: SupervisorServices,
	): Promise<DecideOutcome<HypothesisDecision>> {
		const userPrompt = !args.state.bootstrapped
			? buildSupervisorUserPrompt({
					mode: "bootstrap",
					brief: args.brief,
					iteration: args.iteration,
					budget: args.budget,
					subResearchersRemaining: args.remaining.subResearchers,
					costRemainingUSD: args.remaining.costUSD,
				})
			: buildSupervisorUserPrompt({
					mode: "reflect",
					brief: args.brief,
					state: args.state,
					latestFindings: args.latestResults
						.map((r) => {
							const inv = args.state.investigations.find((i) => i.id === r.id);
							return inv && r.submission
								? { investigation: inv, submission: r.submission }
								: null;
						})
						.filter((x): x is NonNullable<typeof x> => x !== null),
					iteration: args.iteration,
					budget: args.budget,
					subResearchersRemaining: args.remaining.subResearchers,
					costRemainingUSD: args.remaining.costUSD,
				});

		const { value, cost } = await callForStructuredOutput(
			SUPERVISOR_SYSTEM_PROMPT,
			userPrompt,
			"supervisor_decision",
			"Return the next hypothesis-driven supervisor decision (kind=bootstrap on iteration 1, kind=reflect afterwards, kind=abort iff the brief has no falsifiable claims).",
			HypothesisDecisionSchema,
			services.supervisorModel,
			{
				authStorage: services.authStorage,
				modelRegistry: services.modelRegistry,
				signal: services.signal,
				cwd: services.cwd,
			},
		);

		if (value.kind === "abort") {
			return {
				kind: "abort",
				reason:
					value.abortReason ??
					"Brief contains no falsifiable claims. Try --strategy=knowledge-gap for open-ended investigation, or rephrase as testable claims.",
				cost,
			};
		}

		// Normalise the flat tool-call shape into a HypothesisDecision union value.
		let decision: HypothesisDecision;
		if (value.kind === "bootstrap") {
			decision = {
				kind: "bootstrap",
				hypotheses: value.hypotheses ?? [],
				initialInvestigations: value.initialInvestigations ?? [],
			};
		} else {
			decision = {
				kind: "reflect",
				hypothesisUpdates: value.hypothesisUpdates ?? [],
				newInvestigations: value.newInvestigations ?? [],
				abandonInvestigations: value.abandonInvestigations ?? [],
				outcomeSummaries: value.outcomeSummaries ?? [],
				done: value.done ?? false,
				doneReason: value.doneReason,
			};
		}
		return { kind: "decision", decision, cost };
	},

	applyDecision(
		state: HypothesisState,
		decision: HypothesisDecision,
		iteration: number,
	): ApplyDecisionResult<HypothesisState> {
		const nextState = applyHypDecision(state, decision, iteration);

		// Build dispatch list: every open investigation, capped later by the
		// orchestrator's concurrency / total budget.
		const dispatch: DispatchItem[] = [];
		for (const inv of nextState.investigations) {
			if (inv.status !== "open") continue;
			const hyp = nextState.hypotheses.find((h) => h.id === inv.hypothesisId);
			if (!hyp) continue;
			dispatch.push({
				id: inv.id,
				question: inv.query,
				subResearcherPrompt: buildInvestigationUserMessage(
					inv.id,
					hyp.id,
					hyp.claim,
					inv.intent,
					inv.query,
				),
			});
		}

		// Done predicate: combine reflect's done flag with "all hypotheses terminal".
		// Bootstrap never ends the run.
		let done = false;
		let doneReason: string | undefined;
		if (decision.kind === "reflect") {
			if (decision.done && allHypothesesTerminal(nextState.hypotheses)) {
				done = true;
				doneReason = decision.doneReason ?? "supervisor signalled done";
			}
			// If decision.done && !allHypothesesTerminal(...), the supervisor
			// wants to wrap up but some hypotheses are still active — we
			// continue. The reflectSignalledDone flag is sticky on state so
			// the next iteration's "all terminal" check can still trigger
			// done without another done=true from the supervisor.
			else if (
				nextState.reflectSignalledDone &&
				allHypothesesTerminal(nextState.hypotheses)
			) {
				done = true;
				doneReason = nextState.lastDoneReason ?? "supervisor signalled done previously";
			}
		}

		return { state: nextState, dispatch, done, doneReason };
	},

	integrateFindings(
		state: HypothesisState,
		results: SubResearcherResult[],
	): HypothesisState {
		return integrateHypFindings(state, results);
	},

	summarize(state: HypothesisState) {
		// The orchestrator's StrategySummary is single-level. We map it onto
		// INVESTIGATIONS (the dispatched units of work) so the budget /
		// progress chrome makes sense; the renderer separately surfaces the
		// hypothesis-level counts via buildDetails.
		const p = partitionInvestigations(state.investigations);
		return {
			open: p.open.length,
			inProgress: p.inProgress.length,
			done: p.complete.length,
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
		args: WriteReportArgs<HypothesisState>,
		services: WriterServices,
	) {
		return writeHypothesisDrivenReport(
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

	aggregateSources(state: HypothesisState): Source[] {
		return aggregateHypothesisDrivenSources(state);
	},

	renderRunning(details, theme) {
		return renderHypothesisDrivenRunning(details, theme);
	},

	doneSummary(result) {
		return hypothesisDrivenDoneSummary(result);
	},

	renderDoneExpanded(result, theme) {
		return renderHypothesisDrivenDoneExpanded(result, theme);
	},

	buildDetails(base, _summary, state) {
		const ph = partitionHypotheses(state.hypotheses);
		const pi = partitionInvestigations(state.investigations);
		return {
			...base,
			kind: "hypothesis-driven",
			hypothesesActive: ph.active.length,
			hypothesesSupported: ph.supported.length,
			hypothesesFalsified: ph.falsified.length,
			hypothesesAbandoned: ph.abandoned.length,
			investigationsOpen: pi.open.length,
			investigationsInProgress: pi.inProgress.length,
			investigationsComplete: pi.complete.length,
			investigationsAbandoned: pi.abandoned.length,
		};
	},

	buildResult(base, _summary, state) {
		const ph = partitionHypotheses(state.hypotheses);
		const pi = partitionInvestigations(state.investigations);
		return {
			...base,
			kind: "hypothesis-driven",
			hypothesesSupported: ph.supported.length,
			hypothesesFalsified: ph.falsified.length,
			hypothesesAbandoned: ph.abandoned.length,
			hypothesesActiveAtEnd: ph.active.length,
			investigationsComplete: pi.complete.length,
			investigationsAbandoned: pi.abandoned.length,
			investigationsOpenAtEnd: pi.open.length + pi.inProgress.length,
			hypotheses: state.hypotheses,
			investigations: state.investigations,
		};
	},

	persistence: {
		// Order matters: hypotheses load first, investigations second
		// (investigationsFile reconciles the denormalised investigationIds
		// cache on hypotheses from the authoritative Investigation.hypothesisId
		// pointers).
		files: [hypothesesFile, investigationsFile],
	},
};

export { hypothesisDrivenDoneSummary } from "./renderer.js";
