/**
 * Shared helpers usable by per-strategy writers (ADR-0006).
 *
 * Strategy-specific writer prompts live in `strategies/{name}/writer.ts`. This
 * module exposes utilities all of them can lean on so partial-banner phrasing
 * and citation-numbering stay consistent across reports.
 */

import type { Source } from "../types.js";

/**
 * Collapse a stream of sources to a unique-by-URL list, preserving first-seen
 * order. Strategy-specific aggregators decide WHERE the sources come from
 * (gaps, sub-topics, hypotheses, ...).
 */
export function dedupeSourcesByUrl(sources: Source[]): Source[] {
	const seen = new Set<string>();
	const out: Source[] = [];
	for (const s of sources) {
		if (!s?.url) continue;
		if (seen.has(s.url)) continue;
		seen.add(s.url);
		out.push(s);
	}
	return out;
}

/**
 * Render a master source list block for the writer's user prompt.
 */
export function renderMasterSourceList(sources: Source[]): string {
	if (sources.length === 0) return "";
	return (
		`# Master Source List (cite by title; final ## Sources section must list these)\n\n` +
		sources.map((s) => `- [${s.title}](${s.url})`).join("\n")
	);
}

/**
 * Standardised partial-run banner instruction. Strategies include this in
 * their writer user prompt when `isPartial`.
 */
export function partialRunBlock(budgetStopReason: string | undefined): string {
	return (
		`# Run Status\n\n` +
		`This is a PARTIAL run. Stop reason: \`${budgetStopReason ?? "unknown"}\`. ` +
		`Include the partial-run note at the top of the report.`
	);
}

/**
 * Cross-strategy hard rules every writer prompt should embed verbatim. Per
 * ADR-0006, each strategy owns its full prompt, but we share the rules block
 * to keep citation conventions aligned across reports.
 */
export const COMMON_WRITER_RULES = `## Hard Rules
- Base the report ONLY on the supplied Findings. Do NOT add facts that are not present in the Findings.
- Every factual claim MUST have an inline markdown citation: [Source Title](url).
- End the report with a \`## Sources\` section listing every cited source as a numbered markdown link.
- Structure the body with appropriate \`##\` and \`###\` headings tailored to the Brief.
- Be analytical, not merely descriptive — synthesize across findings, note consensus vs. disagreement, surface caveats.
- Where research was thin or unresolved, mark it explicitly: \`*[Insufficient data: ...]*\`.
- Keep tone neutral and factual.

## Partial-run convention
If the input notes that the run is partial (budget stop), include a brief note at the top: \`> ⚠️ This report is based on partial research; some gaps were not closed before the budget was reached. Unresolved gaps are listed at the end.\`

## Output format
Output ONLY the report as markdown. No preamble like "Here is the report:". Start with a top-level \`# <Title>\`.`;
