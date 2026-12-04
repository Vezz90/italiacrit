'use strict';
// Valuta se più schede ciclismo.info sotto lo stesso atleta_id sono la stessa
// persona (schede doppie della federazione) o persone diverse (omonimi).
// Solo funzioni pure: i dati li carica chi chiama (server.js o gli script).
//
// Indizi usati, tutti ricavati dai risultati:
//  - piazzamenti diversi nella stessa classifica (data, gara e categoria);
//  - anno di nascita di ciclismo.info (±1 = stessa persona, come deciso);
//  - età stimata dalla categoria del primo anno di gare;
//  - le stagioni si susseguono senza sovrapposizione e la categoria non scende;
//  - stessa squadra in stagioni vicine.

const AGE = { ESORDIENTI1: 12, ESORDIENTI2: 13, ALLIEVI: 15, ALLIEVI1: 14, ALLIEVI2: 15, JUNIORES: 17, ELITE_UNDER23: 19 };
const RANK = { ESORDIENTI1: 1, ESORDIENTI2: 1, ALLIEVI: 2, ALLIEVI1: 2, ALLIEVI2: 2, JUNIORES: 3, ELITE_UNDER23: 4 };

const norm = s => String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim();

// results: righe ciclismo_results della scheda. anno: anno di nascita noto o null.
function riassumiScheda(cid, results, anno) {
  const ys = results.map(r => +r.stagione).filter(Boolean);
  const first = ys.length ? Math.min(...ys) : null, last = ys.length ? Math.max(...ys) : null;
  const rowFirst = results.find(r => +r.stagione === first);
  const teams = {};
  const teamBySeason = {};
  const rankBySeason = new Map();
  for (const r of results) {
    teams[r.team] = (teams[r.team] || 0) + 1;
    (teamBySeason[r.stagione] = teamBySeason[r.stagione] || new Set()).add(norm(r.team));
    if (r.stagione) {
      if (!rankBySeason.has(r.stagione)) rankBySeason.set(r.stagione, new Set());
      rankBySeason.get(r.stagione).add(RANK[r.categoria] || 0);
    }
  }
  const pos = new Map();
  for (const r of results) {
    const nome = norm(r.nome_gara);
    const cat = norm(r.categoria);
    const piazzamento = Number(r.posizione);
    if (!r.data || !nome || !cat || !Number.isInteger(piazzamento) || piazzamento < 1) continue;
    const key = JSON.stringify([r.data, nome, cat]);
    if (!pos.has(key)) pos.set(key, piazzamento);
    else if (pos.get(key) !== piazzamento) pos.set(key, null);
  }
  const days = new Set(results.map(r => r.data).filter(Boolean));
  const cats = [...new Set(results.map(r => r.categoria))];
  const maxRank = Math.max(0, ...results.map(r => RANK[r.categoria] || 0));
  const minRank = results.length ? Math.min(...results.map(r => RANK[r.categoria] || 9)) : 0;
  return {
    cid, anno: anno || null, gare: results.length, da: first, a: last, cats,
    teams: Object.entries(teams).sort((x, y) => y[1] - x[1]).slice(0, 3).map(x => x[0]),
    stimaNascita: first && rowFirst && AGE[rowFirst.categoria] ? first - AGE[rowFirst.categoria] : null,
    _pos: pos, _days: days, _teamBySeason: teamBySeason, _rankBySeason: rankBySeason, _minRank: minRank, _maxRank: maxRank,
    _firstRank: rowFirst ? (RANK[rowFirst.categoria] || 0) : 0,
  };
}

// Conserva il punteggio degli indizi per il pannello e valuta a parte i riscontri diretti.
function confronta(A, B) {
  let score = 0; const motivi = [];
  const add = (p, t) => { score += p; motivi.push({ p, t }); };

  // Gara presente in entrambe le schede: se il piazzamento è lo stesso è la
  // stessa riga duplicata (la federazione ha due schede per la stessa persona);
  // se è diverso sono due persone nella stessa classifica.
  let uguali = 0, diversi = 0;
  for (const [k, posA] of A._pos) {
    const posB = B._pos.get(k);
    if (posA == null || posB == null) continue;
    if (posA === posB) uguali++;
    else diversi++;
  }
  if (diversi) add(-6, `${diversi} ${diversi === 1 ? 'gara compare' : 'gare compaiono'} in entrambe le schede con piazzamenti diversi: sono due persone nella stessa classifica`);
  if (uguali) add(Math.min(4, uguali + 1), `${uguali} ${uguali === 1 ? 'gara compare' : 'gare compaiono'} in entrambe le schede con lo stesso piazzamento: è la stessa persona con due schede`);
  const comuni = uguali + diversi;

  let stessoGiorno = 0; for (const d of A._days) if (B._days.has(d)) stessoGiorno++;
  if (stessoGiorno && !comuni) add(-2, `${stessoGiorno} ${stessoGiorno === 1 ? 'giorno' : 'giorni'} con gare diverse nelle due schede`);

  const anniNoti = !!(A.anno && B.anno);
  const d = anniNoti ? Math.abs(A.anno - B.anno) : null;
  if (anniNoti) {
    if (d === 0) add(2, `stesso anno di nascita (${A.anno})`);
    else if (d === 1) add(1, `anni di nascita ${A.anno} e ${B.anno}, differenza di un anno`);
    else add(-4, `anni di nascita ${A.anno} e ${B.anno}`);
  }

  const stagioniDiscordanti = [];
  for (const [season, rankA] of A._rankBySeason) {
    const rankB = B._rankBySeason.get(season);
    if (rankA.size === 1 && rankB?.size === 1 && !rankA.has(0) && !rankB.has(0) && !rankA.has([...rankB][0])) {
      stagioniDiscordanti.push(season);
    }
  }
  if (stagioniDiscordanti.length) add(-3, `categorie di età diverse nella stessa stagione (${stagioniDiscordanti.join(', ')})`);

  if (A.gare && B.gare) {
    if (A.stimaNascita && B.stimaNascita) {
      const g = Math.abs(A.stimaNascita - B.stimaNascita);
      if (g >= 3) add(-2, `dalla categoria risultano nati a ${g} anni di distanza (~${A.stimaNascita} e ~${B.stimaNascita})`);
    }
    const [P, Q] = A.da <= B.da ? [A, B] : [B, A];
    const sov = P.a >= Q.da;
    if (!sov) {
      const buco = Q.da - P.a;
      if (Q._minRank >= P._maxRank && buco <= 2) add(2, `le stagioni si susseguono (${P.da}–${P.a}, poi ${Q.da}–${Q.a}) con categoria che non scende`);
      else if (Q._minRank < P._maxRank) add(-3, `dopo ${P.a} la categoria torna più bassa nel ${Q.da}: non è la stessa carriera`);
    } else {
      add(-1, `stagioni sovrapposte (${P.da}–${P.a} e ${Q.da}–${Q.a})`);
    }
    // stessa squadra in stagioni vicine
    let team = null;
    for (const sA of Object.keys(A._teamBySeason)) for (const sB of Object.keys(B._teamBySeason)) {
      if (Math.abs(sA - sB) <= 1) for (const t of A._teamBySeason[sA]) if (t && B._teamBySeason[sB].has(t)) team = team || t;
    }
    if (team) add(2, 'stessa squadra in stagioni vicine');
  }
  const contraddizione = diversi > 0 || (anniNoti && d > 1);
  const riscontro = uguali > 0 || (anniNoti && d <= 1);
  return { score, motivi, contraddizione, riscontro };
}

// Suggerisce un gruppo solo se tutte le coppie al suo interno si confermano.
function valutaGruppo(schede) {
  const coppie = [];
  const con = schede.filter(s => s.gare);
  for (let i = 0; i < schede.length; i++) for (let j = i + 1; j < schede.length; j++) {
    const A = schede[i], B = schede[j];
    coppie.push({ a: A.cid, b: B.cid, ...confronta(A, B) });
  }
  const diversa = c => c.contraddizione || (!c.riscontro && c.score <= -3);
  const stessa = c => !c.contraddizione && c.riscontro && c.score >= 0;
  const verdetto = coppie.some(diversa) ? 'diverse' : coppie.length && coppie.every(stessa) ? 'stessa' : 'dubbio';
  // Il pannello separa una sola persona per volta. Preseleziona le schede
  // soltanto se ogni coppia ha un riscontro diretto e risultano due persone.
  let gruppi = null;
  if (verdetto === 'diverse' && coppie.every(c => c.contraddizione || stessa(c))) {
    const prima = new Set([schede[0].cid, ...coppie.filter(c => c.a === schede[0].cid && stessa(c)).map(c => c.b)]);
    if (coppie.every(c => prima.has(c.a) === prima.has(c.b) ? stessa(c) : c.contraddizione)) {
      const separate = [schede.filter(s => prima.has(s.cid)), schede.filter(s => !prima.has(s.cid))];
      const ultima = g => Math.max(...g.map(s => s.anno || 0));
      separate.sort((a, b) => ultima(b) - ultima(a) || Math.max(...b.map(s => s.a || 0)) - Math.max(...a.map(s => s.a || 0)));
      gruppi = separate.map(g => g.map(s => s.cid));
    }
  }
  return { verdetto, coppie, gruppi, conGare: con.length };
}

module.exports = { riassumiScheda, confronta, valutaGruppo };
