"""Alertes : lit la liste dans un dépôt privé, cherche les avions (adsb.lol), ouvre une issue par alerte.
Le dépôt public ne doit rien afficher de la liste : aucune immat ni code dans les messages du journal."""
import base64, json, math, zlib, os, re, sys, time, urllib.error, urllib.parse, urllib.request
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

def landed(mem, now):
    """L'avion s'est-il posé, d'après ses derniers signaux ? (vu au sol : la mémoire est remise à zéro ailleurs)"""
    last = mem.get("air")
    if not last: return True
    quiet = now - last
    if "alt" not in mem: return quiet > GAP                                  # ancienne mémoire
    if mem.get("low_since") and last - mem["low_since"] >= 30 * 60: return True  # 30 min sous 500 ft
    if mem.get("low") and quiet > 120: return True       # vu sous 1 000 ft en descente, puis disparu
    if mem.get("desc") and quiet > 30 * 60: return True  # perdu en descente sous le FL200 : posé depuis
    return False

def ongoing(mem, now):
    """Affiché « En vol » ? En croisière, un trou de couverture ne le fait pas disparaître (1 h au plus) ;
    en descente, il est considéré posé plus vite (voir landed)."""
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

PREFIX = ""   # profil traité : "" pour le propriétaire du dépôt, "amis/<id>/" pour un ami (même robot, fichiers à part)

def profiles():
    """Le propriétaire, puis chaque ami ayant un dossier amis/<id>/ (liste et abonnements envoyés par son appli)."""
    try:
        return [""] + sorted("amis/" + f["name"] + "/" for f in gh("GET", "/contents/amis") if f["type"] == "dir")
    except urllib.error.HTTPError as e:
        if e.code != 404: raise
        return [""]

def unpack(text):
    """Liste compacte d'un ami (« Z1: » + deflate en base64url), pour tenir dans un message Instagram."""
    text = text.strip()
    if not text.startswith("Z1:"): return text
    b = text[3:]
    return zlib.decompress(base64.urlsafe_b64decode(b + "=" * (-len(b) % 4)), -15).decode("utf-8")

def latest_list():
    """La liste la plus récente : dernier fichier du dossier listes/ (envoyé depuis l'appli), sinon liste.txt.
    Une liste en plusieurs liens (« <date>-1-3.txt »…) ne compte qu'une fois toutes ses parties validées."""
    try:
        files = sorted(f["name"] for f in gh("GET", "/contents/" + PREFIX + "listes") if f["name"].endswith(".txt"))
        for name in reversed(files):
            m = re.match(r"(.+)-(\d+)-(\d+)\.txt$", name)
            if not m:
                return unpack(read(PREFIX + "listes/" + name)[0])
            # Chaque partie la plus récente de même total : l'iPhone peut recharger l'appli entre deux envois,
            # d'où des heures différentes dans les noms. Si les parties ne vont pas ensemble, liste précédente.
            parts = [max((f for f in files if f.endswith(f"-{i}-{m[3]}.txt")), default=None) for i in range(1, int(m[3]) + 1)]
            if all(parts):
                try:
                    return unpack("".join(read(PREFIX + "listes/" + p)[0].strip() for p in parts))
                except Exception:
                    pass
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
    return read(PREFIX + "liste.txt")[0]

CIVIL = {}   # avions civils décorés (onglet « Civils ») -> codes IATA des aéroports choisis pour cet avion
AIRPORTS = set()   # liste commune (ligne « AEROPORTS NTE CDG ») : vaut pour tous les avions

def airports_for(reg):
    return CIVIL.get(reg, set()) | AIRPORTS

def parse(text):
    """Une ligne par avion : « F-RARF », « F-RARF 3B76AE » ou « F-HPJE 39BDA4 CIVIL NTE,CDG » (civil et ses
    aéroports choisis). # pour un commentaire."""
    out = {}
    CIVIL.clear(); AIRPORTS.clear()
    for line in text.splitlines():
        parts = line.split("#")[0].upper().replace(",", " ").split()
        if not parts: continue
        if parts[0] == "AEROPORTS":
            AIRPORTS.update(t for t in parts[1:] if len(t) == 3 and t.isalnum())
            continue
        code = parts[1].lower() if len(parts) > 1 and len(parts[1]) == 6 and all(c in "0123456789ABCDEF" for c in parts[1]) else ""
        out[parts[0]] = code
        if "CIVIL" in parts[1:]:
            CIVIL[parts[0]] = {t for t in parts[parts.index("CIVIL") + 1:] if len(t) == 3 and t.isalnum()}
    return out

def from_db(regs):
    """Codes transpondeurs depuis la base tar1090 (en cache une semaine), pour les immats inconnues d'adsbdb."""
    import gzip
    flat = lambda r: r.upper().replace("-", "")
    want, out = {flat(r): r for r in regs}, {}   # « PHUTL » trouve « PH-UTL »
    try:
        with gzip.open(collect.ref_path("aircraft.csv.gz"), "rt", encoding="utf-8", errors="replace") as f:
            for line in f:
                parts = line.split(";", 2)
                if len(parts) > 1 and flat(parts[1]) in want:
                    out[want[flat(parts[1])]] = parts[0].lower()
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
        was_flying = bool(mem.get("air")) and ongoing(mem, now)
        prev, prev_apt = mem.get("gnd"), mem.get("ga")
        mem.clear()
        mem["gnd"] = [round(ac["lat"], 4), round(ac["lon"], 4), t]  # pour retrouver l'aéroport de décollage
        if prev and prev_apt is not None and collect.km(prev[0], prev[1], ac["lat"], ac["lon"]) < 3:
            mem["ga"] = prev_apt   # même parking : l'aéroport est déjà connu
        return [("pose", "sol")] if was_flying else []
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
    found_again = not new_flight and mem.pop("lost", False)
    height = (ac["alt_geom"] if isinstance(ac.get("alt_geom"), (int, float)) else alt) - (ground_height(ac["lat"], ac["lon"]) if alt < 20000 else 0)
    down = (rate is not None and rate < 0) or (rate is None and alt < mem.get("alt", alt))
    if height < 500: mem.setdefault("low_since", t)
    else: mem.pop("low_since", None)
    mem.update(pos=[round(ac["lat"], 3), round(ac["lon"], 3)], trk=ac.get("track"), gs=ac.get("gs"))
    mem.update(air=t, alt=int(alt), rate=rate or 0, fr=here, low=height < 1000 and down, desc=alt < 20000 and down and (rate is None or rate <= -300),
               call=(ac.get("flight") or "").strip() or mem.get("call", ""), type=ac.get("t") or mem.get("type", ""))
    out = [("retrouve", None)] if found_again else []   # historique seulement
    if new_flight:
        return out + [("vol", None)]
    if here and not was:
        return out + [("france", None)]
    return out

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
    if route and not route_fits(world, route, mem or {}, ac):
        route = None   # base de routes fausse pour ce vol (indicatif réutilisé, vol spécial…)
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
    if kind == "dest":
        if not route:
            line = ("Liaison", (place(world, mem["from"]) if mem and mem.get("from") else "départ inconnu") + " → " + place(world, near))
        hour = "arrivée vers " + time.strftime("%H:%M", time.localtime(eta(world, ac, near, now)))
    title = " · ".join([{"france": "🇫🇷 ", "dest": "📸 "}.get(kind, "✈️ ") + reg, ac.get("t") or "type inconnu", company, line[1].split(",")[0], hour])
    body = "\n".join([f"Immat : {reg}", f"Appareil : {ac.get('t') or 'inconnu'}", f"Compagnie : {company}", f"{line[0]} : {line[1]}", f"Heure : {hour}"])
    return title, body

def eta(world, ac, dest, now):
    """Heure d'arrivée estimée : distance restante à la vitesse sol, plus l'approche."""
    c = world.coord(dest) if world else None
    gs = ac.get("gs") or 420
    if not c or ac.get("lat") is None: return now
    return now + collect.km(ac["lat"], ac["lon"], *c) / (max(gs, 150) * 1.852) * 3600 + 8 * 60

def next_stop(world, route, mem, ac):
    """Prochaine escale d'une liaison (qui peut en compter plusieurs) : après l'aéroport de départ observé,
    sinon la fin du tronçon le plus proche de l'avion."""
    if mem.get("from") in route[:-1]: return route[route.index(mem["from"]) + 1]
    if len(route) == 2: return route[1]
    pts = [world.coord(c) for c in route]
    if None in pts: return route[-1]
    def gap(a, b):  # distance de l'avion au tronçon a-b (approchée par 20 points)
        return min(collect.km(ac["lat"], ac["lon"], a[0] + (b[0] - a[0]) * i / 20, a[1] + (b[1] - a[1]) * i / 20) for i in range(21))
    i = min(range(len(route) - 1), key=lambda k: gap(pts[k], pts[k + 1]))
    return route[i + 1]

def heading_to(world, reg, ac, mem):
    """L'avion civil va-t-il vers un des aéroports choisis ? (liaison de l'indicatif vérifiée, sinon approche)"""
    wanted = {world.iata(c) for c in airports_for(reg)} - {None}
    if not wanted or ac.get("lat") is None: return None
    call = (ac.get("flight") or "").strip()
    route = world.routes.get(call)
    if route and route_fits(world, route, mem, ac):
        stop = next_stop(world, route, mem, ac)
        if stop in wanted: return stop
    alt, rate = ac.get("alt_baro"), ac.get("baro_rate", ac.get("geom_rate")) or 0
    if isinstance(alt, (int, float)) and alt < 15000 and rate <= -300:
        for code in wanted:
            c = world.coord(code)
            if c and code != mem.get("from") and collect.km(ac["lat"], ac["lon"], *c) < 90: return code
    return None

def route_fits(world, route, mem, ac):
    """La liaison donnée par l'indicatif colle-t-elle avec ce qu'on a vu de l'avion ?"""
    pts = [world.coord(c) for c in route]
    if None in pts: return False
    if mem.get("from"): return mem["from"] == route[0]           # décollage observé : il doit correspondre
    p0 = mem.get("pos0")
    if p0 and p0[2] < 10000: return collect.km(p0[0], p0[1], *pts[0]) < 100
    # Sinon, l'avion doit se trouver à moins de 400 km de la route (arc de grand cercle, échantillonné).
    def arc(a, b, n=60):
        (la1, lo1), (la2, lo2) = [(math.radians(x), math.radians(y)) for x, y in (a, b)]
        v1 = (math.cos(la1) * math.cos(lo1), math.cos(la1) * math.sin(lo1), math.sin(la1))
        v2 = (math.cos(la2) * math.cos(lo2), math.cos(la2) * math.sin(lo2), math.sin(la2))
        w = math.acos(max(-1, min(1, sum(x * y for x, y in zip(v1, v2))))) or 1e-9
        for i in range(n + 1):
            f = i / n; k1, k2 = math.sin((1 - f) * w) / math.sin(w), math.sin(f * w) / math.sin(w)
            x, y, z = (k1 * p + k2 * q for p, q in zip(v1, v2))
            yield math.degrees(math.atan2(z, math.hypot(x, y))), math.degrees(math.atan2(y, x))
    return min(collect.km(ac["lat"], ac["lon"], la, lo) for a, b in zip(pts, pts[1:]) for la, lo in arc(a, b)) < 400

def landed_at(hexid):
    """Dernier aéroport où l'avion s'est posé, d'après les vols d'hier et d'aujourd'hui publiés par le relevé."""
    try:
        with open(os.path.join(collect.OUT, "h", hexid.lower()[:2] + ".json")) as f:
            moves = json.load(f).get(hexid.lower(), [])
    except (OSError, ValueError):
        return ""
    arrivals = [m for m in moves if m.get("k") == "a"]
    return arrivals[-1]["ap"] if arrivals and arrivals[-1] is moves[-1] else ""

HISTORY_DAYS = 30

def near_big(world, lat, lon, limit_km):
    """Grand ou moyen aéroport le plus proche (pour situer un avion perdu en croisière)."""
    best = None
    for code, la, lo, typ in world.everywhere if world else []:
        if lo is None or typ == "small_airport" or abs(la - lat) > limit_km / 100: continue
        d = collect.km(lat, lon, la, lo)
        if d <= limit_km and (best is None or d < best[0]): best = (d, code)
    return best

def where(world, lat, lon):
    b = near_big(world, lat, lon, 600)
    if not b: return f"vers {abs(lat):.1f}°{'N' if lat >= 0 else 'S'} {abs(lon):.1f}°{'E' if lon >= 0 else 'O'}"
    name = place(world, b[1])
    de = "d'" if name[:1].upper() in "AEIOUYÉÈÂÎÔH" else "de "
    return ("près " if b[0] < 40 else f"à {round(b[0], -1):.0f} km ") + de + name

def level(alt):
    return f"FL{alt // 100:03d}" if alt >= 10000 else f"{alt:,} ft".replace(",", " ")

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

def merge_packs(folder, packs):
    """Écrit les paquets publiés en gardant ce qu'un autre profil y a déjà mis pendant ce relevé."""
    for prefix, data in packs.items():
        path = os.path.join(collect.OUT, folder, prefix + ".json")
        try: old = json.load(open(path))
        except Exception: old = {}
        old.update(data)
        with open(path, "w") as f:
            json.dump(old, f, ensure_ascii=False, separators=(",", ":"))

# Boîte des amis : un Google Forms (compte Google du propriétaire) où leurs applis déposent liste et abonnement ;
# ses réponses sont publiées en CSV, que le robot relit à chaque passage. L'adresse du CSV reste dans le dépôt
# privé « alertes » (boite-url.txt) : ce dépôt-ci est public, et le CSV contient les listes des amis.
MAX_AMIS = 20

AMIS = {}   # état publié pour les applis des amis (data/amis.json) : empreinte de la liste reçue, nombre d'avions

def inbox(vapid=None):
    """Range dans amis/<id>/ ce que les applis des amis ont déposé dans la boîte (réponses du formulaire, dernières 48 h).
    Chaque dépôt est vérifié : identifiant, nom de fichier, abonnement valide, liste lisible et de taille raisonnable."""
    import csv, io
    from datetime import datetime, timezone, timedelta
    BOITE = os.environ.get("BOITE_CSV") or read("boite-url.txt")[0].strip()
    if not BOITE: return
    try:
        with urllib.request.urlopen(urllib.request.Request(BOITE, headers={"User-Agent": "spotter-perso"}), timeout=30) as r:
            rows = list(csv.reader(io.StringIO(r.read().decode("utf-8"))))[1:]
    except Exception as e:
        print("boîte des amis illisible :", type(e).__name__, file=sys.stderr); return
    def when(s):   # horodatage du formulaire, heure de Paris (±1 h sans importance pour la fenêtre de 48 h)
        try: return datetime.strptime(s, "%d/%m/%Y %H:%M:%S").replace(tzinfo=timezone(timedelta(hours=1))).timestamp()
        except ValueError: return 0
    msgs = [{"message": r[1]} for r in rows if len(r) > 1 and time.time() - when(r[0]) < 48 * 3600]
    raw, sha = read("boite.json")
    done = json.loads(raw) if raw else []
    groups = {}
    for m in msgs:
        try:
            d = json.loads(m.get("message", ""))
            key = d["id"] + "/" + d["name"]
            groups.setdefault(key, {"d": d, "parts": {}})["parts"][int(d.get("part", 1))] = str(d["value"])
        except Exception:
            continue
    try:
        known = {f["name"] for f in gh("GET", "/contents/amis") if f["type"] == "dir"}
    except urllib.error.HTTPError as e:
        if e.code != 404: raise
        known = set()
    added = []
    for key, g in groups.items():
        d, parts = g["d"], g["parts"]
        n = int(d.get("n", 1))
        if key in done or len(parts) != n or not 1 <= n <= 10: continue
        value = "".join(parts[i] for i in range(1, n + 1))
        who, name = d["id"], d["name"]
        ok = re.fullmatch(r"ami-[a-z0-9]{4,12}", who or "") and len(value) < 30000 and (
            re.fullmatch(r"listes/\d{8}T\d{4,6}\.txt", name) or re.fullmatch(r"abonnements/\d{8}T\d{4}-[a-z0-9]{4}\.json", name)
            or re.fullmatch(r"test/\d{13}", name))
        if ok and who not in known and len(known) >= MAX_AMIS: ok = False
        if ok and name.startswith("abonnements/"):
            try:
                s = json.loads(value); ok = s["endpoint"].startswith("https://") and bool(s["keys"]["p256dh"]) and bool(s["keys"]["auth"])
            except Exception: ok = False
        if ok and name.startswith("listes/"):
            try:
                keep = (dict(CIVIL), set(AIRPORTS))
                ok = 0 < len(parse(unpack(value))) <= 400
                CIVIL.clear(); CIVIL.update(keep[0]); AIRPORTS.clear(); AIRPORTS.update(keep[1])
            except Exception: ok = False
        done.append(key)
        if not ok:
            print("dépôt refusé :", key[:60], file=sys.stderr); continue
        if name.startswith("test/"):   # l'ami demande une notification d'essai depuis son appli
            if vapid and who in known:
                push.send(gh, push.subscriptions(gh, read, "amis/" + who + "/"), vapid, "✈️ Test Spotter", "Tes notifications fonctionnent.", "")
            continue
        try:
            gh("PUT", "/contents/amis/" + who + "/" + name, {"message": "dépôt ami", "content": base64.b64encode(value.encode()).decode()})
        except urllib.error.HTTPError as e:
            if e.code != 422: raise   # 422 : déjà rangé lors d'un passage précédent
            continue
        known.add(who); added.append(key)
    if added or len(done) != (len(json.loads(raw)) if raw else 0):
        body = {"message": "boîte des amis", "content": base64.b64encode(json.dumps(done[-3000:]).encode()).decode()}
        if sha: body["sha"] = sha
        gh("PUT", "/contents/boite.json", body)   # clés des dépôts traités (plus que les 48 h de la fenêtre)
    if added: print("dépôts d'amis rangés :", len(added))

def main():
    if not os.environ.get("ALERT_TOKEN"):
        print("Alertes non configurées."); return
    try:
        vapid = push.keys(gh, read)
    except Exception as e:
        vapid = None
        print("notifications indisponibles :", type(e).__name__, file=sys.stderr)
    if os.environ.get("ALERT_TEST") == "true":
        gh("POST", "/issues", {"title": "✈️ Test Spotter : les alertes fonctionnent", "body": "Ceci est un essai."})
        n = push.send(gh, push.subscriptions(gh, read), vapid, "✈️ Test Spotter", "Les notifications fonctionnent.", "") if vapid else 0
        print("Alerte d'essai créée,", n, "notification(s)."); return
    try:
        inbox(vapid)
    except Exception as e:
        print("boîte des amis en échec :", type(e).__name__, file=sys.stderr)
    global PREFIX
    for PREFIX in profiles():
        try:
            run(vapid)
        except Exception as e:
            if not PREFIX: raise
            print("profil ami en échec :", type(e).__name__, file=sys.stderr)  # n'empêche pas les autres profils
    try:
        with open(os.path.join(collect.OUT, "amis.json"), "w") as f:
            json.dump(AMIS, f, separators=(",", ":"))
    except OSError as e:
        print("amis.json non écrit :", type(e).__name__, file=sys.stderr)

def run(vapid):
    subs = None
    who = "ami : " if PREFIX else ""
    now = int(time.time())
    text = latest_list()
    planes = parse(text)
    if PREFIX:
        import hashlib
        AMIS[PREFIX.split("/")[1]] = {"liste": hashlib.sha256(text.encode("utf-8")).hexdigest()[:16], "n": len(planes), "t": now}
    if not planes:
        print(who + "liste vide."); return
    raw, sha = read(PREFIX + "etat.json")
    state = json.loads(raw) if raw else {}
    cache, memory = state.setdefault("codes", {}), state.setdefault("planes", {})
    resolve(planes, cache)
    # Les codes connus du robot (y compris corrigés à la main) vont dans l'annuaire que lit l'appli.
    if os.path.isdir(os.path.join(collect.OUT, "r")):
        add = {}
        for reg, code in planes.items():
            if code and "-" in reg:
                add.setdefault(re.sub(r"[^A-Z0-9]", "", reg)[:2] or "_", {})[reg] = code
        for prefix, part in add.items():
            path = os.path.join(collect.OUT, "r", prefix + ".json")
            try: book = json.load(open(path))
            except Exception: book = {}
            book.update(part)
            with open(path, "w") as f: json.dump(book, f, separators=(",", ":"))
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
    # Historique (30 jours) : alertes avec le résultat de l'envoi, atterrissages, signaux perdus et retrouvés.
    try:
        raw_h, sha_h = read(PREFIX + "historique.json")
        hist = json.loads(raw_h) if raw_h else []
    except Exception as e:
        hist, sha_h = None, None
        print("historique illisible :", type(e).__name__, file=sys.stderr)
    added = []
    def record(reg, t, kind, detail, note=""):
        added.append({"t": int(t), "r": reg, "h": planes.get(reg) or "", "k": kind, "d": detail, "n": note})
    world, seen = None, {}
    sent = pushed = 0
    for ac in found:
        reg = wanted.get(ac.get("hex", "").lower())
        if not reg: continue
        old = json.loads(json.dumps(memory.get(reg, {})))
        mem = memory.setdefault(reg, {})
        alerts_now = decide(reg, ac, mem, now)
        # Vers un des aéroports choisis (liste commune, ou propres à un civil) : une alerte par vol.
        if airports_for(reg) and isinstance(ac.get("alt_baro"), (int, float)) and mem.get("air") and not mem.get("dn"):
            if world is None:
                world, seen = load_world(), load_seen()
            if world and not mem.get("from"):
                mem["from"] = departure(world, mem)
                if mem["from"]: mem["fn"] = place(world, mem["from"])
            dest = heading_to(world, reg, ac, mem) if world else None
            if dest:
                mem["dn"] = dest
                alerts_now.append(("dest", dest))
        for kind, near in alerts_now:
            if world is None:
                world, seen = load_world(), load_seen()  # chargés seulement s'il y a une alerte
            if kind == "pose":
                g = mem["gnd"]; apt = world.nearest(g[0], g[1], 6) if world else None
                record(reg, g[2], "pose", "Posé à " + place(world, apt) if apt else "Posé (vu au sol)")
                continue
            if kind == "retrouve":
                record(reg, mem["air"], "retrouve", f"Signal retrouvé à {level(mem['alt'])}, {where(world, *mem['pos'])}")
                continue
            if world and not mem.get("from"):
                mem["from"] = departure(world, mem)
                if mem["from"]: mem["fn"] = place(world, mem["from"])
            title, body = message(reg, ac, kind, near, world, seen, now, mem)
            if reg in CIVIL and (kind == "vol" or (kind == "france" and airports_for(reg))):
                # Avion civil : pas de notification au décollage (ni à l'entrée en France s'il a des aéroports
                # choisis), mais le mouvement reste dans l'historique.
                line = next((l for l in body.split("\n") if l.startswith(("Liaison", "Aéroport de décollage"))), "")
                record(reg, mem.get("since", now) if kind == "vol" else now, kind, line,
                       "sans notification (avion civil)" if kind == "vol" else "sans notification (aéroports choisis)")
                continue
            try:
                if not PREFIX: gh("POST", "/issues", {"title": title, "body": body})  # ami : pas d'issue chez toi
                sent += 1
            except Exception as e:
                memory[reg] = old  # on retentera au prochain passage
                print("alerte non envoyée :", type(e).__name__, file=sys.stderr)
                continue
            note = "notifications non configurées"
            if vapid:
                try:
                    if subs is None:
                        subs = push.subscriptions(gh, read, PREFIX)
                    count = len(subs)
                    ok = push.send(gh, subs, vapid, title, body.replace("\n", " · ").replace(f"Immat : {reg} · ", ""), reg)
                    pushed += ok
                    note = (f"envoyée à {ok} appareil" + ("s" if ok > 1 else "")) if ok else \
                        "non envoyée : abonnement expiré" if len(subs) < count else \
                        "non envoyée : aucun appareil abonné" if not count else "non envoyée : erreur du service"
                except Exception as e:
                    note = "non envoyée : erreur du robot"
                    print("notifications non envoyées :", type(e).__name__, file=sys.stderr)
            line = next((l for l in body.split("\n") if l.startswith(("Liaison", "Aéroport de décollage"))), "")
            record(reg, mem.get("since", now) if kind == "vol" else now, kind, line, note)
    # Fin de vol sans l'avoir vu au sol : posé (descente, sous 500 ft) ou signal perdu en croisière.
    for reg, m in memory.items():
        if not m.get("air"): continue
        shown = ongoing(m, now)
        if m.get("shown") and not shown:
            if world is None: world = load_world()
            alt, pos = m.get("alt", 0), m.get("pos")
            if landed(m, now):
                apt = (world.nearest(pos[0], pos[1], 30) if world and pos else None)
                record(reg, m["air"], "pose", ("Posé, probablement à " + place(world, apt) if apt else "Posé, aéroport non identifié")
                       + f" (dernier signal à {level(alt)})")
            else:
                m["lost"] = True
                record(reg, m["air"], "perdu", f"Plus de signal à {level(alt)}, {where(world, *pos)}" if pos else f"Plus de signal à {level(alt)}")
        m["shown"] = shown
    # Dernier état connu de chaque avion de la liste (hors vol en cours) : au sol à tel aéroport, posé,
    # signal perdu… L'appli l'affiche sur la carte au lieu de « aucun vol capté ».
    last = {}
    for code, reg in wanted.items():
        m = memory.get(reg, {})
        if m.get("air") and ongoing(m, now):
            continue
        if m.get("gnd") and m["gnd"][2] >= m.get("air", 0):
            if "ga" not in m:
                if world is None: world = load_world()
                apt = world.nearest(m["gnd"][0], m["gnd"][1], 6) if world else None
                m["ga"] = place(world, apt) if apt else ""
            last[code] = [m["gnd"][2], "sol", m["ga"]]
        elif m.get("air"):
            kind = "pose" if landed(m, now) else "perdu"
            if not (m.get("la") and m["la"][0] == m["air"] and m["la"][1] == kind):
                if world is None: world = load_world()
                pos = m.get("pos")
                if kind == "pose":
                    apt = world.nearest(pos[0], pos[1], 30) if world and pos else None
                    m["la"] = [m["air"], kind, place(world, apt) if apt else ""]
                else:
                    m["la"] = [m["air"], kind, f"{level(m.get('alt', 0))}, {where(world, *pos)}" if pos else level(m.get("alt", 0))]
            last[code] = m["la"]
    if os.path.isdir(collect.OUT):
        packs = {}
        for code, v in last.items():
            packs.setdefault(code[:2], {})[code] = v
        os.makedirs(os.path.join(collect.OUT, "last"), exist_ok=True)
        merge_packs("last", packs)
    if hist is not None:
        limit = now - HISTORY_DAYS * 86400
        kept = [e for e in hist if e["t"] >= limit]
        if added or len(kept) != len(hist):
            hist = sorted(kept + added, key=lambda e: e["t"])
            try:
                body = {"message": "historique", "content": base64.b64encode(json.dumps(hist, ensure_ascii=False).encode()).decode()}
                if sha_h: body["sha"] = sha_h
                gh("PUT", "/contents/" + PREFIX + "historique.json", body)
            except Exception as e:
                print("historique non enregistré :", type(e).__name__, file=sys.stderr)
        # Publié par paquets de codes (comme le reste), pour que la liste suivie ne soit pas lisible d'un bloc.
        if os.path.isdir(collect.OUT):
            packs = {}
            for e in hist:
                if e.get("h"):
                    packs.setdefault(e["h"][:2], {}).setdefault(e["h"], []).append([e["t"], e["k"], e["d"], e.get("n", "")])
            os.makedirs(os.path.join(collect.OUT, "hist"), exist_ok=True)
            merge_packs("hist", packs)
    if vapid:
        try:
            if subs is None:
                subs = push.subscriptions(gh, read, PREFIX)
            push.publish(vapid, subs)
        except Exception as e:
            print("abonnés non publiés :", type(e).__name__, file=sys.stderr)
    # Avions de la liste en vol, y compris ceux dont le signal est perdu (trou de couverture) : l'appli les
    # affiche « en vol » tant que le vol est plausible. Champs : dernier signal, altitude, indicatif, vérifié à, départ.
    if os.path.isdir(os.path.join(collect.OUT, "live")):
        collect.live({h: [m["air"], m.get("alt"), m.get("call", ""), now, m.get("fn", "")]
                      for h, reg in wanted.items() for m in [memory.get(reg, {})] if ongoing(m, now)}, merge=True)
    if json.dumps(state, sort_keys=True) != before or not sha:
        body = {"message": "état", "content": base64.b64encode(json.dumps(state).encode()).decode()}
        if sha: body["sha"] = sha
        gh("PUT", "/contents/" + PREFIX + "etat.json", body)
    print(who + str(len(planes)), "avions suivis,", len(planes) - len(wanted), "sans code,", sent, "alertes,", pushed, "notifications")

if __name__ == "__main__":
    main()
