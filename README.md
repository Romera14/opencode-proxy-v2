# opencode-proxy-v2

[![CI](https://github.com/Romera14/opencode-proxy-v2/actions/workflows/ci.yml/badge.svg)](https://github.com/Romera14/opencode-proxy-v2/actions/workflows/ci.yml)
[![npm](https://img.shields.io/badge/npm-opencode--proxy--v2-cb3837?logo=npm)](https://www.npmjs.com/package/opencode-proxy-v2)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![OpenCode V2](https://img.shields.io/badge/OpenCode-v2.4%2B-000000)](https://opencode.ai)

Per-provider proxy configuration for **OpenCode V2**. Route different AI providers through different HTTP/HTTPS/SOCKS proxies, while other providers connect directly.

A fork/rewrite of [`Entropt/opencode-proxy`](https://github.com/Entropt/opencode-proxy) (itself a fork of [`Chongyao/opencode-proxy`](https://github.com/Chongyao/opencode-proxy)) for the OpenCode V2 plugin API. Tested with OpenCode `v2.4.6` locally and `v2.5.1` in CI.

```jsonc
// ~/.config/opencode/proxy.json
{
  "openai": "http://127.0.0.1:8118",
  "anthropic": "socks5://user:pass@proxy.example.com:1080",
  "google": "https://proxy.example.net:8443",
  "default": "socks5://127.0.0.1:1080",
}
```

Unlisted providers connect directly (unless `"default"`/`"*"` is set).

## Features

- Per-provider routing by OpenCode provider ID (`openai`, `anthropic`, `google`, custom providers, etc.)
- Works with any reachable HTTP/HTTPS/SOCKS proxy — local (`127.0.0.1`), LAN, or remote host:port
- Proxy transports: HTTP (`CONNECT`), HTTPS proxy, SOCKS5 (`socks5://` and `socks://` alias), SOCKS4
- Proxy authentication via `user:pass@` in the proxy URL
- Streaming-safe: SSE and chunked responses pass through untouched
- Optional fallback proxy via `"default"` or `"*"`
- Live config reload when `proxy.json` changes
- Zero runtime dependencies (Node built-ins only)
- Native OpenCode V2 plugin API (`Plugin.define` + `session.hook("model.request")`)

## Why a rewrite

The original V1 plugin does not work in OpenCode V2:

- V2 requires plugins to default-export `Plugin.define({ id, setup })` from `@opencode/plugin`. V1 plugins fail to load with
  `Plugin must export a default definition with an id and an effect or setup function`.
- Patching `globalThis.fetch` (and Bun's non-standard `fetch(..., { proxy })` option) no longer affects provider traffic in V2.

This plugin uses the V2 plugin API instead: it hooks `model.request` per provider, rewrites the provider `baseURL` to a local
reverse proxy bound to `127.0.0.1`, and that local proxy forwards the HTTP exchange to the real provider through the configured
upstream proxy. The `proxy.json` format is compatible with the original.

## Install

Requires OpenCode V2 (`>= 2.4.0`, tested on `2.4.6`).

### Local plugin directory (no build step, no npm required)

```bash
git clone https://github.com/Romera14/opencode-proxy-v2.git ~/opencode-proxy-v2
```

Point OpenCode at the absolute path in `~/.config/opencode/opencode.json(c)`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/Users/you/opencode-proxy-v2"],
}
```

OpenCode V2 loads the TypeScript entrypoint directly (it runs on Bun). The package declares
`peerDependencies: { "@opencode/plugin": ">=2.4.0" }`, which OpenCode provides at runtime; there are no runtime npm dependencies.

### As an npm package

```bash
npm install opencode-proxy-v2
```

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-proxy-v2"],
}
```

The package entrypoint is TypeScript (`./index.ts`), which OpenCode V2 loads natively.

### Verify installation

```bash
opencode plugin list
```

The output should include `opencode-proxy-v2`.

## Config

File: `~/.config/opencode/proxy.json` (or `$XDG_CONFIG_HOME/opencode/proxy.json`).

```json
{
  "debug": true,
  "openai": "http://127.0.0.1:8118",
  "anthropic": "socks5://user:pass@proxy.example.com:1080",
  "google": "https://proxy.example.net:8443",
  "default": "socks5://127.0.0.1:1080"
}
```

| Key              | Type      | Description                                                                 |
| ---------------- | --------- | --------------------------------------------------------------------------- |
| `debug`          | `boolean` | Enable debug logging of routing decisions in the OpenCode server log        |
| `<provider>`     | `string`  | Proxy URL for that OpenCode provider ID: `protocol://[user:pass@]host:port` |
| `default` or `*` | `string`  | Optional fallback proxy for providers not listed explicitly                 |

- Provider IDs are the same IDs used in `opencode.json(c)`: `openai`, `anthropic`, `google`, `google-vertex`, `openrouter`,
  `deepseek`, `groq`, `mistral`, `xai`, `github-copilot`, custom provider IDs, etc.
- Proxy URLs can point to any reachable proxy: local (`127.0.0.1`), LAN, or a remote host (`proxy.example.com:8080`). Only the plugin's internal reverse proxy is bound to `127.0.0.1`; the upstream proxy is not restricted to localhost.
- Supported proxy schemes: `http://`, `https://`, `socks5://` (alias `socks://`), `socks4://`.
- Authentication: `protocol://user:pass@host:port`. Percent-encode special characters (`@`, `:`, `/`) inside credentials.
- Invalid entries are logged and skipped; other providers keep working.
- The config file is watched and reloaded automatically.
- Removing a provider entry (or `default`) makes that provider connect directly.

## How it works

1. `setup(ctx)` starts a local HTTP/1.1 reverse proxy on `127.0.0.1:<ephemeral port>` (shared per process if OpenCode loads the plugin more than once).
2. A `ctx.session.hook("model.request", ...)` callback looks up the request's `providerID` in `proxy.json`. If a proxy is configured, it replaces `event.baseURL` with `http://127.0.0.1:<port>/<route-token>`.
3. The provider driver sends its request to the local proxy.
4. The local proxy opens a tunnel to the real provider through the configured upstream proxy (local or remote; HTTP `CONNECT`, HTTPS proxy, SOCKS5, or SOCKS4), wraps it in TLS for `https://` targets, and forwards the HTTP exchange verbatim — streaming SSE and chunked bodies pass through untouched.

TLS certificate verification is enabled and uses the system trust store plus `NODE_EXTRA_CA_CERTS` if set.

## Test

```bash
npm ci
npm test
```

`npm test` runs:

- **Unit tests** (`npm run test:unit`): config parsing, proxy URL parsing, provider lookup and fallback behavior.
- **End-to-end harness** (`npm run test:e2e`, or `bash test/run.sh`): local HTTPS mock LLM servers, a mock HTTP/HTTPS CONNECT proxy, a SOCKS5 proxy and a SOCKS4 proxy driven by the real `opencode` binary with isolated XDG directories.

Requires `python3`, `openssl`, and `opencode` in `PATH`.

Covered by the end-to-end harness (19 assertions across 6 scenarios):

- HTTP proxy without auth;
- per-provider routing: one provider through an HTTP proxy with auth, another through SOCKS5 with auth (asserts each tunnel only sees its own provider);
- direct connection for unconfigured providers;
- `default` fallback proxy;
- HTTPS proxy (TLS to the proxy itself);
- SOCKS4 proxy;
- chunked SSE streaming through the proxy.

CI runs formatting, typechecking, unit tests and the end-to-end harness on Ubuntu.

## Troubleshooting

- Check that OpenCode sees and loaded the plugin: `opencode plugin list` should list `opencode-proxy-v2` as `local` or the npm version.
- Check the server log (`~/.local/share/opencode/log/opencode.log`) for `loading plugin` and `failed to load plugin` entries.
- Enable `"debug": true` in `proxy.json`; routing decisions are logged as `[opencode-proxy] ...` (visible with `opencode run --standalone --print-logs`).
- Verify the proxy itself separately, e.g. `curl -x http://127.0.0.1:8118 https://api.openai.com/v1/models`.
- OpenCode V2 has native global proxy env vars (`HTTPS_PROXY` / `NO_PROXY`, see the OpenCode Network docs), but they are process-wide, not per-provider.

## Limitations

- Covers **model traffic** (session requests: primary, title, compaction, generate). Provider model-discovery/auth calls, MCP servers, websearch and tool-initiated `fetch` calls are not routed by this plugin.
- Providers whose `settings.transport` is `"websocket"` may not go through `model.request`/`baseURL` routing.
- Uses Node-compatible `node:net`/`node:tls`/`node:http` APIs inside the OpenCode Bun runtime; tested with OpenCode V2.4.6 and V2.5.1.
- The local reverse proxy binds to `127.0.0.1` only and has no authentication of its own. Any local process can connect to it.

## Security notes

- `proxy.json` may contain proxy credentials in plain text; restrict it with `chmod 600 ~/.config/opencode/proxy.json`.
- Redirecting a provider's `baseURL` to a local proxy is intentional behavior: do not configure untrusted proxy URLs.
- See [SECURITY.md](SECURITY.md) for reporting vulnerabilities and the full security model.

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Credits & license

MIT. See [LICENSE](LICENSE).

Based on [`Entropt/opencode-proxy`](https://github.com/Entropt/opencode-proxy), a fork of [`Chongyao/opencode-proxy`](https://github.com/Chongyao/opencode-proxy), also MIT-licensed. The original project's copyright/attribution is preserved; V2 support required rewriting the plugin implementation for the new plugin API and request-routing mechanism.
