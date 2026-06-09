/**
 * Phase 1: Scope.
 *
 * - Optional clarifier: structured LLM call returning 0–3 questions. Only
 *   surfaced to the user when an interactive UI is available.
 * - Brief generator: compresses raw query (+ clarifications) into a focused
 *   Research Brief (the run's north star).
 */

import type { Model } from "@mariozechner/pi-ai";
import { Type } from "typebox";
import { type CallOptions, callForStructuredOutput, callForText } from "./llm.js";

const CLARIFIER_SYSTEM_PROMPT = `You are a research clarifier.

Given a user's research query, decide whether clarifying questions are required before kicking off a deep-research run. Return your decision via the \`clarifier_decision\` tool.

Rules:
- If the query is already specific and actionable, return an empty list.
- If the query is ambiguous in a way that would significantly change research direction (audience, scope, time horizon, comparison axis, etc.), return up to 3 targeted questions.
- Never ask trivia or things you can reasonably infer (e.g., obvious definitions).
- Each question must be answerable in one sentence.`;

const ClarifierSchema = Type.Object({
	questions: Type.Array(Type.String(), {
		description: "0 to 3 clarifying questions. Empty array if none needed.",
		maxItems: 3,
	}),
});

export async function clarify(
	query: string,
	model: Model<any>,
	opts: CallOptions,
): Promise<{ questions: string[]; cost: number }> {
	const { value, cost } = await callForStructuredOutput(
		CLARIFIER_SYSTEM_PROMPT,
		`Research query:\n\n${query}\n\nReturn clarifying questions via the clarifier_decision tool.`,
		"clarifier_decision",
		"Return clarifying questions for the research query. 0–3 questions max.",
		ClarifierSchema,
		model,
		opts,
	);
	return { questions: value.questions.slice(0, 3), cost };
}

const BRIEF_SYSTEM_PROMPT = `You are a research scoping assistant. Your job is to compress a research query (and any user clarifications) into a focused Research Brief.

A good Research Brief:
- States clearly what needs to be researched (the core question or topic).
- Lists 2–4 specific aspects, sub-questions, or constraints the research must address.
- Names the intended output type (e.g., "comparative analysis", "technical explanation", "market survey", "evidence review").
- Is 100–300 words.
- Is a STATEMENT OF SCOPE, not a list of unknowns or open questions. Do not phrase items as questions.

Output ONLY the Research Brief as plain markdown. No preamble, no headings other than what the brief itself uses.`;

export async function generateBrief(
	query: string,
	clarifications: Array<{ question: string; answer: string }>,
	model: Model<any>,
	opts: CallOptions,
): Promise<{ brief: string; cost: number }> {
	const clarificationBlock = clarifications.length
		? `\n\n## Clarifications\n\n` +
			clarifications.map((c) => `**Q:** ${c.question}\n**A:** ${c.answer}`).join("\n\n")
		: "";

	const userPrompt =
		`Compress this research query into a Research Brief.\n\n` +
		`## Original Query\n\n${query}` +
		clarificationBlock;

	const { text, cost } = await callForText(BRIEF_SYSTEM_PROMPT, userPrompt, model, opts);
	return { brief: text.trim(), cost };
}
