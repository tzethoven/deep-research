/**
 * Tree-decomposition strategy (ADR-0006, Issue 2).
 *
 * Best fit: surveys and explicit comparisons ("Compare X vs Y vs Z",
 * "State of the art in W") — when the brief decomposes cleanly into
 * independent sub-topics.
 *
 * Lifecycle: open → in-progress (orchestrator) → researched | abandoned.
 * No separate "supervisor closes a topic" step — a returned finding is
 * sufficient. Done predicate combines "all sub-topics terminal" with "the
 * most recent reflect call returned done=true".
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
import { TreeDecisionSchema } from "./decision-schema.js";
import { subTopicsFile } from "./persistence.js";
import {
	renderTreeDecompositionDoneExpanded,
	renderTreeDecompositionRunning,
	treeDecompositionDoneSummary,
} from "./renderer.js";
import {
	allTerminal,
	applyDecision as applyTreeDecision,
	emptyTreeDecompositionState,
	integrateFindings as integrateTreeFindings,
	partitionSubTopics,
	type TreeDecision,
	type TreeDecompositionState,
} from "./state.js";
import {
	SUPERVISOR_SYSTEM_PROMPT,
	buildSupervisorUserPrompt,
} from "./supervisor-prompt.js";
import {
	aggregateTreeDecompositionSources,
	writeTreeDecompositionReport,
} from "./writer.js";

export const treeDecompositionStrategy: Strategy<
	TreeDecompositionState,
	TreeDecision
> = {
	name: "tree-decomposition",
	pickerLabel: "Tree-decomposition",
	pickerDescription:
		"Survey or explicit comparison; decomposes the brief into independent sub-topics researched in parallel and produces a sectioned-survey report.",

	initialState() {
		return emptyTreeDecompositionState();
	},

	async decide(
		args: DecideArgs<TreeDecompositionState>,
		services: SupervisorServices,
	): Promise<DecideOutcome<TreeDecision>> {
		const userPrompt = !args.state.decomposed
			? buildSupervisorUserPrompt({
					mode: "decompose",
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
							const t = args.state.subTopics.find((s) => s.id === r.id);
							return t && r.submission ? { topic: t, submission: r.submission } : null;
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
			"Return the next tree-decomposition supervisor decision (kind=decompose on iteration 1, kind=reflect afterwards).",
			TreeDecisionSchema,
			services.supervisorModel,
			{
				authStorage: services.authStorage,
				modelRegistry: services.modelRegistry,
				signal: services.signal,
				cwd: services.cwd,
			},
		);

		// Normalise the flat tool-call shape into a TreeDecision union value.
		let decision: TreeDecision;
		if (value.kind === "decompose") {
			decision = {
				kind: "decompose",
				subTopics: value.subTopics ?? [],
				comparisonShaped: value.comparisonShaped,
			};
		} else {
			decision = {
				kind: "reflect",
				followUps: value.followUps ?? [],
				abandons: value.abandons ?? [],
				coverageSummaries: value.coverageSummaries ?? [],
				done: value.done ?? false,
				doneReason: value.doneReason,
			};
		}
		return { kind: "decision", decision, cost };
	},

	applyDecision(
		state: TreeDecompositionState,
		decision: TreeDecision,
		iteration: number,
	): ApplyDecisionResult<TreeDecompositionState> {
		const nextState = applyTreeDecision(state, decision, iteration);

		// Build dispatch list: every open sub-topic that hasn't been researched
		// yet. Orchestrator concurrency cap will chunk over multiple iterations.
		const dispatch: DispatchItem[] = [];
		for (const t of nextState.subTopics) {
			if (t.status !== "open") continue;
			const parent = t.parentTopicId
				? nextState.subTopics.find((p) => p.id === t.parentTopicId)
				: undefined;
			const parentLabel = parent ? `'${parent.id}'` : "(root)";
			dispatch.push({
				id: t.id,
				question: t.question,
				subResearcherPrompt: `Task: research sub-topic '${t.id}' (under parent ${parentLabel}) of a broader survey: ${t.question}`,
			});
		}

		// Done predicate: combine reflect's done flag with "all terminal".
		// On the first iteration (decompose), we always continue.
		let done = false;
		let doneReason: string | undefined;
		if (decision.kind === "reflect") {
			if (decision.done && allTerminal(nextState.subTopics)) {
				done = true;
				doneReason = decision.doneReason ?? "supervisor signalled done";
			} else if (decision.done && !allTerminal(nextState.subTopics)) {
				// Supervisor wants to wrap up but topics remain open. Continue —
				// the loop's "no further dispatch" branch will still terminate the
				// run if dispatch becomes empty. The done flag is sticky on state
				// for next iteration's check.
			}
		}

		return { state: nextState, dispatch, done, doneReason };
	},

	integrateFindings(
		state: TreeDecompositionState,
		results: SubResearcherResult[],
	): TreeDecompositionState {
		return integrateTreeFindings(state, results);
	},

	summarize(state: TreeDecompositionState) {
		const p = partitionSubTopics(state.subTopics);
		return {
			open: p.open.length,
			inProgress: p.inProgress.length,
			done: p.researched.length,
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
		args: WriteReportArgs<TreeDecompositionState>,
		services: WriterServices,
	) {
		return writeTreeDecompositionReport(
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

	aggregateSources(state: TreeDecompositionState): Source[] {
		return aggregateTreeDecompositionSources(state);
	},

	renderRunning(details, theme) {
		return renderTreeDecompositionRunning(details, theme);
	},

	doneSummary(result) {
		return treeDecompositionDoneSummary(result);
	},

	renderDoneExpanded(result, theme) {
		return renderTreeDecompositionDoneExpanded(result, theme);
	},

	buildDetails(base, summary, _state) {
		return {
			...base,
			kind: "tree-decomposition",
			topicsOpen: summary.open,
			topicsInProgress: summary.inProgress,
			topicsResearched: summary.done,
			topicsAbandoned: summary.abandoned,
		};
	},

	buildResult(base, summary, state) {
		return {
			...base,
			kind: "tree-decomposition",
			topicsResearched: summary.done,
			topicsAbandoned: summary.abandoned,
			topicsOpenAtEnd: summary.open + summary.inProgress,
			subTopics: state.subTopics,
		};
	},

	persistence: {
		files: [subTopicsFile],
	},
};

export { treeDecompositionDoneSummary } from "./renderer.js";
