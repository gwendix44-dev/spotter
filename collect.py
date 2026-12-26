"""Relève les avions d'Europe de l'Ouest (adsb.lol) et en déduit, pour chaque aéroport de la zone,
les décollages, les atterrissages et les avions vus au sol sur 24 h.

Un relevé = une photo de toutes les positions. D'un relevé à l'autre, l'état de chaque avion
(au sol, en montée, en descente, disparu) permet de dater ses mouvements à quelques minutes près.
"""
import csv, json, math, os, re, sys, time, urllib.error, urllib.request

DAY = 86400
UA = {"User-Agent": "spotter (github.com/gwendix44-dev/spotter)"}
KEY = os.environ.get("ADSB_LOL_KEY", "")
REF = "cache"
OUT = "data"
RADIUS = 250  # milles nautiques, le maximum accepté par adsb.lol
ZONES = [("Ouest", 47.3, -1.5), ("Paris", 49.2, 2.6), ("Londres", 52.0, -1.2), ("Benelux", 51.4, 6.3),
         ("Alpes", 46.8, 7.6), ("Sud", 43.6, 2.6), ("Madrid", 40.5, -3.8), ("Italie", 44.6, 10.6),
         ("Rome", 41.6, 13.4), ("Munich", 48.6, 12.4)]
REFS = {
    "airports.csv": ("https://davidmegginson.github.io/ourairports-data/airports.csv", 7 * DAY),
    "runways.csv": ("https://davidmegginson.github.io/ourairports-data/runways.csv", 7 * DAY),
    "routes.csv": ("https://vrs-standing-data.adsb.lol/routes.csv", DAY),
    "aircraft.csv.gz": ("https://raw.githubusercontent.com/wiedehopf/tar1090-db/csv/aircraft.csv.gz", 7 * DAY),
    "airlines.csv": ("https://raw.githubusercontent.com/vradarserver/standing-data/main/airlines/schema-01/airlines.csv", 7 * DAY),
}
# Aéroports utilisés par le robot d'alertes pour « approche ».
AIRPORTS = [
 ("LFPB","Le Bourget",48.969,2.441),("LFPG","Paris-CDG",49.010,2.548),("LFPO","Orly",48.723,2.379),
 ("LFRS","Nantes",47.153,-1.611),("LFMN","Nice",43.658,7.216),("LFBO","Toulouse",43.629,1.364),
 ("LFSB","Bâle",47.590,7.529),("LSGG","Genève",46.238,6.109),("LSZH","Zurich",47.458,8.548),
 ("EGLF","Farnborough",51.276,-0.776),("EGLL","Londres-Heathrow",51.470,-0.454),("EGGW","Luton",51.875,-0.368),
 ("EBBR","Bruxelles",50.901,4.484),("EHAM","Amsterdam",52.309,4.764),("EDDF","Francfort",50.033,8.571),
 ("EDDM","Munich",48.354,11.786),("LEMD","Madrid",40.472,-3.561),("LEBL","Barcelone",41.297,2.078),
 ("LIRF","Rome-Fiumicino",41.800,12.239),("LIMC","Milan-Malpensa",45.631,8.728)]

# Seuils de détection, par taille d'aéroport : L grand, M moyen, S petit terrain.
GROUND_KM = {"L": 4.5, "M": 3.0, "S": 1.5}
AIR_KM = {"L": 30, "M": 25, "S": 8}
AIR_FT = {"L": 6000, "M": 5000, "S": 2000}
WEIGHT = {"L": 1.0, "M": 1.5, "S": 4.0}
KEEP_AIR = 3 * 3600      # mémoire d'un avion en vol
GROUND_GAP = 90 * 60     # un avion vu au sol puis en vol dans ce délai a décollé de là
LANDING_GAP = 40 * 60    # un avion vu en vol puis au sol dans ce délai vient d'atterrir
SAME = 2 * 3600          # deux mouvements identiques dans ce délai n'en font qu'un


def get(url, headers=None):
    req = urllib.request.Request(url, headers={**UA, **(headers or {})})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def nm(a, b, c, d):
    """Distance en milles nautiques (compatibilité avec alerts.py)."""
    return km(a, b, c, d) / 1.852


def km(a, b, c, d):
    x = math.radians(d - b) * math.cos(math.radians((a + c) / 2))
    return math.hypot(math.radians(c - a), x) * 6371


def bearing(a, b, c, d):
    """Cap de (a, b) vers (c, d), en degrés."""
    y = math.sin(math.radians(d - b)) * math.cos(math.radians(c))
    x = math.cos(math.radians(a)) * math.sin(math.radians(c)) - math.sin(math.radians(a)) * math.cos(math.radians(c)) * math.cos(math.radians(d - b))
    return math.degrees(math.atan2(y, x)) % 360


def gap(a, b):
    return abs((a - b + 180) % 360 - 180)


# ---------- Référentiels ----------

def ref(name):
    path = ref_path(name)
    return open(path, encoding="utf-8-sig", newline="")


def ref_path(name):
    """Télécharge un référentiel s'il manque ou a expiré, et renvoie son chemin."""
    url, ttl = REFS[name]
    path = os.path.join(REF, name)
    if not os.path.exists(path) or time.time() - os.path.getmtime(path) > ttl:
        os.makedirs(REF, exist_ok=True)
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=120) as r, open(path + ".part", "wb") as f:
                f.write(r.read())
            os.replace(path + ".part", path)
        except Exception as e:
            if not os.path.exists(path):
                raise
            print("référentiel non rafraîchi :", name, e, file=sys.stderr)
    return path


def num(v, default=None):
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


class World:
    """Aéroports de la zone (avec pistes), noms de tous les aéroports, trajets et compagnies."""

    def __init__(self):
        self.names, self.airports, self.grid, self.everywhere = {}, {}, {}, []
        kinds = {"large_airport": "L", "medium_airport": "M", "small_airport": "S"}
        for r in csv.DictReader(ref("airports.csv")):
            code = r["ident"]
            if not re.fullmatch(r"[A-Z]{4}", code) or r["type"] not in kinds:
                continue
            lat, lon = num(r["latitude_deg"]), num(r["longitude_deg"])
            self.names[code] = (r["name"], r["municipality"], r["iata_code"], r["iso_country"])
            if lat is not None:
                self.everywhere.append((code, lat, num(r["longitude_deg"]), r["type"]))
            if lat is None or not any(km(lat, lon, la, lo) < RADIUS * 1.852 + 40 for _, la, lo in ZONES):
                continue
            self.airports[code] = {"code": code, "typ": kinds[r["type"]], "lat": lat, "lon": lon,
                                   "elev": num(r["elevation_ft"], 0), "rwy": [], "sched": r["scheduled_service"] == "yes"}
            self.grid.setdefault((int(lat * 2 // 1), int(lon * 2 // 1)), []).append(code)
        for r in csv.DictReader(ref("runways.csv")):
            a = self.airports.get(r["airport_ident"])
            if not a or r["closed"] == "1":
                continue
            h = num(r["le_heading_degT"])
            if h is None:
                p = [num(r[k]) for k in ("le_latitude_deg", "le_longitude_deg", "he_latitude_deg", "he_longitude_deg")]
                if None not in p:
                    h = bearing(*p)
            if h is not None:
                a["rwy"].append(h % 180)
        self.routes = {}
        for r in csv.DictReader(ref("routes.csv")):
            if r["AirportCodes"]:
                self.routes[r["Callsign"]] = r["AirportCodes"].split("-")
        self.airlines = {r["ICAO"]: r["Name"] for r in csv.DictReader(ref("airlines.csv")) if r["ICAO"]}

    def near(self, lat, lon, limit_km):
        cy, cx = int(lat * 2 // 1), int(lon * 2 // 1)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for code in self.grid.get((cy + dy, cx + dx), ()):
                    a = self.airports[code]
                    d = km(lat, lon, a["lat"], a["lon"])
                    if d <= limit_km:
                        yield a, d

    def iata(self, code):
        """Code OACI d'un aéroport à partir de son code IATA (« NTE » -> « LFRS »)."""
        if not hasattr(self, "_iata"):
            self._iata = {}
            for icao, (name, town, ia, country) in self.names.items():
                if ia and (ia not in self._iata or icao[:1] != "K"):
                    self._iata[ia] = icao
        return self._iata.get(code.upper())

    def coord(self, code):
        """Position d'un aéroport (code OACI), partout dans le monde."""
        if not hasattr(self, "_coords"):
            self._coords = {c: (la, lo) for c, la, lo, _ in self.everywhere if lo is not None}
        return self._coords.get(code)

    def nearest(self, lat, lon, limit_km):
        """Aéroport le plus proche dans le monde entier (les petits terrains seulement tout près)."""
        best = None
        for code, la, lo, typ in self.everywhere:
            if abs(la - lat) > 1 or lo is None:
                continue
            d = km(lat, lon, la, lo) * (1 if typ != "small_airport" else 3)
            if d <= limit_km and (best is None or d < best[0]):
                best = (d, code)
        return best[1] if best else None

    def ground(self, lat, lon):
        best = min(((d / GROUND_KM[a["typ"]], a) for a, d in self.near(lat, lon, 5) if d <= GROUND_KM[a["typ"]]),
                   key=lambda x: x[0], default=None)
        return best[1]["code"] if best else None

    def airborne(self, ac, mode, route):
        """Aéroport le plus plausible pour un avion bas en montée (dep) ou en descente (arr)."""
        lat, lon, alt, trk = ac["lat"], ac["lon"], ac["alt"], ac["trk"]
        best = None
        for a, d in self.near(lat, lon, 30):
            t = a["typ"]
            height = alt - a["elev"]
            if d > AIR_KM[t] or not -500 < height <= AIR_FT[t]:
                continue
            if ac.get("big") and (t == "S" or not a["sched"]) and not (route and a["code"] in route):
                weight_extra = 3.0  # un gros porteur va rarement sur un terrain sans ligne régulière
            else:
                weight_extra = 1.0
            if trk is not None and d > 5:
                to_field = bearing(lat, lon, a["lat"], a["lon"])
                heading = to_field if mode == "arr" else (to_field + 180) % 360
                if gap(trk, heading) > 60:
                    continue
            score = d * WEIGHT[t] * weight_extra
            if trk is not None and a["rwy"] and min(gap(trk % 180, h) for h in a["rwy"]) < 15:
                score *= 0.6
            if route and a["code"] in route:
                score *= 0.3
            if best is None or score < best[0]:
                best = (score, a["code"])
        return best[1] if best else None

    def short(self, code):
        """Nom court et parlant d'un aéroport : « Milan Malpensa » plutôt que la commune « Ferno »."""
        n = self.names.get(code)
        if not n:
            return ""
        clean = lambda s: re.sub(r"\s+", " ", re.sub(r"\b(International|Airport|Airfield|Aerodrome|Air Base|Regional)\b", "", s)).strip(" -/")
        inner = re.search(r"\((.*?)\)", n[0])
        name = clean(inner.group(1)) if inner else clean(re.sub(r"\(.*?\)", "", n[0]))
        return name if 0 < len(name) <= 24 else city(n[1]) or name

    def airline(self, call):
        m = re.fullmatch(r"([A-Z]{3})\d[A-Z0-9]*", call or "")
        return self.airlines.get(m.group(1), "") if m else ""


# ---------- Relevé ----------

def snapshot():
    """Positions de toutes les zones ; renvoie (avions par hex, zones réussies)."""
    seen, ok = {}, []
    headers = {"x-api-key": KEY} if KEY else {}
    for i, (name, lat, lon) in enumerate(ZONES):
        try:
            data = get(f"https://api.adsb.lol/v2/point/{lat}/{lon}/{RADIUS}", headers)
        except urllib.error.HTTPError as e:
            print("zone", name, "refusée :", e.code, file=sys.stderr)
            if e.code == 429:
                break  # quota du jour atteint pour cette adresse : inutile d'insister
            continue
        except Exception as e:
            print("zone", name, "injoignable :", type(e).__name__, file=sys.stderr)
            continue
        ok.append(i)
        for a in data.get("ac", []):
            hexid = a.get("hex", "")
            if not hexid or hexid.startswith("~") or a.get("lat") is None or a.get("seen_pos", 99) > 60:
                continue
            if str(a.get("category", "")).startswith("C"):  # véhicules et obstacles au sol
                continue
            if hexid not in seen or a.get("seen_pos", 99) < seen[hexid].get("seen_pos", 99):
                seen[hexid] = a
        time.sleep(1)
    return seen, ok


def worldwide():
    """Avions militaires et LADD (dont la plupart des jets d'État) en vol partout dans le monde."""
    out = {}
    headers = {"x-api-key": KEY} if KEY else {}
    for kind in ("mil", "ladd"):
        try:
            for a in get(f"https://api.adsb.lol/v2/{kind}", headers).get("ac", []):
                alt = a.get("alt_geom") if isinstance(a.get("alt_geom"), (int, float)) else a.get("alt_baro")
                if a.get("hex") and isinstance(a.get("alt_baro"), (int, float)) and a.get("seen_pos", 999) < 120:
                    out[a["hex"].lower()] = [None, alt, (a.get("flight") or "").strip()]
        except Exception as e:
            print("liste", kind, "indisponible :", type(e).__name__, file=sys.stderr)
        time.sleep(1)
    return out


def normal(a):
    baro, geom = a.get("alt_baro"), a.get("alt_geom")
    ground = baro == "ground"
    alt = 0 if ground else geom if isinstance(geom, (int, float)) else baro if isinstance(baro, (int, float)) else None
    rate = a.get("baro_rate", a.get("geom_rate")) or 0
    return {"lat": a["lat"], "lon": a["lon"], "g": ground, "alt": alt, "vr": rate,
            "trk": a.get("track", a.get("true_heading")), "r": a.get("r", ""), "ty": a.get("t", ""),
            "c": (a.get("flight") or "").strip(), "f": a.get("dbFlags", 0),
            "big": a.get("category") in ("A3", "A4", "A5")}


class Tracker:
    def __init__(self, world, state, now):
        self.w, self.s, self.now = world, state, now
        self.ac = state.setdefault("ac", {})
        self.gnd = state.setdefault("gnd", {})
        self.ev = state.setdefault("ev", [])
        self.hist = state.setdefault("hist", {})
        self.since = state.setdefault("since", now)
        self.by_hex = {}
        for e in self.ev:
            self.by_hex.setdefault(e["h"], []).append(e)

    def touch(self, apt, hexid, t):
        self.hist.setdefault(apt, {})[hexid] = t // DAY

    def other_end(self, route, apt, kind):
        if not route or apt not in route:
            return ""
        i = route.index(apt)
        j = i + 1 if kind == "d" else i - 1
        return route[j] if 0 <= j < len(route) else ""

    def add(self, kind, apt, hexid, info, t, est):
        mine = self.by_hex.setdefault(hexid, [])
        for e in mine:
            if e["k"] == kind and abs(e["t"] - t) < SAME:
                if e["ap"] == apt:
                    if not est and e.get("e"):
                        e.pop("e")
                    return e
                if kind == "a" and not est and e.get("e") and t - e["t"] < LANDING_GAP:
                    e["ap"] = apt  # l'avion s'est posé ailleurs que prévu : on corrige
                    e.pop("e")
                    e["o"] = self.other_end(self.w.routes.get(e["c"]), apt, kind)
                    return e
            if kind == "d" and e["k"] == "a" and e["ap"] == apt and 0 <= t - e["t"] < 15 * 60:
                return None  # remise des gaz ou tour de piste, pas un départ
        new = hexid not in self.hist.get(apt, {}) and t - self.since > 7 * DAY
        e = {"k": kind, "ap": apt, "t": int(t), "h": hexid, "r": info["r"], "ty": info["ty"], "c": info["c"],
             "f": info["f"], "o": self.other_end(self.w.routes.get(info["c"]), apt, kind)}
        if est:
            e["e"] = 1
        if new:
            e["n"] = 1
        self.ev.append(e)
        mine.append(e)
        self.touch(apt, hexid, t)
        return e

    def see(self, hexid, a):
        now, prev = self.now, self.ac.get(hexid)
        if prev and now - prev["t"] > KEEP_AIR and not prev["g"]:
            prev = None
        route = self.w.routes.get(a["c"])
        state = {"t": now, "lat": a["lat"], "lon": a["lon"], "g": a["g"], "alt": a["alt"], "vr": a["vr"],
                 "trk": a["trk"], "r": a["r"], "ty": a["ty"], "c": a["c"], "f": a["f"], "ap": ""}
        if a["g"]:
            apt = self.w.ground(a["lat"], a["lon"])
            if apt:
                g = self.gnd.get(hexid)
                if g and g["ap"] == apt:
                    g.update(t1=now, r=a["r"] or g["r"], ty=a["ty"] or g["ty"], c=a["c"] or g["c"])
                else:
                    self.gnd[hexid] = {"ap": apt, "t0": now, "t1": now, "r": a["r"], "ty": a["ty"], "c": a["c"], "f": a["f"]}
                self.touch(apt, hexid, now)
                if prev and not prev["g"] and now - prev["t"] <= LANDING_GAP:
                    self.add("a", apt, hexid, a, prev["t"] if prev.get("ap") == apt else now, False)
        elif a["alt"] is not None:
            g = self.gnd.pop(hexid, None)
            if g and now - g["t1"] <= GROUND_GAP:
                self.add("d", g["ap"], hexid, a, now, False)
            elif a["vr"] >= 300:
                apt = self.w.airborne(a, "dep", route)
                if apt and not (prev and prev.get("dep") == apt):
                    self.add("d", apt, hexid, a, now, False)
                    state["dep"] = apt
                elif not prev and a["vr"] >= 500 and a["alt"] <= 15000 and route:
                    for code in route[:-1]:
                        ap = self.w.airports.get(code)
                        if ap and km(a["lat"], a["lon"], ap["lat"], ap["lon"]) <= 120:
                            self.add("d", code, hexid, a, now, True)
                            break
            elif a["vr"] <= -300:
                apt = self.w.airborne(a, "arr", route)
                if apt:
                    state["ap"] = apt
                    self.add("a", apt, hexid, a, now, True)
            if prev and prev.get("dep") and "dep" not in state and a["alt"] < 10000:
                state["dep"] = prev["dep"]
        self.ac[hexid] = state

    def vanish(self, hexid, p, covered):
        """Un avion bas en descente a disparu : il s'est très probablement posé."""
        if p["g"] or self.now - p["t"] > 30 * 60 or p.get("gone"):
            return
        if not any(km(p["lat"], p["lon"], ZONES[i][1], ZONES[i][2]) < RADIUS * 1.852 - 60 for i in covered):
            return
        p["gone"] = 1
        if p.get("ap"):
            self.add("a", p["ap"], hexid, p, p["t"], True)
            return
        route = self.w.routes.get(p["c"])
        if route and p["vr"] <= -300 and p["alt"] is not None and p["alt"] < 12000:
            ap = self.w.airports.get(route[-1])
            if ap and km(p["lat"], p["lon"], ap["lat"], ap["lon"]) <= 80:
                self.add("a", route[-1], hexid, p, p["t"], True)

    def run(self, seen, covered):
        for hexid, raw in seen.items():
            a = normal(raw)
            if a["alt"] is None and not a["g"]:
                continue
            self.see(hexid, a)
        if covered:
            for hexid, p in list(self.ac.items()):
                if hexid not in seen:
                    self.vanish(hexid, p, covered)
        self.prune()

    def prune(self):
        now = self.now
        self.ac = self.s["ac"] = {h: p for h, p in self.ac.items() if now - p["t"] < (DAY if p["g"] else KEEP_AIR)}
        self.gnd = self.s["gnd"] = {h: g for h, g in self.gnd.items() if now - g["t1"] < DAY}
        self.ev = self.s["ev"] = [e for e in self.ev if now - e["t"] < DAY]
        old = (now - 60 * DAY) // DAY
        for apt in list(self.hist):
            self.hist[apt] = {h: d for h, d in self.hist[apt].items() if d >= old}
            if not self.hist[apt]:
                del self.hist[apt]


# ---------- Publication ----------

def city(name):
    return re.split(r"[(,]", name or "")[0].strip()


def private(e):
    """Indicatif égal à l'immatriculation : vol privé ou d'aviation générale."""
    return bool(e["r"]) and e["c"].replace("-", "") == e["r"].replace("-", "")


def export(world, state, now, covered):
    per = {}
    def row(e, kind):
        o = e.get("o", "")
        out = {"k": kind, "t": e["t"], "h": e["h"], "r": e["r"], "ty": e["ty"], "c": e["c"],
               "al": world.airline(e["c"]), "f": e["f"] | (16 if kind != "g" and private(e) else 0)}
        if o:
            name = world.names.get(o)
            out.update(o=o, on=world.short(o))
        for k in ("e", "n"):
            if e.get(k):
                out[k] = 1
        return out
    for e in state["ev"]:
        per.setdefault(e["ap"], []).append(row(e, e["k"]))
    for h, g in state["gnd"].items():
        r = row({"t": g["t1"], "h": h, "r": g["r"], "ty": g["ty"], "c": g["c"], "f": g["f"]}, "g")
        r["t0"] = g["t0"]
        per.setdefault(g["ap"], []).append(r)
    os.makedirs(os.path.join(OUT, "a"), exist_ok=True)
    index, seen = [], {}
    for code, rows in per.items():
        rows.sort(key=lambda r: -r["t"])
        with open(os.path.join(OUT, "a", code + ".json"), "w") as f:
            json.dump({"code": code, "updated": now, "f": rows}, f, ensure_ascii=False, separators=(",", ":"))
        name = world.names.get(code, ("", "", "", ""))
        count = lambda k: sum(1 for r in rows if r["k"] == k)
        index.append([code, name[2], world.short(code) or name[0], city(name[1]), name[3], world.airports.get(code, {}).get("typ", ""),
                      count("a"), count("d"), count("g")])
        for r in rows:
            if r["r"] and (r["r"] not in seen or seen[r["r"]][2] < r["t"]):
                seen[r["r"]] = [code, r["k"], r["t"], r["h"]]
    index.sort(key=lambda x: -(x[6] + x[7] + x[8]))
    with open(os.path.join(OUT, "index.json"), "w") as f:
        json.dump({"updated": now, "since": state["since"], "zones": [z[0] for z in ZONES],
                   "missed": [z[0] for i, z in enumerate(ZONES) if i not in covered], "airports": index},
                  f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(OUT, "seen.json"), "w") as f:
        json.dump(seen, f, separators=(",", ":"))
    shards(world, per, state["ac"])
    live({h: [a["t"], a["alt"], a["c"]] for h, a in state["ac"].items() if a["t"] == now and not a["g"] and a["alt"] is not None})
    return len(index)


def live(flying, merge=False):
    """Avions en vol au dernier relevé, rangés comme les vols récents (256 fichiers selon le code transpondeur)."""
    folder = os.path.join(OUT, "live")
    os.makedirs(folder, exist_ok=True)
    by = {}
    if merge:
        for name in os.listdir(folder):
            try:
                with open(os.path.join(folder, name)) as f:
                    by[name[:2]] = json.load(f)
            except (OSError, ValueError):
                continue
    else:
        for name in os.listdir(folder):
            os.remove(os.path.join(folder, name))
    for h, v in flying.items():
        by.setdefault(h[:2], {})[h] = v
    for prefix, planes in by.items():
        with open(os.path.join(folder, prefix + ".json"), "w") as f:
            json.dump(planes, f, separators=(",", ":"))


def shards(world, today, state_ac):
    """Vols d'hier (journée complète) et d'aujourd'hui, rangés par avion dans 256 fichiers selon le début
    de leur code transpondeur : l'appli ne télécharge que ceux de ses avions, sans dévoiler la liste."""
    by = {}
    def add(row, code):
        if row["k"] not in ("a", "d") or not row.get("h"):
            return
        keep = {k: row[k] for k in ("k", "t", "c", "o", "on", "e", "r", "ty") if row.get(k)}
        keep.update(ap=code, an=world.short(code))
        by.setdefault(row["h"], []).append(keep)
    folder = os.path.join(OUT, "j1", "a")
    if os.path.isdir(folder):
        for name in os.listdir(folder):
            try:
                with open(os.path.join(folder, name)) as f:
                    for row in json.load(f)["f"]:
                        add(row, name[:-5])
            except (OSError, ValueError, KeyError):
                continue
    for code, rows in today.items():
        for row in rows:
            add(row, code)
    # Annuaire immatriculation -> code transpondeur, pour les avions inconnus des bases publiques.
    regs = {}
    for h, rows in by.items():
        for r in rows:
            if r.get("r"):
                regs[r["r"]] = h
    for h, a in state_ac.items():
        if a.get("r"):
            regs[a["r"]] = h
    os.makedirs(os.path.join(OUT, "r"), exist_ok=True)
    for name in os.listdir(os.path.join(OUT, "r")):
        os.remove(os.path.join(OUT, "r", name))
    book = {}
    for reg, h in regs.items():
        book.setdefault(re.sub(r"[^A-Z0-9]", "", reg.upper())[:2] or "_", {})[reg] = h
    for prefix, part in book.items():
        with open(os.path.join(OUT, "r", prefix + ".json"), "w") as f:
            json.dump(part, f, separators=(",", ":"))
    out = {}
    for h, rows in by.items():
        rows.sort(key=lambda r: r["t"])
        clean = []
        for r in rows:  # hier et aujourd'hui se recouvrent : un même mouvement n'est gardé qu'une fois
            if any(x["k"] == r["k"] and x["ap"] == r["ap"] and abs(x["t"] - r["t"]) < 1800 for x in clean[-3:]):
                continue
            clean.append(r)
        out.setdefault(h[:2], {})[h] = clean
    os.makedirs(os.path.join(OUT, "h"), exist_ok=True)
    for prefix, planes in out.items():
        with open(os.path.join(OUT, "h", prefix + ".json"), "w") as f:
            json.dump(planes, f, ensure_ascii=False, separators=(",", ":"))


def main():
    now = int(time.time())
    base = os.environ.get("PAGES_URL", "").rstrip("/")
    state = {}
    if base:
        try:
            state = get(f"{base}/data/state.json?t={now}")
        except urllib.error.HTTPError as e:
            if e.code != 404:
                sys.exit(f"Historique illisible ({e.code}) : on garde la version en ligne.")
    elif os.path.exists(os.path.join(OUT, "state.json")):  # essai local
        state = json.load(open(os.path.join(OUT, "state.json")))
    if state.get("v") != 2:
        state = {"v": 2}
    world = World()
    seen, covered = snapshot()
    far = worldwide()
    Tracker(world, state, now).run(seen, covered)
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "state.json"), "w") as f:
        json.dump(state, f, separators=(",", ":"))
    n = export(world, state, now, covered)
    # Codes IATA -> nom court et code OACI, pour la saisie manuelle d'un mouvement dans l'appli.
    iata = {}
    for code, (name, town, ia, country) in world.names.items():
        if ia and re.fullmatch(r"[A-Z0-9]{3}", ia) and (ia not in iata or code[:1] != "K"):
            iata[ia] = [code, world.short(code) or name]
    with open(os.path.join(OUT, "iata.json"), "w") as f:
        json.dump(iata, f, ensure_ascii=False, separators=(",", ":"))
    live({h: [now, v[1], v[2]] for h, v in far.items()}, merge=True)
    print(f"{len(covered)}/{len(ZONES)} zones, {len(seen)} avions, {len(state['ev'])} mouvements sur 24 h, {n} aéroports")


if __name__ == "__main__":
    main()
