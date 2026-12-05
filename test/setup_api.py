"""API test for SysMate's /api/setup/* (phase 3). Throwaway HOME, fake CalDAV, stub Microsoft.

    bin/matebrowser-setup-test      (runs this on the host with SysMate's venv)

Nothing here talks to a real mail server, Nextcloud, Paperclip or Microsoft.
"""

import base64
import json
import os
import stat
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

TMP = tempfile.mkdtemp(prefix="mb-setup-", dir=os.path.expanduser("~/.cache"))
os.environ["HOME"] = TMP          # mate_setup/mailtool/caltool resolve ~ at import
SYSMATE = Path(os.environ.get("SYSMATE_DIR", str(Path.home() / "sysmate")))
sys.path.insert(0, str(SYSMATE))
os.chdir(SYSMATE)

from fastapi.testclient import TestClient  # noqa: E402

import app  # noqa: E402
import mate_setup  # noqa: E402

CONF = Path(TMP) / ".config/sysmate"
PW = "s3cret-Pa55word"
results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(f"{'PASS' if ok else 'FAIL'} {name} {detail}", flush=True)


def mode(p):
    return stat.S_IMODE(os.stat(p).st_mode)


# ---------------------------------------------------------------- fake CalDAV

CAL_USER, CAL_PW = "alice", "cal-app-pw"


class Dav(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _auth_ok(self):
        want = "Basic " + base64.b64encode(f"{CAL_USER}:{CAL_PW}".encode()).decode()
        if self.headers.get("Authorization") != want:
            self.send_response(401)
            self.send_header("WWW-Authenticate", 'Basic realm="x"')
            self.end_headers()
            return False
        return True

    def _xml(self, body):
        data = body.encode()
        self.send_response(207)
        self.send_header("Content-Type", "application/xml")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_PROPFIND(self):
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if not self._auth_ok():
            return
        base = f"/remote.php/dav/calendars/{CAL_USER}/"
        resp = lambda slug, name: (f"<d:response><d:href>{base}{slug}/</d:href><d:propstat><d:prop>"
                                   f"<d:displayname>{name}</d:displayname><d:resourcetype><d:collection/>"
                                   f"<cal:calendar/></d:resourcetype></d:prop></d:propstat></d:response>")
        self._xml('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">'
                  f"<d:response><d:href>{base}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/>"
                  "</d:resourcetype></d:prop></d:propstat></d:response>"
                  + resp("personal", "Personal") + resp("family", "Family") + resp("work", "Work")
                  + "</d:multistatus>")

    def do_REPORT(self):
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if self._auth_ok():
            self._xml('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"></d:multistatus>')


dav = ThreadingHTTPServer(("127.0.0.1", 0), Dav)
threading.Thread(target=dav.serve_forever, daemon=True).start()
DAV_URL = f"http://127.0.0.1:{dav.server_port}"

# ---------------------------------------------------------------- stub Microsoft sign-in

STUB = Path(TMP) / "ms_stub.py"
STUB.write_text("""import sys, time
mode = sys.argv[-1]
if mode.startswith("bad"):
    print("Microsoft refused to start sign-in: AADSTS700016: app not found", file=sys.stderr); sys.exit(1)
print("To sign in, use a web browser to open the page https://www.microsoft.com/link and enter the code AB12CD34 to authenticate.", flush=True)
time.sleep(30 if mode.startswith("slow") else 1.5)
print("signed in.")
""")
mate_setup.OutlookLogin.CMD = [sys.executable, str(STUB)]

c = TestClient(app.app, base_url="http://127.0.0.1:8760", client=("127.0.0.1", 50000))
J = {"Content-Type": "application/json"}


def post(path, body, **kw):
    return c.post(path, content=json.dumps(body), headers={**J, **kw.pop("headers", {})}, **kw)


# ---------------------------------------------------------------- guard

bad = TestClient(app.app, base_url="http://127.0.0.1:8760", client=("10.0.0.5", 50000))
check("guard: non-loopback client refused", bad.get("/api/setup/status").status_code == 403)
check("guard: foreign Host refused (DNS rebinding)",
      c.get("/api/setup/status", headers={"Host": "evil.example:8760"}).status_code == 403)
check("guard: cross-origin Origin refused",
      post("/api/setup/paperclip", {"key": "x"}, headers={"Origin": "https://evil.example"}).status_code == 403)
check("guard: Sec-Fetch-Site cross-site refused",
      c.get("/api/setup/status", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403)
check("guard: form/text POST refused (415)",
      c.post("/api/setup/paperclip", content="key=x", headers={"Content-Type": "text/plain"}).status_code == 415)
check("guard: same-origin (SysMate web UI) allowed",
      c.get("/api/setup/status", headers={"Origin": "http://127.0.0.1:8760"}).status_code == 200)
r = c.post("/api/setup/mail", content='{"password": "' + PW + '", oops', headers=J)
check("bad JSON → 400 without echoing the body", r.status_code == 400 and PW not in r.text, r.text)
check("paperclip not saved by refused calls", not (CONF / "paperclip-token").exists())

# ---------------------------------------------------------------- mail

s = c.get("/api/setup/status").json()
check("status: empty, 4 providers with help", s["accounts"] == [] and len(s["providers"]) == 4
      and all(p["help"] for p in s["providers"]))
r = post("/api/setup/mail", {"provider": "other", "user": "nope", "name": "x", "password": PW})
check("bad email → 400, no secret echoed", r.status_code == 400 and PW not in r.text, r.json().get("detail"))
r = post("/api/setup/mail", {"provider": "other", "user": "a@example.com", "name": "x", "password": PW,
                             "imap": "bad host!", "smtp": "smtp.example.com"})
check("bad IMAP host → 400", r.status_code == 400, r.json().get("detail"))
r = post("/api/setup/mail", {"provider": "gmail", "user": "a@example.com", "name": "x", "password": "  \n "})
check("blank password → 400", r.status_code == 400, r.json().get("detail"))
t0 = time.time()
r = post("/api/setup/mail", {"provider": "other", "user": "a@example.com", "name": "local-other",
                             "password": "ab cd " + PW, "imap": "127.0.0.1", "smtp": "127.0.0.1"})
d = r.json()
check("add 'other' account → saved + tested", r.status_code == 200 and d["account"]["name"] == "local-other"
      and d["test"]["ok"] is False and d["test"]["detail"].startswith("ConnectionRefusedError"), f"{d.get('test')} {time.time()-t0:.1f}s")
check("response never contains the password", PW not in r.text)
sec = CONF / "mail/local-other.secret"
check("secret written mode 600, spaces removed", sec.exists() and mode(sec) == 0o600
      and sec.read_text() == "abcd" + PW + "\n")
check("accounts.json mode 600, dirs 700", mode(CONF / "mail/accounts.json") == 0o600
      and mode(CONF) == 0o700 and mode(CONF / "mail") == 0o700)
check("accounts.json holds no secret", PW not in (CONF / "mail/accounts.json").read_text())
r = post("/api/setup/mail", {"provider": "gmail", "user": "b@example.com", "name": "local-other", "password": PW})
check("duplicate name → 400", r.status_code == 400 and "already exists" in r.json()["detail"])
s = c.get("/api/setup/status")
check("status lists it with credentials, no secret", PW not in s.text and
      s.json()["accounts"][0] == {"name": "local-other", "provider": "other", "user": "a@example.com",
                                  "imap": "127.0.0.1", "smtp": "127.0.0.1", "has_credentials": True})
r = post("/api/setup/mail/test", {"name": "local-other"})
check("test one account", r.status_code == 200 and r.json()["ok"] is False)
check("test unknown account → 404", post("/api/setup/mail/test", {"name": "ghost"}).status_code == 404)

# ---------------------------------------------------------------- Outlook

r = post("/api/setup/mail", {"provider": "outlook", "user": "o@outlook.com", "name": "ol", "client_id": "nope"})
check("outlook: bad client id → 400", r.status_code == 400)
CID = "11111111-2222-3333-4444-555555555555"
r = post("/api/setup/mail", {"provider": "outlook", "user": "o@outlook.com", "name": "ol", "client_id": CID})
check("outlook: saved without a secret, next = sign in", r.status_code == 200 and r.json()["next"] == "outlook-login"
      and not (CONF / "mail/ol.secret").exists())
check("status offers the previous client id", c.get("/api/setup/status").json()["outlook_client_id"] == CID)
real_test_account = mate_setup.test_account
mate_setup.test_account = lambda name: (True, "1 message in inbox")
r = post("/api/setup/outlook/start", {"name": "ol"})
st = r.json()
check("outlook: device code + link shown", st["state"] == "waiting" and st["code"] == "AB12CD34"
      and st["url"] == "https://www.microsoft.com/link", str(st))
for _ in range(50):
    st = c.get("/api/setup/outlook/ol").json()
    if st["state"] in ("ok", "failed"):
        break
    time.sleep(0.2)
check("outlook: sign-in completes and is tested", st["state"] == "ok" and st["detail"] == "1 message in inbox", str(st))
check("status shows the login state", c.get("/api/setup/status").json()["accounts"][1]["login"]["state"] == "ok")
post("/api/setup/mail", {"provider": "outlook", "user": "o2@outlook.com", "name": "bad-ol", "client_id": CID})
st = post("/api/setup/outlook/start", {"name": "bad-ol"}).json()
check("outlook: Microsoft refusal shown", st["state"] == "failed" and "AADSTS700016" in st["detail"], str(st))
post("/api/setup/mail", {"provider": "outlook", "user": "o3@outlook.com", "name": "slow-ol", "client_id": CID})
st = post("/api/setup/outlook/start", {"name": "slow-ol"}).json()
proc = app.OUTLOOK["slow-ol"]._proc
post("/api/setup/outlook/cancel", {"name": "slow-ol"})
time.sleep(0.5)
check("outlook: cancel stops the sign-in", st["state"] == "waiting" and proc.poll() is not None
      and "slow-ol" not in app.OUTLOOK)
check("outlook start on a non-Outlook account → 404", post("/api/setup/outlook/start", {"name": "local-other"}).status_code == 404)
for n in ("ol", "bad-ol", "slow-ol"):
    post("/api/setup/mail/remove", {"name": n})
mate_setup.test_account = real_test_account

# ---------------------------------------------------------------- calendar

check("calendar list before connect → 409", c.get("/api/setup/calendar/list").status_code == 409)
r = post("/api/setup/calendar", {"url": DAV_URL, "user": CAL_USER, "password": "wrong"})
check("calendar: wrong password reported", r.status_code == 200 and r.json()["ok"] is False and "401" in r.json()["detail"], r.json().get("detail", "")[:90])
r = post("/api/setup/calendar", {"url": DAV_URL + "/", "user": CAL_USER, "password": CAL_PW})
d = r.json()
check("calendar: connects, lists calendars", d["ok"] and [x["slug"] for x in d["calendars"]] == ["personal", "family", "work"]
      and d["calendars"][1]["label"] == "Family", str(d["calendars"]))
check("calendar: URL normalised to /remote.php/dav", d["status"]["url"] == DAV_URL + "/remote.php/dav")
check("calendar: secret mode 600, not in response", mode(CONF / "calendar.secret") == 0o600 and CAL_PW not in r.text)
r = post("/api/setup/calendar/choose", {"read": ["personal", "family"], "write": "family"})
check("calendar: choose read/write", r.status_code == 200 and r.json() == {"calendars": ["personal", "family"], "write_calendar": "family"})
check("calendar: bad slug → 400", post("/api/setup/calendar/choose", {"read": ["a b"], "write": "x"}).status_code == 400)
check("calendar: bad URL → 400", post("/api/setup/calendar", {"url": "ftp://x", "user": "a", "password": "b"}).status_code == 400)
ok, line = mate_setup.calendar_test()
check("calendar: caltool events works with the saved config", ok, line)

# ---------------------------------------------------------------- Paperclip

mate_setup.paperclip_test = lambda: (True, "CEO  idle")
r = post("/api/setup/paperclip", {"key": "pc-key-123"})
check("paperclip: saved + tested", r.status_code == 200 and r.json()["ok"] and "pc-key-123" not in r.text)
check("paperclip: token mode 600", mode(CONF / "paperclip-token") == 0o600)
check("paperclip: status connected", c.get("/api/setup/status").json()["paperclip"]["configured"])

# ---------------------------------------------------------------- test everything + remove

r = post("/api/setup/test", {}).json()["results"]
kinds = {(x["kind"], x["name"]): x["ok"] for x in r}
check("test everything: mail + calendar + paperclip", kinds == {("mail", "local-other"): False, ("calendar", "calendar"): True,
                                                                ("paperclip", "paperclip"): True}, str(kinds))
check("remove account deletes its secret", post("/api/setup/mail/remove", {"name": "local-other"}).status_code == 200
      and not sec.exists())
check("remove again → 404", post("/api/setup/mail/remove", {"name": "local-other"}).status_code == 404)
post("/api/setup/paperclip/remove", {})
check("paperclip disconnect", not (CONF / "paperclip-token").exists())

passed = sum(results)
print(f"\n{passed}/{len(results)} passed  (tmp HOME {TMP})")
if passed == len(results):
    import shutil
    shutil.rmtree(TMP, ignore_errors=True)
sys.exit(0 if passed == len(results) else 1)
