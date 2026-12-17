#!/usr/bin/env python3
"""Minimal HTTP CONNECT proxy for tests.

Usage: mock_http_proxy.py <port> [user:pass]
Logs tunnels to stdout as: HTTPPROXY CONNECT <host:port>
If user:pass is given, requires Proxy-Authorization: Basic ...
"""
import base64
import socket
import ssl
import sys
import threading

PORT = int(sys.argv[1])
AUTH = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] not in ("", "-") else None
TLS_CERT = sys.argv[3] if len(sys.argv) > 3 else None
TLS_KEY = sys.argv[4] if len(sys.argv) > 4 else None
EXPECTED_AUTH = ("Basic " + base64.b64encode(AUTH.encode()).decode()) if AUTH else None
SSL_CTX = None
if TLS_CERT and TLS_KEY:
    SSL_CTX = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    SSL_CTX.load_cert_chain(TLS_CERT, TLS_KEY)


def pipe(src, dst):
    try:
        while True:
            data = src.recv(65536)
            if not data:
                break
            dst.sendall(data)
    except OSError:
        pass
    finally:
        try:
            dst.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def handle(conn):
    try:
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = conn.recv(4096)
            if not chunk:
                return
            buf += chunk
        head, rest = buf.split(b"\r\n\r\n", 1)
        lines = head.decode("latin1").split("\r\n")
        method, target, _ = lines[0].split(" ", 2)
        headers = {}
        for line in lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                headers[k.strip().lower()] = v.strip()
        print(f"HTTPPROXY {method} {target}", flush=True)
        if method != "CONNECT":
            conn.sendall(b"HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\n\r\n")
            return
        if EXPECTED_AUTH and headers.get("proxy-authorization") != EXPECTED_AUTH:
            conn.sendall(b"HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"test\"\r\nContent-Length: 0\r\n\r\n")
            return
        host, port = target.rsplit(":", 1)
        upstream = socket.create_connection((host.strip("[]"), int(port)), timeout=10)
        conn.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        if rest:
            upstream.sendall(rest)
        t = threading.Thread(target=pipe, args=(upstream, conn), daemon=True)
        t.start()
        pipe(conn, upstream)
    except Exception as e:
        print(f"HTTPPROXY ERROR {e}", flush=True)
    finally:
        try:
            conn.close()
        except OSError:
            pass


s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", PORT))
s.listen(64)
print(f"HTTPPROXY READY port={PORT} auth={bool(AUTH)} tls={bool(SSL_CTX)}", flush=True)
while True:
    c, _ = s.accept()
    if SSL_CTX:
        try:
            c = SSL_CTX.wrap_socket(c, server_side=True)
        except Exception as e:
            print(f"HTTPPROXY TLS ERROR {e}", flush=True)
            try:
                c.close()
            except OSError:
                pass
            continue
    threading.Thread(target=handle, args=(c,), daemon=True).start()
