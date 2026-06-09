/**
 * Tree-decomposition writer prompt (Issue 2).
 *
 * Per ADR-0006 each strategy owns its writer prompt. This one produces a
 * SECTIONED SURVEY: one `## ` section per top-level sub-topic, nested `### `
 * for follow-ups (the forest from `parentTopicId`), an "Open questions"
 * section, and an appendix listing abandoned sub-topics. When the supervisor
 * flagged the brief as comparison-shaped, the writer is asked to add a
 * comparison table near the top.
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
	partitionSubTopics,
	type SubTopic,
	type TreeDecompositionState,
} from "./state.js";

const SYSTEM_PROMPT = `You are a research writer. You produce well-structured, fully-cited SECTIONED SURVEYS from research findings.

${COMMON_WRITER_RULES}

## Tree-decomposition output shape

The brief has been decomposed into independent sub-topics, each researched separately. Your report is a survey:

1. Start with a top-level \`# <Title>\` and a short intro that summarises the Brief and what the sub-topics cover.
2. (Optional) If a comparison table is requested in the input, include it near the top.
3. One \`## <Sub-topic title>\` section per top-level sub-topic. The heading should be a noun phrase, not the raw question. Body synthesises the finding plus its sources.
4. Nest \`### <Follow-up title>\` subsections under their parent sub-topic for any follow-up sub-topics whose parentTopicId points to this section's sub-topic.
5. A \`## Open Questions\` section listing unresolved items per sub-topic (only when non-trivial).
6. (When applicable) A \`## Abandoned Sub-topics\` appendix listing abandoned ids with their reasons.
7. End with the \`## Sources\` master list (numbered).

Synthesize across sibling sub-topics where they relate — don't just concatenate the findings.`;

interface WriterUserInput {
	brief: string;
	state: TreeDecompositionState;
	allSources: Source[];
	isPartial: boolean;
	budgetStopReason?: string;
}

function topicHeader(t: SubTopic): string {
	const conf =
		t.confidence !== undefined ? ` (confidence ${t.confidence.toFixed(2)})` : "";
	return `${t.id}: ${t.question}${conf}`;
}

function findingBlock(t: SubTopic, headingLevel: "##" | "###"): string {
	const sourceList = (t.sources ?? [])
		.map((s) => `  - [${s.title}](${s.url})`)
		.join("\n");
	const summary = t.coverageSummary
		? `\n\n_Supervisor coverage summary_: ${t.coverageSummary}`
		: "";
	const unres =
		t.unresolved && t.unresolved.trim()
			? `\n\n_Unresolved_: ${t.unresolved}`
			: "";
	return (
		`${headingLevel} ${topicHeader(t)}\n\n` +
		`${t.finding ?? "(no finding text)"}` +
		summary +
		unres +
		(sourceList ? `\n\n_Sources for this sub-topic_:\n${sourceList}` : "")
	);
}

function buildUserPrompt(input: WriterUserInput): string {
	const { open, inProgress, researched, abandoned } = partitionSubTopics(
		input.state.subTopics,
	);

	// Forest by parentTopicId (roots = no parent).
	const childrenByParent = new Map<string, SubTopic[]>();
	for (const t of input.state.subTopics) {
		if (!t.parentTopicId) continue;
		const arr = childrenByParent.get(t.parentTopicId) ?? [];
		arr.push(t);
		childrenByParent.set(t.parentTopicId, arr);
	}
	const roots = input.state.subTopics.filter((t) => !t.parentTopicId);

	const sections: string[] = [];
	sections.push(`# Research Brief\n\n${input.brief}`);

	if (input.isPartial) {
		sections.push(partialRunBlock(input.budgetStopReason));
	}

	if (input.state.comparisonShaped) {
		sections.push(
			`# Comparison-shape hint\n\n` +
				`The supervisor flagged this Brief as a head-to-head comparison. Render a markdown comparison table near the top of the report (after the intro, before the per-sub-topic sections), with columns drawn from the things being compared and rows drawn from the comparable dimensions surfaced in the findings. If the findings don't actually support a meaningful table, skip it and continue with the sectioned survey.`,
		);
	} else {
		// TODO: comparison-table heuristic. Currently driven solely by the
		// supervisor's `comparisonShaped` flag; we could fall back to detecting
		// "X vs Y" patterns in sub-topic questions, but the supervisor sees the
		// full brief and is already a better judge.
	}

	const totalResearchedAndOpenWithFinding =
		researched.length + open.filter((t) => t.finding).length;

	if (totalResearchedAndOpenWithFinding === 0) {
		sections.push(
			`# Findings\n\nNo findings were produced. Write a brief note explaining the run produced no usable findings and list any unresolved sub-topics below.`,
		);
	} else {
		// Walk roots in declaration order; for each root, emit it (if it has a
		// finding) followed by its children.
		const blocks: string[] = [];
		for (const root of roots) {
			const hasContent = root.finding || (childrenByParent.get(root.id) ?? []).some((c) => c.finding);
			if (!hasContent) continue;
			if (root.finding) {
				blocks.push(findingBlock(root, "##"));
			} else {
				blocks.push(
					`## ${topicHeader(root)}\n\n_(no finding for this parent — see follow-ups below)_`,
				);
			}
			for (const child of childrenByParent.get(root.id) ?? []) {
				if (child.finding) blocks.push(findingBlock(child, "###"));
			}
		}
		sections.push(
			`# Findings (use these as your only factual basis — write the sectioned survey on top of them)\n\n` +
				blocks.join("\n\n---\n\n"),
		);
	}

	const stillOpen = open.filter((t) => !t.finding);
	if (stillOpen.length > 0 || inProgress.length > 0) {
		const lines: string[] = [];
		for (const t of stillOpen)
			lines.push(`- **${t.id}** (open at stop): ${t.question}`);
		for (const t of inProgress)
			lines.push(`- **${t.id}** (in-progress at stop): ${t.question}`);
		sections.push(
			`# Unresolved Sub-topics (mention these in an "Open Questions" section)\n\n` +
				lines.join("\n"),
		);
	}

	if (abandoned.length > 0) {
		sections.push(
			`# Abandoned Sub-topics (list these in an appendix)\n\n` +
				abandoned
					.map(
						(t) =>
							`- **${t.id}**: ${t.question} — ${t.abandonReason ?? "(no reason)"}`,
					)
					.join("\n"),
		);
	}

	const dedup = dedupeSourcesByUrl(input.allSources);
	const masterList = renderMasterSourceList(dedup);
	if (masterList) sections.push(masterList);

	sections.push(
		`# Your Task\n\nProduce the final sectioned-survey research report as markdown. Follow all rules in your system prompt.`,
	);

	return sections.join("\n\n---\n\n");
}

export async function writeTreeDecompositionReport(
	args: {
		state: TreeDecompositionState;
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

export function aggregateTreeDecompositionSources(
	state: TreeDecompositionState,
): Source[] {
	const out: Source[] = [];
	for (const t of state.subTopics) {
		for (const s of t.sources ?? []) out.push(s);
	}
	return out;
}
