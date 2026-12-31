/* ICS - i dati della scheda atleta calcolati dal sito (anteprima locale). E la stessa elaborazione di redesign-atleta/genera.py
   (prova approvata) e di scheda.py, partendo da cio che il sito ha gia in memoria e dai suoi indirizzi pubblici. Sola lettura. */
(function () {
  'use strict';
  const CATEGORIE = { ELI: 'Elite-U23', JUN: 'Juniores', AL: 'Allievi', ES1: 'Esordienti', ES2: 'Esordienti' };
  const PUNTI = { 1: 15, 2: 12, 3: 10, 4: 8, 5: 6, 6: 5, 7: 4, 8: 3, 9: 2, 10: 1 };
  const MULT = { regionale: 1, nazionale: 2, internazionale: 3 };
  const MESI = 'gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre'.split(' ');
  const DA_ARCHIVIO = { ESORDIENTI1: 'ES1_M', ESORDIENTI2: 'ES2_M', ALLIEVI: 'AL_M', JUNIORES: 'JUN_M', ELITE_UNDER23: 'ELI_M', DONNE_ESORDIENTI: 'ES1_F', DONNE_ALLIEVE: 'AL_F', DONNE_JUNIORES: 'JUN_F' };
  const CAT_STORICO = { ELITE_UNDER23: 'Elite-U23', JUNIORES: 'Juniores', ALLIEVI: 'Allievi', ESORDIENTI1: 'Esordienti', ESORDIENTI2: 'Esordienti', DONNE_JUNIORES: 'Juniores', DONNE_ALLIEVE: 'Allieve', DONNE_ESORDIENTI: 'Esordienti' };

  const memo = new Map();
  const una = (chiave, fn) => { if (!memo.has(chiave)) { const p = fn(); memo.set(chiave, p); p.catch(() => memo.delete(chiave)); } return memo.get(chiave); };
  // file dei dati: letti qui, senza passare dalla memoria del sito (che in ciclocross li rifiuta e ricorda il vuoto)
  const file = p => una(p, async () => { const r = await fetch('/' + p); if (r.status === 404) return null; if (!r.ok) throw new Error(p + ' ' + r.status); return r.json(); });
  const api = p => una('api:' + p, async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try { return await apiCall('/' + p, { signal: controller.signal }); }
    finally { clearTimeout(timer); }
  });
  const prova = (p, vuoto) => p.catch(() => vuoto);
  const slug = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const eur = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const inverso = campo => (x, y) => eur(campo(y), campo(x));
  const cat = id => (String(id || '').match(/_((?:ELI|JUN|AL|ES1|ES2)_[MF])$/) || [])[1] || '';
  const num = v => Number(v) || 0;
  const valida = c => (/^(ELI|JUN|AL|ES1|ES2)_[MF]$/.test(String(c || '')) ? c : '');

  // ---------- la stagione in corso su strada, anche se il sito in quel momento mostra il ciclocross
  function strada() {
    const cx = !!(globalData && globalData.meta && globalData.meta.disciplina === 'ciclocross');
    const G = cx && window.CX ? window.CX.otherGd() : globalData;
    // La classifica e sempre quella della strada, anche se nel frattempo il sito passa al ciclocross
    // (un atleta solo del ciclocross apre il ciclocross da se mentre la scheda si sta caricando):
    // la funzione del sito in quel momento darebbe la classifica del ciclocross, o filtrerebbe con i dati sbagliati.
    const classifica = async c => {
      const fn = window.__roadLoadRanking || loadRanking;
      if (globalData === G) { const r = await fn(c); if (globalData === G) return r; }
      await fn(c).catch(() => {});   // corregge in memoria il file della classifica (esclusioni, risultati a mano)
      const dati = (await loadJson(`${activeSeason ? `data/seasons/${activeSeason}/rankings` : 'data/rankings'}/${c}.json`)) || [];
      const delta = G._deltaTipoGara?.get(c)?.atleta_id;
      let out = delta?.size ? dati.map(x => ({ ...x, punti: (x.punti || 0) + (delta.get(x.atleta_id) || 0) })).sort((a, b) => b.punti - a.punti).map((x, n) => ({ ...x, pos: n + 1 })) : dati.map(x => ({ ...x }));
      const donne = G._femaleIds;
      if (donne) out = out.filter(a => (c.endsWith('_F') ? donne.has(a.atleta_id) : !donne.has(a.atleta_id)));
      return out;
    };
    return conGare(G, classifica);
  }
  function conGare(G, classifica) {
    const gare = {};
    for (const r of G.resultsRaw) {
      const g = gare[r.gara_id] || (gare[r.gara_id] = {});
      for (const k of ['km', 'media', 'moltiplicatore', 'tipo']) if (r[k] && !g[k]) g[k] = r[k];
    }
    const cal = {}; for (const g of G.calendar || []) cal[g.id] = g;
    return { G, classifica, gare, cal, raw: G.resultsRaw.filter(r => r.tipo !== 'pista') };
  }

  // stagioni su strada concluse con i dati del sito (dal 2026): stanno in data/seasons, non nell'archivio di ciclismo.info
  const datiDi = new WeakMap();   // stagione conclusa dell'atleta -> dati di quell'anno, per i grafici
  async function stagioniChiuse(S) {
    await loadSeasonsIndex();
    const inVista = S.G.resultsRaw.reduce((m, r) => (String(r.data || '') > m ? String(r.data) : m), '').slice(0, 4);
    return _availableSeasonYears().filter(y => y < inVista);
  }
  async function stagioneChiusa(i, anno) {
    const G = (await _preparaStagione(Number(anno))).gd, a = G.athletes[i];
    if (!(a?.risultati || []).some(r => r.tipo !== 'pista')) return null;
    const S = conGare(G), righe = x => (G.athletes[x]?.risultati || []).filter(r => r.tipo !== 'pista').map(r => rigaStrada(S, r));
    const codice = valida((_homePerAnno[anno] || {})[i]) || valida(getRankingFileCode(a.categoria)) || '';
    const lista = codice ? await prova(classificaDiStagione(anno, codice), []) : [];
    const ris = righe(i).sort(inverso(x => x[0]));
    const s = blocco(i, lista, righe) || { team: '', team_id: '', pos: 0, punti: ris.reduce((t, r) => t + r[3], 0), vicini: [], ris };
    if (a.team_attuale) { s.team = a.team_attuale; s.team_id = a.team_id || slug(a.team_attuale); }
    Object.assign(s, { codice, categoria: CATEGORIE[codice.split('_')[0]] || '', finale: true, extra: await altreGare(S, i, anno, s.ris).catch(() => []) });
    datiDi.set(s, S);
    return s;
  }

  // riga risultato: [data, gara, posizione, punti, moltiplicatore, tipo, km, media, id gara, regione, più primi nella categoria?]
  function dettagli(S, id) {
    const g = { ...(S.cal[String(id || '').replace(/_(ELI|JUN|AL|ES1|ES2)_[MF]$/, '')] || {}), ...(S.gare[id] || {}) };
    return [num(g.moltiplicatore), g.tipo || '', String(g.km || ''), String(g.media || '')];
  }
  function rigaStrada(S, x) {
    const [m, t, km, media] = dettagli(S, x.gara_id);
    return [x.data || '', x.nome_gara || '', num(x.posizione), num(x.punti_effettivi), num(x.moltiplicatore || m), x.tipo || t, String(x.km || km), String(x.media || media), x.gara_id, x.regione || ''];
  }

  // ---------- ciclocross: i risultati, i punti e le classifiche sono quelli del sito (Esordienti nella propria categoria,
  // 1° e 2° anno insieme, staffette), cosi la scheda dice gli stessi numeri delle classifiche
  async function crossDelSito() {
    await window.CX.people();   // carica l'elenco delle stagioni prima di chiedere lo storico
    const out = {};
    for (const s of await window.CX.storia()) {
      const per = new Map(), nomi = {}, club = {};
      const primi = new Map();
      for (const r of s.gd.resultsRaw) if (num(r.posizione) === 1) primi.set(r.gara_id, (primi.get(r.gara_id) || 0) + 1);
      for (const r of s.gd.resultsRaw) {
        const c = cat(r.gara_id), i = r.atleta_id;
        if (!c || !i) continue;
        const k = c + '|' + i;
        if (!per.has(k)) per.set(k, { cat: c, id: i, righe: [] });
        per.get(k).righe.push([r.data, r.nome_gara, num(r.posizione), num(r.punti_effettivi), num(r.moltiplicatore), r.tipo || '', '', '', r.gara_id, r.regione || '', primi.get(r.gara_id) > 1]);
        nomi[i] = `${r.cognome || ''} ${r.nome || ''}`.trim(); club[i] = r.team || '';
      }
      out[s.key] = { per, nomi, club, voci: [...per.values()], rank: s.rank };
    }
    if (!Object.keys(out).length) throw new Error('ciclocross non disponibile');
    return out;
  }
  const cross = () => una('cx', async () => {
    if (window.CX?.storia) { try { return await crossDelSito(); } catch (e) { console.warn('[atleta] ciclocross del sito', e); } }
    const manca = () => { setTimeout(() => memo.delete('cx'), 0); return null; };   // si riprova alla prossima apertura
    const indice = await file('data/ciclocross/index.json').catch(manca);
    const out = {};
    for (const chiave of (indice && indice.seasons) || []) {
      const [calendario, risultati] = await Promise.all([file(`data/ciclocross/${chiave}/calendar.json`), file(`data/ciclocross/${chiave}/results.json`)].map(p => p.catch(manca)));
      const cal = {}; for (const g of calendario || []) cal[g.fci_id] = g;
      const per = new Map(), nomi = {}, club = {};
      for (const r of risultati || []) {
        const g = cal[r.gara], pos = /^\d+$/.test(String(r.pos)) ? +r.pos : 0;
        if (!g || pos < 1) continue;
        const tipo = String(g.geo || 'Regionale').toLowerCase();
        const m = Math.max(MULT[tipo] || 1, g.nome.toLowerCase().includes('campionato regionale') ? 2 : 1);
        const k = r.cat + '|' + r.atleta_id;
        if (!per.has(k)) per.set(k, { cat: r.cat, id: r.atleta_id, righe: [] });
        per.get(k).righe.push([g.data, g.nome, pos, (PUNTI[pos] || 0) * m, m, tipo, '', '', `CX_${r.gara}_${r.cat}`, g.regione || '']);
        nomi[r.atleta_id] = r.nome; club[r.atleta_id] = r.club;
      }
      out[chiave] = { per, nomi, club, voci: [...per.values()] };
    }
    return out;
  });
  function classificaCross(S, st, c) {
    const delSito = st.rank?.ath?.[c];
    if (delSito) return delSito.map(x => ({ ...x }));
    const v = st.voci.filter(x => x.cat === c).map(x => {
      const a = S.G.athletes[x.id], nome = String(st.nomi[x.id] || ''), k = nome.indexOf(' ');
      return { atleta_id: x.id, cognome: a ? a.cognome : (k < 0 ? nome : nome.slice(0, k)), nome: a ? a.nome : (k < 0 ? '' : nome.slice(k + 1)), team_nome: st.club[x.id],
        punti: x.righe.reduce((s, r) => s + r[3], 0), ordine: [1, 2, 3].map(p => x.righe.filter(r => r[2] === p).length) };
    });
    v.sort((x, y) => y.punti - x.punti || y.ordine[0] - x.ordine[0] || y.ordine[1] - x.ordine[1] || y.ordine[2] - x.ordine[2]);
    v.forEach((x, n) => { x.pos = n + 1; });
    return v;
  }

  // posizione, vicini di classifica e rivale (chi sta davanti; per il primo, il secondo)
  function blocco(i, classifica, righe) {
    const n = classifica.findIndex(r => r.atleta_id === i);
    if (n < 0) return null;
    const r = classifica[n];
    const campi = x => ({ atleta_id: x.atleta_id, pos: num(x.pos), cognome: x.cognome || '', nome: x.nome || '', team_nome: x.team_nome || '', punti: num(x.punti) });
    const da = Math.max(0, Math.min(n - 2, classifica.length - 5));
    const q = classifica[n ? n - 1 : Math.min(1, classifica.length - 1)];
    const ordina = x => righe(x).slice().sort(inverso(y => y[0]));
    return { team: r.team_nome || '', team_id: r.team_id || slug(r.team_nome), pos: num(r.pos), punti: num(r.punti),
      davanti: n ? classifica[n - 1].punti : null, secondo: classifica.length > 1 ? classifica[1].punti : 0,
      vicini: classifica.slice(da, da + 5).map(campi), ris: ordina(i), rivale: { ...campi(q), ris: ordina(q.atleta_id) } };
  }

  // ---------- ProCyclingStats e archivio ciclismo.info
  const SECONDARIE = /(points|mountains?|youth|kom|teams?|sprint)\s+classification/i;
  const ORDINALI = 'PRIMA|SECONDA|TERZA|QUARTA|QUINTA|SESTA|SETTIMA|OTTAVA|NONA|DECIMA';
  const PROVVISORIA = /^General classification\s*[—-]\s*(?=Stage|Prologue)/i;
  const pcsGrezzi = i => prova(api('pcs-results/atleta/' + encodeURIComponent(i)), []).then(v => (Array.isArray(v) ? v : []));
  // le righe «General classification — Stage N» sono in realta le tappe: il nome della corsa si recupera dalle righe sorelle
  async function pcs(i) {
    const righe = (await pcsGrezzi(i)).map(p => ({ ...p, data: p.data || '', posizione: num(p.posizione) }));
    const radice = p => String(p.pcs_race_slug || '').replace(/-(stage-\w+|prologue|gc|points|kom|youth)$/, '');
    const nomi = {};
    for (const p of righe) {
      const n = p.gara_name || '';
      if (radice(p) && !PROVVISORIA.test(n)) { const k = radice(p) + '|' + p.data.slice(0, 4); if (!(k in nomi)) nomi[k] = n.split(' — ')[0].split('  ')[0].trim(); }
    }
    for (const p of righe) {
      const n = p.gara_name || '';
      if (PROVVISORIA.test(n)) {
        const base = nomi[radice(p) + '|' + p.data.slice(0, 4)] || radice(p).replace(/\d+$/, '').replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        p.gara_name = `${base} — ${n.replace(PROVVISORIA, '')}`;
      } else if (n.includes(' — ')) {
        const k = n.indexOf(' — ');
        p.gara_name = `${n.slice(0, k).split('  ')[0].trim()} — ${n.slice(k + 3)}`;
      }
    }
    return righe;
  }
  // parole che identificano la corsa a tappe e se e la classifica generale
  function corsa(nome) {
    const n = String(nome || '').replace(/\([^)]*\)/g, ' ');
    const m = n.trim().match(/^(.*?)\s+[—–]\s+((?:Stage|Tappa|Prologue)\b.*|Classifica Generale)$/i)
      || n.replace(/\s+/g, ' ').trim().match(new RegExp(`^(.*?)\\s+((?:(?:${ORDINALI})|\\d+\\s*[ªA°]?)\\s+TAPPA(?:\\s+.*)?|CLASSIFICA GENERALE|PROLOGO)$`, 'i'));
    if (!m) return null;
    const fuori = new Set(['DI', 'DEL', 'DELLA', 'DELL', 'DEI', 'D', 'IL', 'LA', 'DE', 'REGIONE', 'JUNIORES', 'INTERNAZIONALE']);
    return [new Set((m[1].toUpperCase().match(/[A-Z]+/g) || []).filter(w => !fuori.has(w))), /classifica generale/i.test(m[2])];
  }
  const dentro = (a, b) => [...a].every(x => b.has(x));
  function doppione(d, nome, gia) {   // stessa tappa gia presente da un'altra fonte nello stesso giorno
    const c = corsa(nome);
    if (!c) return false;
    return gia.some(x => { const k = x[0] === d ? corsa(x[1]) : null; return k && k[1] === c[1] && (dentro(k[0], c[0]) || dentro(c[0], k[0])); });
  }
  async function altreGare(S, i, anno, presenti) {   // oltre alle gare a punti: gli altri piazzamenti
    const out = [], visti = new Set();
    for (const x of presenti) { visti.add(x[0] + '|' + x[2]); visti.add(x[8]); }
    for (const p of (await pcs(i)).sort((a, b) => (a.sito ? 0 : 1) - (b.sito ? 0 : 1))) {
      const d = p.data || '', gid = p.gara_id || '', pos = p.posizione;
      if (!d.startsWith(anno) || visti.has(gid) || visti.has(d + '|' + pos) || SECONDARIE.test(p.gara_name || '')) continue;
      if (!p.sito && doppione(d, p.gara_name, presenti)) continue;
      visti.add(d + '|' + pos);
      const [m, tipo, km, media] = gid ? dettagli(S, gid) : [0, '', '', ''];
      out.push([d, p.gara_name || '', pos || 0, 0, m, tipo, km, media, gid || `EXT_${d}_${pos}`, '']);
    }
    return out;
  }

  const carriere = () => prova(file('data/carriere.json'), null).then(v => v || { a: {}, teams: [], cats: [] });
  const ciclismo = i => prova(api('ciclismo-results/atleta/' + encodeURIComponent(i)), {}).then(v => v || {});
  const idArchivio = r => { const m = String(r.gara_ciclismo_url || '').match(/_(\d+)_\d{4}_\d{2}_\d{2}_/); return m ? 'CIC_' + m[1] : ''; };
  const righeCiclismo = async (i, anno) => ((await ciclismo(i)).risultati || []).filter(r => String(r.stagione) === anno && r.data)
    .map(r => [r.data, r.nome_gara || '', num(r.posizione), null, 0, '', String(r.km || ''), '', idArchivio(r) || `${r.data}|${slug(r.nome_gara)}`, r.regione || '']).sort(inverso(x => x[0]));
  async function nellaClassifica(i, anno) {
    const v = ((await carriere()).a[i]?.s || []).filter(x => String(x[0]) === anno && x[2]);
    return v.length ? v.reduce((m, x) => (x[3] > m[3] ? x : m)) : null;
  }
  async function classificaStorica(i, anno) {
    const mio = await nellaClassifica(i, anno);
    if (!mio) return {};
    const C = await carriere(), c = mio[1], tutti = [];
    for (const k in C.a) for (const x of C.a[k].s) if (String(x[0]) === anno && x[1] === c && x[2]) tutti.push({ atleta_id: k, pos: x[2], cognome: C.a[k].n, nome: '', team_nome: C.teams[x[4]], punti: x[3], vals: [x[5], x[6], x[3]] });
    tutti.sort((a, b) => a.pos - b.pos || b.punti - a.punti);
    const n = tutti.findIndex(x => x.atleta_id === i), da = Math.max(0, Math.min(n - 2, tutti.length - 5)), q = tutti[n ? n - 1 : Math.min(1, tutti.length - 1)];
    return { pos: mio[2], punti: mio[3], vals: [mio[5], mio[6], mio[3]], categoria: CAT_STORICO[C.cats[c]] || '', davanti: n ? tutti[n - 1].punti : null,
      secondo: tutti.length > 1 ? tutti[1].punti : 0, vicini: tutti.slice(da, da + 5), rivale: { ...q, ris: [] } };
  }
  const piuComune = (l, k) => { const n = new Map(); for (const r of l) if (r[k]) n.set(r[k], (n.get(r[k]) || 0) + 1); return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] || ''; };
  async function anniPassati(S, i, corrente) {   // stagioni precedenti: ciclismo.info e ProCyclingStats, classifica finale dall'archivio
    const [p, info, C] = await Promise.all([pcs(i), ciclismo(i), carriere()]);
    const anni = new Set([...(info.risultati || []).map(r => String(r.stagione)), ...p.filter(x => x.data).map(x => String(x.season || x.data.slice(0, 4))), ...((C.a[i]?.s || []).map(x => String(x[0])))]);
    const chiuse = await stagioniChiuse(S);
    for (const y of chiuse) anni.add(y);
    const out = new Map();
    const voci = await Promise.all([...anni].filter(a => /^\d{4}$/.test(a) && a < corrente).sort().reverse().map(async anno => {
      const nostra = chiuse.includes(anno) ? await stagioneChiusa(i, anno).catch(e => { console.warn('[atleta] stagione', anno, e); return null; }) : null;
      if (nostra) return [anno, nostra];
      const righe = await righeCiclismo(i, anno), visti = new Set(righe.map(x => x[0] + '|' + x[2])), dalSito = righe.slice();
      p.forEach((x, n) => {
        const d = x.data || '', pos = x.posizione || 0;
        if (d.startsWith(anno) && !visti.has(d + '|' + pos) && !SECONDARIE.test(x.gara_name || '') && !doppione(d, x.gara_name, dalSito)) {
          visti.add(d + '|' + pos); righe.push([d, x.gara_name || '', pos, null, 0, '', '', '', `PCS_${d}_${n}`, '']);
        }
      });
      if (!righe.length) return null;
      const mie = (info.risultati || []).filter(r => String(r.stagione) === anno);
      const voce = { storico: true, team: piuComune(mie, 'team'), categoria: CAT_STORICO[piuComune(mie, 'categoria')] || '', ris: righe.sort(inverso(x => x[0])), extra: [] };
      Object.assign(voce, await classificaStorica(i, anno));
      voce.team_id = slug(voce.team);
      return [anno, voce];
    }));
    for (const v of voci) if (v) out.set(v[0], v[1]);
    return out;
  }

  // ---------- chi e l'atleta: stagione in corso, elenchi aggiunti, archivio, ciclocross
  async function persona(S, i) {
    const a = S.G.athletes[i];
    if (a) return a;
    for (const y of await stagioniChiuse(S)) {   // non ha ancora corso quest'anno: la persona e quella dell'ultima stagione disputata
      const x = (await loadSeasonAthletes(y))[i];
      if ((x?.risultati || []).length) return { ...x, punti_totali: 0, risultati: [] };
    }
    let scheda = null;
    try { scheda = await api('pcs-athlete/' + encodeURIComponent(i)); } catch (_) { /* non e un profilo ProCyclingStats */ }
    if (scheda && !scheda.atleta_id) scheda = null;
    const [C, CX] = await Promise.all([carriere(), cross()]);
    const vecchio = C.a[i];
    let inCross = null;
    for (const k of Object.keys(CX).sort()) { const v = CX[k].voci.find(x => x.id === i); if (v) inCross = { categoria: v.cat, nome: CX[k].nomi[i], team: CX[k].club[i] }; }
    if (!scheda && !vecchio && !inCross) return null;
    const ultimo = vecchio?.s?.length ? vecchio.s.reduce((m, x) => (x[0] > m[0] ? x : m)) : null;
    let cognome = scheda?.cognome, nome = scheda?.nome;
    if (!cognome) { const n = vecchio?.n || inCross?.nome || i.replace(/_/g, ' '), k = n.indexOf(' '); cognome = k < 0 ? n : n.slice(0, k); nome = k < 0 ? '' : n.slice(k + 1); }
    const categoria = valida(scheda?.categoria) || (ultimo && DA_ARCHIVIO[C.cats[ultimo[1]]]) || valida(inCross?.categoria) || '';
    const squadra = scheda?.team_nome || inCross?.team || (ultimo ? C.teams[ultimo[4]] : '') || '';
    return { atleta_id: i, cognome: String(cognome || '').toUpperCase(), nome: String(nome || '').toUpperCase(), categoria, genere: categoria ? categoria.slice(-1) : scheda?.genere || 'M',
      team_attuale: squadra === 'SCONOSCIUTO' ? '' : squadra, risultati: [] };
  }

  // ---------- titoli e medaglie: stesse fonti e criteri di titoli.js
  function provaDi(nome, prova_ = '') {
    if (['CRONOMETRO', 'CRONOSCALATA', 'CICLOCROSS'].includes(prova_)) return prova_;
    const n = String(nome || '').toUpperCase();
    return /CRONOSCALATA/.test(n) ? 'CRONOSCALATA' : /CRONOMETRO|\bITT\b|TIME TRIAL/.test(n) ? 'CRONOMETRO' : 'STRADA';
  }
  async function titoli(S, i, schede = []) {
    const out = [], nuovo = (anno, tipo, pos, prova_, gara, regione = '', medaglia = false) => out.push({ anno: String(anno), tipo, pos, prova: prova_, gara: gara || '', regione: regione || '', medaglia });
    const annoCorrente = S.raw.reduce((m, r) => (String(r.data || '').slice(0, 4) > m ? r.data.slice(0, 4) : m), '');
    const mondo = /CAMPIONAT\w*.*(EUROPE\w*|DEL MONDO|MONDIAL\w*)|(EUROPE\w*|MONDIAL\w*).*CAMPIONAT/;
    for (const r of S.raw) {
      if (r.atleta_id !== i) continue;
      const n = String(r.nome_gara || '').toUpperCase();
      if (r.posizione === 1 && /CAMPIONATO\s+ITALIANO/.test(n) && !/SOCIETA|SQUADRE|STAFFETTA/.test(n)) nuovo(r.data.slice(0, 4), 'it', 1, provaDi(n), r.nome_gara);
      if ([1, 2, 3].includes(r.posizione) && mondo.test(n) && !/SQUADRE|STAFFETTA/.test(n)) nuovo(r.data.slice(0, 4), n.includes('EUROPE') ? 'eu' : 'wc', r.posizione, provaDi(n), r.nome_gara, '', true);
    }
    const CX = await cross();
    for (const chiave in CX) for (const v of CX[chiave].voci) if (v.id === i) for (const y of v.righe) { const n = y[1].toUpperCase(); if (y[2] === 1 && n.includes('CAMPIONATO ITALIANO') && !n.includes('SOCIETA')) nuovo(chiave.replace('-', '/'), 'it', 1, 'CICLOCROSS', y[1]); }
    const [regionali, archivio, stagioni, medaglie, p] = await Promise.all([prova(api('regional-champions'), {}), ...['titoli_campione', 'titoli_stagioni', 'medaglie_internazionali'].map(n => prova(file(`data/${n}.json`), null)), pcsGrezzi(i)]);
    for (const t of regionali?.titles || []) if (t.atleta_id === i) nuovo(t.anno, 'reg', 1, t.disciplina || 'STRADA', String(t.gara_id || '').split('_20')[0].replace(/_/g, ' '), t.regione);
    for (const r of archivio?.t || []) if (r[4] === i) nuovo(r[0], r[1] ? 'it' : 'reg', r[9], r[10], r[8], r[3]);
    for (const r of stagioni?.t || []) if (r.aid === i && String(r.y) !== annoCorrente) nuovo(r.y, 'it', 1, r.prova, r.gara);
    for (const r of medaglie?.t || []) if (r[5] === i) nuovo(r[0], r[1] ? 'wc' : 'eu', r[4], provaDi(r[9], r[3]), r[9], '', true);
    // schede di altri siti (ciclocross): titoli italiani e medaglie di Europei e Mondiali; la stagione e quella della gara
    const CATEGORIA = { U23: 'Under 23', U19: 'Juniores', U17: 'Allievi', ELITE: 'Elite' };
    for (const x of schede) if ((x.disciplina || 'ciclocross') === 'ciclocross') for (const m of x.medaglie || []) {
      const anno = +m.anno, pos = +m.pos, tipo = { CN: 'it', CC: 'eu', CM: 'wc' }[m.tipo];
      if (!anno || !tipo || !(pos >= 1 && pos <= 3) || (tipo === 'it' && pos !== 1)) continue;
      const da = tipo === 'eu' ? anno : anno - 1;   // gli Europei sono in autunno, Italiani e Mondiali in inverno
      const nome = { it: 'Campionato Italiano', eu: 'Campionato Europeo', wc: 'Campionato del Mondo' }[tipo];
      const cat = CATEGORIA[String(m.cat || '').toUpperCase()] || m.cat || '';
      nuovo(`${da}/${String(da + 1).slice(-2)}`, tipo, pos, 'CICLOCROSS', [nome, cat, m.luogo].filter(Boolean).join(' · '), '', tipo !== 'it');
    }
    const chiave = t => [t.anno, t.tipo, t.prova, t.medaglia ? t.pos : 1].join('|');
    const gia = new Set(out.map(chiave));
    for (const x of p) {   // ProCyclingStats: solo cio che manca
      const n = x.gara_name || '', pos = x.posizione || 0, anno = String(x.data || x.season || '').slice(0, 4);
      if (!pos || pos > 3 || !anno || /TTT|team|relay|mixed|staffett/i.test(n)) continue;
      const tipo = n.includes('(NC)') && n.includes('Italy') ? (pos === 1 ? 'it' : null) : n.includes('(WC)') && n.includes('World Championships') ? 'wc' : n.includes('(CC)') && n.includes('Europe') ? 'eu' : null;
      if (!tipo) continue;
      const t = { anno, tipo, pos, prova: provaDi(n), gara: n.replace(/\s*\((NC|WC|CC)\)\s*$/, ''), regione: '', medaglia: tipo !== 'it' };
      if (!gia.has(chiave(t))) { gia.add(chiave(t)); out.push(t); }
    }
    const unici = new Map();
    for (const t of out) { const k = chiave(t) + (t.tipo === 'reg' ? '|' + t.regione : ''); if (!unici.has(k)) unici.set(k, t); }
    const ordine = { wc: 0, eu: 1, it: 2, reg: 3 };
    return [...unici.values()].sort((a, b) => ordine[a.tipo] - ordine[b.tipo] || a.pos - b.pos).sort(inverso(t => t.anno));
  }

  // ---------- andamento in classifica e rivali frequenti
  function dopoOgniGara(i, righe, pari) {   // righe: [data, id gara, atleta, punti, posizione, nome gara]
    const somme = new Map(), out = [];
    const l = righe.slice().sort((a, b) => eur(a[0], b[0]) || eur(a[1], b[1]));
    for (let k = 0; k < l.length;) {
      let j = k, mia = null;
      for (; j < l.length && l[j][0] === l[k][0] && l[j][1] === l[k][1]; j++) { somme.set(l[j][2], (somme.get(l[j][2]) || 0) + l[j][3]); if (!mia && l[j][2] === i) mia = l[j]; }
      if (mia) {
        const m = somme.get(i), s = pari[i] ?? 1e6;
        let davanti = 0, prima = true;
        for (const [a, p] of somme) { if (a === i) { prima = false; continue; } const q = pari[a] ?? 1e6; if (p > m || (p === m && (q < s || (q === s && prima)))) davanti++; }
        out.push([mia[0], davanti + 1, mia[4], mia[3], mia[5]]);
      }
      k = j;
    }
    return out;
  }
  function rivali(i, piazzati) {   // piazzati: [id gara, data, atleta, posizione, nome, squadra]
    const mie = new Map();
    for (const [g, d, a, p] of piazzati) if (a === i && p > 0 && p <= 10) mie.set(g, [d, p]);
    const v = new Map(), visti = new Set();
    for (const [g, d, a, p, nome, squadra] of piazzati) {
      if (!mie.has(g) || a === i || !a || !(p > 0 && p <= 10) || visti.has(g + '|' + a)) continue;
      visti.add(g + '|' + a);
      if (!v.has(a)) v.set(a, { atleta_id: a, nome, team: squadra || '', n: 0, davanti: 0, dietro: 0, ultima: null });
      const x = v.get(a), mio = mie.get(g)[1];
      x.n++; if (mio < p) x.davanti++; if (mio > p) x.dietro++;
      if (!x.ultima || d > x.ultima[0]) x.ultima = [d, mio, p];
    }
    return [...v.values()].filter(x => x.n >= 2).sort((a, b) => b.n - a.n || Math.abs(a.davanti - a.dietro) - Math.abs(b.davanti - b.dietro)).slice(0, 6);
  }
  // classifica gara per gara degli anni passati: i pesi delle gare si ricavano dai totali (righe preparate a parte)
  // i file preparati da prepara-andamento.js hanno righe compatte [data, gara, atleta, posizione, punti, nome]
  const aperte = l => (Array.isArray(l?.[0]) ? l.map(x => ({ data: x[0], gara_ciclismo_url: x[1], atleta_id: x[2], posizione: x[3], punti_stagione: x[4], nome_gara: x[5] })) : l);
  function ricostruita(r) {
    const totale = new Map(), gare = new Map(), nomi = new Map();
    for (const x of r) {
      if (x.punti_stagione != null) totale.set(x.atleta_id, x.punti_stagione);
      const g = (x.data || '') + '\u0001' + (x.gara_ciclismo_url || x.nome_gara);
      if (!gare.has(g)) gare.set(g, new Map());
      gare.get(g).set(x.atleta_id, x.posizione || 0); nomi.set(g, x.nome_gara);
    }
    const valore = p => (p >= 1 && p <= 5 ? 6 - p : 0), peso = new Map(), somma = new Map();
    for (const [g, l] of gare) { peso.set(g, 1); for (const [a, p] of l) somma.set(a, (somma.get(a) || 0) + valore(p)); }
    for (const potenza of [1, 1.5, 2, 1, 1]) for (let giro = 0; giro < 60; giro++) {
      let cambi = 0;
      for (const [g, l] of gare) {
        const ris = []; for (const [a, p] of l) if (valore(p) && totale.has(a)) ris.push([a, valore(p)]);
        const ora = peso.get(g);
        const costo = k => ris.reduce((s, [a, v]) => s + Math.abs(totale.get(a) - (somma.get(a) + (k - ora) * v)) ** potenza, 0) + 0.001 * Math.abs(k - 1);
        let meglio = 0, c = costo(0);
        for (let k = 1; k < 31; k++) { const q = costo(k); if (q < c) { c = q; meglio = k; } }
        if (c < costo(ora) - 1e-9) { for (const [a, v] of ris) somma.set(a, somma.get(a) + (meglio - ora) * v); peso.set(g, meglio); cambi++; }
      }
      if (!cambi) break;
    }
    const righe = [];
    for (const [g, l] of gare) for (const [a, p] of l) if (totale.has(a)) { const [d, url] = g.split('\u0001'); righe.push([d, url, a, peso.get(g) * valore(p), p, nomi.get(g)]); }
    let esatti = 0; for (const [a, t] of totale) if (t === somma.get(a)) esatti++;
    return [righe, esatti / Math.max(totale.size, 1)];
  }
  function serie(mie, giorni, soglia) {   // gare di fila entro la posizione data, senza gare di categoria saltate
    const fine = giorni.reduce((m, g) => (g > m ? g : m), '');
    let n = 0, prima = '';
    for (const r of mie.slice().sort(inverso(x => x[0]))) {
      if (!(r[2] > 0 && r[2] <= soglia)) break;
      const limite = prima || fine;
      if (r[0] < limite && giorni.some(g => g > r[0] && g < limite)) break;
      n++; prima = r[0];
    }
    return n;
  }
  const nomeDi = r => `${r.cognome || ''} ${r.nome || ''}`.trim();
  async function andamento(S, i, codiceCat, disciplina, etichetta, s) {
    if (datiDi.has(s)) { S = datiDi.get(s); codiceCat = s.codice; }
    let righe = [], piazzati = [], esatta = 0, pari = {};
    if (disciplina === 'ciclocross') {
      const st = (await cross())[etichetta.replace('/', '-')], mia = st.voci.find(x => x.id === i).cat;
      for (const v of st.voci) if (v.cat === mia) for (const y of v.righe) { righe.push([y[0], y[8], v.id, y[3], y[2], y[1]]); piazzati.push([y[8], y[0], v.id, y[2], st.nomi[v.id], st.club[v.id]]); }
    } else if (!s.storico) {
      for (const r of S.raw) {
        if (cat(r.gara_id) !== codiceCat || !r.atleta_id || !r.data) continue;
        righe.push([r.data, r.gara_id, r.atleta_id, r.punti_effettivi || 0, r.posizione || 0, r.nome_gara]);
        piazzati.push([r.gara_id, r.data, r.atleta_id, r.posizione || 0, nomeDi(r), r.team || '']);
      }
    } else {   // anni passati: ordini d'arrivo dell'archivio
      const gare = (await prova(file(`data/ciclismo-storico/${etichetta}/races.json`), null))?.races || [];
      for (const g of gare) for (const c in g.categorie || {}) {
        const arrivo = g.categorie[c] || [];
        if (arrivo.some(x => x.atleta_id === i)) for (const x of arrivo) piazzati.push([g.id + c, g.data, x.atleta_id, x.posizione || 0, x.nome_completo || '', x.team || '']);
      }
      if (s.pos) {
        const mia = await nellaClassifica(i, etichetta), C = await carriere();
        // le righe di tutta la categoria sono preparate a parte: senza, il grafico di quell'anno non c'e
        const copia = mia ? await prova(file(`data/andamento/${+etichetta}-${String(C.cats[mia[1]]).replace(/[^A-Z0-9_]/g, '')}.json`), null) : null;
        if (copia) {
          [righe, esatta] = ricostruita(aperte(copia));
          s.esatta = Math.round(esatta * 100);
          for (const k in C.a) for (const x of C.a[k].s) if (String(x[0]) === etichetta && x[1] === mia[1] && x[2]) pari[k] = x[2];
        }
      }
    }
    s.andamento = righe.length ? dopoOgniGara(i, righe, esatta ? pari : {}) : [];
    const fine = righe.reduce((m, r) => (r[0] > m ? r[0] : m), '');
    if (s.andamento.length && s.pos) s.andamento.push([fine, s.pos, 0, 0, s.storico || s.finale ? 'Classifica finale' : 'Classifica attuale']);
    s.rivali = rivali(i, piazzati);
    if (!s.storico) { const giorni = righe.map(r => r[0]); s.serie = [serie(s.ris, giorni, 1), serie(s.ris, giorni, 3)]; }
  }

  // ---------- video e foto dell'anno
  async function video(S, scheda) {
    const VIDEO = S.G.videos || {}, base = k => k.replace(/_(ELI|JUN|AL|ES1|ES2)_[MF]$/, ''), perBase = new Map();
    for (const k in VIDEO) if (VIDEO[k]?.length) { if (!perBase.has(base(k))) perBase.set(base(k), []); perBase.get(base(k)).push(k); }
    const archivio = {};   // data e nome gara -> chiave dell'archivio (CIC_<numero>)
    for (const r of (await ciclismo(scheda.id)).risultati || []) { const m = String(r.gara_ciclismo_url || '').match(/\/gara_[a-z0-9_]*?_(\d+)_\d{4}_/); if (m) archivio[`${r.data}|${slug(r.nome_gara)}`] = 'CIC_' + m[1]; }
    for (const [disciplina, stagioni] of Object.entries(scheda.discipline)) for (const s of Object.values(stagioni)) {
      const visti = new Set(), lista = [];
      for (const x of [...s.ris, ...s.extra].sort(inverso(y => y[0]))) {
        const gid = String(archivio[x[8]] || x[8] || '');
        if (!x[2]) continue;
        let chiavi = VIDEO[gid]?.length ? [gid] : [];
        if (!chiavi.length && disciplina === 'strada' && !/^(CIC_|PCS_|EXT_|CX_)/.test(gid)) { const c = cat(gid); chiavi = (perBase.get(base(gid)) || []).filter(k => !c || !cat(k) || cat(k) === c); }
        for (const v of (chiavi.length ? VIDEO[chiavi[0]] : []).slice(0, 2)) {
          const u = v.url || '';
          if (!u.startsWith('https://') || visti.has(u)) continue;
          visti.add(u);
          const m = u.match(/(?:v=|youtu\.be\/|\/shorts\/|\/live\/|\/embed\/)([A-Za-z0-9_-]{11})/);
          lista.push({ url: u, titolo: v.title || x[1], canale: v.channel || '', data: x[0], gara: x[1], pos: num(x[2]), img: m ? `https://i.ytimg.com/vi/${m[1]}/mqdefault.jpg` : '' });
        }
      }
      s.video = lista.slice(0, 24);
    }
  }
  async function galleria(scheda) {   // solo le foto dell'anno scelto
    const [media, fotoGara] = await Promise.all([
      prova(api('ciclismo-media/atleta/' + encodeURIComponent(scheda.id)), {}).then(d => d?.media || []),
      prova(api('race-photos'), {}).then(d => d?.photos || []),
    ]);
    const corse = Object.entries(scheda.discipline).flatMap(([d, st]) => Object.values(st).flatMap(s => [...s.ris, ...s.extra].map(x => [d, x])));
    const gare = {}; for (const [, x] of corse.slice().sort((a, b) => eur(a[1][0], b[1][0]))) gare[x[1].toUpperCase().trim()] = x[0];
    const giorniCx = new Set(corse.filter(([d]) => d === 'ciclocross').map(([, x]) => x[0])), vinte = new Set(corse.filter(([, x]) => x[2] === 1).map(([, x]) => x[0]));
    const tutte = [], viste = new Set();
    const sue = new Map(corse.filter(([, x]) => x[8]).map(([d, x]) => [x[8], [d, x]]));
    const principali = new Set(), caricate = [];
    // L'API ordina le foto come nella scheda gara. Conta solo la prima
    // dell'ordine d'arrivo esatto, categoria inclusa. I tag espliciti prevalgono.
    for (const p of fotoGara) {
      const gara = sue.get(p.gara_id);
      if (!gara || !p.filename) continue;
      const [disciplina, r] = gara;
      const principale = !principali.has(p.gara_id);
      principali.add(p.gara_id);
      const tag = String(p.atleta_ids || '').split(',').map(s => s.trim()).filter(Boolean);
      if (!tag.includes(scheda.id) && !(principale && !tag.length && num(r[2]) === 1 && !r[10])) continue;
      caricate.push({ photo_url: '/photos/' + p.filename, data: r[0], nome_gara: r[1], cx: disciplina === 'ciclocross', fonte: p.photographer || 'Galleria ICS' });
    }
    for (const m of [...caricate, ...media]) {
      let titolo = m.nome_gara || '', quando = m.data || '', fonte = m.fonte || 'ciclismo.info';
      if (!quando && titolo.includes('|')) { titolo = titolo.split('|').pop().trim(); quando = gare[titolo.toUpperCase()] || ''; fonte = 'galleria ICS'; }
      const p = m.photo_url || '';
      if (!quando || !p.startsWith('/photos/') || viste.has(p)) continue;
      viste.add(p);
      tutte.push({ src: MEDIA_BASE + p, gara: titolo, data: quando, fonte, cx: m.cx ?? (giorniCx.has(quando) || /CICLOCROSS|CYCLO.?CROSS|\bCX\b/.test(titolo.toUpperCase())) });
    }
    const ordina = l => l.sort((a, b) => (vinte.has(b.data) - vinte.has(a.data)) || eur(b.data, a.data));   // la rotazione parte dalle gare vinte
    for (const [disciplina, stagioni] of Object.entries(scheda.discipline)) for (const [etichetta, s] of Object.entries(stagioni)) {
      const inizio = +etichetta.slice(0, 4);
      s.galleria = ordina(disciplina === 'strada' ? tutte.filter(f => !f.cx && f.data.startsWith(etichetta)) : tutte.filter(f => f.cx && f.data >= `${inizio}-07-01` && f.data <= `${inizio + 1}-06-30`));
      s.fotoAnno = '';
    }
    // in testata girano le foto dell'ultimo anno che ne ha, qualunque stagione si stia guardando
    const ultimo = tutte.reduce((m, f) => (f.data.slice(0, 4) > m ? f.data.slice(0, 4) : m), '');
    scheda.testa = ordina(tutte.filter(f => f.data.startsWith(ultimo)));
  }

  async function foto(tipo, ids) {
    const out = {};
    for (let k = 0; k < ids.length; k += 10) Object.assign(out, await prova(api('athlete-photos?ids=' + encodeURIComponent(ids.slice(k, k + 10).join(',')) + (tipo === 'team' ? '&type=team' : '')), {}));
    return out;
  }
  const indirizzoFoto = u => (u && u.startsWith('/') ? MEDIA_BASE + u : u || '');
  async function immagini(scheda) {
    const tutti = Object.values(scheda.discipline).flatMap(st => Object.values(st));
    const conRivale = tutti.filter(b => b.rivale);
    const fa = await foto('atleta', [...new Set([scheda.id, ...conRivale.map(b => b.rivale.atleta_id), ...tutti.flatMap(b => (b.rivali || []).map(r => r.atleta_id))])].sort());
    const ft = await foto('team', [...new Set(tutti.map(b => b.team_id).filter(Boolean))].sort());
    scheda.foto = indirizzoFoto(fa[scheda.id]);
    for (const b of tutti) { b.fotoTeam = indirizzoFoto(ft[b.team_id]); for (const r of b.rivali || []) r.foto = indirizzoFoto(fa[r.atleta_id]); }
    for (const b of conRivale) b.rivale.foto = indirizzoFoto(fa[b.rivale.atleta_id]);
  }

  // ---------- la scheda: subito la stagione in corso, poi (dopo) i grafici degli anni passati
  async function scheda(i) {
    const S = strada();
    const a = await persona(S, i);
    if (!a) return null;
    const codiceCat = valida(getRankingFileCode(athleteHomeCat(i) || a.categoria)) || valida(a.categoria);
    // le richieste partono insieme: chi arriva dopo le trova gia in viaggio
    for (const p of [pcsGrezzi(i), carriere(), cross(), prova(api('ciclismo-media/atleta/' + encodeURIComponent(i)), null), prova(api('regional-champions'), null), prova(api('pcs-team-history/' + encodeURIComponent(i)), null)]) p.catch(() => {});
    const [ov, info, classifica, archivio] = await Promise.all([
      prova(api('admin/override/entity/atleta/' + encodeURIComponent(i)), {}).then(v => v?.overrides || {}),
      ciclismo(i),
      codiceCat ? prova(S.classifica(codiceCat), []) : [],
      prova(api('archivio/atleta/' + encodeURIComponent(i)), null),   // schede di altri siti incollate dall'admin
    ]);
    const m = String(info.data_nascita || '').match(/^(\d{1,2}) (\w+) (\d{4})/);
    const iso = m && MESI.includes(m[2].toLowerCase()) ? `${m[3]}-${String(MESI.indexOf(m[2].toLowerCase()) + 1).padStart(2, '0')}-${String(+m[1]).padStart(2, '0')}` : (Object.values(archivio || {}).map(x => x?.nascita).find(x => /^\d{4}-\d{2}-\d{2}$/.test(x || '')) || '');
    // la modifica dal sito salva "instagram", l'importazione "instagram_url": valgono entrambi (anche il solo nome utente)
    const social = Object.fromEntries(['instagram', 'facebook', 'strava', 'website'].map(k => [k, _normSocialUrl(k, ov[k + '_url'] || ov[k] || '')]).filter(x => /^https?:\/\//i.test(x[1])));
    const out = { id: i, nome: a.nome || '', cognome: a.cognome || '', genere: a.genere || 'M', categoria: CATEGORIE[codiceCat.split('_')[0]] || '', codice: codiceCat, nascita: iso,
      classe: ov.anno_nascita || iso.slice(0, 4), social, pcs: ov.pcs_slug || '', archivio: Object.values(archivio && typeof archivio === 'object' ? archivio : {}).filter(x => x && Array.isArray(x.stagioni)), discipline: {} };

    const mieDi = x => (S.G.athletes[x]?.risultati || []).filter(r => r.tipo !== 'pista').map(r => rigaStrada(S, r));
    const s = blocco(i, classifica.map(x => ({ ...x })), mieDi);
    let anniStrada = new Map();
    let gareExtra = null;
    if (s) {
      const anno = s.ris[0]?.[0].slice(0, 4) || String(_loadedSeasonYear());
      // la squadra in testata e quella della scheda del sito: un risultato in nazionale inserito a mano non la cambia
      const club = ov.team || a.team_attuale;
      if (club) { s.team = club; s.team_id = ov.team_id || a.team_id || slug(club); }
      s.codice = codiceCat;
      s.extra = [];
      gareExtra = altreGare(S, i, anno, s.ris).catch(() => []);
      anniStrada = new Map([[anno, s], ...await anniPassati(S, i, anno)]);
    } else {   // fuori classifica quest'anno: tutte le stagioni che ha, compresi i risultati di quest'anno
      anniStrada = await anniPassati(S, i, '9999');
      for (const r of (a.risultati || []).filter(r => r.tipo !== 'pista')) {
        const anno = String(r.data || '').slice(0, 4);
        if (!anno) continue;
        if (!anniStrada.has(anno)) anniStrada.set(anno, { storico: true, team: r.team || '', team_id: '', categoria: '', ris: [], extra: [] });
        const v = anniStrada.get(anno);
        if (!v.ris.some(x => x[0] === r.data && x[2] === r.posizione)) v.ris.push(rigaStrada(S, r));
      }
      anniStrada = new Map([...anniStrada].sort(inverso(x => x[0])));
    }
    // squadra anno per anno da ProCyclingStats, come sul sito
    if ([...anniStrada.values()].some(x => x.storico && !x.team)) {
      const storia = {}; for (const x of (await prova(api('pcs-team-history/' + encodeURIComponent(i)), []) || []).slice().reverse()) if (x.team) storia[String(x.season)] = x.team;
      const ultima = [...anniStrada.keys()][0];
      for (const [anno, v] of anniStrada) if (v.storico && !v.team) { v.team = storia[anno] || (anno === ultima ? a.team_attuale || '' : ''); v.team_id = slug(v.team); }
    }
    // le chiavi sono anni: l'ordine (dal piu recente) lo da chi legge
    if (anniStrada.size) out.discipline.strada = Object.fromEntries(anniStrada);
    const CX = await cross();
    for (const chiave of Object.keys(CX).sort().reverse()) {
      const st = CX[chiave], mia = st.voci.find(x => x.id === i);
      if (!mia) continue;
      const b = blocco(i, classificaCross(S, st, mia.cat), x => st.per.get(mia.cat + '|' + x)?.righe || []);
      b.extra = [];
      b.codice = mia.cat;
      b.categoria = CATEGORIE[mia.cat.split('_')[0]] || '';
      (out.discipline.ciclocross || (out.discipline.ciclocross = {}))[chiave.replace('-', '/')] = b;
    }
    // schede di altri siti: le gare che il sito non ha (estero, gare non salvate) si aggiungono alla stagione,
    // senza punti, come i piazzamenti di ProCyclingStats su strada; una stagione che il sito non ha diventa storica
    for (const x of out.archivio.filter(x => (x.disciplina || 'ciclocross') === 'ciclocross')) for (const st of x.stagioni) {
      const m = String(st.stagione || '').match(/^(\d{4})-(\d{4})$/);
      if (!m) continue;
      const etichetta = `${m[1]}/${m[2].slice(2)}`, cx = out.discipline.ciclocross || (out.discipline.ciclocross = {});
      const b = cx[etichetta] || (cx[etichetta] = { storico: true, soloArchivio: true, team: '', team_id: '', pos: 0, punti: null, vicini: [], ris: [], extra: [],
        categoria: /U19|JUN/i.test(st.categoria || '') ? CATEGORIE.JUN : CATEGORIE.ELI });
      const giorni = new Set([...b.ris, ...b.extra].map(r => r[0]));
      const righe = (st.gare || []).filter(g => /^\d{4}-\d{2}-\d{2}$/.test(g.data || '') && !giorni.has(g.data))
        .map(g => [g.data, (g.gara || '') + (g.paese && !/^Italia$/i.test(g.paese) ? ` · ${g.paese}` : ''), num(g.pos), 0, 0, g.classe || '', '', '', `ARC_${x.fonte}_${g.id || g.data}`, '']);
      const lista = b.soloArchivio ? b.ris : b.extra;
      lista.push(...righe);
      lista.sort(inverso(y => y[0]));
    }
    for (const [disciplina, stagioni] of Object.entries(out.discipline)) {
      for (const [etichetta, b] of Object.entries(stagioni)) {
        const anno = Number(etichetta.slice(0, 4));
        const strada = out.discipline.strada?.[anno];
        const cross = out.discipline.ciclocross?.[`${anno}/${String(anno + 1).slice(-2)}`];
        const categoria = b.categoria || (disciplina === 'strada' ? out.categoria : '');
        const indice = _athProfileCategoryYear(strada?.codice, cross?.codice, anno, anno + 1, Number(out.classe), disciplina === 'ciclocross');
        const nome = categoria === 'Allievi' && out.genere === 'F' ? 'Allieve' : categoria;
        b.etichettaCategoria = nome + (indice ? ` ${indice}° anno` : '');
      }
    }
    out.storia = Object.keys(out.discipline.strada || {}).sort().reverse().map(e => { const b = out.discipline.strada[e]; return [e, b.categoria || out.categoria, b.pos, b.punti]; });

    out.titoli = [];
    out.testa = [];
    const passate = [], attuali = [];
    for (const [disciplina, stagioni] of Object.entries(out.discipline)) for (const [etichetta, b] of Object.entries(stagioni)) {
      Object.assign(b, { andamento: [], rivali: [], video: [], galleria: [] });
      if (b.soloArchivio) continue;   // nessuna classifica del sito: niente grafici ne rivali
      (disciplina === 'strada' && b.storico ? passate : attuali).push([disciplina, etichetta, b]);
      if (b.pos) b.inArrivo = true;
    }
    passate.sort((a_, b_) => eur(b_[1], a_[1]));
    const completa = async avvisa => {
      // Mostra la scheda prima di calcolare i grafici e confrontare i rivali.
      const grafici = async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
        for (const [disciplina, etichetta, b] of attuali) {
          try { await andamento(S, i, codiceCat, disciplina, etichetta, b); } catch (e) { console.warn('[atleta] stagione', etichetta, e); }
          delete b.inArrivo;
          avvisa();
        }
      };
      const extraPronti = gareExtra?.then(righe => { s.extra = righe; avvisa(); });
      const anni = Object.keys(out.discipline.strada || {});
      const categorie = {};
      if (s && codiceCat) {
        const anno = s.ris[0]?.[0].slice(0, 4) || String(_loadedSeasonYear());
        categorie[anno] = [...new Set([codiceCat, ...(a.risultati || [])
          .filter(r => r.tipo !== 'pista' && r.data?.startsWith(anno))
          .map(r => valida(getRankingFileCode(r))).filter(Boolean)])];
      }
      const record = anni.length && window.ICSRecordStrada
        ? carriere().then(C => window.ICSRecordStrada.atleta(i, C, anni, categorie, out.genere))
          .then(perAnno => { for (const anno of Object.keys(perAnno)) out.discipline.strada[anno].record = perAnno[anno]; avvisa(); })
          .catch(e => console.warn('[atleta] record', e))
        : null;
      await Promise.all([
        grafici(), record,
        titoli(S, i, out.archivio).then(t => { out.titoli = t; avvisa(); }).catch(e => console.warn('[atleta] titoli', e)),
        Promise.resolve(extraPronti).then(() => Promise.all([
          galleria(out).then(() => avvisa()).catch(e => console.warn('[atleta] foto', e)),
          video(S, out).catch(e => console.warn('[atleta] video', e)),
        ])),
      ]);
      await immagini(out).catch(() => {});
      avvisa();
      await Promise.all(passate.filter(x => x[2].rivale).map(async ([, anno, b]) => { b.rivale.ris = await righeCiclismo(b.rivale.atleta_id, anno).catch(() => []); }));
      avvisa();
      for (const [disciplina, etichetta, b] of passate) {
        try { await andamento(S, i, codiceCat, disciplina, etichetta, b); } catch (e) { console.warn('[atleta] stagione', etichetta, e); }
        delete b.inArrivo;
      }
      await immagini(out);
      avvisa();
    };
    return { dati: out, completa };
  }

  const dimentica = tutto => { for (const k of [...memo.keys()]) if (tutto || /^api:(athlete-photos|admin\/override|ciclismo-media|race-photos)/.test(k)) memo.delete(k); };
  window.ICSAtletaDati = { scheda, dimentica };
})();
