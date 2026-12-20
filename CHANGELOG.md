# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project uses [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-20

### Added

- Automatic reasoning-effort inference for new models that are missing from the OpenCode/CommandCode catalog:
  - First looks up the model across providers in `https://models.dev/api.json`, preferring canonical model owners and trusted upstream providers over generic gateways.
  - Falls back to versioned family rules (GPT-6, GLM-5, DeepSeek V4, Claude 5, Gemini 3.5+/4, Kimi K3, Muse) when no trusted models.dev entry exists.
  - Leaves models without reliable evidence without effort variants.
  - Builds protocol-specific variants (`reasoningEffort` for OpenAI-compatible Chat/Responses; adaptive thinking + `effort` for Anthropic Messages).
- `inferReasoning` plugin option (default `true`) to disable effort inference.
- `modelsDevRefreshHours` plugin option (default `6`; `0` loads models.dev once at startup) for the cross-provider metadata cache.
- Logging of every inferred effort assignment with its source (`models.dev:<provider>` or `family-rule:<id>`).
- Unit tests for models.dev parsing, provider selection, family rules, protocol-specific variants, and inventory integration.

### Changed

- `buildInventory` accepts `inferReasoning` and `reasoningIndex` options and returns a `reasoning` summary.

## [0.1.0] - 2026-12-20

### Added

- Initial release.
- Live discovery from `https://api.commandcode.ai/provider/v1/models`.
- Per-model protocol routing based on `supported_endpoints`:
  - `/responses` → OpenAI-compatible Responses package.
  - `/chat/completions` → OpenAI-compatible Chat Completions package.
  - `/messages` → Anthropic-compatible Messages package.
- Preservation of OpenCode catalog metadata for known models.
- Configurable periodic refresh (`refreshMinutes`, default `60`; `0` or `false` disables it).
- Graceful fallback to the last valid inventory or catalog baseline on fetch failure.
- Unit tests for payload parsing, mapping priority, and inventory construction.
