/* ICS - dati della home: tutto calcolato dal sito (stagione in corso, strada o ciclocross secondo la specialita scelta,
   stesse classifiche delle pagine Classifiche) piu l'archivio degli anni passati. */
(function () {
  'use strict';
  const CAT = ['ES1', 'ES2', 'AL', 'JUN', 'ELI'];
  const ARCH = { ES1_M: 'ESORDIENTI1', ES2_M: 'ESORDIENTI2', AL_M: 'ALLIEVI', JUN_M: 'JUNIORES', ELI_M: 'ELITE_UNDER23',
    ES1_F: 'DONNE_ESORDIENTI', ES2_F: 'DONNE_ESORDIENTI', AL_F: 'DONNE_ALLIEVE', JUN_F: 'DONNE_JUNIORES' };
  const NOMI = { ES1: 'Esordienti 1° anno', ES2: 'Esordienti 2° anno', AL: 'Allievi', JUN: 'Juniores', ELI: 'Elite-U23' };
  const REGIONI = ['ABRUZZO', 'BASILICATA', 'BOLZANO', 'CALABRIA', 'CAMPANIA', 'EMILIA ROMAGNA', 'FRIULI VENEZIA GIULIA', 'LAZIO', 'LIGURIA', 'LOMBARDIA', 'MARCHE', 'MOLISE', 'PIEMONTE', 'PUGLIA', 'SARDEGNA', 'SICILIA', 'TOSCANA', 'TRENTO', 'UMBRIA', 'VALLE D AOSTA', 'VENETO'];
  const bello = s => String(s || '').toLowerCase().replace(/(^|[\s.'’(-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
  const nomeCat = c => { const [k, g] = c.split('_'); return g === 'F' ? (k === 'AL' ? 'Allieve' : NOMI[k]) + ' Donne' : NOMI[k]; };
  const cx = () => globalData?.meta?.disciplina === 'ciclocross';
  const codice = r => (typeof getRankingFileCode === 'function' && getRankingFileCode(r)) || (String(r.gara_id || '').match(/_((?:ELI|JUN|AL|ES1|ES2)_[MF])$/) || [])[1] || '';
  const codiciDi = (genere, categoria) => CAT.flatMap(k => ['M', 'F'].map(g => `${k}_${g}`)).filter(c => (genere === 'tutte' || c.endsWith('_' + genere)) && (!categoria || c.startsWith(categoria + '_')));
  const giorniPrima = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') - n * 864e5).toISOString().slice(0, 10);
  const chiaveNome = s => String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim();
  const dataDi = s => (String(s || '').match(/20\d\d-\d\d-\d\d/) || [''])[0];
  const senzaCat = g => String(g || '').replace(/_(?:ELI|JUN|AL|ES1|ES2)_[MF]$/, '');

  // ---------- foto, video, archivio: letti una volta ----------
  const memo = new Map();
  const una = (k, fn) => { if (!memo.has(k)) { const p = fn(); memo.set(k, p); p.catch(() => memo.delete(k)); } return memo.get(k); };
  async function json(u, timeoutMs = 0) {
    const controller = timeoutMs ? new AbortController() : null;
    const timer = controller && setTimeout(() => controller.abort(), timeoutMs);
    try {
      const r = await fetch(u, controller ? { signal: controller.signal } : undefined);
      if (!r.ok) throw new Error(u + ' ' + r.status);
      return await r.json();
    } finally {
      clearTimeout(timer);
    }
  }
  const foto = () => una('foto', async () => {
    const m = new Map();
    const metti = (g, url, credito) => { if (g && url && !m.has(g)) m.set(g, { url, credito: credito || '' }); };
    const [a, b, c] = await Promise.all(['/race-photos', '/xpix-photos', '/ic-photos'].map(p => json(API_BASE + p, 2000).catch(() => ({ photos: [] }))));
    for (const p of a.photos || []) if (p.filename) metti(p.gara_id, `${PHOTOS_BASE}/photos/${p.filename}`, p.photographer);
    for (const p of [...(b.photos || []), ...(c.photos || [])]) { const u = (p.photos?.[0]) || p.url; if (/^https?:/.test(u || '')) metti(p.gara_id, icProxy(u), ''); }
    const perBase = new Map();
    for (const [g, f] of m) if (!perBase.has(senzaCat(g))) perBase.set(senzaCat(g), f);
    const cerca = g => m.get(g) || m.get(globalData.garaToCalId?.[g]) || perBase.get(senzaCat(g)) || null;
    cerca.gare = [...m.keys()];
    return cerca;
  });
  const video = () => una('video', async () => {
    const v = globalData?.videos || await json(API_BASE + '/videos', 2000);
    let l = Array.isArray(v) ? v : v.videos || v;
    if (!Array.isArray(l)) l = Object.entries(l || {}).flatMap(([k, x]) => [].concat(x).map(y => ({ ...y, gara_id: y.gara_id || k })));
    return l;
  });
  const almanacco = () => una('alm', () => json('/data/almanacco.json'));

  // ---------- stagione ----------
  async function sezione(genere, categoria) {
    const fotoPronte = foto().catch(() => () => null);
    const codici = codiciDi(genere, categoria), vale = new Set(codici);
    const righe = (globalData.resultsRaw || []).map(r => ({ r, c: codice(r) })).filter(x => vale.has(x.c) && x.r.gara_id);
    const gare = new Map();
    for (const x of righe) if (!gare.has(x.r.gara_id)) gare.set(x.r.gara_id, x);
    const [classifiche, squadre] = await Promise.all([
      Promise.all(codici.map(async c => ({ c, l: (await loadRanking(c).catch(() => [])) || [] }))),
      Promise.all(codici.map(async c => ({ c, l: (await loadTeamRanking(c).catch(() => [])) || [] })))
    ]);
    const vittorie = new Map(), vittorieSq = new Map(), ultimaSq = new Map(), atletaSq = new Map(), nomeAt = new Map();
    for (const { r, c } of righe) {
      if (r.atleta_id) { nomeAt.set(r.atleta_id, bello(`${r.cognome || ''} ${r.nome || ''}`.trim())); atletaSq.set(r.atleta_id, bello(r.team)); }
      if (r.team_id) ultimaSq.set(r.team_id, bello(r.team));
      if (+r.posizione === 1) {
        if (r.atleta_id) { const k = r.atleta_id; const v = vittorie.get(k) || { n: 0, c }; v.n++; v.c = c; vittorie.set(k, v); }
        if (r.team_id) { if (!vittorieSq.has(r.team_id)) vittorieSq.set(r.team_id, new Set()); vittorieSq.get(r.team_id).add(r.gara_id); }
      }
    }
    const atleti = classifiche.flatMap(({ c, l }) => l.map(x => ({ id: x.atleta_id, nome: bello(`${x.cognome || ''} ${x.nome || ''}`.trim()), squadra: bello(x.team_nome || x.team || atletaSq.get(x.atleta_id) || ''),
      categoria: nomeCat(c), codice: c, punti: +x.punti || +x.punti_totali || 0, vittorie: x.vittorie ?? vittorie.get(x.atleta_id)?.n ?? 0 })));
    atleti.sort((a, b) => b.punti - a.punti || b.vittorie - a.vittorie);
    const perSq = new Map();
    for (const { c, l } of squadre) for (const x of l) {
      const id = x.team_id, v = perSq.get(id) || { id, nome: bello(x.team_nome || x.team || ultimaSq.get(id) || ''), punti: 0, vittorie: vittorieSq.get(id)?.size || 0, categorie: [] };
      v.punti += +x.punti || +x.punti_totali || 0; v.categorie.push(nomeCat(c)); perSq.set(id, v);
    }
    const classificaSq = [...perSq.values()].sort((a, b) => b.punti - a.punti || b.vittorie - a.vittorie)
      .map(x => ({ ...x, categoria: x.categorie.length === 1 ? x.categorie[0] : `${x.categorie.length} categorie` }));
    const piuV = [...vittorie].sort((a, b) => b[1].n - a[1].n).slice(0, 5).map(([id, v]) => ({ id, nome: nomeAt.get(id) || id, squadra: atletaSq.get(id) || '', categoria: nomeCat(v.c), vittorie: v.n }));
    const piuVSq = [...vittorieSq].sort((a, b) => b[1].size - a[1].size).slice(0, 5).map(([id, s]) => ({ id, nome: ultimaSq.get(id) || id, vittorie: s.size, categoria: perSq.get(id)?.categorie.length === 1 ? perSq.get(id).categorie[0] : '' }));

    // salite e discese: posizione nella categoria adesso, confrontata con quella di 14 giorni di gara prima
    const ultimo = righe.reduce((m, x) => (x.r.data > m ? x.r.data : m), '');
    const mosse = chiave => {
      if (!ultimo) return { su: [], giu: [] };
      const taglio = giorniPrima(ultimo, 14), su = [], giu = [];
      for (const c of codici) {
        const adesso = new Map(), prima = new Map();
        for (const x of righe) {
          if (x.c !== c || !x.r[chiave] || x.r.tipo === 'pista') continue;
          const p = +x.r.punti_effettivi || 0;
          adesso.set(x.r[chiave], (adesso.get(x.r[chiave]) || 0) + p);
          if (x.r.data < taglio) prima.set(x.r[chiave], (prima.get(x.r[chiave]) || 0) + p);
        }
        const posti = m => new Map([...m].filter(([, p]) => p > 0).sort((a, b) => b[1] - a[1]).map(([id], i) => [id, i + 1]));
        const ora = posti(adesso), ieri = posti(prima);
        for (const [id, p] of ora) {
          const q = ieri.get(id); if (!q || q === p) continue;
          const voce = { id, nome: chiave === 'atleta_id' ? nomeAt.get(id) : ultimaSq.get(id), categoria: nomeCat(c), da: q, a: p, salto: q - p };
          if (q > p && p <= 40) su.push(voce);
          if (p > q && q <= 40) giu.push(voce);
        }
      }
      return { su: su.sort((a, b) => b.salto - a.salto || a.a - b.a).slice(0, 5), giu: giu.sort((a, b) => a.salto - b.salto || a.da - b.da).slice(0, 5) };
    };

    const cerca = await fotoPronte;
    const vincitori = g => righe.filter(x => x.r.gara_id === g && +x.r.posizione === 1).map(x => x.r);
    const voceGara = g => {
      const x = gare.get(g), w = vincitori(g);
      if (!w.length) return null;
      const squadra = w.length > 1 || /SQUADRE|STAFFETTA|RELAY/i.test(g);
      return { href: '/gara/' + encodeURIComponent(g), gara: bello(x.r.nome_gara), data: x.r.data, categoria: nomeCat(x.c), molt: +x.r.moltiplicatore || 1,
        vincitore: squadra ? bello(w[0].team) : bello(`${w[0].cognome} ${w[0].nome}`), squadra: squadra ? '' : bello(w[0].team), foto: cerca(g) };
    };
    // grandi appuntamenti: da x3 per Juniores ed Elite-U23, da x2 per Esordienti e Allievi
    const grandi = [...gare].filter(([, x]) => (+x.r.moltiplicatore || 1) >= (/^(JUN|ELI)_/.test(x.c) ? 3 : 2))
      .map(([g]) => voceGara(g)).filter(Boolean).sort((a, b) => b.data.localeCompare(a.data) || b.molt - a.molt);
    const conFoto = [...gare].filter(([g]) => cerca(g)).sort((a, b) => b[1].r.data.localeCompare(a[1].r.data) || (+b[1].r.moltiplicatore || 1) - (+a[1].r.moltiplicatore || 1));
    const evidenza = conFoto.map(([g]) => voceGara(g)).find(Boolean) || null;

    const mesi = Array(12).fill(0), regioni = new Map();
    let km = 0;
    for (const x of gare.values()) {
      mesi[+x.r.data.slice(5, 7) - 1]++;
      const v = Number(String(x.r.km || '').replace(',', '.')); if (v > 0 && v < 400) km += v;
      const cal = (globalData.calendar || []).find(c => c.id === (globalData.garaToCalId?.[x.r.gara_id] || x.r.gara_id));
      const reg = [x.r.regione, cal?.regione].map(s => String(s || '').toUpperCase().replace(/['-]/g, ' ').replace(/\s+/g, ' ').trim()).find(s => REGIONI.includes(s));
      if (reg) regioni.set(reg, (regioni.get(reg) || 0) + 1);
    }
    const oggi = new Date().toISOString().slice(0, 10);
    const prossime = (globalData.calendar || []).filter(g => g.data >= oggi && !(typeof isNonRaceCalendarEntry === 'function' && isNonRaceCalendarEntry(g)))
      .filter(g => {
        const t = String(g.categoria || g.categorie_ammesse || '').toUpperCase();
        if (!categoria && genere === 'tutte') return true;
        const donne = /DONNE|DONNA|FEMM|ALLIEVE/.test(t), misto = /PROMISCUA|OPEN|M\/F|CATEGORIE|TUTT/.test(t);
        if (genere === 'F' && !donne && !misto) return false;
        if (genere === 'M' && donne && !misto) return false;
        const bande = typeof _calBandsOf === 'function' ? _calBandsOf(t) : new Set();
        return !categoria || misto || !bande.size || bande.has(categoria.replace(/^ES\d$/, 'ES'));
      }).sort((a, b) => a.data.localeCompare(b.data));

    return {
      cx: cx(), codici,
      etichetta: categoria ? (genere === 'F' ? nomeCat(categoria + '_F') : NOMI[categoria] + (genere === 'tutte' ? '' : '')) : genere === 'F' ? 'Donne' : genere === 'M' ? 'Uomini' : 'Tutte le categorie',
      numeri: { gare: gare.size, atleti: new Set(atleti.filter(a => a.punti > 0).map(a => a.id)).size, squadre: classificaSq.filter(s => s.punti > 0).length, vincitori: vittorie.size, chilometri: km ? Math.round(km) : null },
      atleti: atleti.slice(0, 5), squadre: classificaSq.slice(0, 5), piuVittorie: piuV, piuVittorieSq: piuVSq,
      // leader di ogni categoria (come i riquadri «Classifica atleti / team» della home di prima): il primo di ciascuna classifica
      leader: classifiche.map(({ c, l }) => { const x = l[0]; return x && { codice: c, categoria: nomeCat(c), id: x.atleta_id, nome: bello(`${x.cognome || ''} ${x.nome || ''}`.trim()), squadra: bello(x.team_nome || x.team || atletaSq.get(x.atleta_id) || ''), punti: +x.punti || +x.punti_totali || 0 }; }).filter(Boolean),
      leaderSq: squadre.map(({ c, l }) => { const x = l[0]; return x && { codice: c, categoria: nomeCat(c), id: x.team_id, nome: bello(x.team_nome || x.team || ultimaSq.get(x.team_id) || ''), punti: +x.punti || +x.punti_totali || 0 }; }).filter(Boolean),
      mosseAtleti: mosse('atleta_id'), mosseSquadre: mosse('team_id'), finoAl: ultimo, grandi, evidenza,
      mesi, regioni: [...regioni].sort((a, b) => b[1] - a[1]).map(([r, n]) => [bello(r), n]),
      prossime, video: await videoDi(genere, categoria, righe).catch(() => [])
    };
  }

  // ---------- video della categoria scelta ----------
  const PAROLE = { ES1: /ESORDIENT/, ES2: /ESORDIENT/, AL: /ALLIEV/, JUN: /JUNIOR/, ELI: /ELITE|UNDER|\bU ?23\b|DILETTANT/ };
  async function videoDi(genere, categoria, righe) {
    const l = await video(), corrente = cx(), oggi = new Date().toISOString().slice(0, 10);
    const categorieGara = new Map();   // gara (senza categoria) -> categorie presenti nei risultati
    for (const x of righe) {
      for (const k of [senzaCat(x.r.gara_id), senzaCat(globalData.garaToCalId?.[x.r.gara_id] || '')]) { if (!k) continue; if (!categorieGara.has(k)) categorieGara.set(k, new Set()); categorieGara.get(k).add(x.c); }
    }
    const visti = new Set(), out = [];
    for (const v of l) {
      const id = v.video_id || (String(v.url || '').match(/(?:v=|be\/|shorts\/|embed\/|live\/)([\w-]{11})/) || [])[1];
      const titolo = String(v.title || '').trim(), quando = dataDi(v.gara_id) || dataDi(v.published_at);
      if (!id || !titolo || visti.has(id) || quando > oggi) continue;
      const testo = chiaveNome(titolo + ' ' + String(v.gara_id || '').replace(/_/g, ' '));
      const suff = (String(v.gara_id || '').match(/_((?:ELI|JUN|AL|ES1|ES2)_[MF])$/) || [])[1] || '';
      const diCx = /CICLOCROSS|CYCLO ?CROSS|\bCX\b/.test(testo);
      if (corrente !== diCx && !(corrente && categorieGara.has(senzaCat(v.gara_id)))) continue;
      if (categoria || genere !== 'tutte') {
        const donne = /DONNE|DONNA|FEMMINIL|ALLIEVE|WOMEN|ROSA\b/.test(testo);
        const nominate = Object.keys(PAROLE).filter(k => PAROLE[k].test(testo));
        const dallaGara = categorieGara.get(senzaCat(v.gara_id));
        let va;
        if (suff) va = (genere === 'tutte' || suff.endsWith('_' + genere)) && (!categoria || suff.startsWith(categoria + '_'));
        else if (nominate.length || donne) va = (genere !== 'F' || donne) && (genere !== 'M' || !donne) && (!categoria || nominate.includes(categoria));
        else va = !!dallaGara;
        if (!va) continue;
      }
      visti.add(id);
      out.push({ id, titolo, quando, canale: v.channel || '', diretta: !!v.is_live || /^diretta/i.test(titolo) });
    }
    return out.sort((a, b) => b.quando.localeCompare(a.quando)).slice(0, 4);
  }

  // ---------- archivio: gare per anno, campioni, plurivittoriosi ----------
  // chi ha vinto piu volte la classifica della categoria, poi tutte le altre stagioni dalla piu recente
  function albo(campioni) {   // [[etichettaAnno, id, nome, squadra]] dalla piu recente
    const volte = new Map();
    for (const [anno, id, nome] of campioni) { const v = volte.get(id) || { id, nome, anni: [] }; v.anni.push(anno); volte.set(id, v); }
    const piu = [...volte.values()].filter(v => v.anni.length > 1).sort((a, b) => b.anni.length - a.anni.length || String(b.anni[0]).localeCompare(String(a.anni[0])));
    const gia = new Set(piu.map(v => v.id));
    return { piuVolte: piu, altri: campioni.filter(c => !gia.has(c[1])) };
  }
  async function storia(genere, categoria) {
    const unica = categoria && genere !== 'tutte' ? `${categoria}_${genere}` : '';
    if (cx()) {
      if (!window.CX?.storia) return null;
      const stagioni = (await window.CX.storia()).slice().sort((a, b) => String(a.key).localeCompare(String(b.key)));
      const vale = new Set(codiciDi(genere, categoria)), perAnno = [], vinte = new Map(), campioni = [];
      const corrente = stagioni.at(-1)?.key;
      for (const s of stagioni) {
        const righe = s.gd.resultsRaw.filter(r => vale.has(codice(r)));
        perAnno.push([s.key, new Set(righe.map(r => r.gara_id)).size || null]);
        for (const r of righe) if (+r.posizione === 1 && r.atleta_id) { const v = vinte.get(r.atleta_id) || { id: r.atleta_id, nome: bello(`${r.cognome} ${r.nome}`), vittorie: 0 }; v.vittorie++; vinte.set(r.atleta_id, v); }
        if (s.key === corrente) continue;
        for (const c of vale) { const p = s.rank?.ath?.[c]?.[0]; if (!p) continue; const n = bello(`${p.cognome} ${p.nome}`); campioni.push([s.key, p.atleta_id, n, unica ? bello(p.team_nome) : `${nomeCat(c)} · ${bello(p.team_nome)}`]); }
      }
      return { dal: stagioni[0]?.key, al: corrente, perAnno,
        albo: albo(campioni.reverse()),
        plurivittoriosi: [...vinte.values()].sort((a, b) => b.vittorie - a.vittorie).slice(0, 8),
        nota: 'Ciclocross: stagioni presenti nell’archivio del sito.' };
    }
    const A = await almanacco(), a = unica ? ARCH[unica] : '';
    const blocco = a ? A.cat?.[a] : categoria ? null : genere === 'tutte' ? A : A.sex?.[genere];
    const archiviCat = categoria && genere === 'tutte' ? ['M', 'F'].map(g => ARCH[`${categoria}_${g}`]).filter(Boolean) : [];
    const somma = new Map();
    for (const x of blocco?.racesPerYear || archiviCat.flatMap(k => A.cat?.[k]?.racesPerYear || [])) somma.set(x.y, (somma.get(x.y) || 0) + (x.n || 0));
    let campioni = [];
    if (a) campioni = Object.entries(A.perYear).sort((x, y) => y[0] - x[0]).filter(([, v]) => v.champs?.[a]).map(([y, v]) => { const c = v.champs[a]; return [y, c.id, bello(c.n), bello(c.t)]; });
    const piu = (blocco?.hall || archiviCat.flatMap(k => A.cat?.[k]?.hall || [])).map(x => ({ id: x.id, nome: bello(x.n), anni: x.titles.map(t => t[0]) })).filter(x => x.anni.length > 1).sort((x, y) => y.anni.length - x.anni.length).slice(0, 8);
    const fonte = a ? A.winsByCat?.[a] || blocco?.winsTop : blocco?.winsTop || archiviCat.flatMap(k => A.winsByCat?.[k] || A.cat?.[k]?.winsTop || []);
    return { dal: A.from, al: A.to, perAnno: [...somma].sort((x, y) => x[0] - y[0]).map(([y, n]) => [y, n || null]),
      albo: a ? albo(campioni) : { piuVolte: piu, altri: [] },
      plurivittoriosi: (fonte || []).slice().sort((x, y) => y.w - x.w).slice(0, 8).map(x => ({ id: x.id, nome: bello(x.n), vittorie: x.w })),
      nota: a === 'DONNE_ESORDIENTI' ? 'Nell’archivio le Donne Esordienti di 1° e 2° anno sono un’unica categoria.' : 'Archivio ciclismo.info: i primi anni hanno copertura parziale.' };
  }

  // ---------- chi siamo: numeri dell'archivio (uguali con ogni filtro) e foto della specialita scelta ----------
  // tutte le foto della stagione in corso, una per gara; se sono poche si completano con le altre stagioni.
  // Per la strada si aggiungono le foto degli anni passati (foto-archivio.json), divise per anno.
  const POCHE = 10;
  const identita = () => una('identita:' + cx(), async () => {
    const fango = cx(), righe = globalData.resultsRaw || [];
    const [A, cerca, vecchie] = await Promise.all([almanacco(), foto().catch(() => () => null),
      fango ? {} : json('/data/foto-apertura.json').catch(() => ({}))]);
    const foto_ = [], viste = new Set();
    const aggiungi = g => {
      const f = !viste.has(senzaCat(g)) && cerca(g);
      if (!f || viste.has(f.url)) return;
      viste.add(senzaCat(g)); viste.add(f.url); foto_.push(f);
    };
    const stagione = new Set(righe.map(r => r.gara_id).filter(Boolean));
    stagione.forEach(aggiungi);
    if (foto_.length < POCHE) {
      const fangose = new Set(((await window.CX?.storia?.().catch(() => [])) || []).flatMap(s => (s.gd?.resultsRaw || []).map(r => r.gara_id)));
      const altre = fango ? [...fangose] : (cerca.gare || []).filter(g => !fangose.has(g) && !/CICLOCROSS|CICLO_CROSS|CROSS/i.test(g));
      altre.filter(g => g && !stagione.has(g)).sort((a, b) => dataDi(b).localeCompare(dataDi(a)))
        .forEach(g => { if (foto_.length < POCHE) aggiungi(g); });
    }
    const archivio = Object.entries(vecchie || {}).sort(([a], [b]) => b - a)
      .map(([anno, l]) => l.map(x => ({ url: mediaUrl(x.url), nota: `${anno} · ${bello(x.gara)}` })))
      .filter(l => l.length);
    return { dal: A.from, al: A.to, gare: (A.racesPerYear || []).reduce((s, x) => s + (x.n || 0), 0), atleti: A.counts?.athletes || 0, squadre: A.counts?.teams || 0, stagioni: (A.racesPerYear || []).length + 1, foto: foto_, archivio };
  });

  window.ICSHomeDati = { identita, sezione, storia, nomeCat, dimentica: () => memo.clear() };
})();
