/**
 * Sub-researcher user-message builder for the hypothesis-driven strategy
 * (Issue 3).
 *
 * The Sub-researcher SYSTEM prompt is universal (`subresearcher/prompt.ts`)
 * — it tells the agent its role, the brief, and the `submit_finding`
 * contract. The strategy-specific framing lives HERE, in the user message.
 *
 * Three flavours keyed off `intent`:
 *   - "confirm"  → look for evidence supporting the claim
 *   - "falsify"  → Popperian: try hard to refute the claim
 *   - "explore"  → gather both sides
 *
 * Plus a structured-prose format requirement: VERDICT / EVIDENCE FOR /
 * EVIDENCE AGAINST / CONFIDENCE. The supervisor and writer consume this as
 * prose — it is NOT programmatically parsed.
 */

import type { InvestigationIntent } from "./state.js";

const FORMAT_INSTRUCTIONS = `## Required finding format

Submit your \`finding\` as markdown with EXACTLY these four sections in this order:

\`\`\`
## Verdict
{One sentence: "supports the claim", "contradicts the claim", or "inconclusive", with a brief confidence assessment.}

## Evidence For
- {Concrete fact or finding} [Source N]
- ...
(If genuinely none, write "None found." — don't pad.)

## Evidence Against
- {Concrete fact or finding} [Source N]
- ...
(If genuinely none, write "None found.")

## Confidence
{Brief reasoning: how strong is the body of evidence? what would change your mind? what's missing?}
\`\`\`

The \`sources\` array on \`submit_finding\` must contain every source you cite by [Source N] above; the source list is the canonical citation record (no need to re-list URLs in the prose).`;

export function buildInvestigationUserMessage(
	investigationId: string,
	hypothesisId: string,
	claim: string,
	intent: InvestigationIntent,
	query: string,
): string {
	let intentFraming: string;
	switch (intent) {
		case "confirm":
			intentFraming =
				`Search for evidence that **supports** the following claim. Be rigorous about source quality — prefer primary sources, peer-reviewed work, official documentation, and reputable industry references over blogs and SEO content.`;
			break;
		case "falsify":
			intentFraming =
				`Search for evidence that **contradicts** the following claim. Apply Popperian rigor: try hard to falsify the claim before concluding it stands. A claim that survives a serious falsification attempt is much more credible than one that survives a confirmation-only search.`;
			break;
		case "explore":
			intentFraming =
				`Gather evidence on **both sides** of the following claim. Aim for balance: don't stop after finding only confirming or only contradicting material.`;
			break;
	}

	return (
		`Task: investigation '${investigationId}' (probing hypothesis '${hypothesisId}', intent='${intent}').\n\n` +
		`## Claim under investigation\n\n${claim}\n\n` +
		`## Investigation focus\n\n${query}\n\n` +
		`## How to approach this\n\n${intentFraming}\n\n` +
		FORMAT_INSTRUCTIONS
	);
}
