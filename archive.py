"""Veille complète : relit l'archive quotidienne d'adsb.lol (toutes les traces de la veille) et en tire
tous les décollages et atterrissages des aéroports de la zone, privés et militaires compris.

L'archive (licence ODbL) est publiée vers 3 h 30 UTC pour la veille, en deux ou trois morceaux d'environ
2 Go à lire à la suite. On la lit au fil du téléchargement, sans l'enregistrer sur le disque.
"""
import datetime, gzip, json, os, sys, tarfile, time, urllib.error, urllib.request
import collect

OUT = os.path.join(collect.OUT, "j1")
BIG = ("A3", "A2", "B7", "B3", "A1", "MD", "IL", "A4", "C1", "A5", "B5")  # gros porteurs, par début de code OACI


class Parts:
    """Lit les morceaux .aa, .ab, ... d'une archive comme un seul flux."""

    def __init__(self, base):
        self.base, self.suffix, self.cur = base, ["aa", "ab", "ac", "ad", "ae"], None
        self.opened = 0

    def _next(self):
        while self.suffix:
            url = self.base + "." + self.suffix.pop(0)
            try:
                self.cur = urllib.request.urlopen(urllib.request.Request(url, headers=collect.UA), timeout=120)
                self.opened += 1
                return True
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    return False
                raise
        return False

    def read(self, n=-1):
        while True:
            if self.cur is None and not self._next():
                return b""
            chunk = self.cur.read(n)
            if chunk:
                return chunk
            self.cur = None


def zone_box():
    lats = [z[1] for z in collect.ZONES]
    lons = [z[2] for z in collect.ZONES]
    d = collect.RADIUS / 60
    return min(lats) - d, max(lats) + d, min(lons) - d * 1.6, max(lons) + d * 1.6


def events(trace, base, world, box):
    """Mouvements d'un avion sur la journée : liste de (t, type, aéroport, indicatif, estimé)."""
    pts = trace["trace"]
    s, n, w, e = box
    if not any(s < p[1] < n and w < p[2] < e for p in pts[::25]):
        return []
    big = (trace.get("t") or "")[:2] in BIG
    out, prev, call = [], None, ""

    def air_info(p, rate):
        alt = p[10] if isinstance(p[10], (int, float)) else p[3]
        return {"lat": p[1], "lon": p[2], "alt": alt, "trk": p[5], "big": big, "vr": rate}

    def rate_of(p, q):
        if isinstance(p[7], (int, float)):
            return p[7]
        if q and isinstance(q[3], (int, float)) and isinstance(p[3], (int, float)) and p[0] > q[0]:
            return (p[3] - q[3]) / (p[0] - q[0]) * 60
        return 0

    for p in pts:
        if isinstance(p[8], dict) and p[8].get("flight"):
            call = p[8]["flight"].strip()
        if p[1] is None or p[3] is None:
            continue
        ground = p[3] == "ground"
        gap = prev is not None and p[0] - prev[0] > 20 * 60
        newleg = prev is None or gap or bool(p[6] & 2)
        if prev is not None and newleg and prev[3] != "ground":
            # La trace s'interrompt en vol : bas et en descente près d'un terrain, il s'est posé.
            r = rate_of(prev, None)
            apt = world.airborne(air_info(prev, r), "arr", world.routes.get(call)) if r <= -200 else None
            if apt:
                out.append((base + prev[0], "a", apt, call, 1))
        if not newleg:
            if prev[3] == "ground" and not ground:
                apt = world.ground(prev[1], prev[2])
                if apt:
                    out.append((base + p[0], "d", apt, call, 0))
            elif prev[3] != "ground" and ground:
                apt = world.ground(p[1], p[2])
                if apt:
                    out.append((base + p[0], "a", apt, call, 0))
        elif not ground:
            # La trace commence en vol : bas et en montée près d'un terrain, il vient de décoller.
            r = rate_of(p, None)
            apt = world.airborne(air_info(p, r), "dep", world.routes.get(call)) if r >= 200 else None
            if apt:
                out.append((base + p[0], "d", apt, call, 1))
        prev = p
    if prev is not None and prev[3] != "ground" and pts[-1][0] < 86400 - 20 * 60:
        r = rate_of(prev, None)
        apt = world.airborne(air_info(prev, r), "arr", world.routes.get(call)) if r <= -200 else None
        if apt:
            out.append((base + prev[0], "a", apt, call, 1))
    return clean(out)


def clean(ev):
    """Supprime les rebonds (posé puis reparti aussitôt) et les doublons rapprochés."""
    ev.sort()
    keep = []
    for x in ev:
        if keep and keep[-1][2] == x[2] and x[0] - keep[-1][0] < 180 and keep[-1][1] != x[1]:
            keep.pop()  # posé et reparti en moins de 3 min : faux mouvement
            continue
        if keep and keep[-1][1] == x[1] and keep[-1][2] == x[2] and x[0] - keep[-1][0] < 15 * 60:
            continue
        keep.append(x)
    return keep


def build(day, world):
    base_ts = int(datetime.datetime(day.year, day.month, day.day, tzinfo=datetime.timezone.utc).timestamp())
    tag = f"v{day:%Y.%m.%d}-planes-readsb-prod-0"
    url = f"https://github.com/adsblol/globe_history_{day.year}/releases/download/{tag}/{tag}.tar"
    stream = Parts(url)
    box, per, n, t0 = zone_box(), {}, 0, time.time()
    with tarfile.open(fileobj=stream, mode="r|") as tf:
        for m in tf:
            if not m.isfile() or "trace_full_" not in m.name or "~" in m.name:
                continue
            raw = tf.extractfile(m).read()
            try:
                trace = json.loads(gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw)
            except ValueError:
                continue
            n += 1
            ev = events(trace, base_ts, world, box)
            if not ev:
                continue
            hexid = trace.get("icao", "")
            flags = trace.get("dbFlags", 0) or 0
            for i, (t, kind, apt, call, est) in enumerate(ev):
                other = ""
                if kind == "d" and i + 1 < len(ev) and ev[i + 1][1] == "a":
                    other = ev[i + 1][2]
                elif kind == "a" and i > 0 and ev[i - 1][1] == "d":
                    other = ev[i - 1][2]
                elif world.routes.get(call):
                    route = world.routes[call]
                    if apt in route:
                        j = route.index(apt) + (1 if kind == "d" else -1)
                        other = route[j] if 0 <= j < len(route) else ""
                row = {"k": kind, "t": int(t), "h": hexid, "r": trace.get("r", ""), "ty": trace.get("t", ""), "c": call,
                       "al": world.airline(call) or "", "f": flags}
                if trace.get("ownOp") and not row["al"]:
                    row["op"] = trace["ownOp"].title()
                if row["r"] and call.replace("-", "") == row["r"].replace("-", ""):
                    row["f"] |= 16
                if other and other != apt:
                    row.update(o=other, on=world.short(other))
                if est:
                    row["e"] = 1
                per.setdefault(apt, []).append(row)
    if stream.opened == 0:
        return None
    os.makedirs(os.path.join(OUT, "a"), exist_ok=True)
    for name in os.listdir(os.path.join(OUT, "a")):
        os.remove(os.path.join(OUT, "a", name))
    index = []
    for code, rows in per.items():
        rows.sort(key=lambda r: -r["t"])
        with open(os.path.join(OUT, "a", code + ".json"), "w") as f:
            json.dump({"code": code, "day": f"{day:%Y-%m-%d}", "f": rows}, f, ensure_ascii=False, separators=(",", ":"))
        nm = world.names.get(code, ("", "", "", ""))
        index.append([code, nm[2], world.short(code) or nm[0], collect.city(nm[1]), nm[3], world.airports.get(code, {}).get("typ", ""),
                      sum(r["k"] == "a" for r in rows), sum(r["k"] == "d" for r in rows), 0])
    index.sort(key=lambda x: -(x[6] + x[7]))
    with open(os.path.join(OUT, "index.json"), "w") as f:
        json.dump({"day": f"{day:%Y-%m-%d}", "built": int(time.time()), "airports": index}, f, ensure_ascii=False, separators=(",", ":"))
    print(f"veille {day}: {n} traces lues, {sum(len(v) for v in per.values())} mouvements, {len(per)} aéroports, {time.time() - t0:.0f} s")
    return True


def main():
    day = datetime.datetime.now(datetime.timezone.utc).date() - datetime.timedelta(days=1)
    try:
        with open(os.path.join(OUT, "index.json")) as f:
            if json.load(f).get("day") == f"{day:%Y-%m-%d}":
                print("veille déjà à jour"); return
    except (OSError, ValueError):
        pass
    try:
        done = build(day, collect.World())
    except Exception as e:  # l'archive peut manquer ou être coupée : on garde la veille précédente
        print("veille non construite :", type(e).__name__, e, file=sys.stderr)
        return
    if done is None:
        print("archive de la veille pas encore publiée")
        return
    with open(os.environ.get("GITHUB_OUTPUT", os.devnull), "a") as f:
        f.write("built=true\n")


if __name__ == "__main__":
    main()
