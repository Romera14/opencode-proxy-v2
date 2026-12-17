import * as net from "node:net";
import * as tls from "node:tls";
import * as http from "node:http";
import * as https from "node:https";
import * as dns from "node:dns/promises";
import type { ProxyEndpoint } from "./config.ts";

function formatHostPort(host: string, port: number): string {
  return net.isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`;
}

function ipv6ToBuffer(ip: string): Buffer {
  const clean = ip.split("%")[0];
  const halves = clean.split("::");
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length > 1 && halves[1] ? halves[1].split(":") : [];
  const missing = Math.max(0, 8 - head.length - tail.length);
  const groups = [...head, ...Array(missing).fill("0"), ...tail];
  const out = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) out.writeUInt16BE(parseInt(groups[i] || "0", 16) || 0, i * 2);
  return out;
}

async function connectTcp(host: string, port: number): Promise<net.Socket> {
  return await new Promise<net.Socket>((resolve, reject) => {
    const socket = net.connect({ host, port });
    const onError = (err: Error) => {
      socket.removeListener("connect", onConnect);
      reject(err);
    };
    const onConnect = () => {
      socket.removeListener("error", onError);
      resolve(socket);
    };
    socket.once("error", onError);
    socket.once("connect", onConnect);
  });
}

class SocketReader {
  private buf: Buffer = Buffer.alloc(0);
  private error: Error | null = null;
  private wake: (() => void) | null = null;
  private onData: (chunk: Buffer) => void;
  private onError: (err: Error) => void;
  private onClose: () => void;

  constructor(private socket: net.Socket) {
    this.onData = (chunk: Buffer) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      this.notify();
    };
    this.onError = (err: Error) => {
      if (!this.error) this.error = err;
      this.notify();
    };
    this.onClose = () => {
      if (!this.error) this.error = new Error("proxy connection closed");
      this.notify();
    };
    socket.on("data", this.onData);
    socket.on("error", this.onError);
    socket.on("close", this.onClose);
  }

  private notify() {
    const fn = this.wake;
    if (fn) {
      this.wake = null;
      fn();
    }
  }

  async read(length: number): Promise<Buffer> {
    while (this.buf.length < length) {
      if (this.error) throw this.error;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
    const out = Buffer.from(this.buf.subarray(0, length));
    this.buf = this.buf.subarray(length);
    return out;
  }

  /** Detach from the socket and put back any bytes read past the handshake. */
  release(): void {
    this.socket.removeListener("data", this.onData);
    this.socket.removeListener("error", this.onError);
    this.socket.removeListener("close", this.onClose);
    if (this.buf.length > 0) this.socket.unshift(this.buf);
    this.socket.pause();
  }
}

async function connectViaHttpProxy(proxy: ProxyEndpoint, targetHost: string, targetPort: number): Promise<net.Socket> {
  const authority = formatHostPort(targetHost, targetPort);
  const headers: Record<string, string> = { Host: authority };
  if (proxy.username !== undefined) {
    const token = Buffer.from(`${proxy.username}:${proxy.password ?? ""}`).toString("base64");
    headers["Proxy-Authorization"] = `Basic ${token}`;
  }

  return await new Promise<net.Socket>((resolve, reject) => {
    const transport = proxy.protocol === "https" ? https : http;
    const req = transport.request({
      host: proxy.host,
      port: proxy.port,
      method: "CONNECT",
      path: authority,
      headers,
      agent: false,
    });

    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(err);
    };

    req.once("error", fail);
    req.once("response", (res: http.IncomingMessage) => {
      fail(new Error(`Proxy CONNECT failed: ${res.statusCode} ${res.statusMessage ?? ""}`.trim()));
    });
    req.once("connect", (res: http.IncomingMessage, socket: net.Socket, head: Buffer) => {
      if (settled) {
        socket.destroy();
        return;
      }
      if (res.statusCode !== 200) {
        settled = true;
        socket.destroy();
        reject(new Error(`Proxy CONNECT failed: ${res.statusCode} ${res.statusMessage ?? ""}`.trim()));
        return;
      }
      settled = true;
      req.removeListener("error", fail);
      if (head && head.length > 0) socket.unshift(head);
      resolve(socket);
    });
    req.end();
  });
}

async function connectViaSocks5(proxy: ProxyEndpoint, targetHost: string, targetPort: number): Promise<net.Socket> {
  const socket = await connectTcp(proxy.host, proxy.port);
  const reader = new SocketReader(socket);
  try {
    const hasAuth = proxy.username !== undefined;
    const methods = hasAuth ? [0x00, 0x02] : [0x00];
    socket.write(Buffer.from([0x05, methods.length, ...methods]));

    const greeting = await reader.read(2);
    if (greeting[0] !== 0x05) throw new Error("SOCKS5: invalid protocol version");
    const method = greeting[1];
    if (method === 0xff) throw new Error("SOCKS5: no acceptable authentication method");
    if (method === 0x00) {
      // no auth
    } else if (method === 0x02) {
      if (!hasAuth) throw new Error("SOCKS5: proxy requested authentication");
      const user = Buffer.from(proxy.username ?? "", "utf-8");
      const pass = Buffer.from(proxy.password ?? "", "utf-8");
      socket.write(Buffer.concat([Buffer.from([0x01, user.length]), user, Buffer.from([pass.length]), pass]));
      const authReply = await reader.read(2);
      if (authReply[0] !== 0x01 || authReply[1] !== 0x00) throw new Error("SOCKS5: authentication failed");
    } else {
      throw new Error(`SOCKS5: unsupported auth method 0x${method.toString(16)}`);
    }

    let address: Buffer;
    const ipVersion = net.isIP(targetHost);
    if (ipVersion === 4) {
      address = Buffer.from([0x01, ...targetHost.split(".").map((p) => Number(p) & 0xff)]);
    } else if (ipVersion === 6) {
      address = Buffer.concat([Buffer.from([0x04]), ipv6ToBuffer(targetHost)]);
    } else {
      const hostBuf = Buffer.from(targetHost, "utf-8");
      if (hostBuf.length > 255) throw new Error("SOCKS5: hostname too long");
      address = Buffer.concat([Buffer.from([0x03, hostBuf.length]), hostBuf]);
    }
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(targetPort, 0);
    socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), address, portBuf]));

    const replyHead = await reader.read(4);
    if (replyHead[0] !== 0x05) throw new Error("SOCKS5: invalid reply version");
    if (replyHead[1] !== 0x00) throw new Error(`SOCKS5: request failed with code 0x${replyHead[1].toString(16)}`);
    const atyp = replyHead[3];
    let skip = 0;
    if (atyp === 0x01) skip = 4;
    else if (atyp === 0x04) skip = 16;
    else if (atyp === 0x03) skip = (await reader.read(1))[0];
    else throw new Error(`SOCKS5: invalid address type ${atyp}`);
    await reader.read(skip + 2);
    reader.release();
    return socket;
  } catch (err) {
    try {
      socket.destroy();
    } catch {
      /* ignore */
    }
    throw err;
  }
}

async function connectViaSocks4(proxy: ProxyEndpoint, targetHost: string, targetPort: number): Promise<net.Socket> {
  let ip = targetHost;
  if (net.isIP(ip) !== 4) {
    const resolved = await dns.lookup(targetHost, { family: 4 });
    ip = resolved.address;
  }
  const socket = await connectTcp(proxy.host, proxy.port);
  try {
    const ipBuf = Buffer.from(ip.split(".").map((p) => Number(p) & 0xff));
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(targetPort, 0);
    const userId = Buffer.from(proxy.username ?? "", "utf-8");
    socket.write(Buffer.concat([Buffer.from([0x04, 0x01]), portBuf, ipBuf, userId, Buffer.from([0x00])]));

    const reader = new SocketReader(socket);
    const reply = await reader.read(8);
    if (reply[1] !== 0x5a) throw new Error(`SOCKS4: request rejected (code 0x${reply[1].toString(16)})`);
    reader.release();
    return socket;
  } catch (err) {
    try {
      socket.destroy();
    } catch {
      /* ignore */
    }
    throw err;
  }
}

/** Open a TCP tunnel to targetHost:targetPort through the given proxy. */
export async function openTunnel(proxy: ProxyEndpoint, targetHost: string, targetPort: number): Promise<net.Socket> {
  switch (proxy.protocol) {
    case "http":
    case "https":
      return await connectViaHttpProxy(proxy, targetHost, targetPort);
    case "socks5":
      return await connectViaSocks5(proxy, targetHost, targetPort);
    case "socks4":
      return await connectViaSocks4(proxy, targetHost, targetPort);
  }
}

/** Wrap an established tunnel socket with TLS for the target host. */
export async function wrapTls(socket: net.Socket, host: string): Promise<tls.TLSSocket> {
  return await new Promise<tls.TLSSocket>((resolve, reject) => {
    const servername = net.isIP(host) ? undefined : host;
    const tlsSocket = tls.connect(
      {
        socket,
        host,
        servername,
        ALPNProtocols: ["http/1.1"],
      },
      () => {
        tlsSocket.removeListener("error", onError);
        resolve(tlsSocket);
      },
    );
    const onError = (err: Error) => {
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
      reject(err);
    };
    tlsSocket.once("error", onError);
  });
}
