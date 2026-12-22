const $ = id => document.getElementById(id);
const all = s => [...document.querySelectorAll(s)];
const BASE = 'https://radar.planespotters.net/?lat=48.8&lon=2.4&zoom=5.5';
const demo = window.DEMO;
const KEY = demo ? 'spotter.demo' : 'spotter.planes';
const PLANE = 'M21 16v-2l-8-5V3.500a1.500 1.500 0 00-3 0V9l-8 5v2l8-2.500V19l-2 1.500V22l3.500-1 3.500 1v-1.500L13 19v-5.500z';
const WORD = { sol: 'au sol', arrivee: 'en arrivée', depart: 'au départ' };
const COUNTRY = { LF: 'France', LS: 'Suisse', EG: 'Royaume-Uni', EB: 'Belgique', EH: 'Pays-Bas', ED: 'Allemagne', LE: 'Espagne', LI: 'Italie' };

let planes = null;
try { planes = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
if (!Array.isArray(planes)) planes = demo ? [{ reg: 'A7-XAA', list: 'fav' }, { reg: 'F-XBBB', list: 'fav' }, { reg: 'HB-XME', list: 'watch' }] : [];
let data = null, status = 'sol', list = 'fav', mode = 'mil', apt = 'LFPB', pass = 0;
let filters = { airline: '', type: '', place: '', kind: '' };
try { apt = localStorage.getItem('spotter.apt') || apt; } catch (e) {}
const photos = new Map(); // mémoire seulement : les photos ne sont pas stockées

const save = () => { try { localStorage.setItem(KEY, JSON.stringify(planes)); return true; } catch (e) { return false; } };
const ago = t => { const m = Math.max(0, Math.round((Date.now() / 1000 - t) / 60)); return m < 1 ? 'à l’instant' : 'il y a ' + (m < 60 ? m + ' min' : Math.round(m / 60) + ' h'); };
const lastSeen = reg => data?.planes.filter(x => x.reg === reg).sort((a, b) => b.seen - a.seen)[0];
const find = reg => planes.find(p => p.reg === reg);

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k.includes('-') ? n.setAttribute(k, v) : (n[k] = v);
  n.append(...kids.filter(Boolean));
  return n;
}
function icon(d) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', d);
  s.append(p);
  return s;
}
const empty = (title, text, action) => el('li', { className: 'empty' }, el('h3', { textContent: title }), el('p', { textContent: text }), action || null);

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

/* ---------- Photos ---------- */
async function getPhoto(reg) {
  if (demo) return null;
  if (!photos.has(reg)) photos.set(reg, fetch('https://api.planespotters.net/pub/photos/reg/' + encodeURIComponent(reg))
    .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(j => j.photos?.[0] || null)
    .catch(() => { photos.delete(reg); return null; }));
  return photos.get(reg);
}
function shot(reg) {
  const box = el('div', { className: 'shot' }, icon(PLANE));
  getPhoto(reg).then(p => {
    if (!p) return;
    box.classList.add('has');
    box.replaceChildren(
      el('a', { href: p.link, target: '_blank', rel: 'noopener' }, el('img', { src: p.thumbnail_large.src, alt: 'Photo de ' + reg, loading: 'lazy' })),
      el('a', { className: 'credit', href: p.link, target: '_blank', rel: 'noopener', textContent: '© ' + p.photographer + ' / Planespotters' }));
  });
  return box;
}

/* ---------- Enregistrement ---------- */
function put(reg, where) {
  const p = find(reg);
  if (p) p.list = where; else planes.unshift({ reg, list: where });
  const ok = save();
  refresh();
  return ok;
}
function remove(reg) {
  const i = planes.findIndex(p => p.reg === reg);
  if (i < 0) return;
  const [old] = planes.splice(i, 1);
  save(); refresh();
  toast(reg + ' retiré', 'Annuler', () => { planes.splice(i, 0, old); save(); refresh(); });
}
function refresh() {
  renderFlights(); renderPlanes();
  if (mode === 'mine') mine();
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
    el('p', { className: 'help', textContent: 'Un favori s’affiche dans ta liste principale. Un avion surveillé est rangé à part. Les deux apparaissent sur le radar avec « Les miens ».' }));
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

function planeSheet(reg) {
  const p = find(reg), last = lastSeen(reg);
  if (!p) return;
  const fact = (k, v) => v ? el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: v })) : null;
  const code = el('input', { className: 'field', value: (p.hex || '').toUpperCase(), maxLength: 6, placeholder: 'Ex. 3B76AE', 'aria-label': 'Code transpondeur' });
  code.onchange = () => {
    const v = code.value.trim().toLowerCase();
    if (v && !/^[0-9a-f]{6}$/.test(v)) { toast('Le code compte 6 caractères, de 0 à 9 et de A à F'); return; }
    p.hex = v; save(); toast('Code enregistré'); if (mode === 'mine') mine();
  };
  const other = p.list === 'fav' ? 'watch' : 'fav';
  open(reg, shot(reg),
    el('dl', { className: 'facts' },
      fact('Dernier passage', last ? WORD[last.status] + ' à ' + last.apt + ', ' + ago(last.seen) : 'Aucun sur 24 h'),
      fact('Type', last?.type), fact('Compagnie', last?.airline),
      fact('Liste', p.list === 'fav' ? 'Favoris' : 'Surveillés')),
    el('div', { className: 'two' },
      el('button', { className: 'primary', textContent: 'Voir sur le radar', onclick: () => { close(); view('radar'); mine(reg); } }),
      el('a', { className: 'secondary', textContent: 'Fiche complète', target: '_blank', rel: 'noopener', href: 'https://www.planespotters.net/search?q=' + encodeURIComponent(reg) })),
    el('p', { className: 'group', textContent: 'Code transpondeur, utilisé par le radar' }), code,
    el('button', { className: 'link', textContent: other === 'fav' ? 'Passer en favori' : 'Passer en surveillé', onclick: () => { put(reg, other); planeSheet(reg); } }),
    el('button', { className: 'link danger', textContent: 'Retirer de l’appli', onclick: () => { close(); remove(reg); } }));
}

function airportSheet() {
  if (!data) { toast('La liste des aéroports n’est pas encore disponible'); return; }
  let byActivity = false;
  const count = c => data.planes.filter(p => p.apt === c).length;
  const search = el('input', { className: 'field', type: 'search', placeholder: 'Ville ou code', 'aria-label': 'Chercher un aéroport' });
  const sort = el('button', { className: 'link' });
  const box = el('div');
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const found = data.airports.filter(a => (a.code + ' ' + a.name + ' ' + COUNTRY[a.code.slice(0, 2)]).toLowerCase().includes(q));
    found.sort((a, b) => byActivity ? count(b.code) - count(a.code) : (COUNTRY[a.code.slice(0, 2)] || '').localeCompare(COUNTRY[b.code.slice(0, 2)] || '') || a.name.localeCompare(b.name));
    let group = '';
    box.replaceChildren(...found.flatMap(a => {
      const c = COUNTRY[a.code.slice(0, 2)] || 'Autres';
      const head = !byActivity && c !== group ? el('p', { className: 'group', textContent: c }) : null;
      group = c;
      const row = el('button', { className: 'opt', onclick: () => {
        apt = a.code; filters = { airline: '', type: '', place: '', kind: '' };
        try { localStorage.setItem('spotter.apt', apt); } catch (e) {}
        close(); renderFlights();
      } }, el('span', {}, el('b', { textContent: a.code }), a.name), el('span', { textContent: count(a.code) + (count(a.code) > 1 ? ' avions' : ' avion') }));
      if (a.code === apt) row.setAttribute('aria-current', 'true');
      return head ? [head, row] : [row];
    }));
    if (!found.length) box.append(el('p', { className: 'help', textContent: 'Aucun des aéroports suivis ne correspond.' }));
    sort.textContent = byActivity ? 'Classer par pays' : 'Classer par activité';
  };
  search.oninput = draw;
  sort.onclick = () => { byActivity = !byActivity; draw(); };
  draw();
  open('Aéroport', search, sort, box);
}

/* ---------- Écran aéroport ---------- */
const FILTERS = [['airline', 'Compagnie'], ['type', 'Type'], ['place', 'Destination'], ['kind', 'Catégorie']];
const KINDS = { mil: 'Militaires', ladd: 'LADD', new: 'Nouveaux ici' };

function renderFlights() {
  const a = data?.airports.find(x => x.code === apt);
  $('code').textContent = apt;
  $('aptname').textContent = a?.name || '';
  if (data) $('when').textContent = (demo ? 'Données d’exemple, ' : 'Relevé ') + ago(data.updated);
  const here = data?.planes.filter(p => p.apt === apt) || [];
  all('[data-status]').forEach(b => {
    b.setAttribute('aria-pressed', b.dataset.status === status);
    b.querySelector('i').textContent = data ? here.filter(p => p.status === b.dataset.status).length : '';
  });
  const now = here.filter(p => p.status === status);
  if (status === 'sol') filters.place = '';

  $('chips').replaceChildren(...FILTERS.filter(([k]) => !(k === 'place' && status === 'sol')).map(([key, name]) => {
    const label = key === 'place' && status === 'arrivee' ? 'Provenance' : name;
    const value = filters[key];
    const chip = el('button', { className: 'chip' + (value ? ' set' : ''), onclick: () => {
      const values = key === 'kind' ? Object.keys(KINDS).filter(k => now.some(p => p[k])) : [...new Set(now.map(p => p[key]).filter(Boolean))].sort();
      const row = (v, text, n) => {
        const b = el('button', { className: 'opt', onclick: () => { filters[key] = v; close(); renderFlights(); } }, el('span', { textContent: text }), el('span', { textContent: n }));
        if (v === filters[key]) b.setAttribute('aria-current', 'true');
        return b;
      };
      open(label, row('', 'Tout afficher', now.length), ...values.map(v => row(v, KINDS[v] && key === 'kind' ? KINDS[v] : v, now.filter(p => key === 'kind' ? p[v] : p[key] === v).length)));
    } }, key === 'kind' && value ? KINDS[value] : value || label, icon('M6 9.500l6 6 6-6'));
    return chip;
  }));

  const shown = now.filter(p => (!filters.airline || p.airline === filters.airline) && (!filters.type || p.type === filters.type)
    && (!filters.place || p.place === filters.place) && (!filters.kind || p[filters.kind])).sort((x, y) => y.seen - x.seen);

  $('flights').replaceChildren(...shown.map(p => {
    const saved = !!find(p.reg);
    const star = el('button', { className: 'star', disabled: !p.reg, 'aria-pressed': saved, 'aria-label': (saved ? 'Retirer ' : 'Ajouter aux favoris ') + p.reg,
      onclick: () => { if (saved) remove(p.reg); else { put(p.reg, 'fav'); toast(p.reg + ' ajouté aux favoris'); } } },
      icon('M12 3.500l2.600 5.300 5.900.900-4.200 4.100 1 5.800-5.300-2.800-5.300 2.800 1-5.800-4.200-4.100 5.900-.900z'));
    const where = p.place ? (p.status === 'arrivee' ? 'de ' : 'vers ') + p.place : '';
    return el('li', { className: 'strip ' + p.status }, el('span', { className: 'edge' }),
      el('div', { className: 'id' }, el('span', { className: 'reg', textContent: p.reg || p.call || p.hex }), el('span', { className: 'sub', textContent: p.type || 'Type inconnu' })),
      el('div', { className: 'info' },
        el('span', { className: 'main', textContent: p.airline || p.call || 'Exploitant inconnu' }),
        el('span', { className: 'sub', textContent: where ? where + ', ' + ago(p.seen) : 'Vu ' + ago(p.seen) }),
        (p.mil || p.ladd || p.new) && el('span', { className: 'tags' },
          p.mil && el('span', { className: 'tag mil', textContent: 'Militaire' }),
          p.ladd && el('span', { className: 'tag', textContent: 'LADD' }),
          p.new && el('span', { className: 'tag new', textContent: 'Nouveau ici' }))),
      star);
  }));
  if (!shown.length) $('flights').append(!data ? empty('Pas encore de relevé', 'Le premier relevé apparaît quelques minutes après la mise en ligne.')
    : now.length ? empty('Aucun avion avec ces filtres', 'Retire un filtre pour élargir.', el('button', { className: 'primary', textContent: 'Effacer les filtres', onclick: () => { filters = { airline: '', type: '', place: '', kind: '' }; renderFlights(); } }))
    : empty('Rien de relevé ici', 'Aucun mouvement de ce type sur les dernières 24 h.'));
}

/* ---------- Mes avions ---------- */
function renderPlanes() {
  all('[data-list]').forEach(b => {
    b.setAttribute('aria-pressed', b.dataset.list === list);
    b.querySelector('i').textContent = planes.filter(p => p.list === b.dataset.list).length;
  });
  const shown = planes.filter(p => p.list === list);
  $('list').replaceChildren(...shown.map(p => {
    const last = lastSeen(p.reg);
    return el('li', { className: 'card' }, shot(p.reg),
      el('button', { className: 'open', onclick: () => planeSheet(p.reg) },
        el('span', {}, el('span', { className: 'reg', textContent: p.reg }),
          el('span', { className: 'sub', textContent: last ? 'Vu ' + WORD[last.status] + ' à ' + last.apt + ', ' + ago(last.seen) : 'Pas vu depuis 24 h sur les aéroports suivis' })),
        icon('M9 6l6 6-6 6')));
  }));
  if (planes.length) $('list').append(el('li', { className: 'export' },
    el('button', { className: 'secondary', textContent: 'Copier ma liste pour les alertes', onclick: copyList })));
  if (!shown.length) $('list').append(empty(list === 'fav' ? 'Aucun favori' : 'Aucun avion surveillé', 'Ajoute une immatriculation pour la retrouver ici et sur le radar.',
    el('button', { className: 'primary', textContent: 'Ajouter un avion', onclick: addSheet })));
}

// Une ligne par avion, au format attendu par le fichier liste.txt du robot d'alertes.
async function copyList() {
  const text = planes.map(p => p.hex && p.hex !== '000000' ? p.reg + ' ' + p.hex.toUpperCase() : p.reg).join('\n');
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
function show(m, query) {
  mode = m;
  if ($('map').getAttribute('src') !== BASE + query) $('map').src = BASE + query; // pas de rechargement inutile
  all('[data-mode]').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === m));
}
// Le radar filtre par code transpondeur (hex), pas par immat.
async function hexOf(p) {
  if (p.hex) return p.hex;
  const seen = lastSeen(p.reg);
  if (seen) return (p.hex = seen.hex);
  try {
    const r = await fetch('https://api.adsbdb.com/v0/aircraft/' + encodeURIComponent(p.reg), { signal: AbortSignal.timeout(8000) });
    if (r.ok) p.hex = (await r.json()).response?.aircraft?.mode_s?.toLowerCase();
  } catch (e) {}
  return p.hex;
}
async function mine(only) {
  const n = ++pass, wanted = only ? planes.filter(p => p.reg === only) : planes;
  if (!wanted.length) { note('Ajoute d’abord une immatriculation.'); return; }
  note('Recherche de tes avions…');
  await Promise.all(wanted.map(hexOf));
  if (n !== pass) return; // un autre choix a été fait entre-temps
  save();
  const codes = wanted.map(p => p.hex).filter(Boolean), lost = wanted.filter(p => !p.hex).map(p => p.reg);
  if (!codes.length) { note('Code transpondeur inconnu. Saisis-le dans la fiche de l’avion.'); return; }
  show('mine', '&icaoFilter=' + codes.join(','));
  note((only ? only : codes.length + (codes.length > 1 ? ' avions suivis' : ' avion suivi')) + ' : visible seulement en émission et en zone couverte.' + (lost.length ? ' Code inconnu : ' + lost.join(', ') + '.' : ''));
}
function radar(m) { pass++; note(''); show(m, m === 'mil' ? '&filterDbFlag=military,ladd' : ''); }

/* ---------- Navigation et données ---------- */
function view(name) {
  for (const n of ['radar', 'airport', 'planes']) $(n).hidden = n !== name;
  all('nav button').forEach(b => b.dataset.view === name ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
}
async function load() {
  try {
    if (demo) data = demo;
    else {
      const r = await fetch('data/airports.json?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status);
      data = await r.json();
    }
    renderFlights(); renderPlanes();
  } catch (e) { $('when').textContent = data ? 'Actualisation impossible' : 'Aucun relevé pour le moment'; }
}

all('nav button').forEach(b => b.onclick = () => view(b.dataset.view));
all('[data-mode]').forEach(b => b.onclick = () => b.dataset.mode === 'mine' ? mine() : radar(b.dataset.mode));
all('[data-status]').forEach(b => b.onclick = () => { status = b.dataset.status; filters.place = ''; renderFlights(); });
all('[data-list]').forEach(b => b.onclick = () => { list = b.dataset.list; renderPlanes(); });
all('[data-open="add"]').forEach(b => b.onclick = addSheet);
$('apt').onclick = airportSheet;
radar('mil');
renderFlights();
renderPlanes();
load();
setInterval(load, 60000);
