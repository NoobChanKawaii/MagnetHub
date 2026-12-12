#!/usr/bin/env python3
"""背景の長尺映像カタログ（site/static/bg-long.js）を Wikimedia Commons から作る。

v36 追加2/3: 短いクリップの寄せ集めではなく、1本が数分続く自然の映像を優先する。
- 条件: 横長・高さ720以上・90秒以上・自由ライセンス（CC0/PD/CC BY/CC BY-SA）・VP9 トランスコードあり。
- 取得は公開 API の検索結果だけ（個人情報なし）。アプリは必要時に1本だけ upload.wikimedia.org から再生する。
使い方: python3 app/tools/make-bg-long.py [--min-sec 120] [--out site/static/bg-long.js]
        （--exclude 除外ファイル名一覧.txt で目視で外したものを除ける）
"""
import argparse, html, json, re, sys, time, urllib.parse, urllib.request

API = "https://commons.wikimedia.org/w/api.php"
UA = "MagnetHub-bg-catalog/1.0 (offline catalog builder)"
# カテゴリ（bg-player.js の CAT_LABELS のキーに合わせる）→ 検索語
CATS = {
    "waterfall": ["waterfall"], "forest": ["forest", "woods trees wind"], "ocean": ["ocean waves", "sea waves beach"],
    "cloud": ["clouds timelapse", "cloud time-lapse"], "aurora": ["aurora borealis"], "mountain": ["mountains landscape", "alps"],
    "river": ["river stream", "creek"], "snow": ["snowfall", "snow landscape"], "rain": ["rain nature"],
    "desert": ["desert dunes"], "glacier": ["glacier iceberg"], "volcano": ["volcano lava"],
    "underwater": ["underwater coral reef", "underwater fish"], "stars": ["night sky stars timelapse", "milky way timelapse"],
    "meadow": ["meadow flowers wind"], "jungle": ["rainforest"], "fog": ["fog mist landscape"], "landscape": ["landscape drone aerial", "nature 4K"],
    "island": ["island aerial"], "sky": ["sunset timelapse", "sunrise timelapse"],
}
FREE = re.compile(r"^(CC0|Public domain|PD|CC BY(-SA)? [0-9.]+)", re.I)
# 人物・講演・報道など「背景向きでない」ものを題名で除く
NG = re.compile(r"interview|lecture|speech|talk|news|press|conference|tutorial|presentation|wikimania|wikipedia|"
                r"protest|parade|concert|song|music video|trailer|game|gameplay|minecraft|animation|animated|"
                r"simulation|rendering|render|cgi|cartoon|map|slideshow|slide show|documentary|episode|"
                r"\bfilm\b|movie|police|war|military|fire|explosion|accident|crash|car\b|train|bus\b|airport|"
                r"surgery|medical|dissection|church|mass\b|funeral|wedding|kid|child|girl|boy|people|crowd", re.I)
KEYS = [480, 720, 1080, 2160]


def get(params):
    q = urllib.parse.urlencode({**params, "format": "json", "formatversion": "2"})
    for i in range(4):
        try:
            req = urllib.request.Request(API + "?" + q, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except Exception as e:  # 一時的な失敗は少し待って再試行
            print("retry", e, file=sys.stderr)
            time.sleep(2 + i * 3)
    raise SystemExit("API に接続できません")


def text(v):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", str(v or "")))).strip()


def search(term, pages=6):
    out = []
    for p in range(pages):
        d = get({"action": "query", "generator": "search", "gsrnamespace": 6, "gsrlimit": 50, "gsroffset": p * 50,
                 "gsrsearch": f"{term} filetype:video fileh:>719",
                 "prop": "videoinfo", "viprop": "size|mime|url|derivatives|extmetadata",
                 "viextmetadatafilter": "LicenseShortName|Artist"})
        out += (d.get("query") or {}).get("pages") or []
        if "continue" not in d:
            break
        time.sleep(0.5)
    return out


def entry(page, min_sec):
    vi = (page.get("videoinfo") or [None])[0]
    if not vi:
        return None
    title = page["title"][5:]
    w, h, dur = vi.get("width") or 0, vi.get("height") or 0, float(vi.get("duration") or 0)
    lic = text((vi.get("extmetadata") or {}).get("LicenseShortName", {}).get("value"))
    if w <= h or h < 720 or dur < min_sec or dur > 3 * 3600 or not FREE.match(lic) or NG.search(title):
        return None
    m = re.match(r"https://upload\.wikimedia\.org/wikipedia/commons/([0-9a-f]/[0-9a-f]{2})/", vi.get("url", ""))
    if not m:
        return None
    have = 0
    for dv in vi.get("derivatives") or []:
        k = re.search(r"\.(\d+)p\.vp9\.webm$", dv.get("src", ""))
        if k and int(k.group(1)) in KEYS:
            have |= 1 << KEYS.index(int(k.group(1)))
    if not have:  # トランスコードが無いものは除く
        return None
    artist = text((vi.get("extmetadata") or {}).get("Artist", {}).get("value"))[:60]
    return {"hash": m.group(1), "name": title, "mask": have, "sec": round(dur), "lic": lic, "by": artist}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--min-sec", type=int, default=90)
    ap.add_argument("--out", default="site/static/bg-long.js")
    ap.add_argument("--exclude", default="")
    ap.add_argument("--json", default="")
    a = ap.parse_args()
    excl = set()
    if a.exclude:
        excl = {l.strip() for l in open(a.exclude, encoding="utf-8") if l.strip()}
    cats = list(CATS)
    found = {}
    for ci, cat in enumerate(cats):
        for term in CATS[cat]:
            for pg in search(term):
                e = entry(pg, a.min_sec)
                if not e or e["name"] in excl:
                    continue
                found.setdefault(e["name"], {**e, "cats": set()})["cats"].add(ci)
            print(cat, term, len(found), file=sys.stderr)
    rows = sorted(found.values(), key=lambda e: e["name"])
    if a.json:
        json.dump([{**e, "cats": sorted(e["cats"])} for e in rows], open(a.json, "w"), ensure_ascii=False, indent=0)
    vids = [[e["hash"], e["name"], e["mask"], e["sec"], sorted(e["cats"]), e["lic"], e["by"]] for e in rows]
    js = ("/* 背景の長尺映像カタログ（v36 追加2/3）: Wikimedia Commons の自由ライセンス映像（90秒以上・横長・720p以上）。\n"
          "   app/tools/make-bg-long.py で生成。映像本体は同梱せず、必要時に1本だけ upload.wikimedia.org から取得する。\n"
          "   形式: [ハッシュ路, ファイル名, 画質ビット(1=480,2=720,4=1080,8=2160), 秒, [カテゴリ番号], ライセンス, 作者]\n"
          "   URL: https://upload.wikimedia.org/wikipedia/commons/transcoded/<ハッシュ路>/<名>/<名>.<高さ>p.vp9.webm */\n"
          "window.MH_BG_LONG_CATS = " + json.dumps(cats) + ";\n"
          "window.MH_BG_LONG = " + json.dumps(vids, ensure_ascii=False, separators=(",", ":")) + ";\n")
    open(a.out, "w", encoding="utf-8").write(js)
    print("wrote", a.out, len(vids), "videos", file=sys.stderr)


if __name__ == "__main__":
    main()
