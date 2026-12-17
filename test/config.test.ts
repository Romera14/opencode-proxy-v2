import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { getProxyForProvider, loadConfig, parseProxyUrl } from "../src/config.ts";
import type { ProxyConfig } from "../src/config.ts";

function loadConfigCapturingErrors(): { config: ReturnType<typeof loadConfig>; errors: unknown[][] } {
  const original = console.error;
  const errors: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    errors.push(args);
  };
  try {
    return { config: loadConfig(), errors };
  } finally {
    console.error = original;
  }
}

test("parseProxyUrl parses supported proxy schemes", () => {
  assert.deepEqual(parseProxyUrl("http://127.0.0.1:8118"), {
    protocol: "http",
    host: "127.0.0.1",
    port: 8118,
  });
  assert.deepEqual(parseProxyUrl("https://proxy.example.com:8443"), {
    protocol: "https",
    host: "proxy.example.com",
    port: 8443,
  });
  assert.deepEqual(parseProxyUrl("socks5://user:p%40ss@127.0.0.1:1080"), {
    protocol: "socks5",
    host: "127.0.0.1",
    port: 1080,
    username: "user",
    password: "p@ss",
  });
  assert.deepEqual(parseProxyUrl("socks://127.0.0.1:1080"), {
    protocol: "socks5",
    host: "127.0.0.1",
    port: 1080,
  });
  assert.deepEqual(parseProxyUrl("socks4://127.0.0.1:1080"), {
    protocol: "socks4",
    host: "127.0.0.1",
    port: 1080,
  });
  assert.deepEqual(parseProxyUrl("http://[::1]:3128"), {
    protocol: "http",
    host: "::1",
    port: 3128,
  });
});

test("parseProxyUrl rejects invalid values", () => {
  assert.equal(parseProxyUrl("not a url"), null);
  assert.equal(parseProxyUrl("ftp://127.0.0.1:21"), null);
  assert.equal(parseProxyUrl("http://127.0.0.1"), null);
  assert.equal(parseProxyUrl("http://127.0.0.1:99999"), null);
  assert.equal(parseProxyUrl("socks5://:1080"), null);
});

test("getProxyForProvider prefers provider entry over fallback", () => {
  const config: ProxyConfig = {
    debug: false,
    providers: {
      openai: { protocol: "http", host: "127.0.0.1", port: 8118 },
      anthropic: { protocol: "socks5", host: "127.0.0.1", port: 1080 },
    },
    fallback: { protocol: "socks4", host: "127.0.0.1", port: 1081 },
    raw: {
      openai: "http://127.0.0.1:8118",
      anthropic: "socks5://127.0.0.1:1080",
      default: "socks4://127.0.0.1:1081",
    },
  };

  assert.equal(getProxyForProvider(config, "openai")?.port, 8118);
  assert.equal(getProxyForProvider(config, "anthropic")?.port, 1080);
  assert.equal(getProxyForProvider(config, "google")?.port, 1081);
});

test("getProxyForProvider returns undefined without a fallback", () => {
  const config: ProxyConfig = {
    debug: false,
    providers: { openai: { protocol: "http", host: "127.0.0.1", port: 8118 } },
    raw: { openai: "http://127.0.0.1:8118" },
  };

  assert.equal(getProxyForProvider(config, "google"), undefined);
});

test("loadConfig reads proxy.json from XDG_CONFIG_HOME", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-proxy-config-"));
  const previous = process.env.XDG_CONFIG_HOME;
  const dir = path.join(tmp, "opencode");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "proxy.json"),
    JSON.stringify({
      debug: true,
      openai: "http://127.0.0.1:8118",
      "*": "socks5://user:pass@127.0.0.1:1080",
      broken: "ftp://127.0.0.1:21",
      number: 42,
    }),
  );

  try {
    process.env.XDG_CONFIG_HOME = tmp;
    const { config, errors } = loadConfigCapturingErrors();
    assert.equal(errors.length, 2);
    assert.ok(config);
    assert.equal(config.debug, true);
    assert.deepEqual(config.providers, {
      openai: { protocol: "http", host: "127.0.0.1", port: 8118 },
    });
    assert.deepEqual(config.fallback, {
      protocol: "socks5",
      host: "127.0.0.1",
      port: 1080,
      username: "user",
      password: "pass",
    });
    assert.deepEqual(config.raw, {
      openai: "http://127.0.0.1:8118",
      "*": "socks5://user:pass@127.0.0.1:1080",
    });
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("loadConfig returns null for missing or malformed files", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-proxy-config-"));
  const previous = process.env.XDG_CONFIG_HOME;

  try {
    process.env.XDG_CONFIG_HOME = tmp;
    const missing = loadConfigCapturingErrors();
    assert.equal(missing.config, null);
    assert.equal(missing.errors.length, 0);

    const dir = path.join(tmp, "opencode");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "proxy.json"), "{ not json");
    const malformed = loadConfigCapturingErrors();
    assert.equal(malformed.config, null);
    assert.equal(malformed.errors.length, 1);

    fs.writeFileSync(path.join(dir, "proxy.json"), "[]");
    const array = loadConfigCapturingErrors();
    assert.equal(array.config, null);
    assert.equal(array.errors.length, 0);
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
