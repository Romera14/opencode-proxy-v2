# Contributing

Thanks for your interest in improving `opencode-proxy-v2`! Contributions of all kinds are welcome: bug reports, fixes, documentation, and new features.

## Reporting issues

- Search existing issues before opening a new one.
- Use the issue templates and include your OpenCode version, OS, proxy type, and redacted logs.
- **Never include API keys, proxy credentials, or unredacted config files.** See [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## Development setup

Requirements:

- Node.js `>= 22.18` (see `.nvmrc`; Node 22+ can run the TypeScript unit tests directly)
- `python3` (test harness mock servers)
- `openssl` (test harness TLS certificates)
- OpenCode V2 (`>= 2.4.0`, tested with `2.4.6`) available as `opencode` in `PATH`

```bash
npm ci
npm run format:check
npm run typecheck
npm test
```

Individual test suites:

```bash
npm run test:unit   # config parsing / routing unit tests
npm run test:e2e    # end-to-end harness: mock LLMs + mock proxies + real `opencode`
npm run format      # apply Prettier formatting
```

The end-to-end harness (`test/run.sh`) creates isolated XDG directories under `test/.tmp/`, starts mock HTTPS LLM servers (ports `19814`, `19816`), an HTTP/HTTPS CONNECT proxy (`19812`), a SOCKS5 proxy (`19815`), and a SOCKS4 proxy (`19817`), then drives `opencode run --standalone`. It does not touch your real OpenCode config or service.

## Project layout

| Path                  | Purpose                                                         |
| --------------------- | --------------------------------------------------------------- |
| `index.ts`            | Plugin entrypoint re-exported by OpenCode                       |
| `src/plugin.ts`       | V2 plugin definition (`Plugin.define`) and `model.request` hook |
| `src/config.ts`       | Loads/parses/watches `~/.config/opencode/proxy.json`            |
| `src/proxy-server.ts` | Local HTTP/1.1 reverse proxy and raw forwarding                 |
| `src/tunnel.ts`       | HTTP/HTTPS CONNECT, SOCKS5 and SOCKS4 tunnel clients            |
| `test/config.test.ts` | Unit tests (`node --test`)                                      |
| `test/run.sh`         | End-to-end test harness                                         |
| `test/harness/`       | Python mock LLM servers and mock proxies                        |

## Guidelines

- Keep the plugin dependency-free at runtime; Node built-ins only (`node:net`, `node:tls`, `node:http`, etc.).
- Keep TypeScript strict (`npm run typecheck`) and format with Prettier (`npm run format`).
- Add or update tests for behavior changes. If a transport path is not covered by the automated harness, state it explicitly in the PR.
- Keep `README.md` and `CHANGELOG.md` in sync with user-facing changes.
- Preserve the existing `~/.config/opencode/proxy.json` format and backwards compatibility with the original `opencode-proxy` plugin.
- Do not add secrets, personal paths, or credentials to the repository or test fixtures.

## Pull requests

1. Fork the repository and create a topic branch.
2. Make your change and run `npm run format:check`, `npm run typecheck`, and `npm test`.
3. Fill in the pull request template, describing the change and how you tested it.
4. Link related issues.

## Releases

Releases are published to npm from GitHub Actions:

1. Update the version in `package.json` and add a matching section to `CHANGELOG.md`.
2. Commit, tag (`git tag vX.Y.Z`), and push (`git push --follow-tags`).
3. Create a GitHub Release for the tag with notes from the changelog. Publishing a release triggers `.github/workflows/publish.yml`.

The publish workflow requires an `NPM_TOKEN` repository secret with permission to publish the `opencode-proxy-v2` package on npm. If the secret is not configured, the workflow skips publishing and succeeds. Alternatively, maintainers can publish manually with `npm publish --access public` after `npm login`.

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
