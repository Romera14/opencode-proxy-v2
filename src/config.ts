import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

export type ProxyProtocol = "http" | "https" | "socks4" | "socks5";

export interface ProxyEndpoint {
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string;
  password?: string;
}

export interface ProxyConfig {
  debug: boolean;
  providers: Record<string, ProxyEndpoint>;
  /** Optional fallback proxy ("default" or "*" key in proxy.json) */
  fallback?: ProxyEndpoint;
  raw: Record<string, string>;
}

const PLUGIN = "opencode-proxy";

export function getConfigPath(): string {
  const configDir = process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config");
  return path.join(configDir, "opencode", "proxy.json");
}

/**
 * Parse a proxy URL: protocol://[user:pass@]host:port
 * Supported protocols: http, https, socks (alias for socks5), socks4, socks5.
 */
export function parseProxyUrl(url: string): ProxyEndpoint | null {
  try {
    const parsed = new URL(url);
    const rawProtocol = parsed.protocol.replace(/:$/, "").toLowerCase();
    let protocol: ProxyProtocol;
    if (rawProtocol === "http") protocol = "http";
    else if (rawProtocol === "https") protocol = "https";
    else if (rawProtocol === "socks" || rawProtocol === "socks5") protocol = "socks5";
    else if (rawProtocol === "socks4") protocol = "socks4";
    else return null;

    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    if (!parsed.hostname) return null;

    const endpoint: ProxyEndpoint = {
      protocol,
      host: parsed.hostname.replace(/^\[|\]$/g, ""),
      port,
    };
    if (parsed.username) endpoint.username = decodeURIComponent(parsed.username);
    if (parsed.password) endpoint.password = decodeURIComponent(parsed.password);
    return endpoint;
  } catch {
    return null;
  }
}

export function loadConfig(): ProxyConfig | null {
  const configPath = getConfigPath();
  try {
    if (!fs.existsSync(configPath)) return null;
    const rawConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    if (!rawConfig || typeof rawConfig !== "object" || Array.isArray(rawConfig)) return null;

    const config: ProxyConfig = { debug: false, providers: {}, raw: {} };
    for (const [key, value] of Object.entries(rawConfig)) {
      if (key === "debug") {
        config.debug = value === true;
        continue;
      }
      if (typeof value !== "string") {
        console.error(`[${PLUGIN}] Ignoring '${key}': expected proxy URL string`);
        continue;
      }
      const endpoint = parseProxyUrl(value);
      if (!endpoint) {
        console.error(`[${PLUGIN}] Invalid proxy URL for '${key}': ${value}`);
        continue;
      }
      config.raw[key] = value;
      if (key === "default" || key === "*") {
        config.fallback = endpoint;
      } else {
        config.providers[key] = endpoint;
      }
    }
    return config;
  } catch (error) {
    console.error(`[${PLUGIN}] Failed to load config from ${configPath}:`, error);
    return null;
  }
}

export function getProxyForProvider(config: ProxyConfig, providerID: string): ProxyEndpoint | undefined {
  return config.providers[providerID] ?? config.fallback;
}

export function watchConfig(callback: (config: ProxyConfig | null) => void): () => void {
  const configPath = getConfigPath();
  if (typeof fs.watchFile !== "function") return () => {};

  fs.watchFile(configPath, { interval: 1000 }, (curr, prev) => {
    if (curr.mtimeMs !== prev.mtimeMs || curr.size !== prev.size || curr.ino !== prev.ino) {
      console.log(`[${PLUGIN}] Config file changed, reloading...`);
      callback(loadConfig());
    }
  });

  return () => {
    fs.unwatchFile(configPath);
  };
}
