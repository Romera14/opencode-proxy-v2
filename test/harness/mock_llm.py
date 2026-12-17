#!/usr/bin/env python3
"""Minimal HTTPS mock of an OpenAI-compatible /v1/chat/completions endpoint.

Usage: mock_llm.py <port> <cert.pem> <key.pem> [name]
Logs requests to stdout as: LLM[<name>] <METHOD> <path>
"""
import http.server
import json
import ssl
import sys
import threading

PORT = int(sys.argv[1])
CERT = sys.argv[2]
KEY = sys.argv[3]
NAME = sys.argv[4] if len(sys.argv) > 4 else str(PORT)


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _read_body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n else b""

    def _send_json(self, code, obj):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        print(f"LLM[{NAME}] GET {self.path}", flush=True)
        self._send_json(200, {"ok": True, "server": NAME})

    def do_POST(self):
        body = self._read_body()
        print(f"LLM[{NAME}] POST {self.path} len={len(body)}", flush=True)
        try:
            payload = json.loads(body or b"{}")
        except Exception:
            payload = {}
        if not self.path.endswith("/chat/completions"):
            self._send_json(404, {"error": {"message": "not found"}})
            return
        model = payload.get("model", "mock")
        if payload.get("stream", False):
            chunks = [
                {
                    "id": "chatcmpl-mock",
                    "object": "chat.completion.chunk",
                    "created": 1,
                    "model": model,
                    "choices": [{"index": 0, "delta": {"role": "assistant", "content": "pong from " + NAME}, "finish_reason": None}],
                },
                {
                    "id": "chatcmpl-mock",
                    "object": "chat.completion.chunk",
                    "created": 1,
                    "model": model,
                    "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
                },
            ]
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            import time

            for c in chunks:
                payload = f"data: {json.dumps(c)}\n\n".encode()
                self.wfile.write(f"{len(payload):x}\r\n".encode() + payload + b"\r\n")
                self.wfile.flush()
                time.sleep(0.05)
            done = b"data: [DONE]\n\n"
            self.wfile.write(f"{len(done):x}\r\n".encode() + done + b"\r\n0\r\n\r\n")
            self.wfile.flush()
        else:
            self._send_json(
                200,
                {
                    "id": "chatcmpl-mock",
                    "object": "chat.completion",
                    "created": 1,
                    "model": model,
                    "choices": [
                        {
                            "index": 0,
                            "message": {"role": "assistant", "content": "pong from " + NAME},
                            "finish_reason": "stop",
                        }
                    ],
                    "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
                },
            )

    def log_message(self, *args):
        pass


srv = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(CERT, KEY)
srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
print(f"LLM READY port={PORT} name={NAME}", flush=True)
srv.serve_forever()
