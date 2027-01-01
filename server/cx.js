// Ciclocross lato server (articoli di gara e disciplina parallela).
// Le righe di data/ciclocross vengono portate nello stesso formato di results_raw.json, con le STESSE regole di ciclocross.js:
// stesso gara_id, Esordienti con la posizione della propria categoria, 1° e 2° anno delle altre categorie in un'unica classifica.
'use strict';

const CAT_LABEL = { ELI: 'Elite-Under23', JUN: 'Juniores', AL: 'Allievi', ES1: 'Esordienti 1° Anno', ES2: 'Esordienti 2° Anno' };
const slug = (s) => String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');

const raceBaseId = id => String(id || '').replace(/_(ELI|JUN|AL|ES1|ES2)_[MF]$/, '');
const calendarId = g => `${slug(g.nome)}_${g.data}`;
// Partenti letti dal Live timing di SegreteriaGare (data/ciclocross/<stagione>/partenti.json), nel formato della tabella startlists.
// garaId con o senza categoria; nazione e squadra si prendono dagli iscritti della stessa gara
function partentiLive(cal, partenti, garaId, iscritti = []) {
  const g = (cal || []).find(x => { const id = calendarId(x); return garaId === id || String(garaId).startsWith(id + '_'); });
  if (!g) return [];
  const id = calendarId(g), cat = String(garaId).slice(id.length + 1), noti = new Map(iscritti.map(r => [r.athlete_id || r.athlete_name, r]));
  return (partenti || []).filter(r => String(r.gara) === String(g.fci_id) && (!cat || r.cat === cat)).map(r => {
    const i = noti.get(r.atleta_id) || noti.get(r.nome) || {};
    return { gara_id: `${id}_${r.cat}`, kind: 'partenti', bib: r.bib, athlete_name: r.nome, athlete_id: r.atleta_id, team_name: r.club, team_id: i.team_id || null, nat: i.nat || null, cat_code: r.gruppo, source_event: g.nome };
  }).sort((a, b) => a.bib - b.bib);
}
function seasonOfRace(id) {
  const m = raceBaseId(id).match(/_(\d{4})-(\d{2})-\d{2}$/);
  if (!m) return '';
  const y = Number(m[1]) - (Number(m[2]) < 7 ? 1 : 0);
  return `${y}-${String(y + 1).slice(-2)}`;
}

const PUNTI = [0, 15, 12, 10, 8, 6, 5, 4, 3, 2, 1];
function classificaGara(g, valore, regionale = false) {
  const [manuale, coefficiente] = String(valore || '').split('|');
  const ci = manuale ? manuale === 'campionato_italiano' : /\bcampionat[oi]\s+italian[oi]\b/i.test(g.nome) && !/societ/i.test(g.nome);
  const cr = manuale ? manuale === 'campionato_regionale' : !ci && (regionale || /\bcampionat[oi]\s+regional[ei]\b/i.test(g.nome));
  const tipo = manuale || (ci ? 'campionato_italiano' : cr ? 'campionato_regionale' : String(g.geo || 'Regionale').toLowerCase());
  const moltiplicatore = Number(coefficiente) || (ci || tipo === 'internazionale' ? 3 : cr || tipo === 'nazionale' ? 2 : 1);
  return { tipo, moltiplicatore, campionato_regionale: cr, campionato_italiano: ci };
}

// Squadra del sito per un club FCI, con le stesse regole di teamOf() in ciclocross.js (nomi alternativi, poi nome uguale)
const normClub = (s) => String(s || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\b(A\.?S\.?D\.?|S\.?S\.?D\.?|A\.?S\.?|S\.?R\.?L\.?|S\.?P\.?A\.?|ASD|SSD|TEAM|CICLISMO|ASS\.?)\b/g, ' ').replace(/[^A-Z0-9]+/g, ' ').trim();
function trovaSquadra(teams = {}, aliases = {}) {
  const perNome = {}, compatto = {};
  const peso = (t) => ((t.atleti || []).length ? 1 : 0) + ((t.risultati || []).length ? 2 : 0);
  for (const t of Object.values(teams || {})) {
    const n = normClub(t.nome), c = n.replace(/ /g, '');
    if (!n) continue;
    if (!perNome[n]) perNome[n] = t;
    if (!compatto[c] || peso(t) > peso(compatto[c])) compatto[c] = t;
  }
  const chiave = (s) => String(s || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim();
  return (club) => {
    const al = (aliases || {})[chiave(club)], n = normClub(club);
    const t = (al && teams && teams[al]) || perNome[n] || compatto[n.replace(/ /g, '')];
    return t ? { id: t.id, nome: t.nome } : { id: slug(club) || 'SENZA_TEAM', nome: club || '' };
  };
}

// regionali: gare (id di calendario) con un titolo regionale assegnato, che valgono doppio come sul sito; squadra: vedi trovaSquadra
function buildCx(cal, res, corrections = {}, { regionali = new Set(), squadra = (club) => ({ id: slug(club), nome: club || '' }) } = {}) {
  const gare = {};
  for (const g of cal || []) gare[g.fci_id] = g;
  const list = (res || []).map(r => ({ ...r, _pc: 0 }));
  const gruppi = (soloEs) => {
    const m = {};
    for (const r of list) { if (!r.staffetta && parseInt(r.pos, 10) >= 1 && /^ES[12]_/.test(r.cat) === soloEs) ((m[r.gara + '|' + r.cat] ||= {})[r.gruppo] ||= []).push(r); }
    return Object.values(m).map(g => Object.values(g));
  };
  for (const gs of gruppi(true)) {
    const all = gs.flat();
    const disjoint = gs.length > 1 && new Set(all.map(x => parseInt(x.pos, 10))).size === all.length;
    for (const unit of (disjoint ? [all] : gs)) {
      const ps = [...new Set(unit.map(x => parseInt(x.pos, 10)))].sort((a, b) => a - b);
      for (const x of unit) x._pc = ps.indexOf(parseInt(x.pos, 10)) + 1;
    }
  }
  for (const gs of gruppi(false)) {
    const all = gs.flat();
    if (gs.length < 2 || new Set(all.map(x => parseInt(x.pos, 10))).size === all.length) continue;
    const yr = (x) => parseInt((String(x.gruppo).match(/(\d)\s*$/) || [0, 0])[1], 10) || 0;
    // partenza unica con l'ordine d'arrivo vero (SegreteriaGare): vale quello
    const veri = all.every(x => x.arrivo > 0) && new Set(all.map(x => x.arrivo)).size === all.length;
    all.sort((a, b) => veri ? a.arrivo - b.arrivo : (parseInt(a.pos, 10) - parseInt(b.pos, 10)) || (yr(b) - yr(a))).forEach((x, i) => { x._pc = i + 1; });
  }
  const rows = [];
  const calendar = [...new Map((cal || []).filter(g => g.data).map(g => {
    const id = calendarId(g);
    return [id, { id, nome: g.nome, data: g.data, ...classificaGara(g, corrections[id]?.tipo_manifestazione, regionali.has(id)),
      regione: String(g.regione || '').toUpperCase(), luogo: g.luogo || '', categoria: g.categorie_ammesse || g.classe || '' }];
  })).values()];
  for (const r of list) {
    const g = gare[r.gara]; if (!g || !g.data) continue;
    const pos = r._pc || parseInt(r.pos, 10); if (!(pos >= 1)) continue;
    const calId = calendarId(g);
    const base = r.cat.replace(/_[MF]$/, ''), genere = r.cat.endsWith('_F') ? 'F' : 'M';
    const parts = String(r.nome || '').trim().split(/\s+/);
    const classifica = classificaGara(g, corrections[calId]?.tipo_manifestazione, regionali.has(calId));
    const sq = squadra(r.club);
    const punti_base = PUNTI[pos] || 0;
    rows.push({ _cx: true, gara_id: `${calId}_${r.cat}`, nome_gara: g.nome, data: g.data, categoria: CAT_LABEL[base] || base, genere,
      ...classifica, punti_base, punti_effettivi: punti_base * classifica.moltiplicatore, regione: String(g.regione || '').toUpperCase(),
      posizione: pos, cognome: parts.shift() || '', nome: parts.join(' '), atleta_id: r.atleta_id, team: sq.nome, team_id: sq.id, tempo: r.tempo || '', km: '', media: '', ...(r.fonte ? { fonte: r.fonte } : {}) });
  }
  return { rows, calendar };
}

// Riassunto di una stagione (fino a una data compresa) a partire da righe {data, posizione, gara, campionato}
function riassunto(disciplina, stagione, righe) {
  const r = (righe || []).filter(x => x.posizione >= 1);
  if (!r.length) return null;
  const conta = (f) => r.filter(f).length;
  const recenti = [...r].sort((a, b) => String(b.data).localeCompare(String(a.data)));
  const migliori = [...recenti].sort((a, b) => a.posizione - b.posizione);
  return { disciplina, stagione, vittorie: conta(x => x.posizione === 1), podi: conta(x => x.posizione <= 3), piazzamenti_nei_primi_10: conta(x => x.posizione <= 10),
    miglior_piazzamento: migliori[0].posizione, risultati_migliori: migliori.slice(0, 5), ultimo_risultato: recenti[0] };
}

// La stessa cosa in una riga di testo (racconto senza AI)
function frase(nome, s) {
  const pl = (n, uno, tanti) => `${n} ${n === 1 ? uno : tanti}`;
  const dove = s.disciplina === 'strada' ? `su strada nel ${s.stagione}` : `nel ciclocross ${s.stagione}`;
  const cosa = s.podi ? [s.vittorie ? pl(s.vittorie, 'vittoria', 'vittorie') : '', pl(s.podi, 'podio', 'podi')].filter(Boolean).join(' e ') : `miglior piazzamento ${s.miglior_piazzamento}° posto`;
  return `${nome}, ${dove}: ${cosa}.`;
}

// Righe inserite a mano unite all'ordine d'arrivo: tutta la categoria se la FCI non ce l'ha ancora, altrimenti solo i posti che la
// FCI lascia vuoti (nelle internazionali non pubblica gli stranieri). Non per gli Esordienti, rinumerati per anno, ne con piu batterie.
// Uguale a ciclocross.js, unisciManuali.
function completaConManuali(cal, res, manuali) {
  const perCalId = new Map((cal || []).map(g => [calendarId(g), g])), ufficiali = new Map(), extra = [];
  for (const r of res || []) {
    const k = `${r.gara}|${r.cat}`;
    if (!ufficiali.has(k)) ufficiali.set(k, { posti: new Set(), atleti: new Set(), gruppi: new Set() });
    const u = ufficiali.get(k); u.posti.add(String(r.pos)); u.atleti.add(r.atleta_id); u.gruppi.add(r.gruppo || '');
  }
  for (const m of manuali || []) {
    const mm = String(m.gara_id || '').match(/^(.*)_((?:ELI|JUN|AL|ES1|ES2)_[MF])$/);
    const g = mm && perCalId.get(mm[1]);
    if (!g) continue;
    const u = ufficiali.get(`${g.fci_id}|${mm[2]}`);
    if (u && (/^ES/.test(mm[2]) || u.gruppi.size > 1 || u.posti.has(String(m.posizione)) || u.atleti.has(m.atleta_id))) continue;
    extra.push({ gara: g.fci_id, data: g.data, gruppo: u ? [...u.gruppi][0] : '', pos: String(m.posizione), atleta_id: m.atleta_id, nome: `${m.cognome || ''} ${m.nome || ''}`.trim(), club: m.team || '', cat: mm[2], tempo: m.tempo || '', manuale: true });
  }
  return extra.length ? [...(res || []), ...extra] : res;
}

module.exports = { partentiLive, buildCx, completaConManuali, trovaSquadra, riassunto, frase, slug, raceBaseId, calendarId, seasonOfRace };
