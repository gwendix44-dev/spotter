// Mode démonstration (?demo) : mouvements fictifs, pour présenter l'appli sans attendre un relevé.
// Les immatriculations sont inventées.
window.DEMO = location.search.includes('demo') && (() => {
  const now = Math.round(Date.now() / 1000);
  const m = min => now - min * 60;
  const F = (k, min, r, ty, al, c, o, on, extra = {}) => ({ k, t: m(min), h: (r.replace(/\W/g, '').toLowerCase() + '000000').slice(0, 6), r, ty, c, al, f: 0, ...(o ? { o, on } : {}), ...extra });
  const files = {
    LFPB: [
      F('a', 6, 'HB-XJQ', 'PC24', '', 'HBXJQ', 'LSGG', 'Genève', { f: 16 }),
      F('d', 9, '9H-XVJ', 'CL35', 'Vistajet', 'VJT457', 'EGGW', 'Luton'),
      F('a', 18, 'A7-XAA', 'A319', '', 'QAF01', 'OTHH', 'Doha', { f: 8 }),
      F('d', 26, 'F-XBBB', 'F900', '', 'CTM0011', '', '', { f: 1 }),
      F('a', 41, 'M-XKYL', 'GLF6', '', 'MXKYL', 'LFMN', 'Nice', { f: 16, n: 1 }),
      F('d', 58, 'D-XBIZ', 'E55P', '', 'DXBIZ', 'EDDM', 'Munich', { f: 16 }),
      F('a', 77, 'OE-XLX', 'F2TH', 'Global Jet Austria', 'GLJ12', 'LOWW', 'Vienne'),
      F('d', 96, 'G-XJET', 'C68A', 'NetJets Europe', 'NJE611Q', 'EGLF', 'Farnborough'),
      F('a', 130, 'HZ-XSK', 'B738', '', 'SVA001', 'OEJN', 'Djeddah', { f: 8, e: 1 }),
      F('d', 160, 'CS-XNJ', 'E545', 'NetJets Europe', 'NJE780', 'LPPT', 'Lisbonne'),
      F('g', 3, 'A7-XAA', 'A319', '', 'QAF01', '', '', { f: 8, t0: m(18) }),
      F('g', 8, 'F-XRAF', 'FA7X', '', 'CTM0102', '', '', { f: 1, t0: m(220) }),
      F('g', 12, 'VP-XBB', 'GL7T', '', 'VPXBB', '', '', { f: 16, t0: m(300), n: 1 }),
      F('g', 35, 'HZ-XSK', 'B738', '', 'SVA001', '', '', { f: 8, t0: m(130) }),
    ],
    LFRS: [
      F('d', 4, 'EI-XNF', 'B38M', 'Ryanair', 'RYR47PY', 'EGSS', 'Londres'),
      F('a', 11, 'OE-XJA', 'A320', 'easyJet Europe', 'EJU891R', 'LFMN', 'Nice'),
      F('d', 23, 'F-XKBA', 'BCS3', 'Air France', 'AFR7721', 'LFPG', 'Paris'),
      F('a', 31, 'F-XGTK', 'PIVI', '', 'FXGTK', '', '', { f: 16 }),
      F('d', 47, 'EC-XVL', 'A20N', 'Vueling', 'VLG8812', 'LEBL', 'Barcelone'),
      F('a', 64, 'F-XTVA', 'B738', 'Transavia France', 'TVF3511', 'GMMX', 'Marrakech'),
      F('d', 88, 'F-XHRS', 'AT76', 'Chalair', 'CLG314', 'LFBD', 'Bordeaux'),
      F('a', 121, 'G-XZWX', 'A320', 'easyJet', 'EZY6227', 'LFLL', 'Lyon', { e: 1 }),
      F('g', 6, 'F-XTVA', 'B738', 'Transavia France', 'TVF3511', '', '', { t0: m(64) }),
      F('g', 15, 'EI-XKC', 'B738', 'Ryanair', 'RYR4LT', '', '', { t0: m(400) }),
    ],
    LFPG: [
      F('a', 2, 'F-XUVA', 'B77W', 'Air France', 'AFR11', 'KJFK', 'New York'),
      F('d', 5, 'A6-XEB', 'A388', 'Emirates', 'UAE74', 'OMDB', 'Dubaï'),
      F('d', 7, 'F-XOZJ', 'BCS3', 'Air France', 'AFR37QW', 'EGLL', 'Londres'),
      F('a', 12, 'D-XIAF', 'A321', 'Lufthansa', 'DLH1028', 'EDDF', 'Francfort'),
      F('d', 19, 'VN-XA99', 'A359', 'Vietnam Airlines', 'HVN18', 'VVNB', 'Hanoï'),
      F('a', 33, 'N8XBF', 'B788', 'American Airlines', 'AAL754', 'KPHL', 'Philadelphie'),
    ],
  };
  const name = { LFPB: ['LBG', 'Paris-Le Bourget', 'Paris', 'FR', 'L'], LFRS: ['NTE', 'Nantes Atlantique', 'Nantes', 'FR', 'L'], LFPG: ['CDG', 'Paris-Charles de Gaulle', 'Paris', 'FR', 'L'],
    LSZH: ['ZRH', 'Zurich', 'Zurich', 'CH', 'L'], EGLL: ['LHR', 'Londres-Heathrow', 'Londres', 'GB', 'L'], LSGG: ['GVA', 'Genève', 'Genève', 'CH', 'L'] };
  const count = (c, k) => (files[c] || []).filter(r => r.k === k).length;
  const index = { updated: m(3), since: m(60 * 24 * 30), missed: [], airports: Object.entries(name).map(([c, n]) => [c, ...n, count(c, 'a'), count(c, 'd'), count(c, 'g')]) };
  const seen = {};
  for (const [c, rows] of Object.entries(files)) for (const r of rows) if (!seen[r.r] || seen[r.r][2] < r.t) seen[r.r] = [c, r.k, r.t, r.h];
  return {
    saved: [{ reg: 'A7-XAA', list: 'fav', hex: 'a7xaa0', cat: 'gov' }, { reg: 'F-XBBB', list: 'fav', hex: 'fxbbb0', cat: 'mil' }, { reg: '9H-XVJ', list: 'fav', hex: '9hxvj0', cat: 'biz' }, { reg: 'HZ-XSK', list: 'watch', hex: 'hzxsk0', cat: 'gov' }],
    file(path) {
      if (path === 'data/index.json') return index;
      if (path === 'data/seen.json') return seen;
      const lp = path.match(/data\/live\/(\w+)\.json/)?.[1];
      if (lp) return lp === 'a7' ? { a7xaa0: [now - 240, 38000, 'QAF01'] } : lp === '9h' ? { '9hxvj0': [now - 420, 6500, 'VJT457'] } : {};
      const pre = path.match(/data\/h\/(\w+)\.json/)?.[1];
      if (pre) {
        const out = {};
        for (const [c, rows] of Object.entries(files)) for (const r of rows) if (r.k !== 'g' && r.h.startsWith(pre))
          (out[r.h] = out[r.h] || []).push({ ...r, ap: c, an: name[c] ? name[c][1] : c });
        for (const k in out) out[k].sort((a, b) => a.t - b.t);
        return out;
      }
      const y = new Date((now - 86400) * 1000).toISOString().slice(0, 10);
      if (path === 'data/j1/index.json') return { day: y, airports: index.airports.map(a => [...a.slice(0, 6), a[6] * 9, a[7] * 9, 0]) };
      const c1 = path.match(/data\/j1\/a\/(\w+)\.json/)?.[1];
      if (c1) return files[c1] ? { code: c1, day: y, f: [].concat(...[0, 1, 2, 3, 4, 5, 6, 7, 8].map(i => files[c1].filter(r => r.k !== 'g').map(r => ({ ...r, t: r.t - 86400 + i * 5400 - 60000, e: undefined, n: undefined })))).filter(r => r.t > now - 2 * 86400 && r.t < now - 3600) } : null;
      const c = path.match(/data\/a\/(\w+)\.json/)?.[1];
      return files[c] ? { code: c, updated: m(3), f: files[c] } : null;
    },
  };
})();
