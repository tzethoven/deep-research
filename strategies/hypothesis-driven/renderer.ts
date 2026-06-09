/**
 * Hypothesis-driven renderer (Issue 3).
 *
 * Two-level summaries are the headline UI feature: hypotheses (long-lived
 * judgements) and investigations (units of work) get separate counts in
 * both the running view and the done summary. The done-expanded view shows
 * a hypothesis→investigations tree followed by the report markdown.
 */

import { Container, Markdown, Text } from "@mariozechner/pi-tui";
import { getMarkdownTheme } from "@mariozechner/pi-coding-agent";
import type { DeepResearchDetails, DeepResearchResult } from "../../types.js";
import {
	formatCost,
	formatDuration,
	shortenPath,
} from "../../ui/render-helpers.js";
import type {
	Hypothesis,
	HypothesisDrivenDetails,
	HypothesisDrivenResult,
	Investigation,
} from "./state.js";

function statusLine(d: HypothesisDrivenDetails, theme: any): string {
	const parts: string[] = [];
	parts.push(theme.fg("muted", `iter ${d.iteration}/${d.maxIterations}`));
	parts.push(
		theme.fg(
			"muted",
			`hyp: ${d.hypothesesActive}a ${d.hypothesesSupported}s ${d.hypothesesFalsified}f ${d.hypothesesAbandoned}d`,
		),
	);
	parts.push(
		theme.fg(
			"muted",
			`inv: ${d.investigationsOpen}o ${d.investigationsInProgress}r ${d.investigationsComplete}c ${d.investigationsAbandoned}a`,
		),
	);
	parts.push(
		theme.fg("muted", `subs: ${d.subResearchersUsed}/${d.maxSubResearchersTotal}`),
	);
	parts.push(theme.fg("muted", `${formatCost(d.accumulatedCostUSD)}/${formatCost(d.maxCostUSD)}`));
	parts.push(theme.fg("muted", `${formatDuration(d.wallClockSec)}/${d.maxWallClockMin}m`));
	return parts.join(theme.fg("dim", " · "));
}

export function renderHypothesisDrivenRunning(
	details: DeepResearchDetails,
	theme: any,
): string {
	const d = details as HypothesisDrivenDetails;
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

export function hypothesisDrivenDoneSummary(result: DeepResearchResult): string {
	const r = result as HypothesisDrivenResult;
	return (
		`${r.hypothesesSupported} supported · ` +
		`${r.hypothesesFalsified} falsified · ` +
		`${r.hypothesesAbandoned} abandoned · ` +
		`${r.investigationsComplete} investigations · ` +
		`${r.subResearchersUsed} sub-researchers · ` +
		`${formatCost(r.totalCostUSD)} · ` +
		`${formatDuration(r.wallClockSec)}`
	);
}

function hypothesisStatusTag(h: Hypothesis): { tag: string; color: string } {
	if (h.status === "supported") return { tag: `[supported, conf ${h.confidence.toFixed(2)}]`, color: "success" };
	if (h.status === "falsified") return { tag: `[falsified, conf ${h.confidence.toFixed(2)}]`, color: "warning" };
	if (h.status === "abandoned") return { tag: `[abandoned]`, color: "muted" };
	return { tag: `[active, conf ${h.confidence.toFixed(2)}]`, color: "warning" };
}

function investigationStatusTag(i: Investigation): { tag: string; color: string } {
	if (i.status === "complete") return { tag: `[complete, ${i.intent}]`, color: "success" };
	if (i.status === "abandoned") return { tag: `[abandoned, ${i.intent}]`, color: "muted" };
	if (i.status === "in-progress") return { tag: `[in-progress, ${i.intent}]`, color: "warning" };
	return { tag: `[open, ${i.intent}]`, color: "warning" };
}

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}...` : s);

export function renderHypothesesTree(
	hypotheses: Hypothesis[],
	investigations: Investigation[],
	theme: any,
): string {
	if (hypotheses.length === 0) return "";
	const invByHyp = new Map<string, Investigation[]>();
	for (const i of investigations) {
		const arr = invByHyp.get(i.hypothesisId) ?? [];
		arr.push(i);
		invByHyp.set(i.hypothesisId, arr);
	}

	const lines: string[] = [];
	for (const h of hypotheses) {
		const { tag, color } = hypothesisStatusTag(h);
		lines.push(
			`${theme.fg("accent", h.id)} ${theme.fg(color, tag)} ${theme.fg("dim", truncate(h.claim, 72))}`,
		);
		const kids = invByHyp.get(h.id) ?? [];
		for (let k = 0; k < kids.length; k++) {
			const last = k === kids.length - 1;
			const branch = last ? "└─" : "├─";
			const c = kids[k];
			const { tag: ctag, color: ccolor } = investigationStatusTag(c);
			lines.push(
				`${theme.fg("dim", branch)} ${theme.fg("accent", c.id)} ${theme.fg(ccolor, ctag)} ${theme.fg("dim", truncate(c.query, 64))}`,
			);
		}
	}
	return lines.join("\n");
}

export function renderHypothesisDrivenDoneExpanded(
	result: DeepResearchResult,
	theme: any,
): Container {
	const r = result as HypothesisDrivenResult;
	const container = new Container();

	const hypCounters =
		`${r.hypothesesSupported} supported · ${r.hypothesesFalsified} falsified · ` +
		`${r.hypothesesAbandoned} abandoned · ${r.hypothesesActiveAtEnd} active`;
	const invCounters =
		`${r.investigationsComplete} complete · ${r.investigationsAbandoned} abandoned · ${r.investigationsOpenAtEnd} open`;
	container.addChild(new Text(theme.fg("muted", `hypotheses: ${hypCounters}`), 0, 0));
	container.addChild(new Text(theme.fg("muted", `investigations: ${invCounters}`), 0, 0));

	const tree = renderHypothesesTree(r.hypotheses ?? [], r.investigations ?? [], theme);
	if (tree) container.addChild(new Text(tree, 0, 0));

	const reportText =
		r.report.length > 8000
			? r.report.slice(0, 8000) +
				"\n\n_... (report truncated in TUI; see report.md for full text)_"
			: r.report;
	container.addChild(new Markdown(reportText, 0, 0, getMarkdownTheme()));
	return container;
}
