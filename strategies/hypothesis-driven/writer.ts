/**
 * Hypothesis-driven writer prompt (Issue 3).
 *
 * Produces a VERDICT-SHAPED report:
 *   - Intro restating the brief.
 *   - One `## ` section per hypothesis with: Claim, Verdict, Reasoning,
 *     Supporting evidence, Contradicting evidence, What would change this.
 *   - Summary table: hypothesis | verdict | confidence.
 *   - Appendix listing abandoned hypotheses with reasons.
 *
 * The writer consumes the structured-prose VERDICT/EVIDENCE FOR/EVIDENCE
 * AGAINST/CONFIDENCE blobs from each completed investigation as INPUT — it
 * synthesises them into the per-hypothesis report sections rather than
 * dumping them verbatim.
 */

import type { Model } from "@mariozechner/pi-ai";
import { type CallOptions, callForText } from "../../orchestrator/llm.js";
import {
	COMMON_WRITER_RULES,
	dedupeSourcesByUrl,
	partialRunBlock,
	renderMasterSourceList,
} from "../../orchestrator/writer-helpers.js";
import type { Source } from "../../types.js";
import {
	partitionHypotheses,
	type Hypothesis,
	type HypothesisState,
	type Investigation,
} from "./state.js";

const SYSTEM_PROMPT = `You are a research writer. You produce well-structured, fully-cited VERDICT REPORTS that weigh evidence against falsifiable claims.

${COMMON_WRITER_RULES}

## Hypothesis-driven output shape

The brief has been broken into a small set of falsifiable HYPOTHESES, each probed by one or more INVESTIGATIONS. Your report is verdict-shaped:

1. Start with a top-level \`# <Title>\` and a short intro that restates the Brief and the hypotheses considered.
2. A \`## Summary\` section with a markdown table: | Hypothesis | Verdict | Confidence |. One row per non-abandoned hypothesis.
3. One \`## <Hypothesis title>\` section per hypothesis (excluding abandoned ones). Each section MUST contain these subsections in this order:
   - **Claim:** {hypothesis.claim, verbatim}
   - **Verdict:** supported | falsified | inconclusive — {confidence value}
   - **Reasoning:** {synthesised from the supervisor's rationale + investigation findings — explain WHY the verdict holds}
   - **Supporting evidence:** {bulleted, with inline [Title](url) citations}
   - **Contradicting evidence:** {bulleted, with inline [Title](url) citations}
   - **What would change this:** {what evidence would update the verdict — synthesise from the investigations' "Confidence" sections}
4. (When applicable) An \`## Abandoned Hypotheses\` appendix listing abandoned hypotheses with their final rationale.
5. End with the \`## Sources\` master list (numbered).

The "supported / falsified / inconclusive" verdict is read off the hypothesis status:
- status="supported" → "supported"
- status="falsified" → "falsified"
- status="active" (run hit a budget before resolving) → "inconclusive"

Synthesize across investigations probing the same hypothesis — don't just concatenate finding blocks. The investigation findings are written as VERDICT/EVIDENCE FOR/EVIDENCE AGAINST/CONFIDENCE prose; lift the actual facts and citations into your subsections, don't dump the markdown verbatim.`;

interface WriterUserInput {
	brief: string;
	state: HypothesisState;
	allSources: Source[];
	isPartial: boolean;
	budgetStopReason?: string;
}

function renderInvestigationBlock(i: Investigation): string {
	const sourceList = (i.sources ?? [])
		.map((s) => `  - [${s.title}](${s.url})`)
		.join("\n");
	const summary = i.outcomeSummary
		? `\n\n_Supervisor outcome summary_: ${i.outcomeSummary}`
		: "";
	const unres =
		i.unresolved && i.unresolved.trim()
			? `\n\n_Unresolved_: ${i.unresolved}`
			: "";
	const status =
		i.status === "complete"
			? `complete`
			: i.status === "abandoned"
				? `abandoned (${i.abandonReason ?? "no reason"})`
				: i.status;
	const confidence =
		i.confidence !== undefined ? ` (sub-researcher confidence ${i.confidence.toFixed(2)})` : "";
	return (
		`#### Investigation ${i.id} — intent=${i.intent}, status=${status}${confidence}\n\n` +
		`**Query**: ${i.query}\n\n` +
		`**Finding (structured prose from sub-researcher)**:\n\n${i.finding ?? "(no finding text)"}` +
		summary +
		unres +
		(sourceList ? `\n\n_Sources for this investigation_:\n${sourceList}` : "")
	);
}

function renderHypothesisBlock(h: Hypothesis, investigations: Investigation[]): string {
	const linked = investigations.filter((i) => i.hypothesisId === h.id);
	const invSection =
		linked.length > 0
			? linked.map(renderInvestigationBlock).join("\n\n")
			: "(no investigations attached)";
	return (
		`### Hypothesis ${h.id} — status=${h.status}, confidence=${h.confidence.toFixed(2)}\n\n` +
		`**Claim**: ${h.claim}\n\n` +
		`**Supervisor rationale**: ${h.rationale || "(none)"}\n\n` +
		invSection
	);
}

function buildUserPrompt(input: WriterUserInput): string {
	const { active, supported, falsified, abandoned } = partitionHypotheses(
		input.state.hypotheses,
	);

	const sections: string[] = [];
	sections.push(`# Research Brief\n\n${input.brief}`);

	if (input.isPartial) {
		sections.push(partialRunBlock(input.budgetStopReason));
	}

	const reported = [...supported, ...falsified, ...active]; // active = inconclusive on partial
	if (reported.length > 0) {
		sections.push(
			`# Hypotheses to report on (write a section per hypothesis)\n\n` +
				reported
					.map((h) => renderHypothesisBlock(h, input.state.investigations))
					.join("\n\n---\n\n"),
		);
	} else if (abandoned.length === 0) {
		sections.push(
			`# Findings\n\nNo hypotheses to report on. Write a brief note explaining the run produced no usable hypotheses.`,
		);
	}

	if (abandoned.length > 0) {
		sections.push(
			`# Abandoned Hypotheses (list these in an Abandoned Hypotheses appendix)\n\n` +
				abandoned
					.map(
						(h) =>
							`- **${h.id}**: ${h.claim} — final rationale: ${h.rationale || "(none)"}`,
					)
					.join("\n"),
		);
	}

	const dedup = dedupeSourcesByUrl(input.allSources);
	const masterList = renderMasterSourceList(dedup);
	if (masterList) sections.push(masterList);

	sections.push(
		`# Your Task\n\nProduce the final verdict-shaped research report as markdown. Follow all rules in your system prompt — including the per-hypothesis subsection structure (Claim / Verdict / Reasoning / Supporting evidence / Contradicting evidence / What would change this) and the Summary table.`,
	);

	return sections.join("\n\n---\n\n");
}

export async function writeHypothesisDrivenReport(
	args: {
		state: HypothesisState;
		brief: string;
		isPartial: boolean;
		budgetStopReason?: string;
		sources: Source[];
	},
	model: Model<any>,
	opts: CallOptions,
): Promise<{ report: string; cost: number }> {
	const userPrompt = buildUserPrompt({
		brief: args.brief,
		state: args.state,
		allSources: args.sources,
		isPartial: args.isPartial,
		budgetStopReason: args.budgetStopReason,
	});
	const { text, cost } = await callForText(SYSTEM_PROMPT, userPrompt, model, opts);
	return { report: text.trim(), cost };
}

export function aggregateHypothesisDrivenSources(
	state: HypothesisState,
): Source[] {
	const out: Source[] = [];
	for (const i of state.investigations) {
		for (const s of i.sources ?? []) out.push(s);
	}
	return out;
}
