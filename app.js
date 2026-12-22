const $ = id => document.getElementById(id);
const all = s => [...document.querySelectorAll(s)];
const demo = window.DEMO;
const KEY = demo ? 'spotter.demo' : 'spotter.planes';
const BASE = 'https://radar.planespotters.net/?lat=48.8&lon=2.4&zoom=5.5';
const PATH = {
  plane: 'M21 16v-2l-8-5V3.500a1.500 1.500 0 00-3 0V9l-8 5v2l8-2.500V19l-2 1.500V22l3.500-1 3.500 1v-1.500L13 19v-5.500z',
  star: 'M12 3.500l2.600 5.300 5.900.900-4.200 4.100 1 5.800-5.300-2.800-5.300 2.800 1-5.800-4.200-4.100 5.900-.900z',
  down: 'M6 9.500l6 6 6-6', right: 'M9 6l6 6-6 6',
};
const WORD = { a: 'Arrivée', d: 'Départ', g: 'Au sol' };
const CATS = { mil: ['Militaires', r => r.f & 1], ladd: ['LADD', r => r.f & 8], priv: ['Vols privés', r => r.f & 16], new: ['Nouveaux ici', r => r.n] };
const region = (() => { try { return new Intl.DisplayNames(['fr'], { type: 'region' }); } catch (e) { return null; } })();
const country = iso => { try { return (iso && region?.of(iso)) || iso || ''; } catch (e) { return iso || ''; } };
const hm = t => new Date(t * 1000).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const ago = t => { const m = Math.max(0, Math.round((Date.now() / 1000 - t) / 60)); return m < 1 ? 'à l’instant' : 'il y a ' + (m < 60 ? m + ' min' : Math.round(m / 60) + ' h'); };
const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/-/g, '');
const store = {
  get: (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch (e) { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
};

let planes = store.get(KEY, null);
if (!Array.isArray(planes)) planes = demo ? demo.saved : [];
let pins = store.get('spotter.pins', ['LFRS', 'LFPB', 'LFPG']);
let code = store.get('spotter.apt', 'LFRS');
if (typeof code !== 'string' || !/^[A-Z]{4}$/.test(code)) code = 'LFRS';
let jump = true, index = null, index1 = null, day = 'today', cur = null, seen = null, status = 'd', query = '', list = 'fav', mode = 'mil', pass = 0;
let filters = { al: '', ty: '', place: '', cat: '', mine: false };
const files = new Map();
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

/* ---------- Aéroports ---------- */
function apt(c) {
  const row = index?.airports.find(a => a[0] === c) || index1?.airports.find(a => a[0] === c);
  return row ? { code: row[0], iata: row[1], name: row[2], city: row[3], iso: row[4], typ: row[5], n: row[6] + row[7] + row[8] }
    : { code: c, iata: '', name: '', city: '', iso: '', typ: '', n: 0 };
}
const label = a => a.name || a.city || a.code;
const airline = r => r.al || r.op || (r.f & 16 ? 'Vol privé' : r.f & 1 ? 'Militaire' : 'Non identifiée');
const place = r => r.o ? (r.on || r.o) + ' (' + r.o + ')' : '';

async function loadIndex() {
  try {
    [index, index1] = await Promise.all([getJSON('data/index.json'), getJSON('data/j1/index.json').catch(() => null)]);
  } catch (e) { $('when').textContent = 'Connexion impossible, nouvel essai dans une minute'; }
}
const dayLabel = d => new Date(d + 'T12:00:00Z').toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
async function loadAirport(force) {
  const c = code, d = day, key = d + c, hit = files.get(key);
  if (hit && !force && Date.now() - hit.at < (d === 'j1' ? 600000 : 60000)) { cur = hit.data; renderAirport(); return; }
  try {
    const path = d === 'j1' ? 'data/j1/a/' : 'data/a/';
    const data = (await getJSON(path + c + '.json')) || { code: c, updated: index?.updated, day: index1?.day, f: [] };
    files.set(key, { at: Date.now(), data });
    if (c === code && d === day) { cur = data; renderAirport(); }
  } catch (e) {
    if (!cur) $('flights').replaceChildren(empty('Données indisponibles', 'Vérifie la connexion. L’appli réessaie toute seule.'));
  }
}
function setAirport(c) {
  code = c;
  store.set('spotter.apt', c);
  filters = { al: '', ty: '', place: '', cat: '', mine: false };
  query = ''; $('q').value = '';
  cur = null;
  jump = true;
  renderAirport();
  loadAirport();
}

const isSaved = r => planes.some(p => (r.r && p.reg === r.r) || (r.h && p.hex === r.h));
function matches(r) {
  if (filters.al && airline(r) !== filters.al) return false;
  if (filters.ty && (r.ty || 'Inconnu') !== filters.ty) return false;
  if (filters.place && place(r) !== filters.place) return false;
  if (filters.cat && !CATS[filters.cat][1](r)) return false;
  if (filters.mine && !isSaved(r)) return false;
  if (query) {
    const q = norm(query);
    if (![r.r, r.c, r.ty, r.al, r.on, r.o, r.h].some(v => norm(v).includes(q))) return false;
  }
  return true;
}

function renderAirport() {
  const a = apt(code);
  $('code').textContent = code;
  $('aptname').textContent = a.name || code;
  $('pin').setAttribute('aria-pressed', pins.includes(code));
  const missed = index?.missed?.length ? ', relevé partiel' : '';
  all('[data-day]').forEach(b => b.setAttribute('aria-pressed', b.dataset.day === day));
  $('tabg').hidden = day === 'j1';
  if (day === 'j1' && status === 'g') status = 'd';
  $('when').textContent = !cur ? 'Chargement' : day === 'j1'
    ? (index1 ? 'Hier, journée complète' : 'Journée d’hier pas encore calculée')
    : (demo ? 'Données d’exemple, ' : 'Relevé ') + ago(cur.updated || index?.updated || 0) + missed;
  const rows = cur?.f || [];
  all('[data-status]').forEach(b => {
    b.setAttribute('aria-pressed', b.dataset.status === status);
    b.querySelector('i').textContent = cur ? rows.filter(r => r.k === b.dataset.status).length : '';
  });
  const now = rows.filter(r => r.k === status);
  renderChips(now);
  if (!cur) { $('flights').replaceChildren(empty('Chargement', 'Récupération des mouvements…')); return; }
  const shown = now.filter(matches).sort((x, y) => x.t - y.t);
  const out = [];
  let hour = null;
  for (const r of shown) {
    const h = new Date(r.t * 1000).getHours();
    if (h !== hour) { hour = h; out.push(el('li', { className: 'hour', textContent: (status === 'g' ? 'Vus vers ' : '') + h + ' h' })); }
    out.push(strip(r));
  }
  if (!shown.length) out.push(now.length
    ? empty('Aucun avion avec ces filtres', 'Retire un filtre ou change la recherche.', el('button', { className: 'primary', textContent: 'Tout afficher', onclick: () => { filters = { al: '', ty: '', place: '', cat: '', mine: false }; query = ''; $('q').value = ''; renderAirport(); } }))
    : day === 'j1' && !index1 ? empty('Journée d’hier pas encore prête', 'Elle est calculée chaque nuit à partir de l’archive adsb.lol, publiée vers 4 h 30.')
    : empty(status === 'g' ? 'Aucun avion vu au sol' : 'Aucun mouvement relevé', day === 'j1' ? 'Aucun avion capté sur cet aéroport hier.' : 'Rien sur les dernières 24 h. Les petits terrains et les avions sans transpondeur actif échappent souvent aux récepteurs.'));
  out.push(more(a));
  $('flights').replaceChildren(...out);
  // Ordre chronologique. Aujourd'hui, on arrive directement sur les derniers mouvements ;
  // hier, on part du début de la journée.
  if (jump) {
    jump = false;
    const strips = $('flights').querySelectorAll('.strip');
    if (day === 'today' && strips.length) strips[strips.length - 1].scrollIntoView({ block: 'end' });
    else $('flights').scrollTop = 0;
  }
}

function more(a) {
  return el('li', { className: 'more' },
    el('p', { textContent: day === 'j1'
      ? 'Journée reconstituée à partir de toutes les traces de l’archive adsb.lol, privés et militaires compris. Seuls manquent les avions qui n’émettaient pas ou hors couverture.'
      : 'Aujourd’hui : mouvements captés environ toutes les 10 minutes, donc incomplets. La journée complète est disponible le lendemain dans « Hier ». Les vols à venir n’y sont pas.' }),
    el('div', { className: 'two' }, ...programme(a)));
}
function programme(a) {
  const fr24 = a.iata ? 'https://www.flightradar24.com/data/airports/' + a.iata.toLowerCase() : 'https://www.flightradar24.com/airport/' + a.code.toLowerCase();
  return [el('a', { className: 'secondary', href: fr24, target: '_blank', rel: 'noopener', textContent: 'FlightRadar24' }),
    el('a', { className: 'secondary', href: 'https://www.flightaware.com/live/airport/' + a.code, target: '_blank', rel: 'noopener', textContent: 'FlightAware' })];
}

function renderChips(now) {
  const defs = [['al', 'Compagnie', airline], ['ty', 'Modèle', r => r.ty || 'Inconnu']];
  if (status !== 'g') defs.push(['place', status === 'a' ? 'Provenance' : 'Destination', place]);
  const chips = defs.map(([key, name, get]) => {
    const v = filters[key];
    return el('button', { className: 'chip' + (v ? ' set' : ''), onclick: () => pick(name, now, get, key) }, v || name, icon('down'));
  });
  const c = filters.cat;
  chips.push(el('button', { className: 'chip' + (c ? ' set' : ''), onclick: () => pickCat(now) }, c ? CATS[c][0] : 'Catégorie', icon('down')));
  chips.push(el('button', { className: 'chip toggle', 'aria-pressed': filters.mine, textContent: 'Mes avions', onclick: () => { filters.mine = !filters.mine; renderAirport(); } }));
  $('chips').replaceChildren(...chips);
}

function choices(title, items, current, choose) {
  const search = el('input', { type: 'search', placeholder: 'Chercher', 'aria-label': 'Chercher dans ' + title.toLowerCase() });
  const box = el('div');
  const row = (v, text, n) => {
    const b = el('button', { className: 'opt', onclick: () => { close(); choose(v); } }, el('span', { textContent: text }), el('span', { textContent: n }));
    if (v === current) b.setAttribute('aria-current', 'true');
    return b;
  };
  const draw = () => {
    const q = norm(search.value);
    box.replaceChildren(...items.filter(i => !q || norm(i[1]).includes(q)).map(i => row(...i)));
  };
  search.oninput = draw;
  draw();
  open(title, items.length > 8 ? el('label', { className: 'search' }, search) : null, box);
}
function pick(title, now, get, key) {
  const counts = new Map();
  for (const r of now) { const v = get(r); if (v) counts.set(v, (counts.get(v) || 0) + 1); }
  const items = [['', 'Tout afficher', now.length], ...[...counts].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([v, n]) => [v, v, n])];
  choices(title, items, filters[key], v => { filters[key] = v; renderAirport(); });
}
function pickCat(now) {
  const items = [['', 'Tout afficher', now.length], ...Object.entries(CATS).map(([k, [name, test]]) => [k, name, now.filter(test).length]).filter(i => i[2])];
  choices('Catégorie', items, filters.cat, v => { filters.cat = v; renderAirport(); });
}

function strip(r) {
  const saved = isSaved(r);
  const tags = [r.f & 1 && el('span', { className: 'tag mil', textContent: 'Militaire' }), r.f & 8 && el('span', { className: 'tag', textContent: 'LADD' }),
    r.f & 16 && el('span', { className: 'tag', textContent: 'Privé' }), r.n && el('span', { className: 'tag new', textContent: 'Nouveau ici' })].filter(Boolean);
  const where = r.k === 'g' ? 'au sol depuis ' + hm(r.t0 || r.t) : r.on ? (r.k === 'a' ? 'de ' : 'vers ') + r.on : '';
  const body = el('button', { className: 'body', onclick: () => planeSheet(r), 'aria-label': (r.r || r.c || r.h) + ', ' + WORD[r.k] + ' ' + hm(r.t) },
    el('div', { className: 'time' }, el('b', { textContent: hm(r.t) }), r.k === 'g' ? el('small', { textContent: 'vu' }) : null),
    el('div', { className: 'main' },
      el('div', { className: 'top' }, el('span', { className: 'reg', textContent: r.r || r.c || r.h.toUpperCase() }), el('span', { className: 'type', textContent: r.ty || 'Type inconnu' })),
      el('div', { className: 'rest' },
        el('div', { className: 'sub' }, el('span', { className: 'op', textContent: airline(r) }), where && el('span', { textContent: where })),
        tags.length ? el('div', { className: 'tags' }, ...tags) : null)));
  const star = el('button', { className: 'star', disabled: !r.r && !r.h, 'aria-pressed': saved, 'aria-label': saved ? 'Retirer ' + (r.r || r.h) : 'Mettre ' + (r.r || r.h) + ' en favori',
    onclick: () => { if (saved) remove(r.r || r.h); else { put(r.r || r.h.toUpperCase(), 'fav', r.h); toast((r.r || r.h) + ' ajouté aux favoris'); } } }, icon('star'));
  return el('li', { className: 'strip ' + r.k }, el('span', { className: 'edge' }), body, star);
}

/* ---------- Choix de l'aéroport ---------- */
function airportSheet() {
  if (!index) { toast('La liste des aéroports n’est pas encore chargée'); return; }
  let byCountry = false;
  const src = day === 'j1' && index1 ? index1 : index;
  const other = src === index ? index1 : index;
  const known = new Set(src.airports.map(a => a[0]));
  const toRow = r => ({ code: r[0], iata: r[1], name: r[2], city: r[3], iso: r[4], typ: r[5], n: src === index1 && !known.has(r[0]) ? 0 : r[6] + r[7] + r[8] });
  const rows = [...src.airports.map(toRow), ...(other?.airports || []).filter(r => !known.has(r[0])).map(r => ({ ...toRow(r), n: 0 })),
    ...pins.filter(p => !known.has(p) && !other?.airports.some(r => r[0] === p)).map(p => apt(p))];
  const search = el('input', { type: 'search', placeholder: 'Ville, nom, code OACI ou IATA', 'aria-label': 'Chercher un aéroport', autocomplete: 'off' });
  const sort = el('button', { className: 'link' });
  const box = el('div');
  const line = a => {
    const b = el('button', { className: 'opt', onclick: () => { close(); setAirport(a.code); } },
      el('span', {}, el('b', { textContent: a.code }), el('span', { className: 'nm' }, el('span', { textContent: a.name || a.code }), el('small', { textContent: [a.city, country(a.iso)].filter(Boolean).join(', ') }))),
      el('span', { textContent: a.n ? a.n + ' mvt' : '' }));
    if (a.code === code) b.setAttribute('aria-current', 'true');
    return b;
  };
  const draw = () => {
    const q = norm(search.value);
    let found = q ? rows.filter(a => [a.code, a.iata, a.name, a.city, country(a.iso)].some(v => norm(v).includes(q))) : rows;
    const out = [];
    if (!q) {
      const pinned = pins.map(p => rows.find(a => a.code === p)).filter(Boolean);
      if (pinned.length) out.push(el('p', { className: 'group', textContent: 'Épinglés' }), ...pinned.map(line));
    }
    if (byCountry) {
      found = [...found].sort((x, y) => country(x.iso).localeCompare(country(y.iso)) || y.n - x.n);
      let last = null;
      for (const a of found.slice(0, 300)) {
        if (a.iso !== last) { last = a.iso; out.push(el('p', { className: 'group', textContent: country(a.iso) || 'Autres' })); }
        out.push(line(a));
      }
    } else {
      if (!q) out.push(el('p', { className: 'group', textContent: day === 'j1' ? 'Les plus actifs hier' : 'Les plus actifs sur 24 h' }));
      out.push(...found.slice(0, 120).map(line));
    }
    if (q && !found.length) out.push(el('p', { className: 'help', textContent: 'Aucun aéroport de la zone suivie ne correspond, ou aucun mouvement n’y a été relevé depuis 24 h.' }));
    if (found.length > (byCountry ? 300 : 120)) out.push(el('p', { className: 'help', textContent: 'Précise la recherche pour voir les autres aéroports.' }));
    box.replaceChildren(...out);
    sort.textContent = byCountry ? 'Classer par activité' : 'Classer par pays';
  };
  search.oninput = draw;
  sort.onclick = () => { byCountry = !byCountry; draw(); };
  draw();
  open('Aéroports', el('label', { className: 'search' }, search), sort, box);
  if (matchMedia('(min-width: 860px)').matches) search.focus();
}

function infoSheet() {
  const a = apt(code);
  const missed = index?.missed || [];
  open(a.name || code,
    el('div', { className: 'prose' },
      el('p', { textContent: 'Les mouvements viennent d’un relevé des positions d’avions, environ toutes les 10 minutes (GitHub en décale parfois). Un départ est compté quand l’avion quitte le sol ou monte près de l’aéroport, une arrivée quand il descend ou se pose.' }),
      el('p', { textContent: 'Sont absents : les vols à venir, les avions sans transpondeur actif et ceux sous la couverture des récepteurs. Pour le programme complet :' })),
    el('div', { className: 'two' }, ...programme(a)),
    missed.length ? el('p', { className: 'help', textContent: 'Dernier relevé incomplet, zones manquantes : ' + missed.join(', ') + '.' }) : null,
    el('p', { className: 'help', textContent: 'Données : adsb.lol (licence ODbL), VRS standing data (trajets), OurAirports (aéroports), Planespotters.net (photos et radar).' }));
}

/* ---------- Avions enregistrés ---------- */
function put(reg, where, hex) {
  const p = planes.find(x => x.reg === reg);
  if (p) { p.list = where; if (hex) p.hex = hex; } else planes.unshift(hex ? { reg, list: where, hex } : { reg, list: where });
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
  if (cur) renderAirport();
  renderPlanes();
  if (mode === 'mine') mine();
}

async function getPhoto(reg) {
  if (demo || !reg) return null;
  if (!photos.has(reg)) photos.set(reg, fetch('https://api.planespotters.net/pub/photos/reg/' + encodeURIComponent(reg))
    .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(j => j.photos?.[0] || null)
    .catch(() => { photos.delete(reg); return null; }));
  return photos.get(reg);
}
function shot(reg) {
  const box = el('div', { className: 'shot' }, icon('plane'));
  getPhoto(reg).then(p => {
    if (!p) return;
    box.classList.add('has');
    box.replaceChildren(
      el('a', { href: p.link, target: '_blank', rel: 'noopener' }, el('img', { src: p.thumbnail_large.src, alt: 'Photo de ' + reg, loading: 'lazy' })),
      el('a', { className: 'credit', href: p.link, target: '_blank', rel: 'noopener', textContent: '© ' + p.photographer + ' / Planespotters' }));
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
  const form = el('form', {}, input, err,
    el('div', { className: 'two' },
      el('button', { className: 'primary', value: 'fav', textContent: 'Mettre en favori' }),
      el('button', { className: 'secondary', value: 'watch', textContent: 'Surveiller' })),
    el('p', { className: 'help', textContent: 'Les favoris forment ta liste principale, les avions surveillés sont rangés à part. Les deux apparaissent sur le radar avec « Les miens » et dans les alertes.' }));
  form.onsubmit = e => {
    e.preventDefault();
    const reg = input.value.trim().toUpperCase(), where = e.submitter?.value || 'fav';
    if (!/^[A-Z0-9][A-Z0-9-]{1,9}$/.test(reg)) { err.textContent = 'Saisis une immatriculation, par exemple F-RARF.'; return; }
    close();
    toast(put(reg, where) ? reg + (where === 'fav' ? ' ajouté aux favoris' : ' ajouté aux surveillés') : 'Enregistrement impossible sur cet appareil');
  };
  open('Ajouter un avion', form);
  input.focus();
}

function planeSheet(r) {
  const reg = r.r || r.reg || '';
  const id = reg || (r.h || '').toUpperCase();
  const p = planes.find(x => x.reg === id || (r.h && x.hex === r.h));
  const fact = (k, v) => v ? el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: v })) : null;
  const a = r.ap ? apt(r.ap) : apt(code);
  const when = (day === 'j1' && r.k && !r.ap ? 'hier ' : '') + 'à ' + hm(r.t);
  const move = r.k ? (r.k === 'g' ? 'Vu au sol à ' + label(a) + ', ' + when : WORD[r.k] + ' ' + (r.k === 'a' ? 'à ' : 'de ') + label(a) + ', ' + when) : '';
  const hex = r.h || p?.hex;
  const actions = p
    ? [el('button', { className: 'link', textContent: p.list === 'fav' ? 'Passer en surveillé' : 'Passer en favori', onclick: () => { put(p.reg, p.list === 'fav' ? 'watch' : 'fav'); planeSheet(r); } }),
       el('button', { className: 'link danger', textContent: 'Retirer de mes avions', onclick: () => { close(); remove(p.reg); } })]
    : [el('div', { className: 'two' },
        el('button', { className: 'primary', textContent: 'Mettre en favori', onclick: () => { put(id, 'fav', r.h); toast(id + ' ajouté aux favoris'); planeSheet(r); } }),
        el('button', { className: 'secondary', textContent: 'Surveiller', onclick: () => { put(id, 'watch', r.h); toast(id + ' ajouté aux surveillés'); planeSheet(r); } }))];
  open(id, shot(reg),
    el('dl', { className: 'facts' },
      fact('Mouvement', move),
      fact('Provenance', r.k === 'a' ? place(r) : ''), fact('Destination', r.k === 'd' ? place(r) : ''),
      fact('Modèle', r.ty), fact('Compagnie', r.k ? airline(r) : ''), fact('Vol', r.c),
      fact('Code transpondeur', hex ? hex.toUpperCase() : ''),
      fact('Liste', p ? (p.list === 'fav' ? 'Favoris' : 'Surveillés') : ''),
      fact('Détection', r.k && r.k !== 'g' ? (r.e ? 'Déduite de la trajectoire' : 'Observée') : '')),
    ...actions,
    el('div', { className: 'two' },
      el('button', { className: 'secondary', textContent: 'Voir sur le radar', disabled: !hex && !reg, onclick: () => { close(); view('radar'); locate(id, hex); } }),
      el('a', { className: 'secondary', textContent: 'Planespotters', target: '_blank', rel: 'noopener', href: 'https://www.planespotters.net/search?q=' + encodeURIComponent(reg || id) })),
    reg ? el('a', { className: 'link', textContent: 'Historique sur FlightRadar24', target: '_blank', rel: 'noopener', href: 'https://www.flightradar24.com/data/aircraft/' + encodeURIComponent(reg.toLowerCase()) }) : null);
}

async function loadSeen() {
  try { seen = (await getJSON('data/seen.json')) || {}; } catch (e) {}
  for (const p of planes) if (!p.hex && seen?.[p.reg]) p.hex = seen[p.reg][3];
  renderPlanes();
}
function renderPlanes() {
  all('[data-list]').forEach(b => {
    b.setAttribute('aria-pressed', b.dataset.list === list);
    b.querySelector('i').textContent = planes.filter(p => p.list === b.dataset.list).length;
  });
  const shown = planes.filter(p => p.list === list);
  const said = { a: 'Arrivé à ', d: 'Parti de ', g: 'Vu au sol à ' };
  const items = shown.map(p => {
    const s = seen?.[p.reg];
    const last = s ? said[s[1]] + label(apt(s[0])) + ' (' + s[0] + '), ' + ago(s[2]) : seen ? 'Pas vu depuis 24 h dans la zone suivie' : 'Recherche du dernier passage…';
    return el('li', { className: 'card' }, shot(p.reg),
      el('button', { className: 'open', onclick: () => planeSheet(s ? { r: p.reg, h: s[3], k: s[1], ap: s[0], t: s[2] } : { r: p.reg, h: p.hex }) },
        el('span', {}, el('span', { className: 'reg', textContent: p.reg }), el('span', { className: 'sub', textContent: last })),
        icon('right')));
  });
  if (!shown.length) items.push(empty(list === 'fav' ? 'Aucun favori' : 'Aucun avion surveillé', 'Ajoute une immatriculation, ou touche l’étoile d’un avion dans la liste d’un aéroport.',
    el('button', { className: 'primary', textContent: 'Ajouter un avion', onclick: addSheet })));
  if (planes.length) items.push(el('li', { className: 'export' }, el('button', { className: 'secondary', textContent: 'Copier ma liste pour les alertes', onclick: copyList })));
  $('list').replaceChildren(...items);
}
// Une ligne par avion, au format du fichier liste.txt lu par le robot d'alertes.
async function copyList() {
  const text = planes.map(p => p.hex ? p.reg + ' ' + p.hex.toUpperCase() : p.reg).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    toast('Liste copiée : colle-la dans liste.txt sur GitHub');
  } catch (e) {
    const area = el('textarea', { className: 'field', value: text, rows: 8, readOnly: true, 'aria-label': 'Ma liste' });
    open('Ma liste', area, el('p', { className: 'help', textContent: 'Sélectionne tout, copie, puis colle dans liste.txt.' }));
    area.select();
  }
}

/* ---------- Radar ---------- */
function note(text) { $('note').textContent = text; $('note').hidden = !text; }
function show(m, q) {
  mode = m;
  if ($('map').getAttribute('src') !== BASE + q) $('map').src = BASE + q;
  all('[data-mode]').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === m));
}
// Le radar filtre par code transpondeur (hex), pas par immatriculation.
async function hexOf(p) {
  if (p.hex) return p.hex;
  if (seen?.[p.reg]) return (p.hex = seen[p.reg][3]);
  try {
    const r = await fetch('https://api.adsbdb.com/v0/aircraft/' + encodeURIComponent(p.reg), { signal: AbortSignal.timeout(8000) });
    if (r.ok) p.hex = (await r.json()).response?.aircraft?.mode_s?.toLowerCase();
  } catch (e) {}
  return p.hex;
}
async function locate(reg, hex) {
  const n = ++pass;
  const p = planes.find(x => x.reg === reg) || { reg, hex };
  if (hex && !p.hex) p.hex = hex;
  note('Recherche de ' + reg + '…');
  const h = await hexOf(p);
  if (n !== pass) return;
  if (!h) { note('Code transpondeur introuvable pour ' + reg + '.'); return; }
  show('mine', '&icaoFilter=' + h);
  note(reg + ' : visible seulement s’il émet et se trouve en zone couverte. Dézoome si besoin.');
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

/* ---------- Navigation ---------- */
function view(name) {
  for (const n of ['radar', 'airport', 'planes']) $(n).hidden = n !== name;
  all('nav button').forEach(b => b.dataset.view === name ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (name === 'radar' && !$('map').getAttribute('src') && mode === 'mil') radar('mil');
  if (name === 'planes') loadSeen();
}

all('nav button').forEach(b => b.onclick = () => view(b.dataset.view));
all('[data-mode]').forEach(b => b.onclick = () => b.dataset.mode === 'mine' ? mine() : radar(b.dataset.mode));
all('[data-status]').forEach(b => b.onclick = () => { status = b.dataset.status; filters.place = ''; jump = true; renderAirport(); });
all('[data-list]').forEach(b => b.onclick = () => { list = b.dataset.list; renderPlanes(); });
all('[data-day]').forEach(b => b.onclick = () => { if (day === b.dataset.day) return; day = b.dataset.day; cur = null; jump = true; filters = { al: '', ty: '', place: '', cat: '', mine: false }; renderAirport(); loadAirport(); });
all('[data-open="add"]').forEach(b => b.onclick = addSheet);
$('apt').onclick = airportSheet;
$('info').onclick = infoSheet;
$('pin').onclick = () => {
  pins = pins.includes(code) ? pins.filter(p => p !== code) : [code, ...pins];
  store.set('spotter.pins', pins);
  renderAirport();
  toast(pins.includes(code) ? code + ' épinglé en tête de liste' : code + ' n’est plus épinglé');
};
let typing;
$('q').oninput = () => { clearTimeout(typing); typing = setTimeout(() => { query = $('q').value.trim(); renderAirport(); }, 150); };

renderAirport();
renderPlanes();
(async () => { await loadIndex(); await loadAirport(); })();
setInterval(async () => { if (!document.hidden) { await loadIndex(); await loadAirport(day === 'today'); } }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadAirport(); });
if ('serviceWorker' in navigator && !demo) navigator.serviceWorker.register('sw.js').catch(() => {});
