'use strict';
// Le richieste al Caporedattore: dal testo libero ("un post sulla gara di San Fior") a una richiesta precisa. Solo regole e dati del sito, niente AI:
// se ci sono piu possibilita si fanno scegliere, se una parola non si riconosce lo si dice. Mai tirare a indovinare.
const CODICI = ['ELI_M', 'ELI_F', 'JUN_M', 'JUN_F', 'AL_M', 'AL_F', 'ES2_M', 'ES2_F', 'ES1_M', 'ES1_F'];
const MESI = ['GENNAIO', 'FEBBRAIO', 'MARZO', 'APRILE', 'MAGGIO', 'GIUGNO', 'LUGLIO', 'AGOSTO', 'SETTEMBRE', 'OTTOBRE', 'NOVEMBRE', 'DICEMBRE'];
const REGIONI = ['Abruzzo', 'Basilicata', 'Calabria', 'Campania', 'Emilia Romagna', 'Friuli Venezia Giulia', 'Lazio', 'Liguria', 'Lombardia', 'Marche', 'Molise', 'Piemonte', 'Puglia', 'Sardegna', 'Sicilia', 'Toscana', 'Trentino Alto Adige', 'Umbria', "Valle d'Aosta", 'Veneto'];
const ALIAS = { EMILIA: 'Emilia Romagna', ROMAGNA: 'Emilia Romagna', FRIULI: 'Friuli Venezia Giulia', TRENTINO: 'Trentino Alto Adige', 'ALTO ADIGE': 'Trentino Alto Adige' };
// parole che non indicano di per se una gara o un atleta
const COMUNI = new Set(('VORREI VOGLIO SERVE SERVIREBBE POTRESTI PUOI FAI FARE FAMMI FACCIAMO PREPARA PREPARAMI PREPARARE SCRIVI UN UNA UNO POST STORIA CAROSELLO INSTAGRAM GRAFICA CONTENUTO SU SUL SULLA SULLE SUI SUGLI SULLO IL LO LA LE GLI DI DEL DELLA DELLE DEI DEGLI DELLO DA DAL DALLA IN NEL NELLA NELLE NEI CON PER TRA FRA AL ALLA ALLE AI AGLI CHE CHI CUI COME DOVE QUANDO HA HANNO VINTO VINCE VINCITORE VINCITORI VINCITRICE VINCITRICI VITTORIA VITTORIE SI CORRE CORSO CORSE CORSA CORRONO GARA GARE RISULTATO RISULTATI ORDINE ARRIVO PODIO PODI CLASSIFICA CLASSIFICHE WEEKEND WEEK END FINE SETTIMANA SCORSO SCORSA ULTIMO ULTIMA ULTIMI ULTIME PROSSIMO PROSSIMA PROSSIMI PROSSIME QUESTO QUESTA OGGI DOMANI IERI SABATO DOMENICA CALENDARIO PROGRAMMA TUTTI TUTTE TUTTO SOLO CATEGORIA CATEGORIE REGIONE ANNO PRIMO SECONDO UOMINI UOMO DONNE DONNA MASCHILE MASCHILI FEMMINILE FEMMINILI MASCHI FEMMINE RAGAZZI RAGAZZE GIOVANILE GIOVANI CICLOCROSS CROSS STRADA CICLISMO NUMERO ATLETA ATLETI CORRIDORE STAGIONE GRAZIE CIAO FAVORE PIACEREBBE DELL ALL DALL SULL NELL QUELLA QUELLO QUELLE QUELLI APPENA BEL BELLO BELLA NUOVO NUOVA NOSTRO SITO PAGINA PROFILO FOTO IMMAGINE IMMAGINI MI CI E ED O ANCHE PIU '
  + 'ELITE UNDER U23 JUNIOR JUNIORES ALLIEVI ALLIEVE ALLIEVO ALLIEVA ESORDIENTE ESORDIENTI TROFEO MEMORIAL GRAN PREMIO GP COPPA GIRO CITTA TAPPA PROVA CAMPIONATO ITALIANO REGIONALE NAZIONALE INTERNAZIONALE CX CAMPO SPORTIVO VIA PIAZZA').split(' '));
const MAX_SCELTE = 6;

const piatto = t => String(t || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim();
const shift = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const gSett = iso => new Date(iso + 'T12:00:00Z').getUTCDay();
const base = id => String(id || '').replace(/_(ELI|JUN|AL|ES1|ES2)_[MF]$/, '');

function categorie(t) {
  const g = new Set();
  if (/\bELITE\b|\bUNDER\b|\bU23\b/.test(t)) g.add('ELI'); if (/\bJUNIOR(ES)?\b/.test(t)) g.add('JUN'); if (/\bALLIEV[IEOA]\b/.test(t)) g.add('AL');
  if (/\bESORDIENT[IE]\b/.test(t)) { const u = /\b(1 ?(O|A)?|PRIMO) ANNO\b/.test(t), d = /\b(2 ?(O|A)?|SECONDO) ANNO\b/.test(t); if (u || !d) g.add('ES1'); if (d || !u) g.add('ES2'); }
  const f = /\bDONN[AE]\b|\bFEMMIN|\bFEMMINE\b|\bRAGAZZE\b|\bVINCITRIC/.test(t), m = /\bUOMINI\b|\bUOMO\b|\bMASCHI/.test(t), soloAllieve = /\bALLIEV[EA]\b/.test(t) && !/\bALLIEV[IO]\b/.test(t);
  if (!g.size && f === m) return [];
  return CODICI.filter(c => { const [cat, s] = c.split('_'); if (g.size && !g.has(cat)) return false; if (cat === 'AL' && soloAllieve) return s === 'F'; return f === m || (s === 'F') === f; });
}
function periodo(t, oggi) {                                                  // { dal, al } oppure null
  const sett = iso => { const dom = shift(iso, (7 - gSett(iso)) % 7); return { dal: shift(dom, -1), al: dom }; }, fineSett = /\bWEEK ?END\b|\bFINE SETTIMANA\b/.test(t);
  const m = t.match(new RegExp(`\\b(\\d{1,2})(?: (?:O|E|AL?) ?(\\d{1,2})| (\\d{1,2}))? (${MESI.join('|')})\\b`)), n = m ? null : t.match(/\b(\d{1,2}) (\d{1,2})(?: 20\d\d)?\b/);
  const data = (g, me) => { const c = [-1, 0, 1].map(d => `${Number(oggi.slice(0, 4)) + d}-${String(me).padStart(2, '0')}-${String(g).padStart(2, '0')}`).filter(x => !Number.isNaN(Date.parse(x)) && shift(x, 0) === x); return c.sort((a, b) => Math.abs(Date.parse(a) - Date.parse(oggi)) - Math.abs(Date.parse(b) - Date.parse(oggi)))[0]; };
  if (m || (n && Number(n[2]) <= 12)) {
    const me = m ? MESI.indexOf(m[4]) + 1 : Number(n[2]), a = data(m ? m[1] : n[1], me), due = m && (m[2] || m[3]), b = due ? data(due, me) : a;
    if (a && b && a <= b) return fineSett && a === b ? sett(a) : { dal: a, al: b };
  }
  if (/\bOGGI\b/.test(t)) return { dal: oggi, al: oggi }; if (/\bDOMANI\b/.test(t)) return { dal: shift(oggi, 1), al: shift(oggi, 1) }; if (/\bIERI\b/.test(t)) return { dal: shift(oggi, -1), al: shift(oggi, -1) };
  if (/\b(PROSSIM[OA]|QUEST[OA])\b/.test(t) && /\bWEEK ?END\b|\bSETTIMANA\b|\bDOMENICA\b/.test(t)) { const w = sett(oggi); return { dal: w.dal < oggi ? oggi : w.dal, al: w.al }; }
  return null;
}

function pulisci(r) {                                                         // una richiesta che torna dalla pagina: solo i campi previsti
  if (!r || !['weekend', 'numero', 'dove', 'gara'].includes(r.tipo)) return null;
  const out = { tipo: r.tipo }, iso = x => /^20\d\d-\d\d-\d\d$/.test(x || '') && !Number.isNaN(Date.parse(x));
  const cats = (Array.isArray(r.cats) ? r.cats : []).filter(c => CODICI.includes(c)); if (cats.length) out.cats = CODICI.filter(c => cats.includes(c));
  if (REGIONI.includes(r.regione)) out.regione = r.regione; if (iso(r.dal) && iso(r.al) && r.dal <= r.al) { out.dal = r.dal; out.al = r.al; }
  if (r.gara) out.gara = String(r.gara).slice(0, 200); if (r.atleta) out.atleta = String(r.atleta).slice(0, 120);
  if ((out.tipo === 'gara' && !out.gara) || (out.tipo === 'numero' && !out.atleta)) return null;
  return out;
}

// aiuti = { utili, catOf, nomeAtleta, luogoBreve, nomeGara, datiNumero, giorno } di redazione-social.js
function capisci(testo, f, aiuti) {
  const { oggi, esclusi } = f, t = piatto(testo), parole = new Set(t.split(' '));
  if (t.length < 3) return { messaggio: 'Scrivi che post ti serve.' };
  const righe = aiuti.utili(f.righe, esclusi).filter(r => r.data <= oggi), cats = categorie(t), quando = periodo(t, oggi);
  const alias = Object.keys(ALIAS).find(a => ` ${t} `.includes(` ${a} `)), regione = REGIONI.find(r => ` ${t} `.includes(` ${piatto(r)} `)) || ALIAS[alias] || null;
  const dette = new Set([...(regione ? piatto(regione).split(' ') : []), ...(alias ? alias.split(' ') : []), ...MESI]);
  const resto = [...parole].filter(p => p.length >= 3 && !/^\d+$/.test(p) && !COMUNI.has(p) && !dette.has(p));
  const futuro = /\bDOVE SI CORRE\b|\bPROSSIM|\bCALENDARIO\b|\bIN PROGRAMMA\b|\bDOMANI\b/.test(t) || !!(quando && quando.dal > oggi);
  const filtri = { ...(cats.length ? { cats } : {}), ...(regione ? { regione } : {}), ...(quando || {}) };

  if (resto.length) {
    // atleti: tutto il cognome, oppure almeno due parole del nome completo
    const at = new Map(); for (const r of righe) if (!at.has(r.atleta_id)) at.set(r.atleta_id, r); else if (at.get(r.atleta_id).data < r.data) at.set(r.atleta_id, r);
    let atleti = [...at.values()].map(r => { const c = piatto(r.cognome).split(' '), tutte = [...new Set(piatto(`${r.cognome} ${r.nome}`).split(' '))], n = tutte.filter(p => parole.has(p)).length; return { r, n: tutte.some(p => resto.includes(p)) && (n >= 2 || c.every(p => parole.has(p))) ? n : 0 }; }).filter(x => x.n);
    const meglioA = Math.max(0, ...atleti.map(x => x.n)); atleti = atleti.filter(x => x.n === meglioA);
    // gare: tutto il luogo, oppure almeno due parole del nome (una sola se e l'unica parola detta)
    const gare = new Map(), cal = new Map((f.calendario || []).map(c => [c.id, c]));
    const aggiungi = (id, nome, luogo, data, cod, passata) => { if (!gare.has(id)) gare.set(id, { id, nome: aiuti.nomeGara(nome), luogo: aiuti.luogoBreve(luogo), data, cod: new Set(), passata }); if (cod) gare.get(id).cod.add(cod); };
    for (const r of righe) { const b = base(r.gara_id); aggiungi(b, r.nome_gara, (cal.get(b) || {}).luogo, r.data, aiuti.catOf(r), true); }
    for (const c of f.calendario || []) if (c.data >= oggi && c.nome && !gare.has(c.id) && !/POSTICIPAT|ANNULLAT|RINVIAT|SOSPES/i.test(c.nome)) aggiungi(c.id, c.nome, c.luogo, c.data, null, false);
    let trovate = [...gare.values()].map(g => {
      const l = piatto(g.luogo).split(' ').filter(Boolean), n = [...new Set(piatto(g.nome).split(' '))].filter(p => p.length >= 3 && !COMUNI.has(p)), colpi = n.filter(p => parole.has(p)).length;
      const luogo = l.length && l.every(p => parole.has(p)) && l.some(p => resto.includes(p)), nome = n.some(p => resto.includes(p)) && (colpi >= 2 || (colpi === 1 && resto.length === 1));
      return { ...g, n: luogo ? Math.max(colpi, l.length) : nome ? colpi : 0 };
    }).filter(g => g.n && (!quando || (g.data >= quando.dal && g.data <= quando.al)) && (!futuro || !g.passata) && (!cats.length || !g.passata || cats.some(c => g.cod.has(c))));
    const uniche = new Map(); for (const g of trovate) { const k = g.passata && g.luogo && (cal.get(g.id) || {})._cx ? g.luogo + '|' + g.data : g.id, gia = uniche.get(k); if (!gia || g.n > gia.n) uniche.set(k, g); } trovate = [...uniche.values()];   // stessa giornata di ciclocross in due schede
    const meglioG = Math.max(0, ...trovate.map(g => g.n)); trovate = trovate.filter(g => g.n === meglioG).sort((a, b) => b.passata - a.passata || (a.passata ? b.data.localeCompare(a.data) : a.data.localeCompare(b.data)));

    if (meglioA && meglioA >= meglioG) {
      const buoni = atleti.filter(x => /^(ELI|JUN)_/.test(aiuti.catOf(x.r)));
      if (!buoni.length) return { messaggio: 'Su Allievi ed Esordienti non facciamo post dedicati a una sola persona. Possono comparire nell\'elenco dei vincitori o in un ordine d\'arrivo.', scelte: [{ testo: 'I vincitori dell\'ultimo weekend', richiesta: { tipo: 'weekend' } }] };
      const pronti = buoni.map(x => ({ x, d: aiuti.datiNumero({ ...f, scelta: x.r.atleta_id, libera: true }) })), ok = pronti.filter(y => y.d);
      if (ok.length === 1) return { richiesta: { tipo: 'numero', atleta: ok[0].x.r.atleta_id } };
      if (ok.length > 1) return { messaggio: 'Quale atleta?', scelte: ok.slice(0, MAX_SCELTE).map(y => ({ testo: `${y.d.nome}, ${y.d.categoria}`, richiesta: { tipo: 'numero', atleta: y.x.r.atleta_id } })) };
      const nome = aiuti.nomeAtleta(buoni[0].r, f.atleti), migliori = id => righe.filter(r => r.atleta_id === id).sort((a, b) => a.posizione - b.posizione || b.data.localeCompare(a.data));
      const sue = buoni.length > 1 ? buoni.map(x => migliori(x.r.atleta_id)[0]) : migliori(buoni[0].r.atleta_id).slice(0, 3);
      return { messaggio: buoni.length > 1 ? 'Ho trovato più atleti con questo nome, ma nessuno ha almeno 2 vittorie in questa stagione. Posso preparare l\'ordine d\'arrivo della loro gara migliore.' : `${nome} non ha almeno 2 vittorie in questa stagione. Posso preparare l'ordine d'arrivo di una sua gara.`,
        scelte: sue.slice(0, MAX_SCELTE).map(r => ({ testo: `${buoni.length > 1 ? aiuti.nomeAtleta(r, f.atleti) + ', ' : ''}${r.posizione}° posto: ${gare.get(base(r.gara_id)).luogo || aiuti.nomeGara(r.nome_gara)}, ${aiuti.giorno(r.data)}`, richiesta: { tipo: 'gara', gara: base(r.gara_id), cats: [aiuti.catOf(r)] } })) };
    }
    const chiedi = g => (g.passata ? { tipo: 'gara', gara: g.id, ...(cats.length ? { cats } : {}) } : { tipo: 'dove', gara: g.id, dal: g.data, al: g.data });
    if (trovate.length === 1) return { richiesta: chiedi(trovate[0]) };
    if (trovate.length) return { messaggio: trovate.length > MAX_SCELTE ? `Ho trovato ${trovate.length} gare: queste sono le prime. Se non c'è quella giusta aggiungi la data.` : 'Quale gara?', scelte: trovate.slice(0, MAX_SCELTE).map(g => ({ testo: `${g.luogo || g.nome}, ${aiuti.giorno(g.data)}${g.passata ? '' : ' (si deve ancora correre)'}${trovate.some(x => x !== g && x.luogo === g.luogo && x.data === g.data) ? `: ${g.nome}` : ''}`, richiesta: chiedi(g) })) };
    return { messaggio: `Non trovo «${resto.join(' ').toLowerCase()}» tra gli atleti e le gare di questa stagione. Controlla come è scritto, oppure chiedi in un altro modo.` };
  }
  if (futuro) return { richiesta: { tipo: 'dove', ...filtri } };
  if (/\bCLASSIFIC/.test(t)) return { messaggio: 'Le classifiche di stagione non le prepariamo ancora come post. Per ora le trovi nella pagina Classifiche, con il pulsante Condividi.' };
  if (/\bVINCITOR|\bVINCITRIC|\bVINTO\b|\bRISULTAT|\bWEEK ?END\b|\bFINE SETTIMANA\b|\bPODI|\bGARE\b/.test(t) || cats.length || regione || quando) return { richiesta: { tipo: 'weekend', ...filtri } };
  return { messaggio: 'Non ho capito che post ti serve. Scrivi il nome di una gara, di un atleta, una categoria o una regione.' };
}
module.exports = { capisci, pulisci, categorie, periodo, REGIONI, CODICI };
