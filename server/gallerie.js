// Gallerie fotografiche di altri siti mostrate nella pagina gara: un riquadro col nome dell'autore, il link alla pagina originale e l'anteprima.
// L'anteprima e' l'immagine che il sito dell'autore indica per i link condivisi (og:image): non si salva da nessuna parte, si rilegge ogni giorno
// e si tiene solo in memoria. Se l'autore toglie la pagina, sparisce anche qui.
'use strict';
const { indirizzo, pulito } = require('./elenchi-lettura');
const MASSIMO = 12;

const testoHtml = s => String(s || '').replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Math.min(parseInt(n, 16), 0x10ffff))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(+n, 0x10ffff)))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// titolo e immagine che la pagina dichiara per le anteprime dei link
function leggiPagina(html, base) {
  const meta = {};
  for (const [tag] of String(html || '').matchAll(/<meta\b[^>]*>/gi)) {
    const attr = n => { const m = tag.match(new RegExp(`\\b${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')); return m ? testoHtml(m[1] ?? m[2]) : ''; };
    const k = (attr('property') || attr('name')).toLowerCase(), v = attr('content').trim();
    if (k && v && !(k in meta)) meta[k] = v;
  }
  const im = meta['og:image:secure_url'] || meta['og:image'] || meta['og:image:url'] || meta['twitter:image'] || '';
  let immagine = '';
  try { const u = new URL(im, base); if (im && /^https?:$/.test(u.protocol)) { u.protocol = 'https:'; immagine = u.href; } } catch (_) { /* senza immagine */ }
  return { titolo: pulito(meta['og:title'] || '', 120), immagine };
}

// trevisomtb.it non dichiara un'immagine per i link: si usa la foto di apertura dell'album, scritta nell'elenco che la loro pagina legge.
// Una raccolta (GalleriaImmaginiRaggruppate) rimanda ai suoi album: vale il primo.
async function copertinaTreviso(html, base, pagina) {
  const album = !/percorsoGalleria/.test(html) && html.match(/href="(GalleriaImmagini\.aspx\?ID=\d+)"/);
  if (album) html = (await pagina(new URL(album[1], base).href, /html/i)) || '';
  const span = n => (html.match(new RegExp(`name="${n}">([^<]+)<`)) || [])[1] || '';
  const cartella = testoHtml(span('percorsoGalleria').replace(/[^/]*\.xml$/i, '')), file = testoHtml(span('nomeFile'));
  if (!/^flash\/gallerie\/[\w-]+\/$/i.test(cartella) || !/^[\w-]+\.xml$/i.test(file)) return '';
  const foto = ((await pagina(new URL('/' + cartella + file, base).href, /xml/i)) || '').match(/imageURL="([^"]+)"/);
  return foto ? new URL(testoHtml(foto[1]), new URL('/' + cartella, base)).href : '';
}

const NOMI = { 'facebook.com': 'Facebook', 'instagram.com': 'Instagram', 'flickr.com': 'Flickr' };
function sito(url) { const h = new URL(url).hostname.replace(/^(www|m|web|it-it)\./, ''); return NOMI[h] || h; }

function nuovaGalleria(corpo, id) {
  const url = indirizzo(corpo && corpo.url);
  if (!url) throw new Error('Il link della galleria non è valido');
  // xpix ha dato il permesso: i suoi album si sfogliano dentro il sito, col loro percorso di sempre, non come semplice link
  if (/(^|\.)xpix\.it$/i.test(new URL(url).hostname)) throw new Error('Gli album xpix si aggiungono dal pannello di amministrazione, sezione xpix Auto-Sync: così le foto si sfogliano qui');
  const autore = pulito(corpo.autore, 80);
  if (!autore) throw new Error('Scrivi chi ha fatto le foto');
  return { id, url, autore, titolo: pulito(corpo.titolo, 120), sito: sito(url) };
}

// scarica: funzione di rete-sicura; riduci: Buffer -> Buffer jpeg piccolo. Restituisce anteprima(galleria) -> Buffer oppure null
function creaAnteprime({ scarica, riduci, adesso = Date.now, durata = 24 * 3600e3, riprova = 30 * 60e3, posti = 80 }) {
  const memoria = new Map();
  async function leggi(url) {
    const p = await scarica(url, { maxByte: 3 * 1024 * 1024, timeout: 15000, tipi: /html/i });
    if (!p.ok) return null;
    let { immagine } = leggiPagina(p.text, p.url);
    if (!immagine && /(^|\.)trevisomtb\.it$/i.test(new URL(p.url).hostname)) {
      immagine = await copertinaTreviso(p.text, p.url, async (u, tipi) => { const r = await scarica(u, { maxByte: 3 * 1024 * 1024, timeout: 15000, tipi }); return r.ok ? r.text : ''; });
    }
    if (!immagine) return null;
    const i = await scarica(immagine, { maxByte: 12 * 1024 * 1024, timeout: 15000, tipi: /^image\/(jpeg|png|webp|gif|avif)/i, headers: { accept: 'image/*' } });
    return i.ok ? riduci(i.dati) : null;
  }
  return function anteprima(g) {
    const c = memoria.get(g.url);
    if (c && c.fine > adesso()) return c.p;
    const x = { fine: adesso() + durata, p: null };
    x.p = leggi(g.url).catch(e => { console.warn('[gallerie] anteprima non riuscita:', e.message); return null; }).then(b => { if (!b) x.fine = adesso() + riprova; return b; });
    memoria.delete(g.url); memoria.set(g.url, x);
    if (memoria.size > posti) memoria.delete(memoria.keys().next().value);
    return x.p;
  };
}
module.exports = { MASSIMO, leggiPagina, nuovaGalleria, creaAnteprime, sito };
