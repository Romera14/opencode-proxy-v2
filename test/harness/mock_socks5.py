#!/usr/bin/env python3
"""Minimal SOCKS5 proxy for tests.

Usage: mock_socks5.py <port> [user:pass]
Logs connections to stdout as: SOCKS5 CONNECT <host>:<port>
"""
import socket
import struct
import sys
import threading

PORT = int(sys.argv[1])
AUTH = sys.argv[2] if len(sys.argv) > 2 else None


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
        ver, nmethods = struct.unpack("!BB", recv_exact(conn, 2))
        methods = recv_exact(conn, nmethods)
        if AUTH:
            if 0x02 not in methods:
                conn.sendall(b"\x05\xff")
                return
            conn.sendall(b"\x05\x02")
            _, ulen = struct.unpack("!BB", recv_exact(conn, 2))
            user = recv_exact(conn, ulen).decode()
            plen = recv_exact(conn, 1)[0]
            password = recv_exact(conn, plen).decode()
            exp_user, exp_pass = AUTH.split(":", 1)
            if user != exp_user or password != exp_pass:
                conn.sendall(b"\x01\x01")
                return
            conn.sendall(b"\x01\x00")
        else:
            conn.sendall(b"\x05\x00")
        ver, cmd, rsv, atyp = struct.unpack("!BBBB", recv_exact(conn, 4))
        if cmd != 1:
            conn.sendall(b"\x05\x07\x00\x01\x00\x00\x00\x00\x00\x00")
            return
        if atyp == 1:
            host = socket.inet_ntoa(recv_exact(conn, 4))
        elif atyp == 3:
            ln = recv_exact(conn, 1)[0]
            host = recv_exact(conn, ln).decode()
        elif atyp == 4:
            host = socket.inet_ntop(socket.AF_INET6, recv_exact(conn, 16))
        else:
            conn.sendall(b"\x05\x08\x00\x01\x00\x00\x00\x00\x00\x00")
            return
        port = struct.unpack("!H", recv_exact(conn, 2))[0]
        print(f"SOCKS5 CONNECT {host}:{port}", flush=True)
        upstream = socket.create_connection((host, port), timeout=10)
        conn.sendall(b"\x05\x00\x00\x01\x00\x00\x00\x00\x00\x00")
        t = threading.Thread(target=pipe, args=(upstream, conn), daemon=True)
        t.start()
        pipe(conn, upstream)
    except Exception as e:
        print(f"SOCKS5 ERROR {e}", flush=True)
    finally:
        try:
            conn.close()
        except OSError:
            pass


s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", PORT))
s.listen(64)
print(f"SOCKS5 READY port={PORT} auth={bool(AUTH)}", flush=True)
while True:
    c, _ = s.accept()
    threading.Thread(target=handle, args=(c,), daemon=True).start()
