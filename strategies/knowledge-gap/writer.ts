/**
 * Knowledge-gap writer prompt (ADR-0003: one-shot writer).
 *
 * Ported verbatim from the pre-seam `orchestrator/writer.ts` so the knowledge-gap
 * report stays byte-identical across the Issue 1 refactor.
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
import type { KnowledgeGap, KnowledgeGapState } from "./state.js";

const SYSTEM_PROMPT = `You are a research writer. You produce well-structured, fully-cited reports from research findings.

${COMMON_WRITER_RULES}`;

interface WriterUserInput {
	brief: string;
	gaps: KnowledgeGap[];
	allSources: Source[];
	isPartial: boolean;
	budgetStopReason?: string;
}

function buildUserPrompt(input: WriterUserInput): string {
	const closed = input.gaps.filter((g) => g.status === "closed");
	const openWithFinding = input.gaps.filter(
		(g) => g.status === "open" && g.finding,
	);
	const abandoned = input.gaps.filter((g) => g.status === "abandoned");
	const stillOpen = input.gaps.filter((g) => g.status === "open" && !g.finding);
	const inProgress = input.gaps.filter((g) => g.status === "in-progress");

	const findingsForWriting = [...closed, ...openWithFinding];

	const sections: string[] = [];

	sections.push(`# Research Brief\n\n${input.brief}`);

	if (input.isPartial) {
		sections.push(partialRunBlock(input.budgetStopReason));
	}

	if (findingsForWriting.length === 0) {
		sections.push(`# Findings\n\nNo findings were produced. Write a brief note explaining the run produced no usable findings and list any unresolved gaps below.`);
	} else {
		sections.push(
			`# Findings (use these as your only factual basis)\n\n` +
				findingsForWriting
					.map((g, idx) => {
						const sourceList = (g.sources ?? [])
							.map((s) => `  - [${s.title}](${s.url})`)
							.join("\n");
						const summary = g.closingSummary
							? `\n\n_Supervisor summary_: ${g.closingSummary}`
							: "";
						const conf =
							g.confidence !== undefined ? ` (confidence ${g.confidence.toFixed(2)})` : "";
						const unres =
							g.unresolved && g.unresolved.trim()
								? `\n\n_Unresolved_: ${g.unresolved}`
								: "";
						return (
							`## Finding ${idx + 1} — Gap ${g.id}: ${g.question}${conf}\n\n` +
							`${g.finding ?? "(no finding text)"}` +
							summary +
							unres +
							(sourceList ? `\n\n_Sources for this finding_:\n${sourceList}` : "")
						);
					})
					.join("\n\n---\n\n"),
		);
	}

	if (abandoned.length > 0 || stillOpen.length > 0 || inProgress.length > 0) {
		const lines: string[] = [];
		for (const g of abandoned)
			lines.push(`- **${g.id}** (abandoned): ${g.question} — ${g.abandonReason ?? ""}`);
		for (const g of stillOpen)
			lines.push(`- **${g.id}** (open, unresolved): ${g.question}`);
		for (const g of inProgress)
			lines.push(`- **${g.id}** (in-progress at stop): ${g.question}`);
		sections.push(
			`# Unresolved Gaps (mention these at the end of the report when relevant)\n\n` +
				lines.join("\n"),
		);
	}

	const dedup = dedupeSourcesByUrl(input.allSources);
	const masterList = renderMasterSourceList(dedup);
	if (masterList) sections.push(masterList);

	sections.push(
		`# Your Task\n\nProduce the final research report as markdown. Follow all rules in your system prompt.`,
	);

	return sections.join("\n\n---\n\n");
}

export async function writeKnowledgeGapReport(
	args: {
		state: KnowledgeGapState;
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
		gaps: args.state.gaps,
		allSources: args.sources,
		isPartial: args.isPartial,
		budgetStopReason: args.budgetStopReason,
	});
	const { text, cost } = await callForText(SYSTEM_PROMPT, userPrompt, model, opts);
	return { report: text.trim(), cost };
}

export function aggregateKnowledgeGapSources(state: KnowledgeGapState): Source[] {
	const out: Source[] = [];
	for (const g of state.gaps) {
		for (const s of g.sources ?? []) out.push(s);
	}
	return out;
}
