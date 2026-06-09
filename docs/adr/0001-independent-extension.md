# Independent extension; no dependency on the subagent extension

The deep-research extension owns its own pi-subprocess spawning logic and its own internal agents (sub-researcher prompts), rather than depending on or reusing the `subagent` extension.

## Considered Options

- **Hard dependency on `subagent`**: invoke the `subagent` tool from inside `deep-research`. Rejected — pi extensions don't have a clean API for cross-extension tool calls, and we'd lose typed control over spawn arguments and structured output contracts.
- **Shared spawn-helper library imported by both extensions**: cleaner long-term but couples release cycles and adds packaging surface that doesn't yet exist in the pi ecosystem.
- **Independent (chosen)**: copy/adapt the well-tested spawn pattern from `subagent` into this extension. Some duplication, accepted as the cost of independence.

## Consequences

- Users can install `deep-research` without `subagent`.
- `Sub-researcher` prompts live inside the extension directory and never appear in the user's general subagent menu — they are private implementation details, not user-customizable agents.
- The spawn machinery in the two extensions will drift over time. Extracting a shared helper is a future option once a third extension wants the same pattern.
