/**
 * UI rendering for the deep_research tool (ADR-0006).
 *
 * This file owns the strategy-agnostic chrome — icon, tool title, phase prefix,
 * cost/time/runDir metadata, partial banner, summary line — and dispatches the
 * strategy-specific body (counts, per-unit lists, expanded report) to
 * `strategies/{name}/renderer.ts` based on `details.kind` / `result.kind`.
 */

import { Container, Spacer, Text } from "@mariozechner/pi-tui";
import { getStrategy, isStrategyName } from "../strategies/index.js";
import type { DeepResearchDetails } from "../types.js";
import { formatCost, formatDuration, shortenPath } from "./render-helpers.js";

export function renderCall(args: any, theme: any): Text {
	const query = (args?.query as string | undefined) ?? "...";
	const preview = query.length > 70 ? `${query.slice(0, 70)}...` : query;
	const quick = args?.quick ? " (quick)" : "";
	const resume = args?.resume ? ` resume=${shortenPath(args.resume)}` : "";
	const strategy = args?.strategy ? ` strategy=${args.strategy}` : "";
	const text =
		theme.fg("toolTitle", theme.bold("deep_research")) +
		theme.fg("muted", quick) +
		theme.fg("muted", strategy) +
		"\n  " +
		theme.fg("dim", `"${preview}"`) +
		(resume ? "\n  " + theme.fg("muted", resume) : "");
	return new Text(text, 0, 0);
}

function doneSummary(result: any): string {
	if (result?.kind && isStrategyName(result.kind)) {
		return getStrategy(result.kind).doneSummary(result);
	}
	return `${formatCost(result?.totalCostUSD ?? 0)} · ${formatDuration(result?.wallClockSec ?? 0)}`;
}

export function renderResult(
	result: any,
	options: { expanded: boolean },
	theme: any,
): any {
	const details = result?.details as DeepResearchDetails | undefined;
	if (!details) {
		const text = result?.content?.[0];
		return new Text(text?.type === "text" ? text.text : "(no output)", 0, 0);
	}

	const expanded = options?.expanded ?? false;
	const finalResult = details.result;
	const isPartial = finalResult?.isPartial ?? false;
	const aborted = details.phase === "aborted" || finalResult?.aborted;

	let icon: string;
	const title = theme.fg("toolTitle", theme.bold("deep_research"));
	if (details.phase === "error") {
		icon = theme.fg("error", "✗");
	} else if (aborted) {
		icon = theme.fg("error", "✗");
	} else if (details.phase === "done") {
		icon = isPartial ? theme.fg("warning", "⚠") : theme.fg("success", "✓");
	} else {
		icon = theme.fg("warning", "⏳");
	}

	// === Collapsed-while-running view ===
	if (details.phase !== "done" && details.phase !== "error" && details.phase !== "aborted") {
		let text = `${icon} ${title} ${theme.fg("accent", details.phase)}`;
		const strategy = isStrategyName(details.kind) ? getStrategy(details.kind) : null;
		const body = strategy?.renderRunning(details, theme);
		if (body) text += `\n${body}`;
		return new Text(text, 0, 0);
	}

	if (details.phase === "error") {
		const text =
			`${icon} ${title} ${theme.fg("error", "error")}\n` +
			`  ${theme.fg("error", details.errorMessage ?? "(unknown error)")}` +
			(details.runDir ? `\n  ${theme.fg("dim", `→ ${shortenPath(details.runDir)}`)}` : "");
		return new Text(text, 0, 0);
	}

	if (details.phase === "aborted") {
		const text =
			`${icon} ${title} ${theme.fg("error", "aborted")}\n` +
			`  ${theme.fg("warning", details.abortReason ?? "(no abort reason)")}` +
			(details.runDir ? `\n  ${theme.fg("dim", `→ ${shortenPath(details.runDir)}`)}` : "");
		return new Text(text, 0, 0);
	}

	// === Done view ===
	if (!finalResult) {
		return new Text(`${icon} ${title} done (no result details)`, 0, 0);
	}

	const partialPrefix = isPartial
		? theme.fg("warning", `partial (${finalResult.budgetStopReason ?? "?"}) `)
		: "";
	const summary = doneSummary(finalResult);

	if (!expanded) {
		const lines: string[] = [];
		lines.push(`${icon} ${title} ${partialPrefix}${theme.fg("accent", summary)}`);
		lines.push(`  ${theme.fg("muted", "report:")} ${theme.fg("accent", shortenPath(finalResult.reportPath))}`);
		if (finalResult.doneReason)
			lines.push(`  ${theme.fg("dim", `done: ${finalResult.doneReason}`)}`);
		lines.push(`  ${theme.fg("muted", "(Ctrl+O to expand)")}`);
		return new Text(lines.join("\n"), 0, 0);
	}

	const container = new Container();
	container.addChild(
		new Text(`${icon} ${title} ${partialPrefix}${theme.fg("accent", summary)}`, 0, 0),
	);
	if (finalResult.doneReason)
		container.addChild(new Text(theme.fg("dim", `done: ${finalResult.doneReason}`), 0, 0));
	container.addChild(
		new Text(theme.fg("muted", `report: ${shortenPath(finalResult.reportPath)}`), 0, 0),
	);
	container.addChild(
		new Text(theme.fg("muted", `runDir: ${shortenPath(finalResult.runDir)}`), 0, 0),
	);
	container.addChild(new Spacer(1));
	container.addChild(new Text(theme.fg("muted", "─── Report ───"), 0, 0));

	const strategy = isStrategyName(finalResult.kind) ? getStrategy(finalResult.kind) : null;
	const body = strategy?.renderDoneExpanded(finalResult, theme);
	if (body) container.addChild(body as any);

	return container;
}
