// Risultati della strada come li vede la pagina Classifica (app.js: loadAll + processLoadedData + updateRankTable).
// Serve alle grafiche e ai testi condivisi: prima leggevano results_raw.json cosi com'e, senza i risultati inseriti a mano,
// le gare escluse e le correzioni, e Facebook mostrava punti (e a volte un primo in classifica) diversi dal sito.
// Le regole qui sotto sono copiate da app.js: test-classifica-strada.js controlla che restino uguali.

const BASEPTS = { 1:15, 2:12, 3:10, 4:8, 5:6, 6:5, 7:4, 8:3, 9:2, 10:1 };
const NATION_ISO = {
  'ITALIA':'IT','AUSTRIA':'AT','BELGIO':'BE','DANIMARCA':'DK','ESTONIA':'EE',
  'FINLANDIA':'FI','FRANCIA':'FR','GERMANIA':'DE','GRAN BRETAGNA':'GB','REGNO UNITO':'GB',
  'IRLANDA':'IE','LETTONIA':'LV','LITUANIA':'LT','LUSSEMBURGO':'LU','NORVEGIA':'NO',
  'OLANDA':'NL','PAESI BASSI':'NL','POLONIA':'PL','PORTOGALLO':'PT','REPUBBLICA CECA':'CZ',
  'ROMANIA':'RO','SLOVACCHIA':'SK','SLOVENIA':'SI','SPAGNA':'ES','SVEZIA':'SE',
  'SVIZZERA':'CH','UCRAINA':'UA','UNGHERIA':'HU','CROAZIA':'HR','SERBIA':'RS',
  'GRECIA':'GR','TURCHIA':'TR','SAN MARINO':'SM','STATI UNITI':'US','USA':'US',
  'COLOMBIA':'CO','AUSTRALIA':'AU','GIAPPONE':'JP','BIELORUSSIA':'BY','BULGARIA':'BG',
  'CANADA':'CA','NUOVA ZELANDA':'NZ','ARGENTINA':'AR','BRASILE':'BR','MESSICO':'MX','ECUADOR':'EC','CILE':'CL','SUDAFRICA':'ZA',
  'ERITREA':'ER','ETIOPIA':'ET','RUANDA':'RW','MAROCCO':'MA','ALGERIA':'DZ','EGITTO':'EG','ISRAELE':'IL','KAZAKISTAN':'KZ','CINA':'CN',
  'HONG KONG':'HK','COSTA RICA':'CR','VENEZUELA':'VE','URUGUAY':'UY','ISLANDA':'IS','MOLDAVIA':'MD','ALBANIA':'AL','GEORGIA':'GE',
  'ARMENIA':'AM','AZERBAIGIAN':'AZ','BOSNIA ERZEGOVINA':'BA','MACEDONIA DEL NORD':'MK','MONTENEGRO':'ME','CIPRO':'CY','MALTA':'MT',
  'LIECHTENSTEIN':'LI','ANDORRA':'AD','COREA DEL SUD':'KR','INDIA':'IN','TAILANDIA':'TH',
};
const ITALIAN_REGIONS = [
  "TRENTINO ALTO ADIGE", "FRIULI VENEZIA GIULIA", "VALLE D AOSTA", "EMILIA ROMAGNA",
  "ABRUZZO","BASILICATA","CALABRIA","CAMPANIA","LAZIO","LIGURIA","LOMBARDIA",
  "MARCHE","MOLISE","PIEMONTE","PUGLIA","SARDEGNA","SICILIA","TOSCANA",
  "UMBRIA","VENETO","BOLZANO","TRENTO"
];
const REGION_ALIASES = { "VAL D AOSTA": "VALLE D AOSTA", "VAL DAOSTA": "VALLE D AOSTA" };
const ATHLETE_GENDER_FIXES = {
  'ANDREOLI_ALICE':       { genere:'F', categoria:'ES1_F' },
  'DELOGU_GIULIA':        { genere:'F', categoria:'ES2_F' },
  'RENZULLI_GIULIA':      { genere:'F', categoria:'ES1_F' },
  'ABRIONI_ALESSIA':      { genere:'F', categoria:'ES1_F' },
  'CINQUEGRANI_FEDERICA': { genere:'F', categoria:'ES1_F' },
  'POIDOMANI_ELENA':      { genere:'F', categoria:'ES1_F' },
  'FONTANA_GIULIA_MARIA': { genere:'F', categoria:'ES1_F' },
  'SGROI_GIADA':          { genere:'F', categoria:'ES1_F' },
  'DI_PARDO_BEATRICE':    { genere:'F', categoria:'ES1_F' },
  'MANNELLI_MATILDE':     { genere:'F', categoria:'ES1_F' },
  'NARDELLI_GIORGIA':     { genere:'F', categoria:'ES1_F' },
  'LOMBARDI_ELEONORA':    { genere:'F', categoria:'ES1_F' },
  'SFERRAGATTA_EMANUELA': { genere:'F', categoria:'ES2_F' },
  'CIANTI_NOEMI':         { genere:'F', categoria:'ES1_F' },
  'PODDA_MATILDE':        { genere:'F', categoria:'ES1_F' },
  'RICCIARDI_ELISABETTA': { genere:'F', categoria:'AL_F' },
  'BALESTRA_MELISSA':     { genere:'F', categoria:'AL_F' },
  'GEROLI_MAIRA':         { genere:'F', categoria:'ES2_F' },
  'VOLLERO_SUSANNA':      { genere:'F', categoria:'ES1_F' },
  'CANCEDDA_SORAYA':      { genere:'F', categoria:'AL_F' },
  'SOLLA_LINDA':          { genere:'F', categoria:'ES1_F' },
  'RANDAZZO_ERICA':       { genere:'F', categoria:'ES2_F' },
};
const POSTI_GARE_MISTE = {
  '2_TROFEO_MASTANTUONI_SPORT_CITTA_DI_ROTONDI_GARA_UNICA_2026-09-27_ES1_F|SFERRAGATTA_EMANUELA': 2,
  '10_COPPA_CITTA_DI_SILIQUA_GARA_UNICA_2026-09-20_ES1_F|SOLLA_LINDA': 1,
  'TROFEO_UNIONE_DEI_COMUNI_PARTE_MONTIS_GARA_UNICA_2026-09-06_ES1_F|SOLLA_LINDA': 1,
  'TROFEO_FOLK_FESTA_2026_GARA_UNICA_2026-07-19_ES1_F|SOLLA_LINDA': 1,
  '1_TROFEO_CITTA_DI_SAN_SALVATORE_TELESINO_2026-07-12_ES1_F|SFERRAGATTA_EMANUELA': 1,
  '1_TROFEO_CITTA_DI_SAN_SALVATORE_TELESINO_2026-07-12_ES1_F|MAZZA_CARMEN': 6,
  'TROFEO_OZIERESE_GARA_UNICA_2026-07-12_ES1_F|SOLLA_LINDA': 1,
  '2_COPPA_CITTA_DI_VILLANOVA_MONTELEONE_GARA_UNICA_2026-06-28_ES1_F|SOLLA_LINDA': 1,
  'COPPA_BARORE_GIAGU_GARA_UNICA_CAMPIONATO_REGIONALE_STRADA_2026-06-14_ES1_F|SOLLA_LINDA': 2,
  '10_TROFEO_ILARIO_ORMEZZANO_SAI_2026-06-14_ES1_F|GEROLI_MAIRA': 2,
  'MEMORIAL_GUGLIELMO_BONATI_2026-06-02_ES1_F|VOLLERO_SUSANNA': 2,
  '72_COPPA_MONTORO_GARA_UNICA_2026-05-31_ES1_F|SFERRAGATTA_EMANUELA': 2,
  'COPPA_CITTA_DI_SERRAMANNA_GARA_UNICA_2026-05-31_ES1_F|SOLLA_LINDA': 1,
  'COPPA_CITTA_DI_SERRAMANNA_GARA_UNICA_2026-05-31_ES2_F|CANCEDDA_SORAYA': 1,
  'COPPA_COMUNE_DI_LOIRI_PORTO_SAN_PAOLO_GARA_UNICA_2026-05-17_ES1_F|SOLLA_LINDA': 1,
  'MEMORIAL_QUIRINO_FARRIS_GARA_UNICA_2026-05-10_ES1_F|SOLLA_LINDA': 1,
  '25_MEMORIAL_DIRIGENTI_DEL_PEDALE_RIMINESE_2026-05-10_ES1_F|DI_PARDO_BEATRICE': 2,
  '1_COPPA_DELLE_BORGATE_GARA_UNICA_2026-05-03_ES1_F|SOLLA_LINDA': 1,
  '19_TROFEO_MG_TUNING_GARA_UNICA_2026-04-26_ES1_F|SOLLA_LINDA': 1,
  '19_TROFEO_MG_TUNING_GARA_UNICA_2026-04-26_ES2_F|CANCEDDA_SORAYA': 1,
  'TROFEO_CITTA_DI_GUSPINI_GARA_UNICA_2026-04-12_ES1_F|SOLLA_LINDA': 1,
  'TROFEO_DI_PASQUA_GARA_UNICA_2026-04-04_ES2_F|RANDAZZO_ERICA': 2,
  'COPPA_CITTA_DI_OLBIA_GARA_UNICA_2026-03-29_ES1_F|SOLLA_LINDA': 1,
  'COPPA_CITTA_DI_OLBIA_GARA_UNICA_2026-03-29_ES2_F|CANCEDDA_SORAYA': 1,
};
const SURNAME_PARTICLES = new Set([
  'DI','DE','DA','DEL','DELL','DELLA','DELLE','DELLO','DELLI','DEI','DEGLI',
  'DAL','DALL','DALLA','DALLE','DALLO','DAGLI','DALLI','LO','LA','LE','LI',
  'DU','DES','SAN','SANTA','SANTO','SANT','MC','MAC','VAN','VON','DER','TEN','TER'
]);
const _FEMALE_GIVEN_NAMES = new Set([
  'SOFIA','GIULIA','AURORA','GINEVRA','ALICE','EMMA','GIORGIA','GRETA','BEATRICE','VITTORIA',
  'MATILDE','NICOLE','ANNA','SARA','MARTINA','CHIARA','REBECCA','ALESSIA','BIANCA','CAMILLA',
  'ELENA','LUDOVICA','GAIA','ARIANNA','VIOLA','NOEMI','RACHELE','EMILY','ELISA','CARLOTTA',
  'FEDERICA','ALESSANDRA','ELISABETTA','LUCIA','VALENTINA','SILVIA','FRANCESCA','MARTA','ILARIA',
  'IRENE','SERENA','LAURA','ANGELA','ROBERTA','CRISTINA','SIMONA','PAOLA','MICHELA',
  'BARBARA','DANIELA','ELEONORA','MELISSA','JASMINE','ASIA','DILETTA','MIRIAM','ERIKA','VERONICA',
  'SABRINA','DEBORA','SAMUELA','SAMANTHA','VANESSA','AMBRA','AZZURRA','CELESTE','IRIS','PERLA',
  'STELLA','LUNA','NINA','CECILIA','COSTANZA','DIANA','ILENIA','ISABEL','ISABELLA','KATIA',
  'LETIZIA','LIVIA','MANUELA','MARGHERITA','MARIKA','MIA','NADIA','OTTAVIA','PRISCILLA','RAFFAELLA',
  'ROSA','ROSSELLA','SABINA','SELENE','TANIA','TIZIANA','ZOE','CARMEN','EMANUELA','SORAYA','GIADA',
  'SONIA','MILENA','LOREDANA','GIOIA','LAVINIA','ANITA','EVA','ALMA',
  'LINDA','ERICA','MAIRA','SUSANNA',
]);
const _GARA_FIELD_ALIASES = { nome: ['nome_gara', 'gara'], cat: ['categoria', 'cat'] };
const TIPI_GARA = { regionale: 1, nazionale: 2, internazionale: 3, campionato_regionale: 2, campionato_italiano: 3 };   // tipo -> moltiplicatore (multFromType)

function nationIso(teamName) {
  if (!teamName) return null;
  let u = String(teamName).toUpperCase().trim();
  u = u.replace(/\s+NATIONAL\s+TEAM$/, '').replace(/^NAZIONALE\s+/, '').trim();
  if (u === 'PARALIMPICA') u = 'ITALIA'; // Nazionale Paralimpica Italiana
  return NATION_ISO[u] || null;
}
function isSelectionTeamName(t) {
  if (!t) return false;
  if (nationIso(t)) return true;
  const u = t.toUpperCase().trim();
  if (ITALIAN_REGIONS.some(r => u === r)) return true;
  if (/^(SELEZIONE|NAZIONALE|CT ITALIA|UNDER|REGIONALE)/.test(u)) return true;
  return false;
}
function normalizeRegion(s) {
  if (!s) return '';
  const t = s.toUpperCase().trim().replace(/'/g, '');
  if (REGION_ALIASES[t]) return REGION_ALIASES[t];
  // Ordina per lunghezza discendente: le più lunghe prima (EMILIA ROMAGNA prima di EMILIA)
  for (const reg of ITALIAN_REGIONS) {
    if (t.startsWith(reg)) return reg;
  }
  return t;
}
function fixCompoundSurname(cognome, nome) {
  let c = (cognome == null ? '' : String(cognome)).trim();
  let n = (nome    == null ? '' : String(nome)).trim();
  if (!c || !n) return { cognome: c, nome: n };
  const cWords = c.split(/\s+/);
  const nWords = n.split(/\s+/);
  const isParticle = w => SURNAME_PARTICLES.has(w.replace(/['’]/g, '').toUpperCase());
  let guard = 0;
  // Finché il "cognome" è composto SOLO da particelle, sposta la prima
  // parola del nome dentro al cognome (lasciando almeno una parola al nome).
  while (nWords.length >= 2 && cWords.every(isParticle) && guard < 4) {
    cWords.push(nWords.shift());
    guard++;
  }
  return { cognome: cWords.join(' '), nome: nWords.join(' ') };
}
function _catBand(code) {
  const b = String(code || '').replace(/_[MF]$/, '');
  return (b === 'ES1' || b === 'ES2') ? 'ES' : b;
}
function _applyGaraCorrection(row, fields) {
  for (const [field, value] of Object.entries(fields)) {
    const targets = _GARA_FIELD_ALIASES[field] || [field];
    for (const t of targets) if (t in row) row[t] = value;
  }
}

// gara_id senza categoria e genere finali = id della gara in calendario (nella maggior parte dei casi)
const toCalId = id => String(id || '').replace(/_[A-Z0-9]+_[MF]$/, '');

// Gara in calendario di un risultato: stesso id, oppure stesso giorno e stesso nome a meno di edizione, spazi e parole in coda
// ("33 Trofeo Pro Loco" / "33 Trofeo Proloco"). Se piu gare combaciano ma in regioni diverse, nessuna.
function cercaInCalendario(cal) {
  const perId = new Map(cal.map(g => [g.id, g])), perGiorno = {}, memo = new Map();
  const nome = id => toCalId(id).replace(/_\d{4}-\d{2}-\d{2}.*$/, '').replace(/^\d+_/, '').replace(/_/g, '');
  for (const g of cal) if (g.id && g.data) (perGiorno[g.data] ||= []).push([nome(g.id), g]);
  return r => {
    const id = r.gara_id || '';
    if (!memo.has(id)) {
      const n = nome(id);
      const simili = (perGiorno[r.data] || []).filter(([c]) => Math.min(c.length, n.length) >= 8 && (c.startsWith(n) || n.startsWith(c))).map(([, g]) => g);
      memo.set(id, perId.get(id) || perId.get(toCalId(id)) || (new Set(simili.map(g => normalizeRegion(g.regione))).size === 1 ? simili[0] : null));
    }
    return memo.get(id);
  };
}

// Categoria di appartenenza degli atleti (gare promiscue): la fascia in cui hanno piu risultati, a parita la piu recente
function categorieAtleti(rows) {
  const cnt = {}, last = {}, best = {}, out = {};
  for (const r of rows) {
    if (!r.atleta_id || !r.gara_id || !r.data) continue;
    const m = r.gara_id.match(/_((?:ELI|JUN|AL|ES1|ES2)_[MF])$/);
    if (!m) continue;
    const g = r.genere === 'F' ? 'F' : r.genere === 'M' ? 'M' : m[1].slice(-1);
    const code = m[1].slice(0, -1) + g;
    const k = r.atleta_id + '|' + _catBand(code) + '|' + g;
    cnt[k] = (cnt[k] || 0) + 1;
    if (!last[k] || r.data >= last[k].d) last[k] = { d: r.data, code };
  }
  for (const k of Object.keys(cnt)) {
    const aid = k.split('|')[0], cand = { n: cnt[k], d: last[k].d, code: last[k].code }, cur = best[aid];
    if (!cur || cand.n > cur.n || (cand.n === cur.n && cand.d > cur.d)) best[aid] = cand;
  }
  for (const [aid, v] of Object.entries(best)) out[aid] = v.code;
  return out;
}

// Classifica in cui conta il risultato (getRankingFileCode)
function codiceClassifica(r, casa) {
  const fix = ATHLETE_GENDER_FIXES[r.atleta_id];
  const m = String(r.gara_id || '').match(/_([A-Z0-9]+)_([MF])$/);
  if (m) {
    const base = m[1].startsWith('AL') ? 'AL' : m[1];
    const g = r.genere === 'F' ? 'F' : r.genere === 'M' ? 'M' : m[2];
    const home = casa[r.atleta_id];
    if (home && home.endsWith('_' + g) && _catBand(home) !== _catBand(`${base}_${g}`)) return home;
    return g === 'M' && fix ? fix.categoria : `${base}_${g}`;
  }
  if (fix) return fix.categoria;
  return /^[A-Z0-9]+_[MF]$/.test(r.categoria || '') ? r.categoria : null;
}

// Rifa posizioni e punti della gara femminile unendo chi c'era gia (`gia`) e chi arriva dalla gara mista (`arrivate`, in ordine)
function unisciGaraFemminile(gia, arrivate) {
  const ordine = [...gia].sort((a, b) => a.posizione - b.posizione);
  for (const r of arrivate) {
    const posto = gia.length ? POSTI_GARE_MISTE[r.gara_id + '|' + r.atleta_id] : 0;
    if (posto) ordine.splice(posto - 1, 0, r); else ordine.push(r);
  }
  ordine.forEach((r, i) => { r.posizione = i + 1; r.punti_effettivi = (BASEPTS[i + 1] || 0) * (r.moltiplicatore || 1); });
}

// Gare miste pubblicate tutte al maschile: le ragazze passano nella loro gara e posizioni e punti si rifanno per genere
function dividiGareMiste(rows) {
  const perGara = new Map();
  for (const r of rows) if (r.gara_id) (perGara.get(r.gara_id) || perGara.set(r.gara_id, []).get(r.gara_id)).push(r);
  const donna = r => r.genere === 'F' || fixCompoundSurname(r.cognome, r.nome).nome.toUpperCase().split(/\s+/).some(t => _FEMALE_GIVEN_NAMES.has(t));
  for (const [gid, righe] of perGara) {
    if (!/_M$/.test(gid)) continue;
    const f = new Set(righe.filter(donna));
    if (!f.size || f.size === righe.length) continue;
    for (const r of f) { r.genere = 'F'; r.gara_id = gid.replace(/_M$/, '_F'); }
    const ranked = righe.filter(x => Number.isFinite(x.posizione)).sort((a, b) => a.posizione - b.posizione);
    ranked.filter(r => r.genere !== 'F').forEach((r, i) => { r.posizione = i + 1; r.punti_effettivi = (BASEPTS[i + 1] || 0) * (r.moltiplicatore || 1); });
    unisciGaraFemminile((perGara.get(gid.replace(/_M$/, '_F')) || []).filter(r => Number.isFinite(r.posizione)), ranked.filter(r => r.genere === 'F'));
  }
}

// Squadra mostrata in classifica: il club attuale; chi risulta in una selezione (regione, nazionale) torna al club con cui ha corso di piu
function squadraAtleta(a, teams, nomiSquadre) {
  let team = nomiSquadre[a.team_id] || a.team_attuale || '', team_id = a.team_id || '';
  if (isSelectionTeamName(team)) {
    const n = {};
    for (const r of a.risultati || []) if (r.team && !isSelectionTeamName(r.team)) n[r.team] = (n[r.team] || 0) + 1;
    const best = Object.entries(n).sort((x, y) => y[1] - x[1])[0];
    if (best) { team = best[0]; team_id = Object.values(teams).find(t => t.nome === team)?.id || team_id; }
  }
  return { team, team_id };
}

// Anno della stagione di un elenco di risultati: quello della gara piu recente ('' se l'elenco e vuoto)
const annoInVista = (results) => (results || []).reduce((m, r) => (String(r.data || '') > m ? String(r.data) : m), '').slice(0, 4);

// Restituisce { rows, calendar, squadre }: copie, i dati letti non si toccano. In ogni riga `codice` e la classifica in cui conta.
function risultatiStrada({ results, calendar, athletes, teams, escluse = [], correzioni = {}, correzioniRisultati = {}, nomiSquadre = {}, manuali = [], squadreAtleti = {}, roster = {} }) {
  athletes = athletes || {}; teams = teams || {};
  const fuori = new Set(escluse);
  const cal = (calendar || []).filter(g => !fuori.has(g.id)).map(g => ({ ...g }));
  for (const g of cal) if (correzioni[g.id]) _applyGaraCorrection(g, correzioni[g.id]);

  let rows = (results || []).filter(r => !fuori.has(r.gara_id)).map(r => ({ ...r }));
  for (const r of rows) {
    if (correzioni[r.gara_id]) _applyGaraCorrection(r, correzioni[r.gara_id]);
    const c = correzioniRisultati[`${r.atleta_id}|${r.data}`];
    if (c) _applyGaraCorrection(r, c);
    if (nomiSquadre[r.team_id]) r.team = nomiSquadre[r.team_id];
  }

  // risultati inseriti a mano: valgono se la FCI non ha ancora quello dello stesso atleta nello stesso giorno
  const gia = new Set(rows.filter(r => r.atleta_id && r.data).map(r => `${r.atleta_id}|${r.data}`));
  // (solo quelli della stagione: a cavallo d'anno in tabella ci sono le gare di due stagioni)
  const anno = annoInVista(results);
  const aMano = manuali.filter(r => r.tipo !== 'pista' && (!anno || !r.data || String(r.data).startsWith(anno)) && !(r.atleta_id && r.data && gia.has(`${r.atleta_id}|${r.data}`)));
  const posti = new Set(aMano.map(r => `${r.gara_id}|${r.posizione}`));
  rows = rows.filter(r => r.tipo !== 'pista' && !posti.has(`${r.gara_id}|${r.posizione}`))
    .concat(aMano.map(r => ({ ...r, tipo: r.tipo || 'regionale', moltiplicatore: r.moltiplicatore || 1, punti_effettivi: r.punti_effettivi || 0 })));

  for (const r of rows) {
    const fix = ATHLETE_GENDER_FIXES[r.atleta_id];
    if (fix) { r.genere = fix.genere; if (r.categoria?.endsWith('_M')) r.categoria = r.categoria.replace('_M', '_F'); }
  }
  dividiGareMiste(rows);

  const inCalendario = cercaInCalendario(cal);
  const casa = categorieAtleti(rows);
  for (const r of rows) {
    const a = athletes[r.atleta_id];
    Object.assign(r, fixCompoundSurname(a?.cognome || r.cognome, a?.nome ?? r.nome));
    r.codice = codiceClassifica(r, casa);
    const g = inCalendario(r);
    r.regione = normalizeRegion(r.regione);
    if (!ITALIAN_REGIONS.includes(r.regione) && g?.regione) r.regione = normalizeRegion(g.regione);
    // tipo di gara scelto dall'admin ("tipo" oppure "tipo|moltiplicatore"): rifa i punti
    const [tipo, mult] = String(correzioni[toCalId(r.gara_id)]?.tipo_manifestazione || correzioni[g?.id]?.tipo_manifestazione || '').split('|');
    if (TIPI_GARA[tipo]) {
      const base = Number(r.punti_base ?? (Number(r.punti_effettivi) || 0) / (Number(r.moltiplicatore) || 1));
      const m = Number(mult) || TIPI_GARA[tipo];
      Object.assign(r, { tipo, moltiplicatore: m, campionato_regionale: tipo === 'campionato_regionale', campionato_italiano: tipo === 'campionato_italiano', punti_effettivi: base * m });
    }
  }

  // squadre: quella attuale dell'atleta e quella scelta a mano dall'admin, che si porta dietro anche i risultati
  const squadre = {};
  // (roster: atleti che la FCI non ha, presi da ProCyclingStats o aggiunti a mano)
  for (const [tid, t] of Object.entries(roster)) if (tid !== '_SENZA_TEAM_' && !t.senzaTeam) {
    for (const a of t.atleti || []) squadre[a.atleta_id] = { team_id: tid, team: nomiSquadre[tid] || teams[tid]?.nome || t.nome || tid };
  }
  for (const id of new Set(rows.map(r => r.atleta_id))) if (athletes[id]) squadre[id] = squadraAtleta(athletes[id], teams, nomiSquadre);
  for (const [id, ov] of Object.entries(squadreAtleti)) {
    if (ov.passata) continue;   // scelta di una stagione passata: l'atleta ha cambiato club
    const nuovo = String(ov.team_id || '').trim();
    if (!nuovo || !squadre[id] || squadre[id].team_id === nuovo) continue;
    squadre[id] = { team_id: nuovo, team: nomiSquadre[nuovo] || teams[nuovo]?.nome || String(ov.team || '').trim() || nuovo };
    for (const r of rows) if (r.atleta_id === id) Object.assign(r, squadre[id]);
  }
  return { rows, calendar: cal, squadre };
}

// Classifica (updateRankTable): codiceDi(riga) = categoria in cui conta. A parita di vittorie, chi ha vinto piu di recente.
function classifica(rows, { codice, regione = '', mese = '', view = 'atleti', sort = 'punti', squadre = {}, codiceDi = r => r.codice }) {
  const agg = {}, ultima = {}, reg = normalizeRegion(regione);
  for (const r of rows) {
    if (codiceDi(r) !== codice) continue;
    if (view === 'team' && isSelectionTeamName(r.team)) continue;
    const key = view === 'team' ? (r.team_id || r.team) : r.atleta_id;
    if (!key) continue;
    if (r.posizione === 1 && r.data > (ultima[key] || '')) ultima[key] = r.data;
    if (reg && normalizeRegion(r.regione) !== reg) continue;
    if (mese && (r.data || '').split('-')[1] !== mese) continue;
    const x = agg[key] ||= view === 'team'
      ? { key, team_id: r.team_id, team: r.team, punti: 0, wins: 0 }
      : { key, atleta_id: key, cognome: r.cognome, nome: r.nome, team: squadre[key]?.team || r.team, punti: 0, wins: 0 };
    x.punti += r.punti_effettivi || 0;
    if (r.posizione === 1) x.wins++;
  }
  const lista = Object.values(agg).sort((a, b) => b.punti - a.punti);
  if (sort === 'vittorie') lista.sort((a, b) => b.wins - a.wins || (ultima[b.key] || '').localeCompare(ultima[a.key] || ''));
  return lista.map(({ key, ...r }, i) => ({ ...r, pos: i + 1, score: sort === 'vittorie' ? r.wins : r.punti }));
}

// Numeri della stagione di un atleta o di un team, gli stessi della sua pagina (anteprime dei link): la categoria in cui
// ha piu punti, posizione in classifica, vittorie, piazzamenti. null se quest'anno non ha risultati su strada.
function numeriStagione(dati, tipo, id) {
  const campo = tipo === 'team' ? 'team_id' : 'atleta_id', perCat = {};
  for (const r of dati.rows) if (r[campo] === id && r.codice) (perCat[r.codice] ||= []).push(r);
  const punti = c => perCat[c].reduce((n, r) => n + (r.punti_effettivi || 0), 0);
  const codice = Object.keys(perCat).sort((a, b) => punti(b) - punti(a) || perCat[b].length - perCat[a].length)[0];
  if (!codice) return null;
  // squadre: nelle prove a squadre piu corridori hanno lo stesso piazzamento, che vale una volta sola
  const viste = new Set(), righe = perCat[codice].filter(r => { const k = `${r.gara_id}|${r.posizione}`; return tipo !== 'team' || (!viste.has(k) && viste.add(k)); });
  const fra = (a, b) => righe.filter(r => Number(r.posizione) >= a && Number(r.posizione) <= b).length;
  const lista = classifica(dati.rows, { codice, view: tipo === 'team' ? 'team' : 'atleti', squadre: dati.squadre });
  const voce = lista.find(x => (tipo === 'team' ? x.team_id : x.atleta_id) === id);
  return { codice, punti: voce ? voce.punti : punti(codice), pos: voce && voce.punti > 0 ? voce.pos : null, team: voce?.team || '',
    p1: fra(1, 1), p2: fra(2, 2), p3: fra(3, 3), p4_10: fra(4, 10), gare: new Set(righe.map(r => r.gara_id)).size,
    corridori: new Set(perCat[codice].map(r => r.atleta_id).filter(Boolean)).size };
}

module.exports = { annoInVista, risultatiStrada, classifica, numeriStagione, normalizeRegion, _interni: { categorieAtleti, codiceClassifica, isSelectionTeamName, fixCompoundSurname, BASEPTS, NATION_ISO, ITALIAN_REGIONS, REGION_ALIASES, ATHLETE_GENDER_FIXES, SURNAME_PARTICLES, _FEMALE_GIVEN_NAMES, POSTI_GARE_MISTE, unisciGaraFemminile, TIPI_GARA } };
