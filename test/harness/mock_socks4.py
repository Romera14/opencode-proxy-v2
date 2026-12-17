#!/usr/bin/env python3
"""Minimal SOCKS4 proxy for tests.

Usage: mock_socks4.py <port>
Logs connections to stdout as: SOCKS4 CONNECT <host>:<port>
"""
import socket
import struct
import sys
import threading

PORT = int(sys.argv[1])


def recv_exact(sock, n):
    data = b""
    while len(data) < n:
        chunk = sock.recv(n - len(data))
        if not chunk:
            raise ConnectionError("eof")
        data += chunk
    return data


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
        ver, cmd, port = struct.unpack("!BBH", recv_exact(conn, 4))
        ip = socket.inet_ntoa(recv_exact(conn, 4))
        userid = b""
        while True:
            b = recv_exact(conn, 1)
            if b == b"\x00":
                break
            userid += b
        if ver != 4 or cmd != 1:
            conn.sendall(b"\x00\x5b\x00\x00\x00\x00\x00\x00")
            return
        host = ip
        # SOCKS4a: 0.0.0.x with a hostname after the user id
        if ip.startswith("0.0.0.") and ip != "0.0.0.0":
            hostname = b""
            while True:
                b = recv_exact(conn, 1)
                if b == b"\x00":
                    break
                hostname += b
            host = hostname.decode()
        print(f"SOCKS4 CONNECT {host}:{port}", flush=True)
        upstream = socket.create_connection((host, port), timeout=10)
        conn.sendall(b"\x00\x5a" + struct.pack("!H", port) + socket.inet_aton("0.0.0.0"))
        t = threading.Thread(target=pipe, args=(upstream, conn), daemon=True)
        t.start()
        pipe(conn, upstream)
    except Exception as e:
        print(f"SOCKS4 ERROR {e}", flush=True)
    finally:
        try:
            conn.close()
        except OSError:
            pass


s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", PORT))
s.listen(64)
print(f"SOCKS4 READY port={PORT}", flush=True)
while True:
    c, _ = s.accept()
    threading.Thread(target=handle, args=(c,), daemon=True).start()
