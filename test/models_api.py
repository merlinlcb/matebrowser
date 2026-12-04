"""API test for SysMate's /api/models/* + /api/serve/* and mate-router's key auth (phase 4).

    bin/matebrowser-models-test     (runs this on the host with SysMate's venv)

Throwaway HOME, a fake Ollama + fake Strata status (test/fake_ollama.py), a stub systemctl
(test/stub_systemctl.sh). Never touches the real models, units, router or Strata.
"""

import json
import os
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
SYSMATE = Path(os.environ.get("SYSMATE_DIR", os.path.expanduser("~/sysmate")))
PY = str(SYSMATE / ".venv/bin/python")
TMP = Path(tempfile.mkdtemp(prefix="mb-models-", dir=os.path.expanduser("~/.cache")))
CONF = TMP / ".config/sysmate"
STUB = TMP / "stub"
STUB.mkdir()


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


OLL, STRATA, APP, ROUTER = free_port(), free_port(), free_port(), free_port()
results = []
procs = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(f"{'PASS' if ok else 'FAIL'} {name} {detail}", flush=True)


def mode(p):
    return oct(stat.S_IMODE(os.stat(p).st_mode))


def req(method, url, body=None, headers=None, timeout=60):
    data = json.dumps(body).encode() if body is not None else None
    h = {"Content-Type": "application/json"} if body is not None else {}
    h.update(headers or {})
    r = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read() or b"null")
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, raw.decode(errors="replace")


A = f"http://127.0.0.1:{APP}"
get = lambda p, **kw: req("GET", A + p, **kw)
post = lambda p, b=None, **kw: req("POST", A + p, b if b is not None else {}, **kw)

env = dict(os.environ, HOME=str(TMP), PYTHONUNBUFFERED="1",
           SYSMATE_OLLAMA_URL=f"http://127.0.0.1:{OLL}", SYSMATE_OLLAMA_CPU_URL="http://127.0.0.1:9",
           SYSMATE_STRATA_URL=f"http://127.0.0.1:{STRATA}", SYSMATE_STRATA_KEY=str(TMP / "strata-key"),
           SYSMATE_SYSTEMCTL=f"bash {HERE / 'stub_systemctl.sh'}", STUB_DIR=str(STUB),
           SYSMATE_PORT=str(APP), SYSMATE_MODEL="auto", FAKE_MODELS="huge:1")
env.pop("SYSMATE_GPU_MODEL", None)
env.pop("SYSMATE_CPU_MODEL", None)


def start(argv, log, **extra):
    p = subprocess.Popen(argv, cwd=SYSMATE, env={**env, **extra}, stdout=open(TMP / log, "w"), stderr=subprocess.STDOUT)
    procs.append(p)
    return p


def wait_up(url, secs=30):
    end = time.time() + secs
    while time.time() < end:
        try:
            urllib.request.urlopen(url, timeout=1)
            return True
        except urllib.error.HTTPError:
            return True
        except OSError:
            time.sleep(0.3)
    return False


try:
    start([sys.executable, str(HERE / "fake_ollama.py"), str(OLL), str(TMP)], "ollama.log")
    start([sys.executable, str(HERE / "fake_ollama.py"), str(STRATA), str(TMP)], "strata.log")
    start([PY, "app.py"], "sysmate.log")
    check("fake Ollama + throwaway SysMate up", wait_up(f"http://127.0.0.1:{OLL}/api/tags") and wait_up(A + "/api/state"))
    # ------------------------------------------------------------ guard
    check("guard: foreign Host refused", get("/api/models/status", headers={"Host": "evil.example"})[0] == 403)
    check("guard: cross-origin POST refused",
          post("/api/serve/key", headers={"Origin": "https://evil.example"})[0] == 403)
    check("guard: key not readable cross-site",
          post("/api/serve/key", headers={"Sec-Fetch-Site": "cross-site"})[0] == 403)
    r = req("POST", A + "/api/serve/key/rotate", None, headers={"Content-Type": "text/plain"})
    check("guard: non-JSON POST refused (415)", r[0] == 415)

    # ------------------------------------------------------------ fresh status
    code, s = get("/api/models/status")
    check("status 200", code == 200, str(s)[:200] if code != 200 else "")
    check("fresh: not ready (default model missing)", s["ready"]["ok"] is False, s["ready"]["why"])
    check("fresh: Strata absent without its key file", s["strata"] == {"present": False})
    check("fresh: no CPU lane", s["ollama"]["cpu"]["up"] is False and s["ollama"]["gpu"]["up"] is True)
    check("recommendation from the catalog", s["recommended"]["name"] in {c["name"] for c in s["catalog"]},
          f"{s['recommended']['name']}: {s['recommended']['why'][:70]}")
    check("hardware detected", s["hardware"]["ram_total"] > 0 and s["hardware"]["cpu_threads"] > 0)
    code, st = get("/api/state")
    check("picker list has no 'strata' without Strata", "strata" not in st["models"], str(st["models"]))

    # ------------------------------------------------------------ pull
    check("pull: bad name refused", post("/api/models/pull", {"model": "../etc;rm"})[0] == 400)
    code, j = post("/api/models/pull", {"model": "qwen3:4b"})
    check("pull starts", code == 200 and j["model"] == "qwen3:4b", str(j))
    check("second pull while running refused", post("/api/models/pull", {"model": "qwen3:8b"})[0] == 400)
    seen_progress = False
    for _ in range(100):
        j = get("/api/models/pull")[1]
        if j["total"] and 0 < j["completed"] < j["total"]:
            seen_progress = True
        if j["done"]:
            break
        time.sleep(0.1)
    check("pull reports byte progress", seen_progress)
    check("pull finishes ok", j["done"] and j["ok"] and j["total"] == 2_500_000_000, str(j))
    post("/api/models/pull", {"model": "nosuch:1"})
    for _ in range(50):
        j = get("/api/models/pull")[1]
        if j["done"]:
            break
        time.sleep(0.1)
    check("pull of unknown model → friendly error", j["done"] and not j["ok"] and "no model called" in j["error"], j["error"])
    post("/api/models/pull", {"model": "slow:1"})
    time.sleep(0.6)
    check("cancel a running pull", post("/api/models/pull/cancel")[1] == {"cancelled": True})
    time.sleep(0.3)
    j = get("/api/models/pull")[1]
    check("cancelled pull reports it", j["done"] and j["error"] == "cancelled", str(j))
    post("/api/models/pull", {"model": "prose:1"})
    for _ in range(50):
        if get("/api/models/pull")[1]["done"]:
            break
        time.sleep(0.1)

    # ------------------------------------------------------------ self-test
    code, t = post("/api/models/test", {"model": "qwen3:4b", "lane": "gpu"})
    check("self-test passes for a tool-calling model", code == 200 and t["ok"] and t["passed"] == 2, str(t)[:300])
    code, t = post("/api/models/test", {"model": "prose:1", "lane": "gpu"})
    check("self-test fails a prose-only model", code == 200 and not t["ok"] and t["passed"] == 0)
    check("self-test of a missing model → 400", post("/api/models/test", {"model": "qwen3:14b"})[0] == 400)

    # ------------------------------------------------------------ prefs
    check("prefs: model not installed refused", post("/api/models/prefs", {"gpu_model": "qwen3:14b"})[0] == 400)
    code, p = post("/api/models/prefs", {"gpu_model": "qwen3:4b", "choice": "auto"})
    check("prefs saved", code == 200 and p["gpu_model"] == "qwen3:4b" and p["cpu_model"] == "qwen3:4b", str(p))
    check("models.json is mode 600", mode(CONF / "models.json") == "0o600", mode(CONF / "models.json"))
    s = get("/api/models/status")[1]
    check("ready after choosing", s["ready"] == {"ok": True, "lane": "gpu", "model": "qwen3:4b"}, str(s["ready"]))

    # ------------------------------------------------------------ one heavy model at a time
    (TMP / "strata-key").write_text("k\n")
    (TMP / "strata-busy").write_text("")
    s = get("/api/models/status")[1]
    check("Strata detected + busy", s["strata"].get("present") and s["strata"].get("busy"))
    check("installed model shows 'Strata is loaded' on the GPU", "Strata" in s["installed"][0]["gpu"]["why"])
    code, t = post("/api/models/test", {"model": "qwen3:4b"})
    check("self-test refused while Strata is loaded", code == 400 and "Strata" in str(t), str(t)[:120])
    st = get("/api/state")[1]
    check("picker offers 'strata' when Strata exists", "strata" in st["models"])
    post("/api/model", {"model": "qwen3:4b"})
    calls_before = len(req("GET", f"http://127.0.0.1:{OLL}/_calls")[1])
    # a chat turn on an explicit GPU pick must not load a model next to Strata
    with urllib.request.urlopen(urllib.request.Request(A + "/api/chat", data=json.dumps({"message": "disk space?"}).encode(),
                                                       headers={"Content-Type": "application/json"}), timeout=30) as r:
        sse = r.read().decode()
    check("explicit GPU pick refused while Strata is loaded", "PC too busy" in sse and "Strata" in sse, sse[:200])
    calls_after = req("GET", f"http://127.0.0.1:{OLL}/_calls")[1]
    check("…and nothing was sent to Ollama", not any(c[0] == "chat" for c in calls_after[calls_before:]))
    (TMP / "strata-busy").unlink()
    post("/api/model", {"model": "huge:1"})       # 60 GB: can't fit any GPU
    with urllib.request.urlopen(urllib.request.Request(A + "/api/chat", data=json.dumps({"message": "disk space?"}).encode(),
                                                       headers={"Content-Type": "application/json"}), timeout=30) as r:
        sse = r.read().decode()
    check("explicit GPU pick refused when it doesn't fit", "doesn't fit on the GPU" in sse, sse[:200])
    s = get("/api/models/status")[1]
    huge = next(m for m in s["installed"] if m["name"] == "huge:1")
    check("status marks it too big", huge["gpu"]["now"] is False and huge["gpu"]["ever"] is False, huge["gpu"]["why"])
    post("/api/model", {"model": "auto"})
    (TMP / "strata-key").unlink()

    # ------------------------------------------------------------ serve settings
    code, sv = get("/api/serve")
    check("serve status", code == 200 and sv["host"] == "127.0.0.1" and sv["port"] == 8762 and not sv["has_key"], str(sv)[:200])
    check("serve: bad bind address refused", post("/api/serve", {"host": "8.8.8.8"})[0] == 400)
    check("serve: reserved port refused", post("/api/serve", {"port": 8760})[0] == 400)
    check("serve: port out of range refused", post("/api/serve", {"port": 80})[0] == 400)
    code, sv = post("/api/serve", {"port": ROUTER, "enabled": True})
    calls = (STUB / "calls").read_text()
    check("serve on → systemctl enable --now", code == 200 and sv["active"] and sv["enabled"]
          and "enable --now mate-router.service" in calls, str(sv)[:160])
    check("router.json + key written mode 600", mode(CONF / "router.json") == "0o600" and mode(CONF / "router-key") == "0o600")
    code, k = post("/api/serve/key")
    key1 = k["key"]
    check("key shown on request", code == 200 and key1.startswith("mate-") and len(key1) > 40)
    check("status never carries the key", key1 not in json.dumps(get("/api/serve")[1]))
    code, k = post("/api/serve/key/rotate")
    check("rotate gives a new key", code == 200 and k["key"] != key1 and (CONF / "router-key").read_text().strip() == k["key"])
    key = k["key"]
    code, sv = post("/api/serve", {"enabled": False})
    check("serve off → systemctl disable --now", not sv["active"] and "disable --now mate-router.service" in (STUB / "calls").read_text())

    # ------------------------------------------------------------ mate-router auth (real router process)
    lan = [a for a in json.loads(subprocess.run(["ip", "-j", "-4", "addr"], capture_output=True, text=True).stdout or "[]")
           for a in a.get("addr_info", []) if a.get("scope") == "global"]
    lan_ip = lan[0]["local"] if lan else ""
    bind = "0.0.0.0" if lan_ip else "127.0.0.1"
    (CONF / "router.json").write_text(json.dumps({"host": bind, "port": ROUTER, "require_key": False}))
    start([PY, "mate_router.py"], "router.log")
    R = f"http://127.0.0.1:{ROUTER}"
    check("router up on the configured port", wait_up(R + "/health"))
    check("router: this computer, no key needed by default", req("GET", R + "/v1/models")[0] == 200)
    code, c = req("POST", R + "/v1/chat/completions", {"model": "mate-auto", "messages": [{"role": "user", "content": "ping"}]})
    check("router: chat completion goes to the chosen default model",
          code == 200 and c["choices"][0]["message"]["content"] == "pong from fake" and c["model"] == "qwen3:4b", str(c)[:200])
    if lan_ip:
        L = f"http://{lan_ip}:{ROUTER}"
        check("router: other machine without key → 401", req("GET", L + "/v1/models")[0] == 401)
        check("router: other machine with wrong key → 401",
              req("GET", L + "/v1/models", headers={"Authorization": "Bearer mate-wrong"})[0] == 401)
        check("router: other machine with the key → 200",
              req("GET", L + "/v1/models", headers={"Authorization": f"Bearer {key}"})[0] == 200)
    else:
        print("SKIP LAN checks (no global IPv4 address)")
    (CONF / "router.json").write_text(json.dumps({"host": bind, "port": ROUTER, "require_key": True}))
    check("router: require_key applies to this computer without a restart", req("GET", R + "/v1/models")[0] == 401)
    check("router: …and the key works", req("GET", R + "/v1/models", headers={"Authorization": f"Bearer {key}"})[0] == 200)
    newkey = post("/api/serve/key/rotate")[1]["key"]
    check("router: rotated key works at once, old one doesn't",
          req("GET", R + "/v1/models", headers={"Authorization": f"Bearer {newkey}"})[0] == 200
          and req("GET", R + "/v1/models", headers={"Authorization": f"Bearer {key}"})[0] == 401)
    code, t = post("/api/serve/test")
    check("serve test (from SysMate, with the key)", code == 200 and t["ok"] and t["models"] == ["mate-auto"], str(t))
    r401 = req("GET", R + "/v1/models")[1]
    check("401 is OpenAI-shaped", isinstance(r401, dict) and r401.get("error", {}).get("code") == "invalid_api_key")
    logs = "".join((TMP / f).read_text() for f in ("sysmate.log", "router.log"))
    check("no key in any log", key not in logs and newkey not in logs)
finally:
    for p in procs:
        p.terminate()
    for p in procs:
        try:
            p.wait(5)
        except subprocess.TimeoutExpired:
            p.kill()

passed = sum(results)
print(f"\n{passed}/{len(results)} passed  (tmp HOME {TMP})")
if passed == len(results):
    shutil.rmtree(TMP, ignore_errors=True)
sys.exit(0 if passed == len(results) else 1)
