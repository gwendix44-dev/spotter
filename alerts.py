"""Alertes : lit la liste dans un dépôt privé, cherche les avions (adsb.lol), ouvre une issue par alerte.
Le dépôt public ne doit rien afficher de la liste : aucune immat ni code dans les messages du journal."""
import base64, json, math, os, re, sys, time, urllib.error, urllib.parse, urllib.request
import collect, push

GAP = 90 * 60     # ancienne mémoire (sans altitude) : au-delà, le prochain signal compte comme un nouveau vol
FRESH = 20 * 60   # signal récent : l'avion est en vol, sans discussion
HEAVY = ("B74", "B77", "B78", "B76", "A33", "A34", "A35", "A38", "MD11", "IL96", "IL62", "C17", "K35", "KC1", "A400", "C5")
LONG = ("GLF", "GL5", "GL6", "GL7", "GLEX", "GA6", "GA7", "GA8", "FA6X", "FA7X", "FA8X", "F900", "B73", "B75", "A318", "A319", "A320", "A321", "C30J", "E35L", "CL60")

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "france.json")) as _f:
    FRANCE = json.load(_f)["rings"]  # métropole et Corse (Natural Earth)

def in_france(lat, lon):
    """Le point est-il au-dessus de la France métropolitaine ou de la Corse ?"""
    if not (41 < lat < 51.2 and -5.3 < lon < 9.7): return False
    inside = False
    for ring in FRANCE:
        j = len(ring) - 1
        for i in range(len(ring)):
            (xi, yi), (xj, yj) = ring[i], ring[j]
            if (yi > lat) != (yj > lat) and lon < (xj - xi) * (lat - yi) / (yj - yi) + xi:
                inside = not inside
            j = i
    return inside

def endurance(typ):
    """Durée de vol maximale plausible selon le type (heures), pour garder un avion « en vol » sans signal."""
    typ = typ or ""
    if typ.startswith(HEAVY): return 16 * 3600
    if typ.startswith(LONG): return 13 * 3600
    return 6 * 3600 if typ else 10 * 3600

CRUISE_GAP = 3600   # perdu en croisière au-dessus d'un trou de couverture : 1 h au plus (« s'est posé » à la main sinon)

_COVER = None
def coverage():
    """Cases de 1° où adsb.lol capte bien les avions au-dessus du FL200 (cartes de chaleur de la veille,
    24 instantanés répartis sur la journée). Recalculée une fois par jour, gardée dans le cache."""
    global _COVER
    if _COVER is not None: return _COVER
    _COVER = set()
    day = time.strftime("%Y/%m/%d", time.gmtime(time.time() - 86400))
    path = os.path.join(collect.REF, "couverture-" + day.replace("/", "") + ".json")
    try:
        if os.path.exists(path):
            _COVER = {tuple(c) for c in json.load(open(path))}
            return _COVER
        import gzip, urllib.request
        import numpy as np
        cnt, n = np.zeros((180, 360), np.int32), 0
        for f in ("04", "16", "28", "40"):
            req = urllib.request.Request(f"https://adsb.lol/globe_history/{day}/heatmap/{f}.bin.ttf", headers=collect.UA)
            with urllib.request.urlopen(req, timeout=120) as r:
                raw = r.read()
            if raw[:2] == b"\x1f\x8b": raw = gzip.decompress(raw)
            a = np.frombuffer(raw[: len(raw) // 16 * 16], dtype="<i4").reshape(-1, 4)
            magic = np.where(a[:, 0] == 0x0e7f7c9d)[0]
            for k in range(0, len(magic), 30):
                sl = a[magic[k] + 1: magic[k + 1] if k + 1 < len(magic) else len(a)]
                alt = (sl[:, 3] & 0xFFFF).astype(np.int32); alt[alt >= 32768] -= 65536
                sl = sl[(alt >= 800) & (alt != -123)]          # FL200 et plus (altitude en pas de 25 ft)
                la = np.floor(sl[:, 1] / 1e6).astype(int) + 90; lo = np.floor(sl[:, 2] / 1e6).astype(int) + 180
                ok = (la >= 0) & (la < 180) & (lo >= 0) & (lo < 360)
                m = np.zeros((180, 360), bool); m[la[ok], lo[ok]] = True
                cnt += m; n += 1
        good = np.argwhere(cnt >= max(1, n * 0.4))
        _COVER = {(int(i) - 90, int(j) - 180) for i, j in good}
        os.makedirs(collect.REF, exist_ok=True)
        json.dump(sorted(_COVER), open(path, "w"))
        print("carte de couverture :", len(_COVER), "cases bien couvertes", file=sys.stderr)
    except Exception as e:
        print("carte de couverture indisponible :", type(e).__name__, e, file=sys.stderr)
    return _COVER

def should_see(mem, now):
    """L'avion, perdu en croisière, aurait-il dû être revu ? On prolonge sa route (cap, vitesse) : s'il
    traverse depuis 15 min une zone bien couverte sans y être capté, il n'est plus en croisière."""
    quiet = now - mem["air"]
    if quiet < 20 * 60 or mem.get("trk") is None or not mem.get("pos"): return False
    cover = coverage()
    if not cover: return False
    gs = min(max(mem.get("gs") or 450, 250), 600) * 1.852 / 3600          # km/s
    lat, lon = mem["pos"]; trk = math.radians(mem["trk"]); inside = 0
    for step in range(5 * 60, min(quiet, 4 * 3600) + 1, 5 * 60):
        d = gs * step
        la = lat + d * math.cos(trk) / 111.2
        lo = lon + d * math.sin(trk) / (111.2 * max(0.2, math.cos(math.radians(la))))
        inside = inside + 1 if (math.floor(la), math.floor((lo + 180) % 360 - 180)) in cover else 0
        if inside >= 3 and step >= 15 * 60: return True
    return False

def landed(mem, now):
    """L'avion s'est-il posé, d'après ses derniers signaux ? (vu au sol : la mémoire est remise à zéro ailleurs)"""
    last = mem.get("air")
    if not last: return True
    quiet = now - last
    if "alt" not in mem: return quiet > GAP                                  # ancienne mémoire
    if mem.get("low_since") and last - mem["low_since"] >= 30 * 60: return True  # 30 min sous 500 ft
    if mem.get("low") and quiet > 120: return True       # vu sous 1 000 ft en descente, puis disparu
    if mem.get("desc") and quiet > 30 * 60: return True  # perdu en descente sous le FL200 : posé depuis
    if quiet > FRESH and mem["alt"] >= 10000 and should_see(mem, now): return True
    return False

def ongoing(mem, now):
    """Affiché « En vol » ? En croisière, un trou de couverture ne le fait pas disparaître ; en descente,
    ou si sa route passe par une zone bien couverte où il n'est pas revu, il est considéré posé."""
    if landed(mem, now): return False
    last = mem["air"]; quiet = now - last
    if quiet <= FRESH: return True
    if mem.get("alt", 0) < 10000: return quiet <= 45 * 60   # perdu bas sans descente nette
    return quiet <= CRUISE_GAP and now - mem.get("since", last) <= endurance(mem.get("type"))

_ELEV = None
def ground_height(lat, lon):
    """Altitude du terrain le plus proche (aéroport à moins de 20 km), 0 sinon : sert à mesurer les 1 000 ft."""
    global _ELEV
    if _ELEV is None:
        _ELEV = []
        try:
            import csv
            for r in csv.DictReader(collect.ref("airports.csv")):
                if r["type"] in ("large_airport", "medium_airport", "small_airport") and r["elevation_ft"]:
                    _ELEV.append((float(r["latitude_deg"]), float(r["longitude_deg"]), float(r["elevation_ft"])))
        except Exception as e:
            print("altitudes des aéroports indisponibles :", type(e).__name__, file=sys.stderr)
    best = min(((collect.km(lat, lon, la, lo), el) for la, lo, el in _ELEV if abs(la - lat) < 0.3 and abs(lo - lon) < 0.4),
               default=None, key=lambda x: x[0])
    return best[1] if best and best[0] <= 20 else 0

def gh(method, path, body=None):
    req = urllib.request.Request("https://api.github.com/repos/" + os.environ["ALERT_REPO"] + path,
        data=json.dumps(body).encode() if body else None, method=method,
        headers={"Authorization": "Bearer " + os.environ["ALERT_TOKEN"], "Accept": "application/vnd.github+json", "User-Agent": "spotter-perso"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.load(r)

def read(name):
    """(texte, sha) ou ("", None) si le fichier n'existe pas."""
    try:
        f = gh("GET", "/contents/" + name)
    except urllib.error.HTTPError as e:
        if e.code == 404: return "", None
        raise
    return base64.b64decode(f["content"]).decode("utf-8-sig"), f["sha"]

def latest_list():
    """La liste la plus récente : dernier fichier du dossier listes/ (envoyé depuis l'appli), sinon liste.txt."""
    try:
        files = sorted(f["name"] for f in gh("GET", "/contents/listes") if f["name"].endswith(".txt"))
        if files:
            return read("listes/" + files[-1])[0]
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
    return read("liste.txt")[0]

def parse(text):
    """Une ligne par avion : « F-RARF » ou « F-RARF 3B76AE ». # pour un commentaire."""
    out = {}
    for line in text.splitlines():
        parts = line.split("#")[0].upper().replace(",", " ").split()
        if not parts: continue
        code = parts[1].lower() if len(parts) > 1 and len(parts[1]) == 6 and all(c in "0123456789ABCDEF" for c in parts[1]) else ""
        out[parts[0]] = code
    return out

def from_db(regs):
    """Codes transpondeurs depuis la base tar1090 (en cache une semaine), pour les immats inconnues d'adsbdb."""
    import gzip
    want, out = set(regs), {}
    try:
        with gzip.open(collect.ref_path("aircraft.csv.gz"), "rt", encoding="utf-8", errors="replace") as f:
            for line in f:
                parts = line.split(";", 2)
                if len(parts) > 1 and parts[1] in want:
                    out[parts[1]] = parts[0].lower()
    except Exception as e:
        print("base d'avions indisponible :", type(e).__name__, file=sys.stderr)
    return out

def resolve(planes, cache):
    now = int(time.time())
    for reg, code in planes.items():
        if code or cache.get(reg):
            planes[reg] = code or cache[reg]
            continue
        if now - cache.get("?" + reg, 0) < 86400:
            continue  # introuvable hier : on réessaie une fois par jour
        try:
            planes[reg] = cache[reg] = collect.get("https://api.adsbdb.com/v0/aircraft/" + urllib.parse.quote(reg))["response"]["aircraft"]["mode_s"].lower()
        except Exception:
            pass
        time.sleep(0.5)
    left = [reg for reg, code in planes.items() if not code and now - cache.get("?" + reg, 0) >= 86400]
    if left:
        found = from_db(left)
        for reg in left:
            if reg in found:
                planes[reg] = cache[reg] = found[reg]
            else:
                cache["?" + reg] = now

def decide(reg, ac, mem, now):
    """Renvoie les alertes à envoyer pour un avion ("vol" au décollage, "france" à l'entrée en France)
    et met à jour sa mémoire."""
    alt = ac.get("alt_baro")
    if ac.get("lat") is None or ac.get("seen_pos", 999) > 120: return []
    t = now - int(ac.get("seen_pos") or 0)
    if alt == "ground":
        mem.clear()
        mem["gnd"] = [round(ac["lat"], 4), round(ac["lon"], 4), t]  # pour retrouver l'aéroport de décollage
        return []
    if not isinstance(alt, (int, float)):
        return []
    here = in_france(ac["lat"], ac["lon"])
    rate = ac.get("baro_rate", ac.get("geom_rate"))
    rate = int(rate) if isinstance(rate, (int, float)) else None
    quiet = t - mem.get("air", t)
    since = mem.get("since", mem.get("air", t))
    if not mem.get("air"):
        new_flight = True
    elif mem.get("low") or (mem.get("low_since") and mem["air"] - mem["low_since"] >= 30 * 60):
        new_flight = landed(mem, t)   # vu se poser : le prochain signal est un nouveau vol
    elif landed(mem, t):
        # Supposé posé sans l'avoir vu (descente ou route perdues) mais revu en croisière : même vol.
        new_flight = not (alt > 15000 and quiet < 6 * 3600 and (rate or 0) < 500)
    elif quiet > 2 * 3600 and alt < 15000 and (rate or 0) >= 500:
        new_flight = True   # réapparaît en montée après une longue absence : décollage non capté
    else:
        new_flight = quiet > 3600 and t - since > endurance(mem.get("type"))
    if new_flight:
        gnd = mem.get("gnd")
        mem.clear()
        mem.update(since=t, pos0=[round(ac["lat"], 4), round(ac["lon"], 4), alt])
        if gnd and t - gnd[2] < 6 * 3600: mem["gnd"] = gnd
        was = here  # décollage en France : l'alerte de décollage suffit
    else:
        was = mem.get("fr")
        if was is None and mem.get("pos0"): was = in_france(*mem["pos0"][:2])
        if was is None: was = here  # mémoire d'avant cette alerte : pas de fausse « entrée »
    height = (ac["alt_geom"] if isinstance(ac.get("alt_geom"), (int, float)) else alt) - (ground_height(ac["lat"], ac["lon"]) if alt < 20000 else 0)
    down = (rate is not None and rate < 0) or (rate is None and alt < mem.get("alt", alt))
    if height < 500: mem.setdefault("low_since", t)
    else: mem.pop("low_since", None)
    mem.update(pos=[round(ac["lat"], 3), round(ac["lon"], 3)], trk=ac.get("track"), gs=ac.get("gs"))
    mem.update(air=t, alt=int(alt), rate=rate or 0, fr=here, low=height < 1000 and down, desc=alt < 20000 and down and (rate is None or rate <= -300),
               call=(ac.get("flight") or "").strip() or mem.get("call", ""), type=ac.get("t") or mem.get("type", ""))
    if new_flight:
        return [("vol", None)]
    if here and not was:
        return [("france", None)]
    return []

def departure(world, mem):
    """Aéroport de décollage d'après la dernière position au sol, ou le premier signal en vol s'il était bas."""
    if not world: return ""
    if mem.get("gnd"):
        return world.nearest(mem["gnd"][0], mem["gnd"][1], 6) or ""
    p = mem.get("pos0")
    if p and p[2] < 6000:
        return world.nearest(p[0], p[1], 35) or ""
    return ""

def place(world, code):
    """Nom court d'un aéroport et son code, par exemple « Paris-Le Bourget (LFPB) »."""
    return ((world.short(code) if world else "") or code) + f" ({code})"

def message(reg, ac, kind, near, world, seen, now, mem=None):
    """Titre et texte de l'alerte : immat, appareil, compagnie, liaison ou aéroport de décollage, heure."""
    call = (ac.get("flight") or "").strip()
    flags = ac.get("dbFlags", 0)
    company = world.airline(call) if world else ""
    if not company:
        company = "Vol privé" if call.replace("-", "") == reg.replace("-", "") else "Militaire" if flags & 1 else "Non identifiée"
    route = world.routes.get(call) if world else None
    last = seen.get(reg)
    took_off = last if last and last[1] == "d" and now - last[2] < 12 * 3600 else None
    if route:
        line = ("Liaison", " → ".join(place(world, c) for c in route))
    elif took_off and near:
        line = ("Liaison", place(world, took_off[0]) + " → " + place(world, near))
    elif took_off:
        line = ("Aéroport de décollage", place(world, took_off[0]))
    elif mem and mem.get("from") and near:
        line = ("Liaison", place(world, mem["from"]) + " → " + place(world, near))
    elif mem and mem.get("from"):
        line = ("Aéroport de décollage", place(world, mem["from"]))
    elif landed_at(ac.get("hex", "")):
        # Décollage hors de la zone relevée : il est très probablement reparti d'où il s'était posé.
        line = ("Aéroport de décollage", place(world, landed_at(ac["hex"])) + ", d'après son dernier atterrissage relevé")
    else:
        line = ("Aéroport de décollage", "inconnu (décollage non capté)")
    when = took_off[2] if kind == "vol" and took_off and now - took_off[2] < 3 * 3600 else \
        mem["since"] if kind == "vol" and mem and mem.get("since") else now
    hour = time.strftime("%H:%M", time.localtime(when))
    title = " · ".join([("🇫🇷 " if kind == "france" else "✈️ ") + reg, ac.get("t") or "type inconnu", company, line[1].split(",")[0], hour])
    body = "\n".join([f"Immat : {reg}", f"Appareil : {ac.get('t') or 'inconnu'}", f"Compagnie : {company}", f"{line[0]} : {line[1]}", f"Heure : {hour}"])
    return title, body

def landed_at(hexid):
    """Dernier aéroport où l'avion s'est posé, d'après les vols d'hier et d'aujourd'hui publiés par le relevé."""
    try:
        with open(os.path.join(collect.OUT, "h", hexid.lower()[:2] + ".json")) as f:
            moves = json.load(f).get(hexid.lower(), [])
    except (OSError, ValueError):
        return ""
    arrivals = [m for m in moves if m.get("k") == "a"]
    return arrivals[-1]["ap"] if arrivals and arrivals[-1] is moves[-1] else ""

def load_world():
    try:
        return collect.World()
    except Exception as e:
        print("référentiels indisponibles :", type(e).__name__, file=sys.stderr)
        return None

def load_seen():
    base = os.environ.get("PAGES_URL", "").rstrip("/")
    try:
        return collect.get(base + "/data/seen.json") if base else {}
    except Exception:
        return {}

def main():
    if not os.environ.get("ALERT_TOKEN"):
        print("Alertes non configurées."); return
    try:
        vapid = push.keys(gh, read)
    except Exception as e:
        vapid = None
        print("notifications indisponibles :", type(e).__name__, file=sys.stderr)
    subs = None
    if os.environ.get("ALERT_TEST") == "true":
        gh("POST", "/issues", {"title": "✈️ Test Spotter : les alertes fonctionnent", "body": "Ceci est un essai."})
        n = push.send(gh, push.subscriptions(gh, read), vapid, "✈️ Test Spotter", "Les notifications fonctionnent.", "") if vapid else 0
        print("Alerte d'essai créée,", n, "notification(s)."); return
    now = int(time.time())
    text = latest_list()
    planes = parse(text)
    if not planes:
        print("Liste vide."); return
    raw, sha = read("etat.json")
    state = json.loads(raw) if raw else {}
    cache, memory = state.setdefault("codes", {}), state.setdefault("planes", {})
    resolve(planes, cache)
    wanted = {code: reg for reg, code in planes.items() if code}
    codes, best = sorted(wanted), {}
    for base in ("https://api.adsb.lol/v2/hex/", "https://opendata.adsb.fi/api/v2/hex/"):
        for i in range(0, len(codes), 25):
            try:
                for ac in collect.get(base + ",".join(codes[i:i + 25])).get("ac", []):
                    h = ac.get("hex", "").lower()
                    if h and (h not in best or ac.get("seen_pos", 999) < best[h].get("seen_pos", 999)):
                        best[h] = ac
            except Exception as e:
                print("source indisponible :", base.split("/")[2], type(e).__name__, file=sys.stderr)
            time.sleep(1.2)
    found = list(best.values())
    before = json.dumps(state, sort_keys=True)
    world, seen = None, {}
    sent = pushed = 0
    for ac in found:
        reg = wanted.get(ac.get("hex", "").lower())
        if not reg: continue
        old = json.loads(json.dumps(memory.get(reg, {})))
        mem = memory.setdefault(reg, {})
        for kind, near in decide(reg, ac, mem, now):
            if world is None:
                world, seen = load_world(), load_seen()  # chargés seulement s'il y a une alerte
            if world and not mem.get("from"):
                mem["from"] = departure(world, mem)
                if mem["from"]: mem["fn"] = place(world, mem["from"])
            title, body = message(reg, ac, kind, near, world, seen, now, mem)
            try:
                gh("POST", "/issues", {"title": title, "body": body}); sent += 1
            except Exception as e:
                memory[reg] = old  # on retentera au prochain passage
                print("alerte non envoyée :", type(e).__name__, file=sys.stderr)
                continue
            if vapid:
                try:
                    if subs is None:
                        subs = push.subscriptions(gh, read)
                    pushed += push.send(gh, subs, vapid, title, body.replace("\n", " · ").replace(f"Immat : {reg} · ", ""), reg)
                except Exception as e:
                    print("notifications non envoyées :", type(e).__name__, file=sys.stderr)
    # Avions de la liste en vol, y compris ceux dont le signal est perdu (trou de couverture) : l'appli les
    # affiche « en vol » tant que le vol est plausible. Champs : dernier signal, altitude, indicatif, vérifié à, départ.
    if os.path.isdir(os.path.join(collect.OUT, "live")):
        collect.live({h: [m["air"], m.get("alt"), m.get("call", ""), now, m.get("fn", "")]
                      for h, reg in wanted.items() for m in [memory.get(reg, {})] if ongoing(m, now)}, merge=True)
    if json.dumps(state, sort_keys=True) != before or not sha:
        body = {"message": "état", "content": base64.b64encode(json.dumps(state).encode()).decode()}
        if sha: body["sha"] = sha
        gh("PUT", "/contents/etat.json", body)
    print(len(planes), "avions suivis,", len(planes) - len(wanted), "sans code,", sent, "alertes,", pushed, "notifications")

if __name__ == "__main__":
    main()
