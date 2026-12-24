"""Facebook page of @transferpacks: list every post, or delete them all. The page itself, its profile and cover pictures stay. Mode = file fb_mode.txt (list / delete)."""
import json, os, sys, time, urllib.error, urllib.parse, urllib.request
G, PAGE, TOK = "https://graph.facebook.com/v27.0", os.environ["TP_FB_PAGE_ID"], os.environ["TP_FB_PAGE_TOKEN"]
MODE = open("fb_mode.txt").read().strip()


def call(path, method="GET", **q):
    url = path if path.startswith("http") else f"{G}/{path}?" + urllib.parse.urlencode({**q, "access_token": TOK})
    try:
        with urllib.request.urlopen(urllib.request.Request(url, method=method), timeout=40) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try: b = json.loads(e.read())
        except Exception: b = {}
        return e.code, b


def every(edge, fields):
    out, (c, d) = [], call(f"{PAGE}/{edge}", fields=fields, limit=50)
    if c != 200: print(edge, "cannot be read:", c, d.get("error", {}).get("message", "")[:200]); return out
    while True:
        out += d.get("data", [])
        n = d.get("paging", {}).get("next")
        if not n or len(out) > 1000: return out
        c, d = call(n)


c, me = call(PAGE, fields="name,username,followers_count,link")
print("PAGE", c, me.get("name"), me.get("username"), me.get("followers_count"))
if "transferpacks" not in (str(me.get("name")) + str(me.get("username"))).lower().replace(" ", ""):
    sys.exit("wrong page, nothing touched")
state = {p["fb"]["id"]: p for p in json.load(open("state/transferpacks.json"))["posts"] if (p.get("fb") or {}).get("id") and not p.get("deleted")}
reels = {x["id"]: x for x in every("video_reels", "id,created_time,description")}
vids = {x["id"]: x for x in every("videos", "id,created_time,description")}
posts = {x["id"]: x for x in every("published_posts", "id,created_time,message,status_type,permalink_url")}
print(f"state {len(state)} | reels {len(reels)} | videos {len(vids)} | posts {len(posts)}")
print("in state but not on the page:", [i for i in state if i not in reels and i not in vids])
for i, x in {**reels, **vids}.items():
    if i not in state: print("video not from the bot:", i, x.get("created_time"), repr((x.get("description") or "")[:70]))
for i, x in posts.items(): print("post", i.split("_")[-1], x.get("created_time", "")[:16], x.get("status_type"), repr((x.get("message") or "").split("\n")[0][:60]), x.get("permalink_url", "")[-40:])
if MODE != "delete": sys.exit(0)

bad = 0
for i in list({**reels, **vids, **{k: 0 for k in state}}):
    c, b = call(i, "DELETE"); g, _ = call(i, fields="id")
    ok = g != 200; bad += not ok
    print("video", i, "deleted" if ok else f"STILL THERE {c} {b.get('error', {}).get('message', '')[:150]}", flush=True)
    time.sleep(1)
for i, x in {x["id"]: x for x in every("published_posts", "id,status_type,message")}.items():
    if x.get("status_type") in ("added_video", "mobile_status_update", "shared_story", "added_photos") and x.get("message"):
        c, b = call(i, "DELETE"); print("post", i.split("_")[-1], c, b.get("error", {}).get("message", "ok")[:150]); time.sleep(1)
print("LEFT: reels", len(every("video_reels", "id")), "videos", len(every("videos", "id")), "posts", len(every("published_posts", "id")), "| failed", bad)
