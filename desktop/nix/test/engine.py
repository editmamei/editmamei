"""Engine check for the Nix VM test: runs `editmamei-engine` from PATH (the profile's link) as an MCP server, has GIMP
open a photo, brighten it and export it, and checks the export is brighter. Exits non-zero on any failure."""
import json, re, subprocess, sys, time
from PIL import Image, ImageStat

src, out = "/tmp/engine-in.png", "/tmp/engine-out.png"
Image.new("RGB", (64, 48), (60, 90, 120)).save(src)
p = subprocess.Popen(["editmamei-engine"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
n = 0


def rpc(method, params=None, notify=False):
    global n
    msg = {"jsonrpc": "2.0", "method": method}
    if params is not None:
        msg["params"] = params
    if not notify:
        n += 1
        msg["id"] = n
    p.stdin.write(json.dumps(msg) + "\n")
    p.stdin.flush()
    if notify:
        return None
    while True:
        line = p.stdout.readline()
        if not line:
            sys.exit("the engine ended")
        m = json.loads(line)
        if m.get("id") == n:
            return m


def tool(name, args):
    r = rpc("tools/call", {"name": name, "arguments": args}).get("result", {})
    print("==", name, json.dumps(r.get("structuredContent") or r.get("content"))[:400], flush=True)
    if r.get("isError"):
        sys.exit(f"{name} failed")
    text = " ".join(c.get("text", "") for c in r.get("content", []) if c.get("type") == "text")
    return {**(r.get("structuredContent") or {}), "_text": text}


rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "nix-test", "version": "1"}})
rpc("notifications/initialized", notify=True)
names = [t["name"] for t in rpc("tools/list")["result"]["tools"]]
print("tools:", len(names), flush=True)
for want in ("gimp_ping", "gimp_open_document", "gimp_add_adjustment", "gimp_export"):
    if want not in names:
        sys.exit(f"{want} is not listed")
deadline = time.time() + 600
while True:
    ping = tool("gimp_ping", {})
    if ping.get("connected"):
        break
    if time.time() > deadline:
        sys.exit("GIMP did not start")
    time.sleep(15)
opened = tool("gimp_open_document", {"file_path": src})
found = re.search(r"as image (\d+)", opened["_text"])
image = opened.get("image") if isinstance(opened.get("image"), int) else (int(found.group(1)) if found else None)
if image is None:
    sys.exit("no image id")
tool("gimp_add_adjustment", {"image": image, "type": "exposure", "exposure": 1})
tool("gimp_export", {"image": image, "file_path": out})
before = ImageStat.Stat(Image.open(src).convert("L")).mean[0]
after = ImageStat.Stat(Image.open(out).convert("L")).mean[0]
print(f"mean {before:.1f} -> {after:.1f}", flush=True)
if after <= before + 10:
    sys.exit("the export is not brighter")
p.stdin.close()
try:
    p.wait(30)
except subprocess.TimeoutExpired:
    p.kill()
print("engine passed", flush=True)
