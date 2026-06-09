# deep-research — pi extension

A pi coding-agent extension that turns a research query into a cited markdown report. It runs an iterative **knowledge-gap** research loop with parallel **Sub-researcher** subprocesses doing the actual web work, while a TypeScript **Supervisor** in the parent process drives the loop with one structured LLM call per iteration.

Inspired by LangChain's Open Deep Research and OpenAI's Deep Research, adapted to pi idioms:

- **Sub-researcher** = spawned `pi` subprocess. Web tools only (`web_search` + `web_fetch`) plus `submit_finding`. Always a leaf.
- **Supervisor** = TS code, not an agent. One structured LLM call per iteration. Deterministic budget enforcement.
- **Writer** = one-shot final report (per ADR-0003 — no parallel section writers).

See `/workspace/CONTEXT.md` for canonical terminology, and `/workspace/docs/adr/0001..0005-*.md` for the recorded design decisions.

## Install

Symlink (or copy) this directory into pi's extensions dir:

```bash
mkdir -p ~/.pi/agent/extensions/deep-research
ln -sf "$(pwd)/index.ts" ~/.pi/agent/extensions/deep-research/index.ts
ln -sf "$(pwd)/types.ts" ~/.pi/agent/extensions/deep-research/types.ts
# … or just symlink the whole directory entry:
# ln -sfn "$(pwd)" ~/.pi/agent/extensions/deep-research
```

The extension also requires pi's built-in `web_search` and `web_fetch` extensions to be installed at `~/.pi/agent/extensions/web-search` and `~/.pi/agent/extensions/web-fetch` (the spawned Sub-researchers consume them).

## Usage

### As a tool

```
deep_research({ query: "How does X work end-to-end?" })
```

Parameters:

- `query` (string, required) — the research question or topic.
- `quick` (bool) — use the lower-budget preset (~3 iters, ~8 sub-researchers, $3, 5 min).
- `resume` (string) — path to an existing run dir; skips Phase 1 and continues the loop.
- `strategy` (`"knowledge-gap"` | `"tree-decomposition"` | `"hypothesis-driven"`) — picks the Research Strategy. Defaults to `knowledge-gap`. Ignored on `--resume` (read from `meta.json`). When run interactively without this parameter, an interactive picker is shown.
- `maxCostUSD` / `maxIterations` / `maxSubResearchers` — per-run budget overrides.
- `outputDir` — defaults to `./deep-research`.

### Strategies

- **knowledge-gap** (default, shipping): open-ended research that decomposes into a flat list of sub-questions; produces a synthesised narrative report. Best fit for "how does X work" / "what's the state of Y" briefs.
- **tree-decomposition** (shipping): hierarchical sub-topic decomposition into a sectioned survey report. Best fit for surveys ("State of the art in W") and explicit head-to-head comparisons ("Compare X vs Y vs Z"). The supervisor decomposes the brief into 3–8 independent sub-topics on iteration 1, then on subsequent iterations spawns follow-ups, abandons dead-ends, and signals done. Persists `subtopics.json`. Example: `deep_research { query: "Compare WebGPU vs WebGL vs Vulkan for browser compute", strategy: "tree-decomposition" }`.
- **hypothesis-driven** (shipping): literature review of falsifiable claims, producing verdicts with weighed evidence. Best fit for claim-checking briefs ("Is claim Z true?", "Does A cause B?"). The supervisor bootstraps 2–6 hypotheses on iteration 1, then on subsequent iterations weighs evidence, updates per-hypothesis confidence + rationale, spawns follow-up investigations (with `confirm` / `falsify` / `explore` intent), and resolves each hypothesis as `supported`, `falsified`, or `abandoned`. **Scope is literature-review only — sub-researchers gather web evidence; they do not propose or run experiments.** Persists `hypotheses.json` + `investigations.json`. Aborts cleanly with an actionable message if the brief has no falsifiable claims (e.g. pure "How does X work?" briefs). Example: `deep_research { query: "Is React Server Components actually faster than client-rendered React for typical e-commerce pages?", strategy: "hypothesis-driven" }`.

### As slash commands

- `/deep-research <topic>` — standard preset.
- `/quick-research <topic>` — quick preset.

## Output

Each run writes a directory under `./deep-research/{timestamp}-{slug}/`:

```
brief.md           The Research Brief (the run's north star)
meta.json          Run metadata (models, budget, totals, stop reason, strategy)
<state files>      Strategy-owned state (knowledge-gap → gaps.json;
                   tree-decomposition → subtopics.json;
                   hypothesis-driven → hypotheses.json + investigations.json)
iteration-NN.json  Generic envelope per supervisor iteration (decision is opaque
                   strategy JSON; consult meta.json#strategy to interpret)
sources.json       Aggregated source list
report.md          Final report with inline citations + Sources section
                   (omitted when the run aborted)
```

Citations are inline `[Title](url)` links; the report ends with `## Sources`.

## Defaults

| Preset    | maxIterations | maxSubResearchersTotal | maxConcurrent | maxCostUSD | maxWallClock |
|-----------|---------------|------------------------|---------------|------------|--------------|
| standard  | 6             | 20                     | 4             | $20        | 15 min       |
| quick     | 3             | 8                      | 3             | $3         | 5 min        |

Models (override via the extension's `DEFAULT_MODELS` constant in `types.ts` if needed):

- Clarifier + Brief generator: `amazon-bedrock/eu.anthropic.claude-haiku-4-5-20251001-v1:0`
- Supervisor + Sub-researcher + Writer: `amazon-bedrock/eu.anthropic.claude-sonnet-4-5-20250929-v1:0`

## Design

- **ADR-0001** — independent extension; no dependency on the `subagent` extension. The spawn pattern is adapted directly from `subagent`.
- **ADR-0002** — Supervisor is plain TS, not a spawned agent. Budgets are guaranteed, not aspirational.
- **ADR-0003** — One-shot writer; no parallel section authors.
- **ADR-0004** — All three strategies (knowledge-gap, tree-decomposition, hypothesis-driven) ship behind the strategy seam.
- **ADR-0005** — The knowledge-gap Supervisor sees a diff-style view of state: open gaps full + latest findings full + older closed gaps as one-line summaries. Other strategies implement their own context compression schemes appropriate to their state shapes.
- **ADR-0006** — Concrete shape of the Research Strategy plug-in seam.

## Failure handling

- **Sub-researcher fails / doesn't call `submit_finding`** → the gap is marked `abandoned` with the exit-code reason. The supervisor decides what to do next iteration.
- **Budget hit** → loop stops, partial flag is set, the writer is run and produces a partial report listing unresolved gaps.
- **Supervisor LLM call fails** → loop stops with partial flag, writer still runs over whatever's been collected.
- **Ctrl+C** → SIGTERM (then SIGKILL after 5s) propagates to all spawned sub-researchers.

## Status

Issues 1, 2, and 3 landed: the Research Strategy plug-in seam is real, and all three strategies (`knowledge-gap`, `tree-decomposition`, `hypothesis-driven`) are fully implemented. The hypothesis-driven strategy is also the first real caller of the seam's abort path — briefs with no falsifiable claims abort cleanly with an actionable message and produce no `report.md`.
