/**
 * Research Strategy registry (ADR-0006).
 *
 * Adding a strategy is a single import + a registry entry. The orchestrator
 * resolves strategies by name from this map and never branches on the name.
 */

import { hypothesisDrivenStrategy } from "./hypothesis-driven/index.js";
import { knowledgeGapStrategy } from "./knowledge-gap/index.js";
import { treeDecompositionStrategy } from "./tree-decomposition/index.js";
import type { Strategy, StrategyName } from "./types.js";

export const STRATEGIES: Record<StrategyName, Strategy<any, any>> = {
	"knowledge-gap": knowledgeGapStrategy,
	"tree-decomposition": treeDecompositionStrategy,
	"hypothesis-driven": hypothesisDrivenStrategy,
};

export const DEFAULT_STRATEGY: StrategyName = "knowledge-gap";

export function getStrategy(name: StrategyName): Strategy<any, any> {
	const s = STRATEGIES[name];
	if (!s) throw new Error(`Unknown strategy: ${name}`);
	return s;
}

export function isStrategyName(value: unknown): value is StrategyName {
	return (
		value === "knowledge-gap" ||
		value === "tree-decomposition" ||
		value === "hypothesis-driven"
	);
}

export type { Strategy, StrategyName, DispatchItem } from "./types.js";
