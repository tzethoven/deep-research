/**
 * Knowledge-gap renderer (ADR-0006).
 *
 * Reproduces the pre-seam display verbatim. Strategy-agnostic chrome is
 * rendered by `ui/render.ts`; this module returns just the strategy-specific
 * body parts.
 */

import { Container, Markdown } from "@mariozechner/pi-tui";
import { getMarkdownTheme } from "@mariozechner/pi-coding-agent";
import type { DeepResearchDetails, DeepResearchResult } from "../../types.js";
import {
	formatCost,
	formatDuration,
	shortenPath,
} from "../../ui/render-helpers.js";
import type { KnowledgeGapDetails, KnowledgeGapResult } from "./state.js";

function statusLine(d: KnowledgeGapDetails, theme: any): string {
	const parts: string[] = [];
	parts.push(theme.fg("muted", `iter ${d.iteration}/${d.maxIterations}`));
	parts.push(
		theme.fg(
			"muted",
			`gaps: ${d.gapsOpen}o ${d.gapsInProgress}r ${d.gapsClosed}c ${d.gapsAbandoned}a`,
		),
	);
	parts.push(
		theme.fg("muted", `subs: ${d.subResearchersUsed}/${d.maxSubResearchersTotal}`),
	);
	parts.push(theme.fg("muted", `${formatCost(d.accumulatedCostUSD)}/${formatCost(d.maxCostUSD)}`));
	parts.push(theme.fg("muted", `${formatDuration(d.wallClockSec)}/${d.maxWallClockMin}m`));
	return parts.join(theme.fg("dim", " · "));
}

/**
 * Body of the running view. Returned as a string so `ui/render.ts` can
 * concatenate the chrome line + body into a single Text node (v1 behaviour).
 */
export function renderKnowledgeGapRunning(
	details: DeepResearchDetails,
	theme: any,
): string {
	const d = details as KnowledgeGapDetails;
	let text = `  ${statusLine(d, theme)}`;
	if (d.activeSubResearchers.length > 0) {
		text += `\n  ${theme.fg("muted", "running:")}`;
		for (const s of d.activeSubResearchers.slice(0, 4)) {
			const q = s.question.length > 60 ? `${s.question.slice(0, 60)}...` : s.question;
			text += `\n    ${theme.fg("accent", s.id)} ${theme.fg("dim", q)}`;
		}
		if (d.activeSubResearchers.length > 4)
			text += `\n    ${theme.fg("muted", `... +${d.activeSubResearchers.length - 4} more`)}`;
	}
	if (d.runDir)
		text += `\n  ${theme.fg("dim", `→ ${shortenPath(d.runDir)}`)}`;
	return text;
}

export function knowledgeGapDoneSummary(result: DeepResearchResult): string {
	const r = result as KnowledgeGapResult;
	return (
		`${r.gapsClosed} closed · ` +
		`${r.gapsAbandoned} abandoned · ` +
		`${r.gapsOpenAtEnd} open · ` +
		`${r.subResearchersUsed} sub-researchers · ` +
		`${formatCost(r.totalCostUSD)} · ` +
		`${formatDuration(r.wallClockSec)}`
	);
}

export function renderKnowledgeGapDoneExpanded(
	result: DeepResearchResult,
	_theme: any,
): Container {
	const container = new Container();
	const reportText = result.report.length > 8000
		? result.report.slice(0, 8000) + "\n\n_... (report truncated in TUI; see report.md for full text)_"
		: result.report;
	container.addChild(new Markdown(reportText, 0, 0, getMarkdownTheme()));
	return container;
}
