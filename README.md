# deep-research — pi extension

A pi coding-agent extension that turns a research query into a cited markdown report.

A TypeScript **Supervisor** drives an iterative research loop in the parent process — one structured LLM call per iteration, deterministic budget enforcement — while parallel **Sub-researcher** subprocesses do the actual web work (`web_search` + `web_fetch` + `submit_finding`). A one-shot **Writer** produces the final report.

Inspired by LangChain's Open Deep Research and OpenAI's Deep Research, adapted to pi idioms.

---

## The three research strategies

The shape of your question determines the strategy. Pick one with the `strategy` parameter (or use the interactive picker). The choice changes how the Supervisor decomposes the brief, what state it tracks, and what the final report looks like.

### 🧩 `knowledge-gap` — open-ended investigation *(default)*

**Use when:** "How does X work?" / "What's the state of Y?" / general explainers.

The Supervisor maintains a flat list of open **knowledge gaps**, dispatches sub-researchers in parallel to close them, and adds new gaps as findings reveal what's still missing. The Writer produces a synthesised **narrative report**.

State file: `gaps.json`.

```
deep_research { query: "How does WebAuthn passkey sync work end-to-end?" }
```

### 🌳 `tree-decomposition` — surveys & comparisons

**Use when:** "State of the art in W" / "Compare X vs Y vs Z" / anything with obvious parallel sub-topics.

On iteration 1 the Supervisor decomposes the brief into 3–8 independent **sub-topics**. On subsequent iterations it spawns follow-ups, abandons dead-ends, and signals done per branch. The Writer produces a **sectioned survey report**, one section per sub-topic.

State file: `subtopics.json`.

```
deep_research {
  query: "Compare WebGPU vs WebGL vs Vulkan for browser compute",
  strategy: "tree-decomposition"
}
```

### 🔬 `hypothesis-driven` — claim-checking

**Use when:** "Is claim Z true?" / "Does A cause B?" / any falsifiable assertion.

On iteration 1 the Supervisor bootstraps 2–6 **hypotheses**. On subsequent iterations it weighs evidence, updates each hypothesis's confidence + rationale, and spawns follow-up investigations tagged `confirm` / `falsify` / `explore`. Each hypothesis resolves as `supported`, `falsified`, or `abandoned`. The Writer produces a **verdict report** with weighed evidence per claim.

> Scope is **literature review only** — sub-researchers gather web evidence; they do not propose or run experiments. The strategy aborts cleanly with an actionable message if the brief has no falsifiable claims.

State files: `hypotheses.json` + `investigations.json`.

```
deep_research {
  query: "Is React Server Components actually faster than client-rendered React for typical e-commerce pages?",
  strategy: "hypothesis-driven"
}
```

---

## Install

Symlink (or copy) this directory into pi's extensions dir:

```bash
mkdir -p ~/.pi/agent/extensions
ln -sfn "$(pwd)" ~/.pi/agent/extensions/deep-research
```

Requires pi's built-in `web_search` and `web_fetch` extensions to be installed at `~/.pi/agent/extensions/web-search` and `~/.pi/agent/extensions/web-fetch` (the spawned Sub-researchers consume them).

## Usage

### As a tool

```
deep_research({ query: "How does X work end-to-end?" })
```

Parameters:

| Parameter | Type | Description |
|---|---|---|
| `query` | string, required | The research question or topic. |
| `strategy` | `"knowledge-gap"` \| `"tree-decomposition"` \| `"hypothesis-driven"` | Picks the Research Strategy. Defaults to `knowledge-gap`. Ignored on `resume` (read from `meta.json`). When run interactively without this parameter, an interactive picker is shown. |
| `model` | string | Override the strong-tier model (supervisor / sub-researcher / writer) as `"provider/modelId"`. See [Model selection](#model-selection). |
| `fastModel` | string | Override the fast-tier model (clarifier / brief generator) as `"provider/modelId"`. |
| `quick` | bool | Use the lower-budget preset (~3 iters, ~8 sub-researchers, $3, 5 min). |
| `resume` | string | Path to an existing run dir; skips Phase 1 and continues the loop. |
| `maxCostUSD` / `maxIterations` / `maxSubResearchers` | number | Per-run budget overrides. |
| `outputDir` | string | Defaults to `./deep-research`. |

### As slash commands

- `/deep-research <topic>` — standard preset.
- `/quick-research <topic>` — quick preset.

## Output

Each run writes a directory under `./deep-research/{timestamp}-{slug}/`:

```
brief.md           The Research Brief (the run's north star)
meta.json          Run metadata (models, budget, totals, stop reason, strategy)
<state files>      Strategy-owned state:
                     knowledge-gap     → gaps.json
                     tree-decomposition→ subtopics.json
                     hypothesis-driven → hypotheses.json + investigations.json
iteration-NN.json  Generic envelope per supervisor iteration (decision is opaque
                   strategy JSON; consult meta.json#strategy to interpret)
sources.json       Aggregated source list
report.md          Final report with inline citations + Sources section
                   (omitted when the run aborted)
```

Citations are inline `[Title](url)` links; the report ends with `## Sources`.

## Model selection

By default deep-research uses **whichever model is active in your current pi session** for every role (clarifier, brief, supervisor, sub-researcher, writer). It piggybacks on the credentials and provider that pi has already authenticated — if you're running pi with Bedrock, deep-research uses Bedrock; if you're on Anthropic-direct, it uses that. There's no preference list and no provider auto-detection.

The model used by each role is resolved in this order (highest priority first):

1. **Tool params** — `model` (strong tier: supervisor / sub-researcher / writer) and `fastModel` (fast tier: clarifier / brief).
2. **Env vars** — `PI_DEEP_RESEARCH_MODEL` and `PI_DEEP_RESEARCH_FAST_MODEL`.
3. **`ctx.model`** — the model active in the surrounding pi session. *This is the normal path.*
4. **Hardcoded fallback** — the Bedrock Sonnet/Haiku constants in `types.ts`. Only reached when pi has no current model (rare).

If only the strong tier is set, the fast tier inherits it — a single-model user doesn't have to set two flags.

Override format is `"provider/modelId"`, e.g.:

```
deep_research {
  query: "…",
  model: "anthropic/claude-sonnet-4-5-20250929",
  fastModel: "anthropic/claude-haiku-4-5-20251001"
}
```

Any provider registered in pi-ai's `ModelRegistry` works. Cost tracking continues to work as long as the model has pricing metadata registered; custom/unpriced models will report $0.

## Defaults

| Preset    | maxIterations | maxSubResearchersTotal | maxConcurrent | maxCostUSD | maxWallClock |
|-----------|---------------|------------------------|---------------|------------|--------------|
| standard  | 6             | 20                     | 4             | $20        | 15 min       |
| quick     | 3             | 8                      | 3             | $3         | 5 min        |

Models (override via the `model` / `fastModel` tool params, the `PI_DEEP_RESEARCH_MODEL` / `PI_DEEP_RESEARCH_FAST_MODEL` env vars, or fall through to whatever model is active in your pi session — see [Model selection](#model-selection)):

- Last-resort hardcoded fallback for clarifier + brief: `amazon-bedrock/eu.anthropic.claude-haiku-4-5-20251001-v1:0`
- Last-resort hardcoded fallback for supervisor + sub-researcher + writer: `amazon-bedrock/eu.anthropic.claude-sonnet-4-5-20250929-v1:0`

## Architecture

- **Sub-researcher** = spawned `pi` subprocess. Web tools only (`web_search` + `web_fetch`) plus `submit_finding`. Always a leaf.
- **Supervisor** = TS code, not an agent. One structured LLM call per iteration. Deterministic budget enforcement.
- **Writer** = one-shot final report (per ADR-0003 — no parallel section writers).
- **Strategy seam** = `knowledge-gap` / `tree-decomposition` / `hypothesis-driven` plug into a common `ResearchStrategy` interface (per ADR-0006); each owns its own state shape, prompts, and context-compression scheme.

See `CONTEXT.md` for canonical terminology, and `docs/adr/0001..0006-*.md` for design decisions:

- **ADR-0001** — Independent extension; no dependency on `subagent`. Spawn pattern adapted directly from it.
- **ADR-0002** — Supervisor is plain TS, not a spawned agent. Budgets are guaranteed, not aspirational.
- **ADR-0003** — One-shot writer; no parallel section authors.
- **ADR-0004** — All three strategies ship behind the strategy seam.
- **ADR-0005** — The knowledge-gap Supervisor sees a diff-style view of state (open gaps full + latest findings full + older closed gaps one-line). Other strategies define their own compression.
- **ADR-0006** — Concrete shape of the Research Strategy plug-in seam.

## Failure handling

- **Sub-researcher fails / doesn't call `submit_finding`** → the gap is marked `abandoned` with the exit-code reason. The Supervisor decides what to do next iteration.
- **Budget hit** → loop stops, partial flag is set, the Writer runs and produces a partial report listing unresolved gaps.
- **Supervisor LLM call fails** → loop stops with partial flag, Writer still runs over whatever's been collected.
- **Ctrl+C** → SIGTERM (then SIGKILL after 5 s) propagates to all spawned sub-researchers.
