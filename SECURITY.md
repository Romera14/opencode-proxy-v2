# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 3.x     | Yes       |

## Reporting a vulnerability

Please **do not** open a public issue for security vulnerabilities. Report them privately using GitHub's vulnerability reporting:

https://github.com/Romera14/opencode-proxy-v2/security/advisories/new

Include:

- a description of the issue and its impact;
- steps to reproduce or a proof of concept;
- affected plugin and OpenCode versions;
- any suggested fix.

You can expect an acknowledgement within a few days. This is a volunteer-maintained project, so response times may vary. Please redact any credentials or other secrets from reports.

## Security model

- The plugin starts a local HTTP/1.1 reverse proxy bound to `127.0.0.1` on an ephemeral port. It has no authentication of its own; like any loopback service, it is reachable by other processes running on the same machine. It only forwards requests registered through the `model.request` hook.
- The plugin does not send data anywhere except the provider endpoint configured in OpenCode, via the proxy configured for that provider in `proxy.json`. It has no telemetry.
- Upstream proxies configured in `proxy.json` can be on any reachable host (`127.0.0.1`, LAN, or remote); only the plugin's internal reverse proxy is restricted to `127.0.0.1`.
- `proxy.json` may contain proxy credentials in plain text. Restrict it with `chmod 600 ~/.config/opencode/proxy.json`.
- Redirecting a provider's `baseURL` to the local proxy is intentional behavior. Only configure upstream proxies you trust.
- TLS certificate verification is enabled for connections to providers (system trust store plus `NODE_EXTRA_CA_CERTS` when set).
- Debug logging (`"debug": true`) logs provider IDs, base URLs, HTTP methods/paths, and proxy endpoints. It does not log request headers, request bodies, or proxy credentials.
