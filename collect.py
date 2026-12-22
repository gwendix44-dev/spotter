"""Relève les 20 aéroports (adsb.lol), complète compagnie et trajet (adsbdb), garde 24 h."""
import json, math, os, sys, time, urllib.error, urllib.parse, urllib.request

AIRPORTS = [
 ("LFPB","Le Bourget",48.969,2.441),("LFPG","Paris-CDG",49.010,2.548),("LFPO","Orly",48.723,2.379),
 ("LFRS","Nantes",47.153,-1.611),("LFMN","Nice",43.658,7.216),("LFBO","Toulouse",43.629,1.364),
 ("LFSB","Bâle",47.590,7.529),("LSGG","Genève",46.238,6.109),("LSZH","Zurich",47.458,8.548),
 ("EGLF","Farnborough",51.276,-0.776),("EGLL","Londres-Heathrow",51.470,-0.454),("EGGW","Luton",51.875,-0.368),
 ("EBBR","Bruxelles",50.901,4.484),("EHAM","Amsterdam",52.309,4.764),("EDDF","Francfort",50.033,8.571),
 ("EDDM","Munich",48.354,11.786),("LEMD","Madrid",40.472,-3.561),("LEBL","Barcelone",41.297,2.078),
 ("LIRF","Rome-Fiumicino",41.800,12.239),("LIMC","Milan-Malpensa",45.631,8.728)]
DAY = 86400

def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "spotter-perso (GitHub Actions)"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.load(r)

def nm(a, b, c, d):
    x = (d - b) * math.cos(math.radians((a + c) / 2))
    return math.hypot(c - a, x) * 60

def classify(ac):
    """Retourne (code aéroport, état) ou None."""
    if ac.get("lat") is None or ac.get("category", "").startswith("C"):  # C = véhicules au sol
        return None
    code, dist = min(((c, nm(ac["lat"], ac["lon"], la, lo)) for c, _, la, lo in AIRPORTS), key=lambda x: x[1])
    alt, rate = ac.get("alt_baro"), ac.get("baro_rate", ac.get("geom_rate", 0))
    if alt == "ground":
        return (code, "sol") if dist <= 3 else None
    if not isinstance(alt, (int, float)) or alt > 5000 or dist > 10:
        return None
    if rate <= -300: return (code, "arrivee")
    if rate >= 300: return (code, "depart")
    return None

def update(state, seen, now):
    planes = state.setdefault("planes", {})
    history = state.setdefault("history", {})
    since = state.setdefault("since", now)  # « nouveau » n'a de sens qu'après 7 jours d'historique
    for ac in seen:
        hit = classify(ac)
        hexid = ac.get("hex", "")
        if not hit or not hexid or hexid.startswith("~"):
            continue
        code, status = hit
        key = code + ":" + hexid
        flags = ac.get("dbFlags", 0)
        past = history.setdefault(code, {})
        old = planes.get(key, {})
        planes[key] = {"apt": code, "hex": hexid, "reg": ac.get("r") or old.get("reg", ""),
            "type": ac.get("t") or old.get("type", ""), "call": (ac.get("flight") or "").strip() or old.get("call", ""),
            "status": status, "seen": now, "mil": bool(flags & 1), "ladd": bool(flags & 8),
            "new": old.get("new", hexid not in past and now - since > 7 * DAY)}
        past[hexid] = now
    for k in [k for k, p in planes.items() if now - p["seen"] > DAY]:
        del planes[k]

def routes(state, limit=60):
    cache = state.setdefault("routes", {})
    todo = sorted({p["call"] for p in state["planes"].values() if p["call"] and p["call"] not in cache})
    for call in todo[:limit]:
        try:
            fr = get("https://api.adsbdb.com/v0/callsign/" + urllib.parse.quote(call))["response"]["flightroute"]
            end = lambda e: {"icao": e["icao_code"], "city": e["municipality"]}
            cache[call] = {"airline": (fr.get("airline") or {}).get("name", ""), "from": end(fr["origin"]), "to": end(fr["destination"])}
        except urllib.error.HTTPError as e:
            if e.code == 404: cache[call] = {}
        except Exception as e:
            print("route", call, e, file=sys.stderr)
        time.sleep(0.5)

def export(state, now):
    out = []
    for p in state["planes"].values():
        r = state.get("routes", {}).get(p["call"], {})
        other = None
        if r:  # le trajet n'est affiché que s'il concerne bien cet aéroport
            if p["status"] == "arrivee" and r["to"]["icao"] == p["apt"]: other = r["from"]["city"]
            if p["status"] == "depart" and r["from"]["icao"] == p["apt"]: other = r["to"]["city"]
        out.append({**p, "airline": r.get("airline", ""), "place": other or ""})
    return {"updated": now, "airports": [{"code": c, "name": n} for c, n, _, _ in AIRPORTS], "planes": out}

def main():
    now = int(time.time())
    base = os.environ.get("PAGES_URL", "").rstrip("/")
    state = {}
    if base:
        try: state = get(f"{base}/data/state.json?t={now}")
        except urllib.error.HTTPError as e:
            if e.code != 404: sys.exit(f"Historique illisible ({e.code}) : on garde la version en ligne.")
    seen, ok = [], 0
    for code, _, lat, lon in AIRPORTS:
        try:
            seen += get(f"https://api.adsb.lol/v2/point/{lat}/{lon}/10").get("ac", []); ok += 1
        except Exception as e:
            print(code, e, file=sys.stderr)
        time.sleep(1)
    if not ok:
        sys.exit("Aucun aéroport relevé : on garde la version en ligne.")
    update(state, seen, now)
    routes(state)
    json.dump(state, open("data/state.json", "w"))
    json.dump(export(state, now), open("data/airports.json", "w"), ensure_ascii=False)
    print(ok, "aéroports,", len(state["planes"]), "avions sur 24 h")

if __name__ == "__main__":
    main()
