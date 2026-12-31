"""Notifications web (Web Push), sans compte supplémentaire.

- Les clés VAPID sont créées une fois et gardées dans le dépôt privé « alertes » (vapid.json) ;
  seule la clé publique est publiée avec le site (data/vapid.json), pour que l'appli puisse s'abonner.
- Chaque appareil abonné envoie son abonnement depuis l'appli, sous forme d'un fichier
  abonnements/*.json validé sur GitHub. Un abonnement expiré est supprimé automatiquement.
"""
import base64, hashlib, json, os, sys
import collect

SUB = "mailto:gwendix44-dev@users.noreply.github.com"  # contact exigé par les services de notification (adresse anonyme GitHub)


def b64(text):
    return base64.b64encode(text.encode()).decode()


def keys(gh, read):
    """Clés VAPID (créées au premier passage), clé publique écrite dans data/vapid.json."""
    raw, _ = read("vapid.json")
    if raw:
        k = json.loads(raw)
    else:
        from py_vapid import Vapid01
        from cryptography.hazmat.primitives import serialization
        v = Vapid01()
        v.generate_keys()
        point = v.public_key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        k = {"private": v.private_pem().decode(), "public": base64.urlsafe_b64encode(point).decode().rstrip("=")}
        gh("PUT", "/contents/vapid.json", {"message": "clés de notification", "content": b64(json.dumps(k))})
    if os.path.isdir(collect.OUT):
        with open(os.path.join(collect.OUT, "vapid.json"), "w") as f:
            json.dump({"public": k["public"]}, f)
    return k


def tag(endpoint):
    """Empreinte courte d'un abonnement : l'appli vérifie qu'elle y figure sans que l'adresse soit publiée."""
    return hashlib.sha256(endpoint.encode()).hexdigest()[:16]


def publish(k, subs):
    """data/vapid.json : clé publique et empreintes des appareils abonnés."""
    if os.path.isdir(collect.OUT):
        path = os.path.join(collect.OUT, "vapid.json")
        try: old = json.load(open(path)).get("abonnes", []) if os.path.exists(path) else []
        except ValueError: old = []
        # Chaque profil (toi, puis tes amis) ajoute ses appareils à ceux déjà publiés pendant ce relevé.
        with open(path, "w") as f:
            json.dump({"public": k["public"], "abonnes": sorted(set(old) | {tag(s["endpoint"]) for _, _, s in subs})}, f)


def subscriptions(gh, read, prefix=""):
    """Abonnements des appareils d'un profil (prefix "" ou "amis/<id>/") : [(chemin, sha, abonnement)]."""
    import urllib.error
    try:
        files = [f for f in gh("GET", "/contents/" + prefix + "abonnements") if f["name"].endswith(".json")]
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return []
        raise
    out = []
    for f in files:
        text, sha = read(prefix + "abonnements/" + f["name"])
        try:
            sub = json.loads(text)
            if sub.get("endpoint") and sub.get("keys", {}).get("p256dh"):
                out.append((prefix + "abonnements/" + f["name"], sha, sub))
        except ValueError:
            print("abonnement illisible :", f["name"], file=sys.stderr)
    return out


def send(gh, subs, k, title, body, reg):
    """Envoie une notification à chaque appareil ; renvoie le nombre d'envois réussis."""
    from pywebpush import webpush, WebPushException
    from py_vapid import Vapid01
    vapid = Vapid01.from_pem(k["private"].encode())
    payload = json.dumps({"title": title, "body": body, "reg": reg}, ensure_ascii=False)
    ok = 0
    for path, sha, sub in list(subs):
        try:
            webpush(subscription_info=sub, data=payload, vapid_private_key=vapid, vapid_claims={"sub": SUB}, ttl=3600)
            ok += 1
        except WebPushException as e:
            status = getattr(e.response, "status_code", None)
            if status in (404, 410):  # appareil désabonné : on retire son fichier
                try:
                    gh("DELETE", "/contents/" + path, {"message": "abonnement expiré", "sha": sha})
                except Exception:
                    pass
                subs.remove((path, sha, sub))
            else:
                print("notification non envoyée :", status, file=sys.stderr)
        except Exception as e:
            print("notification non envoyée :", type(e).__name__, file=sys.stderr)
    return ok
