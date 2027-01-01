'use strict';
// REDAZIONE SOCIAL (privata): prepara proposte per Instagram dai risultati e dal calendario del sito.
// Nulla esce da solo: ogni proposta va approvata e poi pubblicata con un pulsante. I calcoli e i controlli sono nel codice (gratis);
// l'AI, solo a richiesta, riscrive il testo. Le immagini si disegnano nel browser (redazione-social.js nella radice).
const crypto = require('crypto');
const RIC = require('./richieste-social');
const KEY = 'redazione_social';
const LIMITE_AI_USD = 3;                      // al mese, dentro il limite generale della Redazione
const MAX_TESTO = 2200, MAX_HASHTAG = 30;     // limiti di Instagram
const PER_IMMAGINE = 9, MAX_ELENCHI = 9;      // copertina + 9 elenchi = 10 immagini
const CAT = { ELI_M: 'Elite-Under 23', ELI_F: 'Donne Elite-Under 23', JUN_M: 'Juniores', JUN_F: 'Donne Juniores', AL_M: 'Allievi', AL_F: 'Allieve',
  ES2_M: 'Esordienti 2° anno', ES2_F: 'Donne Esordienti 2° anno', ES1_M: 'Esordienti 1° anno', ES1_F: 'Donne Esordienti 1° anno' };
const ORDINE = Object.keys(CAT);
const GIORNI = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const PROVINCE = new Set('AG AL AN AO AP AQ AR AT AV BA BG BI BL BN BO BR BS BT BZ CA CB CE CH CL CN CO CR CS CT CZ EN FC FE FG FI FM FR GE GO GR IM IS KR LC LE LI LO LT LU MB MC ME MI MN MO MS MT NA NO NU OR PA PC PD PE PG PI PN PO PR PT PU PV PZ RA RC RE RG RI RM RN RO SA SI SO SP SR SS SU SV TA TE TN TO TP TR TS TV UD VA VB VC VE VI VR VT VV'.split(' '));
const PARTICELLE = new Set('DI DE DA DEL DELL DELLA DELLE DELLO DEI DEGLI DAL DALL DALLA DALLE LO LA LE LI SAN SANTA VAN VON DER'.split(' '));

const shift = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const gSett = iso => new Date(iso + 'T12:00:00Z').getUTCDay();
const giorno = (iso, sett) => `${sett ? GIORNI[gSett(iso)] + ' ' : ''}${Number(iso.slice(8))}${Number(iso.slice(8)) === 1 ? '°' : ''} ${MESI[Number(iso.slice(5, 7)) - 1]}`;
const oggiIt = (d = new Date()) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
const tc = s => String(s || '').toLowerCase().replace(/(^|[\s'’/(-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()).replace(/\s+/g, ' ').trim();
const MINUSCOLE = /(?<=\S\s)(Di|Del|Della|Delle|Dello|Dei|Degli|Da|Dal|Dalla|A|Al|Alla|Ai|Sul|Sulla|In|E|Ed|Con|Per)(?=\s)/g;
const tcLuogo = s => tc(s).replace(MINUSCOLE, m => m.toLowerCase()).replace(/\b(Dell|All|Dall|Sull)(?=['’])/g, (m, a, i) => (i ? m.toLowerCase() : m)).replace(/([aeiou])'(?=\s|$)/g, (m, v) => ({ a: 'à', e: 'è', i: 'ì', o: 'ò', u: 'ù' })[v]);
const norm = t => String(t || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z]+/g, ' ').trim();
const chiaveNome = n => norm(n).split(' ').sort().join(' ');
const catOf = r => { const m = String(r.gara_id || '').match(/_(ELI|JUN|AL|ES1|ES2)_([MF])$/); return m ? `${m[1]}_${m[2]}` : null; };
const giovanissimi = cod => /^(ES1|ES2|AL)_/.test(cod || '');
const firma = d => crypto.createHash('sha1').update(JSON.stringify(d)).digest('hex').slice(0, 16);

// "DI" + "MEO SARA" -> Sara Di Meo. Se non si capisce dove finisce il cognome si lascia l'ordine dei risultati (cognome prima): mai tirare a indovinare.
function nomeAtleta(r, atleti) {
  const a = (atleti || {})[r.atleta_id], intero = `${r.cognome || ''} ${r.nome || ''}`.replace(/\s+/g, ' ').trim();
  if (a && a.nome && a.cognome && !norm(a.cognome).split(' ').every(w => PARTICELLE.has(w)) && chiaveNome(a.cognome + ' ' + a.nome) === chiaveNome(intero)) return tc(`${a.nome} ${a.cognome}`);
  const p = intero.split(' ');
  if (p.length === 2) return tc(`${p[1]} ${p[0]}`);
  if (p.length === 3 && PARTICELLE.has(p[0].replace(/['’]/g, ''))) return tc(`${p[2]} ${p[0]} ${p[1]}`);
  if (!r._cx && r.nome && r.cognome && !PARTICELLE.has(String(r.cognome).replace(/['’]/g, ''))) return tc(`${r.nome} ${r.cognome}`);
  return tc(intero);
}
function luogoBreve(l) {
  let s = String(l || '').replace(/\s+/g, ' ').trim();
  const m = s.match(/^(.*?)[\s(-]+([A-Z]{2})\)?$/); if (m && PROVINCE.has(m[2])) s = m[1].trim();
  if (/\s-\s/.test(s)) s = s.split(/\s-\s/).pop();
  return tcLuogo(s.replace(/^(FRAZ(IONE)?|LOC(ALIT[AÀ]'?)?)\.?\s+/i, ''));
}
const nomeGara = n => tcLuogo(String(n || '').replace(/["“”]/g, '').replace(/[_]/g, ' ').replace(/(\d)\s*[\^ª°]\s*/g, '$1° ').replace(/^GARA (NAZIONALE|REGIONALE) CICLOCROSS\s*-?\s*/i, '')).replace(/\bCx\b/g, 'CX').replace(/\bGp\b/g, 'GP');
const squadra = t => String(t || '').replace(/\s+/g, ' ').replace(/^(A\.?\s?S\.?\s?D\.?|ASD)\s+/i, '').trim();
const FONTI = { segreteriagare: 'SegreteriaGare', 'trevisomtb.it': 'Treviso MTB', 'mtbonline.it': 'MTB Online', 'cyclocross24.com': 'Cyclocross24', 'giro delle regioni': 'Giro delle Regioni' };
const fontiDi = righe => [...new Set(righe.map(r => (r._cx ? (r.fonte ? FONTI[r.fonte] || r.fonte : 'FCI') : (r._origine ? 'Italia Cycling Stats' : 'FCI'))))].sort();

// risultati individuali utilizzabili: niente staffette, squadre, righe senza categoria o atleti esclusi
function utili(righe, esclusi) {
  const no = new Set((esclusi || []).map(chiaveNome));
  return (righe || []).filter(r => r.data && r.atleta_id && r.nome && r.cognome && Number(r.posizione) > 0 && catOf(r) && r.tipo !== 'pista' && !r.staffetta
    && !/TEAM[_ ]RELAY|STAFFETTA|CRONO(METRO)?[ _-]*(A )?SQUADRE/i.test(r.gara_id + ' ' + r.nome_gara) && !no.has(chiaveNome(r.cognome + ' ' + r.nome)));
}

// filtri di una richiesta: categorie e regione, con la scritta che li racconta
const GRUPPI = { ELI: 'Elite e Under 23', JUN: 'Juniores', AL: 'Allievi', ES2: 'Esordienti 2° anno', ES1: 'Esordienti 1° anno' };
const baseGara = id => String(id || '').replace(/_(ELI|JUN|AL|ES1|ES2)_[MF]$/, '');
function scrittaFiltro({ cats, regione } = {}) {
  let c = '';
  if (cats && cats.length) {
    const sessi = new Set(cats.map(x => x.slice(-1))), gr = Object.keys(GRUPPI).filter(g => cats.some(x => x.startsWith(g + '_')));
    c = cats.length === 1 ? CAT[cats[0]] : gr.length === 5 ? (sessi.size === 1 ? (sessi.has('F') ? 'Donne' : 'Uomini') : '') : gr.map(g => GRUPPI[g]).join(', ') + (sessi.size === 1 && sessi.has('F') ? ' donne' : '');
  }
  return [c, regione].filter(Boolean).join(' · ');
}
const inRegione = (r, regione) => !regione || norm(r).startsWith(norm(regione)) || (!!norm(r) && norm(regione).startsWith(norm(r)));

// ---------- 1. i vincitori del weekend ----------
function datiWeekend({ righe, calendario, atleti, oggi, esclusi, fine, richiesta }) {
  const q = richiesta || {}, cal = new Map((calendario || []).map(c => [c.id, c]));
  const vinte = utili(righe, esclusi).filter(r => Number(r.posizione) === 1 && (!q.cats || q.cats.includes(catOf(r))) && inRegione(r.regione || (cal.get(baseGara(r.gara_id)) || {}).regione, q.regione));
  if (q.al) fine = q.al;
  let dom = fine || shift(oggi, -gSett(oggi));
  if (!fine) { let ok = false; for (let i = 0; i < 2 && !ok; i++) { ok = vinte.some(r => r.data >= shift(dom, -1) && r.data <= dom && r.data <= oggi); if (!ok) dom = shift(dom, -7); } if (!ok) return null; }
  const sab = q.dal || shift(dom, -1), visti = new Set();
  const scelte = vinte.filter(r => r.data >= sab && r.data <= dom).filter(r => { const k = r.gara_id + '|' + r.atleta_id; return !visti.has(k) && visti.add(k); });
  if (!scelte.length) return null;
  const vincitori = scelte.map(r => {
    const cod = catOf(r), c = cal.get(r.gara_id.replace(/_(ELI|JUN|AL|ES1|ES2)_[MF]$/, '')) || {};
    return { cod, nome: nomeAtleta(r, atleti), luogo: luogoBreve(c.luogo) || nomeGara(r.nome_gara), regione: tc(r.regione || c.regione), data: r.data, disc: r._cx ? 'cx' : 'strada', team: giovanissimi(cod) ? '' : squadra(r.team) };
  }).sort((a, b) => ORDINE.indexOf(a.cod) - ORDINE.indexOf(b.cod) || a.data.localeCompare(b.data) || a.luogo.localeCompare(b.luogo) || a.nome.localeCompare(b.nome));
  const luoghi = [...new Map(vincitori.map(v => [v.luogo + '|' + v.data, { luogo: v.luogo, regione: v.regione, data: v.data }])).values()];
  return { dal: vincitori.reduce((m, v) => (v.data < m ? v.data : m), dom), al: vincitori.reduce((m, v) => (v.data > m ? v.data : m), sab), fine: dom,
    discipline: [...new Set(vincitori.map(v => v.disc))].sort(), totale: vincitori.length, mostrati: Math.min(vincitori.length, PER_IMMAGINE * MAX_ELENCHI), luoghi, vincitori, fonti: fontiDi(scelte), ...(scrittaFiltro(q) ? { filtro: scrittaFiltro(q) } : {}) };
}

// ---------- 2. il numero della settimana: vittorie stagionali di chi ha appena vinto. Solo Elite/Under 23 e Juniores ----------
function datiNumero({ righe, calendario, atleti, oggi, esclusi, scelta, libera, stagioneCx }) {
  const u = utili(righe, esclusi).filter(r => r.data <= oggi && !giovanissimi(catOf(r)));
  const cal = new Map((calendario || []).map(c => [c.id, c])), anno = oggi.slice(0, 4), per = new Map();
  for (const r of u) {
    if (Number(r.posizione) !== 1 || (!r._cx && r.data.slice(0, 4) !== anno)) continue;
    const k = r.atleta_id + '|' + (r._cx ? 'cx' : 'strada'); if (!per.has(k)) per.set(k, new Map());
    per.get(k).set(r.gara_id, r);
  }
  const cand = [...per.entries()].map(([id, m]) => ({ id, v: [...m.values()].sort((a, b) => a.data.localeCompare(b.data)) }))
    .filter(c => c.v.length >= 2 && (libera ? c.id.split('|')[0] === scelta : c.v[c.v.length - 1].data >= shift(oggi, -8)))
    .sort((a, b) => b.v.length - a.v.length || b.v[b.v.length - 1].data.localeCompare(a.v[a.v.length - 1].data) || a.id.localeCompare(b.id));
  if (!cand.length) return null;
  const c = cand.find(x => x.id === scelta) || cand[0], ult = c.v[c.v.length - 1], cod = catOf(ult);
  return { scelto: c.id, numero: c.v.length, nome: nomeAtleta(ult, atleti), cod, categoria: CAT[cod], team: squadra(ult.team), disc: ult._cx ? 'cx' : 'strada', stagione: ult._cx ? String(stagioneCx || '') : anno, al: ult.data,
    vittorie: c.v.map(r => ({ data: r.data, luogo: luogoBreve((cal.get(r.gara_id.replace(/_(ELI|JUN)_[MF]$/, '')) || {}).luogo) || nomeGara(r.nome_gara) })),
    altri: cand.slice(0, 6).map(x => ({ id: x.id, nome: nomeAtleta(x.v[x.v.length - 1], atleti), numero: x.v.length })), fonti: fontiDi(c.v) };
}

// ---------- 3. dove si corre: solo gare, date e luoghi. Mai nomi di atleti ----------
const AGONISTI = /ESORD|ALLIEV|JUNIOR|UNDER|\bU23|ELITE|OPEN|GIOVAN|TUTTE LE CAT|AGONIST/i;
function datiDove({ calendario, oggi, dal, al, richiesta }) {
  const q = richiesta || {};
  const gare = (a, b) => {
    const m = new Map();
    for (const c of calendario || []) {
      if (!c.data || c.data < a || c.data > b || !c.nome || c.nome.trim() === '-' || /POSTICIPAT|ANNULLAT|RINVIAT|SOSPES/i.test(c.nome) || c.tipo === 'pista') continue;
      if (/MASTER|AMATOR/i.test(c.categoria || '') && !AGONISTI.test(c.categoria || '')) continue;
      if (q.gara ? c.id !== q.gara : !inRegione(c.regione, q.regione) || (q.cats && !codiciCalendario(c.categoria, c._cx).some(x => q.cats.includes(x)))) continue;
      const k = c.data + '|' + norm(c.nome); if (!m.has(k)) m.set(k, { data: c.data, nome: nomeGara(c.nome), luogo: luogoBreve(c.luogo), regione: tc(c.regione), disc: c._cx ? 'cx' : 'strada',
        tipo: c.campionato_italiano ? 'Campionato italiano' : c.campionato_regionale ? 'Campionato regionale' : c.tipo === 'internazionale' ? 'Internazionale' : c.tipo === 'nazionale' ? 'Nazionale' : '' });
    }
    return [...m.values()];
  };
  if (!dal) {
    const dom = shift(oggi, (7 - gSett(oggi)) % 7);
    dal = oggi; al = richiesta ? shift(oggi, 14) : dom;
    if (!richiesta && !gare(dal, al).length) { dal = shift(dom, 1); al = shift(dom, 7); }
  }
  const tutte = gare(dal, al); if (!tutte.length) return null;
  const peso = g => ['Campionato italiano', 'Internazionale', 'Nazionale', 'Campionato regionale', ''].indexOf(g.tipo);
  const scelte = tutte.slice().sort((a, b) => peso(a) - peso(b) || a.data.localeCompare(b.data) || a.nome.localeCompare(b.nome)).slice(0, 7)
    .sort((a, b) => a.data.localeCompare(b.data) || peso(a) - peso(b) || a.nome.localeCompare(b.nome));
  return { dal, al, totale: tutte.length, gare: scelte, discipline: [...new Set(tutte.map(g => g.disc))].sort(), fonti: ['FCI'], ...(scrittaFiltro(q) ? { filtro: scrittaFiltro(q) } : {}) };
}

// ---------- 4. l'ordine d'arrivo di una gara, solo a richiesta: i primi 10 se la categoria e una, altrimenti il podio di ognuna ----------
function datiGara({ righe, calendario, atleti, esclusi, richiesta }) {
  const q = richiesta || {}, cal = new Map((calendario || []).map(x => [x.id, x])), c = cal.get(q.gara) || {}, buone = utili(righe, esclusi).filter(r => !q.cats || q.cats.includes(catOf(r)));
  let tutte = buone.filter(r => baseGara(r.gara_id) === q.gara);
  // nel ciclocross la stessa giornata puo avere due schede (giovani e grandi): si uniscono, se le categorie non si ripetono
  if (c._cx && c.luogo) { const gia = new Set(utili(righe, esclusi).filter(r => baseGara(r.gara_id) === q.gara).map(catOf)); tutte = tutte.concat(buone.filter(r => { const g = cal.get(baseGara(r.gara_id)); return r._cx && r.data === c.data && g && g.id !== q.gara && luogoBreve(g.luogo) === luogoBreve(c.luogo) && !gia.has(catOf(r)); })); }
  if (!tutte.length) return null;
  const cod = ORDINE.filter(x => tutte.some(r => catOf(r) === x)), max = cod.length === 1 ? 10 : 3, visti = new Set();
  const scelte = tutte.filter(r => Number(r.posizione) <= max).filter(r => { const k = catOf(r) + '|' + r.atleta_id; return !visti.has(k) && visti.add(k); });
  if (!scelte.length) return null;
  const arrivi = scelte.map(r => ({ cod: catOf(r), pos: Number(r.posizione), nome: nomeAtleta(r, atleti), team: giovanissimi(catOf(r)) ? '' : squadra(r.team) })).sort((a, b) => ORDINE.indexOf(a.cod) - ORDINE.indexOf(b.cod) || a.pos - b.pos);
  const r0 = scelte[0], intero = nomeGara(r0.nome_gara), luogo = luogoBreve(c.luogo) || intero, delLuogo = new Set([...norm(c.luogo).split(' '), 'CX', 'GARA', 'CICLOCROSS', 'NAZIONALE', 'REGIONALE']);
  const nome = norm(intero).split(' ').every(w => delLuogo.has(w)) ? '' : intero;                                   // "CX San Fior" non dice niente in piu di "San Fior"
  return { gara: q.gara, nome, luogo, regione: tc(r0.regione || c.regione), data: r0.data, discipline: [r0._cx ? 'cx' : 'strada'], categorie: cod, luoghi: [{ luogo }], arrivi, fonti: fontiDi(scelte) };
}

// prossime gare per categoria, uomini e donne insieme (14 giorni): le mostra l'ufficio nella pagina, non escono su Instagram
function codiciCalendario(cat, cx) {
  const t = String(cat || '').toUpperCase(), misto = cx || /M\/F|MULTICATEGORIA|PROMISCUA|TUTTE LE CAT/.test(t), sessi = misto ? ['M', 'F'] : /DONN|FEMMIN|ALLIEVE/.test(t) ? ['F'] : ['M'], b = [];
  if (/MULTICATEGORIA DA ESORD|TUTTE LE CAT/.test(t)) b.push('ES1', 'ES2', 'AL', 'JUN', 'ELI');
  else {
    if (/ALLIEV|\bALL\b/.test(t)) b.push('AL'); if (/JUNIOR|\bJUN\b/.test(t)) b.push('JUN'); if (/ELITE|UNDER|U23|UN23|OPEN/.test(t)) b.push('ELI');
    if (/ESORD/.test(t)) { const u = /1\s*[°º^]/.test(t), d = /2\s*[°º^]/.test(t); if (u || !d) b.push('ES1'); if (d || !u) b.push('ES2'); }
  }
  return b.flatMap(x => sessi.map(s => x + '_' + s));
}
function prossimeGare({ calendario, oggi }) {
  const fine = shift(oggi, 14), out = {}, viste = new Set();
  for (const c of (calendario || []).filter(g => g.data >= oggi && g.data <= fine && g.nome && g.nome.trim() !== '-' && !/POSTICIPAT|ANNULLAT|RINVIAT|SOSPES/i.test(g.nome)).sort((a, b) => a.data.localeCompare(b.data))) {
    for (const cod of new Set(codiciCalendario(c.categoria, c._cx).map(x => x.slice(0, -2)))) {
      const k = cod + '|' + c.data + '|' + norm(c.nome); if (viste.has(k)) continue; viste.add(k);
      if (!out[cod]) out[cod] = { n: 0, nome: nomeGara(c.nome), data: c.data }; out[cod].n++;
    }
  }
  return out;
}

// ---------- testi senza AI ----------
const LINK = 'Risultati completi sul sito: link nel profilo';
const elenco = a => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' e ' + a[a.length - 1]);
const nomeDisc = d => (d.length > 1 ? 'strada e ciclocross' : d[0] === 'cx' ? 'ciclocross' : 'strada');
const periodo = (a, b) => (a === b ? giorno(a) : a.slice(5, 7) === b.slice(5, 7) ? `${Number(a.slice(8))}-${Number(b.slice(8))} ${MESI[Number(b.slice(5, 7)) - 1]}` : `${giorno(a)} - ${giorno(b)}`);
function codaTesto(tipo, d) {
  const cx = (d.discipline || [d.disc]).includes('cx'), st = (d.discipline || [d.disc]).includes('strada');
  return [`Dati: ${d.fonti.join(', ')}${tipo === 'numero' ? `, aggiornati al ${giorno(d.al)}` : ''}`, LINK, '', [cx ? '#Ciclocross' : '', st ? '#Ciclismo' : '', '#CiclismoGiovanile', '#ItaliaCyclingStats'].filter(Boolean).join(' ')].join('\n');
}
function testoBase(tipo, d) {
  if (tipo === 'dove') return '';
  if (tipo === 'numero') {
    return [`${d.numero} vittorie per ${d.nome}`, '', `${d.disc === 'cx' ? `Stagione di ciclocross ${d.stagione}` : `Stagione su strada ${d.stagione}`}, categoria ${d.categoria}. L'ultima vittoria è del ${giorno(d.al)}: ${d.vittorie[d.vittorie.length - 1].luogo}.`, '',
      'Il conto comprende le gare con i risultati sul nostro sito.', '', codaTesto(tipo, d)].join('\n');
  }
  if (tipo === 'gara') {
    const v = d.arrivi.filter(x => x.pos === 1 && /^ELI/.test(x.cod));
    return [`🏁 ${d.luogo}, ${giorno(d.data)}: ${d.categorie.length === 1 ? 'l\'ordine d\'arrivo' : 'i podi'}`, '', !d.nome || norm(d.nome) === norm(d.luogo) ? '' : `${d.nome}.`, d.categorie.length === 1 ? `Categoria ${CAT[d.categorie[0]]}.` : '',
      v.length ? `Tra gli Elite e gli Under 23 ${v.length === 1 ? 'ha vinto' : 'hanno vinto'} ${elenco(v.map(x => x.nome))}.` : '', '', codaTesto(tipo, d)].filter((x, i, a) => !(x === '' && a[i - 1] === '')).join('\n');
  }
  const eli = d.vincitori.filter(v => /^ELI/.test(v.cod)), luoghi = [...new Set(d.luoghi.map(l => l.luogo))];
  return [`🏁 ${d.filtro ? `I vincitori (${d.filtro})` : 'Tutti i vincitori'}: ${nomeDisc(d.discipline)}, ${periodo(d.dal, d.al)}`, '',
    luoghi.length <= 6 ? `${d.filtro && luoghi.length === 1 ? 'La gara' : 'Le gare'}: ${elenco(luoghi)}.` : `Si è corso in ${luoghi.length} località.`,
    eli.length && eli.length <= 8 ? `\nTra gli Elite e gli Under 23 ${d.filtro && eli.length === 1 ? 'ha vinto' : 'hanno vinto'} ${elenco(eli.map(v => `${v.nome} (${v.luogo})`))}.` : '', '',
    d.totale > d.mostrati ? `Nelle immagini ${d.mostrati} dei ${d.totale} vincitori, gli altri sono sul sito.` : d.filtro ? 'Scorri le immagini 👉' : 'Scorri le immagini per tutte le categorie 👉', '', codaTesto('weekend', d)].filter((r, i, a) => !(r === '' && a[i - 1] === '')).join('\n');
}

// ---------- controlli (senza AI): ok / avviso / blocca ----------
const pezzi = t => String(t || '').split(/[.,;:!?()\n"“”«»·/|]+|\s-\s/).map(x => ' ' + norm(x) + ' ');
const nomina = (segm, nome) => { const p = norm(nome).split(' '); if (p.length < 2) return false; const giri = p.map((_, i) => ' ' + [...p.slice(i), ...p.slice(0, i)].join(' ') + ' '); return segm.some(s => giri.some(g => s.includes(g))); };
function controlla(p, { nomiNoti = [], esclusi = [], oggi } = {}) {
  const d = p.dati, t = String(p.testo || ''), out = [], dice = (esito, testo) => out.push({ esito, testo }), segm = pezzi(t);
  if (p.tipo === 'dove') {
    dice('ok', 'Date e luoghi presi dal calendario del sito; nessun nome di atleta');
    if (d.al < oggi) dice('blocca', 'Queste gare sono già passate'); else if (d.gare.some(g => g.data < oggi)) dice('blocca', 'Alcune gare sono già passate: aggiorna le proposte');
    dice('avviso', 'L\'adesivo con il link si può aggiungere solo dall\'app di Instagram');
  } else {
    const h = (t.match(/#[\p{L}\d_]+/gu) || []).length;
    if (!t.trim()) dice('blocca', 'Il testo è vuoto');
    if (t.length > MAX_TESTO) dice('blocca', `Testo troppo lungo: ${t.length} caratteri su ${MAX_TESTO}`);
    if (h > MAX_HASHTAG) dice('blocca', `Troppi hashtag: ${h} su ${MAX_HASHTAG}`);
    const { altri, scelto, ...conosciuti } = d, ammessi = new Set((JSON.stringify(conosciuti).match(/\d+/g) || []).map(Number));
    const luoghi = new Set((d.luoghi || d.vittorie).map(l => l.luogo)); ammessi.add(luoghi.size); if (d.vincitori) for (const c of ORDINE) ammessi.add(d.vincitori.filter(v => v.cod === c).length);
    for (const c of ORDINE) (CAT[c].match(/\d+/g) || []).forEach(n => ammessi.add(Number(n)));
    const strani = [...new Set((t.match(/\d+/g) || []).map(Number))].filter(n => !ammessi.has(n));
    dice(strani.length ? 'blocca' : 'ok', strani.length ? `Numeri che non sono nei dati: ${strani.join(', ')}` : 'I numeri scritti in cifre sono nei dati del sito');
    const miei = (d.arrivi || d.vincitori || [{ nome: d.nome, cod: d.cod }]), mieK = new Set(miei.map(v => chiaveNome(v.nome)));
    const estranei = [...new Set(nomiNoti.filter(n => !mieK.has(chiaveNome(n)) && !miei.some(v => norm(v.nome).includes(norm(n))) && nomina(segm, n)))].slice(0, 4);
    dice(estranei.length ? 'blocca' : 'ok', estranei.length ? `Il testo nomina atleti che non sono in questo contenuto: ${estranei.join(', ')}` : 'Nessun atleta estraneo ai dati');
    const piccoli = miei.filter(v => giovanissimi(v.cod) && nomina(segm, v.nome)).map(v => v.nome);
    if (piccoli.length) dice('blocca', `Esordienti e Allievi restano solo nell'elenco delle immagini, non nel testo: ${piccoli.slice(0, 4).join(', ')}`);
    else if (miei.some(v => giovanissimi(v.cod))) dice('ok', 'Esordienti e Allievi compaiono solo nell\'elenco di gruppo');
    if (/\b\d{1,2}\s*(anni|enne)\b|\bnat[oa]\s+(a|nel|il)\b|\bclasse\s+(19|20)\d\d\b/i.test(t.replace(/\d°\s*anno/g, ''))) dice('blocca', 'Il testo sembra indicare l\'età o la data di nascita di un atleta');
    if (/@[\w.]{2,}/.test(t) && miei.some(v => !/^ELI/.test(v.cod))) dice('blocca', 'Nel contenuto ci sono minorenni: togli i profili taggati con @');
    const mancano = d.fonti.filter(f => !norm(t).includes(norm(f)));
    dice(mancano.length ? 'blocca' : 'ok', mancano.length ? `Manca la fonte: ${mancano.join(', ')}` : `Fonte citata: ${d.fonti.join(', ')}`);
    if (d.totale > d.mostrati) dice('avviso', `Nelle immagini stanno ${d.mostrati} vincitori su ${d.totale}`);
    if (/\b(due|tre|quattro|cinque|sei|sette|otto|nove|dieci|undici|dodici|quindici|venti|primo|prima|record|sempre|mai)\b/i.test(t)) dice('avviso', 'Ci sono numeri in lettere o parole forti (primo, record, mai…): ricontrollale tu');
  }
  if (p.richiesta && troppoPersonale(d)) dice('blocca', PERSONALE);
  if (esclusi.some(n => nomina(segm, n))) dice('blocca', 'Il testo nomina un atleta dell\'elenco esclusi');
  dice('ok', 'Nessuna foto: non serve alcun permesso');
  return out;
}
// a richiesta non si fanno post che parlano di uno o due ragazzini: Esordienti e Allievi solo in elenchi di gruppo
function troppoPersonale(d) { const l = d.arrivi || d.vincitori || []; return l.length > 0 && l.every(v => giovanissimi(v.cod)) && new Set(l.map(v => v.nome)).size < 3; }
const PERSONALE = 'Esordienti e Allievi compaiono solo in elenchi di almeno 3 persone: allarga la richiesta';
const bloccato = c => c.some(x => x.esito === 'blocca');
const META = { weekend: { kind: 'feed', prefisso: 'WEEKEND_' }, numero: { kind: 'feed', prefisso: 'NUMERO_' }, dove: { kind: 'story', prefisso: 'DOVE_' }, gara: { kind: 'feed', prefisso: 'GARA_', aRichiesta: true } };
function titolo(tipo, d) {
  if (tipo === 'weekend') return `I vincitori${d.filtro ? ' ' + d.filtro : ''}: ${periodo(d.dal, d.al)}`;
  if (tipo === 'numero') return `${d.numero} vittorie: ${d.nome}`;
  if (tipo === 'gara') return `${d.categorie.length === 1 ? 'Ordine d\'arrivo' : 'I podi'}: ${d.luogo}, ${giorno(d.data)}`;
  return `Dove si corre${d.filtro ? ' ' + d.filtro : ''}: ${periodo(d.dal, d.al)}`;
}

function registra(app, deps) {
  const { requireAdmin, sb, fonti, callClaude, spesaSocial, pubblicaIg, permessi, ora = () => new Date() } = deps;
  const oggi = () => oggiIt(ora()), adesso = () => ora().toISOString();
  async function leggi() {
    const { data, error } = await sb().from('kv_store').select('value').eq('key', KEY).maybeSingle();
    if (error) throw new Error('lettura proposte: ' + error.message);        // un errore non deve sembrare "nessuna proposta"
    const v = (data && data.value) || {};
    return { proposte: Array.isArray(v.proposte) ? v.proposte : [], esclusi: Array.isArray(v.esclusi) ? v.esclusi : [] };
  }
  let coda = Promise.resolve();
  function muta(fn) {                                                        // una modifica alla volta
    const run = coda.then(async () => {
      const v = await leggi(), out = await fn(v);
      v.proposte = v.proposte.sort((a, b) => b.creato.localeCompare(a.creato)).slice(0, 80);
      const { error } = await sb().from('kv_store').upsert({ key: KEY, value: v, updated_at: adesso() });
      if (error) throw new Error('scrittura proposte: ' + error.message);
      return out;
    });
    coda = run.catch(() => {});
    return run;
  }
  const err = (codice, testo) => Object.assign(new Error(testo), { codice });
  const calcola = (tipo, f, esclusi, p) => {
    const base = { ...f, oggi: oggi(), esclusi, richiesta: p && p.richiesta };
    if (tipo === 'gara') return datiGara(base);
    if (tipo === 'weekend') return datiWeekend({ ...base, fine: p && p.dati.fine });
    if (tipo === 'numero') return datiNumero({ ...base, oggi: p ? p.giorno : base.oggi, scelta: p && ((p.richiesta && p.richiesta.atleta) || p.scelta), libera: !!(p && p.richiesta) });
    return datiDove({ ...base, dal: p && p.dati.dal, al: p && p.dati.al });
  };
  const nomiNoti = f => [...new Set([...Object.values(f.atleti || {}).map(a => `${a.nome || ''} ${a.cognome || ''}`), ...f.righe.filter(r => r._cx).map(r => `${r.nome} ${r.cognome}`)].map(s => s.trim()).filter(Boolean))];
  const conControlli = (p, f, esclusi) => ({ ...p, controlli: controlla(p, { nomiNoti: f.nomi || (f.nomi = nomiNoti(f)), esclusi, oggi: oggi() }) });
  const passo = (p, az, req) => { p.storico = [...(p.storico || []), { az, ts: adesso(), da: (req && req.user && (req.user.display_name || req.user.id)) || 'sistema' }].slice(-30); p.aggiornato = adesso(); };
  // dati nuovi: l'approvazione decade; il testo si rifa solo se non e stato toccato a mano
  function aggiorna(p, dati) {
    if (!dati) return false;
    const f = firma(dati); if (f === p.firma) return false;
    const auto = p.testo === testoBase(p.tipo, p.dati);
    p.dati = dati; p.firma = f; p.titolo = titolo(p.tipo, dati); if (auto) p.testo = testoBase(p.tipo, dati);
    if (p.stato === 'approvata') { p.stato = 'da_approvare'; p.nota = 'I dati sono cambiati dopo il tuo ok: ricontrolla e approva di nuovo.'; passo(p, 'approvazione decaduta'); } else p.nota = 'Dati aggiornati.';
    return true;
  }
  const senzaDati = p => { if (p.stato === 'approvata') p.stato = 'da_approvare'; p.nota = 'I dati di questa proposta non ci sono più sul sito: scartala.'; p.vuota = true; };
  async function prepara() {
    const f = await fonti();
    return muta(v => {
      let nuove = 0;
      for (const tipo of Object.keys(META)) {
        for (const p of v.proposte.filter(x => x.tipo === tipo && ['da_approvare', 'approvata'].includes(x.stato))) {
          if (tipo === 'dove' && p.dati.dal < oggi() && p.dati.al >= oggi()) p.dati = { ...p.dati, dal: oggi() };   // le gare gia corse escono dalla storia
          const d = calcola(tipo, f, v.esclusi, p); if (d) { delete p.vuota; aggiorna(p, d); } else senzaDati(p);
        }
        if (META[tipo].aRichiesta) continue;
        const d = calcola(tipo, f, v.esclusi, null); if (!d) continue;
        // il numero cambia una volta alla settimana, non a ogni apertura della pagina
        const chiave = tipo === 'weekend' ? d.fine : tipo === 'dove' ? shift(d.al, (7 - gSett(d.al)) % 7) : shift(oggi(), (7 - gSett(oggi())) % 7);
        const id = META[tipo].prefisso + chiave; if (v.proposte.some(x => x.id === id)) continue;
        const p = { id, tipo, kind: META[tipo].kind, giorno: oggi(), titolo: titolo(tipo, d), dati: d, firma: firma(d), testo: testoBase(tipo, d), stato: 'da_approvare', creato: adesso() };
        passo(p, 'preparata'); v.proposte.push(p); nuove++;
      }
      return { nuove };
    });
  }
  // un post chiesto al Caporedattore: si capisce la richiesta, si calcolano i dati, nasce una proposta come le altre (sempre da approvare)
  async function richiesta(b, req) {
    const f = await fonti(), { esclusi } = await leggi(), testo = String(b.testo || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    const c = b.richiesta ? { richiesta: RIC.pulisci(b.richiesta) } : RIC.capisci(testo, { ...f, oggi: oggi(), esclusi }, { utili, catOf, nomeAtleta, luogoBreve, nomeGara, datiNumero, giorno });
    if (!c.richiesta) return { messaggio: c.messaggio || 'Richiesta non valida', scelte: c.scelte || [] };
    const r = RIC.pulisci(c.richiesta), tipo = r.tipo, bozza = { tipo, giorno: oggi(), richiesta: r, dati: { dal: r.dal, al: r.al, fine: r.al } }, d = calcola(tipo, f, esclusi, bozza);
    if (!d) return { messaggio: { weekend: 'Non ci sono vincitori con questi criteri nei risultati del sito.', dove: 'Non ci sono gare con questi criteri in calendario.', numero: 'Questo atleta non ha almeno 2 vittorie in questa stagione.', gara: 'Di questa gara non ci sono ancora i risultati sul sito.' }[tipo], scelte: [] };
    if (troppoPersonale(d)) return { messaggio: PERSONALE + '.', scelte: [] };
    const id = 'RICHIESTA_' + META[tipo].prefisso + firma({ r, quando: d.fine || d.al || d.data });
    const esito = await muta(v => {
      const gia = v.proposte.find(x => x.id === id);
      if (gia) { if (gia.stato === 'scartata') { gia.stato = 'da_approvare'; gia.nota = ''; passo(gia, 'richiesta di nuovo', req); return { nuova: true }; } return { nuova: false, stato: gia.stato }; }
      const p = { ...bozza, id, kind: META[tipo].kind, titolo: titolo(tipo, d), dati: d, firma: firma(d), testo: testoBase(tipo, d), stato: 'da_approvare', creato: adesso() };
      passo(p, 'richiesta' + (testo ? ': ' + testo.slice(0, 120) : ''), req); v.proposte.push(p); return { nuova: true };
    });
    return { id, ...esito, ...(await elencoCompleto()) };
  }
  async function elencoCompleto() {
    const [v, f, ai] = await Promise.all([leggi(), fonti(), spesaSocial().catch(() => null)]);
    return { proposte: v.proposte.map(p => (p.stato === 'pubblicata' ? p : conControlli(p, f, v.esclusi))), esclusi: v.esclusi, prossime: prossimeGare({ calendario: f.calendario, oggi: oggi() }), ai: { speso: ai, limite: LIMITE_AI_USD } };
  }
  const rotta = fn => async (req, res) => { try { res.json(await fn(req)); } catch (e) { res.status(e.codice || 500).json({ error: e.message }); } };
  const trova = (v, id) => { const p = v.proposte.find(x => x.id === id); if (!p) throw err(404, 'proposta non trovata'); return p; };
  const R = '/api/admin/redazione/social';
  app.get(R, requireAdmin, rotta(elencoCompleto));
  app.post(R + '/prepara', requireAdmin, rotta(async () => { const r = await prepara(); return { ...r, ...(await elencoCompleto()) }; }));
  app.post(R + '/chiedi', requireAdmin, rotta(req => richiesta(req.body || {}, req)));
  app.put(R + '/esclusi', requireAdmin, rotta(async req => {
    const nomi = [...new Map((Array.isArray(req.body.esclusi) ? req.body.esclusi : []).map(n => String(n).replace(/\s+/g, ' ').trim().slice(0, 80)).filter(n => norm(n).split(' ').length >= 2).map(n => [chiaveNome(n), n])).values()].slice(0, 500);
    await muta(v => { v.esclusi = nomi; }); await prepara(); return elencoCompleto();
  }));
  app.get(R + '/foto-permessi', requireAdmin, rotta(async () => ({ autori: await permessi.leggi() })));
  app.put(R + '/foto-permessi', requireAdmin, rotta(async req => ({ autori: await permessi.scrivi(req.body.autori) })));
  // modifica del testo, scelta dell'atleta, approvazione, scarto, ripristino
  app.put(R + '/:id', requireAdmin, rotta(async req => {
    const b = req.body || {}, f = await fonti();
    return muta(v => {
      const p = trova(v, req.params.id);
      if (['pubblicata', 'in_pubblicazione'].includes(p.stato)) throw err(409, 'Questa proposta è già stata pubblicata');
      if (b.testo != null && p.tipo !== 'dove') { const t = String(b.testo).replace(/\r/g, '').slice(0, 5000); if (t !== p.testo) { p.testo = t; if (p.stato === 'approvata') p.stato = 'da_approvare'; passo(p, 'testo modificato', req); } }
      if (b.scelta && p.tipo === 'numero') { p.scelta = String(b.scelta); const d = calcola('numero', f, v.esclusi, p); if (!d || d.scelto !== p.scelta) throw err(400, 'Atleta non disponibile'); p.testo = testoBase('numero', p.dati); aggiorna(p, d); p.stato = 'da_approvare'; p.nota = ''; passo(p, 'atleta cambiato', req); }
      if (b.stato === 'scartata') { p.stato = 'scartata'; passo(p, 'scartata', req); }
      else if (b.stato === 'da_approvare') { p.stato = 'da_approvare'; p.nota = ''; passo(p, 'ripresa', req); }
      else if (b.stato === 'approvata') {
        if (p.stato === 'scartata') throw err(409, 'Prima riprendi la proposta scartata');
        const d = calcola(p.tipo, f, v.esclusi, p); let nuovi = false;
        if (d) nuovi = aggiorna(p, d); else senzaDati(p);
        if (!d || nuovi) { p.stato = 'da_approvare'; return { proposta: conControlli(p, f, v.esclusi), cambiata: true }; }
        // si approva cio che si vede: la firma dei dati mostrati deve essere quella di adesso
        if (b.firma !== p.firma) return { proposta: conControlli(p, f, v.esclusi), cambiata: true };
        const c = conControlli(p, f, v.esclusi);
        if (bloccato(c.controlli)) throw err(422, c.controlli.find(x => x.esito === 'blocca').testo);
        p.stato = 'approvata'; p.nota = ''; passo(p, 'approvata', req);
      }
      return { proposta: conControlli(p, f, v.esclusi) };
    });
  }));
  // altra versione del testo: una sola chiamata all'AI, accettata solo se passa i controlli
  app.post(R + '/:id/testo', requireAdmin, rotta(async req => {
    const [v, f] = await Promise.all([leggi(), fonti()]), p = trova(v, req.params.id);
    if (p.tipo === 'dove') throw err(400, 'Le storie non hanno testo');
    if (!['da_approvare', 'approvata'].includes(p.stato)) throw err(409, 'Proposta non modificabile');
    if (await spesaSocial() >= LIMITE_AI_USD) throw err(429, `Limite mensile dei testi social raggiunto (${LIMITE_AI_USD} $)`);
    const d = p.dati, { altri, scelto, vincitori, arrivi, ...resto } = d;
    // all'AI non vanno i nomi di Esordienti e Allievi: nel testo non possono comparire
    const fatti = vincitori ? { ...resto, vincitori: vincitori.filter(x => !giovanissimi(x.cod)).map(x => ({ categoria: CAT[x.cod], nome: x.nome, luogo: x.luogo, squadra: x.team })) }
      : arrivi ? { ...resto, categorie: resto.categorie.map(c => CAT[c]), arrivi: arrivi.filter(x => !giovanissimi(x.cod)).map(x => ({ categoria: CAT[x.cod], posizione: x.pos, nome: x.nome, squadra: x.team })) } : resto;
    const r = await callClaude(`Sei il cronista di Italia Cycling Stats. Scrivi in italiano il testo di un post Instagram su questo argomento: ${p.titolo}.
REGOLE: usa solo i DATI; non aggiungere fatti, aggettivi sul carattere, età, cause o previsioni. Scrivi i numeri in cifre e i nomi esattamente come nei DATI. Da 40 a 90 parole, frasi brevi, tono semplice e vivace, al massimo 2 emoji. La prima riga deve invogliare a leggere. Niente hashtag, niente link, niente @, niente fonti: li aggiunge il sito. Non dire "di fila", "primo", "record" o "sempre".${arrivi ? ' Non nominare atleti oltre a quelli nei DATI.' : vincitori ? ' Invita a scorrere le immagini per tutte le categorie. Non nominare altri vincitori oltre a quelli nei DATI.' : ' Spiega che il conto riguarda le gare con i risultati sul sito.'}
Scrivi una versione diversa da questa: """${p.testo.slice(0, 900)}"""
Rispondi solo con il testo.
DATI: ${JSON.stringify(fatti)}`, false, 'social');
    const testo = String(r.text || '').replace(/#[\p{L}\d_]+/gu, '').trim() + '\n\n' + codaTesto(p.tipo, d);
    const c = controlla({ ...p, testo }, { nomiNoti: nomiNoti(f), esclusi: v.esclusi, oggi: oggi() });
    if (bloccato(c)) throw err(422, 'L\'AI ha scritto un testo che non supera i controlli, quindi resta quello di prima. ' + c.find(x => x.esito === 'blocca').testo);
    return muta(w => {
      const q = trova(w, p.id); if (q.firma !== p.firma || q.testo !== p.testo || !['da_approvare', 'approvata'].includes(q.stato)) throw err(409, 'La proposta è cambiata nel frattempo: riprova');
      q.testo = testo; q.stato = 'da_approvare'; passo(q, 'testo riscritto dall\'AI', req); return { proposta: conControlli(q, f, w.esclusi) };
    });
  }));
  // pubblicazione: solo se approvata, con dati identici a quelli approvati
  app.post(R + '/:id/pubblica', requireAdmin, rotta(async req => {
    const b = req.body || {}, f = await fonti(true);
    const p = await muta(v => {
      const q = trova(v, req.params.id);
      if (q.stato === 'in_pubblicazione' && ora() - Date.parse(q.aggiornato) < 10 * 60000) return { errore: err(409, 'Pubblicazione già in corso') };
      if (q.stato === 'in_pubblicazione') { q.stato = 'approvata'; passo(q, 'pubblicazione interrotta'); }
      if (q.stato !== 'approvata') return { errore: err(409, 'Prima serve la tua approvazione') };
      const d = calcola(q.tipo, f, v.esclusi, q);
      if (!d) { senzaDati(q); return { errore: err(409, q.nota) }; }
      if (aggiorna(q, d) || b.firma !== q.firma) return { errore: err(409, 'I dati sono cambiati dopo il tuo ok: ricontrolla e approva di nuovo') };
      const c = conControlli(q, f, v.esclusi).controlli; if (bloccato(c)) return { errore: err(422, c.find(x => x.esito === 'blocca').testo) };
      q.stato = 'in_pubblicazione'; passo(q, 'pubblicazione avviata', req); return { q: { ...q } };
    });
    if (p.errore) throw p.errore;
    let esito;
    try { esito = await pubblicaIg({ gara_id: p.q.id, kind: p.q.kind, images: b.images, accounts: ['ics'], foto: [], caption: p.q.testo }, { testoFinale: true }); }
    catch (e) { esito = { codice: 500, corpo: { error: e.message } }; }
    const gia = esito.codice === 409 && esito.corpo.already;
    await muta(v => { const q = trova(v, p.q.id); if (esito.codice === 200 || gia) { q.stato = 'pubblicata'; q.pubblicata_il = adesso(); q.nota = ''; passo(q, 'pubblicata', req); } else { q.stato = 'approvata'; q.nota = 'Pubblicazione non riuscita. Controlla su Instagram prima di riprovare.'; passo(q, 'pubblicazione non riuscita', req); } });
    if (esito.codice !== 200) throw err(esito.codice, esito.corpo.error + (gia ? '' : '. Controlla su Instagram prima di riprovare.'));
    return { ok: true };
  }));
  return { prepara, leggi };
}
module.exports = { registra, prossimeGare, codiciCalendario, datiWeekend, datiNumero, datiDove, datiGara, testoBase, controlla, bloccato, nomeAtleta, luogoBreve, oggiIt, firma, KEY };
