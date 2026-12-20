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
- Uses conservative defaults for brand new models: `context_length` from CommandCode and OpenCode's standard output limit.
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
| `refreshMinutes` | number or `false` | `60` | Minutes between refreshes. `0` or `false` disables periodic refresh; discovery still runs once at startup and on `/reload`. |

## Protocol mapping

CommandCode exposes which endpoints serve each model in `supported_endpoints`. The plugin picks the first matching rule:

| Endpoints include | OpenCode package | Wire protocol |
| --- | --- | --- |
| `/responses` | `@opencode/ai/providers/openai-compatible/responses` | OpenAI Responses |
| `/chat/completions` (no `/responses`) | `@opencode/ai/providers/openai-compatible` | OpenAI Chat Completions |
| `/messages` only | `@opencode/ai/providers/anthropic-compatible` | Anthropic Messages |

Models that support both Responses and Chat Completions are routed to Responses. Claude models (Messages only on CommandCode) use the Anthropic-compatible package.

A snapshot from 2026-12-20 contained 115 live models: 83 Responses, 20 Chat Completions, and 12 Messages-only. Counts change as CommandCode updates its catalog.

## Development

```sh
npm install
npm run typecheck
npm test
```

The repository includes tests for payload parsing, protocol priority, package selection, baseline metadata preservation, and skipped models.

## License

MIT — see [LICENSE](LICENSE).
