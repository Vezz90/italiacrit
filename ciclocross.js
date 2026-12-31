/* ============================================================
   Italia Cycling Stats — ciclocross.js
   Specialità Ciclocross (stagione ottobre→gennaio, es. "2026/27").
   Aperto a tutti (CX_PUBLIC): per tornare a "solo admin" basta mettere CX_PUBLIC = false.

   Come funziona: i dati ciclocross (data/ciclocross/<stagione>/, creati da
   scraper/cx_import.py) vengono convertiti al formato della stagione su strada
   e messi al posto di globalData, come fa setSeason() per le stagioni passate.
   Così Home, Risultati, Classifica, Atleti, Team, schede e gare usano le STESSE
   pagine e la STESSA grafica della strada. Stessa scala punti (BASEPTS ×
   moltiplicatore: regionale 1, nazionale 2, internazionale 3) e stesse 10 categorie.
   Il team del ciclocross sta sulla riga del risultato: non cambia il team su strada.

   Interruttore: voce "Strada | Ciclocross" nel menu, e in ogni scheda
   atleta/team, subito prima dei risultati.
   ============================================================ */
(function () {
  'use strict';

  // Visibilità: true = ciclocross aperto a tutti gli utenti; false = solo admin (come la pista quando era in lavorazione)
  const CX_PUBLIC = true;
  const isAdmin = () => { if (CX_PUBLIC) return true; try { return (JSON.parse(localStorage.getItem('italiacrit-user') || 'null') || {}).role === 'admin'; } catch (e) { return false; } };
  const CAT_LABEL = { ELI: 'Elite-Under23', JUN: 'Juniores', AL: 'Allievi', ES1: 'Esordienti 1° Anno', ES2: 'Esordienti 2° Anno' };
  const MODE_KEY = 'ics-disciplina';
  const slug = (s) => String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const normClub = (s) => String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\b(A\.?S\.?D\.?|S\.?S\.?D\.?|A\.?S\.?|S\.?R\.?L\.?|S\.?P\.?A\.?|ASD|SSD|TEAM|CICLISMO|ASS\.?)\b/g, ' ')
    .replace(/[^A-Z0-9]+/g, ' ').trim();

  let mode = 'strada';          // 'strada' | 'ciclocross'
  let live = null;              // globalData della strada (live) mentre si guarda il ciclocross
  let cxData = null;            // dati ciclocross grezzi { key, cal, res } della stagione scelta
  let cxIdx = null;             // data/ciclocross/index.json: { current, seasons }
  const cxStore = {};           // stagioni gia' scaricate
  let cxAth = null;             // atleta_id con risultati ciclocross
  let cxGd = null;              // globalData costruito dal ciclocross
  let cxTeams = null;
  let cxEver = null;            // atleta_id con risultati ciclocross in una stagione qualunque
  let cxRank = { ath: {}, team: {} };   // classifiche ciclocross per categoria           // team_id con risultati ciclocross

  // i file /data/ passano da _dataFetch (app.js): da Render quando il dominio e lento, come gli altri dati (14/12/2026)
  async function getJson(url) { const r = await (/^\/data\//.test(url) && typeof _dataFetch === 'function' ? _dataFetch(url.slice(1), { cache: 'no-cache' }) : fetch(url, { cache: 'no-cache' })); if (!r.ok) throw new Error(url + ' ' + r.status); return r.json(); }
  // dal server, una volta sola per tutte le stagioni e in parallelo ai file: nomi alternativi delle squadre (decisi dall'admin)
  // e ordini d'arrivo inseriti a mano. Se il server tarda (Render appena ripartito) si prosegue senza, al massimo dopo 2,5 s
  let _extra = null;
  let _manualiArrivati = null;   // ordini d'arrivo a mano ricevuti dal server (anche in ritardo)
  // Collegamenti strada-ciclocross (nomi alternativi delle squadre): non si aspetta il server oltre 2,5 s, ma non si perdono.
  // Si parte dall'ultimo elenco ricevuto (memoria del browser); quando arriva quello vero lo si salva e, se e diverso,
  // si rifanno i dati del ciclocross. Prima un server lento lasciava l'elenco vuoto fino alla chiusura della pagina.
  const ALIAS_KEY = 'ics-cx-aliases';
  function aliasSalvati() { try { return JSON.parse(localStorage.getItem(ALIAS_KEY) || 'null') || {}; } catch (e) { return {}; } }
  function extra() {
    const api = typeof API_BASE !== 'undefined' ? API_BASE : '/api', entro = (p, vuoto) => Promise.race([p, new Promise(r => setTimeout(() => r(vuoto), 2500))]).catch(() => vuoto);
    if (_extra) return _extra;
    const vero = getJson(`${api}/data/team-aliases`);
    const usati = entro(vero, aliasSalvati());
    vero.then(a => {
      if (!a || typeof a !== 'object') return;
      try { localStorage.setItem(ALIAS_KEY, JSON.stringify(a)); } catch (e) { /* memoria piena o bloccata */ }
      usati.then(u => {
        if (JSON.stringify(u) === JSON.stringify(a)) return;
        for (const k of Object.keys(cxStore)) cxStore[k].aliases = a;   // arrivati in ritardo: si rifanno i collegamenti
        if (window.CX && window.CX.rebuild) { window.CX.rebuild(); if (mode === 'ciclocross' && !document.querySelector('input:focus, select:focus, textarea:focus')) route(); }
      });
    }).catch(() => {});
    // ordini d'arrivo inseriti a mano (05/12/2026): se arrivano dopo i 2,5 s non si perdono piu (prima la gara restava
    // "senza risultati" fino alla chiusura della pagina, es. 4° Memorial Fausto Chieppe): si uniscono alle stagioni
    // gia caricate e si ridisegna; le stagioni caricate dopo li prendono da _manualiArrivati
    const manVeri = getJson(`${api}/data/manual-results-cx`);
    const manUsati = entro(manVeri, []);
    manVeri.then(m => {
      if (!Array.isArray(m)) return;
      _manualiArrivati = m;
      manUsati.then(u => {
        if (u === m) return;
        for (const k of Object.keys(cxStore)) unisciManuali(cxStore[k], m);
        _storia = null;
        if (window.CX && window.CX.rebuild) { window.CX.rebuild(); if (mode === 'ciclocross' && !document.querySelector('input:focus, select:focus, textarea:focus')) route(); }
      });
    }).catch(() => {});
    return (_extra = Promise.all([usati, manUsati]));
  }
  async function loadSeason(key) {
    if (cxStore[key]) return cxStore[key];
    if (cxAttese[key]) return cxAttese[key];
    return (cxAttese[key] = caricaStagione(key).finally(() => { delete cxAttese[key]; }));
  }
  const cxAttese = {};   // stagioni in arrivo: chi le chiede nel frattempo aspetta la stessa richiesta
  async function caricaStagione(key) {
    const [cal, res, [aliases, manuali]] = await Promise.all([getJson(`/data/ciclocross/${key}/calendar.json`), getJson(`/data/ciclocross/${key}/results.json`), extra(), getGaraCorrections()]);
    const dati = { key, cal, res, aliases };
    const man = _manualiArrivati || manuali;
    if (Array.isArray(man)) unisciManuali(dati, man);
    return (cxStore[key] = dati);
  }

  // Se c'e l'arrivo FCI vale quello: le righe a mano riempiono solo i posti che la FCI lascia vuoti (nelle internazionali
  // non pubblica gli stranieri). Non per gli Esordienti, rinumerati per anno, ne con piu batterie. Uguale a server/cx.js, completaConManuali.
  function unisciManuali({ cal, res }, manuali) {
    const perCalId = new Map(cal.map(g => [`${slug(g.nome)}_${g.data}`, g]));
    const ufficiali = new Map();   // categoria con arrivo FCI -> posti occupati, corridori presenti, batterie
    for (const r of res) {
      if (r.manuale) continue;
      const k = `${r.gara}|${r.cat}`;
      if (!ufficiali.has(k)) ufficiali.set(k, { posti: new Set(), atleti: new Set(), gruppi: new Set() });
      const u = ufficiali.get(k); u.posti.add(String(r.pos)); u.atleti.add(r.atleta_id); u.gruppi.add(r.gruppo || '');
    }
    const posizioni = new Map(res.flatMap((r, i) => r.manuale ? [[`${r.gara}|${r.cat}|${r.pos}`, i]] : []));
    for (const m of manuali) {
      const mm = String(m.gara_id || '').match(/^(.*)_((?:ELI|JUN|AL|ES1|ES2)_[MF])$/);
      const g = mm && perCalId.get(mm[1]);
      if (!g) continue;
      const u = ufficiali.get(`${g.fci_id}|${mm[2]}`);
      if (u && (/^ES/.test(mm[2]) || u.gruppi.size > 1 || u.posti.has(String(m.posizione)) || u.atleti.has(m.atleta_id))) continue;
      const id = `${g.fci_id}|${mm[2]}|${m.posizione}`;
      const i = posizioni.get(id) ?? res.length;
      res[i] = { gara: g.fci_id, data: g.data, gruppo: u ? [...u.gruppi][0] : '', pos: String(m.posizione), atleta_id: m.atleta_id,
        nome: `${m.cognome || ''} ${m.nome || ''}`.trim(), club: m.team || '', cat: mm[2],
        tempo: m.tempo || '', manuale: true, _manualId: m.id };
      posizioni.set(id, i);
    }
  }

  function aggiornaManuale(row) {
    const dati = cxStore[seasonOfGara(row.gara_id)];
    if (!dati) { _extra = null; return; }
    unisciManuali(dati, [row]);
    _storia = null;
  }
  let cxIndexRequest = null;
  function loadIndex() {
    if (cxIdx) return Promise.resolve(cxIdx);
    return cxIndexRequest || (cxIndexRequest = getJson('/data/ciclocross/index.json')
      .then(index => (cxIdx = index)).finally(() => { cxIndexRequest = null; }));
  }
  async function loadRaw() {
    if (cxData) return cxData;
    await loadIndex();
    const d = await loadSeason(cxIdx.current);
    return (cxData = cxData || d);
  }

  // ── Stagioni del ciclocross (la corrente e quelle passate) ───────
  const seasons = () => ((cxIdx && cxIdx.seasons) || []).slice().sort().reverse();
  const label = (k) => String(k || '').replace('-', '/');
  // stagione di una gara dalla data nel suo id: da luglio inizia quella nuova
  const seasonOfGara = (id) => { const m = String(id || '').match(/_(\d{4})-(\d{2})-\d{2}(_|$)/); if (!m) return ''; const y = +m[1] - (+m[2] >= 7 ? 0 : 1); return `${y}-${String(y + 1).slice(2)}`; };
  // cambia la stagione dei dati ciclocross e rifa' punti e classifiche (senza ridisegnare la pagina)
  async function useSeason(key) {
    const d = await loadSeason(key);
    cxData = d;
    if (mode === 'ciclocross') globalData = build(live); else build(globalData);
    syncGlobals();
  }
  async function setCxSeason(key) {
    if (mode !== 'ciclocross' || !cxData || key === cxData.key || !seasons().includes(key)) return;
    const prima = cxData.key;
    try { await useSeason(key); } catch (e) { console.warn('[ciclocross] stagione non disponibile', e); if (typeof showToast === 'function') showToast('Stagione non disponibile', 'error'); return route(); }
    const a = curId('atleta'), t = curId('team');
    if ((a && !cxAth.has(a)) || (t && !cxTeams.has(t))) {   // nessun risultato in quella stagione: si resta dov'eravamo
      await useSeason(prima);
      if (typeof showToast === 'function') showToast('Nessun risultato nel ciclocross ' + label(key), 'info');
    }
    if (typeof invalidatePhotoCache === 'function') invalidatePhotoCache();
    route();
  }
  // ── Storico: tutte le stagioni elaborate come quella a schermo (per carriera, albo d'oro, statistiche) ──
  let _storia = null, _storiaAttesa = null;
  const annoDi = (k) => String(k || '').slice(0, 4);           // "2025-26" -> "2025"
  function storia() {
    if (_storia) return Promise.resolve(_storia);
    return _storiaAttesa || (_storiaAttesa = (async () => {
      await loadIndex();   // senza l'elenco delle stagioni lo storico veniva vuoto e restava vuoto (squadre «senza risultati»)
      const dati = await Promise.all(seasons().map(k => loadSeason(k).catch(() => null)));
      // da qui in poi nessuna attesa: build() usa le variabili del modulo, che alla fine vengono rimesse com'erano
      const tieni = { cxData, cxRank, cxAth, cxTeams, cxGd };
      const base = mode === 'strada' ? globalData : live;
      const lista = [];
      for (const d of dati) {
        if (!d) continue;
        cxData = d; const gd = build(base);
        lista.push({ key: d.key, anno: annoDi(d.key), label: label(d.key), gd, rank: cxRank });
      }
      ({ cxData, cxRank, cxAth, cxTeams, cxGd } = tieni); syncGlobals();
      if (lista.length && base) _storia = lista;   // uno storico vuoto o fatto senza i dati della strada non si ricorda: si rifa alla prossima richiesta
      return lista;
    })().finally(() => { _storiaAttesa = null; }));
  }
  const stagioneDi = (y) => (_storia || []).find(s => s.label === String(y) || s.key === String(y) || s.anno === String(y));
  // elenco di tutti i corridori del ciclocross (stagione piu' recente di ciascuno), per la ricerca
  let _cxPersone = null;
  function people() {
    return _cxPersone || (_cxPersone = (async () => {
      await loadIndex();
      const keys = seasons();
      const athletes = await Promise.all(keys.map(s => getJson(`/data/ciclocross/${s}/athletes.json`).catch(() => ({}))));
      const out = {};
      for (const [index, s] of keys.entries()) {
        const a = athletes[index];
        for (const v of Object.values(a)) if (v.atleta_id && !out[v.atleta_id]) out[v.atleta_id] = { id: v.atleta_id, nome: v.nome, club: v.club || '', stagione: label(s) };
      }
      return Object.values(out);
    })().catch(() => { _cxPersone = null; return []; }));
  }
  // porta il ciclocross sulla stagione (la piu' recente) in cui quell'atleta ha risultati
  async function toSeasonOf(id) {
    if (cxAth && cxAth.has(id)) return true;
    if (!cxEver || !cxEver.has(id)) return false;
    const prima = cxData.key;
    for (const s of seasons()) {
      if (s === prima) continue;
      try { await useSeason(s); } catch (e) { continue; }
      if (cxAth.has(id)) return true;
    }
    await useSeason(prima); return false;
  }
  function seasonSelect(id) {
    const sel = cxData && cxData.key, cur = cxIdx && cxIdx.current;
    return `<label class="hx-sel hx-yr"><span class="sr">Stagione</span><select id="${id}" data-cx="1" aria-label="Stagione" onchange="window.CX.setSeason(this.value)">${seasons().map(k => `<option value="${k}"${k === sel ? ' selected' : ''}>Stagione ${label(k)}${k === cur ? ' (in corso)' : ''}</option>`).join('')}</select></label>`;
  }

  // Tipo e moltiplicatore di una gara: gli stessi per la classifica e per la pagina delle staffette
  function classificaDi(g, calId, regionale) {
    const correzione = _tipoManifestazione(calId);
    const manuale = correzione?.tipo;
    const ci = manuale ? manuale === 'campionato_italiano' : /\bcampionat[oi]\s+italian[oi]\b/i.test(g.nome) && !/societ/i.test(g.nome);   // "Campionato italiano di società": non è un titolo individuale
    const cr = manuale ? manuale === 'campionato_regionale' : !ci && (/\bcampionat[oi]\s+regional[ei]\b/i.test(g.nome) || !!regionale);
    const tipo = manuale || (ci ? 'campionato_italiano' : cr ? 'campionato_regionale' : String(g.geo || 'Regionale').toLowerCase());
    return { tipo, moltiplicatore: correzione?.mult ?? multFromType(tipo, cr, ci), campionato_regionale: cr, campionato_italiano: ci };
  }

  // ── Staffette (Team Relay): gara mista, ognuno con la sua categoria e i punti della posizione della squadra. La pagina
  //    gara è unica (renderGaraStorica, id REL_<numero FCI>), con la categoria accanto a ogni corridore.
  const _staffette = new Map();   // stagione -> staffette di quella stagione (solo se letta davvero)
  async function staffetteDi(k) {
    if (_staffette.has(k)) return _staffette.get(k);
    const d = await loadSeason(k).catch(() => null);
    if (!d) return {};
    const perGara = new Map();
    for (const r of d.res) {
      if (!r.staffetta) continue;
      if (!perGara.has(r.gara)) perGara.set(r.gara, []);
      perGara.get(r.gara).push(r);
    }
    const out = {};
    for (const g of d.cal) {
      const righe = perGara.get(g.fci_id);
      if (righe) out['REL_' + g.fci_id] = { g, righe, calId: `${slug(g.nome)}_${g.data}` };
    }
    _staffette.set(k, out);
    return out;
  }
  async function stagioni() {
    await loadIndex();
    return seasons();
  }
  // id della staffetta per un indirizzo gara (quello di calendario, anche con la categoria in coda), oppure ''
  async function idStaffetta(garaId) {
    const m = String(garaId || '').match(/^(.*_(\d{4})-(\d{2})-\d{2})(?:_[A-Z0-9]+_[MF])?$/);
    if (!m) return '';
    // la stagione del ciclocross va da settembre a febbraio: le gare di primavera ed estate non si cercano
    const anno = +m[2], mese = +m[3];
    if (mese > 3 && mese < 9) return '';
    const primo = mese >= 9 ? anno : anno - 1, k = `${primo}-${String(primo + 1).slice(2)}`;
    try {
      if (!(await stagioni()).includes(k)) return '';
      const tutte = await staffetteDi(k);
      return Object.keys(tutte).find(x => tutte[x].calId === m[1]) || '';
    } catch (e) { return ''; }
  }
  async function datiStaffetta(id) {
    let x = null;
    for (const k of await stagioni().catch(() => [])) { x = (await staffetteDi(k))[id]; if (x) break; }
    if (!x) return { risultati: [] };
    const { g, righe } = x;
    const mult = classificaDi(g, x.calId).moltiplicatore;
    const categoria = (c) => { const n = CAT_LABEL[c.replace(/_[MF]$/, '')] || c; return c.endsWith('_F') ? 'Donne ' + n.replace('Allievi', 'Allieve') : n; };
    const regionale = !!(g.relay_regionale && righe.every(r => r.relay_team && r.relay_bib));
    const risultati = righe.map(r => { const pos = parseInt(r.pos, 10) || 0; return { posizione: pos, gruppo: r.gruppo || '', atleta_id: r.atleta_id, nome_completo: r.nome, team: r.club,
      categoria: categoria(r.cat), punti: ((typeof BASEPTS !== 'undefined' && BASEPTS[pos]) || 0) * mult,
      nome_gara: g.nome, data: g.data, regione: String(g.regione || '').toUpperCase(), luogo: g.luogo || '', distacco: null,
      ...(regionale ? { relay_team: r.relay_team, relay_bib: r.relay_bib, relay_time: r.relay_team_time, relay_leg: r.relay_leg, relay_gap: r.relay_gap } : {}) }; });
    // La squadra ritirata è visibile soltanto nell'ordine d'arrivo: nessuna posizione, né punti.
    if (regionale) for (const t of g.relay_dnf || []) for (const r of t.riders || []) risultati.push({ posizione: 0, gruppo: 'Team Relay', atleta_id: r.atleta_id,
      nome_completo: r.nome, team: r.club, categoria: categoria(r.cat), punti: 0, nome_gara: g.nome, data: g.data, regione: String(g.regione || '').toUpperCase(), luogo: g.luogo || '',
      distacco: null, relay_team: t.team, relay_bib: t.bib, relay_leg: r.leg, relay_dnf: true });
    return { risultati, media: [], ...(regionale ? { relay_regionale: true, relay_source: g.fonte_risultati || '' } : {}) };
  }
  window.CXStaffette = { id: idStaffetta, dati: datiStaffetta };

  // ── Conversione nel formato della stagione su strada ─────────────
  function build(liveGd) {
    const { cal, res } = cxData;
    const gare = {};
    for (const g of cal) gare[g.fci_id] = g;
    // team del ciclocross → id del team su strada quando il nome coincide
    const roadTeamByNorm = {};
    for (const t of Object.values((liveGd && liveGd.teams) || {})) { const n = normClub(t.nome); if (n && !roadTeamByNorm[n]) roadTeamByNorm[n] = t; }
    // stesso nome scritto con spazi/punti diversi ("SC Pedale Senese" = "S.C.PEDALE SENESE"): a parita' vince la squadra con atleti o risultati
    const roadTeamByCompact = {};
    const weight = (t) => ((t.atleti || []).length ? 1 : 0) + ((t.risultati || []).length ? 2 : 0);
    for (const t of Object.values((liveGd && liveGd.teams) || {})) { const n = normClub(t.nome).replace(/ /g, ''); if (n && (!roadTeamByCompact[n] || weight(t) > weight(roadTeamByCompact[n]))) roadTeamByCompact[n] = t; }
    const aliasKey = (s) => String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim();
    const squadre = new Map();   // ogni squadra si cerca una volta sola, non a ogni corridore
    const teamOf = (club) => { let t = squadre.get(club); if (!t) squadre.set(club, t = cercaTeam(club)); return t; };
    const cercaTeam = (club) => {
      const al = cxData.aliases && cxData.aliases[aliasKey(club)];
      const t = (al && liveGd && liveGd.teams && liveGd.teams[al]) || roadTeamByNorm[normClub(club)] || roadTeamByCompact[normClub(club).replace(/ /g, '')];
      return t ? { id: t.id, nome: t.nome } : { id: slug(club) || 'SENZA_TEAM', nome: club || '' };
    };
    const roadAth = (liveGd && liveGd.athletes) || {};

    const calendar = [];
    const titoli = (typeof _regionalChampionByGara !== 'undefined' && _regionalChampionByGara) || {};
    const regionali = new Set(Object.keys(titoli).filter(id => titoli[id]?.length).map(toCalId));
    const perGara = new Map();
    const calEntry = (g) => {
      const calId = slug(g.nome) + '_' + g.data;
      if (!perGara.has(calId)) {
        const classifica = classificaDi(g, calId, regionali.has(calId));
        perGara.set(calId, classifica);
        calendar.push({ id: calId, nome: g.nome, data: g.data, ...classifica,
          regione: String(g.regione || '').toUpperCase(), categoria: g.categorie_ammesse || g.classe || '', luogo: g.luogo || '', fci_id: g.fci_id });
      }
      return calId;
    };
    for (const g of cal) if (g.data) calEntry(g);                  // tutto il calendario, anche le gare future senza risultati
    const resultsRaw = [];
    const athletes = {}, teams = {};
    let seq = 0;
    // Gare congiunte, SOLO ESORDIENTI: la FCI dà la posizione della classifica GENERALE (un Esordiente 1° anno può essere 11° assoluto perché davanti
    // ci sono altre categorie). Ogni esordiente prende la posizione (e i punti) della SUA categoria.
    // Se i gruppi della stessa categoria sono fette della stessa generale (posizioni mai ripetute) si riordinano insieme;
    // se ognuno parte da 1 (classifiche separate) si riordina ciascuno per conto suo.
    for (const r of res) r._pc = 0;
    const byKey = {};
    for (const r of res) { const q = parseInt(r.pos, 10); if (!r.staffetta && q >= 1 && /^ES[12]_/.test(r.cat)) ((byKey[r.gara + '|' + r.cat] ||= {})[r.gruppo] ||= []).push(r); }   // solo Esordienti: Allievi, Juniores ed Elite/U23 tengono la posizione 1-10 della gara, qualunque sia l'anno
    for (const grp of Object.values(byKey)) {
      const gs = Object.values(grp);
      const all = gs.flat();
      const disjoint = gs.length > 1 && new Set(all.map(x => parseInt(x.pos, 10))).size === all.length;
      for (const unit of (disjoint ? [all] : gs)) {
        const ps = [...new Set(unit.map(x => parseInt(x.pos, 10)))].sort((a, b) => a - b);
        const rank = {}; ps.forEach((v, i) => { rank[v] = i + 1; });
        for (const x of unit) x._pc = rank[parseInt(x.pos, 10)];
      }
    }
    // Allievi, Juniores, Elite/U23: 1° e 2° anno sono UNA sola classifica (un solo 1°, 2°, 3°...). Se la FCI le pubblica come due
    // classifiche separate (ognuna parte da 1) le si intreccia per posizione, con l'anno più alto davanti a parità, senza doppioni.
    const byKey2 = {};
    for (const r of res) { const q = parseInt(r.pos, 10); if (!r.staffetta && q >= 1 && !/^ES[12]_/.test(r.cat)) ((byKey2[r.gara + '|' + r.cat] ||= {})[r.gruppo] ||= []).push(r); }
    for (const grp of Object.values(byKey2)) {
      const gs = Object.values(grp), all = gs.flat();
      if (gs.length < 2 || new Set(all.map(x => parseInt(x.pos, 10))).size === all.length) continue;   // una sola classifica, o già fette di una generale: posizioni della gara
      const yr = (x) => parseInt((String(x.gruppo).match(/(\d)\s*$/) || [0, 0])[1], 10) || 0;
      // partenza unica con l'ordine d'arrivo vero (SegreteriaGare): vale quello
      const veri = all.every(x => x.arrivo > 0) && new Set(all.map(x => x.arrivo)).size === all.length;
      all.slice().sort((a, b) => veri ? a.arrivo - b.arrivo : (parseInt(a.pos, 10) - parseInt(b.pos, 10)) || (yr(b) - yr(a))).forEach((x, i) => { x._pc = i + 1; });
    }
    for (const r of res) {
      const g = gare[r.gara]; if (!g) continue;
      const pos = r._pc || parseInt(r.pos, 10); if (!(pos >= 1)) continue;
      const calId = calEntry(g);
      const classifica = perGara.get(calId);
      const mult = classifica.moltiplicatore;
      const code = r.cat;
      const base = code.replace(/_[MF]$/, ''), gen = code.endsWith('_F') ? 'F' : 'M';
      // "COGNOME NOME" → cognome/nome (riusa la scheda su strada se c'è)
      const known = roadAth[r.atleta_id];
      let cognome, nome;
      if (known && known.cognome) { cognome = known.cognome; nome = known.nome || ''; }
      else {
        const parts = String(r.nome || '').trim().split(/\s+/);
        cognome = parts.shift() || ''; nome = parts.join(' ');
        if (typeof fixCompoundSurname === 'function') { const f = fixCompoundSurname(cognome, nome); cognome = f.cognome; nome = f.nome; }
      }
      const tm = teamOf(r.club);
      const pb = (typeof BASEPTS !== 'undefined' && BASEPTS[pos]) || 0;
      const row = { gara_id: `${calId}_${code}`, nome_gara: g.nome, data: g.data, categoria: CAT_LABEL[base] || base, genere: gen, ...classifica,
        regione: String(g.regione || '').toUpperCase(), posizione: pos, cognome, nome, atleta_id: r.atleta_id,
        team: tm.nome, team_id: tm.id, tempo: r.tempo || '', km: '', media: '', punti_base: pb, punti_effettivi: pb * mult, _scrape_seq: ++seq };
      if (r.manuale) { row._manual = true; row._manualId = r._manualId; }
      if (r.staffetta) { row.staffetta = true; row.relay = 'REL_' + r.gara; row.gruppo = r.gruppo || ''; if (r.relay_team) row.relay_team = r.relay_team; }
      if (!row.tempo) row.senza_tempo = true;               // la FCI non da' i tempi del ciclocross: niente «S.T.»
      if (r.fonte) row.fonte = r.fonte;                    // 'segreteriagare': la pagina gara mostra il loro logo
      resultsRaw.push(row);

      const a = athletes[r.atleta_id] ||= { id: r.atleta_id, nome, cognome, team_attuale: tm.nome, team_id: tm.id, categoria: code, genere: gen, punti_totali: 0, risultati: [], _last: '' };
      const entry = { gara_id: row.gara_id, nome_gara: row.nome_gara, data: row.data, posizione: pos, punti_effettivi: row.punti_effettivi, team: tm.nome,
        ...classifica, regione: row.regione, km: '', media: '' };
      a.risultati.push(entry); a.punti_totali += row.punti_effettivi;
      if (row.data >= a._last) { a._last = row.data; a.team_attuale = tm.nome; a.team_id = tm.id; a.categoria = code; a.genere = gen; }

      const t = teams[tm.id] ||= { id: tm.id, nome: tm.nome, punti_totali: 0, atleti: [], risultati: [], punti_per_cat: {} };
      if (!t.atleti.includes(r.atleta_id)) t.atleti.push(r.atleta_id);
      t.risultati.push({ ...entry, atleta_id: r.atleta_id, atleta_cognome: cognome, atleta_nome: nome });
      t.punti_totali += row.punti_effettivi;
      t.punti_per_cat[code] = (t.punti_per_cat[code] || 0) + row.punti_effettivi;
    }
    for (const a of Object.values(athletes)) delete a._last;
    // classifiche per categoria nel formato dei file data/rankings e data/team_rankings della strada
    const rk = { ath: {}, team: {} };
    for (const r of resultsRaw) {
      const code = r.gara_id.match(/_([A-Z0-9]+_[MF])$/)[1];
      const A = ((rk.ath[code] ||= {})[r.atleta_id] ||= { atleta_id: r.atleta_id, cognome: r.cognome, nome: r.nome, team_id: r.team_id, team_nome: r.team, punti: 0, vittorie: 0, gare: 0, p1: 0, p2: 0, p3: 0, pout: 0, trend: 0 });
      const T = ((rk.team[code] ||= {})[r.team_id] ||= { team_id: r.team_id, team_nome: r.team, punti: 0, vittorie: 0, p1: 0, p2: 0, p3: 0, pout: 0, _a: new Set() });
      for (const X of [A, T]) { X.punti += r.punti_effettivi; if (r.posizione === 1) { X.vittorie++; X.p1++; } else if (r.posizione === 2) X.p2++; else if (r.posizione === 3) X.p3++; else if (r.posizione <= 10) X.pout++; }
      A.gare++; A.team_id = r.team_id; A.team_nome = r.team; T._a.add(r.atleta_id);
    }
    const fin = (m, team) => Object.fromEntries(Object.entries(m).map(([code, o]) => {
      const l = Object.values(o).sort((x, y) => y.punti - x.punti || y.vittorie - x.vittorie || y.p2 - x.p2 || y.p3 - x.p3);
      l.forEach((x, i) => { x.pos = i + 1; if (team) { x.n_atleti = x._a.size; delete x._a; } });
      return [code, l];
    }));
    cxRank = { ath: fin(rk.ath, false), team: fin(rk.team, true) };
    cxAth = new Set(Object.keys(athletes)); cxTeams = new Set(Object.keys(teams));
    const meta = { ...((liveGd && liveGd.meta) || {}), disciplina: 'ciclocross', stagione: String(cxData.key).replace('-', '/') };
    return cxGd = processLoadedData({ calendar, resultsRaw, athletes, teams, meta, raceDetails: (liveGd && liveGd.raceDetails) || {}, videos: (liveGd && liveGd.videos) || {}, extraRoster: {} });
  }

  // processLoadedData() lascia in variabili dell'app lo stato dell'ULTIMO dataset elaborato (categoria di appartenenza
  // degli atleti): dopo ogni cambio va riallineato a quello che si sta guardando, altrimenti la strada perde la posizione.
  function syncGlobals() { try { if (typeof _buildAthleteHomeCats === 'function' && globalData) _buildAthleteHomeCats(globalData.resultsRaw); } catch (e) {} }

  // ── Cambio di specialità ─────────────────────────────────────────
  async function setMode(m, opts) {
    opts = opts || {};
    if (!isAdmin()) m = 'strada';
    if (m === mode && !opts.force) return;
    if (!opts.auto) {                 // scelta esplicita (o ritorno alla strada)
      autoCx = false;
      const pag = curId('atleta') ? '/atleta/' + curId('atleta') : (curId('team') ? '/team/' + curId('team') : '');
      if (pag && pag === autoPag) sceltaStrada[m === 'strada' ? 'add' : 'delete'](pag);
    }
    if (m === 'ciclocross') {
      const from = curPath();
      try { await loadRaw(); } catch (e) { console.warn('[ciclocross] dati non disponibili', e); return; }
      if (opts.auto && from !== curPath()) { autoCx = false; return; }
      if (mode !== 'ciclocross') live = globalData;
      // la stagione in corso si vede subito; le stagioni passate (albo, confronti, anni) si preparano dopo, senza bloccare
      if (!_storia) (window.requestIdleCallback || (f => setTimeout(f, 300)))(() => storia().then(() => { if (mode === 'ciclocross' && !['gara', 'atleta', 'team'].some(kind => curId(kind)) && !document.querySelector('input:focus, select:focus, textarea:focus')) { syncGlobals(); route(); } }).catch(e => console.warn('[ciclocross] storico non disponibile', e)), { timeout: 1500 });
      globalData = build(live);
    } else {
      if (live) globalData = live;
      live = null;
      if (cxData && cxIdx && cxData.key !== cxIdx.current && cxStore[cxIdx.current]) { cxData = cxStore[cxIdx.current]; build(globalData); }
    }
    mode = m;
    syncSegs(); syncGlobals(); setAlboProve();
    try { localStorage.setItem(MODE_KEY, m); } catch (e) {}
    document.body.classList.toggle('disc-cx', m === 'ciclocross');
    if (typeof invalidatePhotoCache === 'function') invalidatePhotoCache();
    if (opts.go) location.hash = '#' + opts.go;
    route();
  }
  window.cxSetMode = setMode;
  // Link condiviso a una classifica di ciclocross (/classifica/AL_M____cx2026-27, vedi il router in app.js)
  async function apriLink() {
    const k = window._cxDaAprire;
    if (!k || typeof globalData === 'undefined' || !globalData) return;
    window._cxDaAprire = null;
    try { await setMode('ciclocross'); if (cxData && k !== cxData.key) await setCxSeason(k); } catch (e) { console.warn('[ciclocross] link', e); }
  }
  window.cxApriLink = apriLink;

  // ── Selettore "Strada | Ciclocross" nelle pagine, prima di Uomini/Donne ──
  // Stesso componente del sito (.hx-seg): sta nella barra dei filtri, quindi si vede anche da mobile.
  // la barra dei filtri non sempre viene ridisegnata al cambio di specialita': l'evidenziazione va riallineata
  function syncSegs() {
    document.querySelectorAll('.cx-seg button[data-m]').forEach(b => { const v = String(b.dataset.m === mode); if (b.getAttribute('aria-pressed') !== v) b.setAttribute('aria-pressed', v); });
  }
  function addSegs() {
    if (!isAdmin()) return;
    syncSegs();
    document.querySelectorAll('.hx-seg').forEach(g => {
      if (g.dataset.cx || g.classList.contains('cx-seg')) return;
      const lab = (g.getAttribute('aria-label') || '') + ' ' + g.textContent;
      if (!/(Uomini|Donne)/i.test(lab) || /Specialit/i.test(lab)) return;
      g.dataset.cx = '1';
      const prev = g.previousElementSibling;
      if (prev && prev.classList.contains('cx-seg')) return;
      const s = document.createElement('div');
      s.className = 'hx-seg cx-seg'; s.setAttribute('role', 'group'); s.setAttribute('aria-label', 'Specialità'); s.style.marginRight = '8px';
      s.innerHTML = `<button type="button" data-m="strada" aria-pressed="${mode === 'strada'}">Strada</button><button type="button" data-m="ciclocross" aria-pressed="${mode === 'ciclocross'}">Ciclocross</button>`;
      s.onclick = (e) => { const b = e.target.closest('button[data-m]'); if (b && b.dataset.m !== mode) setMode(b.dataset.m); };
      g.parentElement.insertBefore(s, g);
    });
  }
  function renderNavSwitch() { addSegs(); }

  // ── Selettore dentro scheda atleta / team (prima dei risultati) ──
  function selectorHtml() {
    return `<div class="section-header cx-pick" style="margin-top:28px;align-items:center">
      <div class="tab-group" role="tablist" style="display:flex;gap:8px">
        <button type="button" class="tab-btn ${mode === 'strada' ? 'active-cat' : ''}" data-m="strada">Strada</button>
        <button type="button" class="tab-btn ${mode === 'ciclocross' ? 'active-cat' : ''}" data-m="ciclocross">Ciclocross</button>
      </div><span class="section-line"></span><span class="section-subtitle">Specialità</span></div>`;
  }
  function placePicker(anchor) {
    if (!anchor || document.querySelector('.cx-pick')) return;
    anchor.insertAdjacentHTML('beforebegin', selectorHtml());
    const p = document.querySelector('.cx-pick');
    p.onclick = (e) => { const b = e.target.closest('button[data-m]'); if (b && b.dataset.m !== mode) setMode(b.dataset.m, { force: true }); };
  }
  // ── Atleti solo ciclocross: scheda strada senza risultati, né quest'anno né in carriera ──
  const roadNone = new Set();   // accertati
  let autoCx = false;           // ciclocross aperto da solo: uscendo da quelle pagine si torna alla strada
  let autoPag = '';             // pagina atleta/team per cui si e' aperto da solo
  const sceltaStrada = new Set();   // pagine in cui il visitatore ha scelto la strada: non si ricambia
  const curPath = () => (location.hash.startsWith('#/') ? location.hash.slice(1) : location.pathname);
  const curId = (kind) => { const m = curPath().match(new RegExp('^/' + kind + '/([^/?#]+)')); return m ? decodeURIComponent(m[1]) : ''; };
  const emptyEntry = (e) => !!e && !(e.risultati || []).length;
  async function onCareer(ev) {
    const id = ev.detail && ev.detail.id;
    if (!id || mode !== 'strada' || !isAdmin() || curId('atleta') !== id) return;
    const zero = () => { const c = (window._athCareer || {})[id + '|road']; return !!c && c.n === 0; };
    // nessun risultato su strada in questa stagione (anche se ce ne sono di anni passati) ma ne ha nel ciclocross
    const c = (window._athCareer || {})[id + '|road'], anno = String(typeof _loadedSeasonYear === 'function' ? _loadedSeasonYear() : '');
    if (!c || (c.by && c.by[anno] && c.by[anno].n) || !emptyEntry(globalData && globalData.athletes && globalData.athletes[id])) return;
    if (sceltaStrada.has('/atleta/' + id)) return;
    const altriAnni = document.querySelectorAll('#profile-year-row .year-pill').length > 1;
    if (!(await ensureIds()) || !cxAth.has(id) || mode !== 'strada' || curId('atleta') !== id) return;
    if (zero() && !altriAnni) roadNone.add(id);   // la strada e' del tutto vuota: non si propone
    autoCx = true; autoPag = '/atleta/' + id;
    await setMode('ciclocross', { force: true, auto: true });
  }
  // squadra senza risultati su strada in questa stagione ma attiva nel ciclocross: si apre il ciclocross
  async function autoTeam(id) {
    if (!id || mode !== 'strada' || !isAdmin() || sceltaStrada.has('/team/' + id) || typeof globalData === 'undefined' || !globalData) return;
    const t = globalData.teams && globalData.teams[id];
    if (!t || (t.risultati || []).length) return;
    if (!(await ensureIds()) || !cxTeams.has(id) || mode !== 'strada' || curId('team') !== id || (globalData.teams[id].risultati || []).length) return;
    autoCx = true; autoPag = '/team/' + id;
    await setMode('ciclocross', { force: true, auto: true });
  }
  // true se la pagina aperta appartiene al ciclocross appena aperto (gara, atleta o team senza nulla su strada)
  function keepCx() {
    const road = live || {}, g = curId('gara'), a = curId('atleta'), t = curId('team');
    if (g) return hasRace(globalData, g);
    if (a) return !!(cxAth && cxAth.has(a)) && (autoPag === '/atleta/' + a || roadNone.has(a) || !(road.athletes && road.athletes[a]));
    if (t) return !!(cxTeams && cxTeams.has(t)) && !((road.teams && road.teams[t] && road.teams[t].risultati) || []).length;
    return false;
  }
  function leaveAutoCx() { if (autoCx && mode === 'ciclocross' && !keepCx()) { autoCx = false; setMode('strada'); } }

  const otherHas = (kind, id) => {
    if (mode !== 'strada' && kind === 'atleta' && roadNone.has(id)) return false;
    if (mode === 'strada') return kind === 'atleta' ? !!((cxAth && cxAth.has(id)) || (cxEver && cxEver.has(id))) : !!(cxTeams && cxTeams.has(id));
    const g = live || {};
    return kind === 'atleta' ? !!(g.athletes && g.athletes[id]) : !!(g.teams && g.teams[id]);   // dal ciclocross si deve poter sempre tornare alla strada (i risultati della strada stanno anche negli anni passati)
  };


  // ── Striscia in alto: posizione e punti in entrambe le specialità ──
  async function statOf(D, kind, id, isCx) {
    if (!D) return null;
    if (kind === 'atleta') {
      const a = D.athletes && D.athletes[id]; if (!a || !(a.risultati || []).length) return null;
      const pts = a.punti_totali || 0, code = a.categoria;
      let pos = 0;
      try {
        // stessa fonte della scheda: classifica per categoria (strada: file precalcolato; ciclocross: calcolata)
        const code2 = (typeof getRankingFileCode === 'function' && getRankingFileCode(code)) || code;
        const list = isCx ? (cxRank.ath[code2] || []) : await window.__roadLoadRanking(code2);
        const f = list.find(x => x.atleta_id === id); if (f) pos = f.pos;
      } catch (e) {}
      if (!pos) pos = 1 + Object.values(D.athletes).filter(x => x.categoria === code && (x.punti_totali || 0) > pts).length;
      return { pts, pos, label: typeof catLabel === 'function' ? catLabel(code) : code };
    }
    const t = D.teams && D.teams[id]; if (!t || !(t.risultati || []).length) return null;
    const ppc = t.punti_per_cat || {}; const cat = Object.keys(ppc).sort((x, y) => ppc[y] - ppc[x])[0];
    const pts = cat ? ppc[cat] : (t.punti_totali || 0);
    const pos = cat ? 1 + Object.values(D.teams).filter(x => ((x.punti_per_cat || {})[cat] || 0) > pts).length : 1 + Object.values(D.teams).filter(x => (x.punti_totali || 0) > pts).length;
    return { pts, pos, label: cat && typeof catLabel === 'function' ? catLabel(cat) : '' };
  }
  async function placeStrip(kind, id, anchor) {
    if (!anchor || document.querySelector('.cx-strip')) return;
    const road = await statOf(mode === 'strada' ? globalData : live, kind, id, false), cx = await statOf(mode === 'ciclocross' ? globalData : cxGd, kind, id, true);
    if (!road || !cx || document.querySelector('.cx-strip') || !anchor.isConnected) return;
    const season = (cxData && String(cxData.key).replace('-', '/')) || '';
    const chip = (m, name, s, on) => `<button type="button" data-m="${m}" class="cx-chip" style="flex:1 1 200px;text-align:left;cursor:pointer;padding:10px 14px;border-radius:12px;border:1px solid ${on ? 'var(--red-hot,#e8001d)' : 'var(--border-subtle,#ccc)'};background:var(--bg-card,transparent);color:inherit;font:inherit">
      <span style="display:block;font-size:.7rem;font-weight:800;letter-spacing:.06em;opacity:.7">${name}</span>
      <span style="font-size:1.15rem;font-weight:800">${s.pos}°</span> <span style="opacity:.8">${s.label ? E(s.label) + ' · ' : ''}${s.pts} punti</span></button>`;
    const el = document.createElement('div');
    el.className = 'cx-strip'; el.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap;margin:12px 0';
    el.innerHTML = chip('strada', 'STRADA ' + (typeof _loadedSeasonYear === 'function' ? _loadedSeasonYear() : ''), road, mode === 'strada') + chip('ciclocross', 'CICLOCROSS ' + season, cx, mode === 'ciclocross');
    el.onclick = (e) => { const b = e.target.closest('button[data-m]'); if (b && b.dataset.m !== mode) setMode(b.dataset.m, { force: true }); };
    anchor.insertAdjacentElement('afterend', el);
  }
  const E = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));


  const isCxGd = () => !!(typeof globalData !== 'undefined' && globalData && globalData.meta && globalData.meta.disciplina === 'ciclocross');
  // Albo d'oro, scheda "Campioni": in ciclocross esiste solo la specialità Ciclocross
  const PROVE_STRADA = ['STRADA', 'CRONOMETRO', 'CRONOMETRO A SQUADRE', 'CRONOSCALATA'];
  function setAlboProve() {
    try { if (typeof ALBO_PROVE === 'undefined') return; ALBO_PROVE.length = 0; (mode === 'ciclocross' ? ['CICLOCROSS'] : PROVE_STRADA).forEach(x => ALBO_PROVE.push(x)); } catch (e) {}
  }
  const hasRace = (gd, id) => {
    const baseId = id.replace(/_[A-Z0-9]+_[MF]$/, '');
    return !!gd && (gd.garaToCalId?.[id] != null
      || (gd.calendar || []).some(g => g.id === id || g.id === baseId)
      || (gd.resultsRaw || []).some(r => r.gara_id === id || r.gara_id?.startsWith(id + '_')));
  };
  // Un link a una gara dell'altra specialità (titoli, ecc.): prima si passa a quella specialità, poi si apre la gara
  function onLinkClick(e) {
    if (!isAdmin()) return;
    const a = e.target.closest && e.target.closest('a[href]'); if (!a) return;
    const m = (a.getAttribute('href') || '').match(/\/gara\/([^?#]+)/); if (!m) return;
    const id = decodeURIComponent(m[1]);
    let to = null;
    if (mode === 'ciclocross') { if (/^CIC_/.test(id) || (!hasRace(globalData, id) && hasRace(live, id))) to = 'strada'; }
    else if (!hasRace(globalData, id) && cxGd && hasRace(cxGd, id)) to = 'ciclocross';
    if (!to) return;
    e.preventDefault(); e.stopPropagation();
    setMode(to, { go: '/gara/' + id });
  }

  function wrap(name, after) {
    const orig = window[name];
    if (typeof orig !== 'function' || orig.__cx) return;
    const w = async function () {
      const r = await orig.apply(this, arguments);
      if (isAdmin()) { try { await after.apply(this, arguments); } catch (e) { console.warn('[ciclocross]', e); } }
      return r;
    };
    w.__cx = true; window[name] = w;
  }
  // in modalità strada serve conoscere chi ha risultati ciclocross (un solo calcolo)
  async function ensureIds() {
    if (cxAth) return true;
    try {
      await loadRaw(); cxGd = build(globalData); syncGlobals(); cxEver = new Set((await people()).map(p => p.id)); document.dispatchEvent(new CustomEvent('ics-cx-ready'));
      // anche le stagioni passate, cosi il primo passaggio a Ciclocross non le aspetta (solo download, il calcolo si fa dopo)
      const dopo = window.requestIdleCallback || (f => setTimeout(f, 300));
      dopo(() => seasons().forEach(k => loadSeason(k).catch(() => {})));
      return true;
    } catch (e) { return false; }
  }

  // Link diretto (condiviso, cercato, dagli elenchi iscritti) a una gara, atleta o team che esiste SOLO nel ciclocross:
  // la strada risponderebbe "pagina non trovata", quindi si apre il ciclocross.
  async function openIfCxOnly(kind, id) {
    if (!id || mode !== 'strada' || !isAdmin() || typeof globalData === 'undefined' || !globalData) return false;
    if (kind === 'gara') { if (/^(CIC|PRO)_/.test(id) || hasRace(globalData, id)) return false; }
    else {
      const m = kind === 'atleta' ? 'athletes' : 'teams';
      if (globalData[m] && globalData[m][id]) return false;
      if (typeof _ensurePcsAthletesLoaded === 'function') await _ensurePcsAthletesLoaded();
      if (globalData[m] && globalData[m][id]) return false;
    }
    if (!(await ensureIds()) || mode !== 'strada' || curId(kind) !== id) return false;
    const c_e = () => (kind === 'gara' ? hasRace(cxGd, id) : (kind === 'atleta' ? cxAth : cxTeams).has(id));
    if (!c_e()) {
      const k = kind === 'gara' ? seasonOfGara(id) : '';
      const dove = kind === 'gara' ? (seasons().includes(k) ? [k] : []) : seasons();
      const prima = cxData.key;
      let trovata = false;
      for (const s of dove) {
        if (s === prima) continue;
        try { await useSeason(s); } catch (e) { continue; }
        if (mode !== 'strada' || curId(kind) !== id) return false;
        if (c_e()) { trovata = true; break; }
      }
      if (!trovata) { if (cxData.key !== prima) await useSeason(prima); return false; }
    }
    autoCx = true;
    await setMode('ciclocross', { force: true, auto: true });
    return true;
  }

  function init() {
    // Caricamenti di fondo (retry/aggiornamenti): la strada resta il "live", il ciclocross si ricostruisce da lì
    const origLoadAll = window.loadAll;
    if (typeof origLoadAll === 'function' && !origLoadAll.__cx) {
      const w = async function () {
        const gd = await origLoadAll.apply(this, arguments);
        if (mode !== 'ciclocross' || !cxData) return gd;
        live = gd; return build(live);
      };
      w.__cx = true; window.loadAll = w;
    }

    // Funzioni dell'app che nel ciclocross devono dare risposte diverse
    window.__roadLoadRanking = window.loadRanking;
    const sw = (name, fn) => { const o = window[name]; if (typeof o === 'function' && !o.__cx) { const w = fn(o); w.__cx = true; window[name] = w; } };
    sw('championDisciplina', (o) => function (n) { return isCxGd() ? 'CICLOCROSS' : o.apply(this, arguments); });
    sw('collectChampions', (o) => function () {
      const out = o.apply(this, arguments);
      return isCxGd() ? out.filter(c => !(c.kind === 'it' && /societ/i.test(c.nome_gara || ''))) : out;   // niente "Campionato italiano di società" come titolo
    });
    sw('loadRanking', (o) => async function (code) { return isCxGd() ? (cxRank.ath[code] || []).map(x => ({ ...x })) : o.apply(this, arguments); });
    sw('loadTeamRanking', (o) => async function (code) { return isCxGd() ? (cxRank.team[code] || []).map(x => ({ ...x })) : o.apply(this, arguments); });
    // Albo e statistiche del ciclocross partono da quest'anno: niente storico della strada
    sw('loadJson', (o) => function (path) {
      if (isCxGd() && /^data\/(almanacco|carriere|ciclismo-storico|albo|titoli_stagioni|seasons\/\d)/.test(String(path))) return Promise.reject(new Error('non disponibile per il ciclocross'));
      return o.apply(this, arguments);
    });
    // Albo d'oro: il podio della stagione ciclocross scelta, nessuno storico
    sw('_alboDoroRows', (o) => async function (code, isTeam) {
      if (!isCxGd()) return o.apply(this, arguments);
      return (await storia()).map(s => ({ year: s.label, isCur: !!(cxIdx && s.key === cxIdx.current), podium: ((isTeam ? s.rank.team : s.rank.ath)[code] || []).slice(0, 3).map(x => ({ ...x })) })).filter(r => r.podium.length);
    });
    // le funzioni "per stagione" dell'app (albo d'oro della gara, confronto con l'anno prima) leggono le stagioni del ciclocross
    sw('_availableSeasonYears', (o) => function () { return isCxGd() ? (_storia ? _storia.map(s => s.label) : (cxData ? [label(cxData.key)] : [])) : o.apply(this, arguments); });
    sw('loadSeasonResults', (o) => async function (y) { if (!isCxGd()) return o.apply(this, arguments); await storia(); const s = stagioneDi(y); return s ? s.gd.resultsRaw : []; });
    sw('loadSeasonAthletes', (o) => async function (y) { if (!isCxGd()) return o.apply(this, arguments); await storia(); const s = stagioneDi(y); return s ? s.gd.athletes : {}; });
    sw('loadSeasonTeams', (o) => async function (y) { if (!isCxGd()) return o.apply(this, arguments); await storia(); const s = stagioneDi(y); return s ? s.gd.teams : {}; });
    // campioni italiani e regionali: quando non si chiede un anno preciso, quelli di tutte le stagioni
    const oCC = window.collectChampions;
    if (typeof oCC === 'function' && !oCC.__cxs) {
      const w = function (q) {
        const out = oCC.apply(this, arguments);
        if (!isCxGd() || (q && q.year) || !_storia) return out;
        const inStagione = (c) => { const k = seasonOfGara(c.gara_id); if (k) c.anno = label(k); return c; };
        out.forEach(inStagione);
        const visti = new Set(out.map(c => c.gara_id + '|' + c.atleta_id)), prima = globalData;
        try {
          for (const s of _storia) {
            if (cxData && s.key === cxData.key) continue;
            globalData = s.gd;
            for (const c of oCC.apply(this, arguments).map(inStagione)) { const k = c.gara_id + '|' + c.atleta_id; if (!visti.has(k)) { visti.add(k); out.push(c); } }
          }
        } finally { globalData = prima; }
        return out;
      };
      w.__cxs = true; window.collectChampions = w;
    }
    // Gare professionistiche (PCS, solo strada): nel ciclocross non ci sono
    if (window.ProRaces && typeof window.ProRaces.events === 'function' && !window.ProRaces.events.__cx) {
      const oe = window.ProRaces.events;
      window.ProRaces.events = function () { return isCxGd() ? Promise.resolve([]) : oe.apply(this, arguments); };
      window.ProRaces.events.__cx = true;
    }
    sw('_alboIndex', (o) => function () { return isCxGd() ? Promise.resolve(null) : o.apply(this, arguments); });
    document.addEventListener('click', onLinkClick, true);
    // true/false: l'atleta ha (o no) risultati nell'altra specialità; null: non si sa ancora (dati in caricamento)
    const hasIn = (kind, id, forMode) => {
      if (forMode === 'ciclocross') { if (cxEver && cxEver.has(id)) return true; if (mode === 'ciclocross') return !!(globalData.athletes && globalData.athletes[id] && (globalData.athletes[id].risultati || []).length); return cxAth ? cxAth.has(id) : null; }
      if (roadNone.has(id)) return false;
      if (mode === 'strada') return !!(globalData && globalData.athletes && globalData.athletes[id]);
      return !!(live && live.athletes && live.athletes[id]);
    };
    // Riga "STAGIONE" di atleta/team: nel ciclocross ci sono le stagioni del ciclocross (gli anni della strada non c'entrano)
    const oYR = window.profileYearRow;
    if (typeof oYR === 'function' && !oYR.__cx) {
      const w = function (kind, id) {
        if (!isCxGd()) return oYR.apply(this, arguments);
        const sel = cxData && cxData.key;
        const pills = seasons().map(k => { const on = k === sel; return `<button type="button" class="year-pill" data-year="${E(label(k))}" onclick="window.CX.setSeason('${E(k)}')" aria-pressed="${on}" style="padding:5px 13px;border-radius:14px;border:1px solid var(--border-subtle);cursor:${on ? 'default' : 'pointer'};font-size:.82rem;font-weight:700;background:${on ? 'var(--accent,#e8001d)' : 'var(--bg-elevated)'};color:${on ? '#fff' : 'var(--text-secondary)'}">${E(label(k))}</button>`; }).join('');
        return `<div class="profile-year-row" id="profile-year-row" data-kind="${E(kind)}" data-id="${E(id)}" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:14px 0 2px"><span style="font-size:.72rem;color:var(--text-muted);font-weight:700;letter-spacing:.04em;margin-right:4px">STAGIONE</span>${pills}</div>`;
      };
      w.__cx = true; window.profileYearRow = w;
    }
    const hasInT = (id, forMode) => {
      if (forMode === 'ciclocross') { if (mode === 'ciclocross') return !!(globalData.teams && globalData.teams[id] && (globalData.teams[id].risultati || []).length); return cxTeams ? cxTeams.has(id) : null; }
      if (mode === 'strada') return !!(globalData && globalData.teams && globalData.teams[id]);
      return !!(live && live.teams && live.teams[id]);
    };
    // dopo una modifica ai campioni regionali: si rifanno punti e classifiche del ciclocross
    const rebuild = () => {
      if (!cxData) return;
      _storia = null; storia().catch(() => {});
      if (mode === 'ciclocross') globalData = build(live); else if (cxGd) cxGd = build(globalData);
      syncGlobals();
    };
    // i selettori "Stagione" di Classifica e Risultati nel ciclocross elencano le stagioni del ciclocross
    sw('seasonSelectHtml', (o) => function (id) { return isCxGd() && cxData ? seasonSelect(id) : o.apply(this, arguments); });
    window.CX = { rebuild, aggiornaManuale, people, storia, stagioni: () => _storia || [], anno: () => (cxData ? annoDi(cxData.key) : ''), setSeason: setCxSeason, label: () => (isCxGd() && cxData ? label(cxData.key) : ''), seasonSelect: (id) => (isCxGd() && cxData ? seasonSelect(id) : ''), season: () => (cxData && String(cxData.key).replace('-', '/')) || '', otherGd: () => (mode === 'strada' ? cxGd : live), atletiStrada: () => (mode === 'ciclocross' && live && live.athletes) || null, hasCx: (id) => hasIn('atleta', id, 'ciclocross'), hasRoad: (id) => hasIn('atleta', id, 'strada'), hasCxTeam: (id) => hasInT(id, 'ciclocross'), hasRoadTeam: (id) => hasInT(id, 'strada') };
    const oRT = window.renderTeam;
    if (typeof oRT === 'function' && !oRT.__cxpre) {
      const preT = async function (id) {
        if (await openIfCxOnly('team', id)) return;
        if (mode === 'ciclocross' && cxTeams && !cxTeams.has(id) && live && live.teams && live.teams[id]) { await setMode('strada'); return; }
        return oRT.apply(this, arguments);
      };
      preT.__cxpre = true; window.renderTeam = preT;
    }
    // Scheda atleta aperta in ciclocross per chi non ha mai fatto ciclocross: si torna alla strada (non esistono gare da mostrare)
    const oRG = window.renderGara;
    if (typeof oRG === 'function' && !oRG.__cxpre) {
      const preG = async function (id) {
        if (await openIfCxOnly('gara', id)) return;   // setMode ridisegna la pagina
        if (mode === 'ciclocross' && !hasRace(globalData, id)) {
          const k = seasonOfGara(id);
          if (k && k !== cxData.key && seasons().includes(k)) try { await useSeason(k); } catch (e) { console.warn('[ciclocross]', e); }
        }
        return oRG.apply(this, arguments);
      };
      preG.__cxpre = true; window.renderGara = preG;
    }
    const oRA = window.renderAtleta;
    if (typeof oRA === 'function' && !oRA.__cxpre) {
      const pre = async function (id) {
        if (await openIfCxOnly('atleta', id)) return;
        if (mode === 'ciclocross' && cxAth && !cxAth.has(id) && !(await toSeasonOf(id)) && live && live.athletes && live.athletes[id]) { await setMode('strada'); return; }
        return oRA.apply(this, arguments);
      };
      pre.__cxpre = true; window.renderAtleta = pre;
    }
    // "9 gare a punti nel 2026" nel ciclocross diventa "... nel 2025/26"
    const etichettaPillole = () => { if (isCxGd() && cxData) document.querySelectorAll('.ath-pill--green').forEach(el => { el.textContent = el.textContent.replace(/nel [0-9]{4}$/, 'nel ' + label(cxData.key)); }); };
    wrap('renderAtleta', async (id) => {
      if (isCxGd() && cxData) {   // etichette di stagione: nel ciclocross e' 2026/27, non 2026
        const sn = String(cxData.key).replace('-', '/');
        for (const el of [document.getElementById('atleta-results-title'), document.getElementById('atleta-stats-italia-label')]) {
          if (el) el.textContent = el.textContent.replace(/(\d{4})(?!\/)/, sn);
        }
      }
      etichettaPillole();
      if (mode === 'strada' && !(await ensureIds())) return;
      if (!otherHas('atleta', id)) return;
      const t = document.getElementById('atleta-results-title');
      placePicker(t && t.closest('.section-header'));
      placeStrip('atleta', id, document.querySelector('.athlete-header'));
    });
    wrap('renderTeam', async (tid) => {
      etichettaPillole();
      if (mode === 'strada' && !(await ensureIds())) return;
      if (mode === 'strada') { autoTeam(tid); }
      if (!otherHas('team', tid)) return;
      const h = [...document.querySelectorAll('#app .section-header')].find(x => /RISULTATI TEAM/i.test(x.textContent));
      placePicker(h);
      placeStrip('team', tid, document.querySelector('.team-header'));
    });
    // Anno della strada cliccato mentre si è nel ciclocross: riporta alla strada (il selettore di specialità resta sopra i risultati)
    for (const fn of ['setAtletaYear', 'setTeamYear']) {
      const o = window[fn];
      if (typeof o === 'function' && !o.__cx) {
        const w = async function () { const a = arguments, self = this; if (mode === 'ciclocross') await setMode('strada'); return o.apply(self, a); };
        w.__cx = true; window[fn] = w;
      }
    }
    // Link diretto #/ciclocross → entra nella specialità e apre la classifica
    window.cxRenderClassifica = () => { if (!isAdmin()) return undefined; setMode('ciclocross', { go: '/classifica' }); return Promise.resolve(); };

    // Il cambio stagione della strada non vale nel ciclocross, che ha il suo selettore
    const origSetSeason = window.setSeason;
    if (typeof origSetSeason === 'function' && !origSetSeason.__cx) {
      const s = function () { if (mode === 'ciclocross') { if (typeof showToast === 'function') showToast('Nel ciclocross scegli la stagione dal menu della pagina', 'info'); return; } return origSetSeason.apply(this, arguments); };
      s.__cx = true; window.setSeason = s;
    }
    const st = document.createElement('style');
    st.textContent = 'body.disc-cx .season-bar{display:none!important}';
    document.head.appendChild(st);

    let _t = null;
    new MutationObserver(() => { if (_t) return; _t = setTimeout(() => { _t = null; addSegs(); leaveAutoCx(); }, 60); }).observe(document.body, { childList: true, subtree: true });
    document.addEventListener('ics-career', onCareer);
    // la prima pagina puo' essere gia' stata disegnata prima di questo script
    const t1 = setInterval(() => { if (typeof globalData === 'undefined' || !globalData) return; clearInterval(t1); apriLink(); for (const k of ['gara', 'atleta', 'team']) openIfCxOnly(k, curId(k)); autoTeam(curId('team')); }, 400);
    setTimeout(() => clearInterval(t1), 60000);

    // dati del ciclocross preparati in sottofondo, ma solo dopo che la prima pagina e comparsa (05/12/2026): prima partivano
    // 3,5 s dopo i dati della strada e su telefono rubavano tempo alla home ancora in calcolo
    if (isAdmin()) {
      const visibile = () => typeof globalData !== 'undefined' && globalData && !document.documentElement.classList.contains('ics-attesa-pagina') && !document.documentElement.classList.contains('n-cambio') && !document.getElementById('n-copia-home');   // e la home vera ha sostituito la copia
      const t0 = setInterval(() => { if (!visibile()) return; clearInterval(t0); (window.requestIdleCallback || (f => setTimeout(f, 1500)))(() => { if (mode === 'strada') ensureIds(); }, { timeout: 4000 }); }, 300);
      setTimeout(() => { clearInterval(t0); if (mode === 'strada' && typeof globalData !== 'undefined' && globalData) ensureIds(); }, 60000);
    }
    // Ripristina la specialità scelta (dopo che l'app ha caricato i dati)
    let saved = 'strada'; try { localStorage.removeItem(MODE_KEY); } catch (e) {}   // all'apertura: sempre strada (la specialita' non viene ricordata)
    if (saved === 'ciclocross' && isAdmin()) {
      const t = setInterval(() => { if (typeof globalData !== 'undefined' && globalData) { clearInterval(t); setMode('ciclocross').then(() => { /* la pagina Statistiche può essere già in caricamento con i dati della strada: la si ridisegna */ if (/^\/(statistiche|record)/.test(location.pathname + location.hash.replace(/^#/, ''))) setTimeout(() => { if (mode === 'ciclocross') route(); }, 2500); }); } }, 250);
      setTimeout(() => clearInterval(t), 60000);
    }
  }
  init();
})();
