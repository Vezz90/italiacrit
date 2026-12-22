'use strict';
/**
 * Protezione dei dati contro la copia automatica (22/12/2026). Vale solo per le letture di /api/ e /data/:
 *  1. i programmi che si dichiarano tali e i robot che raccolgono testi per addestrare le AI ricevono 402 con le condizioni e il contatto;
 *  2. ogni indirizzo IP ha un limite di letture al minuto, all'ora e al giorno (piu' alto per chi ha fatto l'accesso).
 * Pagine, anteprime social, motori di ricerca e automazioni nostre non sono toccati. Rallenta e scoraggia: non ferma chi si finge un browser.
 */
const dns = require('dns').promises;

const CONTATTO = 'info@italiacyclingstats.com';
const CONDIZIONI = 'https://italiacyclingstats.com/condizioni';
const MIN = 60e3, ORA = 60 * MIN, GIORNO = 24 * ORA;
// larghi apposta: sulla rete mobile molte persone escono con lo stesso indirizzo, e la prima pagina fa una ventina di letture
const LIMITI = [[MIN, 600], [ORA, 8000], [GIORNO, 30000]];
const PIU_PER_ISCRITTI = 4;

const PROGRAMMI = /python-|python\/|aiohttp|httpx|scrapy|\bcurl\/|\bwget\/|go-http-client|libwww-perl|\bjava\/|apache-httpclient|axios\/|node-fetch|undici|got \(|^node$|phantomjs|httrack|colly|guzzlehttp/i;
const ROBOT_AI = /GPTBot|CCBot|ClaudeBot|anthropic-ai|Bytespider|Amazonbot|meta-externalagent|Diffbot|omgili|cohere-|Timpibot|ImagesiftBot|AI2Bot/i;
const MOTORI = /Googlebot|Google-InspectionTool|GoogleOther|bingbot|DuckDuckBot|Applebot/i;
const HOST_MOTORI = /\.(googlebot\.com|google\.com|googleusercontent\.com|search\.msn\.com|applebot\.apple\.com|duckduckgo\.com)$/i;

// servono a GitHub, ai controlli di Render, all'accesso e alle anteprime: mai filtrati
const LIBERI = /^\/api\/(cron|health|internal|auth|og-image)(\/|$)/;
// letti dalle nostre automazioni senza presentarsi: niente filtro sul programma, resta il limite di richieste
const NOSTRE_LETTURE = new Set(['/api/data/pcs-extra-roster', '/api/data/manual-athletes', '/api/startlists/x']);

const protetto = p => (p.startsWith('/api/') && !LIBERI.test(p)) || p.startsWith('/data/');

// L'indirizzo messo da Cloudflare (davanti a Render) non si puo' falsificare. Se mancasse si usa il primo di X-Forwarded-For:
// falsificabile, ma mai quello di un intermediario comune a tutti, che bloccherebbe l'intero sito.
function indirizzo(req) {
  return String(req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket?.remoteAddress || 'sconosciuto').trim();
}
// IPv6: chi ha una linea dispone di miliardi di indirizzi con la stessa prima meta', quindi si conta quella
function chiave(ip) {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [a, b] = ip.toLowerCase().split('::');
  const sx = a ? a.split(':') : [], dx = b ? b.split(':') : [];
  const tutti = b === undefined ? sx : [...sx, ...Array(Math.max(0, 8 - sx.length - dx.length)).fill('0'), ...dx];
  return tutti.slice(0, 4).map(x => x.replace(/^0+(?=.)/, '')).join(':');
}
// il server che chiama se stesso (non passa da nessun intermediario)
const interna = req => !req.headers['cf-connecting-ip'] && !req.headers['x-forwarded-for'] && /^(::1|(::ffff:)?127\.0\.0\.1)$/.test(req.socket?.remoteAddress || '');

// Un motore di ricerca vero ha un nome che riporta allo stesso indirizzo (metodo indicato da Google e Bing)
async function motoreVero(ip) {
  try {
    for (const nome of await dns.reverse(ip)) {
      if (!HOST_MOTORI.test(nome)) continue;
      const indirizzi = (await dns.lookup(nome, { all: true })).map(a => a.address);
      if (indirizzi.includes(ip)) return true;
    }
  } catch { /* nome assente: non e' un motore di ricerca */ }
  return false;
}

function rifiuto(stato, errore, messaggio) {
  return { status: stato, error: errore, message: messaggio, condizioni: CONDIZIONI, contatto: CONTATTO };
}

function antiCopia({ utente = () => false, limiti = LIMITI, verificaMotore = motoreVero, saltaInterne = true, adesso = Date.now } = {}) {
  const conti = new Map(), motori = new Map();
  const pulisci = setInterval(() => {
    const n = adesso();
    for (const [k, c] of conti) if (c.every(f => f.fine <= n)) conti.delete(k);
    for (const [k, m] of motori) if (m.fine <= n) motori.delete(k);
  }, 10 * MIN);
  pulisci.unref();

  // secondi da aspettare, 0 se si puo' passare
  function conta(ip, volte) {
    const n = adesso();
    let c = conti.get(ip);
    if (!c) conti.set(ip, c = limiti.map(() => ({ n: 0, fine: 0 })));
    let attesa = 0;
    limiti.forEach(([durata, max], i) => {
      const f = c[i];
      if (f.fine <= n) { f.n = 0; f.fine = n + durata; }
      if (++f.n > max * volte) attesa = Math.max(attesa, Math.ceil((f.fine - n) / 1000));
    });
    return attesa;
  }

  return async (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !protetto(req.path) || (saltaInterne && interna(req))) return next();
    res.set('TDM-Reservation', '1');
    res.set('TDM-Policy', CONDIZIONI);
    const ua = String(req.headers['user-agent'] || '');
    const iscritto = !!(await utente(req));
    if (!iscritto && !NOSTRE_LETTURE.has(req.path) && (!ua.trim() || PROGRAMMI.test(ua) || ROBOT_AI.test(ua))) {
      res.set('Cache-Control', 'no-store');
      return res.status(402).json(rifiuto(402, 'Serve un\'autorizzazione', 'La lettura automatica dei dati di Italia Cycling Stats richiede un\'autorizzazione scritta. / Automated access to this data requires prior written permission.'));
    }
    const ip = indirizzo(req);
    const attesa = conta(chiave(ip), iscritto ? PIU_PER_ISCRITTI : 1);
    if (!attesa) return next();
    if (MOTORI.test(ua)) {
      let m = motori.get(ip);
      if (!m || m.fine <= adesso()) motori.set(ip, m = { vero: verificaMotore(ip), fine: adesso() + GIORNO });
      if (await m.vero) return next();
    }
    res.set('Retry-After', String(attesa));
    res.set('Cache-Control', 'no-store');
    return res.status(429).json(rifiuto(429, 'Troppe richieste: riprova tra poco.', 'Hai superato il numero di letture consentite. Per usi piu\' ampi scrivici. / Too many requests.'));
  };
}

// Le altre pagine web non possono leggere i nostri dati dal browser dei loro visitatori; script, immagini e fogli di stile restano liberi.
const ORIGINI = /^(https:\/\/((www\.)?italiacyclingstats\.com|italiacrit\.onrender\.com|vezz90\.github\.io)|https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?|(capacitor|ionic):\/\/localhost)$/i;
function opzioniCors(req, cb) {
  const dati = req.path.startsWith('/api/') || req.path.startsWith('/data/');
  if (!dati) return cb(null, { origin: '*' });
  const o = req.headers.origin;
  cb(null, { origin: o && ORIGINI.test(o) ? o : false });
}

module.exports = { antiCopia, opzioniCors, protetto, indirizzo, chiave, LIMITI };
