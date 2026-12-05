"""Render-helper check for the Nix VM test: python3 helper.py <helper> <tag>. Exits non-zero on any failure."""
import base64, json, os, subprocess, sys, tempfile, time

helper, tag = sys.argv[1], sys.argv[2]
ORIGIN = "http://compose.local"
CSP = ("default-src 'none'; img-src http://compose.local data:; style-src 'unsafe-inline'; script-src 'none'; "
       "connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'")
DOC = """<!doctype html><html><body style="margin:0;width:400px;height:300px;background:linear-gradient(90deg,#c00,#00c)">
<div id="box" style="width:80px;height:80px;background:#fff;animation:move 1s linear infinite"></div>
<style>@keyframes move{from{transform:translateX(0)}to{transform:translateX(300px)}}</style>
<img src="https://example.com/leak.png" width="10" height="10"></body></html>"""

work = tempfile.mkdtemp(prefix=f"helper-{tag}-")
p = subprocess.Popen([helper], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, cwd=work)
n = 0


def call(msg):
    global n
    n += 1
    msg["id"] = n
    p.stdin.write(json.dumps(msg) + "\n")
    p.stdin.flush()
    while True:
        line = p.stdout.readline()
        if not line:
            sys.exit(f"{tag}: the helper ended: {p.stderr.read()[-3000:]}")
        v = json.loads(line)
        if v.get("id") == n:
            return v


def need(ok, what, v):
    print(tag, what, json.dumps(v)[:300], flush=True)
    if not ok:
        sys.exit(f"{tag}: {what} failed")


t = time.time()
r = call({"op": "open", "document": DOC, "width": 400, "height": 300, "scale": 1.0, "origin": ORIGIN, "csp": CSP,
          "assets": {}, "timeoutMs": 120000, "seal": True})
need(r.get("ok"), f"open ({time.time() - t:.1f} s)", r)
c = call({"op": "capture"})
png = base64.b64decode(c.get("result", {}).get("png", ""))
need(png[:8] == b"\x89PNG\r\n\x1a\n" and len(png) > 1000, "capture", {"bytes": len(png)})
s = call({"op": "sealed"})
need(s.get("ok"), "sealed", s)
seek = "(document.getAnimations().forEach(a=>{a.pause();a.currentTime=__T__*1000}), new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(1)))))"
v = call({"op": "record", "out": "a.mp4", "format": "mp4", "fps": 10, "from": 0, "to": 1, "seek": seek, "timeoutMs": 300000})
need(v.get("ok") and os.path.getsize(os.path.join(work, "a.mp4")) > 1000, "record", v)
j = call({"op": "join", "parts": ["a.mp4"], "out": "b.mp4"})
need(j.get("ok") and j.get("result", {}).get("frames") == 10, "join", j)
call({"op": "close"})
p.stdin.close()
p.wait(30)
print(tag, "passed", flush=True)
