/**
 * Supervisor prompt builder for the hypothesis-driven strategy (Issue 3).
 *
 * Three modes share one builder, with mode-specific framing:
 *   - Bootstrap (iteration 1): identify falsifiable claims OR signal abort.
 *   - Reflect (iteration ≥ 2): update confidences, spawn investigations, signal done.
 *
 * Context-compression scheme (rationale):
 *   Hypotheses are LONG-LIVED items being judged — keep them in full every
 *   iteration. Investigations are diff-style: this iteration's full
 *   findings + still-active investigations full + older completed
 *   investigations as one-line `outcomeSummary` only. This deviates from
 *   tree-decomposition's hierarchical compression because the unit being
 *   compressed is different (per-investigation, not per-sub-topic).
 *
 *   Confidence thresholds for `supported`/`falsified` are PROMPT-LEVEL
 *   concerns. The supervisor decides based on its rationale whether
 *   confidence is "stable enough." There are NO magic numbers (0.8, etc.)
 *   in the orchestrator code.
 */

import type { FindingSubmission, RunBudget } from "../../types.js";
import type { Hypothesis, HypothesisState, Investigation } from "./state.js";

export const SUPERVISOR_SYSTEM_PROMPT = `You are the Supervisor in a deep-research pipeline using the HYPOTHESIS-DRIVEN strategy.

You are NOT an agent and you do not have web access. Sub-researchers do the actual web research; each one runs ONE Investigation against ONE specific claim and returns a structured prose Finding.

This strategy is LITERATURE-REVIEW ONLY. You do NOT design or run experiments. You verify falsifiable claims by weighing existing public evidence.

You make ONE structured decision per iteration by calling the supervisor_decision tool.

## Mode 1: BOOTSTRAP (iteration 1 only)

The Research Brief lands in front of you with no hypotheses or investigations yet. You have TWO options:

### Option A: kind="bootstrap"

Identify 2–6 FALSIFIABLE CLAIMS (Hypotheses) that together would answer the Brief. A falsifiable claim is a definite assertion — not an open question — that public evidence could in principle support or contradict.

For each hypothesis, propose 1–2 INITIAL INVESTIGATIONS (\`hypothesisIndex\` = 0-based index into your hypotheses array). Bias the initial investigations toward \`intent="falsify"\` — Popperian rigor: try to break the claim before you accept it. Mix in \`confirm\` where a falsify-only sweep would miss the point, and \`explore\` only when neither side is obvious.

### Option B: kind="abort"

The brief contains NO falsifiable claims (e.g. "How does X work?" — an open-ended explanatory question). Return abort with an actionable abortReason that:
1. Explains WHY this brief isn't a good fit for hypothesis-driven research.
2. Suggests an alternative: \`--strategy=knowledge-gap\` for open-ended investigation, or \`--strategy=tree-decomposition\` for surveys/comparisons.
3. Optionally rephrases the brief as a testable claim the user could pass next time.

USE ABORT SPARINGLY. If the brief contains anything like "Is X true?", "Does A cause B?", "Is W faster than Z?", "Should I use P over Q?" — there ARE falsifiable claims and you should bootstrap. Only abort when the brief is pure how-it-works exposition with no implicit truth-claims.

## Mode 2: REFLECT (iterations 2+)

You will see:
- Every active hypothesis IN FULL (claim, current confidence, running rationale, linked investigation ids).
- Every resolved hypothesis (supported/falsified/abandoned) compressed to claim + status + final rationale.
- This iteration's investigation findings IN FULL (the structured-prose VERDICT/EVIDENCE FOR/EVIDENCE AGAINST/CONFIDENCE blob).
- Prior completed investigations as one-line outcomeSummary only (you wrote those previously).
- Open / in-progress / abandoned investigations.

Decide:
- **hypothesisUpdates**: revised confidence (in [-1, +1]) and revised rationale for any hypothesis you reasoned about this iteration. Resolve a hypothesis (status="supported"/"falsified") ONLY when its rationale is STABLE — when further investigations would be redundant. Use status="abandoned" when the claim turned out unanswerable or off-topic.
- **newInvestigations**: focused new investigations on still-active hypotheses where the evidence is genuinely contested or thin. Match \`intent\` to the gap: confirm if the falsify sweep failed and you want to firm up support; falsify if a hypothesis is leaning supported on weak evidence; explore for genuinely two-sided questions.
- **abandonInvestigations**: open investigations that turned out tangential or redundant given new findings.
- **outcomeSummaries**: one-sentence summary for each investigation completed THIS iteration. STRONGLY ENCOURAGED — these compress prior investigations.
- **done**: true when no hypothesis would benefit from another investigation. The orchestrator combines this with "every hypothesis is terminal" before stopping. Without that AND, you can say "all hypotheses look resolved but I want one confirming investigation on H3" by leaving done=false.

Confidence guideline (prompt-level, not enforced in code): resolve as "supported" or "falsified" when the rationale would not meaningfully change with another investigation. The numeric confidence value is for display; what gates the resolution is whether YOU (the supervisor) judge the rationale stable.

## Hard Rules

- The kind field is REQUIRED and must match the iteration mode.
- Every hypothesis MUST be a definite, falsifiable claim — not a question.
- DO NOT propose hypotheses tangential to the Brief.
- DO NOT propose investigations under terminal (supported/falsified/abandoned) hypotheses.
- When budget is nearly exhausted, prefer resolving hypotheses (with whatever rationale is available) and done=true over more investigations.
- Sub-researchers cannot run experiments. Phrase investigation queries as questions answerable from public web evidence.`;

export interface BootstrapPromptInput {
	mode: "bootstrap";
	brief: string;
	iteration: number;
	budget: RunBudget;
	subResearchersRemaining: number;
	costRemainingUSD: number;
}

export interface ReflectPromptInput {
	mode: "reflect";
	brief: string;
	state: HypothesisState;
	/** Investigations whose findings just came back this iteration (full detail). */
	latestFindings: Array<{ investigation: Investigation; submission: FindingSubmission }>;
	iteration: number;
	budget: RunBudget;
	subResearchersRemaining: number;
	costRemainingUSD: number;
}

export type SupervisorPromptInput = BootstrapPromptInput | ReflectPromptInput;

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

function renderHypothesisFull(h: Hypothesis): string {
	const linked = h.investigationIds.length > 0 ? ` [investigations: ${h.investigationIds.join(", ")}]` : "";
	return (
		`- **${h.id}** (status: ${h.status}, confidence: ${h.confidence.toFixed(2)})${linked}\n` +
		`  Claim: ${h.claim}\n` +
		`  Rationale: ${h.rationale || "(none yet)"}`
	);
}

function renderHypothesisCompact(h: Hypothesis): string {
	return (
		`- **${h.id}** [${h.status}, conf ${h.confidence.toFixed(2)}]: ${h.claim}\n` +
		`  Final rationale: ${h.rationale || "(none)"}`
	);
}

function renderInvestigationCompact(i: Investigation): string {
	const summary = i.outcomeSummary ?? "(no summary written yet)";
	return `- **${i.id}** [${i.status}, intent=${i.intent}, hypothesis=${i.hypothesisId}]: ${summary}`;
}

export function buildSupervisorUserPrompt(input: SupervisorPromptInput): string {
	const sections: string[] = [];
	sections.push(`## Research Brief\n\n${input.brief}`);
	sections.push(runStateBlock(input));

	if (input.mode === "bootstrap") {
		sections.push(
			`## Mode: BOOTSTRAP\n\n` +
				`This is iteration 1 — there are no hypotheses or investigations yet.\n\n` +
				`First, decide whether the brief contains FALSIFIABLE CLAIMS at all:\n` +
				`- If yes: call \`supervisor_decision\` with kind="bootstrap", a list of 2–6 falsifiable hypotheses, and 1–2 initial investigations per hypothesis (use \`hypothesisIndex\` 0-based into the hypotheses array).\n` +
				`- If no: call \`supervisor_decision\` with kind="abort" and an actionable \`abortReason\` (see system prompt).\n\n` +
				`Bias initial investigations toward \`intent="falsify"\` (Popperian rigor).`,
		);
		return sections.join("\n\n---\n\n");
	}

	// Reflect.
	const { state } = input;
	const active = state.hypotheses.filter((h) => h.status === "active");
	const resolved = state.hypotheses.filter((h) => h.status !== "active");

	const open = state.investigations.filter((i) => i.status === "open");
	const inProgress = state.investigations.filter((i) => i.status === "in-progress");
	const abandoned = state.investigations.filter((i) => i.status === "abandoned");

	const latestIds = new Set(input.latestFindings.map((f) => f.investigation.id));
	const olderComplete = state.investigations.filter(
		(i) => i.status === "complete" && !latestIds.has(i.id),
	);

	if (active.length > 0) {
		sections.push(
			`## Active Hypotheses (full detail — judge these)\n\n` +
				active.map(renderHypothesisFull).join("\n\n"),
		);
	} else {
		sections.push(`## Active Hypotheses\n\nNone — all hypotheses are terminal.`);
	}

	if (resolved.length > 0) {
		sections.push(
			`## Resolved Hypotheses (compact)\n\n` +
				resolved.map(renderHypothesisCompact).join("\n\n"),
		);
	}

	if (input.latestFindings.length > 0) {
		sections.push(
			`## Latest Investigation Findings (full detail — write a one-line outcomeSummary for each)\n\n` +
				input.latestFindings
					.map(({ investigation, submission }) => {
						const sourceLines = submission.sources
							.map((s) => `  - [${s.title}](${s.url}) — ${s.excerpt}`)
							.join("\n");
						return (
							`### Investigation ${investigation.id} (intent=${investigation.intent}, probes ${investigation.hypothesisId})\n\n` +
							`**Query**: ${investigation.query}\n\n` +
							`**Finding (structured prose)**:\n\n${submission.finding}\n\n` +
							`**Sub-researcher confidence**: ${submission.confidence.toFixed(2)}\n\n` +
							`**Unresolved**: ${submission.unresolved || "(none reported)"}\n\n` +
							`**Sources**:\n${sourceLines || "  (none)"}`
						);
					})
					.join("\n\n---\n\n"),
		);
	}

	if (olderComplete.length > 0) {
		sections.push(
			`## Previously Completed Investigations (compressed — full findings on disk for the writer)\n\n` +
				olderComplete.map(renderInvestigationCompact).join("\n"),
		);
	}

	if (open.length > 0 || inProgress.length > 0) {
		const lines: string[] = [];
		for (const i of open)
			lines.push(`- **${i.id}** [open, intent=${i.intent}, hypothesis=${i.hypothesisId}]: ${i.query}`);
		for (const i of inProgress)
			lines.push(`- **${i.id}** [in-progress, intent=${i.intent}, hypothesis=${i.hypothesisId}]: ${i.query}`);
		sections.push(`## Open / In-progress Investigations\n\n${lines.join("\n")}`);
	}

	if (abandoned.length > 0) {
		sections.push(
			`## Abandoned Investigations\n\n` +
				abandoned
					.map((i) => `- **${i.id}** [hypothesis=${i.hypothesisId}, intent=${i.intent}]: ${i.query} — _abandoned: ${i.abandonReason ?? "(no reason)"}_`)
					.join("\n"),
		);
	}

	const reservedFraction = Math.ceil(input.subResearchersRemaining * 0.3);
	sections.push(
		`## Mode: REFLECT\n\n` +
			`Call the \`supervisor_decision\` tool with kind="reflect".\n\n` +
			`Reminders:\n` +
			`- Update confidence + rationale for hypotheses you reasoned about; resolve hypotheses (status=supported/falsified) ONLY when their rationale is stable.\n` +
			`- Write a one-sentence outcomeSummary for each investigation completed THIS iteration.\n` +
			`- Spawn newInvestigations only on STILL-ACTIVE hypotheses where evidence is genuinely thin or contested. Match intent to the gap.\n` +
			`- Abandon investigations that turned out tangential or redundant.\n` +
			`- Dispatching is implicit: open investigations get dispatched (capped at ${input.budget.maxConcurrentSubResearchers} per iteration by the orchestrator).\n` +
			`- If sub-researchers remaining ≤ ${reservedFraction}, prefer resolving hypotheses + done=true over more investigations.\n` +
			`- Set done=true (with doneReason) when no hypothesis would benefit from another investigation.`,
	);

	return sections.join("\n\n---\n\n");
}
