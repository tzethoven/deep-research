/**
 * Supervisor prompt builder for the tree-decomposition strategy (Issue 2).
 *
 * Two modes:
 *   - Decompose (iteration 1): the prompt asks the supervisor to propose
 *     3–8 independent sub-topics covering the brief.
 *   - Reflect (iteration ≥ 2): the prompt feeds back what's open, what's
 *     in-progress, this iteration's findings (full detail), prior researched
 *     sub-topics in compressed `coverageSummary` form, and abandons.
 *
 * Context-compression scheme (note for ADR cross-refs):
 *   ADR-0005 (knowledge-gap "diff-style") is scoped narrowly to that strategy.
 *   Tree-decomposition compresses *hierarchically*:
 *     - Open / in-progress / freshly-researched topics: full detail.
 *     - Older researched topics: their `coverageSummary` (the supervisor
 *       wrote it the iteration they were researched). Sources stay on disk
 *       for the writer.
 *     - Abandoned topics: id + question + reason only.
 *   This keeps the supervisor prompt size flat as the forest grows.
 */

import type { FindingSubmission, RunBudget } from "../../types.js";
import type { SubTopic, TreeDecompositionState } from "./state.js";

export const SUPERVISOR_SYSTEM_PROMPT = `You are the Supervisor in a deep-research pipeline using the TREE-DECOMPOSITION strategy.

You are NOT an agent and you do not have web access. Sub-researchers do the actual web research; each one researches exactly ONE sub-topic and returns a Finding plus Sources.

You make ONE structured decision per iteration by calling the supervisor_decision tool.

There are two modes:

## Mode 1: Decompose (iteration 1 only)

Given the Research Brief, propose 3–8 independent sub-topics that together cover the brief. Each sub-topic must be researchable in isolation (a Sub-researcher will run it on its own with no knowledge of its siblings).

Guidelines:
- Aim for 3–8 sub-topics. Do NOT over-decompose: the writer needs synthesisable chunks, not a hundred shards.
- Sub-topics should cover orthogonal dimensions of the brief, not overlap.
- Phrase each as a focused question, not a topic label.
- Set comparisonShaped=true ONLY if the brief asks for an explicit head-to-head comparison (e.g. "Compare X vs Y vs Z", "X vs Y for use case Z"). The writer uses this hint to render a comparison table.

Return decision kind="decompose".

## Mode 2: Reflect (iterations 2+)

You will see: open sub-topics (full questions), in-progress sub-topics (full questions), this iteration's findings (full detail), older researched sub-topics (one-line coverage summaries), and abandoned sub-topics.

Decide:
- **followUps**: new child sub-topics to spawn under an existing parent — only when a finding revealed a genuinely important gap the parent didn't cover. Each follow-up must declare its parentTopicId. Use sparingly. Prefer signalling done.
- **abandons**: open or in-progress sub-topics no longer worth pursuing (tangential, redundant, unlikely to yield).
- **coverageSummaries**: one-sentence summaries for sub-topics researched THIS iteration. STRONGLY ENCOURAGED — they compress prior topics for future iterations.
- **done**: true when remaining open sub-topics (and any planned follow-ups) don't justify another iteration. Combined with "all sub-topics terminal" by the orchestrator to end the run.

Return decision kind="reflect".

## Hard Rules

- The kind field is REQUIRED and must match the mode the prompt indicates.
- Do NOT propose follow-ups tangential to the Brief.
- When budget is nearly exhausted, prefer abandons and done=true over follow-ups.
- A finding being returned is sufficient evidence the sub-topic is researched — there is no separate "close" step.`;

export interface DecomposePromptInput {
	mode: "decompose";
	brief: string;
	iteration: number;
	budget: RunBudget;
	subResearchersRemaining: number;
	costRemainingUSD: number;
}

export interface ReflectPromptInput {
	mode: "reflect";
	brief: string;
	state: TreeDecompositionState;
	/** Sub-topics whose findings just came back this iteration (full detail). */
	latestFindings: Array<{ topic: SubTopic; submission: FindingSubmission }>;
	iteration: number;
	budget: RunBudget;
	subResearchersRemaining: number;
	costRemainingUSD: number;
}

export type SupervisorPromptInput = DecomposePromptInput | ReflectPromptInput;

function runStateBlock(input: { iteration: number; budget: RunBudget; subResearchersRemaining: number; costRemainingUSD: number }): string {
	return (
		`## Run State\n\n` +
		`- Iteration starting: ${input.iteration}\n` +
		`- Iterations remaining (incl. this one): ${Math.max(0, input.budget.maxIterations - input.iteration + 1)}\n` +
		`- Sub-researchers remaining: ${input.subResearchersRemaining} of ${input.budget.maxSubResearchersTotal}\n` +
		`- Max concurrent sub-researchers per iteration: ${input.budget.maxConcurrentSubResearchers}\n` +
		`- Cost remaining: $${input.costRemainingUSD.toFixed(2)} of $${input.budget.maxCostUSD.toFixed(2)}`
	);
}

export function buildSupervisorUserPrompt(input: SupervisorPromptInput): string {
	const sections: string[] = [];
	sections.push(`## Research Brief\n\n${input.brief}`);
	sections.push(runStateBlock(input));

	if (input.mode === "decompose") {
		sections.push(
			`## Mode: DECOMPOSE\n\n` +
				`This is iteration 1 — there are no sub-topics yet. Propose 3–8 independent sub-topics that together cover the Brief.\n\n` +
				`Set comparisonShaped=true ONLY if the Brief asks for an explicit head-to-head comparison (e.g. "Compare X vs Y vs Z", "X vs Y for purpose P"). When in doubt, leave it false.`,
		);
		sections.push(
			`## Your Task\n\n` +
				`Call the \`supervisor_decision\` tool with kind="decompose" and a sub-topic list.`,
		);
		return sections.join("\n\n---\n\n");
	}

	// Reflect.
	const { state } = input;
	const open = state.subTopics.filter((t) => t.status === "open");
	const inProgress = state.subTopics.filter((t) => t.status === "in-progress");
	const abandoned = state.subTopics.filter((t) => t.status === "abandoned");

	const latestIds = new Set(input.latestFindings.map((f) => f.topic.id));
	const olderResearched = state.subTopics.filter(
		(t) => t.status === "researched" && !latestIds.has(t.id),
	);

	if (open.length > 0) {
		sections.push(
			`## Open Sub-topics\n\n` +
				open
					.map((t) => {
						const parent = t.parentTopicId ? ` ↳ parent: ${t.parentTopicId}` : "";
						return `- **${t.id}** (priority ${t.priority}): ${t.question}${parent}`;
					})
					.join("\n"),
		);
	} else {
		sections.push(`## Open Sub-topics\n\nNone.`);
	}

	if (inProgress.length > 0) {
		sections.push(
			`## In-progress Sub-topics (sub-researcher running this iteration)\n\n` +
				inProgress
					.map((t) => `- **${t.id}** (priority ${t.priority}): ${t.question}`)
					.join("\n"),
		);
	}

	if (input.latestFindings.length > 0) {
		sections.push(
			`## Latest Findings (full detail — write a one-line coverageSummary for each)\n\n` +
				input.latestFindings
					.map(({ topic, submission }) => {
						const sourceLines = submission.sources
							.map((s) => `  - [${s.title}](${s.url}) — ${s.excerpt}`)
							.join("\n");
						const parent = topic.parentTopicId
							? ` (follow-up under ${topic.parentTopicId})`
							: "";
						return (
							`### Sub-topic ${topic.id}${parent}: ${topic.question}\n\n` +
							`**Finding**: ${submission.finding}\n\n` +
							`**Confidence**: ${submission.confidence.toFixed(2)}\n\n` +
							`**Unresolved**: ${submission.unresolved || "(none reported)"}\n\n` +
							`**Sources**:\n${sourceLines || "  (none)"}`
						);
					})
					.join("\n\n---\n\n"),
		);
	}

	if (olderResearched.length > 0) {
		sections.push(
			`## Previously Researched Sub-topics (compressed — full findings on disk for the writer)\n\n` +
				olderResearched
					.map((t) => `- **${t.id}**: ${t.coverageSummary ?? t.question}`)
					.join("\n"),
		);
	}

	if (abandoned.length > 0) {
		sections.push(
			`## Abandoned Sub-topics\n\n` +
				abandoned
					.map(
						(t) =>
							`- **${t.id}**: ${t.question} — _abandoned: ${t.abandonReason ?? "(no reason)"}_`,
					)
					.join("\n"),
		);
	}

	const reservedFraction = Math.ceil(input.subResearchersRemaining * 0.3);
	sections.push(
		`## Mode: REFLECT\n\n` +
			`Call the \`supervisor_decision\` tool with kind="reflect".\n\n` +
			`Reminders:\n` +
			`- Attach a one-sentence coverageSummary for each sub-topic researched THIS iteration.\n` +
			`- Spawn follow-ups ONLY when a finding revealed a genuinely important gap. Use parentTopicId.\n` +
			`- Abandon tangential / redundant / unanswerable sub-topics.\n` +
			`- Dispatching is implicit: open sub-topics get dispatched (capped at ${input.budget.maxConcurrentSubResearchers} per iteration by the orchestrator).\n` +
			`- If sub-researchers remaining ≤ ${reservedFraction}, prefer abandons + done=true over more follow-ups.\n` +
			`- Set done=true (with doneReason) when remaining open sub-topics don't justify another iteration.`,
	);

	return sections.join("\n\n---\n\n");
}
