/**
 * xpix.it Scraper — foto watermarked per gare di ciclismo agonistico italiano
 *
 * Usa la REST API pubblica di WordPress (wp/v2) di xpix.it:
 *   - /wp/v2/pixy_album  → lista tutti gli album fotografici
 *   - /wp/v2/product     → ottieni il primo prodotto (foto) di un album
 *   - /wp/v2/media       → ottieni l'URL dell'immagine watermarked
 *
 * Non richiede API key né autenticazione.
 * Le foto hanno watermark visibile "xpix.it // Angela Faggion".
 */

'use strict';
const https = require('https');

const XPIX_API   = 'https://www.xpix.it/wp-json/wp/v2';
const XPIX_SHOP  = 'https://www.xpix.it/negozio/';

// ── HTTP helper ───────────────────────────────────────────────────────────────
function fetchURL(url, timeoutMs = 15000, asJSON = false) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timeout: ' + url)), timeoutMs);
    const opts = {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; italiacrit-bot/1.0)',
        'Accept': asJSON ? 'application/json' : 'text/html,*/*',
      },
    };
    https.get(url, opts, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        clearTimeout(timer);
        const next = res.headers.location.startsWith('http')
          ? res.headers.location
          : new URL(res.headers.location, url).href;
        return fetchURL(next, timeoutMs, asJSON).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        clearTimeout(timer);
        return reject(new Error(`HTTP ${res.statusCode} — ${url}`));
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => { body += c; });
      res.on('end', () => {
        clearTimeout(timer);
        if (asJSON) {
          try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
        } else {
          resolve(body);
        }
      });
    }).on('error', e => { clearTimeout(timer); reject(e); });
  });
}

// ── Concurrency limiter ───────────────────────────────────────────────────────
async function mapConcurrent(arr, fn, limit = 4) {
  const results = new Array(arr.length);
  let idx = 0;
  async function worker() {
    while (idx < arr.length) {
      const i = idx++;
      results[i] = await fn(arr[i], i).catch(() => null);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, arr.length) }, worker));
  return results;
}

// ── Fetch tutti gli album dalla taxonomy pixy_album ───────────────────────────
// Strategia doppia:
// 1. Per ID decrescente (album più recenti per data creazione taxonomy)
// 2. Ricerca per anno corrente e prossimo (trova album creati anni fa ma con foto 2026+)
async function fetchAllAlbums() {
  const seen = new Set();
  const all  = [];

  const addBatch = (data) => {
    for (const a of data) {
      if (!seen.has(a.id)) {
        seen.add(a.id);
        all.push(a); // includi anche count=0: foto potrebbero essere in arrivo
      }
    }
  };

  const currentYear = new Date().getFullYear();

  // 2 sole chiamate API → max ~6s, ben sotto il timeout Render di 30s
  // 1. Ultimi 100 album per ID (i più recenti per data di creazione)
  try {
    const data = await fetchURL(`${XPIX_API}/pixy_album?per_page=100&page=1&_fields=id,name,slug,count&orderby=id&order=desc`, 20000, true);
    if (Array.isArray(data)) addBatch(data);
  } catch (e) { console.warn('[xpix] fetch by id:', e.message); }

  // 2. Ricerca per anno corrente ordinata per ID desc (cattura album con anno nel nome)
  try {
    const data = await fetchURL(`${XPIX_API}/pixy_album?search=${currentYear}&per_page=100&orderby=id&order=desc&_fields=id,name,slug,count`, 20000, true);
    if (Array.isArray(data)) addBatch(data);
  } catch (e) { console.warn('[xpix] search year:', e.message); }

  console.log(`[xpix] fetchAllAlbums: ${all.length} album unici trovati`);
  return all;
}

// ── Fetch un singolo album per slug (bypass filtri) ──────────────────────────
async function fetchAlbumBySlug(slug) {
  // Supporta sia slug puro che URL completo negozio xpix
  const m = slug.match(/pixy_album=([^&]+)/);
  if (m) slug = decodeURIComponent(m[1]);
  slug = slug.trim().replace(/^\/+|\/+$/g, '');

  const url = `${XPIX_API}/pixy_album?slug=${encodeURIComponent(slug)}&_fields=id,name,slug,count`;
  const data = await fetchURL(url, 20000, true);
  if (!Array.isArray(data) || !data.length) return null;
  return data[0]; // il taxonomy term
}

// Solo album dal 2026 in avanti — se non c'è anno nel nome, includi (potrebbe essere 2026)
function isCyclingRelevant() { return true; }
function isRecent(name) {
  const match = (name || '').match(/\b(20\d{2})\b/g);
  if (!match) return true; // nessun anno → includi
  const maxYear = Math.max(...match.map(Number));
  return maxYear >= 2026;
}

// ── Recupera URL foto watermarked per un album — 2 sole chiamate API ──────────
// 1. GET /wp/v2/product?pixy_album=[id]  → lista featured_media IDs
// 2. GET /wp/v2/media?include=[id,id,…]  → tutti i source_url in un colpo solo
async function fetchPhotosForAlbum(album, maxPhotos = 500) {
  // Quante pagine esistono davvero, note in anticipo da album.count (già
  // disponibile su ogni album via fetchAlbumBySlug/fetchAllAlbums) — se il
  // conteggio non è disponibile, cade sul limite di sicurezza a 20 pagine.
  const knownPages = album.count ? Math.ceil(album.count / 100) : Infinity;
  const maxPage = Math.min(knownPages, 20, Math.ceil(maxPhotos / 100));
  // Passo 1: ottieni TUTTI i prodotti dell'album, scorrendo tutte le pagine.
  // Ogni pagina è provata singolarmente: se un album ha ESATTAMENTE un
  // multiplo di 100 foto (es. 100, 200…), l'API REST di WordPress risponde
  // all'ultima pagina "in più" richiesta con un errore HTTP 400
  // (rest_post_invalid_page_number) invece di un array vuoto — prima questo
  // errore veniva catturato dal try/catch ESTERNO, che buttava via anche
  // tutte le foto delle pagine PRECEDENTI già scaricate con successo,
  // facendo sembrare l'album senza nessuna foto disponibile.
  const products = [];
  for (let page = 1; page <= maxPage; page++) {
    let batch;
    try {
      batch = await fetchURL(
        `${XPIX_API}/product?pixy_album=${album.id}&per_page=100&page=${page}&_fields=id,featured_media&orderby=id&order=asc`,
        15000, true
      );
    } catch (e) {
      console.warn(`[xpix] fetchPhotosForAlbum ${album.slug} pagina ${page}: ${e.message}`);
      break; // pagina inesistente/errore — quelle già raccolte restano valide
    }
    if (!Array.isArray(batch) || !batch.length) break;
    products.push(...batch);
    if (batch.length < 100) break; // ultima pagina reale
  }
  if (!products.length) return [];

  try {

    // Passo 2: raccogli i featured_media IDs (salta 0/null)
    const mediaIds = products
      .map(p => p.featured_media)
      .filter(Boolean)
      .slice(0, maxPhotos);
    if (!mediaIds.length) return [];

    // Passo 3: recupera gli URL — chunk da 100 (limite per_page WP)
    const urlByMediaId = {};
    for (let i = 0; i < mediaIds.length; i += 100) {
      const chunk = mediaIds.slice(i, i + 100);
      const mediaList = await fetchURL(
        `${XPIX_API}/media?include=${chunk.join(',')}&per_page=${chunk.length}&_fields=id,source_url`,
        15000, true
      );
      if (Array.isArray(mediaList)) {
        mediaList.forEach(m => { if (m.source_url) urlByMediaId[m.id] = m.source_url; });
      }
    }

    // Mantieni l'ordine originale dei prodotti
    return mediaIds
      .map(id => urlByMediaId[id])
      .filter(Boolean);

  } catch (e) {
    console.warn(`[xpix] fetchPhotosForAlbum ${album.slug}: ${e.message}`);
    return [];
  }
}

// ── Entry point principale ─────────────────────────────────────────────────────
// knownSlugs: Set di slug già presenti in coda (evita duplicati)
// maxNew: quanti nuovi album processare per sync (default 25)
async function fetchXpixCandidates(knownSlugs, maxNew = 25) {
  console.log('[xpix] Caricamento lista album...');
  const allAlbums = await fetchAllAlbums();
  console.log(`[xpix] ${allAlbums.length} album totali trovati`);

  const toProcess = allAlbums
    .filter(a => isRecent(a.name))
    .filter(a => isCyclingRelevant(a.name))
    .filter(a => !knownSlugs.has(a.slug))
    .slice(0, maxNew);

  console.log(`[xpix] ${toProcess.length} nuovi album da processare (max ${maxNew})`);

  // Aggiunge subito in coda SENZA aspettare le foto — le foto vengono
  // caricate in background o quando l'admin clicca "Ricarica foto".
  // Così il sync è veloce e non perde album che hanno foto in arrivo.
  const valid = toProcess.map(album => ({
    album_id:    album.id,
    album_name:  album.name,
    album_slug:  album.slug,
    photo_count: album.count,
    photos:      [],           // vuoto: caricato al primo "Ricarica foto"
    photo_url:   null,
    album_page:  `${XPIX_SHOP}?yith_wcan=1&filter=open&pixy_album=${encodeURIComponent(album.slug)}`,
  }));

  console.log(`[xpix] ${valid.length} nuovi album aggiunti in coda`);
  return valid;
}

// ── Album pubblicati ma incompleti ─────────────────────────────────────────────
// Un album approvato puo' avere meno foto di quelle che xpix mostra oggi: i primi salvavano solo la copertina, e spesso
// xpix ne aggiunge altre nei giorni dopo. Si confronta il numero salvato con quello di xpix e si rileggono gli album
// rimasti indietro; copertina, corridori taggati e gara restano come sono.
const MASSIMO = 500;   // foto lette al massimo per un album (fetchPhotosForAlbum)
async function contaAlbum(slugs) {
  const album = [];
  for (let i = 0; i < slugs.length; i += 50) {
    const l = await fetchURL(`${XPIX_API}/pixy_album?slug=${slugs.slice(i, i + 50).map(encodeURIComponent).join(',')}&per_page=100&_fields=id,name,slug,count`, 20000, true);
    if (Array.isArray(l)) album.push(...l);
  }
  return album;
}
// foto_xpix = quante ne dichiarava xpix all'ultima lettura: qualcuna puo' non essere leggibile, e senza questo numero
// lo stesso album verrebbe riletto a ogni giro
function albumIndietro(foto, album, max = 12) {
  const voci = Object.values(foto || {});
  return album.filter(a => voci.some(p => p && p.album_slug === a.slug && (p.photos || []).length < Math.min(a.count || 0, MASSIMO) && p.foto_xpix !== a.count))
    .slice(0, max);
}
async function leggiAlbum(album, leggi = fetchPhotosForAlbum) {
  const letti = await mapConcurrent(album, async a => {
    const foto = await leggi(a);
    // lettura a meta' (una pagina non ha risposto): meglio riprovare al prossimo giro che salvare un album monco
    return foto.length >= Math.min(a.count, MASSIMO) * 0.9 ? { slug: a.slug, count: a.count, foto } : null;
  }, 2);
  return letti.filter(Boolean);
}
// restituisce l'elenco nuovo e quante gare sono state completate; un album non perde mai foto
function unisciAlbum(foto, letti) {
  const nuove = { ...foto }; let fatte = 0;
  for (const [gara, p] of Object.entries(nuove)) {
    const x = p && letti.find(l => l.slug === p.album_slug);
    if (!x) continue;
    const meglio = x.foto.length > (p.photos || []).length;
    nuove[gara] = { ...p, ...(meglio ? { photos: x.foto } : {}), foto_xpix: x.count };
    if (meglio) fatte++;
  }
  return { nuove, fatte };
}

module.exports = { contaAlbum, albumIndietro, leggiAlbum, unisciAlbum, fetchXpixCandidates, fetchPhotosForAlbum, fetchAllAlbums, fetchAlbumBySlug, isCyclingRelevant, isRecent };
