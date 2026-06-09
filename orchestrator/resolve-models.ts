/**
 * Resolves which model each role (clarifier / brief / supervisor / sub-researcher / writer)
 * should use for a deep-research run.
 *
 * Priority (highest first):
 *   1. Tool params: `model` (strong roles) and `fastModel` (fast roles).
 *   2. Env vars:    PI_DEEP_RESEARCH_MODEL and PI_DEEP_RESEARCH_FAST_MODEL.
 *   3. ctx.model — whatever model the user has active in their current pi session.
 *      This is the normal path: the extension piggybacks on the credentials and
 *      provider the surrounding session already authenticated.
 *   4. DEFAULT_MODELS in types.ts — last-resort hardcoded Bedrock fallback,
 *      only reached when pi has no current model (e.g. some headless modes).
 *
 * The "fast" tier (clarifier + brief) falls back to the strong tier when no
 * fast override is set, so a user who only specifies one model gets that
 * model used uniformly.
 *
 * Format for the param/env override is `"provider/modelId"`. Provider is
 * required so we don't have to guess across registries.
 */

import type { Model } from "@mariozechner/pi-ai";
import { DEFAULT_MODELS } from "../types.js";

export interface ResolvedModels {
	clarifier: { provider: string; modelId: string };
	brief: { provider: string; modelId: string };
	supervisor: { provider: string; modelId: string };
	subResearcher: { provider: string; modelId: string };
	writer: { provider: string; modelId: string };
}

interface ResolveInput {
	/** Optional `"provider/modelId"` override for the strong tier (supervisor / sub-researcher / writer). */
	modelOverride?: string;
	/** Optional `"provider/modelId"` override for the fast tier (clarifier / brief). */
	fastModelOverride?: string;
	/** The model active in the surrounding pi session, if any. */
	sessionModel: Model<any> | undefined;
}

function parseModelString(s: string, source: string): { provider: string; modelId: string } {
	const idx = s.indexOf("/");
	if (idx <= 0 || idx === s.length - 1) {
		throw new Error(
			`${source} must be in "provider/modelId" form (e.g. "amazon-bedrock/eu.anthropic.claude-sonnet-4-5-20250929-v1:0"). Got: ${JSON.stringify(s)}`,
		);
	}
	return { provider: s.slice(0, idx), modelId: s.slice(idx + 1) };
}

function fromSession(m: Model<any>): { provider: string; modelId: string } {
	return { provider: m.provider, modelId: m.id };
}

export function resolveModels(input: ResolveInput): ResolvedModels {
	const envStrong = process.env.PI_DEEP_RESEARCH_MODEL?.trim();
	const envFast = process.env.PI_DEEP_RESEARCH_FAST_MODEL?.trim();

	const strong =
		(input.modelOverride && parseModelString(input.modelOverride, "`model` parameter")) ||
		(envStrong && parseModelString(envStrong, "PI_DEEP_RESEARCH_MODEL")) ||
		(input.sessionModel && fromSession(input.sessionModel)) ||
		DEFAULT_MODELS.supervisor;

	const fast =
		(input.fastModelOverride && parseModelString(input.fastModelOverride, "`fastModel` parameter")) ||
		(envFast && parseModelString(envFast, "PI_DEEP_RESEARCH_FAST_MODEL")) ||
		// Fall through to whatever the strong tier resolved to — a single-model
		// user shouldn't have to set two flags to get a working run.
		strong;

	return {
		clarifier: fast,
		brief: fast,
		supervisor: strong,
		subResearcher: strong,
		writer: strong,
	};
}
