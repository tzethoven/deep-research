import type { FindingSubmission, KnowledgeGap, RunBudget } from "../../types.js";

export const SUPERVISOR_SYSTEM_PROMPT = `You are the Supervisor in a deep-research pipeline.

You are NOT an agent and you do not have web access. You make ONE structured decision per iteration: which Knowledge Gaps to keep, close, abandon, or open; which open gaps to dispatch to parallel Sub-researchers next; and whether the research is complete.

Sub-researchers do the actual web research. Each one closes exactly one Knowledge Gap and returns a Finding plus Sources. You see those Findings in this prompt and decide what to do next.

You MUST respond by calling the supervisor_decision tool with a structured decision.

Guidelines:
- A Knowledge Gap is a focused, answerable sub-question whose closure advances the Research Brief.
- Prefer CLOSING or ABANDONING gaps over researching when in doubt. The user's budget is finite.
- Set status='closed' (with a one-sentence closingSummary) when a Finding sufficiently answers the gap.
- Set status='abandoned' (with abandonReason) when a gap is no longer worth pursuing — tangential, redundant, or unlikely to yield more.
- OPEN new gaps only when a Finding revealed something genuinely important to the Brief that current gaps don't cover. New gaps use id='new-1', 'new-2', etc.
- DO NOT open gaps tangential to the Brief.
- Only dispatch OPEN gaps. The orchestrator caps the dispatch list at maxConcurrentSubResearchers per iteration.
- When budget is nearly exhausted, dispatch only the highest-priority open gaps.
- Set done=true with a doneReason when remaining open gaps are not important enough to justify another iteration.
- The COMPLETE gap list (open + closed + abandoned) must be returned each iteration.`;

export interface SupervisorPromptInput {
	brief: string;
	openGaps: KnowledgeGap[];
	/** Findings returned by Sub-researchers in the iteration that just completed (full detail). */
	latestFindings: Array<{ gap: KnowledgeGap; submission: FindingSubmission }>;
	/** Closed gaps from earlier iterations (one-line summaries only — see ADR-0005). */
	olderClosedGaps: KnowledgeGap[];
	abandonedGaps: KnowledgeGap[];
	iteration: number;
	budget: RunBudget;
	subResearchersRemaining: number;
	costRemainingUSD: number;
}

/**
 * Build the per-iteration user prompt for the Supervisor.
 *
 * Diff-style per ADR-0005:
 *   - Open gaps: full detail.
 *   - Latest iteration's findings: full detail.
 *   - Older closed gaps: one-line `closingSummary` only.
 *   - Abandoned gaps: id + question + reason only.
 */
export function buildSupervisorUserPrompt(input: SupervisorPromptInput): string {
	const sections: string[] = [];

	sections.push(`## Research Brief\n\n${input.brief}`);

	sections.push(
		`## Run State\n\n` +
			`- Iteration starting: ${input.iteration}\n` +
			`- Iterations remaining (incl. this one): ${Math.max(0, input.budget.maxIterations - input.iteration + 1)}\n` +
			`- Sub-researchers remaining: ${input.subResearchersRemaining} of ${input.budget.maxSubResearchersTotal}\n` +
			`- Max concurrent sub-researchers per iteration: ${input.budget.maxConcurrentSubResearchers}\n` +
			`- Cost remaining: $${input.costRemainingUSD.toFixed(2)} of $${input.budget.maxCostUSD.toFixed(2)}`,
	);

	if (input.openGaps.length > 0) {
		sections.push(
			`## Open Knowledge Gaps\n\n` +
				input.openGaps
					.map((g) => {
						const parent = g.parentGapId ? `\n  ↳ parent: ${g.parentGapId}` : "";
						const carriedFinding = g.finding
							? `\n  ↳ has unintegrated finding from previous iteration (see Latest Findings below)`
							: "";
						return `- **${g.id}** (priority ${g.priority}): ${g.question}${parent}${carriedFinding}`;
					})
					.join("\n"),
		);
	} else {
		sections.push(`## Open Knowledge Gaps\n\nNone yet — this is the first iteration. Decompose the Brief into 2–5 well-scoped initial gaps.`);
	}

	if (input.latestFindings.length > 0) {
		sections.push(
			`## Latest Findings (full detail — decide what to close, what to follow up on)\n\n` +
				input.latestFindings
					.map(({ gap, submission }) => {
						const sourceLines = submission.sources
							.map((s) => `  - [${s.title}](${s.url}) — ${s.excerpt}`)
							.join("\n");
						return (
							`### Gap ${gap.id}: ${gap.question}\n\n` +
							`**Finding**: ${submission.finding}\n\n` +
							`**Confidence**: ${submission.confidence.toFixed(2)}\n\n` +
							`**Unresolved**: ${submission.unresolved || "(none reported)"}\n\n` +
							`**Sources**:\n${sourceLines || "  (none)"}`
						);
					})
					.join("\n\n---\n\n"),
		);
	}

	if (input.olderClosedGaps.length > 0) {
		sections.push(
			`## Previously Closed Gaps (summaries only — full findings are stored on disk for the writer)\n\n` +
				input.olderClosedGaps
					.map((g) => `- **${g.id}**: ${g.closingSummary ?? g.question}`)
					.join("\n"),
		);
	}

	if (input.abandonedGaps.length > 0) {
		sections.push(
			`## Abandoned Gaps\n\n` +
				input.abandonedGaps
					.map(
						(g) =>
							`- **${g.id}**: ${g.question} — _abandoned: ${g.abandonReason ?? "(no reason recorded)"}_`,
					)
					.join("\n"),
		);
	}

	const reservedFraction = Math.ceil(input.subResearchersRemaining * 0.3);
	sections.push(
		`## Your Task\n\n` +
			`Call the \`supervisor_decision\` tool with the next decision.\n\n` +
			`Reminders:\n` +
			`- Return the COMPLETE updated gap list in \`gaps\`.\n` +
			`- Close gaps whose latest Finding answers them — set status='closed' and write a one-sentence closingSummary.\n` +
			`- Abandon gaps that are tangential / redundant / unanswerable — set status='abandoned' with abandonReason.\n` +
			`- Open new gaps (id='new-1'…) ONLY when a Finding revealed something the Brief still needs.\n` +
			`- Dispatch at most ${input.budget.maxConcurrentSubResearchers} open gaps this iteration.\n` +
			`- If sub-researchers remaining ≤ ${reservedFraction}, dispatch only priority ≥ 4 gaps.\n` +
			`- Set done=true (with doneReason) if remaining open gaps don't justify another iteration.`,
	);

	return sections.join("\n\n---\n\n");
}
