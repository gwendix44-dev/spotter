const $ = id => document.getElementById(id);
const all = s => [...document.querySelectorAll(s)];
const demo = window.DEMO;
const KEY = demo ? 'spotter.demo' : 'spotter.planes';
const BASE = 'https://globe.adsbexchange.com/?lat=48.8&lon=2.4&zoom=5.5';
const PATH = {
  plane: 'M21 16v-2l-8-5V3.500a1.500 1.500 0 00-3 0V9l-8 5v2l8-2.500V19l-2 1.500V22l3.500-1 3.500 1v-1.500L13 19v-5.500z',
  star: 'M12 3.500l2.600 5.300 5.900.900-4.200 4.100 1 5.800-5.300-2.800-5.300 2.800 1-5.800-4.200-4.100 5.900-.900z',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01', down: 'M6 9.500l6 6 6-6', right: 'M9 6l6 6-6 6', up: 'M12 19V5M6 11l6-6 6 6', downarrow: 'M12 5v14M6 13l6 6 6-6',
};
const WORD = { a: 'Arrivée', d: 'Départ', g: 'Au sol' };
const CATS = { mil: ['Militaires', r => r.f & 1], ladd: ['LADD', r => r.f & 8], priv: ['Vols privés', r => r.f & 16], new: ['Nouveaux ici', r => r.n] };
const region = (() => { try { return new Intl.DisplayNames(['fr'], { type: 'region' }); } catch (e) { return null; } })();
const country = iso => { try { return (iso && region?.of(iso)) || iso || ''; } catch (e) { return iso || ''; } };
const hm = t => new Date(t * 1000).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const ago = t => { const m = Math.max(0, Math.round((Date.now() / 1000 - t) / 60)); return m < 1 ? 'à l’instant' : 'il y a ' + (m < 60 ? m + ' min' : Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + String(m % 60).padStart(2, '0') : '')); };
const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/-/g, '');
const store = {
  get: (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch (e) { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
};

let planes = store.get(KEY, null);
if (!Array.isArray(planes)) planes = demo ? demo.saved : [];
let cat = '', query = '', sorting = false, mode = 'mil', pass = 0;
let myAirports = store.get('spotter.airports', []);   // liste commune d'aéroports (alertes), pour tous les avions
const CATEGORIES = { gov: 'Govjet', mil: 'Militaire', biz: 'Bizjet', civ: 'Civil', cargo: 'Cargo', other: 'Autre' };
const shardCache = new Map(); // vols récents, par début de code transpondeur
const liveCache = new Map();  // avions en vol au dernier relevé, idem
const photos = new Map(); // en mémoire seulement : les photos ne sont pas stockées

/* ---------- Outils ---------- */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k.includes('-') ? n.setAttribute(k, v) : (n[k] = v);
  n.append(...kids.filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  return n;
}
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', PATH[name]);
  s.append(p);
  return s;
}
const empty = (title, text, action) => el('li', { className: 'empty' }, el('h3', { textContent: title }), el('p', { textContent: text }), action);

let toastTimer;
function toast(text, label, action) {
  const t = $('toast'), b = t.querySelector('button');
  t.querySelector('span').textContent = text;
  b.hidden = !label;
  b.textContent = label || '';
  b.onclick = () => { action(); t.hidden = true; };
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4500);
}

async function getJSON(path) {
  if (demo) return demo.file(path);
  const r = await fetch(path + '?t=' + Math.floor(Date.now() / 60000), { cache: 'no-store' });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(r.status);
  return r.json();
}

/* ---------- Avions enregistrés ---------- */
function put(reg, where, hex, kind) {
  const p = planes.find(x => x.reg === reg);
  if (p) { p.list = where; if (hex) p.hex = hex; if (kind !== undefined) p.cat = kind; }
  else planes.unshift({ reg, list: where, ...(hex ? { hex } : {}), ...(kind ? { cat: kind } : {}) });
  const ok = store.set(KEY, planes);
  refresh();
  return ok;
}
function remove(reg) {
  const i = planes.findIndex(p => p.reg === reg || p.hex === reg);
  if (i < 0) return;
  const [old] = planes.splice(i, 1);
  store.set(KEY, planes); refresh();
  toast(old.reg + ' retiré', 'Annuler', () => { planes.splice(i, 0, old); store.set(KEY, planes); refresh(); });
}
function refresh() {
  renderPlanes();
  if (mode === 'mine') mine();
}

async function getPhoto(reg) {
  if (demo || !reg) return null;
  // Planespotters d'abord ; s'il refuse l'accès depuis le site, photo d'airport-data.com fournie par adsbdb.
  if (!photos.has(reg)) photos.set(reg, fetch('https://api.planespotters.net/pub/photos/reg/' + encodeURIComponent(reg))
    .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(j => { const p = j.photos?.[0]; return p ? { src: p.thumbnail_large.src, link: p.link, credit: '© ' + p.photographer + ' / Planespotters' } : null; })
    .catch(() => null)
    .then(p => p || fetch('https://api.adsbdb.com/v0/aircraft/' + encodeURIComponent(reg))
      .then(r => r.ok ? r.json() : null)
      .then(j => { const a = j?.response?.aircraft; return a?.url_photo ? { src: a.url_photo, link: a.url_photo, credit: 'Photo airport-data.com' } : null; })
      .catch(() => null)));
  return photos.get(reg);
}
function shot(reg) {
  const box = el('div', { className: 'shot' }, icon('plane'));
  getPhoto(reg).then(p => {
    if (!p) return;
    box.classList.add('has');
    box.replaceChildren(
      el('a', { href: p.link, target: '_blank', rel: 'noopener' }, el('img', { src: p.src, alt: 'Photo de ' + reg, loading: 'lazy', onerror: () => { box.classList.remove('has'); box.replaceChildren(icon('plane')); } })),
      el('a', { className: 'credit', href: p.link, target: '_blank', rel: 'noopener', textContent: p.credit }));
  });
  return box;
}

/* ---------- Panneaux ---------- */
function open(title, ...body) {
  $('stitle').textContent = title;
  $('sbody').replaceChildren(...body.filter(Boolean));
  if (!$('sheet').open) $('sheet').showModal();
  $('sheet').scrollTop = 0;
}
const close = () => $('sheet').close();
$('close').onclick = close;
$('sheet').onclick = e => { if (e.target === $('sheet')) close(); };

function addSheet() {
  const input = el('input', { className: 'field big', placeholder: 'A7-HHH', autocomplete: 'off', autocapitalize: 'characters', maxLength: 10, 'aria-label': 'Immatriculation' });
  const err = el('p', { className: 'err', role: 'alert' });
  let kind = '';
  const kinds = el('div', { className: 'kinds', role: 'group', 'aria-label': 'Catégorie' }, ...Object.entries(CATEGORIES).map(([k, name]) =>
    el('button', { type: 'button', className: 'chip toggle', 'aria-pressed': false, textContent: name, onclick: e => {
      kind = kind === k ? '' : k;
      kinds.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b === e.currentTarget && kind === k));
    } })));
  const civ = scope === 'civ';
  const liv = el('input', { className: 'field', placeholder: 'Nom de la livrée (facultatif), ex. Star Wars', maxLength: 40, 'aria-label': 'Nom de la livrée' });
  const apts = airportsField([]);
  const form = el('form', {}, input, err, ...(civ ? [liv, el('p', { className: 'group', textContent: 'Aéroports qui déclenchent une alerte (facultatif)' }), apts.input, apts.hint] : [el('p', { className: 'group', textContent: 'Catégorie (facultatif)' }), kinds]),
    el('button', { className: 'primary wide', textContent: 'Ajouter' }),
    el('p', { className: 'help', textContent: civ
      ? 'L’avion apparaît dans Civils, séparé de tes autres avions. Une fois ta liste envoyée au robot : statut « En vol » et notification quand il part vers un de tes aéroports (sans aéroport choisi : quand il entre en France).'
      : 'L’avion apparaît dans ta liste, sur le radar avec « Les miens » et, une fois ta liste envoyée au robot, dans les alertes.' }));
  form.onsubmit = e => {
    e.preventDefault();
    const reg = input.value.trim().toUpperCase(), where = civ ? 'civ' : 'watch';
    if (!/^[A-Z0-9][A-Z0-9-]{1,9}$/.test(reg)) { err.textContent = 'Saisis une immatriculation, par exemple F-RARF.'; return; }
    close();
    const ok = put(reg, where, undefined, civ ? undefined : kind || undefined);
    if (civ) { const p = planes.find(x => x.reg === reg); if (p) { p.livery = liv.value.trim() || undefined; const a = apts.codes(); if (a.length) p.airports = a; store.set(KEY, planes); refresh(); } }
    toast(ok ? reg + ' ajouté' + (civ ? ' aux civils' : '') : 'Enregistrement impossible sur cet appareil');
  };
  open(civ ? 'Ajouter un avion civil' : 'Ajouter un avion', form);
  input.focus();
}

function pickCategory(p, after) {
  const row = (k, name) => {
    const b = el('button', { className: 'opt', onclick: () => {
      p.cat = k; store.set(KEY, planes); close(); refresh(); if (after) after();
      if (k === 'civ') toast(p.reg + ' est maintenant dans l’onglet Civils');
    } }, el('span', { textContent: k === 'civ' ? 'Civil (va dans l’onglet Civils)' : name }), el('span'));
    if ((p.cat || '') === k) b.setAttribute('aria-current', 'true');
    return b;
  };
  open('Catégorie de ' + p.reg, ...Object.entries(CATEGORIES).map(([k, n]) => row(k, n)), row('', 'Non classé'));
}

/* ---------- Vols récents ---------- */
// Date en toutes lettres, avec l'année seulement si ce n'est pas l'année en cours.
const dateFr = (d, weekday = true) => d.toLocaleDateString('fr-FR', { ...(weekday ? { weekday: 'long' } : {}), day: 'numeric', month: 'long',
  ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
const dayOf = t => { const d = new Date(t * 1000), n = new Date(); const k = x => x.toDateString();
  return k(d) === k(n) ? 'Aujourd’hui' : k(d) === k(new Date(n - 86400000)) ? 'Hier' : dateFr(d); };
const company = r => r.al || r.op || (r.c && r.r && r.c.replace(/-/g, '') === r.r.replace(/-/g, '') ? 'Vol privé' : '');

async function shard(prefix) {
  if (!shardCache.has(prefix)) shardCache.set(prefix, getJSON('data/h/' + prefix + '.json').catch(() => ({})).then(d => d || {}));
  return shardCache.get(prefix);
}
async function movesOf(p) {
  const hex = await hexOf(p);
  if (!hex) return null;
  return (await shard(hex.slice(0, 2)))[hex] || [];
}
const packCache = new Map();
function pack(dir, prefix) {
  const key = dir + prefix, hit = packCache.get(key);
  if (!hit || Date.now() - hit.at > 60000)
    packCache.set(key, { at: Date.now(), data: getJSON('data/' + dir + '/' + prefix + '.json').catch(() => ({})).then(d => d || {}) });
  return packCache.get(key).data;
}
async function eventsOf(p) {
  const hex = await hexOf(p);
  if (!hex) return [];
  const since = Date.now() / 1000 - 30 * 86400;
  return ((await pack('hist', hex.slice(0, 2)))[hex] || []).filter(([t]) => t >= since).map(([t, k, d, n]) => ({ t, k, d, n, p }));
}
// Mouvement saisi à la main (date seule) : compte à midi ce jour-là face aux mouvements captés.
const dayWord = t => { const d = dayOf(t); return d === 'Aujourd’hui' ? 'aujourd’hui' : d === 'Hier' ? 'hier' : 'le ' + dateFr(new Date(t * 1000), false); };
const manualLine = m => (m.k === 'a' ? 'Posé à ' : 'Parti de ') + (m.name ? m.name + ' (' + m.iata + ')' : m.iata) + ' ' + dayWord(m.t) + ', saisi à la main';
let iataTable = null;
const iataOf = code => (iataTable ||= getJSON('data/iata.json').catch(() => ({}))).then(t => (t || {})[code]);

// Moment lisible : « il y a 2 h 05 » si récent, sinon « hier à 13:32 », « mardi 23 décembre à 02:36 ».
const when = t => Date.now() / 1000 - t < 6 * 3600 ? ago(t) : dayOf(t).toLowerCase() + ' à ' + hm(t);
// Dernière chose connue d'un avion qui n'est pas en vol, toutes sources confondues : dernier état publié par
// le robot (au sol, posé, signal perdu), historique des alertes, vols captés en Europe de l'Ouest.
const statusCache = new Map();
async function statusOf(p) {
  const hex = await hexOf(p);
  if (!hex) return { t: 0, text: 'Code transpondeur introuvable : à saisir dans sa fiche' };
  const [last, events, moves] = await Promise.all([pack('last', hex.slice(0, 2)).then(d => d[hex]), eventsOf(p), movesOf(p).catch(() => [])]);
  const found = [];
  if (last) {
    const [t, k, txt] = last;
    found.push({ t, text: k === 'sol' ? (txt ? 'Au sol à ' + txt : 'Vu au sol') + ', ' + when(t)
      : k === 'pose' ? 'Posé' + (txt ? ', probablement à ' + txt : '') + ', ' + when(t)
      : 'Signal perdu ' + when(t) + (txt ? ', à ' + txt : '') });
  }
  const e = events[events.length - 1];
  if (e) {
    let dep = (e.d || '').replace(/^Aéroport de décollage : /, '').replace(/^Liaison : /, '').replace(/, d['’]après.*$/, '');
    if (/^(inconnu|non relevé)/.test(dep)) dep = '';
    found.push({ t: e.t, text: e.k === 'vol' ? 'Décollé ' + when(e.t) + (dep ? ', départ ' + dep : '')
      : e.k === 'france' ? 'Entré en France ' + when(e.t)
      : (e.d || KINDS[e.k]?.[0] || '') + ', ' + when(e.t) });
  }
  const m = moves?.[moves.length - 1];
  if (m) found.push({ t: m.t, text: (m.k === 'a' ? 'Posé à ' : 'Parti de ') + (m.an || m.ap) + ', ' + when(m.t) });
  if (landedLine(p)) found.push({ t: p.landed.t, text: landedLine(p) });
  if (p.manual) found.push({ t: p.manual.t, text: manualLine(p.manual) });
  const best = found.sort((a, b) => b.t - a.t)[0] || { t: 0, text: 'Aucun signal reçu par les sources gratuites : vol hors de leur couverture (Chine, Afrique…) ou transpondeur coupé. Vérifie avec « Radar »' };
  statusCache.set(p.reg, best);
  return best;
}

async function liveOf(p) {
  const hex = p.hex || await hexOf(p);
  if (!hex) return null;
  const pre = hex.slice(0, 2), hit = liveCache.get(pre);
  if (!hit || Date.now() - hit.at > 55000) liveCache.set(pre, { at: Date.now(), data: getJSON('data/live/' + pre + '.json').catch(() => ({})).then(d => d || {}) });
  const v = (await liveCache.get(pre).data)[hex];
  if (!v) return null;
  // Signal de moins de 20 min, ou vol que le robot juge toujours en cours malgré un trou de couverture
  // (vérifié il y a moins de 25 min, pour ne pas afficher « en vol » si le robot s'arrête).
  const now = Date.now() / 1000, fresh = now - v[0] < 20 * 60, kept = v[3] && now - v[3] < 25 * 60;
  if (p.landed && v[0] <= p.landed.t) return null;   // marqué « s'est posé » à la main, sans signal depuis
  return fresh || kept ? { t: v[0], alt: v[1], call: v[2], lost: !fresh, from: v[4] || '' } : null;
}
const level = ft => ft >= 10000 ? 'FL' + String(Math.round(ft / 100)).padStart(3, '0') : Math.round(ft / 100) * 100 + ' ft';
const clock = t => new Date(t * 1000).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const landedLine = p => p.landed && Date.now() / 1000 - p.landed.t < 24 * 3600
  ? 'Posé' + (p.landed.apt ? ' à ' + p.landed.apt : '') + ', signalé à ' + clock(p.landed.t) : null;
const airLine = v => 'En vol' + (v.call ? ', ' + v.call : '') + (v.alt != null ? ', ' + level(v.alt) : '') + (v.lost ? ', dernier signal ' : ', vu ') + ago(v.t);

// Associe chaque décollage à l'atterrissage qui suit : un vol = départ et arrivée, l'un des deux pouvant manquer.
function flightsOf(moves) {
  const out = [];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i], next = moves[i + 1];
    if (m.k === 'd' && next?.k === 'a' && next.t - m.t < 18 * 3600) { out.push({ dep: m, arr: next }); i++; }
    else out.push(m.k === 'd' ? { dep: m } : { arr: m });
  }
  return out;
}
function flightRow(f) {
  const from = f.dep ? f.dep.an || f.dep.ap : f.arr.on || f.arr.o || 'Provenance inconnue';
  const to = f.arr ? f.arr.an || f.arr.ap : f.dep.on || f.dep.o || 'Destination inconnue';
  const call = (f.dep || f.arr).c;
  return el('li', { className: 'flight' },
    el('div', { className: 'leg' },
      el('b', { textContent: f.dep ? hm(f.dep.t) : '–' }), el('span', { textContent: from + (f.dep ? ' (' + f.dep.ap + ')' : '') })),
    el('div', { className: 'leg' },
      el('b', { textContent: f.arr ? hm(f.arr.t) : '–' }), el('span', { textContent: to + (f.arr ? ' (' + f.arr.ap + ')' : '') })),
    call ? el('small', { textContent: 'Vol ' + call + ((f.dep || f.arr).e ? ', heure approximative' : '') }) : null);
}

// Historique de l'avion sur 30 jours (alertes, atterrissages, signaux), du plus récent au plus ancien.
function historyBlock(events) {
  if (!events.length) return [];
  const out = []; let day = '';
  for (const e of [...events].sort((a, b) => b.t - a.t)) {
    const d = dayName(e.t);
    if (d !== day) { day = d; out.push(el('li', { className: 'hour', textContent: d })); }
    out.push(eventRow(e, true));
  }
  return [el('h3', { className: 'section', textContent: 'Historique (30 jours)' }), el('ul', { className: 'hrows' }, ...out)];
}

function planeSheet(p) {
  const fact = (k, v) => v ? el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: v })) : null;
  const facts = el('dl', { className: 'facts' }, ...(isCiv(p) ? [fact('Livrée', p.livery || 'Non nommée'), fact('Alerte vers', [...new Set([...myAirports, ...(p.airports || [])])].join(', ') || 'Aucun aéroport : alerte à l’entrée en France')] : [fact('Catégorie', CATEGORIES[p.cat] || 'Non classé')]));
  // Code transpondeur modifiable : utile quand les bases ne connaissent pas encore une immatriculation.
  const codeInput = el('input', { className: 'field', value: (p.hex || '').toUpperCase(), maxLength: 6, placeholder: 'Ex. 06A3D5', autocapitalize: 'characters', 'aria-label': 'Code transpondeur de ' + p.reg });
  codeInput.onchange = () => {
    const v = codeInput.value.trim().toLowerCase();
    if (v && !/^[0-9a-f]{6}$/.test(v)) { toast('Le code compte 6 caractères, de 0 à 9 et de A à F'); return; }
    p.hex = v || undefined; missing.delete(flatReg(p.reg)); store.set(KEY, planes);
    toast(v ? 'Code enregistré. Pense à renvoyer ta liste au robot.' : 'Code effacé');
    flying.delete(p.reg); checkFlying(); planeSheet(p);
  };
  const codeBox = el('div', {},
    el('p', { className: 'group', textContent: 'Code transpondeur (hex)' }), codeInput,
    el('p', { className: 'help' }, 'Introuvable ou faux ? ', el('a', { href: 'https://globe.adsbexchange.com/?reg=' + encodeURIComponent(p.reg), target: '_blank', rel: 'noopener', textContent: 'Cherche ' + p.reg + ' sur ADS-B Exchange' }), ' : le code s’affiche à côté de « Hex », recopie-le ici.'));
  const box = el('div', {}, el('p', { className: 'help', textContent: 'Recherche des vols…' }));
  // Radar ADS-B Exchange intégré à la fiche, centré sur l'avion et qui le suit s'il vole.
  const mini = el('div', { className: 'mini' }, el('p', { className: 'help', textContent: 'Recherche du code transpondeur…' }));
  hexOf(p).then(h => {
    if (!h) { mini.replaceChildren(el('iframe', { title: 'Radar ADS-B Exchange, ' + p.reg, loading: 'lazy', sandbox: 'allow-scripts allow-same-origin allow-popups', src: 'https://globe.adsbexchange.com/?reg=' + encodeURIComponent(p.reg) })); return; }
    mini.replaceChildren(el('iframe', { title: 'Radar ADS-B Exchange, ' + p.reg, loading: 'lazy', sandbox: 'allow-scripts allow-same-origin allow-popups',
      src: 'https://globe.adsbexchange.com/?icao=' + h + '&showTrace=' + new Date().toISOString().slice(0, 10) }));
  });
  // « S'est posé » à la main : quand les sources gratuites n'ont pas capté l'atterrissage.
  const landBox = el('div', { className: 'landbox' });
  const landForm = () => {
    const apt = el('input', { className: 'field', placeholder: 'Aéroport (facultatif), ex. Marrakech ou GMMX', maxLength: 40, 'aria-label': 'Aéroport d’arrivée de ' + p.reg });
    landBox.replaceChildren(el('p', { className: 'group', textContent: 'Où s’est-il posé ?' }), apt,
      el('div', { className: 'two' },
        el('button', { className: 'primary', textContent: 'Confirmer', onclick: () => {
          p.landed = { t: Math.round(Date.now() / 1000), apt: apt.value.trim() }; store.set(KEY, planes);
          flying.delete(p.reg); renderPlanes(); planeSheet(p); toast(p.reg + ' n’est plus « En vol »');
        } }),
        el('button', { className: 'secondary', textContent: 'Annuler', onclick: () => landBox.replaceChildren(landButton()) })));
    apt.focus();
  };
  const landButton = () => el('button', { className: 'secondary wide', textContent: 'S’est posé', onclick: landForm });
  // Dernière activité saisie à la main, quand l'appli ne l'a pas captée.
  const activityForm = () => {
    let kind = p.manual?.k || 'a';
    const seg = el('div', { className: 'two', role: 'group', 'aria-label': 'Type de mouvement' });
    const pick = () => seg.replaceChildren(...[['a', 'Atterrissage'], ['d', 'Décollage']].map(([k, n]) =>
      el('button', { className: 'chip toggle', 'aria-pressed': String(kind === k), textContent: n, onclick: () => { kind = k; pick(); } })));
    pick();
    const code = el('input', { className: 'field', placeholder: 'Code IATA de l’aéroport, ex. GVA', maxLength: 3, autocapitalize: 'characters', value: p.manual?.iata || '', 'aria-label': 'Code IATA de l’aéroport' });
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const date = el('input', { className: 'field', type: 'date', max: today, value: p.manual ? new Date(p.manual.t * 1000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10) : today, 'aria-label': 'Date du mouvement' });
    const hint = el('p', { className: 'help', textContent: '' });
    code.oninput = () => {
      code.value = code.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      hint.textContent = '';
      if (code.value.length === 3) iataOf(code.value).then(a => { if (code.value.length === 3) hint.textContent = a ? a[1] + ' (' + a[0] + ')' : 'Code inconnu : il sera enregistré tel quel.'; });
    };
    if (code.value) code.oninput();
    const save = el('button', { className: 'primary', textContent: 'Enregistrer', onclick: async () => {
      if (code.value.length !== 3) { toast('Le code IATA compte 3 caractères, ex. GVA'); code.focus(); return; }
      if (!date.value) { toast('Choisis la date du mouvement'); date.focus(); return; }
      const [y, mo, d] = date.value.split('-').map(Number);
      const a = await iataOf(code.value);
      p.manual = { k: kind, iata: code.value, name: a ? a[1] : '', t: Math.round(new Date(y, mo - 1, d, 12).getTime() / 1000) };
      store.set(KEY, planes); statusCache.delete(p.reg); recencyLoad = 0;
      renderPlanes(); planeSheet(p); toast('Dernière activité enregistrée');
    } });
    activityBox.replaceChildren(el('p', { className: 'group', textContent: 'Dernière activité' }), seg, code, hint, date,
      el('div', { className: 'two' }, save, el('button', { className: 'secondary', textContent: 'Annuler', onclick: () => activityBox.replaceChildren(activityButtons()) })));
    code.focus();
  };
  const activityButtons = () => el('div', { className: p.manual ? 'two' : '' },
    el('button', { className: 'secondary wide', textContent: p.manual ? 'Modifier la dernière activité' : 'Saisir la dernière activité', onclick: activityForm }),
    p.manual ? el('button', { className: 'secondary', textContent: 'Effacer', onclick: () => { delete p.manual; store.set(KEY, planes); statusCache.delete(p.reg); recencyLoad = 0; renderPlanes(); planeSheet(p); } }) : '');
  const activityBox = el('div', { className: 'landbox' });
  const back = isCiv(p) ? el('button', { className: 'secondary wide', textContent: 'Déplacer vers Mes avions', onclick: () => {
    p.list = 'watch'; delete p.airports; store.set(KEY, planes); close(); refresh(); toast(p.reg + ' est revenu dans Mes avions : choisis sa catégorie');
  } }) : '';
  open(p.reg, shot(p.reg), facts, landBox, activityBox,
    el('h3', { className: 'section', textContent: 'Sur le radar ADS-B Exchange' }), mini,
    el('p', { className: 'help', textContent: 'Historique du jour de l’avion, avec sa position s’il vole en ce moment.' }),
    isCiv(p) ? back : el('button', { className: 'secondary wide', textContent: 'Changer la catégorie', onclick: () => pickCategory(p, () => planeSheet(p)) }),
    codeBox,
    el('h3', { className: 'section', textContent: 'Vols d’hier et d’aujourd’hui' }), box,
    el('p', { className: 'help', textContent: 'Ses prochains vols prévus sont consultables sur sa page FlightRadar24.' }),
    el('div', { className: 'two' },
      el('button', { className: 'primary', textContent: 'Voir sur le radar', onclick: () => { close(); view('radar'); locate(p.reg, p.hex); } }),
      el('a', { className: 'secondary', textContent: 'FlightRadar24', target: '_blank', rel: 'noopener', href: 'https://www.flightradar24.com/data/aircraft/' + encodeURIComponent(p.reg.toLowerCase()) })),
    el('a', { className: 'link', textContent: 'Fiche Planespotters', target: '_blank', rel: 'noopener', href: 'https://www.planespotters.net/search?q=' + encodeURIComponent(p.reg) }),
    el('button', { className: 'link danger', textContent: 'Retirer de mes avions', onclick: () => { close(); remove(p.reg); } }));
  liveOf(p).then(v => {
    if (!$('sheet').open || $('stitle').textContent !== p.reg) return;
    if (v) {
      if (v.from) facts.prepend(el('div', { className: 'flying' }, el('dt', { textContent: 'Décollage' }), el('dd', { textContent: v.from })));
      facts.prepend(el('div', { className: 'flying' }, el('dt', { textContent: 'Statut' }), el('dd', { textContent: airLine(v) + (v.lost ? '. Hors couverture : supposé en vol jusqu’à 1 h sans signal.' : '') })));
      landBox.replaceChildren(landButton());
    } else {
      activityBox.replaceChildren(activityButtons());
      statusOf(p).then(st => { if ($('sheet').open && $('stitle').textContent === p.reg && st.t) facts.prepend(el('div', {}, el('dt', { textContent: 'Dernier mouvement' }), el('dd', { textContent: st.text }))); });
    }
  });
  movesOf(p).then(moves => {
    if (!$('sheet').open || $('stitle').textContent !== p.reg) return;
    const last = moves?.[moves.length - 1];
    if (last) facts.prepend(...[fact('Modèle', last.ty), fact('Compagnie', company(last))].filter(Boolean));
    if (!moves) { box.replaceChildren(el('p', { className: 'help', textContent: 'Code transpondeur introuvable : saisis-le plus bas pour retrouver ses vols.' })); return; }
    if (!moves.length) {
      Promise.all([eventsOf(p), statusOf(p)]).then(([events, st]) => {
        if (!$('sheet').open || $('stitle').textContent !== p.reg) return;
        box.replaceChildren(...(st.t ? [] : [el('p', { className: 'help', textContent: st.text + '.' })]), ...historyBlock(events));
      });
      return;
    }
    const out = [];
    let group = null;
    for (const f of flightsOf(moves)) {
      const g = dayOf((f.dep || f.arr).t);
      if (g !== group) { group = g; out.push(el('li', { className: 'hour', textContent: g })); }
      out.push(flightRow(f));
    }
    box.replaceChildren(el('ul', { className: 'flights' }, ...out),
      el('p', { className: 'help', textContent: 'Vols captés en Europe de l’Ouest. Hier : journée complète. Aujourd’hui : relevés toutes les 10 minutes, donc incomplets.' }));
    eventsOf(p).then(events => { if ($('sheet').open && $('stitle').textContent === p.reg) box.append(...historyBlock(events)); });
  });
}

const flying = new Map(); // immat -> position si en vol au dernier relevé

// Ordre au doigt : on attrape une ligne par sa poignée (tout de suite) ou par un appui long (ailleurs sur
// la ligne, pour garder le défilement normal), et la liste défile seule quand le doigt approche d'un bord.
function dragSort(list, shown) {
  let drag = null, press = null;
  const rows = () => [...list.querySelectorAll('li.order:not(.dragging)')];
  const place = () => {
    const after = rows().find(r => { const b = r.getBoundingClientRect(); return drag.y < b.top + b.height / 2; });
    if (after) { if (drag.ph.nextSibling !== after) after.before(drag.ph); }
    else { const last = rows().at(-1); if (last && last.nextSibling !== drag.ph) last.after(drag.ph); }
  };
  const tick = () => {
    if (!drag) return;
    const box = list.getBoundingClientRect(), edge = 80;
    const v = drag.y < box.top + edge ? -(box.top + edge - drag.y) : drag.y > box.bottom - edge ? drag.y - (box.bottom - edge) : 0;
    if (v) { list.scrollTop += Math.max(-24, Math.min(24, v / 3)); place(); }
    requestAnimationFrame(tick);
  };
  const block = e => { if (drag) e.preventDefault(); };   // pas de défilement du navigateur pendant le glisser
  const start = (li, y) => {
    const r = li.getBoundingClientRect();
    const ph = el('li', { className: 'order ph' }); ph.style.height = r.height + 'px';
    li.after(ph);
    Object.assign(li.style, { position: 'fixed', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', zIndex: 40 });
    li.classList.add('dragging');
    drag = { li, ph, y, offset: y - r.top };
    navigator.vibrate?.(12);
    document.addEventListener('touchmove', block, { passive: false });
    requestAnimationFrame(tick);
  };
  const move = e => {
    if (press && !drag) {
      if (Math.abs(e.clientY - press.y) > 10 || Math.abs(e.clientX - press.x) > 10) { clearTimeout(press.timer); press = null; }
      return;
    }
    if (!drag) return;
    drag.y = e.clientY; drag.li.style.top = (drag.y - drag.offset) + 'px'; place();
  };
  const end = () => {
    if (press) { clearTimeout(press.timer); press = null; }
    if (!drag) return;
    const { li, ph } = drag; drag = null;
    document.removeEventListener('touchmove', block);
    li.removeAttribute('style'); li.classList.remove('dragging'); ph.replaceWith(li);
    const order = [...list.querySelectorAll('li.order')].map(r => shown.find(p => p.reg === r.dataset.reg)).filter(Boolean);
    const slots = shown.map(p => planes.indexOf(p)).sort((x, y) => x - y);
    slots.forEach((slot, k) => { planes[slot] = order[k]; });
    store.set(KEY, planes); renderPlanes();
  };
  list.onpointerdown = e => {
    const li = e.target.closest('li.order');
    if (!li || e.target.closest('button') || drag) return;
    try { list.setPointerCapture(e.pointerId); } catch {}
    if (e.target.closest('.grip')) { e.preventDefault(); start(li, e.clientY); return; }
    press = { x: e.clientX, y: e.clientY, timer: setTimeout(() => { const p = press; press = null; if (p) start(li, p.y); }, 350) };
  };
  list.onpointermove = move;
  list.onpointerup = list.onpointercancel = end;
  list.oncontextmenu = e => { if (drag || press) e.preventDefault(); };
}

let order = store.get('spotter.order', 'mine'), recencyLoad = 0;
let scope = 'watch';   // 'civ' : onglet Civils
const isCiv = p => p.list === 'civ';
const inScope = p => (scope === 'civ') === isCiv(p);
const livery = p => [p.livery ? 'Livrée « ' + p.livery + ' »' : '', p.airports?.length ? 'Alerte vers ' + p.airports.join(', ') : ''].filter(Boolean).join(' · ');
function editLivery(p) {
  const input = el('input', { className: 'field', value: p.livery || '', maxLength: 40, placeholder: 'Ex. Star Wars, Retro 1970', 'aria-label': 'Nom de la livrée de ' + p.reg });
  const form = el('form', {}, input, el('button', { className: 'primary wide', textContent: 'Enregistrer' }));
  form.onsubmit = e => { e.preventDefault(); p.livery = input.value.trim() || undefined; store.set(KEY, planes); close(); refresh(); };
  open('Livrée de ' + p.reg, form);
  input.focus();
}
const parseCodes = v => [...new Set(v.toUpperCase().split(/[^A-Z0-9]+/).filter(c => c.length === 3))];
function airportsField(initial) {
  const input = el('input', { className: 'field', value: (initial || []).join(', '), placeholder: 'Codes IATA, ex. NTE, CDG, ORY', 'aria-label': 'Aéroports qui déclenchent une alerte' });
  const hint = el('p', { className: 'help' });
  const check = () => {
    const codes = parseCodes(input.value);
    if (!codes.length) { hint.textContent = 'Notification quand il part vers un de ces aéroports, avec l’heure d’arrivée estimée.'; return; }
    Promise.all(codes.map(iataOf)).then(found => { hint.textContent = codes.map((c, i) => found[i] ? found[i][1] + ' (' + c + ')' : c + ' : code inconnu').join(' · '); });
  };
  input.oninput = check; check();
  return { input, hint, codes: () => parseCodes(input.value) };
}
function editMyAirports() {
  const f = airportsField(myAirports);
  const form = el('form', {}, f.input, f.hint, el('button', { className: 'primary wide', textContent: 'Enregistrer' }),
    el('p', { className: 'help', textContent: 'Vaut pour tous tes avions, civils et Mes avions. Un civil peut avoir en plus ses propres aéroports. Pense à « Envoyer ma liste au robot » ensuite.' }));
  form.onsubmit = e => { e.preventDefault(); myAirports = f.codes(); store.set('spotter.airports', myAirports); close(); refresh(); toast('Tes aéroports sont enregistrés'); };
  open('Mes aéroports', form);
  f.input.focus();
}
function editAirports(p) {
  const f = airportsField(p.airports);
  const form = el('form', {}, f.input, f.hint, el('button', { className: 'primary wide', textContent: 'Enregistrer' }),
    el('p', { className: 'help', textContent: 'Pense à « Envoyer ma liste au robot » ensuite : c’est lui qui envoie les notifications.' }));
  form.onsubmit = e => { e.preventDefault(); p.airports = f.codes(); if (!p.airports.length) delete p.airports; store.set(KEY, planes); close(); refresh(); toast('Aéroports de ' + p.reg + ' enregistrés'); };
  open('Aéroports de ' + p.reg, form);
  f.input.focus();
}
function renderPlanes() {
  // Un avion classé « Civil » va dans l'onglet Civils (et y reste séparé des militaires et privés).
  let moved = false;
  for (const p of planes) if (p.cat === 'civ') { p.list = 'civ'; delete p.cat; moved = true; }
  if (moved) store.set(KEY, planes);
  const inList = planes.filter(inScope);
  $('planes').querySelector('h1').textContent = scope === 'civ' ? 'Civils' : 'Mes avions';
  const used = Object.entries(CATEGORIES).filter(([k]) => inList.some(p => p.cat === k));
  const air = inList.filter(p => flying.get(p.reg)).length;
  if (cat && cat !== 'air' && cat !== 'none' && !used.some(([k]) => k === cat)) cat = '';
  const chip = (k, name, n, extra = '') => el('button', { className: 'chip toggle' + extra, 'aria-pressed': cat === k, textContent: name + ' ' + n, onclick: () => { cat = cat === k && k ? '' : k; renderPlanes(); } });
  const unclassified = inList.filter(p => !CATEGORIES[p.cat]).length;
  $('cats').replaceChildren(chip('', 'Tous', inList.length), chip('air', 'En vol', air, ' air'), ...used.map(([k, n]) => chip(k, n, inList.filter(p => p.cat === k).length)),
    ...(used.length && unclassified ? [chip('none', 'Non classés', unclassified)] : []));
  $('cats').hidden = !inList.length;
  // Recherche : immatriculation sans tiret ni casse (« a7hhh » trouve A7-HHH), ou nom de catégorie.
  const q = query.toUpperCase().replace(/[^A-Z0-9]/g, '');
  $('findbar').hidden = inList.length < 2;
  $('orderbar').hidden = inList.length < 2;
  all('[data-order]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.order === order)));
  const shown = inList.filter(p => (!cat || (cat === 'air' ? flying.get(p.reg) : cat === 'none' ? !CATEGORIES[p.cat] : p.cat === cat))
    && (!q || p.reg.toUpperCase().replace(/[^A-Z0-9]/g, '').includes(q) || (CATEGORIES[p.cat] || '').toUpperCase().includes(q)));
  $('sort').setAttribute('aria-pressed', sorting);
  $('sort').hidden = inList.length < 2;
  if (sorting) {
    // Mode ordre : lignes compactes avec flèches ; l'ordre choisi vaut partout (liste, filtres, radar).
    const step = (p, dir) => {
      const i = shown.indexOf(p), other = shown[i + dir];
      if (!other) return;
      const a = planes.indexOf(p), b = planes.indexOf(other);
      [planes[a], planes[b]] = [planes[b], planes[a]];
      store.set(KEY, planes); renderPlanes();
      $('list').querySelector('[data-reg="' + p.reg + '"] button[data-dir="' + dir + '"]:not(:disabled)')?.focus();
    };
    $('list').replaceChildren(...shown.map((p, i) => el('li', { className: 'order', 'data-reg': p.reg },
      el('span', { className: 'grip', 'aria-hidden': 'true' }, icon('grip')),
      el('span', { className: 'reg', textContent: p.reg }), el('span', { className: 'sub', textContent: isCiv(p) ? p.livery || '' : CATEGORIES[p.cat] || '' }),
      el('button', { className: 'icon', 'data-dir': -1, disabled: i === 0, 'aria-label': 'Monter ' + p.reg, onclick: () => step(p, -1) }, icon('up')),
      el('button', { className: 'icon', 'data-dir': 1, disabled: i === shown.length - 1, 'aria-label': 'Descendre ' + p.reg, onclick: () => step(p, 1) }, icon('downarrow')))),
      el('li', { className: 'hint' }, el('p', { className: 'help', textContent: 'Glisse un avion avec la poignée (ou un appui long), la liste défile toute seule près des bords.' })),
      el('li', { className: 'export' }, el('button', { className: 'primary', textContent: 'Terminé', onclick: () => { sorting = false; renderPlanes(); } })));
    dragSort($('list'), shown);
    return;
  }
  if (order === 'recent' && !sorting) {
    // En vol d'abord (signal le plus frais en tête), puis par dernier mouvement connu.
    const key = p => flying.get(p.reg) ? 1e12 + flying.get(p.reg).t : statusCache.get(p.reg)?.t ?? -1;
    shown.sort((a, b) => key(b) - key(a));
    if (!recencyLoad || Date.now() - recencyLoad > 60000) {
      recencyLoad = Date.now();
      Promise.all(planes.map(statusOf)).then(() => { if (order === 'recent' && !sorting && !$('planes').hidden) renderPlanes(); });
    }
  }
  const items = shown.map(p => {
    const v = flying.get(p.reg);
    const sub = el('span', { className: 'sub', textContent: v ? airLine(v) : statusCache.get(p.reg)?.text || 'Recherche du dernier mouvement…' });
    if (!v) statusOf(p).then(st => { sub.textContent = st.text; store.set(KEY, planes); });
    return el('li', { className: 'card' + (v ? ' air' : '') }, shot(p.reg),
      v ? el('span', { className: 'badge', textContent: 'En vol' }) : null,
      el('button', { className: 'open', onclick: () => planeSheet(p) },
        el('span', {}, el('span', { className: 'reg', textContent: p.reg }), isCiv(p) && livery(p) ? el('span', { className: 'livery', textContent: livery(p) }) : '', sub), icon('right')),
      el('div', { className: 'quick' },
        isCiv(p) ? el('button', { className: 'chip', onclick: () => editLivery(p) }, p.livery ? 'Livrée' : 'Nommer la livrée', icon('down')) : null,
        isCiv(p) ? el('button', { className: 'chip', onclick: () => editAirports(p) }, p.airports?.length ? 'Ses aéroports (' + p.airports.length + ')' : 'Ajouter ses aéroports', icon('down'))
          : el('button', { className: 'chip', onclick: () => pickCategory(p) }, CATEGORIES[p.cat] || 'Choisir une catégorie', icon('down')),
        el('button', { className: 'chip', textContent: 'Radar', onclick: () => { view('radar'); locate(p.reg, p.hex); } })));
  });
  if (!shown.length && scope === 'civ' && !inList.length) items.push(empty('Aucun avion civil', 'Ajoute les avions décorés que tu veux photographier : ils restent séparés de tes militaires et privés.', el('button', { className: 'primary', textContent: 'Ajouter un avion civil', onclick: addSheet })));
  else if (!shown.length) items.push(inList.length
    ? q ? empty('Aucun avion trouvé', 'Aucune immatriculation de ta liste ne contient « ' + query + ' »' + (cat ? ' avec ce filtre' : '') + '.')
    : empty(cat === 'air' ? 'Aucun avion en vol' : 'Aucun avion dans cette catégorie', cat === 'air' ? 'Aucun de tes avions n’a été vu en vol au dernier relevé.' : 'Change de filtre pour voir les autres.')
    : empty('Aucun avion', 'Ajoute une immatriculation pour suivre ses vols et le voir sur le radar.', el('button', { className: 'primary', textContent: 'Ajouter un avion', onclick: addSheet })));
  if (planes.length) items.push(el('li', { className: 'export' }, el('button', { className: 'secondary', textContent: 'Envoyer ma liste au robot', onclick: copyList }), pushState(), syncLine()));
  $('list').replaceChildren(...items);
}
// Met à jour qui est en vol, puis redessine seulement si quelque chose a changé.
async function checkFlying() {
  const before = JSON.stringify([...flying]);
  await Promise.all(planes.map(async p => { const v = await liveOf(p); if (v) flying.set(p.reg, v); else flying.delete(p.reg); }));
  if (JSON.stringify([...flying]) !== before && !sorting && !$('planes').hidden) renderPlanes();
}
/* ---------- Notifications ---------- */
// L'appli s'abonne aux notifications du navigateur, puis l'abonnement est envoyé au robot
// (même principe que la liste : un fichier déjà rempli à valider sur GitHub).
const pushOK = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !demo;
const key64 = s => Uint8Array.from(atob((s + '==='.slice((s.length + 3) % 4)).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function enablePush() {
  if (!pushOK()) { toast('Notifications indisponibles ici. Android : utilise Chrome. iPhone : ouvre Spotter depuis l’icône de l’écran d’accueil (iOS 16.4 ou plus).'); return; }
  const vapid = await getJSON('data/vapid.json').catch(() => null);
  if (!vapid?.public) { toast('Le robot prépare encore les notifications : réessaie dans 10 minutes.'); return; }
  if (await Notification.requestPermission() !== 'granted') {
    open('Notifications bloquées', el('p', { className: 'prose', textContent: 'Chrome a refusé les notifications pour Spotter. Pour les autoriser : ⋮ → Paramètres → Paramètres des sites → Notifications, puis autorise ce site, et recommence.' }));
    return;
  }
  let sub;
  try {
    const reg = await navigator.serviceWorker.ready;
    // Toujours un abonnement neuf : l'ancien a pu être coupé par Chrome sans que l'appareil le sache.
    sub = await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key64(vapid.public) });
  } catch (e) { toast('Abonnement impossible : ' + e.message); return; }
  store.set('spotter.pushkey', vapid.public);
  store.set('spotter.push', sub.endpoint);
  store.set('spotter.pushsent', Date.now());
  const name = 'abonnements/' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 13) + '-' + Math.random().toString(36).slice(2, 6) + '.json';
  toRobot('Dernière étape', name, JSON.stringify(sub.toJSON(), null, 2),
    'Notifications autorisées sur cet appareil. GitHub va s’ouvrir avec ton abonnement déjà rempli : appuie deux fois sur « Commit changes ». Le robot t’enverra ensuite une notification à chaque décollage d’un de tes avions et dès qu’il entre au-dessus de la France.',
    'Notifications autorisées sur cet appareil. Touche « Envoyer » : d’ici 10 minutes, tu recevras une notification à chaque décollage d’un de tes avions et dès qu’il entre au-dessus de la France.',
    renderPlanes);
}

// Qui valide les fichiers du robot : le propriétaire du dépôt « alertes » (GitHub s'ouvre), ou un ami
// à qui Spotter a été partagé (il envoie au propriétaire un lien GitHub déjà rempli, dans son dossier amis/<id>/).
// Un appareil déjà abonné chez le propriétaire est reconnu sans question.
// Abonné avant l'arrivée des profils amis (31/12 19 h) : forcément le propriétaire. Après, l'appli demande.
const OWNER = !!store.get('spotter.push', '') && store.get('spotter.pushsent', 0) < Date.UTC(2026, 11, 31, 18);
function toRobot(title, name, value, ownerText, friendText, done, pack) {
  const who = store.get('spotter.role', '') || (OWNER ? 'moi' : '');
  if (!who) {
    const pick = r => { store.set('spotter.role', r); close(); toRobot(title, name, value, ownerText, friendText, done, pack); };
    open('Qui gère le robot ?',
      el('p', { className: 'prose', textContent: 'Les alertes passent par un robot sur GitHub. Il est à toi, ou quelqu’un t’a partagé Spotter ?' }),
      el('button', { className: 'primary wide', textContent: 'Quelqu’un me l’a partagé', onclick: () => pick('ami-' + Math.random().toString(36).slice(2, 8)) }),
      el('button', { className: 'secondary wide', textContent: 'C’est moi (dépôt GitHub)', onclick: () => pick('moi') }));
    return;
  }
  const friend = who !== 'moi';
  const link = (file, v) => 'https://github.com/' + REPO + '/new/main?filename=' + encodeURIComponent((friend ? 'amis/' + who + '/' : '') + file) + '&value=' + encodeURIComponent(v);
  if (!friend) {
    open(title, el('p', { className: 'prose', textContent: ownerText }),
      el('a', { className: 'primary wide', href: link(name, value), target: '_blank', rel: 'noopener', textContent: 'Ouvrir GitHub', onclick: () => { close(); done?.(); } }));
    return;
  }
  const go = async b => {
    b.disabled = true; b.textContent = 'Envoi…';
    try { await drop(name, pack ? await pack(value) : value); close(); toast('Envoyé : ce sera actif d’ici 10 minutes'); done?.(); }
    catch (err) { b.disabled = false; b.textContent = 'Réessayer'; toast('Envoi impossible : vérifie ta connexion et réessaie'); }
  };
  open(title, el('p', { className: 'prose', textContent: friendText }),
    el('button', { className: 'primary wide', textContent: 'Envoyer', onclick: ev => go(ev.currentTarget) }));
}
// Un ami dépose un fichier dans la boîte (un Google Forms, sans compte pour lui) ; le robot du propriétaire la relève
// à chaque passage et le range dans amis/<id>/ : actif en 5 à 10 minutes, personne n'a rien à valider.
async function drop(name, v) {
  const who = store.get('spotter.role', ''), max = 3500, n = Math.max(1, Math.ceil(v.length / max));
  for (let i = 0; i < n; i++) {
    // Envoi « no-cors » : réponse illisible mais dépôt garanti ; une vraie coupure réseau lève une erreur.
    await fetch(BOITE, { method: 'POST', mode: 'no-cors', body: new URLSearchParams({ 'entry.1806839756':
      JSON.stringify({ id: who, name, part: i + 1, n, value: v.slice(i * max, (i + 1) * max) }) }) });
  }
}
const sha16 = async t => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
const isFriend = () => (store.get('spotter.role', '') || 'moi') !== 'moi';
// Synchro d'un ami : l'appli compare ce que le robot a publié (data/amis.json, data/vapid.json) avec ce
// qu'elle a, et renvoie d'elle-même la liste ou l'abonnement qui manque (au plus une fois toutes les 20 min).
let syncing = false, robotSeen = null;
async function autoSync() {
  if (!isFriend() || demo || syncing || !navigator.onLine) return;
  syncing = true;
  try {
    const who = store.get('spotter.role', ''), sent = store.get('spotter.sync', {}), now = Date.now(), again = t => !t || now - t > 20 * 60000;
    const [amis, vapid] = await Promise.all([getJSON('data/amis.json?' + now).catch(() => ({})), getJSON('data/vapid.json?' + now).catch(() => null)]);
    robotSeen = amis?.[who] || null;   // getJSON rend null si le fichier manque
    if (planes.length) {
      const h = await sha16(listText());
      if (robotSeen?.liste !== h && (sent.list !== h || again(sent.listT))) {
        await drop('listes/' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + '.txt', await packList(listText()));
        sent.list = h; sent.listT = now;
      }
    }
    if (pushOK() && Notification.permission === 'granted' && vapid?.abonnes) {
      const sub = await navigator.serviceWorker.ready.then(r => r.pushManager.getSubscription()).catch(() => null);
      const tag = sub && await sha16(sub.endpoint);
      if (sub && !vapid.abonnes.includes(tag) && (sent.sub !== tag || again(sent.subT))) {
        await drop('abonnements/' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 13) + '-' + Math.random().toString(36).slice(2, 6) + '.json', JSON.stringify(sub.toJSON(), null, 2));
        sent.sub = tag; sent.subT = now; store.set('spotter.pushsent', now);
      }
    }
    store.set('spotter.sync', sent);
  } catch (e) { /* hors ligne ou boîte indisponible : nouvel essai au prochain retour dans l'appli */ }
  syncing = false;
  renderSyncLine();
}
function syncLine() { const p = el('p', { className: 'help', id: 'syncline' }); fillSync(p); return p; }
function renderSyncLine() { const p = $('syncline'); if (p) fillSync(p); }
function fillSync(p) {
  if (!isFriend()) { p.hidden = true; return; }
  const h = store.get('spotter.sync', {});
  p.textContent = robotSeen ? '✓ Le robot a ta liste (' + robotSeen.n + ' avions)' + (robotSeen.n !== planes.length ? ' : ta dernière version arrive d’ici 10 minutes' : '')
    : h.listT ? 'Liste envoyée au robot : active d’ici 10 minutes' : 'Ta liste n’est pas encore chez le robot';
}
const BOITE = 'https://docs.google.com/forms/d/e/1FAIpQLScopdjAVcKstivw4I2UGKB5FSI2pb3-lpLwFq1qRRulAKFoLw/formResponse';   // Google Forms du propriétaire
// Liste d'un ami, compressée pour tenir dans des messages courts. Les codes transpondeurs restent : sans eux,
// des immats militaires comme « 605 » ou « 330003 » ne désignent aucun avion précis.
async function packList(text) {
  const z = new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  let s = ''; for (const c of z) s += String.fromCharCode(c);
  return 'Z1:' + btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
// État réel des notifications : le robot publie les empreintes des appareils abonnés ; si celui-ci n'y
// figure plus (abonnement coupé par Chrome), l'appli le signale au lieu d'afficher « activées ».
let pushWarned = false;
async function pushCheck() {
  if (Notification.permission !== 'granted') return 'off';
  const sub = await navigator.serviceWorker.ready.then(r => r.pushManager.getSubscription()).catch(() => null);
  if (!sub) return store.get('spotter.push', '') ? 'lost' : 'off';
  const vapid = await getJSON('data/vapid.json?' + Date.now()).catch(() => null);
  if (!vapid?.abonnes) return 'on';   // ancienne version du robot : pas de vérification possible
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sub.endpoint));
  const tag = [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
  if (vapid.abonnes.includes(tag)) return 'on';
  return Date.now() - store.get('spotter.pushsent', 0) < 40 * 60 * 1000 ? 'pending' : 'lost';
}
const PUSH_TEXT = { on: 'Notifications activées sur cet appareil', off: 'Activer les notifications',
  pending: 'Notifications en cours d’activation (10 min)', lost: 'Notifications coupées : appuie pour les réactiver' };
function pushState() {
  if (!pushOK()) return null;
  const known = store.get('spotter.pushstate', Notification.permission === 'granted' && store.get('spotter.push', '') ? 'on' : 'off');
  // Activées : un appui ne refait pas d'abonnement par erreur (cela couperait celui que le robot utilise) ; il faut le confirmer.
  let state = known;
  const b = el('button', { className: known === 'lost' ? 'alarm' : 'secondary', textContent: PUSH_TEXT[known],
    onclick: () => state !== 'on' ? enablePush() : open('Notifications activées',
      el('p', { className: 'prose', textContent: 'Le robot connaît cet appareil : rien à faire. Si tu ne reçois pourtant rien, refais l’abonnement (l’ancien cessera de marcher).' }),
      isFriend() ? el('button', { className: 'primary wide', textContent: 'M’envoyer une notification d’essai', onclick: () => drop('test/' + Date.now(), '1').then(() => { close(); toast('Demandé : elle arrive d’ici 10 minutes'); }, () => toast('Envoi impossible : vérifie ta connexion')) }) : '',
      el('button', { className: 'secondary wide', textContent: 'Refaire l’abonnement', onclick: () => { close(); enablePush(); } })) });
  pushCheck().then(st => {
    state = st;
    store.set('spotter.pushstate', st);
    b.textContent = PUSH_TEXT[st]; b.className = st === 'lost' ? 'alarm' : 'secondary';
    if (st === 'lost' && !pushWarned) { pushWarned = true; toast('Notifications coupées sur cet appareil : réactive-les en bas de ta liste'); }
  }).catch(() => {});
  return b;
}

// Envoie la liste au robot : ouvre GitHub sur un nouveau fichier déjà rempli dans le dépôt privé « alertes » ;
// il ne reste qu'à valider (« Commit changes »). Le robot lit toujours le fichier le plus récent.
const REPO = 'gwendix44-dev/alertes';
function listText() {
  return (myAirports.length ? 'AEROPORTS ' + myAirports.join(',') + '\n' : '') + planes.map(p => [p.reg, p.hex ? p.hex.toUpperCase() : '', isCiv(p) ? 'CIVIL' : '', isCiv(p) ? (p.airports || []).join(',') : ''].filter(Boolean).join(' ')).join('\n') + '\n';
}
async function copyList() {
  await Promise.all(planes.map(hexOf));
  store.set(KEY, planes);
  const text = listText();
  const name = 'listes/' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + '.txt';
  toRobot('Envoyer ma liste au robot', name, text,
    'GitHub va s’ouvrir avec ta liste déjà remplie (' + planes.length + ' avions). Appuie sur « Commit changes » deux fois, et c’est tout : le robot l’utilise au relevé suivant pour le statut « En vol » partout dans le monde et pour les alertes.',
    'Ta liste est prête (' + planes.length + ' avions). Touche « Envoyer » : d’ici 10 minutes, le robot suivra tes avions (statut « En vol » partout dans le monde et alertes). À refaire après chaque changement de ta liste.', null, packList);
}

/* ---------- Radar ---------- */
function note(text) { $('note').textContent = text; $('note').hidden = !text; }
function show(m, q, full) {
  mode = m;
  const url = full || BASE + q;
  if ($('map').getAttribute('src') !== url) $('map').src = url;
  all('[data-mode]').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === m));
}
// Dernier recours : la base d'avions de tar1090 (celle d'adsb.lol et du radar Planespotters), lue au fil
// du téléchargement (9 Mo compressés) et seulement pour les immatriculations encore introuvables.
const missing = new Set();   // immatriculations sans tiret ni casse
const flatReg = r => r.toUpperCase().replace(/[^A-Z0-9]/g, '');
let scanning = null;
function scanDb(extra) {
  if (scanning) return scanning.then(() => extra?.hex ? null : extra && !missing.has(flatReg(extra.reg)) ? scanDb(extra) : null);
  const want = new Map();
  // Comparaison sans tiret : « PHUTL » trouve « PH-UTL », et l'immatriculation est remise dans sa forme officielle.
  const flat = flatReg;
  for (const p of [...planes, ...(extra ? [extra] : [])]) if (!p.hex && !missing.has(flat(p.reg))) want.set(flat(p.reg), [...(want.get(flat(p.reg)) || []), p]);
  if (!want.size || typeof DecompressionStream === 'undefined') return Promise.resolve();
  scanning = (async () => {
    const r = await fetch('https://raw.githubusercontent.com/wiedehopf/tar1090-db/csv/aircraft.csv.gz');
    if (!r.ok) throw new Error(r.status);
    const reader = r.body.pipeThrough(new DecompressionStream('gzip')).pipeThrough(new TextDecoderStream()).getReader();
    let rest = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (rest + value).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        const a = line.indexOf(';'), b = line.indexOf(';', a + 1);
        const reg = line.slice(a + 1, b), found = want.get(flat(reg));
        if (!found) continue;
        for (const p of found) { p.hex = line.slice(0, a).toLowerCase(); if (p.reg !== reg && flat(p.reg) === flat(reg)) p.reg = reg; }
        want.delete(flat(reg));
        if (!want.size) { reader.cancel(); return; }
      }
    }
  })().catch(() => {}).finally(() => {
    for (const [reg] of want) missing.add(reg);
    store.set(KEY, planes);
    scanning = null;
  });
  return scanning;
}

// Le radar filtre par code transpondeur (hex), pas par immatriculation.
async function hexOf(p) {
  if (p.hex) return p.hex;
  // D'abord l'annuaire publié par le robot (avions vus hier ou aujourd'hui), puis la base adsbdb.
  try {
    const book = await getJSON('data/r/' + (p.reg.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 2) || '_') + '.json');
    const key = book && Object.keys(book).find(k => k.replace(/[^A-Z0-9]/gi, '').toUpperCase() === p.reg.replace(/[^A-Z0-9]/gi, '').toUpperCase());
    if (key) { if (p.reg !== key) p.reg = key; return (p.hex = book[key]); }
  } catch (e) {}
  try {
    const r = await fetch('https://api.adsbdb.com/v0/aircraft/' + encodeURIComponent(p.reg), { signal: AbortSignal.timeout(8000) });
    if (r.ok) p.hex = (await r.json()).response?.aircraft?.mode_s?.toLowerCase();
  } catch (e) {}
  if (!p.hex) await scanDb(planes.includes(p) ? null : p);
  return p.hex;
}
async function locate(reg, hex) {
  const n = ++pass;
  const p = planes.find(x => x.reg === reg) || { reg, hex };
  if (hex && !p.hex) p.hex = hex;
  note('Recherche de ' + reg + '…');
  const h = await hexOf(p);
  if (n !== pass) return;
  if (!h) { show('mine', '', 'https://globe.adsbexchange.com/?reg=' + encodeURIComponent(reg)); note(reg + ' : recherche directe sur ADS-B Exchange (code transpondeur inconnu de l’appli : saisis-le dans sa fiche pour le statut « En vol » et les alertes).'); return; }
  // Historique du jour (UTC, comme ADS-B Exchange) : trajectoire complète, boutons « previous / next » pour les autres jours.
  show('mine', '', 'https://globe.adsbexchange.com/?icao=' + h + '&showTrace=' + new Date().toISOString().slice(0, 10));
  note(reg + ' : historique du jour, avec sa position s’il vole. Les jours précédents sont accessibles dans le panneau History de la carte.');
}
async function mine() {
  const n = ++pass;
  const wanted = planes;
  if (!wanted.length) { note('Ajoute d’abord une immatriculation.'); return; }
  note('Recherche de tes avions…');
  await Promise.all(wanted.map(hexOf));
  if (n !== pass) return; // un autre choix a été fait entre-temps
  store.set(KEY, planes);
  const codes = wanted.map(p => p.hex).filter(Boolean), lost = wanted.filter(p => !p.hex).map(p => p.reg);
  if (!codes.length) { note('Code transpondeur introuvable pour cet avion.'); return; }
  show('mine', '&icaoFilter=' + codes.join(','));
  note((codes.length + (codes.length > 1 ? ' avions suivis' : ' avion suivi')) + ' : visibles seulement en émission et en zone couverte.' + (lost.length ? ' Code introuvable : ' + lost.join(', ') + '.' : ''));
}
function radar(m) { pass++; note(''); show(m, m === 'mil' ? '&filterDbFlag=military,ladd' : ''); }

/* ---------- Historique ---------- */
// Publié par le robot sur 30 jours : décollages et entrées en France (avec le résultat de l'envoi de la
// notification), atterrissages, signaux perdus et retrouvés. Seuls les avions de cette liste sont affichés.
const KINDS = {
  vol: ['Décollage', 'alert'], france: ['Entrée en France', 'alert'], dest: ['Vers mes aéroports', 'alert'], approche: ['Approche (ancienne alerte)', 'alert'],
  pose: ['Atterrissage', 'move'], perdu: ['Signal perdu', 'move'], retrouve: ['Signal retrouvé', 'move'] };
let hfilter = 'all';
const dayName = t => {
  const d = new Date(t * 1000), today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  if (diff === 0) return 'Aujourd’hui';
  if (diff === 1) return 'Hier';
  const s = dateFr(d);
  return s[0].toUpperCase() + s.slice(1);
};
function eventRow(e, inSheet = false) {
  const [label, group] = KINDS[e.k];
  const detail = (e.d || '').replace(/^Aéroport de décollage : /, 'Départ : ').replace(/^Liaison : /, '');
  const tags = el('div', { className: 'tags' });
  if (group === 'alert' && e.n) tags.append(el('span', { className: 'tag ' + (/^envoyée/.test(e.n) ? 'ok' : /^non envoyée/.test(e.n) ? 'ko' : ''), textContent: e.n[0].toUpperCase() + e.n.slice(1) }));
  const inner = [el('span', { className: 'time' }, el('b', { textContent: hm(e.t) })),
    el('span', { className: 'main' },
      el('span', { className: 'top' }, inSheet ? el('span', { className: 'reg', textContent: label }) : el('span', { className: 'reg', textContent: e.p.reg }), inSheet ? '' : el('span', { className: 'type', textContent: label })),
      el('span', { className: 'rest' },
        detail ? el('span', { className: 'sub' }, el('span', { textContent: detail })) : '',
        tags.children.length ? tags : ''))];
  return el('li', { className: 'strip ev k-' + e.k + (inSheet ? ' in' : '') },
    el('span', { className: 'edge' }),
    inSheet ? el('div', { className: 'body' }, ...inner)
      : el('button', { className: 'body', onclick: () => planeSheet(e.p), 'aria-label': e.p.reg + ', ' + label + ', ' + hm(e.t) }, ...inner));
}

async function renderHistory() {
  const list = $('hlist');
  if (!list.children.length) list.replaceChildren(el('li', { className: 'hour', textContent: 'Chargement…' }));
  await Promise.all(planes.map(hexOf));
  const byHex = {};
  planes.forEach(p => { if (p.hex) byHex[p.hex.toLowerCase()] = p; });
  const packs = await Promise.all([...new Set(Object.keys(byHex).map(h => h.slice(0, 2)))]
    .map(x => getJSON('data/hist/' + x + '.json').catch(() => null)));
  const since = Date.now() / 1000 - 30 * 86400, events = [];
  packs.forEach(pack => Object.entries(pack || {}).forEach(([h, evs]) => {
    if (byHex[h]) evs.forEach(([t, k, d, n]) => { if (t >= since && KINDS[k]) events.push({ t, k, d, n, p: byHex[h] }); });
  }));
  events.sort((a, b) => b.t - a.t);
  const failed = events.filter(e => KINDS[e.k][1] === 'alert' && /^non envoyée/.test(e.n)).length;
  $('hnote').textContent = failed ? failed + (failed > 1 ? ' notifications non envoyées' : ' notification non envoyée') + ' sur 30 jours : le détail est sous chaque événement.' : '';
  $('hnote').hidden = !failed;
  const shown = events.filter(e => hfilter === 'all' || KINDS[e.k][1] === hfilter);
  if (!shown.length) {
    list.replaceChildren(el('li', { className: 'empty', textContent: planes.length ? 'Aucun événement sur 30 jours pour tes avions.' : 'Ajoute des avions pour voir leur historique.' }));
    return;
  }
  const items = []; let day = '';
  for (const e of shown) {
    const name = dayName(e.t);
    if (name !== day) { day = name; items.push(el('li', { className: 'hour', textContent: name })); }
    items.push(eventRow(e));
  }
  list.replaceChildren(...items);
}

/* ---------- Mes aéroports ---------- */
// Passages de tes avions (civils et Mes avions) par aéroport : décollages et atterrissages relevés par le robot
// (30 jours), vols captés en Europe de l'Ouest (hier et aujourd'hui), annonces « vers mes aéroports » et saisies.
const PASS = { arr: 'Arrivée', dep: 'Départ', next: 'Annoncé vers cet aéroport' };
async function passages(icaos) {
  await Promise.all(planes.map(hexOf));
  const out = new Map(icaos.map(c => [c, []]));
  const codesIn = s => [...(s || '').matchAll(/\(([A-Z0-9]{4})\)/g)].map(m => m[1]);
  const add = (code, item) => { if (code && out.has(code)) out.get(code).push(item); };
  await Promise.all(planes.map(async p => {
    const [events, moves] = await Promise.all([eventsOf(p), movesOf(p).catch(() => [])]);
    for (const e of events) {
      const c = codesIn(e.d);
      if (e.k === 'vol' || e.k === 'dest' && c.length > 1) add(c[0], { t: e.t, k: 'dep', p });
      if (e.k === 'pose') add(c[0], { t: e.t, k: 'arr', p });
      if (e.k === 'dest') add(c[c.length - 1], { t: e.t, k: 'next', p });
    }
    for (const m of moves || []) add(m.ap, { t: m.t, k: m.k === 'a' ? 'arr' : 'dep', p });
    if (p.manual) { const ia = await iataOf(p.manual.iata); if (ia) add(ia[0], { t: p.manual.t, k: p.manual.k === 'a' ? 'arr' : 'dep', p, manual: true }); }
  }));
  // Un même passage vu par deux sources (robot et relevé en Europe) n'apparaît qu'une fois.
  for (const [code, list] of out) {
    list.sort((a, b) => b.t - a.t);
    out.set(code, list.filter((x, i) => !list.slice(0, i).some(y => y.p === x.p && y.k === x.k && Math.abs(y.t - x.t) < 45 * 60)));
  }
  return out;
}
const passLine = x => PASS[x.k] + ' de ' + x.p.reg + ', ' + when(x.t) + (x.manual ? ' (saisi)' : '');
async function renderAirports() {
  const list = $('alist');
  if (!myAirports.length) {
    list.replaceChildren(empty('Aucun aéroport', 'Ajoute les aéroports où tu photographies : alerte quand un de tes avions part vers l’un d’eux, et historique de leurs passages.',
      el('button', { className: 'primary', textContent: 'Ajouter un aéroport', onclick: addAirport })));
    return;
  }
  if (!list.children.length || list.querySelector('.empty')) list.replaceChildren(el('li', { className: 'hour', textContent: 'Chargement…' }));
  const infos = await Promise.all(myAirports.map(iataOf));
  const icaos = infos.map(i => i?.[0]).filter(Boolean);
  const pass = await passages(icaos);
  const since = Date.now() / 1000 - 30 * 86400;
  list.replaceChildren(...myAirports.map((code, i) => {
    const info = infos[i], items = (info && pass.get(info[0]) || []).filter(x => x.t >= since);
    return el('li', { className: 'card apt' },
      el('button', { className: 'open', onclick: () => airportSheet(code, info, items) },
        el('span', {}, el('span', { className: 'reg', textContent: info ? info[1] : code }),
          el('span', { className: 'livery', textContent: code + (info ? ' · ' + info[0] : ' · code inconnu') }),
          el('span', { className: 'sub', textContent: items.length ? items.length + (items.length > 1 ? ' passages' : ' passage') + ' sur 30 jours. Dernier : ' + passLine(items[0]) : 'Aucun passage de tes avions sur 30 jours' })),
        icon('right')));
  }), el('li', { className: 'export' }, el('p', { className: 'help', textContent: 'Alerte quand un de tes avions part vers un de ces aéroports. Après une modification, pense à « Envoyer ma liste au robot ».' }),
    el('button', { className: 'secondary', textContent: 'Envoyer ma liste au robot', onclick: copyList })));
}
function airportSheet(code, info, items) {
  const rows = []; let day = '';
  for (const x of items) {
    const d = dayName(x.t);
    if (d !== day) { day = d; rows.push(el('li', { className: 'hour', textContent: d })); }
    rows.push(el('li', { className: 'strip ev k-' + (x.k === 'arr' ? 'pose' : x.k === 'dep' ? 'vol' : 'france') },
      el('span', { className: 'edge' }),
      el('button', { className: 'body', onclick: () => planeSheet(x.p) },
        el('span', { className: 'time' }, el('b', { textContent: hm(x.t) })),
        el('span', { className: 'main' },
          el('span', { className: 'top' }, el('span', { className: 'reg', textContent: x.p.reg }), el('span', { className: 'type', textContent: PASS[x.k] })),
          el('span', { className: 'rest' }, el('span', { className: 'sub' }, el('span', { textContent: [isCiv(x.p) ? livery(x.p) || 'Civil' : CATEGORIES[x.p.cat] || '', x.manual ? 'saisi à la main' : ''].filter(Boolean).join(' · ') })))))));
  }
  open((info ? info[1] : code) + ' (' + code + ')',
    rows.length ? el('ul', { className: 'hrows' }, ...rows) : el('p', { className: 'help', textContent: 'Aucun passage de tes avions sur 30 jours. Les passages viennent du robot (décollages, atterrissages, annonces), des vols captés en Europe de l’Ouest et de tes saisies.' }),
    el('button', { className: 'secondary wide', textContent: 'Retirer cet aéroport', onclick: () => {
      myAirports = myAirports.filter(c => c !== code); store.set('spotter.airports', myAirports); close(); renderAirports();
      toast(code + ' retiré : envoie ta liste au robot');
    } }));
}
function addAirport() {
  const f = airportsField([]);
  const form = el('form', {}, f.input, f.hint, el('button', { className: 'primary wide', textContent: 'Ajouter' }));
  form.onsubmit = e => {
    e.preventDefault();
    const codes = f.codes().filter(c => !myAirports.includes(c));
    if (!codes.length) { close(); return; }
    myAirports = [...myAirports, ...codes]; store.set('spotter.airports', myAirports); close(); renderAirports();
    toast(codes.join(', ') + ' ajouté : envoie ta liste au robot');
  };
  open('Ajouter un aéroport', form);
  f.input.focus();
}
$('addapt').onclick = addAirport;

/* ---------- Navigation ---------- */
function view(name) {
  if (name === 'civils' || name === 'planes') { scope = name === 'civils' ? 'civ' : 'watch'; cat = ''; query = ''; if ($('find')) $('find').value = ''; }
  const shown = name === 'civils' ? 'planes' : name;
  for (const n of ['radar', 'planes', 'airports', 'history']) $(n).hidden = n !== shown;
  all('nav button').forEach(b => b.dataset.view === name ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (name === 'radar' && !$('map').getAttribute('src') && mode === 'mil') radar('mil');
  if (shown === 'planes') renderPlanes();
  if (name === 'history') renderHistory();
  if (name === 'airports') renderAirports();
}

all('nav button').forEach(b => b.onclick = () => view(b.dataset.view));
all('[data-order]').forEach(b => b.onclick = () => {
  order = b.dataset.order; store.set('spotter.order', order); recencyLoad = 0; renderPlanes();
});
all('[data-h]').forEach(b => b.onclick = () => {
  hfilter = b.dataset.h;
  all('[data-h]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  renderHistory();
});
all('[data-mode]').forEach(b => b.onclick = () => b.dataset.mode === 'mine' ? mine() : radar(b.dataset.mode));
all('[data-open="add"]').forEach(b => b.onclick = addSheet);
let typingFind;
$('find').oninput = () => { clearTimeout(typingFind); typingFind = setTimeout(() => { query = $('find').value.trim(); renderPlanes(); }, 120); };
$('sort').onclick = () => { sorting = !sorting; renderPlanes(); };

renderPlanes();
checkFlying();
{
  const wanted = new URLSearchParams(location.search).get('avion');
  const p = wanted && planes.find(x => x.reg === wanted);
  if (p) { history.replaceState(null, '', location.pathname); planeSheet(p); }
}
setInterval(() => { if (!document.hidden) checkFlying(); }, 60000);
setInterval(() => { if (!document.hidden) autoSync(); }, 2 * 60000);   // une liste modifiée part d'elle-même
setInterval(() => { if (!document.hidden && !$('planes').hidden && !sorting) { shardCache.clear(); renderPlanes(); } }, 10 * 60000);
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  // Revenu après 15 min : rechargement, pour toujours avoir la dernière version (un iPhone garde l'appli en mémoire).
  if (hiddenAt && Date.now() - hiddenAt > 15 * 60000 && !document.querySelector('dialog[open]')) { location.reload(); return; }
  checkFlying(); autoSync();
});
autoSync();
if ('serviceWorker' in navigator && !demo) navigator.serviceWorker.register('sw.js').catch(() => {});
