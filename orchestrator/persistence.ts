/**
 * Run-directory layout and persistence helpers (strategy-agnostic).
 *
 * Layout:
 *   ./deep-research/{timestamp}-{slug}/
 *     ├── brief.md
 *     ├── meta.json
 *     ├── <strategy state files...>   (e.g. gaps.json, subtopics.json, hypotheses.json + investigations.json)
 *     ├── iteration-NN.json           (one per supervisor iteration; generic envelope)
 *     ├── sources.json
 *     └── report.md                   (written at the end, unless aborted)
 *
 * Per ADR-0006 the iteration artifact is a generic envelope with the
 * strategy's `decision` embedded as opaque JSON; readers consult
 * `meta.json#strategy` to interpret it.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { FindingSubmission, RunBudget, Source, StrategyName } from "../types.js";
import type { PersistenceFile } from "../strategies/types.js";

export function makeRunDir(query: string, outputDir: string): string {
	const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
	const slug = query
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 40) || "research";
	return path.resolve(outputDir, `${timestamp}-${slug}`);
}

export async function initRunDir(runDir: string): Promise<void> {
	await fs.mkdir(runDir, { recursive: true });
}

export async function saveBrief(runDir: string, brief: string): Promise<void> {
	await fs.writeFile(path.join(runDir, "brief.md"), brief, "utf-8");
}

export async function loadBrief(runDir: string): Promise<string> {
	return fs.readFile(path.join(runDir, "brief.md"), "utf-8");
}

/**
 * Persist all strategy state files declared by `strategy.persistence.files`.
 */
export async function saveStrategyState<TState>(
	runDir: string,
	files: Array<PersistenceFile<TState>>,
	state: TState,
): Promise<void> {
	for (const f of files) {
		const blob = f.save(state);
		await fs.writeFile(path.join(runDir, f.filename), JSON.stringify(blob, null, 2), "utf-8");
	}
}

/**
 * Load all strategy state files (for `--resume`). Files are folded into the
 * accumulating state in the order declared by `persistence.files`.
 */
export async function loadStrategyState<TState>(
	runDir: string,
	files: Array<PersistenceFile<TState>>,
	initial: TState,
): Promise<TState> {
	let state = initial;
	for (const f of files) {
		try {
			const data = await fs.readFile(path.join(runDir, f.filename), "utf-8");
			const raw = JSON.parse(data);
			state = f.load(raw, state);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw err;
		}
	}
	return state;
}

/**
 * Generic per-iteration artifact (ADR-0006). The `decision` field is the
 * strategy's supervisor decision, opaque to the orchestrator. `findings`
 * uses the renamed `id` field (was `gapId` in v1).
 */
export interface IterationArtifact {
	iteration: number;
	decision: unknown;
	dispatched: string[];
	findings: Array<{
		id: string;
		exitCode: number;
		submission: FindingSubmission | null;
		stderr?: string;
		usage?: unknown;
		stopReason?: string;
		errorMessage?: string;
	}>;
	supervisorCostUSD: number;
	subResearcherCostUSD: number;
}

export async function saveIterationArtifact(
	runDir: string,
	artifact: IterationArtifact,
): Promise<void> {
	const filename = `iteration-${String(artifact.iteration).padStart(2, "0")}.json`;
	await fs.writeFile(path.join(runDir, filename), JSON.stringify(artifact, null, 2), "utf-8");
}

export async function loadIterationArtifacts(runDir: string): Promise<IterationArtifact[]> {
	const entries = await fs.readdir(runDir);
	const out: IterationArtifact[] = [];
	for (const name of entries.sort()) {
		if (!/^iteration-\d+\.json$/.test(name)) continue;
		const data = await fs.readFile(path.join(runDir, name), "utf-8");
		out.push(JSON.parse(data) as IterationArtifact);
	}
	return out;
}

export async function saveReport(runDir: string, report: string): Promise<string> {
	const p = path.join(runDir, "report.md");
	await fs.writeFile(p, report, "utf-8");
	return p;
}

export async function saveSources(runDir: string, sources: Source[]): Promise<void> {
	await fs.writeFile(path.join(runDir, "sources.json"), JSON.stringify(sources, null, 2), "utf-8");
}

export interface RunMeta {
	runId: string;
	query: string;
	strategy: StrategyName;
	startedAt: string;
	finishedAt?: string;
	budget: RunBudget;
	models: Record<string, { provider: string; modelId: string }>;
	totalCostUSD?: number;
	iterations?: number;
	subResearchersUsed?: number;
	isPartial?: boolean;
	budgetStopReason?: string;
	doneReason?: string;
	aborted?: boolean;
	abortReason?: string;
}

export async function saveMeta(runDir: string, meta: RunMeta): Promise<void> {
	await fs.writeFile(path.join(runDir, "meta.json"), JSON.stringify(meta, null, 2), "utf-8");
}

export async function loadMeta(runDir: string): Promise<RunMeta> {
	const data = await fs.readFile(path.join(runDir, "meta.json"), "utf-8");
	return JSON.parse(data) as RunMeta;
}
