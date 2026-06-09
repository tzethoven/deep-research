---
description: Run a fast, lower-budget deep-research session (3 iters, ~8 sub-researchers, $3, 5min)
---
Use the `deep_research` tool with `quick: true` to research the following topic on the quick preset.

Topic: $@

You may pass an optional `strategy` parameter to pick the Research Strategy: `knowledge-gap` (default), `tree-decomposition` (survey or comparison; decomposes the brief into independent sub-topics researched in parallel), or `hypothesis-driven` (verifies falsifiable claims via literature review — no experiments — and produces a verdict-shaped report; aborts cleanly if the brief has no falsifiable claims).

Once the tool returns, briefly summarise the headline findings, note that this was a quick (lower-budget) run, list any unresolved gaps, and point the user at the saved `report.md`.
