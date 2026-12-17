# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/).

## [3.0.0] — 2026-12-17

Initial release of the OpenCode V2 rewrite.

### Added

- Migrated to the OpenCode V2 plugin API (`Plugin.define` from `@opencode/plugin`).
- Per-provider proxying via `~/.config/opencode/proxy.json` with optional `default`/`*` fallback.
- HTTP CONNECT, HTTPS proxy, SOCKS5 (with and without user/pass auth) and SOCKS4 transports; no runtime npm dependencies.
- Streaming-safe local HTTP/1.1 reverse proxy (SSE and chunked responses pass through untouched).
- Live config file reload, debug logging, graceful cleanup, shared proxy server across duplicate plugin loads.
- End-to-end test harness with local HTTPS mock LLM servers, an HTTP/HTTPS CONNECT proxy, a SOCKS5 proxy and a SOCKS4 proxy.
- Unit tests for config parsing and provider lookup.
- TypeScript strict checking, Prettier formatting, GitHub Actions CI and release publish workflow.

### Changed

- Replaced the broken `globalThis.fetch` patch with `model.request` `baseURL` rewriting plus a local reverse proxy.

[3.0.0]: https://github.com/Romera14/opencode-proxy-v2/releases/tag/v3.0.0
