"""Alertes : lit la liste dans un dépôt privé, cherche les avions (adsb.lol), ouvre une issue par alerte.
Le dépôt public ne doit rien afficher de la liste : aucune immat ni code dans les messages du journal."""
import base64, json, os, sys, time, urllib.error, urllib.parse, urllib.request
import collect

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

def parse(text):
    """Une ligne par avion : « F-RARF » ou « F-RARF 3B76AE ». # pour un commentaire."""
    out = {}
    for line in text.splitlines():
        parts = line.split("#")[0].upper().replace(",", " ").split()
        if not parts: continue
        code = parts[1].lower() if len(parts) > 1 and len(parts[1]) == 6 and all(c in "0123456789ABCDEF" for c in parts[1]) else ""
        out[parts[0]] = code
    return out

def resolve(planes, cache):
    for reg, code in planes.items():
        if code or cache.get(reg):
            planes[reg] = code or cache[reg]
            continue
        try:
            planes[reg] = cache[reg] = collect.get("https://api.adsbdb.com/v0/aircraft/" + urllib.parse.quote(reg))["response"]["aircraft"]["mode_s"].lower()
        except Exception:
            pass
        time.sleep(0.5)

def decide(reg, ac, mem, followed, now):
    """Retourne la liste des alertes (titre, texte) pour un avion, et met à jour sa mémoire."""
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
    km = round(dist * 1.852)
    where = f"à {km} km de {name} ({code})"
    body = "\n".join([f"**{reg}** {ac.get('t', '')}", "", f"- Indicatif : {(ac.get('flight') or '').strip() or 'inconnu'}",
        f"- Altitude : {round(alt * 0.3048 / 100) * 100} m", f"- Position : {where}", f"- Relevé : {time.strftime('%H:%M', time.localtime(now))}",
        "", f"[Voir sur le radar](https://radar.planespotters.net/?icao={ac.get('hex', '')})"])
    if near and code not in done:
        done.append(code)
        return [(f"🛬 {reg} approche {name} ({km} km)", body)]
    if new_flight:
        return [(f"✈️ {reg} est en vol, {where}", body)]
    return []

def main():
    if not os.environ.get("ALERT_TOKEN"):
        print("Alertes non configurées."); return
    if os.environ.get("ALERT_TEST") == "true":
        gh("POST", "/issues", {"title": "✈️ Test Spotter : les alertes fonctionnent", "body": "Ceci est un essai."})
        print("Alerte d'essai créée."); return
    now = int(time.time())
    text, _ = read("liste.txt")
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
    sent = 0
    for ac in found:
        reg = wanted.get(ac.get("hex", "").lower())
        if not reg: continue
        old = dict(memory.get(reg, {}), near=list(memory.get(reg, {}).get("near", [])))
        mem = memory.setdefault(reg, {})
        for title, body in decide(reg, ac, mem, followed, now):
            try:
                gh("POST", "/issues", {"title": title, "body": body}); sent += 1
            except Exception as e:
                memory[reg] = old  # on retentera au prochain passage
                print("alerte non envoyée :", type(e).__name__, file=sys.stderr)
    if json.dumps(state, sort_keys=True) != before or not sha:
        body = {"message": "état", "content": base64.b64encode(json.dumps(state).encode()).decode()}
        if sha: body["sha"] = sha
        gh("PUT", "/contents/etat.json", body)
    print(len(planes), "avions suivis,", len(planes) - len(wanted), "sans code,", sent, "alertes")

if __name__ == "__main__":
    main()
