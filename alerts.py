"""Alertes : lit la liste dans un dépôt privé, cherche les avions (adsb.lol), ouvre une issue par alerte.
Le dépôt public ne doit rien afficher de la liste : aucune immat ni code dans les messages du journal."""
import base64, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request
import collect, push

GAP = 90 * 60  # sans signal en vol pendant 90 min : le prochain signal compte comme un nouveau vol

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

def decide(reg, ac, mem, followed, now):
    """Renvoie les alertes à envoyer pour un avion ("vol" ou ("approche", aéroport)) et met à jour sa mémoire."""
    alt = ac.get("alt_baro")
    if ac.get("lat") is None or ac.get("seen_pos", 999) > 120: return []
    if alt == "ground" or not isinstance(alt, (int, float)):
        if alt == "ground": mem.clear()
        return []
    if now - mem.get("air", 0) > GAP:
        mem.clear()
    new_flight = "air" not in mem
    mem["air"] = now
    code, name, dist = min(((c, n, collect.nm(ac["lat"], ac["lon"], la, lo)) for c, n, la, lo in collect.AIRPORTS), key=lambda x: x[2])
    near = code in followed and dist <= 40 and alt <= 15000 and ac.get("baro_rate", ac.get("geom_rate", 0)) <= -300
    done = mem.setdefault("near", [])
    if near and code not in done:
        done.append(code)
        return [("approche", code)]
    if new_flight:
        return [("vol", None)]
    return []

def place(world, code):
    """Nom court d'un aéroport et son code, par exemple « Paris-Le Bourget (LFPB) »."""
    return ((world.short(code) if world else "") or code) + f" ({code})"

def message(reg, ac, kind, near, world, seen, now):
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
    elif landed_at(ac.get("hex", "")):
        # Décollage hors de la zone relevée : il est très probablement reparti d'où il s'était posé.
        line = ("Aéroport de décollage", place(world, landed_at(ac["hex"])) + ", d'après son dernier atterrissage relevé")
    else:
        line = ("Aéroport de décollage", "non relevé (hors zone suivie)")
    when = took_off[2] if kind == "vol" and took_off and now - took_off[2] < 3 * 3600 else now
    hour = time.strftime("%H:%M", time.localtime(when))
    title = " · ".join([("🛬 " if kind == "approche" else "✈️ ") + reg, ac.get("t") or "type inconnu", company, line[1].split(",")[0], hour])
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
    only = set(read("aeroports.txt")[0].upper().split())
    followed = {a[0] for a in collect.AIRPORTS if not only or a[0] in only}
    codes, found = sorted(wanted), []
    for i in range(0, len(codes), 50):
        found += collect.get("https://api.adsb.lol/v2/hex/" + ",".join(codes[i:i + 50])).get("ac", [])
        time.sleep(1)
    before = json.dumps(state, sort_keys=True)
    world, seen = None, {}
    sent = pushed = 0
    # Les avions suivis volant hors de la zone relevée s'ajoutent à la liste « en vol » publiée par le relevé.
    if os.path.isdir(os.path.join(collect.OUT, "live")):
        collect.live({ac["hex"].lower(): [now, ac.get("alt_geom") if isinstance(ac.get("alt_geom"), (int, float)) else ac["alt_baro"], (ac.get("flight") or "").strip()]
                      for ac in found if isinstance(ac.get("alt_baro"), (int, float)) and ac.get("seen_pos", 999) < 120}, merge=True)
    for ac in found:
        reg = wanted.get(ac.get("hex", "").lower())
        if not reg: continue
        old = dict(memory.get(reg, {}), near=list(memory.get(reg, {}).get("near", [])))
        mem = memory.setdefault(reg, {})
        for kind, near in decide(reg, ac, mem, followed, now):
            if world is None:
                world, seen = load_world(), load_seen()  # chargés seulement s'il y a une alerte
            title, body = message(reg, ac, kind, near, world, seen, now)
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
    if json.dumps(state, sort_keys=True) != before or not sha:
        body = {"message": "état", "content": base64.b64encode(json.dumps(state).encode()).decode()}
        if sha: body["sha"] = sha
        gh("PUT", "/contents/etat.json", body)
    print(len(planes), "avions suivis,", len(planes) - len(wanted), "sans code,", sent, "alertes,", pushed, "notifications")

if __name__ == "__main__":
    main()
