# 生成每日赛事列表 daily.json
#
# 做法：
# 1. 读 events.json（赛事日历）
# 2. 找出今天正在进行、或者刚结束两天内的赛事
# 3. 去这些赛事的官方 YouTube 频道读“最新视频清单”（RSS，最近 15 个视频）
# 4. 留下标题里有赛事名称、并且是集锦或全场回放的视频
# 5. 没有正在进行的赛事时，改为各官方频道最近两天的集锦
# 6. 另外把几个频道合成一个台（例如“围棋”= 明玥谈棋 + 海峰棋院），写进 mixes.json
#
# 只用 Python 自带的库，不需要 API key。

import json
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone

# 每个频道读两份清单（各是最新 15 个），合在一起：
# 1. 长视频列表（UULF 开头）：没有 Shorts。NBA 这类频道每天发大量 Shorts，只读全部上传的话比赛集锦会被挤掉
# 2. 全部上传：长视频列表里不含首映和直播回放（例如 Tennis TV 的年度集锦、海峰棋院的整盘直播），要从这里补
FEED_URLS = [
    "https://www.youtube.com/feeds/videos.xml?playlist_id=UULF{rest}",
    "https://www.youtube.com/feeds/videos.xml?channel_id=UC{rest}",
]
NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "yt": "http://www.youtube.com/xml/schemas/2015",
    "media": "http://search.yahoo.com/mrss/",
}
MAX_ITEMS = 40          # 列表最多放多少个视频
DAYS_AFTER_END = 2      # 赛事结束后还保留几天
FALLBACK_HOURS = 72     # 没有赛事时，取最近多少小时的视频
FALLBACK_PER_CHANNEL = 6
KEEP_DAYS = 14          # 入选过的视频保留多少天（不是随时在看，6 小时一更新会错过）
MAX_KEEP = 200          # 列表最多保留多少个


def read_feed(url):
    """读一份 RSS 清单，返回 [{id, title, published, is_short}]"""
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        root = ET.fromstring(resp.read())
    videos = []
    for entry in root.findall("atom:entry", NS):
        vid = entry.find("yt:videoId", NS).text
        title = entry.find("atom:title", NS).text or ""
        published = entry.find("atom:published", NS).text
        link = entry.find("atom:link", NS).get("href", "")
        # 预告的直播（还没开播）播放次数是 0，放进节目单也播不了，跳过
        stats = entry.find("media:group/media:community/media:statistics", NS)
        if stats is not None and stats.get("views") == "0":
            continue
        videos.append({
            "id": vid,
            "title": title,
            "published": published,
            "is_short": "/shorts/" in link,
        })
    return videos


def read_channel(channel_id):
    """读一个频道的两份清单，去掉重复的和 Shorts，按上传时间排，最新的在前"""
    rest = channel_id[2:]
    found = {}
    errors = 0
    for url in FEED_URLS:
        try:
            for v in read_feed(url.format(rest=rest)):
                if not v["is_short"] and v["id"] not in found:
                    found[v["id"]] = v
        except Exception as e:
            errors += 1
            print("读取清单失败", url.format(rest=rest), e)
    if errors == len(FEED_URLS):
        raise RuntimeError("两份清单都没读到")
    videos = list(found.values())
    videos.sort(key=lambda x: x["published"], reverse=True)
    return videos


def has_any(text, words):
    text = text.lower()
    for w in words:
        if w.lower() in text:
            return True
    return False


def looks_like_match(title, words):
    """是集锦或全场回放，不是采访、花絮、短视频"""
    if has_any(title, words["exclude_any"]):
        return False
    return has_any(title, words["include_any"])


def offseason_words(d, today):
    """休赛期（例如网球 11-24 到 12-30）额外收年度盘点、十佳球这类视频；日期段可以跨年"""
    off = d.get("offseason")
    if not off:
        return []
    md = today.strftime("%m-%d")
    if off["from"] <= off["to"]:
        inside = off["from"] <= md <= off["to"]
    else:
        inside = md >= off["from"] or md <= off["to"]
    return off["include_any"] if inside else []


def unwanted_women_basketball(sport, title, words):
    """女子篮球不要，除非是中国队的比赛"""
    if sport != "篮球":
        return False
    if not has_any(title, words.get("women_any", [])):
        return False
    return not has_any(title, words.get("china_any", []))


def same_game_key(title):
    """同一场比赛的普通版和加长版，去掉 EXTENDED 字样后标题一样"""
    t = title.lower()
    t = t.replace("extended:", "").replace("extended", "")
    return " ".join(t.split())


def kind_of(title):
    t = title.lower()
    if "full match" in t or ("full game" in t and "highlights" not in t):
        return "全场"
    return "集锦"


def main():
    with open("events.json", encoding="utf-8") as f:
        cal = json.load(f)
    words = cal["words"]
    now = datetime.now(timezone.utc)
    today = now.date()

    cache = {}

    def channel_videos(cid):
        if cid not in cache:
            try:
                cache[cid] = read_channel(cid)
            except Exception as e:
                print("读取频道失败", cid, e)
                cache[cid] = []
        return cache[cid]

    build_mixes(cal, channel_videos)

    items = []
    seen = set()      # 已经收进来的视频 ID
    games = set()     # 已经收进来的比赛（同一场只留一个版本）
    active = []

    # 正在进行（或刚结束两天内）的赛事
    for ev in cal["events"]:
        start = datetime.strptime(ev["start"], "%Y-%m-%d").date()
        end = datetime.strptime(ev["end"], "%Y-%m-%d").date()
        if not (start <= today <= end + timedelta(days=DAYS_AFTER_END)):
            continue
        active.append(ev["name_zh"])
        for cid in ev["channels"]:
            for v in channel_videos(cid):
                if v["id"] in seen or v["is_short"]:
                    continue
                if not has_any(v["title"], ev["match_any"]):
                    continue
                if not looks_like_match(v["title"], words):
                    continue
                if unwanted_women_basketball(ev["sport"], v["title"], words):
                    continue
                # 只要赛事开始以后上传的
                pub = datetime.fromisoformat(v["published"].replace("Z", "+00:00"))
                if pub.date() < start:
                    continue
                key = same_game_key(v["title"])
                if key in games:
                    continue
                games.add(key)
                seen.add(v["id"])
                items.append({
                    "id": v["id"],
                    "title": v["title"],
                    "sport": ev["sport"],
                    "event": ev["name_zh"],
                    "kind": kind_of(v["title"]),
                    "published": v["published"],
                })

    # 没有赛事视频时：各官方频道最近两天的集锦
    if len(items) == 0:
        since = now - timedelta(hours=FALLBACK_HOURS)
        for d in cal["defaults"]:
            count = 0
            include = d["include_any"] + offseason_words(d, today)
            for v in channel_videos(d["channel"]):
                if count >= FALLBACK_PER_CHANNEL:
                    break
                if v["id"] in seen or v["is_short"]:
                    continue
                pub = datetime.fromisoformat(v["published"].replace("Z", "+00:00"))
                if pub < since:
                    continue
                if has_any(v["title"], words["exclude_any"]):
                    continue
                if not has_any(v["title"], include):
                    continue
                if unwanted_women_basketball(d["sport"], v["title"], words):
                    continue
                key = same_game_key(v["title"])
                if key in games:
                    continue
                games.add(key)
                seen.add(v["id"])
                count = count + 1
                items.append({
                    "id": v["id"],
                    "title": v["title"],
                    "sport": d["sport"],
                    "event": d["channel_name"] + " 最新集锦",
                    "kind": kind_of(v["title"]),
                    "published": v["published"],
                })

    # 最新的排在前面
    items.sort(key=lambda x: x["published"], reverse=True)
    items = items[:MAX_ITEMS]

    # 把以前入选过、还在 14 天内的视频接着留在列表里
    try:
        with open("daily.json", encoding="utf-8") as f:
            old = json.load(f)
    except (OSError, ValueError):
        old = {}
    items = keep_recent(items, old.get("items", []), words, now)

    out = {
        "date": today.isoformat(),
        "generated": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "events": active,
        "items": items,
    }
    # 视频和赛事都没变，就不改文件，免得每 6 小时都多一条没意义的提交
    if old.get("items") == items and old.get("events") == active:
        print("列表没有变化")
        return
    with open("daily.json", "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print("赛事：", active, "视频数：", len(items))


def keep_recent(new_items, old_items, words, now):
    """新挑出的视频 + 以前入选过的视频（上传 14 天内），去掉重复，新到旧排列"""
    limit = now - timedelta(days=KEEP_DAYS)
    out = []
    ids = set()
    games = set()
    for it in new_items + old_items:
        if it["id"] in ids:
            continue
        pub = datetime.fromisoformat(it["published"].replace("Z", "+00:00"))
        if pub < limit:
            continue
        # 规则改过的话，旧视频也按新规则再筛一遍
        if has_any(it["title"], words["exclude_any"]):
            continue
        if unwanted_women_basketball(it["sport"], it["title"], words):
            continue
        key = same_game_key(it["title"])
        if key in games:
            continue
        ids.add(it["id"])
        games.add(key)
        out.append(it)
    out.sort(key=lambda x: x["published"], reverse=True)
    return out[:MAX_KEEP]


def build_mixes(cal, channel_videos):
    """把几个频道的最新视频合在一起，按上传时间排，最新的在前"""
    out = {}
    for mix in cal.get("mixes", []):
        items = []
        for ch in mix["channels"]:
            for v in channel_videos(ch["channel"]):
                if v["is_short"]:
                    continue
                items.append({
                    "id": v["id"],
                    "title": v["title"],
                    "from": ch["channel_name"],
                    "published": v["published"],
                })
        items.sort(key=lambda x: x["published"], reverse=True)
        out[mix["id"]] = {"name": mix["name"], "items": items}
    # 某个频道这次没读到（items 变少很多），就不覆盖旧文件
    try:
        with open("mixes.json", encoding="utf-8") as f:
            old = json.load(f)
    except (OSError, ValueError):
        old = {}
    for k in list(out.keys()):
        if len(out[k]["items"]) == 0 and k in old:
            out[k] = old[k]
    if old == out:
        print("合成台没有变化")
        return
    with open("mixes.json", "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print("合成台：", {k: len(v["items"]) for k, v in out.items()})


if __name__ == "__main__":
    main()
