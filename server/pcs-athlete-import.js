'use strict';
/**
 * Import unificato da ProCyclingStats: foto profilo + social + risultati
 * stagionali (con paese) — un solo caricamento pagina per atleta.
 *
 * Sostituisce pcs-scraper.js, run-pcs-import.js e la logica atleti di
 * run-import.js / pcs-results.js, che duplicavano la stessa richiesta su
 * più script diversi senza mai gestire la sfida anti-bot di PCS (vedi
 * pcs-browser.js per il dettaglio del fix).
 *
 * I risultati fuori dal calendario ICS (gara_id = null) sono il "palmares
 * estero": vengono salvati con il codice paese della gara (letto dalla
 * bandierina PCS accanto al nome gara) ma SENZA punteggio e SENZA importare
 * la gara per intero — solo la riga del singolo atleta. Il filtro per
 * mostrare solo le gare estere (country != 'it') è applicato lato frontend.
 *
 * Uso:
 *   $env:SUPABASE_SECRET = "..."
 *   node pcs-athlete-import.js [--force] [--atleta-id=X] [--limit=N] [--season=YYYY] [--include-phantoms]
 *
 *   --force             rilancia anche chi ha già foto E risultati di questa stagione
 *   --atleta-id=X       processa solo quell'atleta
 *   --limit=N           processa solo i primi N atleti (utile per test)
 *   --season=YYYY       stagione (default: anno corrente)
 *   --include-phantoms  include anche gli atleti "fantasma": corridori non
 *                        registrati con la FCI (di solito stranieri/
 *                        professionisti) che compaiono comunque in
 *                        pcs_gara_results (posizioni 11+ di gare del
 *                        circuito con pagina PCS completa scrapata) — hanno
 *                        già una pagina sul sito con i risultati base, ma
 *                        restano senza foto/social/palmares estero se non
 *                        processati anche da questo script.
 */

const fs   = require('fs');
const path = require('path');

(function loadEnv() {
  const p = path.join(__dirname, '.env.local');
  if (!fs.existsSync(p)) return;
  fs.readFileSync(p, 'utf8').split('\n').forEach(line => {
    const m = line.match(/^([^#=\s]+)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  });
})();

const SUPABASE_URL    = 'https://aqqsstsbgpapzoxllosh.supabase.co';
const SUPABASE_SECRET = process.env.SUPABASE_SECRET;
if (!SUPABASE_SECRET) { console.error('Imposta $env:SUPABASE_SECRET o crea server/.env.local'); process.exit(1); }

const args      = process.argv.slice(2);
const FORCE     = args.includes('--force');
const INCLUDE_PHANTOMS = args.includes('--include-phantoms');
// --only-active: salta chi è verosimilmente ritirato (vedi classifyActivity).
// --dry-run: stampa quanti atleti verrebbero processati/saltati e si ferma,
// senza nessuna richiesta a PCS.
const ONLY_ACTIVE = args.includes('--only-active');
const DRY_RUN     = args.includes('--dry-run');
const SINGLE_ID = (args.find(a => a.startsWith('--atleta-id=')) || '').split('=')[1] || null;
const IDS_FILE  = (args.find(a => a.startsWith('--ids-file=')) || '').split('=')[1] || null;
const SALTA_FATTI = (args.find(a => a.startsWith('--salta-fatti=')) || '').split('=').slice(1).join('=') || null;
// Slug (quello tra parentesi quadre) degli atleti già completati in un registro
// di run-pcs-scrape.ps1 (scritto da PowerShell in UTF-16, altrimenti UTF-8).
function slugGiaFattiNelRegistro(file) {
  const raw = fs.readFileSync(file);
  const testo = (raw[0] === 0xff && raw[1] === 0xfe) ? raw.toString('utf16le') : raw.toString('utf8');
  const fatti = new Set();
  for (const blocco of testo.split(/\r?\n(?=\(\d+\/\d+\) )/)) {
    const m = blocco.match(/^\(\d+\/\d+\) .*? \[([^\]]+)\]/);
    if (!m || blocco.includes('sfida non superata')) continue;
    if (blocco.includes('✓') || blocco.includes('non trovato su PCS')) fatti.add(m[1]);
  }
  return fatti;
}
const LIMIT     = parseInt((args.find(a => a.startsWith('--limit=')) || '').split('=')[1] || '') || null;
const SEASON    = parseInt((args.find(a => a.startsWith('--season=')) || '').split('=')[1] || '') || new Date().getFullYear();

const DATA_DIR  = path.join(__dirname, '..', 'data');
const RANK_DIR  = path.join(DATA_DIR, 'rankings');
// Solo le categorie che PCS traccia normalmente — Allievi/Esordienti quasi
// mai presenti, includerli sprecherebbe richieste su profili inesistenti.
const ATH_CATS  = ['ELI_M', 'ELI_F', 'JUN_M', 'JUN_F'];
const CAL_FILES = [
  path.join(DATA_DIR, 'calendar.json'),
  path.join(DATA_DIR, 'seasons', String(SEASON), 'calendar.json'),
];

// ─── Anti-collisione omonimi (Juniores) ─────────────────────────────────────
// Stesso meccanismo di pcs-athlete-import-storico.js (vedi lì il commento
// esteso: caso reale "Santoro Antonio") — qui serve solo per JUN_M/JUN_F
// (unica categoria giovanile che questo script tratta, vedi ATH_CATS: ELI
// è già adulta, nessun controllo di età necessario). Un Juniores con una
// "carriera PCS" iniziata anni prima della stagione corrente non può
// essere la stessa persona: crea un profilo separato invece di sovrascrivere.
const JUN_CATS_BUFFER = { JUN_M: 2, JUN_F: 2 };
function loadCurrentCategoriaMap() {
  try {
    const raw = fs.readFileSync(path.join(DATA_DIR, 'athletes.json'), 'utf8');
    const athletesJson = JSON.parse(raw);
    const map = new Map();
    for (const [id, a] of Object.entries(athletesJson)) map.set(id, { categoria: a.categoria, genere: a.genere });
    return map;
  } catch { return new Map(); }
}
function implausibleEarliestSeasonForJun(categoria, teamHistory, currentSeason) {
  const buffer = JUN_CATS_BUFFER[categoria];
  if (buffer == null || !teamHistory?.length) return null;
  const earliestSeason = Math.min(...teamHistory.map(t => t.season));
  return earliestSeason < currentSeason - buffer ? earliestSeason : null;
}

function normalizeStr(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
function slugify(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
function pcsAthleteSlug(ath) {
  return `${slugify(ath.nome)}-${slugify(ath.cognome)}`;
}

// PCS spesso omette i nomi centrali dallo slug (es. "Lorenzo Mark Finn" →
// rider/lorenzo-finn, non rider/lorenzo-mark-finn) — genera varianti da
// provare in ordine prima di ricorrere alla ricerca (search.php risulta
// rotta: anche il form del sito, testato dal vivo, non restituisce risultati
// via GET — probabilmente ora richiede una chiamata AJAX interna diversa).
function pcsAthleteSlugCandidates(ath) {
  const nomeParts = slugify(ath.nome).split('-').filter(Boolean);
  const cognome = slugify(ath.cognome);
  const candidates = [];
  const add = s => { if (s && !candidates.includes(s)) candidates.push(s); };
  add(`${nomeParts.join('-')}-${cognome}`);      // nome completo (comportamento attuale)
  if (nomeParts.length > 1) add(`${nomeParts[0]}-${cognome}`); // solo il primo nome

  // Bug dati FCI noto: i cognomi composti a volte vengono spezzati — solo la
  // prima parola salvata in `cognome`, il resto finisce dentro `nome` prima
  // del vero nome proprio (es. "PEZZO ROSOLA KEVIN" → cognome:"PEZZO",
  // nome:"ROSOLA KEVIN", nome vero "Kevin Pezzo Rosola"). Se `nome` ha più
  // parole, prova anche: ultima parola di `nome` come nome proprio + resto
  // di `nome` unito a `cognome` come cognome completo. PCS però non è
  // coerente sull'ORDINE con cui ricompone questo cognome: a volte lo tiene
  // per intero con la parte staccata DOPO il cognome principale (es. "Huw
  // Buck Jones" → rider/huw-buck-jones, cognome "Buck"+"Jones" nell'ordine
  // FCI), a volte invece lo tronca scartando la parte staccata (es. "Mateo
  // Pablo Ramirez Torres" → rider/mateo-pablo-ramirez, "Torres" sparisce
  // del tutto) — proviamo entrambe le varianti invece di sceglierne una sola.
  if (nomeParts.length > 1) {
    const trueGivenName = nomeParts[nomeParts.length - 1];
    const surnameRest = nomeParts.slice(0, -1);
    add(`${trueGivenName}-${surnameRest.join('-')}-${cognome}`);       // nome-resto_cognome-cognome (ordine FCI)
    add(`${trueGivenName}-${cognome}-${surnameRest.join('-')}`);       // nome-cognome-resto_cognome (cognome principale prima)
    // Variante "PCS tronca": la prima parola di `nome` è in realtà la coda
    // del cognome ma PCS la scarta del tutto — nome vero = parole restanti.
    add(`${nomeParts.slice(1).join('-')}-${cognome}`);
  }

  // PCS a volte tronca i cognomi doppi con trattino alla prima parte sola
  // (es. "Costa-Staricco" → rider/giulia-costa). Prova anche solo il primo
  // segmento del cognome, se contiene un trattino.
  if (ath.cognome && ath.cognome.includes('-')) {
    const firstSegment = slugify(ath.cognome.split('-')[0]);
    add(`${nomeParts.join('-')}-${firstSegment}`);
    if (nomeParts.length > 1) add(`${nomeParts[0]}-${firstSegment}`);
  }

  // Due omonimi: PCS disambigua aggiungendo "2" alla fine dello slug del
  // secondo (es. "Simone Buda" → rider/simone-buda2, "Filippo Magli" →
  // rider/filippo-magli2) — verificato su due casi reali dello stesso giro
  // di ricerca manuale, mai provato finora. Applicato ai primi due candidati
  // (nome completo e solo primo nome), i più comuni.
  const base = candidates.slice(0, 2);
  for (const b of base) add(`${b}2`);

  // Traslitterazioni comuni per nomi slavi/ucraini/russi, quando lo stesso
  // suono viene reso diversamente da FCI e PCS (es. "Maksim" FCI → "Maxim"
  // PCS, "Andrii" FCI → "Andriy" PCS) — verificato su due casi reali dello
  // stesso giro. Applicate solo se il pattern è effettivamente presente,
  // per non moltiplicare candidati inutili sui nomi italiani.
  for (const b of base) {
    if (b.includes('ks')) add(b.replace(/ks/g, 'x'));
    if (/ii(-|$)/.test(b)) add(b.replace(/ii(-|$)/g, 'iy$1'));
  }

  return candidates;
}

const RESULTS_FILES = [
  path.join(DATA_DIR, 'results_raw.json'),
  path.join(DATA_DIR, 'seasons', String(SEASON), 'results_raw.json'),
];

// Gara_id "base" (senza suffisso categoria tipo _ELI_M/_JUN_F) di ogni gara
// che ha ALMENO un risultato FCI vero scrapato — distingue le voci di
// calendario "internazionale" realmente coperte dallo scraper FCI (es. Giro
// d'Italia Next Gen: la FCI riporta le tappe italiane) dai puri segnaposto
// mai popolati (Giro di Sardegna, Coppi e Bartali, gare estere, ecc.).
function buildResultedGaraIds() {
  const ids = new Set();
  for (const f of RESULTS_FILES) {
    if (!fs.existsSync(f)) continue;
    for (const r of JSON.parse(fs.readFileSync(f, 'utf8'))) {
      if (!r.gara_id) continue;
      ids.add(String(r.gara_id).replace(/_[A-Z0-9]+_[MF]$/, ''));
    }
  }
  return ids;
}

// ─── Calendario: mappa data → gara_id (identico a pcs-results.js) ─────────
function buildCalendarMap() {
  const map = new Map();
  const resultedIds = buildResultedGaraIds();
  for (const f of CAL_FILES) {
    if (!fs.existsSync(f)) continue;
    for (const e of JSON.parse(fs.readFileSync(f, 'utf8'))) {
      if (!e.data || !e.id) continue;
      // Le voci di calendario "internazionale" senza ALCUN risultato FCI
      // vero (Giro di Sardegna, Coppi e Bartali, ecc.) sono segnaposto:
      // nessuno scraper le popola mai. Abbinarci una riga PCS extra la
      // farebbe solo sparire dalla vista (nessuna pagina gara le mostra
      // comunque), quindi vanno escluse a priori dal matching: meglio
      // lasciare gara_id null (risultato extra visibile) che agganciarle a
      // un segnaposto vuoto. Le "internazionale" che la FCI riporta davvero
      // (es. Giro d'Italia Next Gen) restano candidate normali, altrimenti
      // lo stesso risultato appare due volte: una con punti (FCI) e una
      // extra senza punti (PCS) — bug osservato dal vivo.
      if (e.tipo === 'internazionale' && !resultedIds.has(e.id)) continue;
      if (!map.has(e.data)) map.set(e.data, []);
      map.get(e.data).push({ id: e.id, nome: e.nome || '', categoria: e.categoria || '' });
    }
  }
  return map;
}

// Confronto per PAROLA INTERA, non sottostringa: normalizeStr(e.nome)
// .includes(w) faceva scattare falsi positivi quando w era contenuta
// dentro una parola diversa (es. "italia" è sottostringa di "italiano" —
// una gara PCS con "Italia" nel nome si agganciava per sbaglio a un
// "Campionato Italiano" capitato lo stesso giorno, bug osservato dal vivo).
// Sceglie il candidato con PIÙ parole in comune, non il primo che ne trova
// anche solo una: con più corse a tappe/classifiche generali nello stesso
// giorno (es. più tappe/classifiche del Giro d'Italia Next Gen lo stesso
// giorno), condividono tutte parole generiche come "italia" — serve il
// punteggio più alto per distinguere "Ottava Tappa" da "Classifica Generale".
function bestWordMatch(words, entries) {
  let best = null, bestScore = 0;
  for (const e of entries) {
    const nomeWords = new Set(normalizeStr(e.nome).split(' '));
    const score = words.reduce((s, w) => s + (nomeWords.has(w) ? 1 : 0), 0);
    if (score > bestScore) { bestScore = score; best = e; }
  }
  return best;
}

// Genere dedotto dall'id/categoria di una entry di calendario (i nostri id
// finiscono in _M/_F, es. "...ELI_F", oppure contengono "DONNE" nel nome
// per le gare femminili storiche) — usato per scartare a priori un
// candidato di sesso opposto rispetto all'atleta PCS in questione.
function _entryGenere(e) {
  if (/_F$/.test(e.id) || /\bDONNE\b/i.test(e.nome || '') || /\bDONNE\b/i.test(e.id)) return 'F';
  if (/_M$/.test(e.id)) return 'M';
  return null;
}

function matchGaraId(calMap, dateStr, pcsCat, pcsName, atletaGenere) {
  let entries = calMap.get(dateStr);
  if (!entries?.length) return null;
  if (atletaGenere) entries = entries.filter(e => { const g = _entryGenere(e); return !g || g === atletaGenere; });
  if (!entries.length) return null;
  const nameStr = normalizeStr(pcsName || '');
  if (entries.length === 1) {
    // Anche con un solo candidato in quella data, richiedi un minimo di
    // corrispondenza nel nome quando il nome PCS è abbastanza lungo da
    // essere significativo — altrimenti è solo una coincidenza di data
    // (frequente per le gare professionistiche italiane fuori calendario
    // FCI, che spesso cadono lo stesso giorno di una gara del circuito) e
    // l'abbinamento va lasciato vuoto (risultato extra, senza punti)
    // invece che agganciato per sbaglio alla gara del circuito.
    if (nameStr.length > 4) {
      const words = nameStr.split(' ').filter(w => w.length > 4);
      if (!bestWordMatch(words, entries)) return null;
    }
    return entries[0].id;
  }
  const catStr = (pcsCat || '').toLowerCase();
  let priority = null;
  if (/jun|u19/.test(catStr))                          priority = 'JUN';
  else if (/ali|u17|cadets/.test(catStr))              priority = 'AL';
  else if (/u23|elite|1\.[12]|2\.pro|wt/.test(catStr)) priority = 'ELI';
  if (priority) { const m = entries.find(e => e.id.includes(priority)); if (m) return m.id; }
  if (nameStr.length > 4) {
    const words = nameStr.split(' ').filter(w => w.length > 4);
    const byName = bestWordMatch(words, entries);
    if (byName) return byName.id;
  }
  // Né la categoria né il nome hanno trovato un candidato plausibile fra i
  // più eventi dello stesso giorno: NON indovinare il primo della lista —
  // è più sicuro lasciare il risultato "extra" (gara_id null, senza punti)
  // che agganciarlo per sbaglio a una gara del circuito non correlata
  // (bug osservato: gare professionistiche PCS attribuite per coincidenza
  // di data a una gara del circuito completamente diversa).
  if (priority || nameStr.length > 4) return null;
  return entries[0].id;
}

// ─── Estrazione dati dalla pagina rider/{slug}/{anno} ─────────────────────
// Foto, social e risultati stagionali sono tutti sulla stessa pagina —
// verificato dal vivo: un solo caricamento basta per tutto, dimezzando le
// richieste rispetto a visitare separatamente /rider/{slug} e /rider/{slug}/{anno}.

// PCS, per una stagione in cui il corridore non ha risultati, serve la pagina dell'ULTIMA stagione: senza controllo quei risultati venivano
// salvati con l'anno richiesto (Di Sante: gare del 2020 salvate come 2026). L'anno vero sta nel link della gara.
function urlYear(u) {
  const s = String(u || '');
  let m = s.match(/race\/[^/]+\/((?:19|20)\d{2})(?:\/|$)/);
  if (m) return +m[1];
  m = s.match(/race\/.+?-((?:19|20)\d{2})(?:-[a-z0-9-]+)?$/i);
  return m ? +m[1] : null;
}
// Ciclocross e gare invernali: lo slug porta l'anno d'inizio stagione (gara di gennaio con anno precedente nello slug): si accetta l'anno vicino a cavallo d'anno.
function yearMatches(r, season) {
  const y = urlYear(r.pcs_url);
  if (y == null || y === season) return true;
  const mo = parseInt(String(r.data || '').slice(5, 7), 10);
  return (y === season - 1 && mo >= 1 && mo <= 3) || (y === season + 1 && mo >= 11);
}
function onlyThisSeason(rows, season) {
  const withYear = rows.filter(r => urlYear(r.pcs_url) != null);
  if (withYear.length && withYear.every(r => !yearMatches(r, season))) return [];
  return rows.filter(r => yearMatches(r, season));
}

async function extractProfileAndResults(page, season) {
  const info = await page.evaluate(() => {
    const h1 = document.querySelector('h1');
    return { fullName: h1 ? h1.textContent.trim() : null };
  }).catch(() => ({ fullName: null }));

  // Storia squadra-per-anno: la pagina rider/{slug}/{anno} mostra SEMPRE
  // l'elenco completo della carriera (un link team/{slug}-{anno} per ogni
  // stagione, dentro un contenitore con classe "name"), non solo quella
  // dell'anno richiesto nell'URL — un solo caricamento basta per tutta la
  // carriera. Non salvata da nessun'altra tabella esistente (pcs_results
  // non ha colonna team): serve a ricostruire la storia di un
  // professionista puro senza nessun risultato/roster italiano che la porti
  // già (es. Pogačar, Vingegaard — mai su un team italiano).
  const teamHistory = await page.evaluate(() => {
    const out = [];
    for (const a of document.querySelectorAll('a[href]')) {
      // classList.contains invece del confronto esatto su className: una
      // pagina con la classe combinata (es. "name selected") faceva fallire
      // il match esatto e restituiva una cronologia squadre VUOTA per un
      // atleta che su PCS ce l'ha davvero (bug gemello trovato in
      // pcs-athlete-import-storico.js, stessa estrazione duplicata qui).
      if (!a.parentElement?.classList?.contains('name')) continue;
      const href = (a.getAttribute('href') || '').replace(/^\/+/, '');
      const m = href.match(/^team\/([a-z0-9-]+)-(\d{4})$/);
      if (!m) continue;
      // Livello squadra (WT/PRT/PT/CT/CLUB/NAT...) — PCS lo mostra tra
      // parentesi subito dopo il nome, nello stesso elemento .name già letto
      // qui sopra (nessuna richiesta in più). Distingue in modo affidabile
      // "quando un corridore passa professionista" — a differenza del solo
      // ultimo anno con risultati nativi, funziona anche se quell'anno un
      // corridore ha fatto pochi/zero punti pur essendo già passato pro.
      const tierMatch = a.parentElement.textContent.match(/\(([A-Z]{2,5})\)/);
      out.push({ season: parseInt(m[2], 10), name: a.textContent.trim(), slug: href, tier: tierMatch ? tierMatch[1] : null });
    }
    return out;
  }).catch(() => []);

  // Foto
  const imgSrc = await page.evaluate(() => {
    const img = [...document.querySelectorAll('img')]
      .find(i => i.src && i.src.includes('/images/riders/'));
    if (img) return img.src || img.dataset.src || null;
    const lazy = document.querySelector('[data-src*="/images/riders/"]');
    return lazy ? lazy.dataset.src : null;
  }).catch(() => null);

  let photo = null;
  if (imgSrc) {
    const bytes = await page.evaluate(async url => {
      try {
        const r = await fetch(url, { credentials: 'include' });
        if (!r.ok) return null;
        return Array.from(new Uint8Array(await r.arrayBuffer()));
      } catch { return null; }
    }, imgSrc).catch(() => null);
    if (bytes && bytes.length >= 1000) {
      const buf = Buffer.from(bytes);
      const isJpeg = buf[0] === 0xFF && buf[1] === 0xD8;
      const isPng  = buf[0] === 0x89 && buf[1] === 0x50;
      if (isJpeg || isPng) photo = buf;
    }
  }

  // Social
  const socials = await page.evaluate(() => {
    const result = {};
    for (const a of document.querySelectorAll('a[href]')) {
      const h = (a.href || '').replace(/\/$/, '');
      if (!result.instagram && /instagram\.com\/(?!p\/|reel\/)[^/?"#]+/.test(h)) result.instagram = h;
      if (!result.twitter   && /(twitter\.com|x\.com)\/(?!i\/)[^/?"#]+/.test(h)) result.twitter = h;
      if (!result.strava    && /strava\.com\/(athletes|clubs)\/[^?"#]+/.test(h)) result.strava = h;
      if (!result.facebook  && /facebook\.com\/(?!sharer)[^/?"#]+/.test(h)) result.facebook = h;
    }
    return result;
  }).catch(() => ({}));

  // Risultati stagionali + paese (bandierina PCS: <span class="flag it"></span>
  // subito prima del link gara — il secondo token della class è il codice ISO-2).
  const results = await page.evaluate((season) => {
    const rows = [];
    const tables = [...document.querySelectorAll('table')];

    for (const table of tables) {
      const headers = [...table.querySelectorAll('th')].map(th => th.textContent.trim().toLowerCase());
      const hasResult = headers.some(h => /result|ris\.|pos|place/.test(h));
      const hasRace   = headers.some(h => /race|gara|corsa/.test(h));
      if (!hasResult && !hasRace) continue;

      let iDate = -1, iRace = -1, iCat = -1, iResult = -1, iTime = -1;
      headers.forEach((h, i) => {
        if (iDate   < 0 && /date|data/.test(h))               iDate   = i;
        if (iRace   < 0 && /race|gara|corsa/.test(h))         iRace   = i;
        if (iCat    < 0 && /cat|class/.test(h))               iCat    = i;
        if (iResult < 0 && /result|ris\.|pos|place/.test(h))  iResult = i;
        if (iTime   < 0 && /time|gap|distacco|\//.test(h))    iTime   = i;
      });

      if (iDate < 0 || iRace < 0 || iResult < 0) {
        const trs = table.querySelectorAll('tbody tr');
        if (!trs.length) continue;
        const firstRow = [...trs[0].querySelectorAll('td')];
        if (firstRow.length < 3) continue;
        if (/^\d{1,2}\.\d{2}$/.test(firstRow[0]?.textContent?.trim())) {
          iDate = 0; iRace = 1;
          iResult = firstRow.length >= 5 ? 3 : 2;
          iTime   = firstRow.length >= 6 ? 4 : -1;
          iCat    = firstRow.length >= 4 ? 2 : -1;
        } else {
          continue;
        }
      }

      let lastCountry = null;   // vedi commento sotto sulla propagazione bandiera
      let lastTourName = null;  // vedi commento sotto sulla propagazione nome giro
      // La riga "classifica generale" di un giro appare PRIMA delle sue
      // tappe nella tabella (ordine: titolo tour → Points classification →
      // General classification → Tappa N (ultima) → … → Tappa 1 (prima) →
      // titolo tour successivo — verificato dal vivo sul DOM), quindi non ha
      // ancora una data nota nel momento in cui viene incontrata. Va tenuta
      // in sospeso e risolta con la data della primissima tappa reale
      // incontrata subito dopo (che, in quest'ordine, è proprio l'ultima
      // tappa del giro — esattamente la data giusta per il risultato finale).
      let pendingGC = null;
      for (const tr of table.querySelectorAll('tbody tr')) {
        const cells = [...tr.querySelectorAll('td')];
        if (cells.length < 3) continue;

        const dateRaw   = cells[iDate]?.textContent?.trim() || '';
        const raceCell  = cells[iRace];
        const resultRaw = cells[iResult]?.textContent?.trim() || '';
        const timeRaw   = iTime >= 0 ? (cells[iTime]?.textContent?.trim() || '') : '';
        const catRaw    = iCat  >= 0 ? (cells[iCat]?.textContent?.trim()  || '') : '';
        const rawRaceText = raceCell?.textContent?.trim() || '';

        // Bandiera: nelle corse a tappe SOLO la riga "riepilogo tour" porta la
        // bandierina — le singole tappe (e le righe di classifica generale/
        // punti/ecc.) non la ripetono. Senza propagazione, ogni tappa di una
        // corsa a tappe estera risulterebbe senza paese e verrebbe esclusa dal
        // "palmares estero" sul frontend (bug osservato: corridore con una
        // corsa a tappe francese, 0 risultati esteri mostrati). Va calcolata
        // PRIMA di eventuali "continue" successivi, così la bandiera della
        // riga di riepilogo (che viene comunque scartata per data/risultato
        // non validi) si propaga alle tappe successive nella stessa sequenza.
        const flagEl = raceCell?.querySelector('span.flag');
        const flagClasses = flagEl ? [...flagEl.classList] : [];
        const ownCountry = flagClasses.find(c => c !== 'flag') || null;
        if (ownCountry) lastCountry = ownCountry;
        const country = ownCountry || lastCountry;

        const dm = dateRaw.match(/^(\d{1,2})\.(\d{2})$/);
        if (!dm) {
          // Righe senza data singola sono di tre tipi:
          //  - la riga "titolo tour" vera e propria (es. "Ronde de l'Isard
          //    (2.2U)"), che nel DOM usa uno <span> semplice — è questa che
          //    vogliamo come prefisso per le tappe successive;
          //  - la riga di riepilogo "General classification" (posizione
          //    finale) — mettiamo da parte posizione/categoria/paese in
          //    pendingGC, risolta più sotto sulla prima tappa incontrata;
          //  - le altre righe di riepilogo ("Points classification", "KOM
          //    classification", "Youth classification", ecc.), ignorate:
          //    non sono classifiche che seguiamo sul circuito.
          // Tutte queste righe usano nel DOM la stessa coppia di span
          // imob/idesk delle tappe, quindi vanno escluse anche dal nome del
          // giro, altrimenti sovrascrivono il titolo vero con
          // "General classificationGeneral classification".
          const isClassificationRow = !!raceCell?.querySelector('.imob, .idesk');
          if (isClassificationRow) {
            if (/general classification/i.test(rawRaceText) && lastTourName) {
              const posStr = resultRaw.replace(/[^0-9]/g, '');
              const posizione = posStr ? parseInt(posStr) : null;
              if (posizione && posizione >= 1 && posizione <= 999) {
                pendingGC = { tourName: lastTourName, posizione, catRaw, country };
              }
            }
          } else if (rawRaceText) {
            lastTourName = rawRaceText;
            pendingGC = null; // nuovo giro iniziato: eventuale GC non risolta va scartata
          }
          continue;
        }
        const data = `${season}-${dm[2].padStart(2,'0')}-${dm[1].padStart(2,'0')}`;

        const raceLink = raceCell?.querySelector('a');
        let pcs_race_slug = null;
        let pcs_url = null;
        let isStage = false;
        let tourSlug = null;
        if (raceLink) {
          const href = raceLink.getAttribute('href') || '';
          pcs_url = href.replace(/^\/+/, '');
          // PCS usa "race/slug/anno/result" (senza slash iniziale) per le gare
          // normali e "national-race/slug/anno/result" per quelle nazionali —
          // e per le corse a tappe l'ultimo segmento è "stage-N" invece di
          // "result": va incluso nello slug, altrimenti tutte le tappe della
          // stessa corsa collidono sulla stessa chiave e si sovrascrivono a
          // vicenda nell'upsert (onConflict atleta_id,season,pcs_race_slug).
          let m = href.match(/(?:^|\/)(?:national-)?race\/([a-z0-9-]+)\/\d{4}\/?(.*)$/i);
          // nuovo formato dei link PCS (da settembre 2026): race/<gara>-<anno>-<result|stage-N|gc|...> invece di race/<gara>/<anno>/<...>
          if (!m) { const n = href.match(/(?:^|\/)(?:national-)?race\/([a-z0-9-]+?)-(\d{4})(?:-(.+))?$/i); if (n) m = [n[0], n[1], n[3] || '']; }
          if (m) {
            const stagePart = m[2] && m[2] !== 'result' ? '-' + m[2].replace(/\//g, '-') : '';
            pcs_race_slug = m[1] + stagePart;
            isStage = !!stagePart;
            tourSlug = m[1];
          }
        }
        if (!rawRaceText || !pcs_race_slug) continue;

        // Risolvi la classifica generale in sospeso: la prima tappa reale
        // incontrata dopo la riga "General classification" dello stesso
        // giro è la sua ultima tappa (la tabella lista dal risultato più
        // recente al più vecchio) — la data giusta per il piazzamento finale.
        if (pendingGC && isStage && pendingGC.tourName === lastTourName && tourSlug) {
          rows.push({
            data,
            gara_name: `${pendingGC.tourName} — Classifica Generale`,
            pcs_race_slug: tourSlug + '-gc',
            pcs_url: `race/${tourSlug}/${season}/gc`,
            posizione: pendingGC.posizione,
            distacco: null,
            cat: pendingGC.catRaw,
            country: pendingGC.country,
          });
        }
        pendingGC = null;

        // Il DOM ha DUE etichette sovrapposte per le tappe (una breve per
        // mobile "S4", una estesa per desktop "Stage 4" — entrambe presenti
        // sempre, mostrate alternativamente via CSS), quindi il testo grezzo
        // concatena "S4Stage 4 - Matera › Corato" senza separatore. Tenendo
        // solo da "Stage " in poi si ottiene l'etichetta leggibile, e
        // anteponendo il nome del giro si ottiene lo stile PCS completo.
        const stageIdx = rawRaceText.indexOf('Stage ');
        const cleanedLabel = stageIdx >= 0 ? rawRaceText.slice(stageIdx) : rawRaceText;
        const gara_name = (isStage && lastTourName) ? `${lastTourName} — ${cleanedLabel}` : cleanedLabel;

        const posStr = resultRaw.replace(/[^0-9]/g, '');
        const posizione = posStr ? parseInt(posStr) : null;
        if (!posizione || posizione < 1 || posizione > 999) continue;

        let distacco = null;
        if (posizione === 1) {
          distacco = null;
        } else if (timeRaw && timeRaw !== '-' && timeRaw !== '0:00:00') {
          distacco = timeRaw.startsWith('+') ? timeRaw : (timeRaw ? '+' + timeRaw : null);
        }

        rows.push({ data, gara_name, pcs_race_slug, pcs_url, posizione, distacco, cat: catRaw, country });
      }

      if (rows.length > 0) break;
    }

    return rows;
  }, season).catch(() => []);

  return { fullName: info.fullName, photo, socials, results, teamHistory };
}

async function searchPcsRider(page, ath, gotoPcsPage) {
  const nav = await gotoPcsPage(
    page,
    `https://www.procyclingstats.com/search.php?search=${encodeURIComponent(`${ath.nome} ${ath.cognome}`)}`,
    { readySelector: 'body' }
  );
  if (!nav.ok) return null;

  const hrefs = await page.evaluate(() =>
    [...document.querySelectorAll('a[href]')]
      .map(a => a.getAttribute('href'))
      .filter(h => h && /\/rider\/[a-z0-9-]+$/.test(h))
  ).catch(() => []);

  if (!hrefs.length) return null;
  const gn = slugify(ath.nome);
  const sn = slugify(ath.cognome);
  const scored = hrefs.map(h => {
    const m = h.match(/\/rider\/([a-z0-9-]+)$/);
    if (!m) return null;
    const s = m[1];
    let score = 0;
    for (const p of gn.split('-')) if (s.includes(p)) score++;
    for (const p of sn.split('-')) if (s.includes(p)) score++;
    return { slug: s, score };
  }).filter(Boolean).sort((a, b) => b.score - a.score);
  return scored[0]?.score > 0 ? scored[0].slug : null;
}

// ─── Supabase ─────────────────────────────────────────────────────────────

async function uploadPhoto(sb, slug, buf) {
  const ext = (buf[0] === 0x89 && buf[1] === 0x50) ? 'png' : 'jpeg';
  const storagePath = `atletas/pcs/${slug}.${ext}`;
  const { error } = await sb.storage.from('photos')
    .upload(storagePath, buf, { contentType: `image/${ext}`, upsert: true });
  if (error) throw error;
  return `/photos/${storagePath}`;
}

async function upsertOverrides(sb, entityId, fields) {
  const rows = Object.entries(fields)
    .filter(([, v]) => v != null)
    .map(([field, new_value]) => ({ entity_type: 'atleta', entity_id: entityId, field, new_value, edited_by: null }));
  if (!rows.length) return;
  const { error } = await sb.from('entity_overrides')
    .upsert(rows, { onConflict: 'entity_type,entity_id,field' });
  if (error) throw error;
}

async function getExistingPhotoIds(sb) {
  const { data } = await sb.from('entity_overrides')
    .select('entity_id').eq('entity_type', 'atleta').eq('field', 'photo_url')
    .not('new_value', 'is', null).limit(5000);
  return new Set((data || []).map(r => r.entity_id));
}

async function getSavedSlugs(sb) {
  // Paginato come getPhantomAthletes/getAthletesWithResults: PostgREST
  // limita di default a 1000 righe per risposta indipendentemente dal
  // .limit() richiesto — con oltre 2000 slug salvati un limit(5000) fisso
  // ne perdeva la maggioranza per ordine di ritorno arbitrario, facendo
  // ripartire da zero (guess del nome) proprio gli atleti già risolti in
  // passato, incluso il caso concreto di uno slug corretto sovrascritto da
  // un guess sbagliato al giro successivo.
  const map = new Map();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.from('entity_overrides')
      .select('entity_id, new_value')
      .eq('entity_type', 'atleta').eq('field', 'pcs_slug')
      .not('new_value', 'is', null).range(from, from + PAGE - 1);
    if (error) throw error;
    if (!data || !data.length) break;
    for (const r of data) map.set(r.entity_id, r.new_value);
    if (data.length < PAGE) break;
  }
  return map;
}

// Atleti con ALMENO una riga di storicità squadra già salvata — usato da
// --skip-complete per NON considerare "completo" chi ha già foto+risultati
// ma non ha mai avuto teamHistory estratta con successo (es. per un bug di
// estrazione poi risolto, o una pagina caricata prima che PCS mostrasse la
// squadra): senza questo, quegli atleti restavano scartati per sempre dai
// giri settimanali successivi (bug reale osservato: Bettiol e altri ~3500
// atleti con foto+risultati regolari ma 0 righe in pcs_team_history).
async function getAthletesWithTeamHistory(sb) {
  const ids = new Set();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.from('pcs_team_history')
      .select('atleta_id').range(from, from + PAGE - 1);
    if (error) throw error;
    if (!data || !data.length) break;
    for (const r of data) ids.add(r.atleta_id);
    if (data.length < PAGE) break;
  }
  return ids;
}

// "non trovato su PCS" persistente — senza questo, ogni giro settimanale
// ri-cercava da capo TUTTI i ~11.900 atleti ciclismo.info mai trovati su
// PCS (richiedendo giorni invece di un giorno, segnalato dall'utente).
// Il valore salvato è la data ISO dell'ultimo controllo (non solo un flag),
// per poter ridare una chance periodica a chi è ancora plausibilmente
// attivo — vedi shouldSkipNotFound.
async function getNotFoundMap(sb) {
  const map = new Map();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.from('entity_overrides')
      .select('entity_id, new_value')
      .eq('entity_type', 'atleta').eq('field', 'pcs_not_found')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    if (!data || !data.length) break;
    for (const r of data) map.set(r.entity_id, r.new_value);
    if (data.length < PAGE) break;
  }
  return map;
}

async function setNotFound(sb, entityId) {
  const { error } = await sb.from('entity_overrides')
    .upsert({ entity_type: 'atleta', entity_id: entityId, field: 'pcs_not_found', new_value: new Date().toISOString(), edited_by: null },
      { onConflict: 'entity_type,entity_id,field' });
  if (error) throw error;
}

async function clearNotFound(sb, entityId) {
  const { error } = await sb.from('entity_overrides')
    .delete().eq('entity_type', 'atleta').eq('entity_id', entityId).eq('field', 'pcs_not_found');
  if (error) throw error;
}

// Ultimo anno noto di attività su ciclismo.info per ciascun atleta — usato
// insieme a getNotFoundMap per decidere chi vale la pena ricontrollare: un
// atleta fermo da anni (verosimilmente ritirato) non ricomparirà mai dal
// nulla su PCS, mentre uno attivo di recente potrebbe passare a una
// squadra Continental/estera in qualunque momento. Stessa query paginata
// già usata in pcs-athlete-import-storico.js (loadAtletiStorici).
async function getLastYearMap(sb) {
  // Paginazione per chiave (id > ultimo visto), come getActivityContext: con l'offset ogni pagina rileggeva tutte le
  // precedenti e verso la riga 43.000 il database annullava la richiesta (statement timeout, 05/12/2026): lo script
  // si fermava prima di aprire PCS, senza messaggio nel registro.
  const map = new Map();
  const PAGE = 1000;
  let last = 0;
  for (;;) {
    let data = null;
    for (let i = 0; data === null; i++) {
      const r = await sb.from('ciclismo_results')
        .select('id, atleta_id, stagione')
        .not('atleta_id', 'is', null)
        .gt('id', last).order('id').limit(PAGE);
      if (!r.error) { data = r.data || []; break; }
      if (i >= 3) throw new Error(`Supabase (ciclismo_results, id>${last}): ${r.error.message || JSON.stringify(r.error)}`);
      await new Promise(res => setTimeout(res, 1500 * (i + 1)));
    }
    if (!data.length) break;
    for (const r of data) {
      const y = parseInt(r.stagione, 10);
      if (!isNaN(y) && (!map.has(r.atleta_id) || y > map.get(r.atleta_id))) map.set(r.atleta_id, y);
    }
    last = data[data.length - 1].id;
    if (data.length < PAGE) break;
  }
  return map;
}

// Politica di re-check per i "non trovato": un fermo definitivo per chi è
// verosimilmente ritirato (ultimo anno noto troppo lontano), altrimenti un
// re-check periodico (non ad ogni giro) per chi è ancora plausibilmente in
// attività. Vedi discussione con l'utente 2026-09-02.
const RETIRED_AFTER_YEARS = 3;   // oltre questa distanza dall'anno corrente, skip permanente
const RECHECK_AFTER_DAYS  = 90;  // altrimenti, ricontrolla solo se l'ultimo giro è più vecchio di così
function shouldSkipNotFound(atletaId, { notFoundMap, lastYearMap, fciAll, season }) {
  const checkedAt = notFoundMap.get(atletaId);
  if (!checkedAt) return false; // mai controllato prima — controlla sempre
  const effectiveLastYear = fciAll.has(atletaId) ? season : lastYearMap.get(atletaId);
  if (effectiveLastYear != null && (season - effectiveLastYear) > RETIRED_AFTER_YEARS) return true;
  const daysSinceCheck = (Date.now() - new Date(checkedAt).getTime()) / 86400000;
  return daysSinceCheck < RECHECK_AFTER_DAYS;
}

// ─── Regola "solo attivi" (--only-active) ───────────────────────────────────
// Tutto RELATIVO alla stagione del giro (SEASON = anno corrente, o --season):
// nel 2026 la finestra "apparsi" parte dal 2022, nel 2027 dal 2023, ecc.
//   Fase 1: l'atleta deve comparire nei nostri risultati (ciclismo_results o
//           pcs_results) da SEASON-APPEARED_YEARS+1 in poi, oppure essere nel
//           nucleo del giro (ranking FCI / fantasmi della stagione).
//   Fase 2: sull'ultimo team salvato da PCS (pcs_team_history):
//           - nessun team salvato            -> si processa (non si può giudicare)
//           - ultima stagione >= SEASON-1    -> si processa ad ogni giro
//           - team professionistico con ultima stagione >= SEASON-PRO_RECHECK_YEARS
//                                            -> ricontrollo ogni RECHECK_AFTER_DAYS
//           - altro (club, o pro fermo da più)-> saltato
const APPEARED_YEARS = 3;   // finestra "apparsi": SEASON-2 .. SEASON (2026 -> dal 2024)
const PRO_RECHECK_YEARS = 2; // pro con ultimo team entro SEASON-2: ricontrollo periodico
const PRO_TIERS = new Set(['WT', 'WTW', 'PRT', 'PRW', 'CT', 'CTW']);
async function getActivityContext(sb, season) {
  const PAGE = 1000;
  const minYear = season - APPEARED_YEARS + 1;
  const appeared = new Map(); // atleta_id -> ultimo anno visto (>= minYear)
  const bump = (id, y) => { if (id && !isNaN(y) && y >= minYear && (!appeared.has(id) || y > appeared.get(id))) appeared.set(id, y); };
  // Paginazione per chiave (id > ultimo visto): con offset profondi su tabelle
  // da ~1M righe (pcs_results) ogni pagina rilegge tutto ciò che la precede e
  // va in timeout. Qui ogni pagina costa uguale. Con retry e errore leggibile.
  const keyset = async (label, build, onRows) => {
    let last = 0;
    for (;;) {
      let rows = null;
      for (let i = 0; rows === null; i++) {
        const { data, error } = await build().gt('id', last).order('id').limit(PAGE);
        if (!error) { rows = data || []; break; }
        if (i >= 3) throw new Error(`Supabase (${label}, id>${last}): ${error.message || JSON.stringify(error)}`);
        await new Promise(r => setTimeout(r, 1500 * (i + 1)));
      }
      if (!rows.length) break;
      onRows(rows);
      last = rows[rows.length - 1].id;
      if (rows.length < PAGE) break;
    }
  };
  await keyset('ciclismo_results',
    () => sb.from('ciclismo_results').select('id, atleta_id, stagione').not('atleta_id', 'is', null).gte('stagione', String(minYear)),
    rows => { for (const r of rows) bump(r.atleta_id, parseInt(r.stagione, 10)); });
  await keyset('pcs_results',
    () => sb.from('pcs_results').select('id, atleta_id, season').gte('season', minYear),
    rows => { for (const r of rows) bump(r.atleta_id, parseInt(r.season, 10)); });
  // Ultimo team (stagione più recente, fino a season+1 per i contratti già noti)
  // e ultimo aggiornamento della cronologia (serve al ricontrollo periodico).
  const team = new Map(); // atleta_id -> { season, tier, updated }
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.from('pcs_team_history').select('atleta_id, season, tier, updated_at')
      .order('atleta_id').order('season').range(from, from + PAGE - 1);
    if (error) throw new Error(`Supabase (pcs_team_history, offset ${from}): ${error.message || JSON.stringify(error)}`);
    if (!data || !data.length) break;
    for (const r of data) {
      const t = team.get(r.atleta_id) || { season: -1, tier: null, updated: 0 };
      const u = r.updated_at ? new Date(r.updated_at).getTime() : 0;
      if (u > t.updated) t.updated = u;
      if (r.season <= season + 1 && r.season >= t.season) { t.season = r.season; t.tier = r.tier; }
      team.set(r.atleta_id, t);
    }
    if (data.length < PAGE) break;
  }
  return { appeared, team, season };
}
// Ritorna 'active' | 'recheck' | 'skip'. Chi è nel nucleo del giro (FCI/fantasmi)
// è sempre 'active'.
function classifyActivity(atletaId, ctx, coreIds) {
  if (coreIds.has(atletaId)) return 'active';
  // Ricomparso di recente nei nostri risultati (stagione corrente o precedente):
  // sempre attivo, anche se l'ultimo team salvato su PCS è vecchio — copre chi
  // torna a correre dopo anni di stop.
  if (ctx.appeared.get(atletaId) >= ctx.season - 1) return 'active';
  const t = ctx.team.get(atletaId);
  // Team della stagione corrente o precedente su PCS: attivo, anche se non
  // compare nei nostri risultati (corre all'estero / con un team che noi non
  // seguiamo: Pritchard, Merino, Solomon).
  if (t && t.season >= ctx.season - 1) return 'active';
  if (!ctx.appeared.has(atletaId)) return 'skip';
  if (!t || t.season < 0) return 'active';
  if (PRO_TIERS.has(t.tier) && t.season >= ctx.season - PRO_RECHECK_YEARS) {
    const days = (Date.now() - t.updated) / 86400000;
    return days >= RECHECK_AFTER_DAYS ? 'active' : 'recheck';
  }
  return 'skip';
}

async function getAthletesWithResults(sb, season) {
  // Paginato come getPhantomAthletes: pcs_results ha già oltre 27000 righe
  // (molti risultati per atleta), un limit(5000) fisso ne perdeva la
  // maggior parte per ordine di ritorno arbitrario — --skip-complete non
  // vedeva mai la maggioranza degli atleti come "già fatti" e li
  // riprocessava inutilmente ad ogni rilancio.
  const ids = new Set();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.from('pcs_results')
      .select('atleta_id').eq('season', season).range(from, from + PAGE - 1);
    if (error) throw error;
    if (!data || !data.length) break;
    for (const r of data) ids.add(r.atleta_id);
    if (data.length < PAGE) break;
  }
  return ids;
}

// Atleti "fantasma": non registrati con la FCI (di solito stranieri o
// professionisti) ma comunque presenti in pcs_gara_results — arrivati lì
// perché hanno corso in una gara del circuito ICS con pagina PCS completa
// scrapata (es. un corridore di team estero al Circuito del Porto). Hanno
// già una pagina sul sito (costruita al volo dal frontend a partire dai
// risultati), ma restano senza foto/social/palmares se non processati anche
// qui. rider_name è nel formato PCS "Cognome Nome" (es. "Viviani Attilio").
//
// ATTENZIONE duplicati: un atleta FCI con secondo nome (es. "Maya Yvette
// Kingma") spesso compare su PCS senza ("Kingma Maya") — usare solo la prima
// parola di rider_name come "cognome" creava un profilo fantasma duplicato
// (KINGMA_MAYA) accanto a quello FCI vero (KINGMA_MAYA_YVETTE). fciAthletes
// permette di riconoscere questi casi e saltarli: si prova il cognome più
// lungo possibile (per gestire cognomi doppi come "Longo Borghini", "De
// Angelis") confrontandolo con i cognomi FCI noti, poi si verifica che la
// prima parola del nome coincida — se sì, il fantasma è già coperto da un
// atleta FCI esistente e non va creato.
async function getPhantomAthletes(sb, season, fciAthletes = new Map()) {
  const all = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.from('pcs_gara_results')
      .select('atleta_id, rider_name')
      .eq('season', season)
      .not('atleta_id', 'is', null)
      .range(from, from + PAGE - 1);
    if (error) throw error;
    if (!data || !data.length) break;
    all.push(...data);
    if (data.length < PAGE) break;
  }

  // Indice cognomi FCI noti: tupla di parole (in stringa) → lista atleti
  const normWords = s => normalizeStr(s).split(' ').filter(Boolean);
  const fciByCognome = new Map();
  let maxCognomeLen = 1;
  for (const a of fciAthletes.values()) {
    const cogWords = normWords(a.cognome);
    if (!cogWords.length) continue;
    maxCognomeLen = Math.max(maxCognomeLen, cogWords.length);
    const key = cogWords.join(' ');
    if (!fciByCognome.has(key)) fciByCognome.set(key, []);
    fciByCognome.get(key).push({ nomeWords: normWords(a.nome) });
  }

  const map = new Map();
  let skippedDupes = 0;
  for (const r of all) {
    if (map.has(r.atleta_id)) continue;
    const words = normWords(r.rider_name || '');
    if (words.length) {
      let isDupe = false;
      for (let clen = Math.min(maxCognomeLen, words.length - 1 || 1); clen >= 1; clen--) {
        const candidates = fciByCognome.get(words.slice(0, clen).join(' '));
        if (!candidates) continue;
        const nomeWords = words.slice(clen);
        if (nomeWords.length && candidates.some(c => c.nomeWords[0] === nomeWords[0])) { isDupe = true; }
        break; // prova solo il cognome noto più lungo possibile, non i più corti
      }
      if (isDupe) { skippedDupes++; continue; }
    }
    const parts = (r.rider_name || '').trim().split(/\s+/);
    const cognome = parts[0] || r.atleta_id;
    const nome = parts.slice(1).join(' ') || cognome;
    map.set(r.atleta_id, { atleta_id: r.atleta_id, nome, cognome });
  }
  if (skippedDupes) console.log(`[fantasma] ${skippedDupes} scartati perché già coperti da un atleta FCI con nome esteso diverso`);
  return map;
}

async function upsertResults(sb, rows) {
  if (!rows.length) return;
  const { error } = await sb.from('pcs_results')
    .upsert(rows, { onConflict: 'atleta_id,season,pcs_race_slug' });
  if (error) throw error;
}

async function upsertTeamHistory(sb, atletaId, teamHistory) {
  if (!teamHistory?.length) return;
  // Dedup per stagione: PCS a volte elenca due link team/{slug}-{anno} per lo
  // STESSO anno (es. trasferimento a stagione in corso, o doppia voce nel
  // menu carriera) — la chiave di conflitto dell'upsert è (atleta_id,season),
  // quindi due righe con la stessa stagione nello stesso batch fanno fallire
  // l'INTERO upsert con "ON CONFLICT DO UPDATE command cannot affect row a
  // second time" (comportamento noto di Postgres), perdendo TUTTE le
  // stagioni dell'atleta invece che solo quella duplicata — bug reale
  // osservato su 262 atleti nel primo backfill di massa (incluso Bettiol).
  // Tiene l'ULTIMA occorrenza di ogni stagione (teamHistory è nell'ordine del
  // DOM, la voce più recente della carriera per quell'anno vince).
  const bySeason = new Map();
  for (const t of teamHistory) bySeason.set(t.season, t);
  const rows = [...bySeason.values()].map(t => ({
    atleta_id: atletaId, season: t.season, team: t.name, team_pcs_slug: t.slug, tier: t.tier || null, updated_at: new Date().toISOString(),
  }));
  const { error } = await sb.from('pcs_team_history').upsert(rows, { onConflict: 'atleta_id,season' });
  if (error) throw error;
}

// ─── Main ──────────────────────────────────────────────────────────────────

(async () => {
  const { createClient } = require('@supabase/supabase-js');
  const ws = require('ws');
  const { launchPcsBrowser, gotoPcsPage, humanDelay, withTimeout } = require('./pcs-browser');

  const sb = createClient(SUPABASE_URL, SUPABASE_SECRET, { realtime: { transport: ws } });

  console.log(`=== PCS Import unificato (foto+social+risultati) [stagione ${SEASON}] ===\n`);

  // 1. Atleti da processare — carica sempre tutti gli atleti FCI (serve come
  // riferimento anti-duplicati per i "fantasma", anche in modalità --atleta-id)
  const fciAll = new Map();
  for (const cat of ATH_CATS) {
    const f = path.join(RANK_DIR, `${cat}.json`);
    if (!fs.existsSync(f)) { console.log(`Mancante: ${cat}.json`); continue; }
    // genere dedotto dal suffisso del file ranking (_M/_F) — usato da
    // matchGaraId per non agganciare per sbaglio un risultato PCS alla gara
    // del sesso sbagliato quando quel giorno il calendario ha una sola gara
    // in quella data (es. Milano-Sanremo maschile abbinata per errore a
    // "MILANO_SANREMO_DONNE" per sola coincidenza di parole nel nome).
    const genere = cat.endsWith('_F') ? 'F' : 'M';
    for (const a of JSON.parse(fs.readFileSync(f, 'utf8')))
      if (a.atleta_id && !fciAll.has(a.atleta_id)) fciAll.set(a.atleta_id, { ...a, genere });
  }

  const athMap = new Map();
  let idsFileSlugs = null; // atleta_id -> slug confermato manualmente (da pcs-link-found.py)
  if (SINGLE_ID) {
    if (fciAll.has(SINGLE_ID)) athMap.set(SINGLE_ID, fciAll.get(SINGLE_ID));
    if (!athMap.size) {
      // Non nei ranking FCI — prova tra gli atleti "fantasma" (pcs_gara_results)
      const phantoms = await getPhantomAthletes(sb, SEASON, fciAll);
      if (phantoms.has(SINGLE_ID)) athMap.set(SINGLE_ID, phantoms.get(SINGLE_ID));
    }
    if (!athMap.size) {
      // Non nei ranking FCI né fantasma — prova nel roster (extra_roster.json
      // + manual-athletes live), come nel giro normale (vedi rosterPcsSlugs sotto).
      const addRoster = (obj) => {
        for (const bucket of Object.values(obj || {})) {
          const a = (bucket.atleti || []).find(x => x.atleta_id === SINGLE_ID && x.pcs_slug);
          if (a) return { atleta_id: a.atleta_id, cognome: a.cognome || a.atleta_id, nome: a.nome || '', pcs_slug: a.pcs_slug };
        }
        return null;
      };
      let found = null;
      try { found = addRoster(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'extra_roster.json'), 'utf8'))); } catch {}
      for (const url of (found ? [] : ['https://italiacrit.onrender.com/api/data/pcs-extra-roster', 'https://italiacrit.onrender.com/api/data/manual-athletes'])) {
        try { const r = await fetch(url); if (r.ok) { found = addRoster(await r.json()); if (found) break; } } catch {}
      }
      if (found) athMap.set(SINGLE_ID, found);
    }
    if (!athMap.size) {
      // Atleta importato da ciclismo.info senza pcs_slug ancora noto (stesso
      // caso gestito nel giro normale più sotto, "addedCiclismo") — qui la
      // modalità --atleta-id lo saltava perché il ramo sopra richiede un
      // pcs_slug già confermato: si prova comunque, la ricerca per nome più
      // sotto (searchPcsRider) risolve lo slug da sola.
      try {
        const r = await fetch('https://italiacrit.onrender.com/api/data/manual-athletes');
        if (r.ok) {
          const data = await r.json();
          for (const bucket of Object.values(data || {})) {
            const a = (bucket.atleti || []).find(x => x.atleta_id === SINGLE_ID);
            if (a) { athMap.set(SINGLE_ID, { atleta_id: a.atleta_id, cognome: a.cognome || a.atleta_id, nome: a.nome || '' }); break; }
          }
        }
      } catch {}
    }
    if (!athMap.size) { console.error(`Atleta ${SINGLE_ID} non trovato né nei ranking né tra i fantasma né nel roster`); process.exit(1); }
  } else if (IDS_FILE) {
    // Lista mirata (es. profili trovati a mano e confermati via pcs-link-found.py,
    // oppure atleti da riprocessare per un campo mancante come team history)
    const entries = JSON.parse(fs.readFileSync(IDS_FILE, 'utf8'));
    idsFileSlugs = new Map();
    const phantoms = await getPhantomAthletes(sb, SEASON, fciAll);
    // Fallback su manual-athletes (source ciclismo_info): molti professionisti
    // (es. Bettiol) non sono nei ranking FCI dell'anno corrente né tra i
    // "fantasma" di quest'anno — senza questo fallback (già usato nel giro
    // normale, vedi "addedCiclismo" sopra) --ids-file li scartava in silenzio
    // anche quando avevano già uno slug PCS noto pronto da riusare.
    let manualAthletes = null;
    async function getManualAthlete(id) {
      if (manualAthletes === null) {
        manualAthletes = new Map();
        try {
          const r = await fetch('https://italiacrit.onrender.com/api/data/manual-athletes');
          if (r.ok) {
            const data = await r.json();
            for (const bucket of Object.values(data || {})) {
              for (const a of (bucket.atleti || [])) {
                if (a.atleta_id) manualAthletes.set(a.atleta_id, { atleta_id: a.atleta_id, cognome: a.cognome || a.atleta_id, nome: a.nome || '' });
              }
            }
          }
        } catch {}
      }
      return manualAthletes.get(id) || null;
    }
    let skipped = 0;
    for (const e of entries) {
      let a = fciAll.get(e.atleta_id) || phantoms.get(e.atleta_id);
      if (!a) a = await getManualAthlete(e.atleta_id);
      if (!a && e.cognome) a = { atleta_id: e.atleta_id, cognome: e.cognome, nome: e.nome || '' };   // profilo appena creato (pcs-create-missing-athletes.js)
      if (!a) { skipped++; continue; }
      athMap.set(e.atleta_id, a);
      if (e.slug) idsFileSlugs.set(e.atleta_id, e.slug);
    }
    if (skipped) console.log(`[ids-file] ${skipped} non trovati né in FCI né tra i fantasma né in manual-athletes, saltati`);
    console.log(`${athMap.size} atleti da --ids-file=${IDS_FILE}`);
  } else {
    for (const [id, a] of fciAll) athMap.set(id, a);
    console.log(`${athMap.size} atleti unici in ${ATH_CATS.join(', ')}`);

    if (INCLUDE_PHANTOMS) {
      const phantoms = await getPhantomAthletes(sb, SEASON, fciAll);
      let added = 0;
      for (const [id, a] of phantoms) {
        if (!athMap.has(id)) { athMap.set(id, a); added++; }
      }
      console.log(`+ ${added} atleti "fantasma" da pcs_gara_results (non registrati FCI)`);
    }

    // Atleti del ciclocross (05/12/2026): chi corre solo nel ciclocross non era mai cercato su PCS. Si prendono Elite,
    // Under 23 e Juniores della stagione in corso e della precedente (file data/ciclocross, aggiornati da cx_import).
    // Il nome nel file e "COGNOME NOME" tutto insieme: si usa quello della strada se c'e, altrimenti prima parola =
    // cognome e il resto = nome (le varianti di pcsAthleteSlugCandidates coprono i cognomi composti).
    let addedCx = 0;
    try {
      const cxDir = path.join(__dirname, '..', 'data', 'ciclocross');
      const idx = JSON.parse(fs.readFileSync(path.join(cxDir, 'index.json'), 'utf8'));
      const stagioni = (idx.seasons || []).slice().sort().slice(-2);
      for (const st of stagioni) {
        let cx = {};
        try { cx = JSON.parse(fs.readFileSync(path.join(cxDir, st, 'athletes.json'), 'utf8')); } catch { continue; }
        for (const a of Object.values(cx || {})) {
          if (!a || !a.atleta_id || !/^(ELI|JUN)_/.test(a.categoria || '') || athMap.has(a.atleta_id)) continue;
          const parole = String(a.nome || a.atleta_id.replace(/_\d{4}$/, '').replace(/_/g, ' ')).trim().split(/\s+/);
          if (parole.length < 2) continue;
          athMap.set(a.atleta_id, { atleta_id: a.atleta_id, cognome: parole[0], nome: parole.slice(1).join(' '), ciclocross: true });
          addedCx++;
        }
      }
    } catch (e) { console.log(`[ciclocross] elenco non letto: ${e.message}`); }
    if (addedCx) console.log(`+ ${addedCx} atleti del ciclocross (Elite, U23, Juniores) mai comparsi su strada`);
  }

  // Atleti SOLO da roster (extra_roster.json + manual-athletes live): mai
  // comparsi in una gara FCI né come "fantasma" in una gara del circuito
  // (es. corridori di team esteri/development tesserati a un club italiano
  // ma che corrono all'estero) — non venivano MAI inclusi nel giro, pur
  // avendo spesso già il pcs_slug risolto quando il roster è stato caricato.
  // Bug reale osservato: MAGAGNOTTI_ALESSIO, slug "alessio-magagnotti" già
  // noto in extra_roster.json, zero righe in pcs_results — mai processato.
  const coreIds = new Set(athMap.keys()); // ranking FCI + fantasmi della stagione: per --only-active sono sempre attivi
  const rosterPcsSlugs = new Map(); // atleta_id -> pcs_slug (per saltare la ricerca per nome sotto)
  // Bug reale trovato dal vivo: questo blocco girava SEMPRE, anche in
  // modalità --atleta-id/--ids-file — un run mirato su UN solo atleta si
  // ritrovava comunque ~17.000 atleti ciclismo.info aggiunti alla coda
  // (avrebbe scrapato PCS per giorni invece che per un atleta). In modalità
  // mirata il roster va saltato: l'atleta richiesto è già in athMap dal
  // ramo sopra, qui servirebbe solo ad aggiungerne altri non richiesti.
  if (!SINGLE_ID && !IDS_FILE) {
    const rosterSlugs = new Map(); // atleta_id -> {cognome, nome, pcs_slug}
    const addRoster = (obj) => {
      for (const bucket of Object.values(obj || {})) {
        for (const a of (bucket.atleti || [])) {
          if (a.atleta_id && a.pcs_slug && !rosterSlugs.has(a.atleta_id)) {
            rosterSlugs.set(a.atleta_id, { atleta_id: a.atleta_id, cognome: a.cognome || a.atleta_id, nome: a.nome || '', pcs_slug: a.pcs_slug });
          }
        }
      }
    };
    try { addRoster(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'extra_roster.json'), 'utf8'))); } catch {}
    for (const url of ['https://italiacrit.onrender.com/api/data/pcs-extra-roster', 'https://italiacrit.onrender.com/api/data/manual-athletes']) {
      try { const r = await fetch(url); if (r.ok) addRoster(await r.json()); } catch {}
    }
    let addedRoster = 0;
    for (const [id, a] of rosterSlugs) {
      if (!athMap.has(id)) { athMap.set(id, a); addedRoster++; }
      rosterPcsSlugs.set(id, a.pcs_slug);
    }
    if (addedRoster) console.log(`+ ${addedRoster} atleti solo-roster con pcs_slug già noto (mai in una gara FCI)`);

    // Atleti importati da ciclismo.info (manual_athletes, source=ciclismo_info):
    // spesso passano professionisti/continental DOPO l'ultima stagione
    // ciclismo.info registrata (es. Nencini, Magli) — senza questo, quella
    // continuità restava invisibile perché il ramo sopra include SOLO chi ha
    // già un pcs_slug noto, e per loro non lo cerca mai nessuno. Qui li si
    // aggiunge anche senza slug: la ricerca per nome più sotto (searchPcsRider)
    // prova comunque a risolverli come fa già per i normali atleti FCI.
    let addedCiclismo = 0;
    try {
      const r = await fetch('https://italiacrit.onrender.com/api/data/manual-athletes');
      if (r.ok) {
        const data = await r.json();
        for (const bucket of Object.values(data || {})) {
          for (const a of (bucket.atleti || [])) {
            if (a.fonte === 'ciclismo_info' && a.atleta_id && !athMap.has(a.atleta_id)) {
              athMap.set(a.atleta_id, { atleta_id: a.atleta_id, cognome: a.cognome || a.atleta_id, nome: a.nome || '' });
              addedCiclismo++;
            }
          }
        }
      }
    } catch {}
    if (addedCiclismo) console.log(`+ ${addedCiclismo} atleti importati da ciclismo.info senza pcs_slug noto (ricerca per nome)`);
  }

  let athletes = [...athMap.values()];

  // 2. La foto (una volta salvata) non serve ricontrollarla: --skip-complete
  // salta anche chi ha già risultati, utile solo per riprendere un backfill
  // storico interrotto. Di default invece i risultati vengono SEMPRE
  // ricontrollati (upsert idempotente su atleta_id+season+pcs_race_slug) —
  // altrimenti il giro settimanale non intercetterebbe mai nuovi piazzamenti
  // o vittorie all'estero per chi ha già almeno un risultato salvato.
  const SKIP_COMPLETE = args.includes('--skip-complete');
  const withPhoto   = FORCE ? new Set() : await getExistingPhotoIds(sb);
  const withResults = (FORCE || !SKIP_COMPLETE) ? new Set() : await getAthletesWithResults(sb, SEASON);
  const withTeam    = (FORCE || !SKIP_COMPLETE) ? new Set() : await getAthletesWithTeamHistory(sb);
  const savedSlugs   = await getSavedSlugs(sb);
  for (const [id, slug] of rosterPcsSlugs) if (!savedSlugs.has(id)) savedSlugs.set(id, slug);
  // Copre anche --atleta-id=X quando l'unico modo per trovarlo è stato il
  // roster (vedi ramo SINGLE_ID sopra): l'oggetto atleta porta già pcs_slug.
  for (const a of athletes) if (a.pcs_slug && !savedSlugs.has(a.atleta_id)) savedSlugs.set(a.atleta_id, a.pcs_slug);

  // "non trovato su PCS" persistente (vedi getNotFoundMap/shouldSkipNotFound
  // sopra) — si applica SEMPRE, non solo con --skip-complete: un atleta mai
  // trovato non ha comunque foto/risultati/team da "completare", quindi
  // senza questo filtro esplicito veniva ritentato ad ogni giro per sempre.
  const notFoundMap = idsFileSlugs ? new Map() : await getNotFoundMap(sb);
  const lastYearMap = (idsFileSlugs || notFoundMap.size === 0) ? new Map() : await getLastYearMap(sb);

  let toProcess = idsFileSlugs
    ? athletes // --ids-file: sono conferme manuali, si riprocessano sempre
    : (SKIP_COMPLETE
        ? athletes.filter(a => !(withPhoto.has(a.atleta_id) && withResults.has(a.atleta_id) && withTeam.has(a.atleta_id)))
        : athletes
      ).filter(a => savedSlugs.has(a.atleta_id) || !shouldSkipNotFound(a.atleta_id, { notFoundMap, lastYearMap, fciAll, season: SEASON }));
  if (ONLY_ACTIVE && !idsFileSlugs && !SINGLE_ID) {
    const ctx = await getActivityContext(sb, SEASON);
    const cls = { active: [], recheck: [], skip: [] };
    for (const a of toProcess) cls[classifyActivity(a.atleta_id, ctx, coreIds)].push(a);
    console.log(`--only-active (stagione ${SEASON}, apparsi dal ${SEASON - APPEARED_YEARS + 1}): ${cls.active.length} da processare, ${cls.recheck.length} in attesa di ricontrollo (<${RECHECK_AFTER_DAYS} gg), ${cls.skip.length} saltati`);
    if (DRY_RUN) {
      const sample = l => l.slice(0, 8).map(a => a.atleta_id).join(', ');
      console.log(`  esempi saltati:   ${sample(cls.skip)}`);
      console.log(`  esempi ricontrollo: ${sample(cls.recheck)}`);
      process.exit(0);
    }
    toProcess = cls.active;
  } else if (DRY_RUN) {
    console.log(`--dry-run senza --only-active: ${toProcess.length} da processare`);
    process.exit(0);
  }
  // --salta-fatti=logs\pcs-scrape-AAAA-MM-GG_HHMM.log: riprende un giro interrotto
  // (es. blocco di PCS/Cloudflare) saltando chi in quel registro è già stato
  // fatto (✓ o "non trovato su PCS"). Chi ha avuto la sfida non superata, una
  // pagina non caricata o non era ancora stato raggiunto viene rifatto.
  if (SALTA_FATTI && !idsFileSlugs && !SINGLE_ID) {
    const fatti = slugGiaFattiNelRegistro(SALTA_FATTI);
    const primoSlug = a => savedSlugs.get(a.atleta_id) || pcsAthleteSlugCandidates(a)[0];
    const prima = toProcess.length;
    toProcess = toProcess.filter(a => !fatti.has(primoSlug(a)));
    console.log(`--salta-fatti: ${fatti.size} già fatti in ${path.basename(SALTA_FATTI)}, ${prima - toProcess.length} saltati, ${toProcess.length} da rifare`);
  }
  if (LIMIT) toProcess = toProcess.slice(0, LIMIT);
  if (!idsFileSlugs) {
    const totalSkippedByNotFound = athletes.filter(a => !savedSlugs.has(a.atleta_id) && shouldSkipNotFound(a.atleta_id, { notFoundMap, lastYearMap, fciAll, season: SEASON })).length;
    if (totalSkippedByNotFound) console.log(`${totalSkippedByNotFound} già cercati e non trovati su PCS di recente (o verosimilmente ritirati) — saltati`);
  }

  if (idsFileSlugs) {
    for (const [id, slug] of idsFileSlugs) savedSlugs.set(id, slug);
  }

  console.log(`${athletes.length - toProcess.length} già completi — ${toProcess.length} da processare\n`);
  if (!toProcess.length) { console.log('Niente da fare.'); process.exit(0); }

  // 3. Calendario per associare gara_id
  const calMap = buildCalendarMap();
  console.log(`Calendario: ${calMap.size} date di gara caricate\n`);

  // Categoria attuale per il controllo anti-collisione omonimi Juniores —
  // vedi implausibleEarliestSeasonForJun sopra.
  const currentCategoriaMap = loadCurrentCategoriaMap();
  let disambiguated = 0;

  // 4. Browser (visibile — necessario per superare eventuali sfide anti-bot)
  let { browser, page } = await launchPcsBrowser();
  console.log('Pronto.\n');

  let donePhoto = 0, doneResults = 0, notFound = 0, challengeFails = 0, errors = 0, totalRows = 0;
  let browserRelaunches = 0;
  const MAX_RELAUNCHES = 20; // paracadute: non rilanciare all'infinito se PCS/rete è giù

  // Se la finestra del browser viene chiusa (a mano, per errore, mentre lo
  // script gira incustodito per ore), page/browser restano "morti": senza
  // questo, ogni chiamata successiva rischiava di restare appesa in attesa
  // di una risposta CDP che non arriva mai (vedi commento in pcs-browser.js
  // su withTimeout) — qui invece si rileva, si rilancia un browser nuovo e
  // si RIPROVA lo stesso atleta, invece di segnarlo per errore come "non
  // trovato su PCS" o bloccare il giro per il resto della notte.
  async function relaunchBrowser() {
    browserRelaunches++;
    process.stdout.write(`\n  🔄 finestra del browser chiusa/persa — rilancio (${browserRelaunches}/${MAX_RELAUNCHES})…\n`);
    try { await browser.close(); } catch {}
    const fresh = await launchPcsBrowser();
    browser = fresh.browser;
    page = fresh.page;
  }

  for (let i = 0; i < toProcess.length; i++) {
    if (page.isClosed() || browser.isConnected?.() === false) {
      if (browserRelaunches >= MAX_RELAUNCHES) { console.log('\nTroppi rilanci del browser, mi fermo.'); break; }
      await relaunchBrowser();
    }

    const ath = toProcess[i];
    const atletaId = ath.atleta_id;
    const savedSlug = savedSlugs.get(atletaId);
    const guessedCandidates = pcsAthleteSlugCandidates(ath);
    const candidates = savedSlug
      ? [savedSlug, ...guessedCandidates.filter(c => c !== savedSlug)]
      : guessedCandidates;

    let slug = candidates[0];
    process.stdout.write(`(${i + 1}/${toProcess.length}) ${ath.cognome} ${ath.nome} [${slug}] … `);

    let nav = await gotoPcsPage(page, `https://www.procyclingstats.com/rider/${slug}/${SEASON}`, {
      onLog: msg => process.stdout.write('\n' + msg),
    });

    if (nav.notFound) {
      for (const cand of candidates.slice(1)) {
        process.stdout.write(`non trovato, provo "${cand}"… `);
        const nav2 = await gotoPcsPage(page, `https://www.procyclingstats.com/rider/${cand}/${SEASON}`, {
          onLog: msg => process.stdout.write('\n' + msg),
        });
        if (nav2.ok) { slug = cand; nav = nav2; break; }
        nav = nav2;
        if (nav2.closed) break;
      }
    }
    if (nav.notFound && !nav.closed) {
      process.stdout.write('cerco… ');
      const found = await withTimeout(searchPcsRider(page, ath, gotoPcsPage), 20000, 'searchPcsRider').catch(() => null);
      if (found && found !== slug) {
        slug = found;
        process.stdout.write(`trovato come "${slug}" … `);
        nav = await gotoPcsPage(page, `https://www.procyclingstats.com/rider/${slug}/${SEASON}`, {
          onLog: msg => process.stdout.write('\n' + msg),
        });
      }
    }

    if (nav.closed) {
      // Non è "non trovato": è il browser che è sparito. Riprova lo stesso
      // atleta al prossimo giro del for, dopo il rilancio in cima al loop.
      if (browserRelaunches >= MAX_RELAUNCHES) { console.log('\nTroppi rilanci del browser, mi fermo.'); break; }
      i--;
      continue;
    }
    if (nav.timedOut) {
      process.stdout.write('sfida non superata, riprovo al prossimo giro\n');
      challengeFails++;
      await humanDelay(i);
      continue;
    }
    if (!nav.ok && !nav.notFound) {
      process.stdout.write(`pagina non caricata (${nav.error || 'errore'}), riprovo al prossimo giro\n`);
      errors++;
      await humanDelay(i);
      continue;
    }
    if (!nav.ok) {
      process.stdout.write('non trovato su PCS\n');
      notFound++;
      try { await setNotFound(sb, atletaId); } catch (e) { process.stdout.write(`  ERRORE salvataggio pcs_not_found: ${e.message}\n`); }
      await humanDelay(i);
      continue;
    }

    let extracted;
    try {
      extracted = await withTimeout(extractProfileAndResults(page, SEASON), 25000, 'extractProfileAndResults');
    } catch (e) {
      process.stdout.write(`browser non risponde (${e.message}), riprovo\n`);
      if (browserRelaunches >= MAX_RELAUNCHES) { console.log('\nTroppi rilanci del browser, mi fermo.'); break; }
      await relaunchBrowser();
      i--;
      continue;
    }
    const { photo, socials, teamHistory } = extracted;
    const results = onlyThisSeason(extracted.results || [], SEASON);

    // Anti-collisione omonimi (Juniores) — vedi commento in cima al file.
    let targetAtletaId = atletaId;
    const curCat = currentCategoriaMap.get(atletaId);
    let badSeason = implausibleEarliestSeasonForJun(curCat?.categoria, teamHistory, SEASON);
    // stessa protezione per chi ha gia un passato giovanile da noi (Esordienti/Allievi/Juniores): una carriera PCS che parte 12+ anni prima
    // del nostro primo anno e di un omonimo piu vecchio (es. Pietro Ferrari, Salvatore Caruso)
    if (!badSeason && !String(atletaId).match(/_\d{4}$/)) {
      try {
        const cq = await sb.from('ciclismo_results').select('stagione, categoria').eq('atleta_id', atletaId).limit(300);
        const cd = cq.data || [], ys = cd.map(r => parseInt(r.stagione, 10)).filter(Boolean);
        const youth = cd.some(r => /ESORDIENT|ALLIEVI|JUNIORES/i.test(r.categoria || ''));
        const pcsMin = Math.min(...[...(teamHistory || []).map(t => t.season), ...(results || []).map(r => parseInt(String(r.data || '').slice(0, 4), 10))].filter(Boolean));
        if (youth && ys.length && Number.isFinite(pcsMin) && pcsMin < Math.min(...ys) - 12) badSeason = pcsMin;
      } catch (_) {}
    }
    if (badSeason) {
      targetAtletaId = `${atletaId}_${badSeason}`;
      disambiguated++;
      process.stdout.write(`\n  ⚠ possibile omonimo: "${ath.cognome} ${ath.nome}" è ${(curCat && curCat.categoria) || 'giovanile'} nella stagione corrente, ma PCS mostra una carriera dal ${badSeason} — creo profilo separato "${targetAtletaId}".\n`);
      try {
        await sb.from('manual_athletes').upsert({
          atleta_id: targetAtletaId, cognome: ath.cognome, nome: ath.nome,
          genere: curCat?.genere || null, categoria: null, source: 'pcs_disambig',
        }, { onConflict: 'atleta_id', ignoreDuplicates: true });
      } catch (e) { process.stdout.write(`  ERRORE creazione profilo disambiguato: ${e.message}\n`); errors++; }
    }

    // Trovato: se era marcato "non trovato" in un giro precedente, ripulisci
    // il marker — non ha più senso una volta che il profilo esiste davvero.
    if (notFoundMap.has(atletaId)) {
      try { await clearNotFound(sb, atletaId); notFoundMap.delete(atletaId); } catch {}
    }

    const fields = { pcs_slug: slug };
    if (photo && !withPhoto.has(targetAtletaId)) {
      try {
        fields.photo_url = await uploadPhoto(sb, slug, photo);
        withPhoto.add(targetAtletaId);
        donePhoto++;
      } catch (e) {
        process.stdout.write(`ERRORE foto: ${e.message} `);
        errors++;
      }
    }
    if (socials?.instagram) fields.instagram_url = socials.instagram;
    if (socials?.twitter)   fields.twitter_url   = socials.twitter;
    if (socials?.strava)    fields.strava_url    = socials.strava;
    if (socials?.facebook)  fields.facebook_url  = socials.facebook;

    try {
      await upsertOverrides(sb, targetAtletaId, fields);
    } catch (e) {
      process.stdout.write(`ERRORE DB override: ${e.message} `);
      errors++;
    }
    savedSlugs.set(targetAtletaId, slug);

    try {
      await upsertTeamHistory(sb, targetAtletaId, teamHistory);
    } catch (e) {
      process.stdout.write(`ERRORE DB team: ${e.message} `);
      errors++;
    }

    if (results.length) {
      const rows = results.map(r => ({
        atleta_id:     targetAtletaId,
        pcs_slug:      slug,
        season:        SEASON,
        gara_name:     r.gara_name,
        data:          r.data,
        posizione:     r.posizione,
        distacco:      r.distacco,
        pcs_race_slug: r.pcs_race_slug,
        pcs_url:       r.pcs_url,
        country:       r.country,
        // Non tentare l'abbinamento al calendario ICS se sappiamo che la gara
        // è all'estero — matchGaraId() abbina solo per data (+ euristica
        // categoria/nome), quindi una gara straniera nello stesso giorno di
        // una gara italiana verrebbe erroneamente associata a quest'ultima
        // (es. campionato francese abbinato al campionato italiano dello
        // stesso giorno), facendo risultare l'atleta come se avesse corso in
        // Italia. Abbina solo quando il paese è Italia o sconosciuto.
        gara_id: (r.country && r.country !== 'it') ? null : matchGaraId(calMap, r.data, r.cat, r.gara_name, ath.genere),
      }));
      try {
        await upsertResults(sb, rows);
        totalRows += rows.length;
        doneResults++;
      } catch (e) {
        process.stdout.write(`ERRORE DB risultati: ${e.message} `);
        errors++;
      }
    }

    const tags = [
      fields.photo_url     ? '📷' : '',
      fields.instagram_url ? 'IG' : '',
      fields.twitter_url   ? 'TW' : '',
      fields.strava_url    ? 'ST' : '',
      fields.facebook_url  ? 'FB' : '',
      results.length        ? `${results.length} ris.` : '',
      teamHistory?.length    ? `${teamHistory.length} squadre storiche` : '',
    ].filter(Boolean).join(' ') || '—';
    process.stdout.write(`✓ ${tags}\n`);

    await humanDelay(i);
  }

  await browser.close();

  console.log(`\n=== Completato ===`);
  console.log(`📷 Foto salvate:        ${donePhoto}`);
  console.log(`🏁 Atleti con risultati: ${doneResults} (${totalRows} righe totali)`);
  console.log(`⚠ Omonimi disambiguati: ${disambiguated} (profilo separato creato invece di sovrascrivere un Juniores)`);
  console.log(`❓ Non trovati su PCS:   ${notFound}`);
  console.log(`⏳ Sfide non superate:   ${challengeFails} (rilanciare lo script per riprovarli)`);
  console.log(`❌ Errori:               ${errors}`);
})().catch(e => {
  // errore scritto su stdout: il registro del task lo conserva (prima si fermava senza messaggio)
  console.log(`
ERRORE, lo script si ferma: ${e && e.message ? e.message : JSON.stringify(e)}`);
  process.exit(1);
});
