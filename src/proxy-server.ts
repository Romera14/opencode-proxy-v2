import * as net from "node:net";
import type { ProxyEndpoint } from "./config.ts";
import { openTunnel, wrapTls } from "./tunnel.ts";

const PLUGIN = "opencode-proxy";

interface Route {
  providerID: string;
  targetBase: URL;
  proxy: ProxyEndpoint;
}

function buildErrorResponse(status: number, statusText: string, message: string): Buffer {
  const body = Buffer.from(message, "utf-8");
  return Buffer.concat([
    Buffer.from(
      `HTTP/1.1 ${status} ${statusText}\r\n` +
        `Content-Type: text/plain; charset=utf-8\r\n` +
        `Content-Length: ${body.length}\r\n` +
        `Connection: close\r\n\r\n`,
      "latin1",
    ),
    body,
  ]);
}

function parseAddress(text: string): { pathname: string; search: string } | null {
  try {
    const url = new URL(text, "http://127.0.0.1");
    return { pathname: url.pathname, search: url.search };
  } catch {
    return null;
  }
}

/**
 * Local reverse proxy listening on 127.0.0.1:<ephemeral>.
 *
 * It receives plain HTTP requests from the OpenCode provider driver (which had its
 * model baseURL rewritten by the plugin) and forwards them, unchanged, to the real
 * provider through the configured upstream proxy (HTTP CONNECT or SOCKS).
 *
 * The forwarding is done at the raw HTTP/1.1 level so streaming (SSE) and chunked
 * bodies pass through untouched.
 */
export class ProxyRouter {
  debug = false;
  private server: net.Server | null = null;
  private starting: Promise<void> | null = null;
  private port = 0;
  private routesByKey = new Map<string, string>();
  private routes = new Map<string, Route>();
  private counter = 0;

  async start(): Promise<void> {
    if (this.server) return;
    if (this.starting) return await this.starting;
    this.starting = (async () => {
      const server = net.createServer((socket) => {
        this.handleConnection(socket);
      });
      server.on("error", (err) => {
        console.error(`[${PLUGIN}] local proxy server error:`, err);
      });
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => reject(err);
        server.once("error", onError);
        server.listen(0, "127.0.0.1", () => {
          server.removeListener("error", onError);
          resolve();
        });
      });
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        throw new Error("failed to bind local proxy server");
      }
      this.server = server;
      this.port = address.port;
    })();
    try {
      await this.starting;
    } finally {
      this.starting = null;
    }
  }

  /** Register/update a route and return the local base URL to hand to the provider driver. */
  localBaseURL(providerID: string, baseURL: string, proxy: ProxyEndpoint): string {
    const key = `${providerID}\n${baseURL}`;
    let token = this.routesByKey.get(key);
    if (!token) {
      token = "r" + (++this.counter).toString(36);
      this.routesByKey.set(key, token);
    }
    this.routes.set(token, { providerID, targetBase: new URL(baseURL), proxy });
    return `http://127.0.0.1:${this.port}/${token}`;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private log(...args: unknown[]): void {
    if (this.debug) console.error(`[${PLUGIN}]`, ...args);
  }

  private handleConnection(client: net.Socket): void {
    client.on("error", () => {});
    let buffer = Buffer.alloc(0);

    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) {
        if (buffer.length > 1024 * 1024) client.destroy();
        return;
      }
      client.removeListener("data", onData);
      client.pause();
      const headText = buffer.subarray(0, headerEnd).toString("latin1");
      const rest = buffer.subarray(headerEnd + 4);
      void this.forward(client, headText, rest);
    };

    client.on("data", onData);
    client.on("close", () => client.removeListener("data", onData));
  }

  private async forward(client: net.Socket, headText: string, rest: Buffer): Promise<void> {
    const lines = headText.split("\r\n");
    const requestLine = lines[0] ?? "";
    const match = /^([A-Z]+)\s+(\S+)\s+(HTTP\/\d\.\d)$/.exec(requestLine);
    if (!match) {
      client.end(buildErrorResponse(400, "Bad Request", "Malformed request"));
      return;
    }
    const method = match[1];
    const rawTarget = match[2];

    const parsed = parseAddress(rawTarget);
    if (!parsed) {
      client.end(buildErrorResponse(400, "Bad Request", "Malformed request target"));
      return;
    }

    const segments = parsed.pathname.split("/");
    const token = segments[1] ?? "";
    const route = this.routes.get(token);
    if (!route) {
      this.log("Unknown route token:", token);
      client.end(buildErrorResponse(502, "Bad Gateway", "Unknown proxy route"));
      return;
    }

    const remainder = parsed.pathname.slice(1 + token.length).replace(/^\/+/, "");
    const baseHref = route.targetBase.href.endsWith("/") ? route.targetBase.href : route.targetBase.href + "/";
    let upstreamURL: URL;
    try {
      upstreamURL = new URL(remainder, baseHref);
      upstreamURL.search = parsed.search;
    } catch {
      client.end(buildErrorResponse(400, "Bad Request", "Invalid upstream URL"));
      return;
    }

    const headers = lines.slice(1);
    const hasUpgrade = headers.some((line) => /^upgrade\s*:/i.test(line));
    const forwardedHeaders: string[] = [];
    let hasConnection = false;
    for (const line of headers) {
      if (!line) continue;
      const colon = line.indexOf(":");
      if (colon <= 0) continue;
      const name = line.slice(0, colon).trim().toLowerCase();
      if (name === "host") {
        forwardedHeaders.push(`Host: ${upstreamURL.host}`);
      } else if (name === "proxy-connection") {
        continue;
      } else if (name === "connection") {
        hasConnection = true;
        forwardedHeaders.push(hasUpgrade ? line : "Connection: close");
      } else {
        forwardedHeaders.push(line);
      }
    }
    if (!hasUpgrade && !hasConnection) forwardedHeaders.push("Connection: close");
    if (!forwardedHeaders.some((l) => /^host\s*:/i.test(l))) {
      forwardedHeaders.unshift(`Host: ${upstreamURL.host}`);
    }

    const targetHost = upstreamURL.hostname;
    const isTls = upstreamURL.protocol === "https:";
    const targetPort = Number(upstreamURL.port) || (isTls ? 443 : 80);
    const started = Date.now();

    try {
      const tunnel = await openTunnel(route.proxy, targetHost, targetPort);
      if (client.destroyed) {
        tunnel.destroy();
        return;
      }
      const upstream = isTls ? await wrapTls(tunnel, targetHost) : tunnel;

      this.log(
        `${route.providerID} ${method} ${upstreamURL.href} via ${route.proxy.protocol}://${route.proxy.host}:${route.proxy.port}`,
      );

      const upstreamHead = Buffer.from(
        `${method} ${upstreamURL.pathname}${upstreamURL.search} HTTP/1.1\r\n${forwardedHeaders.join("\r\n")}\r\n\r\n`,
        "latin1",
      );

      upstream.on("error", (err) => {
        this.log(`upstream error for ${route.providerID}:`, err);
        client.destroy();
      });
      client.on("error", () => upstream.destroy());
      client.on("close", () => upstream.destroy());
      upstream.on("close", () => {
        this.log(`done ${route.providerID} ${method} ${upstreamURL.pathname} in ${Date.now() - started}ms`);
        if (!client.destroyed) client.end();
      });

      upstream.write(upstreamHead);
      if (rest.length > 0) upstream.write(rest);
      upstream.pipe(client);
      client.pipe(upstream);
    } catch (err) {
      this.log(`failed to open tunnel for ${route.providerID}:`, err);
      if (!client.destroyed) {
        client.end(buildErrorResponse(502, "Bad Gateway", `Proxy error: ${(err as Error)?.message ?? err}`));
      }
    }
  }
}
