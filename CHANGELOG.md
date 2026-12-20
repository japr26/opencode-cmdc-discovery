# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project uses [Semantic Versioning](https://semver.org/).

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
