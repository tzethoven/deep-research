---
description: Run a full deep-research session and produce a cited markdown report
---
Use the `deep_research` tool to research the following topic. Use the standard budget (default).

Topic: $@

You may pass an optional `strategy` parameter to pick the Research Strategy:
- `knowledge-gap` (default): open-ended research that decomposes into a flat list of sub-questions and produces a synthesised narrative report.
- `tree-decomposition`: hierarchical sub-topic survey. Best fit for surveys and explicit comparisons ("Compare X vs Y vs Z", "State of the art in W"). Decomposes the brief into independent sub-topics researched in parallel and produces a sectioned-survey report.
- `hypothesis-driven`: literature review of falsifiable claims, producing verdicts with weighed evidence. Best fit for claim-checking briefs ("Is claim Z true?", "Does A cause B?"). Sub-researchers gather web evidence — they do NOT propose or run experiments. If the brief contains no falsifiable claims, the run aborts cleanly with an actionable suggestion.

Once the tool returns, briefly summarise what was researched, the headline findings, any unresolved gaps, and the path to the saved `report.md`. Do not paraphrase the entire report — just point the user at it.
