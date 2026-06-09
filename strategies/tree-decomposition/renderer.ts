/**
 * Tree-decomposition renderer (Issue 2).
 *
 * Mirrors the running-string + done-summary + done-expanded split established
 * by knowledge-gap (deviation #1 in HANDOFF-strategies-implementation.md).
 *
 * Done-expanded view shows a forest tree (children grouped under parents)
 * followed by the report markdown.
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
	SubTopic,
	TreeDecompositionDetails,
	TreeDecompositionResult,
} from "./state.js";

function statusLine(d: TreeDecompositionDetails, theme: any): string {
	const parts: string[] = [];
	parts.push(theme.fg("muted", `iter ${d.iteration}/${d.maxIterations}`));
	parts.push(
		theme.fg(
			"muted",
			`topics: ${d.topicsOpen}o ${d.topicsInProgress}r ${d.topicsResearched}d ${d.topicsAbandoned}a`,
		),
	);
	parts.push(
		theme.fg("muted", `subs: ${d.subResearchersUsed}/${d.maxSubResearchersTotal}`),
	);
	parts.push(theme.fg("muted", `${formatCost(d.accumulatedCostUSD)}/${formatCost(d.maxCostUSD)}`));
	parts.push(theme.fg("muted", `${formatDuration(d.wallClockSec)}/${d.maxWallClockMin}m`));
	return parts.join(theme.fg("dim", " · "));
}

export function renderTreeDecompositionRunning(
	details: DeepResearchDetails,
	theme: any,
): string {
	const d = details as TreeDecompositionDetails;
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

export function treeDecompositionDoneSummary(result: DeepResearchResult): string {
	const r = result as TreeDecompositionResult;
	return (
		`${r.topicsResearched} researched · ` +
		`${r.topicsAbandoned} abandoned · ` +
		`${r.topicsOpenAtEnd} open · ` +
		`${r.subResearchersUsed} sub-researchers · ` +
		`${formatCost(r.totalCostUSD)} · ` +
		`${formatDuration(r.wallClockSec)}`
	);
}

interface ForestNode {
	topic: SubTopic;
	children: ForestNode[];
}

function buildForest(topics: SubTopic[]): ForestNode[] {
	const byId = new Map<string, ForestNode>();
	for (const t of topics) byId.set(t.id, { topic: t, children: [] });
	const roots: ForestNode[] = [];
	for (const t of topics) {
		const node = byId.get(t.id);
		if (!node) continue;
		if (t.parentTopicId && byId.has(t.parentTopicId)) {
			byId.get(t.parentTopicId)!.children.push(node);
		} else {
			roots.push(node);
		}
	}
	return roots;
}

function statusTag(t: SubTopic): string {
	if (t.status === "researched") return "[researched]";
	if (t.status === "abandoned") return "[abandoned]";
	if (t.status === "in-progress") return "[in-progress]";
	return "[open]";
}

function renderForestLines(
	roots: ForestNode[],
	theme: any,
): string[] {
	const lines: string[] = [];
	const truncQ = (q: string) => (q.length > 64 ? `${q.slice(0, 64)}...` : q);

	for (const root of roots) {
		const r = root.topic;
		const tag = statusTag(r);
		const tagColor =
			r.status === "researched"
				? "success"
				: r.status === "abandoned"
					? "muted"
					: "warning";
		lines.push(
			`${theme.fg("accent", r.id)} ${theme.fg(tagColor, tag)} ${theme.fg("dim", truncQ(r.question))}`,
		);
		const kids = root.children;
		for (let i = 0; i < kids.length; i++) {
			const last = i === kids.length - 1;
			const branch = last ? "└─" : "├─";
			const c = kids[i].topic;
			const ctag = statusTag(c);
			const ctagColor =
				c.status === "researched"
					? "success"
					: c.status === "abandoned"
						? "muted"
						: "warning";
			lines.push(
				`${theme.fg("dim", branch)} ${theme.fg("accent", c.id)} ${theme.fg(ctagColor, ctag)} ${theme.fg("dim", truncQ(c.question))} ${theme.fg("muted", "(follow-up)")}`,
			);
			// Tree-decomp deliberately produces shallow trees (parent + follow-ups);
			// we don't recurse further. If a follow-up has its own follow-up, it
			// will appear as a sibling in the same parent's children list (they're
			// re-parented to the original root above), keeping the tree readable.
		}
	}
	return lines;
}

export function renderTreeDecompositionDoneExpanded(
	result: DeepResearchResult,
	theme: any,
): Container {
	const r = result as TreeDecompositionResult;
	const container = new Container();

	const counters =
		`${r.topicsResearched} researched · ${r.topicsAbandoned} abandoned · ${r.topicsOpenAtEnd} open`;
	container.addChild(new Text(theme.fg("muted", `sub-topics: ${counters}`), 0, 0));

	const forest = renderForestForTopics(r.subTopics ?? [], theme);
	if (forest) {
		container.addChild(new Text(forest, 0, 0));
	}

	const reportText =
		r.report.length > 8000
			? r.report.slice(0, 8000) +
				"\n\n_... (report truncated in TUI; see report.md for full text)_"
			: r.report;
	container.addChild(new Markdown(reportText, 0, 0, getMarkdownTheme()));
	return container;
}

/**
 * Forest rendering helper exposed for the done-expanded view and for tests.
 */
export function renderForestForTopics(topics: SubTopic[], theme: any): string {
	if (topics.length === 0) return "";
	const roots = buildForest(topics);
	const lines = renderForestLines(roots, theme);
	return lines.join("\n");
}
