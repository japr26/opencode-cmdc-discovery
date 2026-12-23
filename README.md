# opencode-cmdc-discovery

OpenCode 2 plugin that discovers the live model catalog from [Command Code](https://commandcode.ai) and assigns each model to the correct OpenCode runtime package automatically.

It removes the need to maintain a manual `models` list in `opencode.json` and splits models between protocols based on CommandCode's `supported_endpoints`.

## What it does

- Fetches `https://api.commandcode.ai/provider/v1/models` on startup and every 60 minutes by default.
- Registers every live model under the `commandcode` provider.
- Chooses exactly one runtime package per model, with this priority:
  1. `/responses` → `@opencode/ai/providers/openai-compatible/responses`
  2. `/chat/completions` → `@opencode/ai/providers/openai-compatible`
  3. `/messages` → `@opencode/ai/providers/anthropic-compatible`
- Preserves OpenCode catalog metadata (limits, costs, capabilities, variants) for models already known to models.dev.
- Enriches model capabilities (input/output modalities, tools) from trusted upstream providers in models.dev, correcting stale gateway entries (for example `deepseek/deepseek-v4-flash`, whose CommandCode catalog entry omitted `image` input).
- Infers reasoning-effort variants for new models using cross-provider models.dev metadata first and versioned family rules second.
- Uses conservative defaults for brand new models: `context_length` from CommandCode and OpenCode's standard output limit; models without reliable effort evidence get no variants.
- Keeps the last valid inventory, or the catalog baseline, if a refresh fails.
- Sends OpenCode's session header as usual; CommandCode accepts `x-session-id` from OpenCode.

## Requirements

- OpenCode 2.6.6 or newer (uses the V2 server plugin API).
- CommandCode connected in OpenCode (`/connect` → CommandCode, or `CMD_API_KEY` in the server environment).
- Node.js 20+ for local development and tests.

## Install

Clone this repository and install its dependency:

```sh
git clone https://github.com/japr26/opencode-cmdc-discovery.git
cd opencode-cmdc-discovery
npm install
```

Then configure OpenCode in `~/.config/opencode/opencode.json(c)` using native V2 fields for the provider and plugin path:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "providers": {
    "commandcode": {
      "name": "CommandCode",
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": {
        "baseURL": "https://api.commandcode.ai/provider/v1"
      }
    }
  },
  "plugins": [
    {
      "package": "C:\\path\\to\\opencode-cmdc-discovery",
      "options": {
        "refreshMinutes": 60
      }
    }
  ]
}
```

- Do **not** add a `models` map for `commandcode`; the plugin provides the full inventory.
- Keep any existing `provider` entries for other providers untouched.
- The plugin path can be absolute (as above) or relative to the config/project.

OpenCode reloads configuration and plugins automatically; `/reload` forces a full reload.

## Options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `refreshMinutes` | number or `false` | `60` | Minutes between CommandCode catalog refreshes. `0` or `false` disables periodic refresh; discovery still runs once at startup and on `/reload`. |
| `inferReasoning` | boolean | `true` | Enables effort inference for new models missing from the OpenCode catalog. When `false`, models without catalog metadata get no effort variants. |
| `inferCapabilities` | boolean | `true` | Merges input/output modalities and tool support from trusted upstream providers in `models.dev` into every model, correcting stale catalog entries. When `false`, catalog capabilities are preserved unchanged. |
| `modelsDevRefreshHours` | number or `false` | `6` | Hours between refreshes of the cross-provider `models.dev/api.json` reasoning cache. `0` or `false` loads it once at startup; family rules remain available if it cannot be loaded. |

## Protocol mapping

CommandCode exposes which endpoints serve each model in `supported_endpoints`. The plugin picks the first matching rule:

| Endpoints include | OpenCode package | Wire protocol |
| --- | --- | --- |
| `/responses` | `@opencode/ai/providers/openai-compatible/responses` | OpenAI Responses |
| `/chat/completions` (no `/responses`) | `@opencode/ai/providers/openai-compatible` | OpenAI Chat Completions |
| `/messages` only | `@opencode/ai/providers/anthropic-compatible` | Anthropic Messages |

Models that support both Responses and Chat Completions are routed to Responses. Claude models (Messages only on CommandCode) use the Anthropic-compatible package.

A snapshot from 2026-12-20 contained 115 live models: 83 Responses, 20 Chat Completions, and 12 Messages-only. Counts change as CommandCode updates its catalog.

## Effort inference

For models already present in the OpenCode catalog, the plugin preserves the catalog's `variants` unchanged. For **new** models missing from the catalog, the plugin determines reasoning-effort levels in layers:

1. **Cross-provider models.dev lookup** — downloads `https://models.dev/api.json` at startup and refreshes it every 6 hours by default. It matches the model ID or `canonical_model_id` across providers and prefers the canonical model owner or a trusted upstream provider (`openai`, `anthropic`, `google`, `deepseek`, `alibaba`, etc.) over generic gateways. Untrusted gateway entries are ignored.
2. **Versioned family rules** — if no trusted models.dev entry has effort options, a small table in `src/reasoning.ts` supplies conservative ladders for established families:
   - `gpt-6*` → `low, medium, high, xhigh, max`
   - `glm-5*` → `low, high, max`
   - `deepseek-v4*` → `low, high, max`
   - `claude-*-5*` (Messages) → `low, medium, high, xhigh, max`
   - `gemini-3.5+/4/helium/carbon/neon/argon` → `low, medium, high`
   - `kimi-k3*` → `low, high, max`
   - `muse-*` → `low, medium, high, xhigh, max`
3. **Conservative fallback** — models with no trusted models.dev entry and no matching family rule receive no effort variants, so unsupported parameters are not offered.

Variant settings are protocol-specific:

- OpenAI-compatible Chat Completions and Responses → `{ "reasoningEffort": "<level>" }`
- Anthropic-compatible Messages → `{ "thinking": { "type": "adaptive", "display": "summarized" }, "effort": "<level>" }`

Each inferred assignment is logged with its source, e.g. `gpt-6.3-astra [low/medium/high/xhigh/max] (models.dev:openai)`, making it easy to audit. Set `inferReasoning: false` to disable all inference.

## Development

```sh
npm install
npm run typecheck
npm test
```

The repository includes tests for payload parsing, protocol priority, package selection, baseline metadata preservation, skipped models, reasoning-effort inference (models.dev parsing, trusted-provider selection, family rules, protocol-specific variants, and catalog preservation), and capability enrichment.

## License

MIT — see [LICENSE](LICENSE).
