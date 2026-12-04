"""Fake Ollama (+ Strata /v1/status) for the phase 4 tests. Standard library only.

    python fake_ollama.py PORT [STATE_DIR]

- /api/tags, /api/ps: models "installed"/"loaded" in memory (starts empty unless FAKE_MODELS="a:1,b:2").
- /api/pull: streams progress like Ollama (3 layers, ~1.5 s; "slow:*" takes 60 s, "nosuch:*" errors).
- /api/chat: answers with the tool mate needs for the self-test prompts; a model named "prose:*"
  answers in prose instead. Marks the model loaded.
- /v1/models, /v1/chat/completions: OpenAI-style, for mate-router tests.
- /v1/status: Strata status; STATE_DIR/strata-busy present = loaded.
- /_calls: what was asked (pull/chat model names), for assertions.
"""

import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1])
STATE = sys.argv[2] if len(sys.argv) > 2 else ""
MODELS = {}
LOADED = {}
CALLS = []
for n in filter(None, os.environ.get("FAKE_MODELS", "").split(",")):
    MODELS[n] = None


def size_of(name):
    return {"gpt-oss:20b": 13_793_441_566, "qwen3:4b": 2_500_000_000, "qwen3:8b": 5_200_000_000,
            "huge:1": 60_000_000_000}.get(name, 1_000_000_000)


MODELS = {n: size_of(n) for n in MODELS}


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        try:
            return json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            return {}

    def do_GET(self):
        if self.path == "/api/tags":
            return self._json({"models": [{"name": n, "model": n, "size": s, "details": {"parameter_size": "4B"},
                                           "capabilities": ["completion", "tools"]} for n, s in MODELS.items()]})
        if self.path == "/api/ps":
            return self._json({"models": [{"name": n, "model": n, "size": s, "size_vram": 0}
                                          for n, s in LOADED.items()]})
        if self.path == "/v1/models":
            return self._json({"object": "list", "data": [{"id": n, "object": "model"} for n in MODELS]})
        if self.path == "/v1/status":
            busy = bool(STATE) and os.path.exists(os.path.join(STATE, "strata-busy"))
            return self._json({"loaded": busy, "activity": {"in_flight": 0}})
        if self.path == "/_calls":
            return self._json(CALLS)
        self._json({"error": "not found"}, 404)

    def do_POST(self):
        body = self._body()
        if self.path == "/api/pull":
            name = body.get("model") or body.get("name")
            CALLS.append(["pull", name])
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()

            def send(obj):
                line = (json.dumps(obj) + "\n").encode()
                self.wfile.write(f"{len(line):x}\r\n".encode() + line + b"\r\n")
                self.wfile.flush()
            try:
                send({"status": "pulling manifest"})
                if name.startswith("nosuch"):
                    send({"error": "pull model manifest: file does not exist"})
                else:
                    total = size_of(name)
                    steps = 120 if name.startswith("slow") else 6
                    layers = [("sha256:aaa", int(total * 0.9)), ("sha256:bbb", total - int(total * 0.9) - 1000),
                              ("sha256:ccc", 1000)]
                    for dg, sz in layers:
                        for i in range(1, steps + 1):
                            send({"status": f"pulling {dg[7:19]}", "digest": dg, "total": sz, "completed": sz * i // steps})
                            time.sleep(0.5 / steps * (60 if name.startswith("slow") else 1))
                    send({"status": "verifying sha256 digest"})
                    send({"status": "writing manifest"})
                    MODELS[name] = total
                    send({"status": "success"})
                self.wfile.write(b"0\r\n\r\n")
            except (BrokenPipeError, ConnectionResetError):
                pass
            return
        if self.path == "/api/chat":
            name = body.get("model")
            CALLS.append(["chat", name])
            if name not in MODELS:
                return self._json({"error": f"model '{name}' not found"}, 404)
            LOADED.clear()
            LOADED[name] = MODELS[name]
            prompt = body["messages"][-1]["content"]
            if name.startswith("prose"):
                msg = {"role": "assistant", "content": "You could run df -h to see that."}
            elif "disk" in prompt:
                msg = {"role": "assistant", "content": "",
                       "tool_calls": [{"function": {"name": "disk_usage", "arguments": {}}}]}
            elif "failed" in prompt:
                msg = {"role": "assistant", "content": "",
                       "tool_calls": [{"function": {"name": "failed_units", "arguments": {}}}]}
            else:
                msg = {"role": "assistant", "content": f"Hello from {name}."}
            return self._json({"model": name, "message": msg, "done": True})
        if self.path == "/api/generate":
            if body.get("keep_alive") == 0:
                LOADED.pop(body.get("model"), None)
            return self._json({"done": True})
        if self.path == "/v1/chat/completions":
            CALLS.append(["openai", body.get("model")])
            return self._json({"id": "x", "object": "chat.completion", "model": body.get("model"),
                               "choices": [{"index": 0, "finish_reason": "stop",
                                            "message": {"role": "assistant", "content": "pong from fake"}}]})
        self._json({"error": "not found"}, 404)


ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
