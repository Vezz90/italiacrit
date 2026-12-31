/* ICS - pagina SQUADRA con la grafica della scheda atleta (anteprima locale).
   Stili: quelli di modello.html, serviti come /nuovo/modello.css. Dati e azioni: funzioni del sito (app.js, titoli.js,
   ciclocross.js). La pagina vive in un contenitore isolato, cosi' gli stili del sito non la toccano. */
(function () {
  'use strict';

  // ---------- piccoli aiuti: gli stessi della scheda atleta ----------
  const MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
  const e_ = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const SIGLE = new Set(['GP', 'ASD', 'A.S.D.', 'MTB', 'U23', 'UC', 'GB', 'II', 'III']);
  const bello = s => String(s || '').toLowerCase().split(/(\s+|-)/).map(w => SIGLE.has(w.toUpperCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)).join('').replace(/\b(Di|Del|Della|Dei|Delle|E|Da|De|Al)\b/g, (m, _, i) => i ? m.toLowerCase() : m);
  const num = n => Number(n || 0).toLocaleString('it-IT');
  const giorno = d => d ? `${+d.slice(8, 10)} ${MESI[+d.slice(5, 7) - 1]}` : '—';
  const ICONE = {
    coppa: '<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H4v1a4 4 0 0 0 4 4M16 6h4v1a4 4 0 0 1-4 4M12 13v4M8 20h8M10 17h4"/>', podio: '<path d="M3 20v-6h6v6M9 20V8h6v12M15 20v-4h6v4M2 20h20"/>',
    bandiera: '<path d="M5 21V4M5 5c4-2 6 2 10 0l4-1v9c-4 2-6-2-10 0l-4 1"/>', barre: '<path d="M5 20v-5M12 20V10M19 20V4"/>', stella: '<path d="m12 4 2.4 5 5.6.8-4 3.9 1 5.5-5-2.6-5 2.6 1-5.5-4-3.9 5.6-.8z"/>',
    due: '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3 3-5 6-5s6 2 6 5M16 6a3 3 0 0 1 0 6M18 15c2 .6 3 2.4 3 5"/>', cond: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 10.5 6.8-4M8.6 13.5l6.8 4"/>',
    busta: '<path d="M4 5h16v14H4zM4 7l8 6 8-6"/>', modifica: '<path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4"/>', piu: '<path d="M12 5v14M5 12h14"/>',
    instagram: '<rect x="4" y="4" width="16" height="16" rx="5"/><circle cx="12" cy="12" r="3.5"/><path d="M16.5 7.5h.01"/>', facebook: '<path d="M14 8h3V4h-3a4 4 0 0 0-4 4v3H7v4h3v5h4v-5h3l1-4h-4V8z"/>',
    strava: '<path d="M4 14 10 3l6 11M12 14l4 7 4-7"/>', website: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>'
  };
  const ic = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONE[n]}</svg>`;
  const SOCIAL = { instagram: 'Instagram', facebook: 'Facebook', strava: 'Strava', website: 'Sito' };
  const NOMI = { strada: 'Strada', ciclocross: 'Ciclocross' };
  const TIPI = { regionale: 'Reg.le', nazionale: 'Naz.le', internazionale: 'Int.le' };
  const chiaveDi = (k, y) => k === 'strada' ? y : `${y}/${String(+y + 1).slice(2)}`;
  const posto = p => p ? `<span class="p p${p}">${p}°</span>` : '<span class="p">—</span>';
  const iniziali = n => String(n || '').replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean).slice(0, 3).map(w => w[0]).join('').toUpperCase();
  const card = (titolo, corpo, classe = '', nota = '') => `<section class="card ${classe}"><div class="testa"><h2>${titolo}</h2>${nota}</div>${corpo}</section>`;
  const nota = t => `<span class="nota">${t}</span>`;
  const colonne = l => { const M = Math.max(...l.map(x => x[1]), 1); return `<div class="colonne">${l.map(([et, v]) => `<div title="${e_(et + ': ' + v)}"><em>${v || ''}</em><i><u style="height:${v / M * 100}%"></u></i><span>${et}</span></div>`).join('')}</div>`; };
  const ORDINE = ['ES1_M', 'ES2_M', 'ES_M', 'AL_M', 'JUN_M', 'ELI_M', 'ES1_F', 'ES2_F', 'ES_F', 'AL_F', 'JUN_F', 'ELI_F'];

  // ---------- stato ----------
  let id = '', disc = 'strada', anno = null, cat = '', scheda = 'Panoramica', radice = null, ospite = null, giro = 0;
  let ordine = 'data', ordineAtleti = 'punti', cosaMedia = 'foto', scelta = 0, ultimo = Date.now(), vista = null;
  const cache = {};
  const unaVolta = (k, fn) => cache[k] || (cache[k] = Promise.resolve().then(fn).catch(err => { delete cache[k]; throw err; }));
  const stradaGd = () => document.body.classList.contains('disc-cx') && window.CX ? window.CX.otherGd() : globalData;
  const codiceDi = r => { try { return getRankingFileCode(r) || (typeof _HIST_CODE !== 'undefined' && _HIST_CODE[r.categoria]) || r.categoria || ''; } catch (_) { return r.categoria || ''; } };
  const codiceAtleta = a => { try { return getRankingFileCode({ categoria: a.categoria, genere: a.genere }) || a.categoria || ''; } catch (_) { return a.categoria || ''; } };

  // ---------- stagioni in cui la squadra c'e', per specialita ----------
  let annoStrada = '';
  // stagioni concluse con i dati del sito (dal 2026): stanno in data/seasons, non nell'archivio di ciclismo.info
  const stagioniChiuse = async () => { await loadSeasonsIndex(); return _availableSeasonYears().filter(y => Number(y) < Number(annoStrada)); };
  async function stagioni() {
    const s = { strada: new Set(), ciclocross: {} };
    const G = stradaGd(), t = G && G.teams[id];
    if (!document.body.classList.contains('disc-cx')) annoStrada = String(_loadedSeasonYear());
    if (t && ((t.risultati || []).length || (t.atleti || []).length) && annoStrada) s.strada.add(annoStrada);
    if (t && !(t.risultati || []).length) s.senzaGare = annoStrada;   // solo la rosa: la pagina si apre sull'ultima stagione corsa
    if (!document.body.classList.contains('disc-cx')) (await _histClubYears(id).catch(() => [])).forEach(y => s.strada.add(String(y)));
    if (!document.body.classList.contains('disc-cx')) for (const y of await stagioniChiuse()) if ((((await loadSeasonTeams(y))[id] || {}).risultati || []).length) s.strada.add(y);
    Object.keys((window._ciclismoTeamStoricoCache || {})[id] || {}).forEach(y => s.strada.add(String(y)));
    if (window.CX) (await window.CX.storia().catch(() => [])).forEach(x => { const q = x.gd.teams[id]; if (q && (q.risultati || []).length) s.ciclocross[String(x.anno)] = x; });
    return s;
  }

  // ---------- dati grezzi di una stagione: le stesse fonti della pagina del sito ----------
  async function grezzi(S, d, y) {
    if (d === 'ciclocross') {
      const x = S.ciclocross[y]; if (!x) return null;
      return { team: x.gd.teams[id], atleti: x.gd.athletes, righe: x.gd.teams[id].risultati || [], rank: x.rank.team, tutti: x.gd.resultsRaw };
    }
    if (!S.strada.has(y)) return null;
    const G = stradaGd();
    if (y === annoStrada) {
      const t = G.teams[id]; if (!t) return null;
      const rank = Object.fromEntries(RANKING_CODES.map(c => [c, classificaSquadre(G, c)]));   // gli stessi punti della pagina Classifica
      return { team: t, atleti: G.athletes, righe: t.risultati || [], rank, corrente: true, tutti: G.resultsRaw };
    }
    if (annoStrada && (await stagioniChiuse()).includes(y)) {
      const { gd } = await _preparaStagione(Number(y)), t = gd.teams[id]; if (!t) return null;
      return { team: t, atleti: gd.athletes, righe: t.risultati || [], rank: Object.fromEntries(RANKING_CODES.map(c => [c, classificaSquadre(gd, c)])), tutti: gd.resultsRaw };
    }
    if (!document.body.classList.contains('disc-cx') && (await _histClubYears(id).catch(() => [])).includes(Number(y))) {
      const h = await _histSeason(id, y);
      return { team: h.t, atleti: h.athletes, righe: h.rows, rank: h.rank, athPts: h.athPts, storico: true };
    }
    const righe = (((window._ciclismoTeamStoricoCache || {})[id] || {})[y] || []).map(r => ({ ...r, nome_gara: r.nome_gara || r.gara || '', atleta_cognome: r.nome_completo || '', atleta_nome: '', gara_id: r.gara_id || (r.ciclismo_id ? 'CIC_' + r.ciclismo_id : '') }));
    return righe.length ? { team: { risultati: righe }, atleti: {}, righe, rank: {}, storico: true } : null;
  }

  // ogniCorridore: nelle cronosquadre contano i punti di ogni corridore, come nella Classifica su strada
  function cammino(tutti, codice, mie, ogniCorridore) {
    const l = tutti.filter(r => r.team_id && r.data && r.tipo !== 'pista' && r.punti_effettivi && codiceDi(r) === codice).sort((a, b) => a.data.localeCompare(b.data));
    const somma = {}, viste = new Set(), out = [];
    const giorni = new Map();   // la gara migliore della squadra in ogni giornata
    mie.forEach(x => { const q = giorni.get(x.r.data); if (x.r.data && (!q || x.r.posizione < q.posizione)) giorni.set(x.r.data, x.r); });
    let i = 0;
    for (const d of [...giorni.keys()].sort()) {
      for (; i < l.length && l[i].data <= d; i++) {
        const r = l[i], k = `${r.gara_id}|${r.posizione}|${r.team_id}`;
        if (ogniCorridore || !viste.has(k)) { viste.add(k); somma[r.team_id] = (somma[r.team_id] || 0) + r.punti_effettivi; }
      }
      if (!somma[id]) continue;
      const r = giorni.get(d);
      out.push({ d, y: 1 + Object.values(somma).filter(v => v > somma[id]).length, pos: r.posizione, gara: r.nome_gara });
    }
    return out;
  }

  // ---------- quello che si vede per una categoria ----------
  function perCategoria(g, codice) {
    const mie = g.righe.filter(r => codiceDi(r) === codice);
    const viste = new Map(), righe = [];
    for (const r of mie) {   // cronometro a squadre: una riga sola per gara e piazzamento
      const k = `${r.gara_id}|${r.posizione}`, nome = `${r.atleta_cognome || r.cognome || ''} ${r.atleta_nome || r.nome || ''}`.trim();
      const gia = viste.get(k);
      if (gia) { if (nome && !gia.nomi.some(n => n.nome === nome)) gia.nomi.push({ nome, id: r.atleta_id }); continue; }
      const x = { r, nomi: nome ? [{ nome, id: r.atleta_id }] : [] };
      viste.set(k, x); righe.push(x);
    }
    righe.sort((a, b) => String(b.r.data || '').localeCompare(a.r.data || ''));
    const strada = righe.filter(x => x.r.tipo !== 'pista');
    const lista = g.rank[codice] || [], voce = lista.find(x => x.team_id === id);
    let punti = strada.reduce((s, x) => s + (x.r.punti_effettivi || 0), 0);
    if (g.storico) punti = (voce && voce.punti) || Object.entries(g.athPts || {}).filter(([k]) => k.endsWith('|' + codice)).reduce((s, [, v]) => s + v, 0);
    // corridori
    const atl = new Map();
    const metti = aid => {
      if (!aid || atl.has(aid)) return atl.get(aid);
      const a = g.atleti[aid] || {};
      const x = { id: aid, nome: `${a.cognome || ''} ${a.nome || ''}`.trim(), punti: 0, v: 0, p: 0, gare: new Set() };
      atl.set(aid, x); return x;
    };
    for (const r of mie) {
      const x = metti(r.atleta_id); if (!x) continue;
      if (!x.nome) x.nome = `${r.atleta_cognome || r.cognome || ''} ${r.atleta_nome || r.nome || ''}`.trim();
      if (r.tipo === 'pista') continue;
      x.punti += r.punti_effettivi || 0; x.gare.add(r.gara_id);
      if (r.posizione === 1) x.v++;
      if (r.posizione >= 1 && r.posizione <= 3) x.p++;
    }
    for (const aid of (g.team.atleti || [])) { const a = g.atleti[aid]; if (a && codiceAtleta(a) === codice) metti(aid); }
    for (const [k, pt] of Object.entries(g.athPts || {})) { const [aid, c] = k.split('|'); if (c === codice) { const x = metti(aid); if (x) x.punti = pt; } }
    const andamento = g.tutti ? cammino(g.tutti, codice, strada, g.corrente) : [];
    const pos = p => strada.filter(x => x.r.posizione >= p[0] && x.r.posizione <= p[1]).length;
    return {
      righe, strada, lista, voce, punti: voce ? voce.punti : punti, sommaGare: punti, andamento, storico: !!g.storico, corrente: !!g.corrente,
      v: pos([1, 1]), s: pos([2, 2]), t: pos([3, 3]), dieci: pos([4, 10]), oltre: pos([11, 1e6]),
      aPunti: new Set(strada.filter(x => (x.r.punti_effettivi || 0) > 0).map(x => x.r.gara_id)).size,
      atleti: [...atl.values()].filter(x => x.nome)
    };
  }
  function codiciDi(g) {
    if (!g) return [];
    const s = new Set(g.righe.map(codiceDi));
    Object.entries(g.rank).forEach(([c, l]) => { if ((l || []).some(x => x.team_id === id)) s.add(c); });
    (g.team.atleti || []).forEach(a => { if (g.atleti[a]) s.add(codiceAtleta(g.atleti[a])); });
    return [...s].filter(c => ORDINE.includes(c)).sort((a, b) => ORDINE.indexOf(a) - ORDINE.indexOf(b));
  }
  const piuForte = (g, codici) => codici.map(c => [c, perCategoria(g, c)]).sort((a, b) => b[1].punti - a[1].punti || b[1].righe.length - a[1].righe.length || b[1].atleti.length - a[1].atleti.length)[0];

  // ---------- foto e video: li sceglie la funzione dei Media del sito ----------
  async function media(g, codice, y) {
    const out = { foto: [], video: [] };
    if (!g) return out;
    const mappa = await loadRisPhotos();
    const righe = g.righe.filter(r => r.data && r.posizione && (!codice || codiceDi(r) === codice));
    const ids = [...new Set(righe.map(r => r.atleta_id).filter(Boolean))];
    const t = document.createElement('template');
    t.innerHTML = buildProfileMedia(righe, mappa, globalData.videos, { grouped: true, showAthleteName: true, year: y, catCode: codice || undefined, atletaIds: ids, esterneSoloVittorie: true });
    const gare = [...t.content.querySelectorAll('.pm-race')].map(n => {
      const testo = n.querySelector('.pm-race-name').textContent.trim(), quando = n.querySelector('.pm-race-meta').textContent.split('·')[0].trim();
      return [...n.querySelectorAll('.pm-thumb img')].map(i => ({ src: i.getAttribute('src'), gara: testo, quando }));
    });
    for (let n = 0; gare.some(x => x[n]); n++) gare.forEach(x => { if (x[n]) out.foto.push(x[n]); });
    out.video = [...t.content.querySelectorAll('.profile-media-video')].map(n => ({
      nodo: n, img: (n.querySelector('img') || {}).src || '', titolo: n.querySelector('.profile-media-race').textContent.trim(),
      sotto: [n.querySelector('.profile-media-meta'), n.querySelector('.profile-media-athlete')].filter(Boolean).map(x => x.textContent.trim()).join(' · ')
    }));
    return out;
  }

  // ---------- albo d'oro, come nella scheda atleta: tutti i titoli e tutte le vittorie della specialita, di ogni anno ----------
  async function albo(S, d, corrente) {
    const tutti = window.Titoli ? await window.Titoli.teamTitles(id).catch(() => []) : [];
    const titoli = tutti.filter(t => (d === 'ciclocross') === (t.prova === 'CICLOCROSS'));
    const anni = (d === 'strada' ? [...S.strada] : Object.keys(S.ciclocross)).sort().reverse();
    const vittorie = await Promise.all(anni.map(async y => {
      const g = await grezzi(S, d, y).catch(() => null); if (!g) return [y, []];
      let righe = g.righe;
      // stagione in corso: anche le vittorie estere che il sito aggiunge alla categoria aperta
      if (corrente && y === annoStrada && d === 'strada') righe = righe.concat(corrente.strada.map(x => ({ ...x.r, atleta_id: (x.nomi[0] || {}).id, atleta_cognome: (x.nomi[0] || {}).nome, atleta_nome: '', cognome: '', nome: '' })));
      const gare = new Map();
      for (const r of righe) {
        if (r.posizione !== 1 || r.tipo === 'pista') continue;
        const k = `${r.data}|${String(r.nome_gara || '').toUpperCase().replace(/[^A-Z0-9]/g, '')}`;
        const x = gare.get(k) || { r, nomi: new Map() };
        const nome = `${r.atleta_cognome || r.cognome || ''} ${r.atleta_nome || r.nome || ''}`.trim();
        if (nome) x.nomi.set(r.atleta_id || nome, nome);
        gare.set(k, x);
      }
      return [y, [...gare.values()].sort((a, b) => String(b.r.data || '').localeCompare(a.r.data || ''))];
    }));
    return { titoli, vittorie: vittorie.filter(x => x[1].length) };
  }

  const PROVE = { CRONOMETRO: 'cronometro', CRONOSCALATA: 'cronoscalata', CICLOCROSS: 'ciclocross', 'CRONOMETRO A SQUADRE': 'crono a squadre' };
  const donna = t => { const a = (globalData.athletes || {})[t.aid]; return a ? a.genere === 'F' : /_F$/.test(t.catCode || '') || cat.endsWith('_F'); };
  function chip(t) {
    const dove = { wc: 'mondiale', eu: 'europeo', it: 'italiano', reg: 'regionale' }[t.kind] || '';
    let testo = t.medal && t.pos > 1 ? `${t.pos === 2 ? 'Argento' : 'Bronzo'} ${t.kind === 'wc' ? 'Mondiali' : 'Europei'}` : `Campione ${t.kind === 'wc' ? 'del mondo' : dove}`;
    if (donna(t)) testo = testo.replace('Campione', 'Campionessa');
    testo += (t.reg ? ' ' + bello(t.reg) : '') + (PROVE[t.prova] ? ' · ' + PROVE[t.prova] : '');
    const corpo = `<span class="titolo t-${t.kind}${t.medal ? ' t-p' + t.pos : ''}" title="${e_(bello(t.gara || ''))}"><i></i>${e_(testo)}${t.n ? ` <small>${e_(bello(t.n))}</small>` : ''}</span>`;
    return t.gid ? `<a href="#/gara/${t.arch ? 'CIC_' : ''}${e_(encodeURIComponent(t.gid))}">${corpo}</a>` : corpo;
  }
  function paginaAlbo(A) {
    const n = A.vittorie.reduce((s, x) => s + x[1].length, 0);
    const conta = (tipo, medaglie) => A.titoli.filter(t => t.kind === tipo && (medaglie || t.pos === 1 || !t.medal)).length;
    const bacheca = `<div class="bacheca">${[['wc', 'Mondiali', conta('wc', true), 'medaglie'], ['eu', 'Europei', conta('eu', true), 'medaglie'], ['it', 'Italiani', conta('it'), 'titoli'], ['reg', 'Regionali', conta('reg'), 'titoli'], ['vin', 'Vittorie', n, 'nella storia']].map(([k, nome, v, sotto]) => `<div class="${v ? '' : 'zero'}"><span class="titolo t-${k}"><i></i></span><span class="num">${v}</span><b>${nome}</b><small>${sotto}</small></div>`).join('')}</div>`;
    const peso = t => ({ wc: 0, eu: 1, it: 2, reg: 3 }[t.kind] ?? 4) * 10 + (t.pos || 1);
    const anni = [...new Set(A.titoli.map(t => t.y))].sort((a, b) => b - a);
    const elenco = anni.length ? `<div class="albo">${anni.map(y => `<b>${e_(y)}</b><div>${A.titoli.filter(t => t.y === y).sort((a, b) => peso(a) - peso(b) || String(a.n).localeCompare(String(b.n))).map(chip).join('')}</div>`).join('')}</div>` : '<p class="vuoto">Nessun titolo regionale, italiano, europeo o mondiale registrato.</p>';
    const decimale = (v, min, max) => { const x = parseFloat(String(v).replace(',', '.')); return x > min && x < max ? x.toLocaleString('it-IT', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : ''; };
    const riga = x => {
      const r = x.r, riepilogo = /classifica generale|general classification|classifica finale/i.test(r.nome_gara || '');
      const km = riepilogo ? '' : decimale(r.km, 0, 400), media = riepilogo ? '' : decimale(r.media, 15, 60);
      const molt = r.moltiplicatore && !r.storico ? `${TIPI[r.tipo] || ''} ×${r.moltiplicatore}`.trim() : '';
      return `<li><time>${giorno(r.data)}</time><span>${r.gara_id ? `<a href="#/gara/${e_(r.gara_id)}">${e_(bello(r.nome_gara))}</a>` : e_(bello(r.nome_gara))}<span class="sq">${[...x.nomi].map(([aid, nome]) => aid === nome ? e_(bello(nome)) : `<a href="#/atleta/${e_(aid)}">${e_(bello(nome))}</a>`).join(', ')}</span></span><small>${[molt, km ? km + ' km' : '', media ? media + ' km/h' : ''].filter(Boolean).join(' · ')}</small></li>`;
    };
    const vittorie = A.vittorie.length ? A.vittorie.map(([y, l], i) => `<details ${i < 2 ? 'open' : ''}><summary><b>${chiaveDi(disc, y)}</b><span>${l.length} ${l.length === 1 ? 'vittoria' : 'vittorie'}</span></summary><ol class="vinte">${l.map(riga).join('')}</ol></details>`).join('') : `<p class="vuoto">Nessuna vittoria registrata ${disc === 'strada' ? 'su strada' : 'nel ciclocross'}.</p>`;
    return card('Bacheca', bacheca, 'tutta') + card('Titoli e medaglie', elenco, 'tutta', nota(A.titoli.length || '')) + card('Tutte le vittorie', vittorie, 'tutta', nota(n || ''));
  }

  // ---------- storia: posizione di categoria anno per anno ----------
  async function carriera(S, d, codice) {
    const anni = d === 'strada' ? [...S.strada] : Object.keys(S.ciclocross);
    const fascia = c => c.replace(/^ES[12]?_/, 'ES_');
    const righe = await Promise.all(anni.sort().reverse().map(async y => {
      const g = await grezzi(S, d, y).catch(() => null); if (!g) return null;
      const codici = codiciDi(g);
      let c = codici.includes(codice) ? codice : codici.find(x => fascia(x) === fascia(codice));
      if (!c) { const f = piuForte(g, codici); c = f && f[0]; }
      if (!c) return null;
      const q = perCategoria(g, c);
      return { y, c, pos: q.voce ? q.voce.pos : 0, punti: q.voce ? q.voce.punti : q.punti, v: q.v, p: q.v + q.s + q.t, nome: g.team.nome || '', provvisoria: !!g.corrente };
    }));
    return righe.filter(Boolean);
  }

  async function nomiPrecedenti() {
    try {
      const l = _teamLineageNodes(id, await _loadTeamLineage()).sort((a, b) => String(a.season).localeCompare(b.season));
      return l;
    } catch (_) { return []; }
  }

  // ---------- barra Disciplina / Settore / Categoria / Stagione, identica alla scheda atleta (comune a tutte le pagine) ----------
  const FASCE = [['ES', 'Esordienti'], ['AL', 'Allievi'], ['JUN', 'Juniores'], ['ELI', 'Elite-U23']];
  const fasciaDi = c => String(c).split('_')[0].replace(/^ES\d$/, 'ES');
  function barraFiltri(f) {
    const genere = f.categoria.endsWith('_F') ? 'F' : 'M', fascia = f.categoria ? fasciaDi(f.categoria) : '';
    const di = (fa, g) => f.codici.filter(c => fasciaDi(c) === fa && c.endsWith('_' + g));
    const tasto = (testo, attivo, codice) => `<button class="${attivo ? 'on' : ''}" ${codice ? `data-cat="${codice}"` : 'disabled'}>${testo}</button>`;
    // cambiando settore si resta nella stessa categoria, se la squadra ce l'ha
    const settore = g => { const l = f.codici.filter(c => c.endsWith('_' + g)); return g === genere && f.categoria ? f.categoria : (di(fascia, g)[0] || l[0] || ''); };
    const esordienti = di('ES', genere);
    return `<div class="filtri" id="filtri"><div class="wrap">
      <button class="riassunto" aria-expanded="false"><span>${[NOMI[f.disc], genere === 'M' ? 'Uomini' : 'Donne', (FASCE.find(x => x[0] === fascia) || [])[1], chiaveDi(f.disc, f.anno)].filter(Boolean).join(' · ')}</span> <span>▾</span></button>
      <div class="gruppo"><b>Disciplina</b><div class="seg">${Object.keys(NOMI).map(k => `<button data-d="${k}" class="${k === f.disc ? 'on' : ''}">${NOMI[k]}</button>`).join('')}</div></div>
      <div class="gruppo"><b>Settore</b><div class="seg">${tasto('Uomini', f.categoria && genere === 'M', settore('M'))}${tasto('Donne', f.categoria && genere === 'F', settore('F'))}</div></div>
      <div class="gruppo"><b>Categoria</b><div class="seg">${FASCE.map(([k, n]) => tasto(n, k === fascia, k === fascia ? f.categoria : di(k, genere)[0])).join('')}</div>
        ${fascia === 'ES' && esordienti.length > 1 ? `<div class="seg">${esordienti.map(c => tasto(c.startsWith('ES1') ? '1° anno' : c.startsWith('ES2') ? '2° anno' : 'Tutti', c === f.categoria, c)).join('')}</div>` : ''}</div>
      <div class="gruppo stagione"><b>Stagione</b><select id="f-stagione" aria-label="Stagione">${f.anni.map(y => `<option value="${y}" ${y === f.anno ? 'selected' : ''}>${chiaveDi(f.disc, y)}</option>`).join('')}</select></div>
    </div></div>`;
  }

  // ---------- disegno ----------
  const rigaTabella = (x, t) => {
    const r = x.r;
    return `<tr class="${t ? `tappa${t.gen ? ' gen' : ''} ` : ''}${r.punti_effettivi ? '' : 'fuori'}"><td class="data">${t && t.gen ? '' : giorno(r.data)}</td><td>${posto(r.posizione)}</td><td class="nome">${r.gara_id ? `<a href="#/gara/${e_(r.gara_id)}">` : '<span>'}${t ? `${t.gen ? '<i class="maglia" aria-hidden="true"></i>' : ''}<b>${e_(t.etichetta)}</b>${t.percorso ? ' · ' + e_(t.percorso) : ''}` : e_(bello(r.nome_gara))}${r.gara_id ? '</a>' : '</span>'}<span class="sq">${x.nomi.map(n => n.id ? `<a href="#/atleta/${e_(n.id)}">${e_(bello(n.nome))}</a>` : e_(bello(n.nome))).join(', ')}</span></td><td class="largo">${r.moltiplicatore && !r.storico ? e_(`${TIPI[r.tipo] || ''} ×${r.moltiplicatore}`.trim()) : '—'}</td><td class="largo dx">${e_(r.km || '—')}</td><td class="largo dx">${e_(r.media || '—')}</td><td class="largo dx">${r.punti_effettivi || 0}</td></tr>`;
  };
  // corse a tappe raggruppate, come nella scheda atleta
  const ORDINALI=['PRIMA','SECONDA','TERZA','QUARTA','QUINTA','SESTA','SETTIMA','OTTAVA','NONA','DECIMA'];
  const maiuscole=t=>t&&t===t.toUpperCase()?bello(t):t;
  // riconosce tappe e classifica generale (nomi del sito e di ProCyclingStats)
  function tappa(nome){
    const n=String(nome).replace(/\s+/g,' ').trim();
    const m=n.match(/^(.*?)\s+[—–]\s+((?:Stage|Tappa|Prologue)\b.*|Classifica Generale)$/i)||n.match(new RegExp('^(.*?)\\s+((?:(?:'+ORDINALI.join('|')+')|\\d+\\s*[ªA°]?)\\s+TAPPA(?:\\s+.*)?|CLASSIFICA GENERALE|PROLOGO)$','i'));
    if(!m)return null;
    const base=m[1],resto=m[2],classe=(base.match(/\(([^)]*)\)/)||[])[1]||'';
    const parole=base.replace(/\([^)]*\)/g,' ').toUpperCase().match(/[A-ZÀ-Ü]+/g)?.filter(w=>!['DI','DEL','DELLA','DELL','DEI','D','IL','LA','DE','REGIONE','JUNIORES','INTERNAZIONALE'].includes(w))||[];
    if(!parole.length)return null;
    const gen=/classifica generale/i.test(resto);let etichetta=gen?'Classifica generale':'',percorso='';
    if(!gen){let k;
      if(k=resto.match(/^(?:Stage|Tappa)\s+(\d+[a-z]?)(?:\s*\(ITT\))?\s*[-–—]?\s*(.*)$/i)){etichetta='Tappa '+k[1];percorso=k[2]}
      else if(k=resto.match(new RegExp('^('+ORDINALI.join('|')+'|\\d+)\\s*[ªA°]?\\s+TAPPA\\s*(.*)$','i'))){etichetta='Tappa '+(ORDINALI.indexOf(k[1].toUpperCase())+1||k[1]);percorso=maiuscole(k[2].toUpperCase())}
      else{etichetta='Prologo';percorso=resto.replace(/^(prologo|prologue)\s*[-–—]?\s*/i,'')}
    }
    return{base:maiuscole(base.replace(/\s*\([^)]*\).*$/,'').trim()),classe,parole,gen,etichetta,percorso};
  }
  // l'elenco diventa una fila di blocchi: gare singole e corse a tappe
  function blocchi(l){
    const corse=[],out=[];
    for(const r of l){
      const t=tappa(r[1]);if(!t){out.push({r});continue}
      const g=+new Date(r[0]);
      let c=corse.find(c=>Math.abs(c.ultimo-g)<=10*864e5&&(t.parole.every(w=>c.parole.includes(w))||c.parole.every(w=>t.parole.includes(w))));
      if(!c){c={parole:t.parole,base:t.base,classe:t.classe,righe:[],ultimo:g};corse.push(c);out.push(c)}
      c.ultimo=g;c.classe=c.classe||t.classe;if(r[8]&&!String(r[8]).startsWith('EXT_')&&!String(r[8]).startsWith('PCS_'))c.base=t.base;
      c.righe.push({r,t});
    }
    return out.map(b=>b.righe&&b.righe.length<2?{r:b.righe[0].r}:b);
  }
  const aTappe = l => { const dove = new Map(l.map(x => [[x.r.data, x.r.nome_gara || '', x.r.posizione, 0, 0, '', '', '', x.r.storico ? 'PCS_' : (x.r.gara_id || 'EXT_')], x])); return blocchi([...dove.keys()]).map(b => b.righe ? { corsa: b, righe: b.righe.map(y => ({ x: dove.get(y.r), t: y.t })) } : { x: dove.get(b.r) }); };
  function righeCorsa(b) {
    const giorni = b.righe.map(y => y.x.r.data).sort(), da = giorni[0], a = giorni.at(-1), quando = da === a ? giorno(da) : `${giorno(da)} – ${giorno(a)}`;
    const punti = b.righe.reduce((n, y) => n + (y.x.r.punti_effettivi || 0), 0), italia = b.righe.some(y => y.x.r.gara_id);
    const numero = y => parseFloat(y.t.etichetta.replace(/\D+/g, '')) || 0;
    const ordine_ = b.righe.slice().sort((x, y) => (y.t.gen - x.t.gen) || y.x.r.data.localeCompare(x.x.r.data) || numero(y) - numero(x) || x.x.r.posizione - y.x.r.posizione);
    return `<tr class="corsa"><td colspan="7"><div><span class="quando">${quando}</span><span class="chi_">${italia ? '<i class="it" role="img" aria-label="Italia"></i>' : ''}<b>${e_(b.corsa.base)}</b>${b.corsa.classe ? ` <em>(${e_(b.corsa.classe)})</em>` : ''}</span>${punti ? `<strong>+${punti} pt</strong>` : ''}</div></td></tr>` +
      ordine_.map(y => rigaTabella(y.x, y.t)).join('');
  }
  const tabella = (l, tappe = true) => l.length ? `<table class="tutti"><thead><tr><th>Data</th><th>Pos</th><th>Gara e corridore</th><th>Molt.</th><th class="dx">Km</th><th class="dx">Media</th><th class="dx">Punti</th></tr></thead><tbody>${tappe ? aTappe(l).map(b => b.corsa ? righeCorsa(b) : rigaTabella(b.x)).join('') : l.map(x => rigaTabella(x)).join('')}</tbody></table>` : '<p class="vuoto">Nessun risultato.</p>';
  // le ultime righe senza spezzare una corsa a tappe
  const prime = (l, n) => { const out = []; for (const b of aTappe(l)) { if (out.length >= n) break; out.push(...(b.corsa ? b.righe.map(y => y.x) : [b.x])); } return out; };
  const miniature = (g, n) => `<div class="foto">${g.slice(0, n).map((f, i) => `<button data-apri="${i}" title="Apri la foto"><img src="${e_(f.src)}" alt="${e_(bello(f.gara))}" loading="lazy"><small>${e_(f.quando)} · ${e_(bello(f.gara))}</small></button>`).join('')}</div>`;
  const griglia = (l, n) => `<div class="corridori">${l.slice(0, n).map(a => `<a href="#/atleta/${e_(a.id)}"><span class="ritrattino" data-faccia="${e_(a.id)}">${e_(iniziali(a.nome))}</span><b>${e_(bello(a.nome))}</b><small>${num(a.punti)} pt · ${a.v} ${a.v === 1 ? 'vittoria' : 'vittorie'} · ${a.gare.size} gare</small></a>`).join('')}</div>`;
  const video = (l, n) => `<div class="video">${l.slice(0, n).map((v, i) => `<button data-video="${i}"><span class="schermo">${v.img ? `<img src="${e_(v.img)}" alt="" loading="lazy">` : ''}<i aria-hidden="true"></i></span><b>${e_(v.titolo)}</b><small>${e_(v.sotto)}</small></button>`).join('')}</div>`;

  function panoramica(V) {
    const q = V.q, et = chiaveDi(disc, anno);
    if (!q) return card(`Stagione ${et}`, `<p class="vuoto">La squadra non ha risultati ${disc === 'strada' ? 'su strada' : 'nel ciclocross'} nel ${et}.</p>`, 'tutta vuoto');
    const dist = [['1° posto', q.v], ['2° posto', q.s], ['3° posto', q.t], ['4°–10°', q.dieci], ['Oltre il 10°', q.oltre]], M = Math.max(...dist.map(x => x[1]), 1);
    const i = q.voce ? q.lista.indexOf(q.voce) : -1;
    const vicini = i < 0 ? [] : q.lista.slice(Math.max(0, i - 2), Math.max(0, i - 2) + 5);
    const classifica = card(`Classifica ${e_(catLabel(cat))}`, vicini.length ? `<table><tr><th>#</th><th>Squadra</th><th class="dx">Punti</th></tr>${vicini.map(r => `<tr class="${r.team_id === id ? 'io' : ''}"><td>${e_(r.pos)}</td><td class="gara"><a href="#/team/${e_(encodeURIComponent(r.team_id))}"><b>${e_(bello(r.team_nome || r.team_id))}</b></a></td><td class="dx"><b>${num(r.punti)}</b></td></tr>`).join('')}</table>` : '<p class="vuoto">Non risulta in classifica in questa stagione.</p>', '', vicini.length ? `<a class="link" href="#/classifica/${e_(cat)}/team">Completa →</a>` : '');
    const andamento = q.andamento.length >= 2
      ? `<section class="card conchart"><div class="testa"><h2>Andamento in classifica</h2>${nota('dopo ogni gara')}</div><div class="tela" id="classchart"></div><div class="sintesi"><span>${q.storico || (disc === 'strada' && !q.corrente) ? 'finale' : 'oggi'} <b>${q.andamento.at(-1).y}°</b></span><span>migliore <b>${Math.min(...q.andamento.map(x => x.y))}°</b></span><span>peggiore <b>${Math.max(...q.andamento.map(x => x.y))}°</b></span></div><div class="dettaglio nota">Tocca un punto per vedere la gara</div></section>`
      : card('Andamento in classifica', '<p class="vuoto">Dati insufficienti per questa stagione.</p>');
    const P = V.prima;
    const confronto = P ? card(`Rispetto al ${chiaveDi(disc, P.anno)}`, `<table><tr><th></th><th class="dx">${et}</th><th class="dx">${chiaveDi(disc, P.anno)}</th><th class="dx">Diff.</th></tr>${[['Vittorie', q.v, P.q.v], ['Podi', q.v + q.s + q.t, P.q.v + P.q.s + P.q.t], ['Nei primi 10', q.v + q.s + q.t + q.dieci, P.q.v + P.q.s + P.q.t + P.q.dieci], ...(!!q.storico === !!P.q.storico ? [['Punti', q.punti, P.q.punti]] : [])].map(([n, u, v]) => `<tr><td><b>${n}</b></td><td class="dx"><b>${num(u)}</b></td><td class="dx">${num(v)}</td><td class="dx ${u > v ? 'su' : u < v ? 'giu' : ''}">${u === v ? '=' : (u > v ? '+' : '−') + num(Math.abs(u - v))}</td></tr>`).join('')}</table>`, 'tutta', nota(e_(catLabel(cat)) + ', tutte le gare')) : '';
    const ultima = q.strada[0], vinta = q.strada.find(x => x.r.posizione === 1);
    const celle = [];
    if (ultima) celle.push([giorno(ultima.r.data), 'ultima gara della stagione'], q.storico ? [num(q.strada.length), 'risultati'] : [num(q.aPunti), q.aPunti === 1 ? 'gara a punti' : 'gare a punti'], [vinta ? giorno(vinta.r.data) : '—', vinta ? 'ultima vittoria · ' + e_(bello(vinta.r.nome_gara)) : 'nessuna vittoria in stagione'], [num(q.atleti.length), 'corridori']);
    const momento = ultima ? card('Il momento', `<div class="momenti">${celle.map(([n, t]) => `<div><b>${n}</b><span>${t}</span></div>`).join('')}</div>`) : '';
    const top = q.strada.filter(x => x.r.posizione > 0).slice().sort((a, b) => ((b.r.punti_effettivi || 0) - (a.r.punti_effettivi || 0)) || a.r.posizione - b.r.posizione).slice(0, 5);
    const migliori = top.length ? card('I migliori della stagione', `<ol class="migliori">${top.map(x => `<li>${posto(x.r.posizione)}<div><b title="${e_(bello(x.r.nome_gara))}">${e_(bello(x.r.nome_gara))}</b><small>${giorno(x.r.data)} · ${e_(x.nomi.map(n => bello(n.nome)).join(', '))}</small></div><em>${x.r.punti_effettivi ? '+' + x.r.punti_effettivi + ' pt' : ''}</em></li>`).join('')}</ol>`) : '';
    const atl = q.atleti.slice().sort((a, b) => b.punti - a.punti || b.v - a.v);
    return `<div class="pila">${card(`La stagione ${et}`, `<div class="numeri">${[['coppa', q.v, 'Vittorie'], ['podio', q.v + q.s + q.t, 'Podi'], ...(q.storico ? [['barre', q.v + q.s + q.t + q.dieci, 'Nei 10'], ['bandiera', new Set(q.strada.map(x => x.r.gara_id)).size, 'Gare']] : [['bandiera', q.aPunti, 'A punti'], ['barre', q.punti, 'Punti']])].map(([k, n, t]) => `<div>${ic(k)}<span class="num">${num(n)}</span>${t}</div>`).join('')}</div>`)}
      ${card('Piazzamenti', `<div class="dist">${dist.map(([t, n]) => `<span>${t}</span><i><u style="width:${n / M * 100}%"></u></i><b>${n}</b>`).join('')}</div>`, '', nota(`${q.strada.length} risultati`))}</div>
      ${andamento}${classifica}${confronto}
      ${q.voce && !q.storico && q.sommaGare !== q.voce.punti ? `<p class="nota tutta">La classifica conta ${num(q.voce.punti)} punti; le gare in questo elenco ne sommano ${num(q.sommaGare)}.${q.corrente ? ' In classifica le cronosquadre valgono per ogni corridore, e non contano le gare corse con la nazionale o una rappresentativa.' : ''}</p>` : ''}
      <section class="card larga"><div class="testa"><h2>Ultimi risultati</h2><button class="link" data-s="Risultati">Vedi tutti (${q.righe.length}) →</button></div>${tabella(prime(q.righe, 12))}</section>
      <div class="pila momento">${momento}${migliori}</div>
      ${atl.length ? card('I corridori', griglia(atl, 6), 'tutta', `<button class="link" data-s="Atleti">Tutti i ${atl.length} →</button>`) : ''}
      ${V.media.foto.length ? card(`Galleria ${et}`, miniature(V.media.foto, 6), 'tutta', `<button class="link" data-s="Media">Tutte le ${V.media.foto.length} foto →</button>`) : ''}
      ${V.media.video.length ? card(`Video ${et}`, video(V.media.video, 4), 'tutta', `<button class="link" data-s="Media">Tutti i ${V.media.video.length} video →</button>`) : ''}`;
  }

  function corpoScheda(V) {
    const q = V.q, et = chiaveDi(disc, anno);
    if (scheda === 'Panoramica') return panoramica(V);
    if (scheda === 'Atleti') {
      const l = q ? q.atleti.slice().sort(ordineAtleti === 'nome' ? (a, b) => a.nome.localeCompare(b.nome) : (a, b) => b.punti - a.punti || b.v - a.v) : [];
      return card(`Atleti ${et}`, `<div class="scelte">${[['punti', 'Per punti'], ['nome', 'Per nome']].map(([k, n]) => `<button data-atleti="${k}" aria-pressed="${k === ordineAtleti}">${n}</button>`).join('')}</div>${l.length ? griglia(l, 999) : '<p class="vuoto">Nessun corridore in questa stagione.</p>'}`, 'tutta', nota(`${l.length} corridori`));
    }
    if (scheda === 'Risultati') {
      const l = q ? (ordine === 'pos' ? q.righe.slice().sort((a, b) => (a.r.posizione || 999) - (b.r.posizione || 999) || String(b.r.data).localeCompare(a.r.data)) : q.righe) : [];
      return card(`Risultati ${NOMI[disc]} ${et}`, `<div class="scelte">${[['data', 'Per data'], ['pos', 'Per piazzamento']].map(([k, n]) => `<button data-ordine="${k}" aria-pressed="${k === ordine}">${n}</button>`).join('')}</div>${tabella(l, ordine !== 'pos')}`, 'tutta', nota(`${l.length} risultati`));
    }
    if (scheda === 'Media') {
      const m = V.media;
      return `<div class="media-scelta tutta" role="group" aria-label="Cosa vedere">${[['foto', 'Foto', m.foto.length], ['video', 'Video', m.video.length]].map(([k, n, c]) => `<button data-media="${k}" aria-pressed="${k === cosaMedia}">${n} <span>${c}</span></button>`).join('')}</div>` +
        (cosaMedia === 'foto' ? card(`Galleria ${et}`, m.foto.length ? miniature(m.foto, 999) : `<p class="vuoto">Nessuna foto del ${et} nella galleria.</p>`, 'tutta', nota('Tocca una foto per aprirla'))
          : card(`Video ${et}`, m.video.length ? video(m.video, 999) : `<p class="vuoto">Nessun video delle gare del ${et}.</p>`, 'tutta'));
    }
    if (scheda === 'Carriera') {
      if (!V.carriera) return card('Carriera', '<p class="vuoto">Sto raccogliendo le stagioni…</p>', 'tutta');
      const l = V.carriera, pos = l.filter(x => x.pos).map(x => x.pos);
      return card(`Carriera ${NOMI[disc].toLowerCase()}`, `<div class="numeri">${[['bandiera', l.length, 'Stagioni'], ['coppa', l.filter(x => x.pos === 1 && !x.provvisoria).length, 'Classifiche vinte'], ['podio', pos.length ? Math.min(...pos) + '°' : '—', 'Miglior posizione'], ['barre', num(l.reduce((s, x) => s + (x.punti || 0), 0)), 'Punti']].map(([k, n, t]) => `<div>${ic(k)}<span class="num">${n}</span>${t}</div>`).join('')}</div>`, 'tutta', nota('dalle classifiche di categoria di ogni stagione')) +
        card('Posizione anno per anno', `<table><tr><th>Anno</th><th>Squadra e categoria</th><th class="dx">Posizione</th><th class="dx">Punti</th></tr>${l.map(x => `<tr class="${x.y === anno ? 'io' : ''}"><td><button class="link" data-vai="${x.y}">${chiaveDi(disc, x.y)}</button></td><td class="gara">${e_(catLabel(x.c))}<span class="sq">${e_(bello(x.nome))}</span></td><td class="dx"><b>${x.pos ? x.pos + '°' : '—'}</b></td><td class="dx">${num(x.punti)}</td></tr>`).join('')}</table>`, 'larga') +
        card('Vittorie per stagione', colonne(l.slice(0, 10).reverse().map(x => [chiaveDi(disc, x.y).slice(2), x.v]))) +
        (V.nomi.length > 1 ? card('Storico squadra', `<table>${V.nomi.slice().reverse().map(n => `<tr class="${n.team_id === id ? 'io' : ''}"><td><b>${e_(n.season)}</b></td><td class="gara"><a href="#/team/${e_(encodeURIComponent(n.team_id))}">${e_(bello(n.nome))}</a></td></tr>`).join('')}</table>`, 'tutta', nota('i nomi con cui il club ha corso')) : '');
    }
    if (!V.albo) return card('Albo d’oro', '<p class="vuoto">Sto raccogliendo titoli e vittorie…</p>', 'tutta');
    return paginaAlbo(V.albo);
  }

  function grafico() {
    const box = radice.getElementById('classchart'); if (!box || !vista.q) return;
    const pt = vista.q.andamento.map(x => ({ y: x.y, t: Date.parse(x.d), pos: x.pos, info: `${giorno(x.d)} · ${x.pos}° ${bello(x.gara)} → squadra ${x.y}ª in classifica` }));
    const W = Math.max(240, box.clientWidth), H = Math.max(200, box.clientHeight), sx = 36, dx = 14, su = 18, giu = 34;
    const max = Math.max(...pt.map(q => q.y), 5), t0 = pt[0].t, t1 = Math.max(pt.at(-1).t, t0 + 864e5);
    const X = q => sx + 8 + (W - sx - dx - 16) * (q.t - t0) / (t1 - t0), Y = v => su + (H - su - giu) * (v - 1) / (max - 1);
    let h = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Posizione in classifica">`;
    for (const v of [...new Set([1, Math.round(max / 3), Math.round(max * 2 / 3), max])].filter(v => v >= 1)) h += `<path d="M${sx} ${Y(v)}H${W - dx}" stroke="var(--line)"/><text x="${sx - 6}" y="${Y(v) + 4}" text-anchor="end">${v}°</text>`;
    const m = new Date(t0); m.setDate(1); m.setMonth(m.getMonth() + 1);
    for (; m.getTime() <= t1; m.setMonth(m.getMonth() + 1)) h += `<text x="${X({ t: m.getTime() })}" y="${H - 12}" text-anchor="middle">${MESI[m.getMonth()]}</text>`;
    const linea = pt.map((q, i) => `${i ? 'L' : 'M'}${X(q).toFixed(1)} ${Y(q.y).toFixed(1)}`).join('');
    h += `<path d="${linea}L${X(pt.at(-1))} ${Y(max)}L${X(pt[0])} ${Y(max)}Z" fill="var(--acc)" opacity=".1"/><path d="${linea}" fill="none" stroke="var(--acc)" stroke-width="2.5" stroke-linejoin="round"/>`;
    pt.forEach(q => { const c = q.pos === 1 ? '#e0a800' : q.pos <= 3 ? '#9aa4b2' : 'var(--acc)'; h += `<circle cx="${X(q)}" cy="${Y(q.y)}" r="4.5" fill="${q.pos <= 3 ? c : '#fff'}" stroke="${c}" stroke-width="2" data-info="${e_(q.info)}"><title>${e_(q.info)}</title></circle>`; });
    box.innerHTML = h + '</svg>';
  }

  function posizioneBox(S, k) {
    const et = chiaveDi(k, anno), x = vista.due[k];
    const corpo = !x ? '<span class="num">—</span>nessun risultato' : x.q.voce ? `<span class="num">${e_(x.q.voce.pos)}°</span>${num(x.q.voce.punti)} punti` : '<span class="num">—</span>non in classifica';
    return `<button data-d="${k}" class="${k === disc ? 'on' : ''}" aria-pressed="${k === disc}"><b>${NOMI[k]} ${et}</b>${corpo}</button>`;
  }

  function disegna() {
    const V = vista; if (!V) return;
    const q = V.q, et = chiaveDi(disc, anno), nome = V.nome;
    const foto = V.testa.foto.slice(0, 12); if (scelta >= foto.length) scelta = 0;
    const lista = q ? q.lista : [], voce = q && q.voce, i = voce ? lista.indexOf(voce) : -1;
    const distacco = !voce ? '' : voce.pos === 1 ? (lista[1] ? `+${num(voce.punti - lista[1].punti)} sul 2°` : '') : (lista[i - 1] ? (lista[i - 1].punti === voce.punti ? `pari punti con chi precede` : `${num(lista[i - 1].punti - voce.punti)} ${lista[i - 1].punti - voce.punti === 1 ? 'punto' : 'punti'} da chi precede`) : '');
    const u = typeof authUser === 'function' ? authUser() : null, admin = u && u.role === 'admin', seguita = window.ICSN.segue('team', id);
    const social = Object.keys(SOCIAL).filter(k => V.ov[k] || V.ov[k + '_url']).map(k => { const url = V.ov[k] || V.ov[k + '_url']; return /^https?:\/\//i.test(url) ? `<a href="${e_(url)}" target="_blank" rel="noopener" aria-label="${SOCIAL[k]}" title="${SOCIAL[k]}">${ic(k)}</a>` : ''; }).join('');
    const logo = V.ov.photo_url ? mediaUrl(V.ov.photo_url) : '';
    const filtri = barraFiltri({ disc, categoria: cat, codici: V.codici, anni: V.anni, anno });
    const azioni = [['segui', 'stella', seguita ? 'Seguita' : 'Segui'], ['messaggio', 'busta', 'Messaggio'], ['confronta', 'due', 'Confronta'], ...(admin ? [['modifica', 'modifica', 'Modifica'], ['aggiungi', 'piu', 'Aggiungi corridore'], ['foto', 'modifica', 'Foto squadra']] : [])];
    const titoli = admin && ['Panoramica', 'Albo d’oro'].includes(scheda) ? [...document.querySelectorAll('main .ttl-x')].filter(x => window.ICSN.idTitolo(x)) : [];
    radice.getElementById('corpo').innerHTML = `
    ${window.ICSN.testata('team')}
    ${filtri}
    <main class="wrap">
      <section class="hero senza-rank${foto.length ? ' conazione' : ''}"><div class="sfondo" aria-hidden="true">${e_(nome)}</div>
        ${foto.length ? `<figure class="azione">${foto.map((f, k) => `<img data-i="${k}" ${k === scelta ? 'src' : 'data-src'}="${e_(f.src)}" class="${k === scelta ? 'vista' : ''}" alt="${e_(bello(f.gara))}">`).join('')}</figure>` : '<figure class="azione vuota" aria-hidden="true"></figure>'}
        <div class="ritratto stemma">${logo ? `<img src="${e_(logo)}" alt="Logo di ${e_(nome)}" onload="var r=this.naturalWidth/(this.naturalHeight||1);this.parentNode.classList.toggle('largo',r>1.25);this.parentNode.classList.toggle('quadro',r>=0.8&&r<=1.25)">` : `<span class="mono">${e_(iniziali(nome))}</span>`}</div>
        <div class="chi"><div class="maglie"><div class="tricolore" role="img" aria-label="Italia"></div></div><h1><b>${e_(nome)}</b></h1>
          <div class="etichette">${cat ? `<span class="pill">${e_(catLabel(cat))}</span>` : ''}<span>${NOMI[disc]} ${et}</span></div>
          <div class="social">${social}</div></div>
      </section>
      <div class="doppia">${Object.keys(NOMI).map(k => posizioneBox(null, k)).join('')}</div>
      <div class="barra"><div class="tabs" role="tablist">${['Panoramica', 'Atleti', 'Risultati', 'Media', 'Carriera', 'Albo d’oro'].map(t => `<button role="tab" aria-selected="${t === scheda}" data-s="${t}">${t}</button>`).join('')}</div>
        <div class="azioni">${azioni.map(([k, i2, n]) => `<button data-azione="${k}" ${k === 'segui' ? `class="${seguita ? 'segue' : ''}" aria-pressed="${seguita}"` : ''}>${ic(i2)}<span>${n}</span></button>`).join('')}<button data-azione="condividi" aria-label="Condividi">${ic('cond')}</button></div></div>
      <div class="anni" ${['Carriera', 'Albo d’oro'].includes(scheda) ? 'hidden' : ''}><b>Stagione</b>${V.anni.map(y => `<button data-y="${y}" aria-pressed="${y === anno}">${chiaveDi(disc, y)}</button>`).join('')}<select id="s-anno" aria-label="Stagione">${V.anni.map(y => `<option value="${y}" ${y === anno ? 'selected' : ''}>${chiaveDi(disc, y)}</option>`).join('')}</select></div>
      <div class="griglia">${titoli.length ? `<section class="card tutta"><div class="testa"><h2>Gestione titoli</h2><span class="nota">solo amministratore</span></div><div class="comandi-admin">${titoli.map(x => `<button data-togli="${window.ICSN.idTitolo(x)}">Rimuovi: ${e_(window.ICSN.nomeTitolo(x))}</button>`).join('')}</div></section>` : ''}${corpoScheda(V)}</div>
    </main>`;
    mostra(scelta); grafico(); facce();
  }

  function facce() {
    radice.querySelectorAll('[data-faccia]').forEach(n => {
      const aid = n.dataset.faccia;
      unaVolta('ov|' + aid, () => getEntityOverrides('atleta', aid)).then(o => { if (o && o.photo_url && n.isConnected) n.innerHTML = `<img src="${e_(mediaUrl(o.photo_url))}" alt="" loading="lazy">`; }).catch(() => {});
    });
  }
  function mostra(k) {
    const l = vista.testa.foto.slice(0, 12); if (!l[k]) return; scelta = k;
    radice.querySelectorAll('.azione img').forEach(x => { const n = +x.dataset.i; if ((n === k || n === (k + 1) % l.length) && x.dataset.src) { x.src = x.dataset.src; delete x.dataset.src; } x.classList.toggle('vista', n === k); });
  }

  // Stagione in corso: il sito aggiunge dopo le gare estere dei corridori (senza punti). Si prendono i suoi conteggi
  // e le righe della sua tabella, quando la pagina (nascosta) mostra la stessa categoria.
  function completaDalSito(q, codice) {
    if (document.body.classList.contains('disc-cx') || typeof teamViewCat !== 'string') return;
    if (teamViewCat !== codice) { if (typeof window.setTeamDetailCat === 'function') window.setTeamDetailCat(codice); return; }
    const n = [...document.querySelectorAll('main #team-native-header-stats .team-stat-val')].map(x => parseInt(x.textContent, 10) || 0);
    const presenti = new Set(q.righe.flatMap(x => x.nomi.map(a => `${x.r.data}|${x.r.posizione}|${a.id}`)));
    const corte = new Map(q.righe.map(x => [`${x.r.data}|${x.r.posizione}`, x]));
    const anno_ = annoStrada;
    // le righe estere «General classification — Stage N» sono le tappe: il nome della corsa si recupera, come nella scheda atleta
    const radiceDi = tr => { const a = tr.querySelector('.td-race a[onclick]'), m = a && a.getAttribute('onclick').match(/showPcsRaceModal\('([^']+)'/); return m ? m[1].replace(/-(stage-\w+|prologue|gc|points|kom|youth)$/, '') : ''; };
    const PROVVISORIA = /^General classification\s*[—-]\s*(?=Stage|Prologue)/i;
    const corse = new Map();
    document.querySelectorAll('main #team-results-tbody tr[data-date]').forEach(tr => {
      const radice = radiceDi(tr), n = (tr.querySelector('.td-race a')?.textContent || '').trim();
      if (radice && n && !PROVVISORIA.test(n) && !corse.has(radice)) corse.set(radice, n.split(' — ')[0].split('  ')[0].trim());
    });
    const nomeVero = (tr, n) => { const radice = PROVVISORIA.test(n) ? radiceDi(tr) : ''; return radice ? `${corse.get(radice) || bello(radice.replace(/\d+$/, '').replace(/-/g, ' '))} — ${n.replace(PROVVISORIA, '')}` : n; };
    document.querySelectorAll('main #team-results-tbody tr[data-date]').forEach(tr => {
      const d = tr.dataset.date, pos = parseInt(tr.dataset.pos, 10);
      if (!d || !d.startsWith(anno_) || !pos || pos > 9000) return;
      const gara = tr.querySelector('.td-race a, .td-race span span, .td-race'), atleta = tr.querySelector('a[href*="/atleta/"]');
      const aid = atleta ? decodeURIComponent((atleta.getAttribute('href').match(/atleta\/([^/?#]+)/) || [])[1] || '') : '';
      if (presenti.has(`${d}|${pos}|${aid}`) || corte.has(`${d}|${pos}`)) return;
      const link = tr.querySelector('.td-race a[href*="/gara/"]');
      const x = { r: { data: d, posizione: pos, nome_gara: nomeVero(tr, ((link || gara) ? (link || gara).textContent : '').trim().split('\n')[0]), gara_id: link ? decodeURIComponent((link.getAttribute('href').match(/gara\/([^?#]+)/) || [])[1] || '') : '', punti_effettivi: 0 },
        nomi: atleta ? [{ nome: atleta.textContent.trim(), id: aid }] : [] };
      q.righe.push(x); q.strada.push(x);
    });
    q.righe.sort((a, b) => String(b.r.data).localeCompare(a.r.data));
    q.strada.sort((a, b) => String(b.r.data).localeCompare(a.r.data));
    if (n.length >= 4) [q.v, q.s, q.t, q.dieci] = n;
    q.oltre = q.strada.filter(x => x.r.posizione > 10).length;
  }

  // ---------- raccolta dei dati per la schermata ----------
  async function carica() {
    const turno = ++giro, mio = id;
    const S = await unaVolta('s|' + mio + '|' + (stradaGd() ? 1 : 0), stagioni);
    const anni = [...new Set([...S.strada, ...Object.keys(S.ciclocross)])].sort().reverse();
    if (!anni.length) anni.push(String(new Date().getFullYear()));
    if (anno === null) { anno = anni.find(y => y !== S.senzaGare) || anni[0]; disc = S.strada.has(anno) ? 'strada' : S.ciclocross[anno] ? 'ciclocross' : 'strada'; }
    if (!anni.includes(anno)) anno = anni[0];
    const due = {};
    for (const k of Object.keys(NOMI)) {
      const g = await grezzi(S, k, anno).catch(err => { console.warn('[squadra] stagione non disponibile', err); return null; });
      const codici = codiciDi(g);
      if (!g || !codici.length) continue;
      const c = k === disc && codici.includes(cat) ? cat : piuForte(g, codici)[0];
      due[k] = { g, codici, c, q: perCategoria(g, c) };
    }
    if (turno !== giro || mio !== id) return;
    const attiva = due[disc];
    if (attiva) cat = attiva.c;
    if (attiva && disc === 'strada' && anno === annoStrada) completaDalSito(attiva.q, cat);
    const nome = () => (stradaGd().teams[mio] || {}).nome || (attiva && attiva.g.team.nome) || mio.replace(/_/g, ' ');
    // prima i numeri, che ci sono gia; logo, foto, video e confronto arrivano subito dopo
    const prec = vista && vista.chi === mio ? vista : null;
    vista = { chi: mio, S, anni, due, q: attiva ? attiva.q : null, codici: attiva ? attiva.codici : [], ov: prec ? prec.ov : {}, nome: nome(), prima: null,
      media: { foto: [], video: [] }, testa: prec ? prec.testa : { anno: '', foto: [] }, carriera: null, albo: null, nomi: [] };
    const V = vista;
    document.title = `${V.nome} · ICS`;
    disegna();
    completa(turno);
    window.ICSN.caricaSeguiti().then(() => { if (turno === giro && V === vista) disegna(); }).catch(() => {});
    const arriva = (p, metti) => p.then(v => { if (turno === giro && V === vista && v != null) { metti(v); disegna(); } }).catch(() => {});
    const yp = String(+anno - 1), cat_ = cat, anno_ = anno;
    arriva(unaVolta('ovt|' + mio, () => getEntityOverrides('team', mio)), v => { V.ov = v || {}; });
    if (attiva) arriva(grezzi(S, disc, yp).then(g => (g && codiciDi(g).includes(cat_) ? { anno: yp, q: perCategoria(g, cat_) } : null)), v => { V.prima = v; });
    arriva(media(attiva && attiva.g, cat_, anno_), v => { V.media = v; });
    // in testata girano le foto dell'ultima stagione che ne ha, di tutte le categorie
    arriva(unaVolta(`testa|${mio}|${disc}`, async () => {
      const l = (disc === 'strada' ? [...S.strada] : Object.keys(S.ciclocross)).sort().reverse().slice(0, 7);
      for (const y of l) { const g = await grezzi(S, disc, y).catch(() => null); const f = await media(g, '', y).catch(() => null); if (f && f.foto.length) return { anno: y, foto: f.foto }; }
      return { anno: '', foto: [] };
    }), v => { V.testa = v; });
  }
  // le parti lente si caricano quando serve la loro scheda
  async function completa(turno) {
    const V = vista;
    if (scheda === 'Carriera' && !V.carriera) {
      V.nomi = await nomiPrecedenti();
      V.carriera = await unaVolta(`car|${id}|${disc}|${cat}`, () => carriera(V.S, disc, cat));
    } else if (scheda === 'Albo d’oro' && !V.albo) V.albo = await unaVolta(`car|albo|${id}|${disc}|${cat}`, () => albo(V.S, disc, V.due.strada && V.due.strada.q));
    else return;
    if (turno === giro && V === vista) disegna();
  }

  // ---------- azioni: sempre quelle del sito ----------
  function condividi() {
    const q = vista.q;
    window._shareTeamData = { _id: id, nome: vista.nome, photo_url: vista.ov && vista.ov.photo_url ? mediaUrl(vista.ov.photo_url) : null, cat: cat ? catLabel(cat) : '', punti: q ? q.punti : 0, pos: q && q.voce ? q.voce.pos : null, p1: q ? q.v : 0, p2: q ? q.s : 0, p3: q ? q.t : 0, p4_10: q ? q.dieci : 0, atleti: q ? q.atleti.slice().sort((a, b) => b.punti - a.punti).slice(0, 5).map(a => { const x = vista.due[disc].g.atleti[a.id] || {}; return { ...x, id: a.id, cognome: x.cognome || a.nome, nome: x.nome || '', puntiTot: a.punti }; }) : [] };
    // per il video della stagione: il miglior piazzamento del team in ogni gara e le gare vinte
    if (q) {
      const meglio = new Map();
      for (const x of q.strada) { const r = x.r, p = +r.posizione, k = r.gara_id || `${r.data}|${r.nome_gara}`; if (!(p >= 1 && p <= 10) || !/^\d{4}-\d{2}-\d{2}/.test(r.data || '')) continue; const m = meglio.get(k); if (!m || p < m.p) meglio.set(k, { p, x }); }
      const tutte = [...meglio.values()];
      window._shareTeamData.video = { andamento: tutte.map(m => [m.x.r.data, m.p]),
        vinte: tutte.filter(m => m.p === 1 && m.x.r.gara_id).sort((a, b) => (a.x.r.data < b.x.r.data ? 1 : -1)).map(({ x }) => ({ gara_id: x.r.gara_id, data: x.r.data, gara: x.r.nome_gara || '', atleta: (x.nomi[0] || {}).nome || '', atleta_id: (x.nomi[0] || {}).id || '', soloTag: false })) };
    }
    window.triggerShareTeam();
  }
  const delSito = (selettore, altrimenti) => { const b = document.querySelector(selettore); if (b) b.click(); else altrimenti(); };
  function azione(k) {
    if (k === 'segui') window.ICSN.segui('team', id).then(() => disegna());
    else if (k === 'confronta') window.openComparatore(id, 'team');
    else if (k === 'condividi') condividi();
    else if (k === 'messaggio') delSito('main #team-msg-btn button, main #team-msg-btn a', () => { if (!authUser()) location.hash = '#/login'; else showToast(document.querySelector('main #team-msg-btn')?.dataset?.motivo || 'Questa squadra non ha ancora un account a cui scrivere.', 'info'); });
    else if (k === 'modifica') openAdminEdit('team', id);
    else if (k === 'aggiungi') window.openAdminAddAthlete(id, vista.nome);
    else if (k === 'foto') delSito('main .photo-cam-btn', () => showToast('Il caricamento della foto non è ancora pronto, riprova', 'info'));
  }

  function clic(ev) {
    const q = s => ev.target.closest ? ev.target.closest(s) : null;
    const az = q('[data-azione]'); if (az) return azione(az.dataset.azione);
    const togli = q('[data-togli]'); if (togli) return window.adminDeleteRegionalTitle(+togli.dataset.togli);
    if (window.ICSN.clic(ev, radice)) return;
    // tutta la riga di una gara si apre, non solo il suo nome
    const riga = !q('a,button,select,input') && q('table.tutti tbody tr, ul li');
    const gara = riga && riga.querySelector('a[href*="/gara/"]');
    if (gara) return window.navTo(gara.getAttribute('href').replace(/^#/, ''));
    const s = q('[data-s]'); if (s) { scheda = s.dataset.s; disegna(); return completa(giro); }
    const d = q('[data-d]'); if (d) { if (d.dataset.d !== disc) { disc = d.dataset.d; cat = ''; scelta = 0; carica(); } return; }
    const c = q('[data-cat]'); if (c) { if (c.dataset.cat !== cat) { cat = c.dataset.cat; carica(); } return; }
    const y = q('[data-y]'); if (y) { anno = y.dataset.y; return carica(); }
    const v = q('[data-vai]'); if (v) { anno = v.dataset.vai; scheda = 'Panoramica'; return carica(); }
    const o = q('[data-ordine]'); if (o) { ordine = o.dataset.ordine; return disegna(); }
    const oa = q('[data-atleti]'); if (oa) { ordineAtleti = oa.dataset.atleti; return disegna(); }
    const md = q('[data-media]'); if (md) { cosaMedia = md.dataset.media; return disegna(); }
    const fa = q('[data-apri]'); if (fa) return openPhotoLightbox(vista.media.foto[+fa.dataset.apri].src);
    const vi = q('[data-video]'); if (vi) return document.importNode(vista.media.video[+vi.dataset.video].nodo, true).click();
    const f = q('[data-f]'); if (f) { ultimo = Date.now(); return mostra(+f.dataset.f); }
    const p = q('[data-info]'); if (p) { const t = radice.querySelector('.dettaglio'); if (t) t.textContent = p.dataset.info; return; }
  }

  // ---------- apertura e chiusura ----------
  const squadraAperta = () => {
    const percorso = location.hash.startsWith('#/') ? location.hash.slice(1).split('?')[0] : location.pathname;
    const m = percorso.match(/^\/team\/([^/?#]+)\/?$/);
    return m && !/^[MF]$/.test(m[1]) ? decodeURIComponent(m[1]) : '';
  };
  function crea() {
    ({ ospite, radice } = window.ICSN.crea('n-squadra-pagina', [], 'Carico la squadra…'));
    radice.addEventListener('click', clic);
    radice.addEventListener('change', ev => { if (ev.target.id === 'f-stagione' || ev.target.id === 's-anno') { anno = ev.target.value; carica(); } });
  }
  let tentativo = null, impronta = '';
  function improntaDati() {
    const G = stradaGd(), t = G && G.teams[id];
    const testata = document.querySelector('main .ath-hero-standing');
    return [t ? (t.risultati || []).length : 0, t ? (t.atleti || []).length : 0, testata ? testata.textContent.replace(/\s+/g, '') : '',
      Object.keys((window._ciclismoTeamStoricoCache || {})[id] || {}).length].join('|');
  }
  function aggiorna() {
    if (!vista || !id) return;
    const ora = improntaDati();
    if (ora === impronta) return;
    impronta = ora;
    Object.keys(cache).forEach(k => { if (/^(s|testa|car)\|/.test(k)) delete cache[k]; });
    carica().catch(err => console.warn('[squadra] aggiornamento non riuscito', err));
  }
  // foto o logo appena caricati: si rileggono e si ridisegna la scheda aperta
  addEventListener('ics:foto', e => {
    const { tipo, id: chi } = e.detail || {};
    if (!ospite || !vista) return;
    if (tipo === 'atleta') { delete cache['ov|' + chi]; return disegna(); }
    if (tipo !== 'team' || chi !== vista.chi) return;
    delete cache['ovt|' + chi];
    const V = vista;
    Promise.resolve(getEntityOverrides('team', chi)).then(o => { if (V === vista) { V.ov = o || {}; disegna(); } }).catch(() => {});
  });
  let rilettura = 0;
  addEventListener('ics:modificato', () => {
    clearTimeout(rilettura);
    rilettura = setTimeout(() => { if (!ospite || !vista) return; for (const k in cache) delete cache[k]; carica(); }, 2500);
  });
  function controlla() {
    const aperta = squadraAperta();
    const pronta = aperta && typeof globalData !== 'undefined' && globalData;
    if (!aperta) {
      if (ospite) { ospite.remove(); ospite = radice = vista = null; id = ''; giro++; document.documentElement.classList.remove('n-pagina-squadra'); }
      return;
    }
    if (!pronta || aperta === id) return;
    id = aperta; anno = null; cat = ''; disc = 'strada'; scheda = 'Panoramica'; scelta = 0; vista = null;
    if (ospite) ospite.remove();
    crea();
    document.documentElement.classList.add('n-pagina-squadra');
    window.scrollTo(0, 0);
    clearTimeout(tentativo);
    tentativo = setTimeout(() => (impronta = improntaDati(), carica()).catch(err => { console.error('[squadra]', err); if (radice) radice.getElementById('corpo').innerHTML = '<p class="attesa">Non sono riuscito a disegnare la squadra.</p>'; }), 30);
  }

  new MutationObserver(controlla).observe(document.body, { childList: true, subtree: true });
  addEventListener('popstate', controlla); addEventListener('hashchange', controlla);
  let giriOrologio = 0;
  const calma = matchMedia('(prefers-reduced-motion: reduce)');
  setInterval(() => {
    controlla();
    if (!vista || !radice) return;
    if (++giriOrologio % 4 === 0) aggiorna();
    const n = Math.min(vista.testa.foto.length, 12);
    if (n < 2 || calma.matches || document.hidden || document.getElementById('photo-lightbox') || Date.now() - ultimo < 5000) return;
    ultimo = Date.now(); mostra((scelta + 1) % n);
  }, 500);
  let largo = innerWidth; addEventListener('resize', () => { if (radice && vista && innerWidth !== largo) { largo = innerWidth; grafico(); } });
  controlla();
})();
