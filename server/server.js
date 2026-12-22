const path = require('path');
const fs   = require('fs');
// Caratteri del video della stagione per le immagini di anteprima di atleti e team:
// vanno dati a fontconfig prima del primo uso di sharp (vedi server/og-stile-video.js).
const ogStileVideo = require('./og-stile-video');
ogStileVideo.preparaCaratteri(path.join(__dirname, '..', 'video', 'font'));

// Carica variabili da .env.local (solo in locale, mai in produzione)
// Le variabili già presenti nell'ambiente hanno precedenza.
(function loadEnvLocal() {
  const envPath = path.join(__dirname, '.env.local');
  if (!fs.existsSync(envPath)) return;
  fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
    const m = line.match(/^([^#=\s]+)\s*=\s*(.*)$/);
    if (!m) return;
    const [, key, raw] = m;
    if (!process.env[key]) process.env[key] = raw.trim().replace(/^(['"])(.*)\1$/, '$2');
  });
  console.log('[env] Caricate variabili da .env.local');
})();

const express        = require('express');
const compression    = require('compression');
const cors           = require('cors');
const bcrypt         = require('bcryptjs');
const jwt            = require('jsonwebtoken');
const multer         = require('multer');
const { OAuth2Client } = require('google-auth-library');
const { queries, init, rawQuery } = require('./db');

const app  = express();

// ── Email (nodemailer) ────────────────────────────────────────────────────────
let _transporter = null;
(function initMailer() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
    console.log('[email] SMTP non configurato (SMTP_HOST/SMTP_USER/SMTP_PASS mancanti) — email disabilitate');
    return;
  }
  try {
    const nodemailer = require('nodemailer');
    _transporter = nodemailer.createTransport({
      host:   process.env.SMTP_HOST,
      port:   parseInt(process.env.SMTP_PORT || '587'),
      secure: process.env.SMTP_PORT === '465',
      auth:   { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      // Senza questi, una connessione SMTP bloccata (porta filtrata dal
      // provider di hosting, host irraggiungibile) può restare appesa per
      // minuti prima di fallire — con l'invio email ora in background (vedi
      // forgot-password) non blocca più le risposte HTTP, ma vogliamo comunque
      // un fallimento rapido e chiaro nei log invece che silenzioso e lento.
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 10000,
    });
    console.log('[email] Nodemailer pronto:', process.env.SMTP_HOST);
  } catch (e) {
    console.warn('[email] Errore init nodemailer:', e.message);
  }
})();

// ── Anthropic (Claude) — usato per caption social media ──────────────────────
let _anthropic = null;
function getAnthropic() {
  if (!_anthropic && process.env.ANTHROPIC_API_KEY) {
    try {
      const { Anthropic } = require('@anthropic-ai/sdk');
      _anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    } catch (e) { console.warn('[anthropic] SDK non installato:', e.message); }
  }
  return _anthropic;
}

// Render (come molti host cloud) blocca in uscita le connessioni SMTP dirette
// (porte 25/465/587) per anti-abuso — nodemailer va sempre in ETIMEDOUT anche
// con credenziali corrette. Brevo (via API HTTPS, porta 443, mai bloccata) è
// il percorso primario; nodemailer/SMTP resta come fallback se configurato.
async function _sendViaBrevo({ to, subject, html, text }) {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) return { ok: false, skipped: true };
  const senderEmail = process.env.BREVO_SENDER_EMAIL || process.env.SMTP_USER || 'italiacyclingstats@gmail.com';
  const senderName  = process.env.BREVO_SENDER_NAME || 'ItaliacritResultati';
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': apiKey, 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({
      sender: { email: senderEmail, name: senderName },
      to: [{ email: to }],
      subject,
      htmlContent: html,
      textContent: text,
    }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(body.message || `Brevo HTTP ${r.status}`);
    err.code = body.code || r.status;
    throw err;
  }
  return { ok: true, messageId: body.messageId };
}

async function sendEmail({ to, subject, html, text }) {
  if (process.env.BREVO_API_KEY) {
    try {
      await _sendViaBrevo({ to, subject, html, text });
      console.log('[email] ✓ (Brevo)', subject, '→', to);
      return;
    } catch (e) {
      console.error('[email] ✗ (Brevo)', e.message);
      return;
    }
  }
  if (!_transporter) return;
  const from = process.env.SMTP_FROM || `"ItaliacritResultati" <${process.env.SMTP_USER}>`;
  try {
    await _transporter.sendMail({ from, to, subject, html, text });
    console.log('[email] ✓ (SMTP)', subject, '→', to);
  } catch (e) {
    console.error('[email] ✗ (SMTP)', e.message);
  }
}

// ── Notification helper ───────────────────────────────────────────────────────
// Salva nel DB e, se email_to presente, spedisce anche l'email.
// push: { url } → anche la notifica sul telefono/computer di chi l'ha attivata (10/12/2026:
// i messaggi arrivavano nella campanella e per email, ma non sul telefono).
async function sendNotification({ user_id, type = 'info', title, body = '', data = {}, email_to, email_subject, email_html, push }) {
  if (user_id) {
    try { await queries.createNotification({ user_id, type, title, body, data }); }
    catch (e) { console.error('[notify] DB error:', e.message); }
    if (push) sendPushToUser(user_id, { title, body: String(body || '').slice(0, 140), url: push.url || '/' }).catch(() => {});
  }
  if (email_to && email_subject) {
    const baseHtml = email_html || `<p>${_escHtml(body).replace(/\r?\n/g, '<br/>')}</p>`; // testo semplice: va filtrato
    const footer = `
      <hr style="margin:30px 0;border:none;border-top:1px solid #eee"/>
      <p style="font-size:11px;color:#999;text-align:center">
        <a href="https://italiacrit.it/#/profilo" style="color:#e65c00">Vai al tuo profilo ItaliacritResultati</a>
        &nbsp;·&nbsp; Non affiliato a FCI
      </p>`;
    await sendEmail({
      to: email_to,
      subject: email_subject,
      html: `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:20px">${baseHtml}${footer}</div>`,
      text: body,
    });
  }
}
const PORT = 8002;
// In produzione la chiave è OBBLIGATORIA: il valore di riserva sta nel repository
// pubblico e chiunque potrebbe fabbricare un token da amministratore. In locale
// (senza JWT_SECRET) si usa la chiave di sviluppo, con un avviso.
const JWT_SECRET = process.env.JWT_SECRET || (() => {
  if (process.env.RENDER || process.env.NODE_ENV === 'production') {
    console.error('[fatal] JWT_SECRET mancante: in produzione il server non parte senza una chiave segreta.');
    process.exit(1);
  }
  console.warn('[auth] JWT_SECRET mancante: uso la chiave di sviluppo (solo in locale).');
  return 'italiacrit-dev-secret-2026';
})();
const JWT_EXPIRES = '30d';

// ── Google Sign-In ───────────────────────────────────────────────────────────
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const googleClient = GOOGLE_CLIENT_ID ? new OAuth2Client(GOOGLE_CLIENT_ID) : null;
async function verifyGoogleCredential(credential) {
  if (!googleClient) throw new Error('Login con Google non configurato sul server');
  const ticket = await googleClient.verifyIdToken({ idToken: credential, audience: GOOGLE_CLIENT_ID });
  const payload = ticket.getPayload();
  return { googleId: payload.sub, email: payload.email, name: payload.name || '', emailVerified: payload.email_verified === true };
}

// Cosa fare quando un accesso Google trova un account con la stessa email ma senza quel Google:
// 'rifiuta-email' Google non garantisce l'email · 'rifiuta-altro' account già legato a un altro Google ·
// 'aggancia' email già verificata (o account senza password) · 'recupera' email mai verificata con
// password: il proprietario vero entra, la password messa da altri si toglie e le sessioni si chiudono.
function _sceltaAggancioGoogle(account, googleId, emailVerificataDaGoogle) {
  if (!emailVerificataDaGoogle) return 'rifiuta-email';
  if (account.google_id && account.google_id !== googleId) return 'rifiuta-altro';
  if (account.email_verificata_il || !account.password) return 'aggancia';
  return 'recupera';
}

// ── Web Push (notifiche PWA) ────────────────────────────────────────────────
let webpush = null;
// Chiavi VAPID — DEVONO essere impostate come env su Render:
//   VAPID_PUBLIC, VAPID_PRIVATE  (genera con: npx web-push generate-vapid-keys)
const VAPID_PUBLIC  = process.env.VAPID_PUBLIC  || '';
const VAPID_PRIVATE = process.env.VAPID_PRIVATE || '';
try {
  webpush = require('web-push');
  if (VAPID_PUBLIC && VAPID_PRIVATE) {
    webpush.setVapidDetails('mailto:info@italiacyclingstats.com', VAPID_PUBLIC, VAPID_PRIVATE);
    // anche le iscrizioni gia' nel database: si invia solo ai servizi push dei browser (isAllowedPushEndpoint, definita piu' sotto)
    const _wpSend = webpush.sendNotification.bind(webpush);
    webpush.sendNotification = (sub, ...a) => isAllowedPushEndpoint(sub && sub.endpoint)
      ? _wpSend(sub, ...a)
      : Promise.reject(Object.assign(new Error('endpoint push non ammesso'), { statusCode: 410 }));
    console.log('[push] Web Push attivo');
  } else {
    console.log('[push] VAPID keys mancanti — imposta VAPID_PUBLIC/VAPID_PRIVATE su Render');
  }
} catch (e) { console.log('[push] modulo web-push non disponibile:', e.message); }

// Invia una notifica push a tutte le subscription registrate
async function sendPushToAll({ title, body, url }) {
  if (!webpush || !VAPID_PUBLIC || !VAPID_PRIVATE) return { sent: 0 };
  let sent = 0;
  try {
    const subs = await rawQuery(`SELECT * FROM push_subscriptions`).then(r => r.rows);
    const payload = JSON.stringify({ title, body, url: url || '/' });
    await Promise.all(subs.map(async s => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          payload
        );
        sent++;
      } catch (err) {
        // 410/404 = subscription scaduta → rimuovi
        if (err.statusCode === 410 || err.statusCode === 404) {
          await rawQuery(`DELETE FROM push_subscriptions WHERE endpoint=$1`, [s.endpoint]).catch(()=>{});
        }
      }
    }));
  } catch (e) { console.warn('[push] sendToAll:', e.message); }
  return { sent };
}

// Notifica SOLO agli admin: nuovi elementi da rivedere (foto xpix, foto ciclismo.info, video YouTube), con il totale in attesa.
// Il link porta direttamente alla sezione admin giusta (la query dopo # e' gestita dal router).
const _REVIEW_KINDS = {
  xpix: { emoji: '📸', label: 'foto xpix',            tab: 'foto-xpix' },
  ic:   { emoji: '📷', label: 'foto ciclismo.info',   tab: 'foto-ic' },
  yt:   { emoji: '🎥', label: 'video YouTube',        tab: 'video-yt' },
};
async function notifyAdminsReview(kind, added, pending) {
  const k = _REVIEW_KINDS[kind];
  if (!k || !added) return { sent: 0 };
  return sendPushToAdmins({
    title: `${k.emoji} Da controllare: ${k.label}`,
    body: `${added} nuov${added === 1 ? 'o' : 'i'} · ${pending != null ? pending : added} in attesa di revisione`,
    url: `/#/admin?tab=${k.tab}`,
  });
}

// Qualcuno chiede un profilo (atleta, squadra, media) che ha gia' un proprietario:
// il collegamento diretto vale solo per il primo, al secondo arriva l'avviso all'admin.
function notifyProfileContention(kind, profileName, user, ownerName) {
  const chi = (user && (user.display_name || user.email)) || 'Un utente';
  const etichetta = { athlete: 'atleta', team: 'squadra', media: 'profilo media' }[kind] || 'profilo';
  return notifyAdmins({
    title: `⚠️ Richiesta su ${etichetta} già collegato`,
    body: `${chi} chiede «${profileName || '?'}»${ownerName ? `, già di ${ownerName}` : ''}`,
    url: '/#/admin?tab=utenti-pending',
  }).catch(e => console.warn('[profili] avviso admin:', e.message));
}

// Ogni nuova richiesta di collegamento (atleta, squadra, familiare, profilo media) arriva
// all'admin: dal 29/11/2026 nessuna si attiva da sola.
function notifyProfileRequest(kind, profileName, user, ownerName) {
  if (ownerName) return notifyProfileContention(kind, profileName, user, ownerName);
  const chi = (user && (user.display_name || user.email)) || 'Un utente';
  const etichetta = { athlete: 'atleta', team: 'squadra', family: 'familiare', media: 'profilo media' }[kind] || 'profilo';
  return notifyAdmins({
    title: `🆕 Richiesta di collegamento (${etichetta})`,
    body: `${chi} chiede «${profileName || '?'}»`,
    url: '/#/admin?tab=utenti-pending',
  }).catch(e => console.warn('[profili] avviso admin:', e.message));
}

// Avviso agli amministratori (05/12/2026): nella campanella del sito e, se l'hanno attivata, notifica sul telefono.
// Prima molti avvisi erano solo push: senza notifiche attive sul telefono l'admin non se ne accorgeva.
async function notifyAdmins({ title, body = '', url = '/#/admin', type = 'admin' }) {
  try {
    const admin = await rawQuery(`SELECT id FROM users WHERE role = 'admin'`).then(r => r.rows);
    await Promise.all(admin.map(a => queries.createNotification({ user_id: a.id, type, title, body, data: { url } }).catch(() => {})));
  } catch (e) { console.warn('[notify] admin:', e.message); }
  return sendPushToAdmins({ title, body, url }).catch(() => ({ sent: 0 }));
}

// nuovo iscritto: l'admin lo vede nella campanella e sul telefono (05/12/2026: prima nessun avviso)
const _RUOLI_ISCRITTO = { appassionato: 'appassionato', atleta: 'atleta', team: 'squadra', genitore: 'genitore', parente: 'familiare', media: 'fotografo / media' };
function _avvisaNuovoIscritto(user, come) {
  if (!user) return;
  notifyAdmins({
    title: '👤 Nuovo iscritto',
    body: `${user.display_name || user.email || 'Un utente'} · ${_RUOLI_ISCRITTO[user.role] || user.role || ''} · con ${come}`,
    url: '/#/admin?tab=utenti-lista',
  }).catch(() => {});
}

// Invia una push alle sole subscription di un utente specifico
async function sendPushToUser(userId, { title, body, url }) {
  if (!webpush || !VAPID_PUBLIC || !VAPID_PRIVATE || !userId) return { sent: 0 };
  let sent = 0;
  try {
    // tutti i dispositivi legati all'account, anche se dopo ci si è entrati con un altro account (10/12/2026)
    const subs = await rawQuery(
      `SELECT ps.* FROM push_subscriptions ps
       WHERE ps.user_id=$1 OR EXISTS (SELECT 1 FROM push_subscription_users pu WHERE pu.endpoint=ps.endpoint AND pu.user_id=$1)`,
      [userId]).then(r => r.rows);
    const payload = JSON.stringify({ title, body, url: url || '/' });
    await Promise.all(subs.map(async s => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
        sent++;
      } catch (err) {
        if (err.statusCode === 410 || err.statusCode === 404)
          await rawQuery(`DELETE FROM push_subscriptions WHERE endpoint=$1`, [s.endpoint]).catch(() => {});
      }
    }));
  } catch (e) { console.warn('[push] sendToUser:', e.message); }
  return { sent };
}

// Notifica SOLO gli admin — usata quando un appassionato (non admin) inserisce
// risultati a mano/da foto ordine d'arrivo (vedi POST /gara/:garaId/manual-
// result-notify sotto), così l'admin sa che è successo e può ricontrollare.
// Richiesta esplicita dell'utente 2026-09-03.
async function sendPushToAdmins({ title, body, url }) {
  if (!webpush || !VAPID_PUBLIC || !VAPID_PRIVATE) return { sent: 0 };
  let sent = 0;
  try {
    const subs = await rawQuery(
      `SELECT ps.* FROM push_subscriptions ps
       WHERE EXISTS (SELECT 1 FROM users u WHERE u.role = 'admin' AND (u.id = ps.user_id
               OR EXISTS (SELECT 1 FROM push_subscription_users pu WHERE pu.endpoint = ps.endpoint AND pu.user_id = u.id)))`
    ).then(r => r.rows);
    const payload = JSON.stringify({ title, body, url: url || '/' });
    await Promise.all(subs.map(async s => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
        sent++;
      } catch (err) {
        if (err.statusCode === 410 || err.statusCode === 404)
          await rawQuery(`DELETE FROM push_subscriptions WHERE endpoint=$1`, [s.endpoint]).catch(() => {});
      }
    }));
  } catch (e) { console.warn('[push] sendToAdmins:', e.message); }
  return { sent };
}

// Notifica gli atleti appena taggati in una foto (esclude chi si auto-tagga).
async function notifyPhotoTag(photo, addedIds, taggerUserId) {
  for (const aid of (addedIds || [])) {
    try {
      const profs = await queries.getProfilesByAtletaId(aid);
      for (const p of profs) {
        if (!p.user_id) continue;
        if (['active', 'approved'].indexOf(p.status) === -1) continue;
        if (taggerUserId && Number(p.user_id) === Number(taggerUserId)) continue; // auto-tag → niente notifica
        const url = photo.gara_id ? `/#/gara/${encodeURIComponent(photo.gara_id)}` : '/';
        await sendNotification({
          user_id: p.user_id,
          type: 'photo_tag',
          title: '🏷 Sei stato taggato in una foto',
          body: 'Qualcuno ti ha taggato in una foto di gara. Aprila per vederla o per rimuovere il tag.',
          data: { gara_id: photo.gara_id, photo_id: photo.id },
        });
        await sendPushToUser(p.user_id, { title: '🏷 Sei in una foto!', body: 'Sei stato taggato in una foto di gara.', url });
      }
    } catch (e) { console.warn('[notify photo_tag]', e.message); }
  }
}

// ── Supabase Storage ──────────────────────────────────────────────────────────
const SUPABASE_URL    = process.env.SUPABASE_URL;
const SUPABASE_SECRET = process.env.SUPABASE_SECRET;
let supabase = null;
if (SUPABASE_URL && SUPABASE_SECRET) {
  const { createClient } = require('@supabase/supabase-js');
  const ws = require('ws');
  supabase = createClient(SUPABASE_URL, SUPABASE_SECRET, { realtime: { transport: ws } });
  console.log('[storage] Supabase Storage attivo');
}

// ── Uploads locali (fallback sviluppo) ───────────────────────────────────────
const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR);

function makeFilename(req, ext) {
  const base = req.body.entity_type && req.body.entity_id
    ? (req.body.entity_type + '_' + req.body.entity_id)
    : ('photo_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7));
  return base.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) + ext;
}

const upload = multer({
  storage: supabase ? multer.memoryStorage() : multer.diskStorage({
    destination: UPLOADS_DIR,
    filename: (req, file, cb) => cb(null, makeFilename(req, path.extname(file.originalname).toLowerCase() || '.jpg')),
  }),
  limits: { fileSize: 50 * 1024 * 1024, files: 10, parts: 60 },
  fileFilter: (req, file, cb) => {
    if (/^image\/(jpeg|png|webp|gif)$/.test(file.mimetype)) cb(null, true);
    else cb(new Error('Solo immagini JPEG, PNG, WebP o GIF'));
  },
});

// Marchia il credit direttamente nel file (angolo in basso a destra,
// dimensione proporzionale alla larghezza della foto) — così anche scaricando
// la foto (tasto destro, screenshot, salvataggio diretto dell'URL) il credit
// resta impresso, non solo mostrato a schermo sopra l'immagine.
async function _watermarkPhoto(buffer, text) {
  if (!text) return buffer;
  try {
    const sharp = require('sharp');
    const img = sharp(buffer);
    const meta = await img.metadata();
    const W = meta.width || 1200, H = meta.height || 800;
    const fs2 = Math.max(14, Math.round(W * 0.022));
    const pad = Math.round(fs2 * 0.9);
    // Solo il nome del fotografo, senza il nome del sito accanto — con
    // entrambi sembrava che il fotografo lavorasse per noi, quando invece è
    // semplicemente la fonte della foto (richiesta esplicita dell'utente).
    const label = `© ${text}`;
    const boxW = Math.min(W - pad, Math.round(label.length * fs2 * 0.56) + pad * 2);
    const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
      <rect x="${W - boxW - pad}" y="${H - fs2 - pad * 2}" width="${boxW}" height="${fs2 + pad}" rx="4" fill="rgba(0,0,0,0.45)"/>
      <text x="${W - pad - boxW / 2}" y="${H - pad - fs2 * 0.28}" font-family="Arial,Helvetica,sans-serif" font-size="${fs2}" font-weight="600" fill="rgba(255,255,255,0.92)" text-anchor="middle">${_ogEsc(label)}</text>
    </svg>`;
    return await img.composite([{ input: Buffer.from(svg), left: 0, top: 0 }]).toBuffer();
  } catch (e) { console.warn('[watermark] fallito, salvo la foto originale:', e.message); return buffer; }
}

async function savePhoto(req, file, watermarkText) {
  const ext      = path.extname(file.originalname).toLowerCase() || '.jpg';
  const filename = makeFilename(req, ext);
  const buf = watermarkText ? await _watermarkPhoto(file.buffer, watermarkText) : file.buffer;
  if (supabase) {
    const { error } = await supabase.storage.from('photos').upload(filename, buf, { contentType: file.mimetype, upsert: true });
    if (error) throw new Error(error.message);
  } else {
    fs.writeFileSync(path.join(UPLOADS_DIR, filename), buf || fs.readFileSync(file.path));
  }
  return filename;
}

async function deletePhoto(filename) {
  if (supabase) {
    await supabase.storage.from('photos').remove([filename]);
  } else {
    const p = path.join(UPLOADS_DIR, filename);
    try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch {}
  }
}

app.use(compression());
// Copia automatica dei dati: chi legge /api/ e /data/ e quanto (vedi anti-copia.js e la pagina /condizioni)
const { antiCopia, opzioniCors } = require('./anti-copia');
app.use(cors(opzioniCors));
app.options('*', cors(opzioniCors));
app.use(antiCopia({ utente: req => {   // account non leggibile (database fermo): il codice di accesso era gia' valido, decide la rotta
  const a = req.headers.authorization || '';
  return a.startsWith('Bearer ') ? _utenteDaToken(a.slice(7)).catch(() => true) : false;
} }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
// ── Dati pubblici in memoria ──
// (05/12/2026) I dati che il sito chiede all'apertura erano riletti dal database a ogni visita: quando il database
// rallentava (anche 10-40 s) le pagine restavano sul caricamento. Ora la risposta resta in memoria: e fresca per
// 60 s; dopo si manda subito quella in memoria e intanto la si rifa in sottofondo. Qualunque modifica fatta dal sito
// (richieste diverse da GET su /api) svuota la memoria, cosi le correzioni dell'admin si vedono subito.
// Solo dati uguali per tutti (non dipendono da chi guarda).
const _MEM_PUB = new Set(['/api/videos', '/api/race-photos', '/api/data/manual-results', '/api/data/manual-results-cx',
  '/api/data/atleta-team-overrides', '/api/data/team-aliases', '/api/data/manual-athletes', '/api/data/pcs-extra-roster',
  '/api/regional-champions', '/api/gara-overrides/corrections']);
const _memPub = new Map();   // indirizzo completo -> { ts, body, ct, inCorso }
function _memPubRifai(k) {
  const c = _memPub.get(k);
  if (!c || c.inCorso) return;
  c.inCorso = true;
  fetch(`http://127.0.0.1:${PORT}${k}`, { headers: { 'x-ics-rifai': '1' }, signal: AbortSignal.timeout(120000) })
    .then(async r => { if (r.ok) _memPub.set(k, { ts: Date.now(), body: await r.text(), ct: r.headers.get('content-type') || 'application/json' }); })
    .catch(() => {})
    .finally(() => { const x = _memPub.get(k); if (x) x.inCorso = false; });
}
app.use((req, res, next) => {
  if (req.method !== 'GET') {
    if (req.path.startsWith('/api/')) res.on('finish', () => { if (res.statusCode < 400) _memPub.clear(); });
    return next();
  }
  if (!_MEM_PUB.has(req.path)) return next();
  const k = req.originalUrl;
  const c = _memPub.get(k);
  if (c && !req.get('x-ics-rifai')) {
    if (Date.now() - c.ts > 60e3) _memPubRifai(k);
    return res.status(200).type(c.ct).send(c.body);
  }
  const manda = res.send.bind(res);
  res.send = body => {
    if (res.statusCode === 200 && !req.get('x-ics-rifai') && (typeof body === 'string' || Buffer.isBuffer(body))) {
      _memPub.set(k, { ts: Date.now(), body: String(body), ct: res.get('Content-Type') || 'application/json' });
    }
    return manda(body);
  };
  next();
});
app.use('/photos', express.static(UPLOADS_DIR));
// Le foto caricate stanno nello storage Supabase: si servono anche dal nostro dominio (/photos/<file>), cosi Google Immagini le associa al sito
// Stessa foto sotto l'indirizzo della gara (/gara/<id>/foto/<file>): Cloudflare instrada su Render i percorsi /gara/*, non /photos/*
app.get('/gara/:id/foto/:file', async (req, res, next) => {
  try {
    const name = String(req.params.file || '');
    if (!supabase || !/^[\w.-]+\.(jpe?g|png|webp)$/i.test(name)) return next();
    const r = await fetch(`https://aqqsstsbgpapzoxllosh.supabase.co/storage/v1/object/public/photos/${encodeURIComponent(name)}`);
    if (!r.ok) return next();
    res.set('Content-Type', r.headers.get('content-type') || 'image/jpeg');
    res.set('Cache-Control', 'public, max-age=604800');
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch (_) { next(); }
});
app.get('/photos/*', async (req, res, next) => {
  try {
    const name = decodeURIComponent(req.path.replace(/^\/photos\//, ''));
    if (!supabase || !name || name.includes('..')) return next();
    const r = await fetch(`https://aqqsstsbgpapzoxllosh.supabase.co/storage/v1/object/public/photos/${name.split('/').map(encodeURIComponent).join('/')}`);
    if (!r.ok) return next();
    res.set('Content-Type', r.headers.get('content-type') || 'image/jpeg');
    res.set('Cache-Control', 'public, max-age=604800');
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch (_) { next(); }
});

// ── /og/*: pagine di servizio SOLO per le anteprime social ─────────────────
// Google le scopriva e le segnalava come "pagina alternativa con canonical" (1.400+ URL).
// Ai bot di anteprima social si serve la pagina con i meta tag; a tutti gli altri
// (motori di ricerca, persone) un 301 verso l'URL pulito vero. In ogni caso noindex.
app.use('/og', (req, res, next) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (SOCIAL_BOT_RE.test(req.headers['user-agent'] || '')) return next();
  const seg = req.path.split('/').filter(Boolean);
  const map = { gara: 'gara', atleta: 'atleta', team: 'team', classifica: 'classifica', class: 'classifica' };
  let target = `${SITE_URL}/`;
  if (map[seg[0]] && seg[1]) target = `${SITE_URL}/${map[seg[0]]}/${seg.slice(1).join('/')}`;
  else if (/^media/.test(seg[0] || '')) target = `${SITE_URL}/media`;
  res.redirect(301, target);
});

// ── Sitemap.xml ───────────────────────────────────────────────────────────────
// DEVE stare prima di express.static (sotto): la cartella statica servita
// contiene anche un vecchio sitemap.xml a 1 sola voce (root del repo) — se
// questa route fosse dopo, express.static lo troverebbe e lo servirebbe
// direttamente, senza mai raggiungere l'handler dinamico qui sotto.
// Squadre che in realta' sono selezioni regionali/nazionali: non hanno una pagina team vera
const _SITEMAP_NOT_TEAMS = new Set(['ABRUZZO', 'BASILICATA', 'CALABRIA', 'CAMPANIA', 'EMILIA_ROMAGNA', 'FRIULI_VENEZIA_GIULIA', 'LAZIO', 'LIGURIA', 'LOMBARDIA', 'MARCHE', 'MOLISE', 'PIEMONTE', 'PUGLIA', 'SARDEGNA', 'SICILIA', 'TOSCANA', 'UMBRIA', 'VALLE_D_AOSTA', 'VENETO', 'BOLZANO', 'TRENTO', 'ITALIA', 'SCONOSCIUTO',
  'AUSTRALIA', 'AUSTRIA', 'BELGIO', 'FRANCIA', 'GERMANIA', 'IRLANDA', 'LETTONIA', 'MESSICO', 'NORVEGIA', 'OLANDA', 'SLOVACCHIA', 'SPAGNA', 'SVIZZERA', 'UCRAINA', 'POLONIA', 'DANIMARCA', 'SLOVENIA', 'CROAZIA', 'REPUBBLICA_CECA', 'REGNO_UNITO', 'STATI_UNITI', 'COLOMBIA', 'PORTOGALLO', 'LUSSEMBURGO', 'UNGHERIA']);
const _isNotRealTeam = id => _SITEMAP_NOT_TEAMS.has(String(id).toUpperCase()) || /^(SELEZIONE|NAZIONALE|CT_ITALIA|UNDER_|REGIONALE)/.test(String(id).toUpperCase());
// ── Gare dell'archivio ciclismo.info (CIC_<id>) con URL leggibili ─────────────────────────────
// /gara/CIC_33472 -> /gara/memorial-faliero-e-clara-vangi-2025-juniores-33472 (301). Il numero finale e'
// l'identificativo vero: il resto serve a Google e alle persone. Indice in tabella cic_races (refresh_cic_races()).
const _CIC_CAT_SLUG = { ALLIEVI: 'allievi', JUNIORES: 'juniores', ESORDIENTI1: 'esordienti-1-anno', ESORDIENTI2: 'esordienti-2-anno', ELITE_UNDER23: 'elite-under-23', DONNE_ESORDIENTI: 'donne-esordienti', DONNE_ALLIEVE: 'donne-allieve', DONNE_JUNIORES: 'donne-juniores' };
const _CIC_CAT_LABEL = { ALLIEVI: 'Allievi', JUNIORES: 'Juniores', ESORDIENTI1: 'Esordienti 1° anno', ESORDIENTI2: 'Esordienti 2° anno', ELITE_UNDER23: 'Elite/Under 23', DONNE_ESORDIENTI: 'Donne Esordienti', DONNE_ALLIEVE: 'Donne Allieve', DONNE_JUNIORES: 'Donne Juniores' };
const _CIC_SLUG_RE = /^[a-z0-9][a-z0-9-]*-(\d+)$/;
const _slugify = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
function _cicSlug(r) {
  const year = String(r.data || r.stagione || '').slice(0, 4);
  return [_slugify(r.nome).slice(0, 70).replace(/-+$/, ''), year, _CIC_CAT_SLUG[r.categoria] || _slugify(r.categoria || ''), r.id].filter(Boolean).join('-');
}
const _SMALL_WORDS = new Set(['e', 'di', 'da', 'del', 'della', 'dei', 'delle', 'degli', 'dello', 'in', 'a', 'al', 'alla', 'il', 'la', 'le', 'lo', 'i', 'per', 'con', 'su', 'ai']);
const _titleCase = s => String(s || '').toLowerCase().replace(/(^|[\s\-\/(])([a-zà-ÿ])/g, (m, p, ch, off) => (off > 0 && _SMALL_WORDS.has(m.trim().replace(/[^a-zà-ÿ]/g, '')) ? m : p + ch.toUpperCase())).replace(/\s+/g, ' ').trim();
const _titleWords = s => String(s || '').toLowerCase().split(/\s+/).filter(Boolean).map((w, i) => (i > 0 && _SMALL_WORDS.has(w)) ? w : (w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
async function _cicRaceById(id) {
  if (!supabase || !/^\d+$/.test(String(id))) return null;
  const { data } = await supabase.from('cic_races').select('*').eq('id', String(id)).maybeSingle();
  return data || null;
}
async function _cicTop(id, n = 10) {
  const { data } = await supabase.from('ciclismo_results').select('posizione, atleta_id, team, gara_ciclismo_url')
    .ilike('gara_ciclismo_url', `%_${id}_2%`).order('posizione', { ascending: true }).limit(n * 3);
  return (data || []).filter(r => ciclismoGaraId(r.gara_ciclismo_url) === String(id)).slice(0, n);
}
const _cicName = id => _titleWords(String(id || '').replace(/_\d+$/, '').replace(/_/g, ' '));
let _cicAll = { ts: 0, rows: null };
async function _cicAllRaces() {
  if (_cicAll.rows && Date.now() - _cicAll.ts < 12 * 3600 * 1000) return _cicAll.rows;
  if (!supabase) return [];
  try { await supabase.rpc('refresh_cic_races'); } catch (_) {}   // include le gare archivio aggiunte di recente
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('cic_races').select('id, nome, data, categoria, stagione').order('id').range(from, from + 999);
    if (error || !data || !data.length) break;
    rows.push(...data);
    if (data.length < 1000) break;
  }
  if (rows.length) _cicAll = { ts: Date.now(), rows };
  return rows;
}
const _CIC_CHUNK = 10000;
// Cloudflare instrada sul Render solo /sitemap.xml*: le sitemap figlie sono quindi raggiunte come /sitemap.xml?p=pagine e ?p=archivio-N
app.use((req, res, next) => {
  if (req.path === '/sitemap.xml' && req.query.p) req.url = '/sitemap-' + String(req.query.p).replace(/[^a-z0-9-]/gi, '') + '.xml';
  next();
});
// Atleti dello storico ciclismo.info: solo chi ha anche la scheda in manual_athletes (fallback di /api/pcs-athlete, quindi la pagina si apre),
// esclusi quelli con risultati in athletes.json, gia' in sitemap-pagine
let _cicSmAth = { ts: 0, ids: null };
async function _cicSitemapAthletes() {
  if (_cicSmAth.ids && Date.now() - _cicSmAth.ts < 12 * 3600 * 1000) return _cicSmAth.ids;
  if (!supabase) return [];
  const conId = q => q.not('atleta_id', 'is', null);
  const [storici, manuali, athletes] = await Promise.all([
    omoFetchAll('ciclismo_athletes', 'atleta_id', 'ciclismo_id', conId),
    omoFetchAll('manual_athletes', 'atleta_id', 'atleta_id', conId),
    readDataJsonFromGH('athletes.json'),
  ]);
  const conScheda = new Set(manuali.map(r => r.atleta_id));
  const aliases = readDataJson('atleti_alias.json') || {};
  const ids = [...new Set(storici.map(r => r.atleta_id))]
    .filter(id => id && !Object.hasOwn(aliases, id) && conScheda.has(id) && !(athletes?.[id]?.risultati || []).length).sort();
  if (ids.length) _cicSmAth = { ts: Date.now(), ids };
  return ids;
}
app.get('/sitemap-atleti-:n.xml', async (req, res) => {
  try {
    const all = await _cicSitemapAthletes();
    const n = Math.max(1, parseInt(req.params.n, 10) || 1);
    const slice = all.slice((n - 1) * _CIC_CHUNK, n * _CIC_CHUNK);
    if (!slice.length) return res.status(404).send('<!-- vuoto -->');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${
      slice.map(id => `  <url><loc>https://italiacyclingstats.com/atleta/${encodeURIComponent(id)}</loc><changefreq>monthly</changefreq><priority>0.5</priority></url>`).join('\n')
    }\n</urlset>`;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=21600');
    res.send(xml);
  } catch (e) { res.status(500).send('<!-- errore -->'); }
});
app.get('/sitemap-archivio-:n.xml', async (req, res) => {
  try {
    const all = await _cicAllRaces();
    const n = Math.max(1, parseInt(req.params.n, 10) || 1);
    const slice = all.slice((n - 1) * _CIC_CHUNK, n * _CIC_CHUNK);
    if (!slice.length) return res.status(404).send('<!-- vuoto -->');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${
      slice.map(r => `  <url><loc>https://italiacyclingstats.com/gara/${_cicSlug(r)}</loc>${r.data ? `<lastmod>${String(r.data).slice(0, 10)}</lastmod>` : ''}<changefreq>yearly</changefreq><priority>0.4</priority></url>`).join('\n')
    }\n</urlset>`;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=21600');
    res.send(xml);
  } catch (e) { res.status(500).send('<!-- errore -->'); }
});
// ── Forma per mese (scheda del profilo atleta) ─────────────────────────────────────────────────────
// Unisce, senza doppioni, i risultati dello storico ciclismo.info (solo top 10), della stagione in corso (file FCI) e di PCS
// (tutte le gare, anche estere e oltre il 10 posto). Il browser riceve le righe e calcola/disegna la scheda.
// Riga: [data, posizione, categoria, nome gara, fonte ('I' = nostri dati, 'IP' = in entrambi, 'P' = solo PCS), paese]
const _formaCache = new Map();
const _formaTokens = s => new Set(String(s || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^A-Z0-9]+/)
  .filter(w => w.length >= 4 && !/^(GRAN|PREMIO|TROFEO|COPPA|MEMORIAL|CLASSIFICA|GENERALE|TAPPA|PRIMA|SECONDA|TERZA|QUARTA|QUINTA)$/.test(w)));
// Stagionalita' di ogni categoria: in quali mesi si fanno i punti (quota sul totale dell'anno), da tutto lo storico top 10.
// Serve alla scheda Forma per capire se un corridore rende in un mese perche' e' il SUO mese o perche' lo e' per tutti.
let _formaBase = { ts: 0, data: null };
const _FORMA_KEY = { ESORDIENTI1: 'ES', ESORDIENTI2: 'ES', ALLIEVI: 'AL', JUNIORES: 'JU', ELITE_UNDER23: 'EL', DONNE_ESORDIENTI: 'ES_F', DONNE_ALLIEVE: 'AL_F', DONNE_JUNIORES: 'JU_F' };
app.get('/api/forma/baseline', async (req, res) => {
  try {
    if (_formaBase.data && Date.now() - _formaBase.ts < 24 * 3600 * 1000) { res.set('Cache-Control', 'public, max-age=3600'); return res.json(_formaBase.data); }
    const q = await rawQuery(`select categoria, extract(month from data)::int as m,
        sum(case posizione when 1 then 15 when 2 then 12 when 3 then 10 when 4 then 8 when 5 then 6 when 6 then 5 when 7 then 4 when 8 then 3 when 9 then 2 when 10 then 1 else 0 end)::float as pts
      from ciclismo_results where data is not null group by 1, 2`).then(r => r.rows);
    const sums = {};
    for (const r of q) { const k = _FORMA_KEY[r.categoria]; if (!k) continue; (sums[k] = sums[k] || Array(12).fill(0))[r.m - 1] += Number(r.pts) || 0; }
    const shares = {};
    for (const k of Object.keys(sums)) { const tot = sums[k].reduce((a, b) => a + b, 0) || 1; shares[k] = sums[k].map(v => Math.round(1e5 * v / tot) / 1e5); }
    _formaBase = { ts: Date.now(), data: { shares } };
    res.set('Cache-Control', 'public, max-age=3600');
    res.json(_formaBase.data);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/atleta/:id/forma', async (req, res) => {
  try {
    const id = String(req.params.id || '').slice(0, 120);
    const hit = _formaCache.get(id);
    if (hit && Date.now() - hit.ts < 6 * 3600 * 1000) { res.set('Cache-Control', 'public, max-age=1800'); return res.json(hit.data); }
    if (!supabase) return res.json({ rows: [] });
    const [ic, pcs, th] = await Promise.all([
      supabase.from('ciclismo_results').select('data,posizione,categoria,nome_gara').eq('atleta_id', id).order('data').limit(3000),
      supabase.from('pcs_results').select('data,posizione,gara_name,country,pcs_race_slug').eq('atleta_id', id).not('data', 'is', null).not('posizione', 'is', null).order('data').limit(3000),
      supabase.from('pcs_team_history').select('season,tier').eq('atleta_id', id).limit(100),
    ]);
    const pro = {};   // anni in cui corre in una squadra professionistica (WorldTour / ProTeam): le righe solo-PCS di quegli anni sono 'Professionisti'
    for (const t of (th.data || [])) if (t.tier === 'WT' || t.tier === 'PRT') pro[t.season] = 1;
    // senza storico squadre: un anno con gare di classe UWT / WWT / Pro / HC e' un anno da professionista
    pcs.data = _pcsSoloStrada(pcs.data);
    for (const p of (pcs.data || [])) if (/\((?:[12]\.)?(?:UWT|WWT|Pro|HC)\)/.test(String(p.gara_name || ''))) pro[String(p.data).slice(0, 4)] = 1;
    const items = (ic.data || []).map(r => ({ r: [r.data, r.posizione, r.categoria || '', String(r.nome_gara || '').slice(0, 48), 'I', ''] }));
    const lastIc = items.length ? items[items.length - 1].r[0] : '2000-01-01';
    // stagione in corso (e ultime gare non ancora nello storico) dal file risultati FCI
    const raw = (await readDataJsonFromGH('results_raw.json').catch(() => null)) || [];
    for (const x of raw) {
      if (x.atleta_id === id && x.data > lastIc && x.posizione >= 1) items.push({ r: [x.data, x.posizione, x.categoria || '', String(x.nome_gara || '').slice(0, 48), 'I', ''] });
    }
    for (const p of (pcs.data || [])) {
      const pt = _formaTokens(p.gara_name);
      const same = items.find(x => x.r[0] === p.data && (x.r[1] === p.posizione || [..._formaTokens(x.r[3])].filter(w => pt.has(w)).length >= 2));
      if (same) { if (same.r[4] === 'I') same.r[4] = 'IP'; continue; }
      items.push({ r: [p.data, p.posizione, '', String(p.gara_name || '').slice(0, 48), 'P', p.country || ''] });
    }
    const rows = items.map(x => x.r).sort((a, b) => a[0].localeCompare(b[0]));
    const data = { rows, pro };
    _formaCache.set(id, { ts: Date.now(), data });
    if (_formaCache.size > 2000) _formaCache.delete(_formaCache.keys().next().value);
    res.set('Cache-Control', 'public, max-age=1800');
    res.json(data);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// Gare professionistiche in Italia (WorldTour / ProSeries, da PCS) — niente punti ICS, compaiono in Risultati/Home come le altre gare.
// Vedi server/pcs-pro-italy-import.js. Id pubblico: PRO_<slug>_<stagione>. Le corse a tappe hanno una voce per tappa + la classifica generale.
const _proRacesCache = new Map();
// Lo stesso arrivo puo' stare in pcs_race_full_results due volte (importatore delle gare "extra" + importatore pro, con maiuscole diverse):
// un corridore compare una volta sola per gara. Si tiene la riga con posizione e, a parita', quella col cognome in maiuscolo (importatore pro).
const _proNorm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
const _proDedupe = rows => {
  const best = new Map();
  for (const r of rows) {
    const k = _proNorm(r.nome_completo);
    const score = (r.posizione ? 2 : 0) + (/^\S*[A-ZÀ-Ý]{2,}/.test(String(r.nome_completo || '').split(' ')[0]) && String(r.nome_completo).split(' ')[0] === String(r.nome_completo).split(' ')[0].toUpperCase() ? 1 : 0);
    const cur = best.get(k);
    if (!cur || score > cur.score) best.set(k, { score, r });
  }
  return [...best.values()].map(x => x.r).sort((a, b) => (a.posizione || 9999) - (b.posizione || 9999));
};
const _proFemale = c => c === 24 || c === 16;
const _proEvent = (r, pod) => ({
  id: `PRO_${r.pcs_race_slug}_${r.season}`, nome: r.nome, data: (r.is_gc ? r.data_end : r.data_start), classe: r.classe,
  genere: _proFemale(r.circuit) ? 'F' : 'M', parent: r.parent_slug || null, stage_no: r.stage_no || null, route: r.stage_route || null, is_gc: !!r.is_gc,
  top3: _proDedupe(pod || []).filter(p => p.posizione).slice(0, 3).map(p => ({ posizione: p.posizione, nome_completo: p.nome_completo, team: p.team, country: p.country, atleta_id: p.atleta_id, distacco: p.distacco })),
});
app.get('/api/data/pro-races', async (req, res) => {
  try {
    const season = parseInt(req.query.season, 10) || new Date().getFullYear();
    const hit = _proRacesCache.get(season);
    if (hit && Date.now() - hit.ts < 5 * 60 * 1000) { res.set("Cache-Control", "public, max-age=120"); return res.json(hit.data); }
    if (!supabase) return res.json({ races: [] });
    const { data: races, error } = await supabase.from('pro_races').select('pcs_race_slug, season, nome, data_start, data_end, classe, circuit, parent_slug, stage_no, stage_route, is_gc')
      .eq('season', season).not('winner_name', 'is', null).order('data_end', { ascending: false }).limit(400);
    if (error) throw error;
    const pod = [];
    for (let i = 0; i < races.length; i += 40) {
      const r2 = await supabase.from('pcs_race_full_results').select('pcs_race_slug, posizione, atleta_id, nome_completo, team, country, distacco')
        .eq('season', season).in('pcs_race_slug', races.slice(i, i + 40).map(r => r.pcs_race_slug)).lte('posizione', 12).limit(3000);
      if (r2.error) throw r2.error;
      pod.push(...(r2.data || []));
    }
    const out = { races: races.map(r => _proEvent(r, pod.filter(p => p.pcs_race_slug === r.pcs_race_slug))) };
    _proRacesCache.set(season, { ts: Date.now(), data: out });
    res.set('Cache-Control', 'public, max-age=300');
    res.json(out);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// Arrivo completo di una gara pro, con la forma che la pagina gara storica gia' usa ({risultati:[{posizione, nome_completo, team, ...}]})
app.get('/api/data/pro-race/:id', async (req, res) => {
  try {
    const m = String(req.params.id || '').match(/^PRO_(.+)_(\d{4})$/);
    if (!m || !supabase) return res.status(404).json({ error: 'non trovata' });
    const [, slug, season] = m;
    const { data: r, error } = await supabase.from('pro_races').select('*').eq('pcs_race_slug', slug).eq('season', parseInt(season, 10)).maybeSingle();
    if (error) throw error;
    if (!r) return res.status(404).json({ error: 'non trovata' });
    const rows = [];
    for (let from = 0; from < 1500; from += 1000) {
      const q = await supabase.from('pcs_race_full_results').select('posizione, atleta_id, nome_completo, team, country, distacco').eq('pcs_race_slug', slug).eq('season', parseInt(season, 10)).order('posizione').range(from, from + 999);
      if (q.error) throw q.error;
      rows.push(...(q.data || []));
      if ((q.data || []).length < 1000) break;
    }
    const ev = _proEvent(r, []);
    res.set('Cache-Control', 'public, max-age=300');
    res.json({
      race: { id: ev.id, nome: r.nome, data: ev.data, classe: r.classe, genere: ev.genere, parent: r.parent_slug ? `PRO_${r.parent_slug}_${season}` : null, route: r.stage_route },
      risultati: _proDedupe(rows).map(x => ({ ...x, distacco: /^\d{1,3}\.\d{1,3}$/.test(String(x.distacco || '')) ? null : x.distacco,   // a volte PCS importato come "distacco" la velocita' media (cronometro)
       categoria: ev.genere === 'F' ? 'PRO_F' : 'PRO_M', data: ev.data, nome_gara: r.nome, regione: '', luogo: r.stage_route || '' })),
      media: [],
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/cic-race/:id', async (req, res) => {
  try {
    const r = await _cicRaceById(req.params.id);
    if (!r) return res.status(404).json({ error: 'non trovata' });
    res.json({ id: r.id, slug: _cicSlug(r) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// indice: pagine principali (sitemap-pagine.xml) + archivio gare a blocchi
app.get('/sitemap.xml', async (req, res) => {
  try {
    const [all, atleti] = await Promise.all([_cicAllRaces(), _cicSitemapAthletes().catch(() => [])]);
    const parts = Math.ceil(all.length / _CIC_CHUNK);
    const partiAtleti = Math.ceil(atleti.length / _CIC_CHUNK);
    const today = new Date().toISOString().slice(0, 10);
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <sitemap><loc>https://italiacyclingstats.com/sitemap.xml?p=pagine</loc><lastmod>${today}</lastmod></sitemap>\n  <sitemap><loc>https://italiacyclingstats.com/sitemap.xml?p=video</loc><lastmod>${today}</lastmod></sitemap>\n${
      [...Array.from({ length: parts }, (_, i) => `  <sitemap><loc>https://italiacyclingstats.com/sitemap.xml?p=archivio-${i + 1}</loc></sitemap>`),
       ...Array.from({ length: partiAtleti }, (_, i) => `  <sitemap><loc>https://italiacyclingstats.com/sitemap.xml?p=atleti-${i + 1}</loc></sitemap>`)].join('\n')
    }\n</sitemapindex>`;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(xml);
  } catch (e) { res.status(500).send('<!-- sitemap error -->'); }
});
app.get('/sitemap-pagine.xml', async (req, res) => {
  try {
    const CANONICAL = 'https://italiacyclingstats.com';
    const [athletes, resultsRaw, teams] = await Promise.all([
      readDataJsonFromGH('athletes.json'),
      readDataJsonFromGH('results_raw.json'),
      readDataJsonFromGH('teams.json'),
    ]);
    // URL puliti (niente #) e solo pagine con contenuto vero: atleti e team con risultati,
    // gare con risultati. Le /og/... bot-only non vanno mai nel sitemap.
    const today = new Date().toISOString().slice(0, 10);
    const urls = [
      { loc: `${CANONICAL}/`,              priority: '1.0', changefreq: 'daily', lastmod: today },
      { loc: `${CANONICAL}/risultati`,     priority: '0.9', changefreq: 'daily', lastmod: today },
      { loc: `${CANONICAL}/classifica`,    priority: '0.8', changefreq: 'weekly', lastmod: today },
      { loc: `${CANONICAL}/calendario`,    priority: '0.7', changefreq: 'weekly', lastmod: today },
      { loc: `${CANONICAL}/atleti`,        priority: '0.7', changefreq: 'weekly' },
      { loc: `${CANONICAL}/team`,          priority: '0.7', changefreq: 'weekly' },
      { loc: `${CANONICAL}/gare`,          priority: '0.6', changefreq: 'weekly' },
      { loc: `${CANONICAL}/albo`,          priority: '0.6', changefreq: 'monthly' },
      { loc: `${CANONICAL}/media`,         priority: '0.5', changefreq: 'weekly' },
      { loc: `${CANONICAL}/statistiche`,   priority: '0.5', changefreq: 'weekly' },
      ...['abruzzo', 'basilicata', 'calabria', 'campania', 'emilia-romagna', 'friuli-venezia-giulia', 'lazio', 'liguria', 'lombardia', 'marche', 'molise', 'piemonte', 'puglia', 'sardegna', 'sicilia', 'toscana', 'trentino-alto-adige', 'umbria', 'valle-d-aosta', 'veneto']
        .map(r => ({ loc: `${CANONICAL}/statistiche/regione/${r}`, priority: '0.5', changefreq: 'monthly' })),
      { loc: `${CANONICAL}/comparatore`,   priority: '0.4', changefreq: 'monthly' },
      { loc: `${CANONICAL}/road-to-pro`,   priority: '0.5', changefreq: 'weekly' },
      { loc: `${CANONICAL}/regolamento`,   priority: '0.3', changefreq: 'monthly' },
      { loc: `${CANONICAL}/privacy`,        priority: '0.2', changefreq: 'yearly' },
      { loc: `${CANONICAL}/condizioni`,     priority: '0.2', changefreq: 'yearly' },
      { loc: `${CANONICAL}/record`,        priority: '0.4', changefreq: 'weekly' },
    ];
    const aliases = readDataJson('atleti_alias.json') || {};
    const lastOf = list => (list || []).reduce((m, r) => (r && r.data && r.data > m ? r.data : m), '');
    for (const [id, a] of Object.entries(athletes || {})) {
      if (!id || Object.hasOwn(aliases, id) || !a || !(a.risultati && a.risultati.length)) continue;
      urls.push({ loc: `${CANONICAL}/atleta/${encodeURIComponent(id)}`, priority: '0.7', changefreq: 'weekly', lastmod: lastOf(a.risultati) });
    }
    const garaDate = new Map();
    for (const r of (resultsRaw || [])) {
      if (!r.gara_id) continue;
      const d = r.data || '';
      if (!garaDate.has(r.gara_id) || d > garaDate.get(r.gara_id)) garaDate.set(r.gara_id, d);
    }
    // ciclocross: gare di tutte le stagioni e corridori che non sono gia' in elenco
    try {
      const gareCx = new Map(), atletiCx = new Map();
      for (const r of await _cxTutte()) {
        if (!gareCx.has(r.gara_id)) gareCx.set(r.gara_id, r.data);
        if (r.atleta_id && !Object.hasOwn(aliases, r.atleta_id) && !(athletes?.[r.atleta_id]?.risultati || []).length && !(atletiCx.get(r.atleta_id) > r.data)) atletiCx.set(r.atleta_id, r.data);
      }
      for (const [gid, d] of gareCx) urls.push({ loc: `${CANONICAL}/gara/${encodeURIComponent(gid)}`, priority: '0.5', changefreq: 'monthly', lastmod: d });
      for (const [id, d] of atletiCx) urls.push({ loc: `${CANONICAL}/atleta/${encodeURIComponent(id)}`, priority: '0.5', changefreq: 'weekly', lastmod: d });
    } catch (_) { /* senza ciclocross: resta il resto */ }
    // foto e video delle gare (sitemap immagini/video): Google non li vede nel codice della pagina, che li disegna con JavaScript
    const calRaw = await readDataJsonFromGH('calendar.json').catch(() => null);
    const mix = await _mediaIndex();
    const X = _ogHtmlEsc;
    const mediaXml = (ids, titleBase, pageLoc) => {
      let out = '', nv = 0, ni = 0; const seen = new Set();
      for (const id of ids.filter(Boolean)) {
        for (const p of (mix.photos.get(id) || [])) if (ni++ < 30) out += `<image:image><image:loc>${_photoUrl(pageLoc, p.filename)}</image:loc>${p.caption ? `<image:caption>${X(p.caption).slice(0, 200)}</image:caption>` : ''}${p.photographer ? `<image:title>${X(titleBase + ' — foto di ' + p.photographer).slice(0, 110)}</image:title>` : ''}</image:image>`;
        const xx = mix.xpix[id], cc = mix.ic[id];
        if (xx) for (const u of ((xx.photos && xx.photos.length ? xx.photos : [xx.url]).slice(0, 8))) if (u && ni++ < 30) out += `<image:image><image:loc>${X(u)}</image:loc>${xx.album_name ? `<image:caption>${X(xx.album_name).slice(0, 200)}</image:caption>` : ''}<image:title>${X((titleBase + ' — foto xpix.it').slice(0, 110))}</image:title></image:image>`;
        if (cc && cc.url && ni++ < 30) out += `<image:image><image:loc>${X(cc.url)}</image:loc>${cc.name ? `<image:caption>${X(cc.name).slice(0, 200)}</image:caption>` : ''}</image:image>`;
        for (const v of (mix.videos[id] || [])) { const y = _ytId(v.url); if (!y || seen.has(y) || nv >= 10) continue; seen.add(y); nv++;
          out += `<video:video><video:thumbnail_loc>https://img.youtube.com/vi/${y}/hqdefault.jpg</video:thumbnail_loc><video:title>${X(String(v.title || titleBase).slice(0, 100))}</video:title><video:description>${X(String(v.description || `${v.title || titleBase} — ${titleBase}`).slice(0, 300))}</video:description><video:player_loc>https://www.youtube.com/embed/${y}</video:player_loc>${/^\d{4}-\d{2}-\d{2}/.test(v.published_at || '') ? `<video:publication_date>${String(v.published_at).slice(0, 10)}</video:publication_date>` : ''}</video:video>`; }
      }
      return out;
    };
    for (const [gid, d] of garaDate) {
      const cal = _findCalEntryForNativeGaraId(calRaw, gid);
      urls.push({ loc: `${CANONICAL}/gara/${encodeURIComponent(gid)}`, priority: '0.6', changefreq: 'monthly', lastmod: d, extra: mediaXml([gid, cal && cal.id], gid.replace(/_/g, ' '), `${CANONICAL}/gara/${encodeURIComponent(gid)}`) });
    }
    // gare professionistiche in Italia (pagine PRO_...): prima non erano in sitemap
    try {
      const { data: pro } = await supabase.from('pro_races').select('pcs_race_slug, season, nome, data_start, data_end, classe, parent_slug, is_gc').not('winner_name', 'is', null).limit(2000);
      for (const r of (pro || [])) {
        const pid = `PRO_${r.pcs_race_slug}_${r.season}`;
        urls.push({ loc: `${CANONICAL}/gara/${encodeURIComponent(pid)}`, priority: '0.6', changefreq: 'monthly', lastmod: String(r.data_end || r.data_start).slice(0, 10), extra: mediaXml([pid, _proCalIdForServer(calRaw, r)], r.nome, `${CANONICAL}/gara/${encodeURIComponent(pid)}`) });
      }
    } catch (_) { /* senza gare pro: resta il resto */ }
    try { for (const a of ((app.locals.redazionePub && await app.locals.redazionePub.pubblicati()) || [])) urls.push({ loc: `${CANONICAL}/articolo/${a.slug}`, priority: '0.7', changefreq: 'monthly', lastmod: String(a.pubblicata_il).slice(0, 10) }); } catch (_) { /* senza articoli */ }
    for (const [id, tm] of Object.entries(teams || {})) {
      if (!id || _isNotRealTeam(id) || !(tm && tm.risultati && tm.risultati.length)) continue;
      urls.push({ loc: `${CANONICAL}/team/${encodeURIComponent(id)}`, priority: '0.6', changefreq: 'weekly', lastmod: lastOf(tm.risultati) });
    }
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">\n${
      urls.map(u => `  <url><loc>${u.loc}</loc>${/^\d{4}-\d{2}-\d{2}$/.test(u.lastmod || '') ? `<lastmod>${u.lastmod}</lastmod>` : ''}<changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority>${u.extra || ''}</url>`).join('\n')
    }\n</urlset>`;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(xml);
  } catch (e) {
    res.status(500).send('<!-- sitemap error -->');
  }
});

const FRONTEND_DIR = path.join(__dirname, '..');
app.use(express.static(FRONTEND_DIR, {
  // Come su GitHub Pages, le sezioni generate senza estensione hanno metadati propri.
  extensions: ['html'],
  setHeaders(res, filePath) {
    if (filePath.endsWith('.json')) res.setHeader('Cache-Control', 'public, max-age=300');
    else if (/\.(png|jpg|jpeg|webp|svg|ico|woff2?)$/.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=86400');
    else if (/\.(js|css)$/.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=3600');
  }
}));

// ── Auth middleware ───────────────────────────────────────────────────────────

// Il token da solo non basta: ruolo e versione della sessione si leggono dal database
// (cache di 60 s, svuotata subito quando cambiano). Alzando users.sessione_ver tutti i
// token emessi prima smettono di valere; i token vecchi senza "sv" valgono come versione 0.
const _authCache = new Map(); // id → { stato, scade }
const AUTH_CACHE_MS = 60 * 1000;
function _authDimentica(id) { _authCache.delete(Number(id)); }
async function _statoAccount(id) {
  const k = Number(id), ora = Date.now();
  const c = _authCache.get(k);
  if (c && c.scade > ora) return c.stato;
  const stato = await queries.getAuthState(k);
  _authCache.set(k, { stato, scade: ora + AUTH_CACHE_MS });
  return stato;
}
setInterval(() => { const ora = Date.now(); for (const [k, c] of _authCache) if (c.scade <= ora) _authCache.delete(k); }, 10 * 60 * 1000).unref();
// Il token vale solo se l'account esiste ancora e la versione coincide; il ruolo è quello attuale.
function _sessioneValida(payload, stato) {
  if (!payload || !stato) return null;
  if ((Number(payload.sv) || 0) !== (Number(stato.sessione_ver) || 0)) return null;
  return { ...payload, role: stato.role };
}
async function _utenteDaToken(token) {
  let payload;
  try { payload = jwt.verify(token, JWT_SECRET); } catch { return null; }
  if (!payload || !payload.id) return null;
  return _sessioneValida(payload, await _statoAccount(payload.id));
}

function requireAuth(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ')) return res.status(401).json({ error: 'Non autenticato' });
  _utenteDaToken(auth.slice(7)).then((u) => {
    if (!u) return res.status(401).json({ error: 'Token non valido o scaduto' });
    req.user = u;
    next();
  }, (e) => {
    console.warn('[auth] stato account non leggibile:', e.message);
    res.status(503).json({ error: 'Servizio momentaneamente non disponibile, riprova' });
  });
}

function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Accesso negato' });
    next();
  });
}

// In locale senza DB l'autenticazione non è disponibile: accetta le richieste
// che arrivano da localhost senza token (solo per endpoint import)
function requireAdminOrLocal(req, res, next) {
  const ip = req.ip || req.connection.remoteAddress || '';
  const isLocal = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  const { queries } = require('./db');
  if (isLocal && !process.env.DATABASE_URL) return next();
  requireAdmin(req, res, next);
}

function makeToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, display_name: user.display_name, sv: Number(user.sessione_ver) || 0 },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES }
  );
}

// ── Open Graph endpoint (per condivisione Facebook/social) ──────────────────
// Restituisce una pagina HTML con meta OG + redirect al SPA.
// Usato come URL da condividere: FB scrapa qui, il click porta al sito.
const DATA_DIR       = path.join(__dirname, '..', 'data');
const SITE_URL       = 'https://italiacyclingstats.com';
const SUPABASE_PUB   = 'https://aqqsstsbgpapzoxllosh.supabase.co/storage/v1/object/public';
const DEFAULT_OG_IMG = `${SITE_URL}/assets/og-default.png`;
// Bump ad ogni modifica alla generazione della grafica OG (buildGaraSplitPanelSvg,
// _ogCropPosition, ecc.): Facebook cache i byte dell'immagine per URL separatamente
// dai meta tag, e "Scrape Again" sul debugger a volte aggiorna solo i secondi —
// un parametro di versione nell'URL costringe Facebook a trattarla come nuova.
const OG_IMG_VERSION = 17;
const GARA_OG_IMG_VERSION = 18;
const _garaOgImageUrl = id => `${API_BASE_URL}/api/og-image/gara/${encodeURIComponent(id)}?v=${GARA_OG_IMG_VERSION}`;
// Impronta dei risultati mostrati nell'immagine di anteprima di una gara:
// l'URL dell'immagine dipendeva solo da OG_IMG_VERSION, quindi per Facebook
// restava lo STESSO anche quando i risultati cambiavano (gara senza
// risultati → risultati arrivati, correzioni, righe aggiunte a mano) e
// continuava a usare l'immagine che aveva già in cache per quell'indirizzo —
// "Ricontrolla" nel debugger non basta se l'URL dell'immagine non cambia.
// Con l'impronta nell'URL, ogni variazione dei risultati è un'immagine nuova.
function _ogResultsTag(results, photoSig) {
  const s = (results || []).map(r => `${r.posizione}|${r.cognome}|${r.nome}|${r.team || ''}|${r.tempo || ''}`).join('~') + '#' + (photoSig || '');
  if (s === '#') return '0';
  return require('crypto').createHash('md5').update(s).digest('hex').slice(0, 8);
}
// Firma delle foto della gara (caricate a mano approvate + album esterni con
// questo id esatto): se cambia la foto, cambia anche l'URL dell'immagine di
// anteprima — lo stesso problema dei risultati, ma per la foto "hero".
async function _ogPhotoSig(garaId) {
  try {
    const [mine, xpix, ic] = await Promise.all([
      queries.getApprovedRacePhotos(garaId).catch(() => []),
      readXpixPhotos().catch(() => ({})),
      readICPhotos().catch(() => ({})),
    ]);
    return [(mine || []).map(p => p.id).join(','), xpix?.[garaId]?.url || '', ic?.[garaId]?.url || ''].join('|');
  } catch { return ''; }
}
// Svuota dalla cache in memoria le immagini di anteprima di questa gara (e
// delle altre categorie dello stesso evento, che condividono foto/id base):
// la cache tiene 30 minuti, quindi una foto caricata subito dopo la prima
// generazione restava fuori dall'anteprima fino alla scadenza.
function _ogInvalidateGara(garaId) {
  if (!garaId) return;
  const base = String(garaId).replace(/_[A-Z0-9]+_[MF]$/, '');
  for (const k of [..._ogCache.keys()]) {
    if (k.startsWith('gara_') && k.slice(5).startsWith(base)) _ogCache.delete(k);
  }
}

function readDataJson(file) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8')); }
  catch { return null; }
}

// Cache per i file letti da GitHub Pages (fonte di verità uguale al frontend).
// Aggiornamento automatico ogni 30 minuti; fallback al file locale in caso di errore.
// (redeploy forzato per svuotare subito la cache dopo il fix genere gare miste)
const _ghCache = {};
const GH_CACHE_TTL = 30 * 60 * 1000;
// fresh=true salta la cache e va sempre a prendere il dato più recente —
// usato SOLO quando l'admin preme esplicitamente "Rigenera" nella modale di
// condivisione: una gara appena scrapata poteva restare fino a 30 minuti
// senza risultati nel racconto/testo social (il server serviva ancora la
// copia in cache di risultati precedente alla pubblicazione), bloccando chi
// deve condividere subito a gara appena conclusa — segnalato dal vivo
// ("non si può accelerare? io devo pubblicare subito"). Mai il default: gli
// altri utilizzi (pagina gara pubblica, sweep periodico) restano sulla
// cache per non moltiplicare le richieste ad ogni visita.
async function readDataJsonFromGH(file, { fresh = false } = {}) {
  const cached = _ghCache[file];
  if (!fresh && cached && (Date.now() - cached.ts) < GH_CACHE_TTL) return cached.data;
  try {
    const url = `${SITE_URL}/data/${file.split('/').map(encodeURIComponent).join('/')}`;   // i file ciclocross stanno in sottocartelle
    const resp = await fetch(url, { headers: { 'Accept': 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    _ghCache[file] = { data, ts: Date.now() };
    return data;
  } catch (e) {
    console.warn(`[GH fetch] ${file} failed (${e.message}), using local fallback`);
    const local = readDataJson(file);
    if (local) _ghCache[file] = { data: local, ts: Date.now() - GH_CACHE_TTL + 5 * 60 * 1000 }; // riprova fra 5min
    return local;
  }
}

async function getEntityPhoto(type, id) {
  try {
    const ov = await queries.getEntityOverrides(type, id);
    const photoField = ov.find(r => r.field === 'photo_url');
    if (photoField?.new_value) return SUPABASE_PUB + photoField.new_value;
  } catch {}
  return null;
}

// Foto profilo per una lista di atleti (usato dalla card di condivisione
// gara lato client: mette il volto accanto al nome nei risultati SOLO per
// chi ce l'ha, nessun ritaglio "a buchi" per chi non ce l'ha — max 10 id
// alla volta, quanti ne mostra al massimo una card). Risponde solo con gli
// id che hanno davvero una foto, non con null espliciti.
app.get('/api/athlete-photos', async (req, res) => {
  try {
    const ids = String(req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 10);
    if (!ids.length) return res.json({});
    const kind = req.query.type === 'team' ? 'team' : 'atleta';   // type=team: logo/foto profilo delle squadre
    const entries = await Promise.all(ids.map(async id => [id, await getEntityPhoto(kind, id)]));
    const out = {};
    for (const [id, url] of entries) if (url) out[id] = url;
    res.json(out);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Escape HTML condiviso — usato sia da ogHtml sia dai chiamanti che
// costruiscono bodyHtml (tabelle risultati/roster) prima di passarlo qui.
function _ogHtmlEsc(s) {
  return String(s||'').replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;');
}

// Etichette leggibili per i codici categoria — condivise tra /og/atleta e /og/team.
const _OG_CAT_MAP = {ELI_M:'Elite',ELI_F:'Elite Donne',JUN_M:'Juniores',JUN_F:'Juniores Donne',AL_M:'Allievi',AL_F:'Allieve',ES1_M:'Esordienti 1°',ES2_M:'Esordienti 2°',ES1_F:'Esordienti 1° Donne',ES2_F:'Esordienti 2° Donne'};

// Bot che devono vedere il contenuto grezzo di /og/... con i meta tag (non
// eseguono JavaScript, quindi la SPA vera per loro sarebbe vuota): bot di
// anteprima social + motori di ricerca. Un utente vero con un browser reale
// NON deve mai vedere questa pagina "di servizio" — viene rediretto subito
// alla SPA completa (vedi il controllo in cima a ciascuna route /og/...).
// Googlebot va incluso qui (non solo i bot social): ESEGUE JavaScript, quindi
// se non fosse in questa lista verrebbe rediretto come un utente vero e
// finirebbe per indicizzare la shell SPA vuota invece di questo contenuto
// reale — esattamente il problema che il redirect automatico rimosso in
// passato causava (vedi commento in ogHtml).
const OG_BOT_RE = /facebookexternalhit|Facebot|WhatsApp|TelegramBot|Twitterbot|Slackbot|LinkedInBot|Discordbot|SkypeUriPreview|Pinterest|vkShare|redditbot|W3C_Validator|Googlebot|bingbot|DuckDuckBot|YandexBot|Baiduspider|Applebot|ia_archiver|SemrushBot|AhrefsBot|MJ12bot|Sogou|Exabot/i;
// Sottoinsieme di OG_BOT_RE: SOLO i bot di anteprima social (non eseguono
// JavaScript e vogliono la card ricca con foto/podio) — questi continuano a
// essere rediretti a /og/... come prima. I motori di ricerca (Googlebot
// ecc., ESCLUSI da qui) NON vengono più rediretti da nessuna parte: vedi
// commento sulla SPA fallback più sotto sul perché un redirect (anche solo
// per loro) è di per sé un problema SEO, non solo una scorciatoia bot-only.
const SOCIAL_BOT_RE = /facebookexternalhit|Facebot|WhatsApp|TelegramBot|Twitterbot|Slackbot|LinkedInBot|Discordbot|SkypeUriPreview|Pinterest|vkShare|redditbot|W3C_Validator/i;

function ogHtml({ title, desc, img, redirect, canonical, bodyHtml }) {
  const safe = _ogHtmlEsc;
  // og:url NON deve puntare all'URL con hash (#/gara/...) della SPA: il
  // crawler di Facebook lo "segue" per canonicalizzare, ma essendo un hash il
  // server riceve solo il dominio nudo (GitHub Pages è statico, l'hash non
  // arriva mai al server) e finisce per sovrascrivere titolo/immagine/
  // descrizione già recuperati con quelli generici della home — confermato
  // con il Debugger di condivisione di Facebook (mostra un secondo hop del
  // redirect verso "/" nel "percorso di reindirizzamento"). og:url punta
  // quindi a questa stessa pagina /og/... (che il crawler ha già scaricato
  // con i dati giusti).
  //
  // NIENTE PIÙ redirect JS automatico: prima questa pagina faceva subito
  // window.location.replace(redirect) verso l'hash della SPA — ma Googlebot
  // ESEGUE JavaScript, quindi lo seguiva anche lui e finiva per indicizzare
  // la pagina hash (vuota finché l'app non carica i dati) invece di questo
  // contenuto reale. Ora la pagina resta così com'è (contenuto vero,
  // indicizzabile) e offre un pulsante esplicito per aprire l'app completa —
  // i bot social (Facebook/Twitter/WhatsApp) non eseguivano comunque JS,
  // quindi per loro il comportamento non cambia: leggono solo i meta tag.
  return `<!DOCTYPE html><html lang="it"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta property="og:type" content="website"/>
<meta property="og:site_name" content="ItaliacritResultati"/>
<meta property="og:title" content="${safe(title)}"/>
<meta property="og:description" content="${safe(desc)}"/>
<meta property="og:url" content="${safe(canonical||redirect)}"/>
<meta property="og:image" content="${safe(img||DEFAULT_OG_IMG)}"/>
<meta property="og:image:width" content="1200"/>
<meta property="og:image:height" content="630"/>
<meta name="twitter:card" content="summary_large_image"/>
<meta name="twitter:title" content="${safe(title)}"/>
<meta name="twitter:description" content="${safe(desc)}"/>
<meta name="twitter:image" content="${safe(img||DEFAULT_OG_IMG)}"/>
<link rel="canonical" href="${safe(canonical||redirect)}"/>
<title>${safe(title)}</title>
<style>
  body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:720px;margin:0 auto;padding:28px 16px 60px;background:#0f172a;color:#f1f5f9}
  h1{font-size:1.4rem;margin:0 0 4px}
  .og-sub{color:#94a3b8;font-size:.9rem;margin-bottom:22px}
  table{width:100%;border-collapse:collapse;font-size:.9rem}
  th,td{padding:8px 6px;text-align:left;border-bottom:1px solid #1e293b}
  th{color:#94a3b8;font-weight:600;font-size:.75rem;text-transform:uppercase;letter-spacing:.03em}
  .og-cta{display:inline-block;margin-top:28px;padding:12px 22px;background:#6366f1;color:#fff;text-decoration:none;border-radius:8px;font-weight:600}
</style>
</head><body>
<h1>${safe(title)}</h1>
${desc ? `<div class="og-sub">${safe(desc)}</div>` : ''}
${bodyHtml || ''}
<a class="og-cta" href="${safe(redirect)}">Apri nell'app completa →</a>
</body></html>`;
}

// Dominio pubblico per le immagini OG: serve /og e /api/og-image via Cloudflare → Render,
// così il link condiviso e l'immagine sono sul dominio reale (non onrender).
const API_BASE_URL = 'https://italiacyclingstats.com';

// Hash deterministico stringa→intero: stesso seed = stessa scelta, seed
// diverso = frase diversa. Usato per variare la narrazione del podio senza
// renderla sempre identica (che la farebbe sembrare generata da un
// template fisso), ma restando STABILE per lo stesso post — un crawler che
// ripassa sulla stessa gara vede sempre la stessa frase, solo gare/atleti
// diversi ne vedono varianti diverse.
function _ogSeedPick(arr, seed) {
  let h = 0;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return arr[h % arr.length];
}

// Vittorie e podi di un atleta nella propria categoria/genere fino a (e
// inclusa) una certa data — usato per raccontare il traguardo raggiunto
// (es. "5ª vittoria stagionale") invece del solo piazzamento della gara.
async function _ogSeasonTally(resultsRaw, atleta_id, genere, uptoDate) {
  let wins = 0, podiums = 0;
  for (const r of resultsRaw) {
    if (r.atleta_id !== atleta_id || r.genere !== genere) continue;
    if ((r.data || '') > uptoDate) continue;
    const pos = Number(r.posizione);
    if (pos === 1) wins++;
    if (pos >= 1 && pos <= 3) podiums++;
  }
  // Aggiunge vittorie/podi PCS (gare estere/UCI seguite solo da PCS, non
  // dallo scraping FCI/ciclismo.info sopra) — segnalato esplicitamente
  // dall'utente con un caso concreto (Fedrizzi: 9 riportate, 12 reali,
  // mancavano proprio queste 3). Le righe PCS di gare ITALIANE sono
  // "mirror" delle stesse gare già contate sopra (nome gara con "(NAT)",
  // confermato confrontando le date con quelle native: stesso giorno,
  // stesso podio) — SOLO quelle SENZA "(NAT)" sono genuinamente
  // aggiuntive, altrimenti si conterebbe la stessa vittoria due volte.
  try {
    const season = _isCx(resultsRaw) ? 0 : Number(String(uptoDate || '').slice(0, 4));
    if (season) {
      const { data: pcsRows } = await supabase.from('pcs_results')
        .select('data, posizione, gara_name, country, pcs_race_slug')
        .eq('atleta_id', atleta_id).eq('season', season).lte('data', uptoDate);
      for (const r of _pcsSoloStrada(pcsRows)) {
        if ((r.gara_name || '').includes('(NAT)')) continue; // già contata sopra
        const pos = Number(r.posizione);
        if (pos === 1) wins++;
        if (pos >= 1 && pos <= 3) podiums++;
      }
    }
  } catch { /* PCS opzionale, non bloccare il conteggio nativo */ }
  return { wins, podiums };
}

// Stessa cosa ma per risultati "a squadre" (es. Campionati Italiani a
// Squadre Cronometro): lo scraper salva queste righe SENZA atleta_id/
// cognome/nome (il risultato è del team, non del singolo corridore), quindi
// _ogSeasonTally sopra (che filtra per atleta_id) non le troverebbe mai —
// le vittorie a squadre restavano invisibili nel testo di condivisione.
// Filtra solo righe altrettanto "a squadre" (atleta_id vuoto) per non
// mischiare le vittorie del club stesso ottenute dai singoli corridori.
function _ogSeasonTallyTeam(resultsRaw, team_id, genere, uptoDate) {
  let wins = 0, podiums = 0;
  for (const r of resultsRaw) {
    if (r.atleta_id || r.team_id !== team_id || r.genere !== genere) continue;
    if ((r.data || '') > uptoDate) continue;
    const pos = Number(r.posizione);
    if (pos === 1) wins++;
    if (pos >= 1 && pos <= 3) podiums++;
  }
  return { wins, podiums };
}

const _OG_WIN_PHRASES_1 = [
  '{n} centra la prima vittoria stagionale',
  "Prima vittoria dell'anno per {n}",
  '{n} apre il proprio bottino stagionale',
];
const _OG_WIN_PHRASES_N = [
  '{k}ª vittoria stagionale per {n}',
  "{n} centra il {k}° successo dell'anno",
  '{n} allunga: {k}ª vittoria in stagione',
  'Per {n} è già la {k}ª vittoria stagionale',
];
const _OG_POD_PHRASES_1 = [
  'primo podio stagionale per {n}',
  "{n} conquista il primo podio dell'anno",
];
const _OG_POD_PHRASES_N = [
  '{k}° podio stagionale per {n}',
  '{n} sale sul podio per la {k}ª volta in stagione',
];
function _ogWinnerLine(nome, wins, seed) {
  const tpl = _ogSeedPick(wins <= 1 ? _OG_WIN_PHRASES_1 : _OG_WIN_PHRASES_N, seed);
  return tpl.replace('{n}', nome).replace('{k}', String(wins));
}
function _ogPodiumLine(nome, podiums, seed) {
  const tpl = _ogSeedPick(podiums <= 1 ? _OG_POD_PHRASES_1 : _OG_POD_PHRASES_N, seed);
  return tpl.replace('{n}', nome).replace('{k}', String(podiums));
}

// Narrazione dinamica su vincitore + 2°/3° classificato, basata sui dati
// stagionali reali (vittorie/podi ottenuti finora, questa gara inclusa) —
// non un commento statico ("Vince X") ma una frase diversa a seconda del
// traguardo raggiunto (prima vittoria, 5ª vittoria, primo podio, ecc.), con
// più varianti di formulazione scelte in modo deterministico per gara
// (_ogSeedPick): stessa gara → stessa frase se ricondivisa, gare diverse →
// frasi diverse, così non sembra un testo generato da un template fisso.
// Condivisa tra /og/gara/:id (meta tag per i crawler) e
// /api/admin/gara-share-text/:id (testo copiabile per il post FB manuale).
// Ordine d'arrivo importato da PCS ma non ancora scrapato dalla FCI,
// convertito in righe compatibili con quelle di results_raw.json (stesso
// shape minimo: gara_id/posizione/cognome/nome/team/atleta_id/data) — usato
// come ultima spiaggia quando una gara non ha ancora nessun risultato
// "ufficiale" (né FCI né manuale). Fattorizzato qui perché usato da
// _buildGaraNarrative (titolo/meta OG) E _buildGaraAiCaption (testo AI per
// il post) — stesso identico gap in entrambi, segnalato dal vivo su gare
// diverse ("sono sparite le scritte", titolo Facebook senza vincitore).
async function _pcsResultsFallback(id, cal) {
  if (!supabase) return [];
  try {
    const { data: pcsRows } = await supabase
      .from('pcs_gara_results')
      .select('atleta_id, rider_name, team_name, posizione')
      .eq('gara_id', id).order('posizione', { ascending: true }).limit(10);
    if (!pcsRows || !pcsRows.length) return [];
    return pcsRows.map(r => {
      const parts = (r.rider_name || '').trim().split(/\s+/);
      const nome = parts.length > 1 ? parts.pop() : '';
      return {
        gara_id: id, posizione: r.posizione, data: cal?.data || '',
        cognome: (parts.join(' ') || r.rider_name || '').toUpperCase(),
        nome: nome.toUpperCase(), team: (r.team_name || '').toUpperCase(),
        team_id: '', atleta_id: r.atleta_id, genere: null,
      };
    });
  } catch (e) { console.warn('[pcs-results-fallback] error:', e.message); return []; }
}

// Risultati REALI di una gara, con fallback in cascata: (1) match esatto sul
// gara_id ricevuto — caso normale, id nativo FCI; (2) risultati PCS non
// ancora scrapati dalla FCI (_pcsResultsFallback); (3) risultati nativi FCI
// pubblicati sotto un gara_id DIVERSO da quello ricevuto, quando l'id
// ricevuto è quello del CALENDARIO — es. una gara dal titolo "combinato"
// con più sotto-gare unite da " - " ("4° Trofeo Nuova Flem - 3° Memorial
// Franco Abate - 55° Coppa San Martino"): la FCI pubblica i risultati solo
// sotto il nome dell'ULTIMA sotto-gara ("55_COPPA_SAN_MARTINO..."), un
// gara_id che non condivide alcun prefisso/suffisso testuale con l'id di
// calendario. Senza questo terzo tentativo, condividendo con l'id di
// calendario (l'unico noto prima che i risultati esistano, o quello usato
// dal sito come canonico) titolo/foto/podio restavano sempre vuoti anche a
// risultati pubblicati, perché né (1) né (2) cercano mai sotto un gara_id
// diverso da quello ricevuto — segnalato dal vivo con screenshot (55° Coppa
// San Martino: card di condivisione senza foto né podio nonostante
// entrambi già presenti sul sito). Cerca, tra i gara_id nativi della STESSA
// data del calendario, quello il cui abbinamento (stessa identica funzione
// _findCalEntryForNativeGaraId usata per il verso opposto) punta esattamente
// a questa riga di calendario.
async function _resolveGaraResults(id, cal, resultsRaw, calendar) {
  let results = (resultsRaw || []).filter(r => r.gara_id === id).sort((a, b) => a.posizione - b.posizione);
  if (!results.length) results = await _pcsResultsFallback(id, cal);
  if (!results.length && cal?.id === id && cal?.data && calendar) {
    const candidates = new Set();
    for (const r of (resultsRaw || [])) {
      if (r.gara_id && r.gara_id !== id && r.data === cal.data) candidates.add(r.gara_id);
    }
    for (const nid of candidates) {
      const matched = _findCalEntryForNativeGaraId(calendar, nid);
      if (matched && matched.id === cal.id) {
        results = (resultsRaw || []).filter(r => r.gara_id === nid).sort((a, b) => a.posizione - b.posizione);
        break;
      }
    }
  }
  // Ultimo tentativo: i risultati inseriti a mano stanno sotto un id (es. nome lungo) e la FCI li ha poi pubblicati sotto un altro
  // (nome corto): stessa data, stesso suffisso categoria (_ELI_M), nome che e' l'inizio dell'altro. Le righe manuali doppie vengono scartate,
  // quindi l'id originale resta senza risultati e il post gia' pubblicato perdeva foto e podio.
  if (!results.length && resultsRaw) {
    const m = String(id).match(/^(.*?)_(\d{4}-\d{2}-\d{2})(_[A-Z0-9]+_[MF])?$/);
    if (m) {
      const [, nm, dt, cat] = m;
      const words = s => String(s).split('_').filter(Boolean);
      const found = new Map();
      for (const r of resultsRaw) {
        if (!r.gara_id || r.gara_id === id || r.data !== dt) continue;
        const m2 = String(r.gara_id).match(/^(.*?)_(\d{4}-\d{2}-\d{2})(_[A-Z0-9]+_[MF])?$/);
        if (!m2 || (m2[3] || '') !== (cat || '')) continue;
        const a1 = words(nm), a2 = words(m2[1]);
        const [sh, lo] = a1.length <= a2.length ? [a1, a2] : [a2, a1];
        if (sh.length >= 2 && sh.every((w, i) => lo[i] === w)) found.set(r.gara_id, true);
      }
      if (found.size === 1) {
        const nid = [...found.keys()][0];
        results = resultsRaw.filter(r => r.gara_id === nid).sort((a, b) => a.posizione - b.posizione);
      }
    }
  }
  return results;
}

// ── Ciclocross e disciplina parallela (articoli di gara) ─────────
const cxLib = require('./cx');
const { soloStrada: _pcsSoloStrada } = require('./pcs-disciplina');   // nei risultati PCS anche ciclocross e mountain bike
const stradaLib = require('./strada');
let _cxBuilt = null, _cxSrc = null, _cxNum = '', _cxCorrections = null;
// ordini d'arrivo di ciclocross inseriti a mano (manual_results con disciplina 'ciclocross'), nel formato di data/ciclocross:
// gara_id = <nome gara>_<data>_<categoria>; se la FCI ha gia pubblicato quella gara e categoria vale la FCI
async function _cxCalendarIds(garaIds) {
  const stagioni = [...new Set(garaIds.map(cxLib.seasonOfRace).filter(Boolean))];
  if (!stagioni.length) return new Set();
  const idx = await readDataJsonFromGH('ciclocross/index.json');
  if (!idx?.seasons) throw new Error('Calendario ciclocross non disponibile');
  const calendari = await Promise.all(stagioni.filter(k => idx.seasons.includes(k)).map(async k => {
    const cal = await readDataJsonFromGH(`ciclocross/${k}/calendar.json`);
    if (!Array.isArray(cal)) throw new Error('Calendario ciclocross non disponibile');
    return cal.map(cxLib.calendarId);
  }));
  return new Set(calendari.flat());
}
function _cxSelectManualRows(legacy, cross, calIds) {
  const righe = new Map();
  for (const m of legacy) {
    if (calIds.has(cxLib.raceBaseId(m.gara_id))) righe.set(`${m.gara_id}|${m.posizione}`, m);
  }
  for (const m of cross) righe.set(`${m.gara_id}|${m.posizione}`, m);
  return [...righe.values()];
}
let _cxFirmaManuali = '';
async function _cxRigheManuali(cal, res, { aggiornaFirma = true } = {}) {
  const [cross, legacy] = await Promise.all([queries.getCxManualResults(), queries.getAllManualResults()]);
  const manuali = _cxSelectManualRows(legacy, cross, new Set(cal.map(cxLib.calendarId)));
  if (aggiornaFirma) _cxFirmaManuali = manuali.map(m => `${m.id}:${m.updated_at}`).join('|');
  if (!manuali || !manuali.length) return res;
  return cxLib.completaConManuali(cal, res, manuali);
}
// fresh: rilegge dal sito senza la copia in memoria di 30 minuti (coda social: come per la strada, i risultati appena caricati
// devono entrare subito; prima restava la copia letta all'avvio del server e le gare del giorno non andavano su Facebook)
async function _cxDati({ fresh = false } = {}) {
  const idx = await readDataJsonFromGH('ciclocross/index.json', { fresh });
  if (!idx?.current) return null;
  const [cal, res0] = await Promise.all([readDataJsonFromGH(`ciclocross/${idx.current}/calendar.json`, { fresh }), readDataJsonFromGH(`ciclocross/${idx.current}/results.json`, { fresh })]);
  if (!cal || !res0) return null;
  const [res, correzioni] = await Promise.all([_cxRigheManuali(cal, res0), _leggiCorrezioniGare().catch(() => undefined)]);
  if (_cxSrc !== res0 || _cxNum !== _cxFirmaManuali || _cxCorrections !== correzioni) {
    _cxBuilt = { ...cxLib.buildCx(cal, res, correzioni), stagione: String(idx.current).replace('-', '/') };
    _cxSrc = res0; _cxNum = _cxFirmaManuali; _cxCorrections = correzioni;
  }
  return _cxBuilt;
}
// Classifiche condivise: l'id e "CATEGORIA__REGIONE__MESE" per la strada e "CATEGORIA__REGIONE__MESE__cx2026-27" per il ciclocross
// (disciplina e stagione nel link: senza, Facebook mostrava la classifica della strada).
function _classIdParti(id) {
  const [catCode, regionSlug = '', month = '', disc = ''] = String(id || '').split('__');
  return { catCode, regionSlug, month, cxKey: (disc.match(/^cx(\d{4}-\d{2})$/) || [])[1] || '' };
}
// Una stagione di ciclocross calcolata come la pagina Classifica (ordini d'arrivo a mano, correzioni, titoli regionali, squadre del sito)
async function _cxStagioneClassifica(key) {
  const idx = await readDataJsonFromGH('ciclocross/index.json');
  if (!idx?.seasons?.includes(key)) return null;
  const [cal, res0] = await Promise.all([readDataJsonFromGH(`ciclocross/${key}/calendar.json`), readDataJsonFromGH(`ciclocross/${key}/results.json`)]);
  if (!cal || !res0) return null;
  const [res, correzioni, teams, titoli, alias] = await Promise.all([
    _cxRigheManuali(cal, res0, { aggiornaFirma: false }), _leggiCorrezioniGare().catch(() => undefined), readDataJsonFromGH('teams.json'),
    supabase.from('regional_champion_titles').select('gara_id').not('gara_id', 'is', null).order('anno', { ascending: false }).then(r => r.data || [], () => []),
    supabase.from('team_aliases').select('alias, team_id').limit(1000).then(r => r.data || [], () => []),
  ]);
  return { ...cxLib.buildCx(cal, res, correzioni, {
    regionali: new Set(titoli.map(t => cxLib.raceBaseId(t.gara_id))),
    squadra: cxLib.trovaSquadra(teams || {}, Object.fromEntries(alias.map(a => [a.alias, a.team_id]))),
  }), stagione: key.replace('-', '/') };
}
// La stagione su strada calcolata come la pagina Classifica (vedi strada.js). Tenuta un minuto; se il database non risponde
// si usa l'ultima buona, e solo se non c'e i risultati FCI senza correzioni.
let _stradaUltima = null, _stradaTs = 0, _stradaInCorso = null;
// punti, posizione e piazzamenti come nella pagina dell'atleta o del team (risultati a mano e correzioni compresi)
const _numeriStagione = (tipo, id) => _stradaStagioneClassifica().then(d => stradaLib.numeriStagione(d, tipo, id))
  .catch(e => { console.warn('[og] numeri stagione:', e.message); return null; });
function _stradaStagioneClassifica() {
  if (_stradaUltima && Date.now() - _stradaTs < 60e3) return Promise.resolve(_stradaUltima);
  return _stradaInCorso ||= (async () => {
    const [results, calendar, athletes, teams] = await Promise.all(['results_raw.json', 'calendar.json', 'athletes.json', 'teams.json'].map(f => readDataJsonFromGH(f)));
    try {
      const [escluse, correzioni, correzioniRisultati, nomiSquadre, manuali, squadreAtleti, roster] = await Promise.all([
        _leggiGareEscluse(), _leggiCorrezioniGare(), _leggiCorrezioniRisultati(), _leggiNomiSquadre(), _manualiStrada(), _fetchAllAtletaTeamOverrides(), _buildPcsRosterMap().catch(() => ({}))]);
      _stradaUltima = stradaLib.risultatiStrada({ results, calendar, athletes, teams, escluse, correzioni, correzioniRisultati, nomiSquadre, manuali, squadreAtleti, roster });
      _stradaTs = Date.now();
      return _stradaUltima;
    } catch (e) {
      console.warn('[classifica strada] correzioni non lette:', e.message);
      return _stradaUltima || stradaLib.risultatiStrada({ results, calendar, athletes, teams });
    }
  })().finally(() => { _stradaInCorso = null; });
}
// Calendario e risultati di una gara: su strada; se la strada non la conosce, quelli del ciclocross
// cognome da "COGNOME NOME": con le particelle (DI, DE, DEL, DALLA...) il cognome ha due parole
const _cognomeDi = (nome) => { const p = String(nome || '').trim().split(/\s+/); return /^(DI|DE|DEL|DELLA|DELLE|DEI|DEGLI|DA|DAL|DALLA|DALL'|LA|LO|LE|LI|D'|MC|MAC|VAN|VON)$/i.test(p[0] || '') && p.length > 2 ? p[0] + ' ' + p[1] : (p[0] || ''); };
// Staffette di ciclocross (REL_<numero FCI>, vedi ciclocross.js): una riga per squadra, con i componenti in `membri`
async function _relDati(id) {
  const fci = String(id).replace(/^REL_/, '');
  const idx = await readDataJsonFromGH('ciclocross/index.json').catch(() => null);
  for (const k of (idx?.seasons || [])) {
    const cal = await readDataJsonFromGH(`ciclocross/${k}/calendar.json`).catch(() => null);
    const g = (cal || []).find(x => String(x.fci_id) === fci);
    if (!g) continue;
    const res = await readDataJsonFromGH(`ciclocross/${k}/results.json`).catch(() => null);
    const mie = (res || []).filter(r => r.staffetta && String(r.gara) === fci && parseInt(r.pos, 10) >= 1);
    if (!mie.length) return null;
    const tipo = String(g.geo || 'Regionale').toLowerCase(), regione = String(g.regione || '').toUpperCase();
    const perPos = new Map();
    for (const r of mie) { const p = parseInt(r.pos, 10); if (!perPos.has(p)) perPos.set(p, []); perPos.get(p).push(r); }
    const rows = [...perPos.keys()].sort((a, b) => a - b).map(p => {
      const sq = perPos.get(p), club = sq[0].club || '';
      return { _cx: true, gara_id: id, nome_gara: g.nome, data: g.data, categoria: 'Staffetta', genere: 'M', tipo, regione, posizione: p,
        cognome: '', nome: '', atleta_id: null, team: club, team_id: cxLib.slug(club), tempo: '', km: '', media: '',
        membri: sq.map(r => _titleWords(_cognomeDi(r.nome))).join(', ') };
    });
    const calEntry = { id, nome: g.nome, data: g.data, tipo, regione, luogo: g.luogo || '', categoria: 'Staffetta' };
    const cx = await _cxDati().catch(() => null);
    return { cal: calEntry, resultsRaw: [...rows, ...(cx?.rows || [])], calendar: [calEntry, ...(cx?.calendar || [])] };
  }
  return null;
}
async function _datiGara(id, calendar, resultsRaw) {
  const strada = { cal: _findCalEntryForNativeGaraId(calendar, id), resultsRaw, calendar };
  if (/^REL_/.test(id)) return (await _relDati(id).catch(() => null)) || strada;
  if (/^(CIC|PRO)_/.test(id) || (resultsRaw || []).some(r => r.gara_id === id)) return strada;
  const cx = await _cxDati().catch(() => null);
  if (!cx) return strada;
  if (!cx.rows.some(r => r.gara_id === id)) {
    // gara di ciclocross condivisa senza categoria (piu categorie nella stessa gara): si mostra la classifica della categoria principale
    const suoi = cx.rows.filter(r => String(r.gara_id).startsWith(id + '_'));
    if (!suoi.length) return strada;
    const ORDINE = ['ELI_M', 'JUN_M', 'AL_M', 'ES2_M', 'ES1_M', 'ELI_F', 'JUN_F', 'AL_F', 'ES2_F', 'ES1_F'];
    const cats = [...new Set(suoi.map(r => String(r.gara_id).slice(id.length + 1)))];
    const scelta = id + '_' + (ORDINE.find(c => cats.includes(c)) || cats[0]);
    const righe = cx.rows.filter(r => r.gara_id === scelta).map(r => ({ ...r, gara_id: id }));
    return { cal: cx.calendar.find(g => g.id === id), resultsRaw: [...righe, ...cx.rows.filter(r => r.gara_id !== scelta)], calendar: cx.calendar };
  }
  return { cal: cx.calendar.find(g => g.id === id.replace(/_[A-Z0-9]+_[MF]$/, '')), resultsRaw: cx.rows, calendar: cx.calendar };
}
const _isCx = (rows) => !!rows?.[0]?._cx;
// Tutte le stagioni del ciclocross (per le pagine viste da Google e dai social: titoli, descrizioni, sitemap)
let _cxTutteCache = { ts: 0, rows: null };
async function _cxTutte() {
  if (_cxTutteCache.rows && Date.now() - _cxTutteCache.ts < 3600 * 1000) return _cxTutteCache.rows;
  const idx = await readDataJsonFromGH('ciclocross/index.json').catch(() => null);
  const rows = [];
  const correzioni = await _leggiCorrezioniGare().catch(() => undefined); let completo = true;
  for (const k of (idx?.seasons || [])) {
    const [cal, res] = await Promise.all([readDataJsonFromGH(`ciclocross/${k}/calendar.json`), readDataJsonFromGH(`ciclocross/${k}/results.json`)]).catch(() => [null, null]);
    if (!cal || !res) { completo = false; continue; }
    for (const r of cxLib.buildCx(cal, res, correzioni).rows) rows.push(r);
  }
  if (rows.length && completo) _cxTutteCache = { ts: Date.now(), rows };
  return rows;
}
async function _metaCxGara(id) {
  const tutte = await _cxTutte();
  let suoi = tutte.filter(r => r.gara_id === id);
  if (!suoi.length) suoi = tutte.filter(r => String(r.gara_id).startsWith(id + '_'));
  if (!suoi.length) return null;
  const una = suoi[0].gara_id === id;
  const podio = suoi.filter(r => r.gara_id === suoi[0].gara_id && r.posizione <= 3).sort((a, b) => a.posizione - b.posizione);
  const cat = una ? `${suoi[0].categoria}${suoi[0].genere === 'F' ? ' donne' : ''}` : '';
  const dLong = new Date(suoi[0].data + 'T12:00:00Z').toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });
  const nome = suoi[0].nome_gara;
  const desc = `Ciclocross, ${dLong}${cat ? ' — ' + cat : ''}. ${podio.map(r => `${r.posizione}° ${_titleWords(`${r.cognome} ${r.nome}`.toLowerCase())}`).join(', ')}. Ordine d'arrivo di ${nome}.`.slice(0, 300);
  const lista = suoi.filter(r => r.gara_id === suoi[0].gara_id).sort((a, b) => a.posizione - b.posizione).slice(0, 10);
  return {
    title: `${nome}${cat ? ' - ' + cat : ''} | Ciclocross | ICS`, desc, canonical: `${SITE_URL}/gara/${encodeURIComponent(id)}`,
    ogImage: _garaOgImageUrl(id),
    noscript: `<h1>${_ogHtmlEsc(nome)}</h1><p>${_ogHtmlEsc(desc)}</p><ol>${lista.map(r => `<li>${r.posizione}° ${_ogHtmlEsc(`${r.cognome} ${r.nome}`)}${r.team ? ' — ' + _ogHtmlEsc(r.team) : ''}</li>`).join('')}</ol>`,
  };
}
// La stagione dell'atleta nell'ALTRA disciplina fino alla data della gara (null se non ha nulla)
async function _disciplinaParallela(atletaId, genere, data, garaCx) {
  if (!atletaId || !data) return null;
  const riga = r => ({ data: r.data, posizione: Number(r.posizione) || 0, gara: r.nome_gara || r.gara_id, campionato: r.campionato_italiano ? 'campionato italiano' : r.campionato_regionale ? 'campionato regionale' : null });
  const suo = r => r.atleta_id === atletaId && (!genere || !r.genere || r.genere === genere) && (r.data || '') <= data;
  try {
    if (!garaCx) {
      const cx = await _cxDati();
      return cx ? cxLib.riassunto('ciclocross', cx.stagione, cx.rows.filter(suo).map(riga)) : null;
    }
    const anno = Number(data.slice(0, 4)) - (Number(data.slice(5, 7)) < 7 ? 1 : 0);   // a gennaio la strada e' quella dell'anno prima
    const corr = await _getResultCorrections().catch(() => ({ garaCorrections: {}, risultatoCorrections: {}, excludedIds: new Set() }));
    const raw = await _mergeManualResultsIntoRaw(_applyResultCorrections(await readDataJsonFromGH('results_raw.json'), corr));
    const righe = raw.filter(r => suo(r) && String(r.data).startsWith(String(anno))).map(riga);
    const { data: pcs } = await supabase.from('pcs_results').select('data, posizione, gara_name, country, pcs_race_slug').eq('atleta_id', atletaId).eq('season', anno).lte('data', data);
    for (const r of _pcsSoloStrada(pcs)) if (!(r.gara_name || '').includes('(NAT)')) righe.push({ data: r.data, posizione: Number(r.posizione) || 0, gara: r.gara_name, campionato: null });
    return cxLib.riassunto('strada', String(anno), righe);
  } catch (e) { console.warn('[disciplina parallela]', e.message); return null; }
}
async function _parallelaPodio(results) {
  const out = [];
  for (const r of results.slice(0, 3)) {
    const s = await _disciplinaParallela(r.atleta_id, r.genere, r.data, _isCx([r]));
    if (s) out.push({ posizione_in_questa_gara: r.posizione, nome: `${r.cognome || ''} ${r.nome || ''}`.trim(), ...s });
  }
  return out;
}

async function _buildGaraNarrative(id, cal, resultsRawIn, calendar) {
  // Stesso gap già risolto per l'immagine OG (_generateGaraOgBuffer) e per il
  // testo di condivisione lato client (_mkShare in app.js): una gara i cui
  // risultati sono per ora solo inseriti a mano o importati da PCS (non
  // ancora scrapati dalla FCI) restava sempre priva del "Vince X" nel
  // titolo — l'unico campo che Facebook mostra davvero (vedi commento sotto)
  // — anche a gara conclusa. Segnalato dal vivo: i post FB recenti restano
  // senza il nome del vincitore mentre quelli vecchi (gara scrapata dalla
  // FCI) ce l'hanno.
  let resultsRaw = await _mergeManualResultsIntoRaw(resultsRawIn);
  let results = await _resolveGaraResults(id, cal, resultsRaw, calendar);
  const raceName = cal?.nome || id.replace(/_\d{4}-\d{2}-\d{2}.*$/, '').replace(/_/g,' ');
  const raceDate = results[0]?.data || cal?.data || '';
  const date     = cal?.data ? new Date(cal.data).toLocaleDateString('it-IT',{day:'numeric',month:'long',year:'numeric'}) : '';
  // Risultato "a squadre" (es. Campionati Italiani a Squadre Cronometro):
  // niente cognome/nome, solo team — evita "1°  (NOME TEAM)" con lo spazio
  // vuoto del nome atleta mancante.
  const _resultLabel = (r) => (r.cognome || r.nome) ? `${r.cognome} ${r.nome}`.trim() : (r.team || '');
  const top3     = results.slice(0,3).map((r,i)=>`${i+1}° ${_resultLabel(r)}${r.team && (r.cognome||r.nome) ? ` (${r.team})` : ''}`).join(' · ');
  const luogo    = cal?.luogo || cal?.regione || '';

  const winner = results[0], second = results[1], third = results[2];
  const podiumLines = [];
  let winnerTitleTail = '';
  if (winner?.atleta_id || (winner && (winner.team_id || winner.team))) {
    const isTeamResult = !winner.atleta_id;
    const { wins } = isTeamResult
      ? _ogSeasonTallyTeam(resultsRaw || [], winner.team_id, winner.genere, raceDate)
      : await _ogSeasonTally(resultsRaw || [], winner.atleta_id, winner.genere, raceDate);
    const winnerName = isTeamResult ? (winner.team || winner.team_id) : `${winner.cognome} ${winner.nome}`;
    podiumLines.push(_ogWinnerLine(winnerName, wins, id + '_1') + '.');
    winnerTitleTail = _ogSeedPick(wins <= 1 ? [
      `Vince ${winnerName}`,
      `${winnerName} si impone`,
      `Successo di ${winnerName}`,
      `${winnerName} conquista la vittoria`,
    ] : [
      `Vince ${winnerName} (${wins}ª stagionale)`,
      `${winnerName} centra il ${wins}° successo dell'anno`,
      `${wins}ª vittoria stagionale per ${winnerName}`,
      `${winnerName} allunga: ${wins}ª vittoria in stagione`,
    ], id + '_t');
  }
  if (second?.atleta_id || (second && (second.team_id || second.team))) {
    const isTeamResult = !second.atleta_id;
    const { podiums } = isTeamResult
      ? _ogSeasonTallyTeam(resultsRaw || [], second.team_id, second.genere, raceDate)
      : await _ogSeasonTally(resultsRaw || [], second.atleta_id, second.genere, raceDate);
    podiumLines.push(_ogPodiumLine(isTeamResult ? (second.team || second.team_id) : `${second.cognome} ${second.nome}`, podiums, id + '_2') + '.');
  }
  if (third?.atleta_id || (third && (third.team_id || third.team))) {
    const isTeamResult = !third.atleta_id;
    const { podiums } = isTeamResult
      ? _ogSeasonTallyTeam(resultsRaw || [], third.team_id, third.genere, raceDate)
      : await _ogSeasonTally(resultsRaw || [], third.atleta_id, third.genere, raceDate);
    podiumLines.push(_ogPodiumLine(isTeamResult ? (third.team || third.team_id) : `${third.cognome} ${third.nome}`, podiums, id + '_3') + '.');
  }

  for (const p of await _parallelaPodio(results)) podiumLines.push(cxLib.frase(p.nome, p));

  // Facebook (verificato con post reali pubblicati) non mostra MAI la
  // descrizione per questo tipo di condivisione — né in anteprima né nel post
  // finale — solo dominio + titolo. Per questo il vincitore va anche nel
  // TITOLO stesso, l'unico campo che Facebook mostra sempre in modo
  // affidabile, non solo nella descrizione (comunque generata per gli altri
  // canali/anteprime che invece la mostrano, es. WhatsApp, Twitter).
  //
  // Il nome gara va SEMPRE per primo (è il termine che le persone cercano
  // davvero, non la frase sul vincitore) e il titolo intero deve restare
  // entro un limite: oltre una certa soglia Google riscrive spesso il
  // <title> per conto suo nei risultati di ricerca, e l'abbiamo visto scegliere
  // di tenere SOLO la seconda metà (la narrazione), buttando via il nome
  // gara — il contrario di quello che vogliamo per l'indicizzazione. Prova
  // in cascata: narrazione intera → "Vince X" breve → solo nome gara,
  // fermandosi alla prima che rientra nel limite. 60 tagliava fuori "Vince
  // X" per QUALSIASI gara con un nome anche solo moderatamente lungo (es.
  // "62° Giro della Regione Friuli Venezia Giulia Terza Tappa", già 57
  // caratteri da solo) — alzato a 90 su richiesta esplicita dell'utente:
  // Google tronca comunque i titoli molto lunghi, ma raramente arriva a
  // buttare via anche il nome gara con questo margine più ampio.
  const TITLE_MAX = 90;
  let title = raceName;
  if (winner) {
    const longTitle  = `${raceName} - ${winnerTitleTail}`;
    const shortTitle = `${raceName} - Vince ${winner.cognome} ${winner.nome}`;
    if (longTitle.length <= TITLE_MAX) title = longTitle;
    else if (shortTitle.length <= TITLE_MAX) title = shortTitle;
    else title = raceName;
  }
  const desc = [date, luogo, top3, podiumLines.join(' ')].filter(Boolean).join(' — ');
  return { results, raceName, raceDate, date, luogo, top3, podiumLines, title, desc };
}

// Trova la voce di calendario per un gara_id nativo scrapato dalla FCI.
// I due tentativi esatti (id identico, o id nativo senza suffisso categoria)
// coprono la maggioranza dei casi — ma quando il titolo UFFICIALE della gara
// è lungo (sponsor, sottotitoli: "33 Trieste Gorizia Udine INSIEME NELLO
// SPORT - 3 Prova Challenge Ciclismo e Turismo"), il calendario lo registra
// per intero nel proprio id, mentre il gara_id nativo scrapato usa spesso
// solo la parte iniziale ("33_TRIESTE_GORIZIA_UDINE_..._AL_M") — nessuno dei
// due tentativi esatti può mai combaciare (la differenza è a metà stringa,
// non un prefisso/suffisso). Il terzo tentativo cerca, tra le voci di
// calendario della STESSA data, quella il cui "base" testuale (senza
// numero edizione/data) è in prefisso reciproco col base del gara_id nativo
// — stessa idea del cascade di matching completo lato client (garaToCalId),
// ma alleggerita per questo uso (niente categoria/edizione fine, che qui non
// servono: basta risalire al TITOLO/FOTO giusti). Richiede un prefisso
// comune di almeno 8 caratteri per restare sicuro. Senza questo, sia il
// titolo mostrato ai bot social sia la ricerca della foto caricata a mano
// (taggata quasi sempre con l'id di calendario) fallivano silenziosamente
// per queste gare — segnalato dal vivo (33° Trieste-Gorizia-Udine: foto
// caricata mai trovata, condivisione Facebook caduta sul video come ripiego).
// Rumore testuale comune tra id di calendario/foto e gara_id nativo — stessa
// idea di _nm2 lato client (app.js): la FCI scrive a volte "Giro DELLA
// REGIONE Friuli..." nel calendario/nella foto taggata e "Giro DEL Friuli..."
// (senza "Regione") nel gara_id nativo scrapato per i risultati, STESSA gara
// — senza normalizzare queste parole di riempimento, il confronto per
// prefisso sotto non trova nessuna corrispondenza (la differenza cade a
// metà stringa). Segnalato dal vivo: "62 Giro della Regione Friuli Venezia
// Giulia" — foto caricata mai trovata per nessuna tappa.
function _ogNormBase(s) {
  return String(s || '').toUpperCase()
    .replace(/(?<![A-Z0-9])(DELLA|DELLO|DEGLI|DELLE|DEI|DEL)(?![A-Z0-9])/g, '')
    .replace(/(?<![A-Z0-9])REGIONE(?![A-Z0-9])/g, '')
    .replace(/_+/g, '_').replace(/^_|_$/g, '');
}
function _findCalEntryForNativeGaraId(calendar, garaId) {
  let cal = (calendar || []).find(g => g.id === garaId);
  if (cal) return cal;
  const bareId = garaId.replace(/_[A-Z0-9]+_[MF]$/, '');
  cal = (calendar || []).find(g => g.id === bareId);
  if (cal) return cal;
  const dateM = garaId.match(/(\d{4}-\d{2}-\d{2})/);
  const date = dateM ? dateM[1] : null;
  if (!date) return null;
  // Cronoprologo: per convenzione è la PRIMA TAPPA della corsa, ma la FCI lo
  // pubblica nei risultati con quel nome, senza nessuna parola in comune con
  // "Prima Tappa" del calendario — stessa regola già usata lato client
  // (garaToCalId, tier -2 in app.js). Una foto caricata per il cronoprologo
  // viene taggata con l'id di calendario "Prima Tappa" (l'unico noto), che
  // nessun confronto testuale qui sotto può mai trovare da solo. Segnalato
  // dal vivo: "34° Giro del Veneto Under23 Cronoprologo" — foto caricata mai
  // trovata nella condivisione.
  if (/cronoprologo|prologo/i.test(garaId)) {
    const primaTappa = (calendar || []).find(g => g.data === date && /prima_tappa/i.test(g.id || ''));
    if (primaTappa) return primaTappa;
  }
  const base = _ogNormBase(bareId.replace(/_\d{4}-\d{2}-\d{2}$/, '').replace(/^\d+(?:ED)?_/i, ''));
  if (!base) return null;
  let best = null, bestLen = 0, bestCat = -1;
  // a parita' di nome (stesso campionato in piu' categorie) vince la voce del calendario con la categoria giusta
  const catM = garaId.match(/_(ELI|JUN|AL|ES1|ES2)_([MF])$/);
  const catOk = g => {
    if (!catM) return 0;
    const t = String(g.categoria || '') + ' ' + String(g.nome || ''), fem = /DONN|FEMM/i.test(t);
    const band = { ELI: /ELITE|UNDER|U\.?23/i, JUN: /JUNIOR/i, AL: /ALLIEV/i, ES1: /ESORD/i, ES2: /ESORD/i }[catM[1]];
    return (band.test(t) ? 1 : 0) + ((catM[2] === 'F') === fem ? 1 : 0);
  };
  for (const g of (calendar || [])) {
    if (g.data !== date || !g.id) continue;
    const gBase = _ogNormBase(g.id.replace(/_\d{4}-\d{2}-\d{2}$/, '').replace(/^\d+(?:ED)?_/i, ''));
    if (!gBase) continue;
    if (gBase.startsWith(base) || base.startsWith(gBase)) {
      const len = Math.min(gBase.length, base.length), c = catOk(g);
      if (len > bestLen || (len === bestLen && c > bestCat)) { bestLen = len; best = g; bestCat = c; }
    }
  }
  if (best) return best;
  // Fallback per PAROLE (non più per prefisso letterale): a volte una parola
  // vera si inserisce IN MEZZO al nome ufficiale, non solo in coda — es.
  // calendario/foto "58 Coppa d'Oro Gran Premio D'ITALIA dei Direttori
  // Sportivi" vs gara_id nativo "58 Coppa d'Oro Gran Premio dei Direttori
  // Sportivi" (senza "D'Italia") — nessuna delle due stringhe è prefisso
  // dell'altra (divergono a metà), ma le parole dell'una sono comunque
  // TUTTE contenute nell'altra. Un vero sottoinsieme di parole (non una
  // percentuale di sovrapposizione) resta un confronto sicuro: richiede
  // comunque almeno 2 parole significative (tolto il rumore) in comune,
  // stessa data esatta già garantita sopra.
  const NOISE = new Set(['TROFEO','GRAN','PREMIO','COPPA','GP','CAMPIONATO','REGIONALE','PROVINCIALE','ITALIANO','NAZIONALE','MEMORIAL','CITTA',"CITTA'",'DI','D','A','E','IL','LO','LA','LE','GLI','UN','UNA','ED','MEM','TR','AM']);
  const wordSet = s => new Set(s.split('_').filter(w => w.length >= 2 && !NOISE.has(w)));
  const baseWords = wordSet(base);
  if (baseWords.size < 2) return null;
  let bestWord = null, bestWordLen = 0;
  for (const g of (calendar || [])) {
    if (g.data !== date || !g.id) continue;
    const gBase = _ogNormBase(g.id.replace(/_\d{4}-\d{2}-\d{2}$/, '').replace(/^\d+(?:ED)?_/i, ''));
    if (!gBase) continue;
    const gWords = wordSet(gBase);
    const [shorter, longer] = baseWords.size <= gWords.size ? [baseWords, gWords] : [gWords, baseWords];
    if (shorter.size >= 2 && [...shorter].every(w => longer.has(w)) && shorter.size > bestWordLen) {
      bestWordLen = shorter.size; bestWord = g;
    }
  }
  return bestWord;
}

app.get('/og/gara/:id', async (req, res) => {
  const id  = req.params.id;
  // Un utente vero (non un bot) che apre questo URL — tipicamente cliccando
  // l'anteprima di un link condiviso — deve arrivare subito alla pagina vera
  // del sito, non a questa versione "di servizio" pensata solo per i bot.
  if (!OG_BOT_RE.test(req.headers['user-agent'] || '')) {
    return res.redirect(302, `${SITE_URL}/gara/${encodeURIComponent(id)}`);
  }
  const [calRaw, resultsRaw] = await Promise.all([
    readDataJsonFromGH('calendar.json'),
    readDataJsonFromGH('results_raw.json'),
  ]);
  // Il calendario usa l'id SENZA suffisso categoria/genere (es. "..._2026-07-05"),
  // mentre il gara_id reale scrapato di solito ce l'ha ("..._2026-07-05_ELI_M");
  // condividendo dalla pagina di una gara già scrapata l'id nell'URL è quello
  // suffissato, che non troverebbe mai corrispondenza esatta nel calendario —
  // titolo/data/luogo restavano vuoti e si vedeva l'id grezzo come titolo.
  const dati = await _datiGara(id, calRaw, resultsRaw);
  const cal = dati.cal;
  const { results, title, desc } = await _buildGaraNarrative(id, cal, dati.resultsRaw, dati.calendar);
  // Inoltra la regolazione manuale foto (se presente in questo stesso URL,
  // vedi window.shareOnFacebook in app.js) all'URL dell'immagine — è questo
  // il campo che Facebook legge davvero per l'anteprima.
  const adjustQS = ['s', 'ox', 'oy']
    .filter(k => req.query[k] != null)
    .map(k => `&${k}=${encodeURIComponent(req.query[k])}`).join('');
  const img     = `${_garaOgImageUrl(id)}&r=${_ogResultsTag(results, await _ogPhotoSig(id))}${adjustQS}`;
  const redirect = `${SITE_URL}/gara/${encodeURIComponent(id)}`;
  // Canonical sulla pagina pulita reale (indicizzabile da quando esiste il
  // router URL puliti, vedi commento in ogHtml) invece che su questa stessa
  // pagina bot-only: senza, Google indicizzava/mostrava in ricerca l'URL
  // spoglio /og/gara/... al posto della vera app. MA quando l'utente ha
  // regolato a mano la foto (adjustQS presente), il canonical NON deve
  // "collassare" sulla versione base senza regolazione: Facebook usa
  // rel=canonical per capire quale sia "la vera pagina" e, puntando sempre
  // al bare /gara/:id, ignorava la regolazione riusando l'immagine già in
  // cache di quella versione base — segnalato dal vivo: "nonostante cambi
  // la posizione della foto... comunque me la mette come vuole lui".
  const qsForCanonical = ['s', 'ox', 'oy']
    .filter(k => req.query[k] != null)
    .map(k => `${k}=${encodeURIComponent(req.query[k])}`).join('&');
  const canonical = qsForCanonical ? `${redirect}?${qsForCanonical}` : redirect;
  // Tabella con TUTTA la classifica (non solo il podio) — contenuto reale e
  // indicizzabile, non solo meta tag: è la parte che rende questa pagina
  // utile a Google oltre che ai crawler social.
  const bodyHtml = results.length ? `<table>
    <thead><tr><th>Pos</th><th>Atleta</th><th>Team</th><th>Punti</th></tr></thead>
    <tbody>${results.map(r => `<tr>
      <td>${_ogHtmlEsc(r.posizione ?? '')}°</td>
      <td>${_ogHtmlEsc(r.cognome)} ${_ogHtmlEsc(r.nome)}</td>
      <td>${_ogHtmlEsc(r.team || '')}</td>
      <td>${_ogHtmlEsc(r.punti_effettivi ?? 0)}</td>
    </tr>`).join('')}</tbody>
  </table>` : '';
  res.setHeader('Content-Type','text/html');
  res.send(ogHtml({ title, desc, img, redirect, canonical, bodyHtml }));
});

// Testo pronto da incollare a mano nel post Facebook: Facebook non permette
// di precompilare il corpo del post via URL (solo il link, che genera lui
// stesso l'anteprima), quindi qui prepariamo lo stesso tipo di narrazione
// dinamica usata per i meta tag — l'admin lo copia e lo incolla nella
// finestra "Crea post" sopra alla grafica già generata.
// Credit del fotografo della foto che accompagna la condivisione — stessa
// priorità/alias usati da /api/og-image/gara/:id per scegliere la copertina,
// così il credit corrisponde SEMPRE alla foto che si vede nell'anteprima.
// Condividere una foto (specie di terzi, es. xpix.it) senza credit espone a
// contestazioni: qui viene sempre incluso quando disponibile.
// cal (opzionale, dalla stessa risoluzione di _findCalEntryForNativeGaraId
// usata da _generateGaraPhotoBuffer): quando il titolo ufficiale della gara
// è lungo o composto, l'id di calendario/quello con cui la foto è taggata
// può differire dal gara_id nativo ben oltre un semplice prefisso — vedi i
// commenti su _findCalEntryForNativeGaraId. Senza cal.id come alias in più
// qui, il credit restava vuoto/sbagliato nel testo del post anche quando la
// card immagine (già corretta) mostrava la foto giusta — segnalato dal vivo
// ("58 Coppa d'Oro Gran Premio D'Italia dei Direttori Sportivi").
async function _photoCreditFor(garaId, cal) {
  const uploadedIds = [garaId, ...(cal?.id && cal.id !== garaId ? [cal.id] : [])];
  for (const uid of uploadedIds) {
    const uploaded = await queries.getApprovedRacePhotos(uid).catch(() => []);
    if (uploaded && uploaded.length && uploaded[0].photographer) return uploaded[0].photographer;
  }
  const aliases = [garaId, garaId.replace(/^\d+_/, ''), garaId.replace(/_[A-Z0-9]+_[MF]$/, ''), ...(cal?.id ? [cal.id] : [])];
  const [xpix, ic] = await Promise.all([readXpixPhotos(), readICPhotos()]);
  for (const alias of aliases) if (xpix[alias]) return 'xpix.it';
  for (const alias of aliases) if (ic[alias]) return 'ciclismo.info';
  return null;
}

// Testo lungo "in stile Gazzetta" generato da Claude (titolo a effetto,
// racconto della corsa con km/media/distacchi, podio, hashtag) — molto più
// ricco della narrazione a template sopra, che resta come fallback se
// l'AI non è configurata o fallisce. Persistito su Postgres (tabella
// gara_narratives, vedi sotto _generateAndStoreGaraNarrative) invece che in
// una cache in memoria: sopravvive ai redeploy ed è la stessa copia usata
// anche dalla pagina gara pubblica, non generata due volte separatamente.

// Le correzioni manuali (pannello admin: posizione/genere/categoria di un
// singolo risultato, campi di una gara, gare escluse) vivono in Supabase e
// NON sono nel JSON statico results_raw.json scrapato dalla FCI — il
// frontend le applica sempre (vedi applyRisultatoCorrections/
// applyGaraCorrections in app.js) prima di calcolare classifiche o
// conteggi vittorie/podi. Qui replichiamo la stessa cosa lato server:
// senza, un risultato corretto a mano (es. una vittoria assegnata dopo un
// reclamo) restava invisibile al testo generato, facendo sballare il
// conteggio "vittorie stagionali" mostrato all'utente.
let _corrCacheTs = 0, _corrCache = null;
const _CORR_TTL = 5 * 60 * 1000;
async function _getResultCorrections() {
  if (_corrCache && (Date.now() - _corrCacheTs) < _CORR_TTL) return _corrCache;
  const [garaRes, risRes, excRes] = await Promise.all([
    supabase.from('gara_overrides').select('gara_id, field, new_value').in('field', GARA_EDITABLE_FIELDS),
    supabase.from('risultato_overrides').select('risultato_key, field, new_value').in('field', RISULTATO_EDITABLE_FIELDS),
    supabase.from('gara_overrides').select('gara_id').eq('field', 'excluded').eq('new_value', 'true'),
  ]);
  const garaCorrections = {};
  for (const r of (garaRes.data || [])) { (garaCorrections[r.gara_id] ||= {})[r.field] = r.new_value; }
  const risultatoCorrections = {};
  for (const r of (risRes.data || [])) { (risultatoCorrections[r.risultato_key] ||= {})[r.field] = r.new_value; }
  const excludedIds = new Set((excRes.data || []).map(r => r.gara_id));
  _corrCache = { garaCorrections, risultatoCorrections, excludedIds };
  _corrCacheTs = Date.now();
  return _corrCache;
}
const _CORR_FIELD_ALIASES = { nome: ['nome_gara', 'gara'], cat: ['categoria', 'cat'] };
function _applyCorrectionsToRow(row, fields) {
  for (const [field, value] of Object.entries(fields)) {
    const targets = _CORR_FIELD_ALIASES[field] || [field];
    for (const t of targets) if (t in row) row[t] = value;
  }
}
// Ritorna una COPIA corretta/filtrata di resultsRaw — mai muta l'array
// originale, che è condiviso e cachato 30min da readDataJsonFromGH tra
// tutte le richieste (mutarlo corromperebbe silenziosamente altri endpoint).
function _applyResultCorrections(resultsRaw, corr) {
  const out = [];
  for (const r0 of (resultsRaw || [])) {
    if (corr.excludedIds.has(r0.gara_id)) continue;
    const r = { ...r0 };
    const gc = corr.garaCorrections[r.gara_id];
    if (gc) _applyCorrectionsToRow(r, gc);
    const rc = corr.risultatoCorrections[`${r.atleta_id}|${r.data}`];
    if (rc) _applyCorrectionsToRow(r, rc);
    out.push(r);
  }
  return out;
}

// Risultati inseriti a mano da un admin (tabella Postgres manual_results —
// es. Campionati Italiani a Squadre Cronometro o gare non coperte dallo
// scraper FCI) NON sono nel JSON statico results_raw.json e vivevano finora
// solo nel merge lato frontend (_mergeManualIntoRaw in app.js): un atleta
// con una vittoria inserita così risultava sistematicamente sottostimato
// di quella vittoria nel testo AI. Stessa identica logica di merge/dedupe
// (per gara_id+posizione) replicata qui lato server.
async function _mergeManualResultsIntoRaw(resultsRaw) {
  if (_isCx(resultsRaw)) return resultsRaw;           // nel ciclocross non si mescolano le gare inserite a mano su strada
  try {
    const manualRows = await queries.getAllManualResults();
    if (!manualRows || !manualRows.length) return resultsRaw;
    const realKeys = new Set((resultsRaw || []).filter(r => r.atleta_id && r.data).map(r => `${r.atleta_id}|${r.data}`));
    const active = manualRows.filter(r => !(r.atleta_id && r.data && realKeys.has(`${r.atleta_id}|${r.data}`)));
    if (!active.length) return resultsRaw;
    const byKey = new Set(active.map(r => `${r.gara_id}|${r.posizione}`));
    const merged = (resultsRaw || []).filter(r => !byKey.has(`${r.gara_id}|${r.posizione}`));
    for (const r of active) {
      merged.push({
        gara_id: r.gara_id, nome_gara: r.nome_gara || '', data: r.data || '',
        categoria: r.categoria || '', genere: r.genere || '', tipo: r.tipo || 'regionale',
        moltiplicatore: r.moltiplicatore || 1,
        campionato_regionale: !!r.campionato_regionale, campionato_italiano: !!r.campionato_italiano,
        regione: r.regione || '', posizione: r.posizione, cognome: r.cognome, nome: r.nome || '',
        atleta_id: r.atleta_id, team: r.team || '', team_id: r.team_id || '',
        tempo: r.tempo || '', km: r.km || '', media: r.media || '',
        punti_base: r.punti_base || 0, punti_effettivi: r.punti_effettivi || 0,
      });
    }
    return merged;
  } catch (e) {
    console.warn('[gara-share-text] manual results merge error:', e.message);
    return resultsRaw;
  }
}

async function _buildGaraAiCaption(id, cal, resultsRawIn, calendar) {
  const ai = getAnthropic();
  if (!ai) return null;
  const corr = await _getResultCorrections().catch(() => ({ garaCorrections: {}, risultatoCorrections: {}, excludedIds: new Set() }));
  let resultsRaw = _applyResultCorrections(resultsRawIn, corr);
  resultsRaw = await _mergeManualResultsIntoRaw(resultsRaw);
  // Stesso fallback (PCS + gara_id nativo diverso per titoli "combinati") di
  // _buildGaraNarrative — vedi _resolveGaraResults per il contesto completo:
  // senza questo, il testo AI per una gara solo-PCS o dal titolo combinato
  // restava sempre null, e la richiesta ripiombava ogni volta sul fallback
  // a template invece di generare/salvare un vero racconto.
  let results = await _resolveGaraResults(id, cal, resultsRaw, calendar);
  if (!results.length) return null;
  const winner = results[0];
  const raceName = cal?.nome || id.replace(/_\d{4}-\d{2}-\d{2}.*$/, '').replace(/_/g, ' ');
  const raceDate = winner?.data || cal?.data || '';
  const date = raceDate ? new Date(raceDate).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const luogo = cal?.luogo || cal?.regione || winner?.regione || '';

  const podio = results.slice(0, 5).map(r => ({
    posizione: r.posizione,
    nome: (r.cognome || r.nome) ? `${r.cognome || ''} ${r.nome || ''}`.trim() : (r.team || ''),
    team: r.team || '',
    distacco: r.posizione === 1 ? null : (r.tempo || null),
  }));

  // Conteggio ufficiale vittorie/podi stagionali (stessa fonte usata dalla
  // narrazione a template, _ogSeasonTally) — include QUESTA gara. Passato
  // esplicito a Claude perché altrimenti tende a contare solo le gare che
  // gli passiamo come esempio (poche, per non sovraccaricare il prompt) e
  // sottostima vistosamente il totale reale (es. "prima vittoria" per un
  // atleta che ne ha già 11 in stagione).
  // TUTTI i risultati stagionali del vincitore (non un campione curato):
  // Claude deve poterli leggere e contare da sé, non fidarsi solo di un
  // riassunto — con un campione ridotto capitava di sottostimare il totale
  // vittorie/podi reale. Il conteggio ufficiale sotto (stagione_vincitore)
  // resta comunque incluso come riferimento definitivo, calcolato dagli
  // stessi dati corretti.
  let stagione_vincitore = null;
  let tutti_i_risultati_stagione_vincitore = [];
  if (winner?.atleta_id) {
    const tally = await _ogSeasonTally(resultsRaw || [], winner.atleta_id, winner.genere, raceDate);
    stagione_vincitore = { vittorie_totali_stagione_QUESTA_INCLUSA: tally.wins, podi_totali_stagione_QUESTO_INCLUSO: tally.podiums };
    const nativeRows = (resultsRaw || [])
      .filter(r => r.atleta_id === winner.atleta_id && (r.data || '') <= raceDate)
      .map(r => ({ data: r.data || '', posizione: Number(r.posizione) || null, gara: r.nome_gara || r.gara_id, questa_gara: r.gara_id === id }));
    // _ogSeasonTally somma ai risultati italiani (sopra) anche le gare
    // PCS/estere (UCI, club esteri, ecc.) — senza includerle anche QUI,
    // l'elenco dettagliato dato a Claude per "contare da sé" restava
    // strutturalmente più corto del totale ufficiale (che le include), e
    // Claude si trovava davanti un'incongruenza reale — non un errore suo —
    // scrivendone a volte un disclaimer nel post invece di limitarsi al
    // numero ufficiale. Stessa fonte, stesso filtro anti-doppione "(NAT)"
    // di _ogSeasonTally, così i due conteggi ora combaciano DAVVERO invece
    // di doversi fidare alla cieca di un totale che l'elenco non giustifica.
    let extraRows = [];
    try {
      const season = _isCx(resultsRaw) ? 0 : Number(String(raceDate || '').slice(0, 4));
      if (season) {
        const { data: pcsRows } = await supabase.from('pcs_results')
          .select('data, posizione, gara_name, country, pcs_race_slug')
          .eq('atleta_id', winner.atleta_id).eq('season', season).lte('data', raceDate);
        extraRows = _pcsSoloStrada(pcsRows)
          .filter(r => !(r.gara_name || '').includes('(NAT)'))
          .map(r => ({ data: r.data || '', posizione: Number(r.posizione) || null, gara: r.gara_name || '', questa_gara: false }));
      }
    } catch { /* PCS opzionale, non bloccare */ }
    // "esito": etichetta esatta della posizione, cosi' l'AI non la deve interpretare (13° non e' "top ten")
    const esitoDi = pos => !pos ? 'senza classifica' : pos === 1 ? 'vittoria' : pos <= 3 ? `podio (${pos}° posto)` : pos <= 5 ? `top 5 (${pos}° posto)` : pos <= 10 ? `top 10 (${pos}° posto)` : `${pos}° posto (fuori dalla top 10)`;
    tutti_i_risultati_stagione_vincitore = [...nativeRows, ...extraRows]
      .sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : 0))
      .map(r => ({ ...r, esito: esitoDi(r.posizione) }));
  }
  // Bug reale: le righe PCS-fallback (vedi _pcsResultsFallback) non hanno un
  // vero team_id (non lo forniamo, solo il nome squadra) e lo lasciano ''
  // per TUTTE — un confronto diretto "r.team_id === winner.team_id" risultava
  // sempre vero ('' === '') per QUALSIASI corridore a podio, facendo credere
  // a Claude una tripletta di squadra inventata anche con team diversissimi
  // (segnalato dal vivo con screenshot: Zanini/XDS Astana e Pizzi/Technipes
  // spacciati per compagni di Dati/Team Ukyo). Con team_id assente confronta
  // per nome squadra (unico dato disponibile), mai per stringa vuota.
  const compagni_di_squadra_a_podio = winner
    ? results.filter(r => r !== winner && r.posizione > 1 && r.posizione <= 3 &&
        (winner.team_id ? r.team_id === winner.team_id : !!(winner.team && r.team && r.team === winner.team)))
        .map(r => `${r.posizione}° ${r.cognome} ${r.nome}`)
    : [];

  // Stesso conteggio ufficiale, ma per i risultati "a squadre" del team del
  // vincitore (podi/vittorie ottenuti dai propri corridori in stagione,
  // stessa fonte del profilo team) — utile per un accenno al buon momento
  // del club, non solo dell'atleta.
  let stagione_team_del_vincitore = null;
  if (winner?.team_id) {
    const teamWins = (resultsRaw || []).filter(r => r.team_id === winner.team_id && r.genere === winner.genere && (r.data || '') <= raceDate && Number(r.posizione) === 1).length;
    const teamPodiums = (resultsRaw || []).filter(r => r.team_id === winner.team_id && r.genere === winner.genere && (r.data || '') <= raceDate && Number(r.posizione) >= 1 && Number(r.posizione) <= 3).length;
    stagione_team_del_vincitore = { vittorie_totali_stagione_squadra_QUESTA_INCLUSA: teamWins, podi_totali_stagione_squadra_QUESTO_INCLUSO: teamPodiums };
  }

  const garaCx = _isCx(results);
  const disciplina_parallela = await _parallelaPodio(results);

  const dataForPrompt = {
    disciplina: garaCx ? 'ciclocross' : 'strada',
    gara: raceName,
    data: date,
    luogo,
    categoria: winner?.categoria || '',
    genere: winner?.genere || '',
    km_percorsi: winner?.km || null,
    media_kmh: winner?.media || null,
    podio,
    team_del_vincitore: winner?.team || '',
    compagni_di_squadra_a_podio,
    stagione_vincitore,
    tutti_i_risultati_stagione_vincitore,
    stagione_team_del_vincitore,
    disciplina_parallela,
  };

  try {
    const msg = await ai.messages.create({
      model: 'claude-sonnet-5',
      // SDK Anthropic installato (0.26.1) è precedente all'introduzione dei
      // blocchi "thinking" nella risposta — claude-sonnet-5 ragiona SEMPRE
      // in automatico anche senza chiederlo (a differenza dei modelli
      // precedenti), e un SDK così vecchio non sa deserializzare quel tipo
      // di blocco: la chiamata falliva prima ancora di restituire una
      // risposta, silenziosamente (catch a monte), per OGNI generazione AI
      // del sito da quando il model id è stato aggiornato. Disattivarlo
      // esplicitamente (supportato su questo modello) evita il problema
      // senza dover aggiornare l'SDK in produzione.
      thinking: { type: 'disabled' },
      max_tokens: 1200,
      messages: [{
        role: 'user',
        content: `Sei il social media manager di un sito italiano di statistiche di ciclismo amatoriale (italiacyclingstats.com). Scrivi un post per Facebook/Instagram in italiano su questo risultato di ${garaCx ? 'ciclocross' : 'ciclismo su strada'}, con lo stile entusiasta e narrativo tipico della Gazzetta dello Sport.

Struttura richiesta:
1. Un titolo ad effetto con emoji (una riga, maiuscolo o quasi, tipo titolo di giornale sportivo).
2. Uno o due paragrafi che raccontano la corsa: cita km percorsi e media km/h se presenti, i distacchi dei primi classificati se presenti, e se più corridori dello stesso team sono a podio celebra la doppietta/tripletta di squadra.
3. Una riga vuota, poi "📊 Il Podio" seguito da un elenco puntato (emoji numeriche 1️⃣2️⃣3️⃣ ecc.) di posizione, nome, team e distacco.
4. Una riga vuota, poi 8-10 hashtag pertinenti (nomi propri, nome gara senza spazi, #CiclismoDilettanti, #ItaliaCyclingStats ecc.).

Regole importanti sui dati stagionali del vincitore (LEGGI CON ATTENZIONE, è la causa più comune di errore): "tutti_i_risultati_stagione_vincitore" è l'elenco COMPLETO di ogni risultato ottenuto dal vincitore in stagione fino ad oggi compreso (non un campione ridotto) — {data, posizione, gara, questa_gara}. Prima di scrivere qualunque numero di vittorie/podi, CONTA TU STESSO quante righe hanno posizione=1 (vittorie) e quante hanno posizione tra 1 e 3 (podi) in quell'elenco: il totale deve corrispondere esattamente al campo "stagione_vincitore" (vittorie_totali_stagione_QUESTA_INCLUSA / podi_totali_stagione_QUESTO_INCLUSO), che è il conteggio ufficiale di riferimento — se non corrispondono, fidati di "stagione_vincitore". NON limitarti a guardare solo le ultime 3-4 righe dell'elenco: scorrilo tutto. Se il conteggio è 1, è davvero la prima vittoria stagionale — non scrivere mai "prima vittoria" se è maggiore di 1. Per dare colore al racconto puoi citare 1-2 gare specifiche (nome/posizione) prese da "tutti_i_risultati_stagione_vincitore", ma il numero totale citato nel testo deve sempre essere quello ufficiale.

Stesso principio per "stagione_team_del_vincitore": se utile, puoi accennare al buon momento stagionale del team (es. "Nª vittoria stagionale per il team" o "N° podio stagionale"), usando SOLO quei numeri ufficiali, senza inventare classifiche o piazzamenti del team non forniti. Non è obbligatorio menzionarlo se non aggiunge nulla al racconto.

Regola sui piazzamenti citati (OBBLIGATORIA): quando nel testo nomini un risultato precedente del vincitore, usa ESATTAMENTE il campo "esito" di quella riga. Scrivi "top ten", "top 10", "top five" o "podio" SOLO se l'"esito" dice proprio così; un 13° posto resta "13° posto" (o non lo citi), mai "top ten". Non arrotondare mai una posizione per farla sembrare migliore e non citare un risultato che non e' nell'elenco.

Regola sulla disciplina parallela (OBBLIGATORIA se "disciplina_parallela" non è vuota): questa gara è di ${garaCx ? 'ciclocross' : 'strada'}; l'elenco riassume la stagione ${garaCx ? 'su strada' : 'di ciclocross'} dei primi tre. Dedica una o due frasi a quella del vincitore (se è presente) e, se aggiunge valore, a quella di un altro atleta sul podio, dicendo sempre chiaramente di quale disciplina e stagione si tratta. Vittorie e podi delle due discipline NON si sommano mai: "stagione_vincitore" vale solo per ${garaCx ? 'il ciclocross' : 'la strada'}. Usa solo i numeri e le gare forniti; del sito registriamo solo i primi 10 di ogni gara, quindi non parlare di gare disputate. Se l'elenco è vuoto non nominare l'altra disciplina.
${garaCx ? 'Gara di ciclocross: la stagione è quella invernale in corso (scrivi "stagione di ciclocross"), niente km, media o volate se non presenti nei dati; usa anche l\'hashtag #Ciclocross.\n' : ''}
Altre regole: NON inventare dettagli non forniti nei dati (niente percorso, meteo, tattiche, aneddoti inventati). Se non ci sono distacchi non menzionarli. Se "compagni_di_squadra_a_podio" è vuoto non parlare di doppiette di squadra. Scrivi in italiano corretto e scorrevole, senza markdown (no **, no #titoli).

IMPORTANTE sul formato della risposta: rispondi SOLO con il post finale pronto da pubblicare, a partire dalla prima riga con il titolo — nient'altro. Se noti incongruenze nei dati (es. "tutti_i_risultati_stagione_vincitore" incompleto rispetto a "stagione_vincitore", squadre diverse tra compagni di podio, ecc.), risolvile SEMPRE in silenzio secondo le regole sopra (fidati dei conteggi ufficiali, cita solo ciò che è confermato dai dati) — non scrivere mai una premessa, una nota, un avviso o un commento sulla qualità/coerenza dei dati prima o dopo il post: chi legge deve vedere solo il post, non il tuo ragionamento. Il codice che elabora questa risposta si aspetta che la RIGA 1 sia il titolo del post: qualunque testo aggiuntivo prima del titolo rompe la pagina.

Dati della gara (JSON):
${JSON.stringify(dataForPrompt, null, 2)}`
      }]
    });
    // claude-sonnet-5 pensa in automatico (thinking adattivo sempre attivo,
    // anche senza chiederlo): content[0] può essere un blocco "thinking"
    // invece del testo — con claude-sonnet-4-6 (pensiero disattivato di
    // default) content[0] era sempre il testo, ma dopo il cambio modello
    // .text su un blocco thinking è undefined e .trim() lancia, la
    // generazione falliva silenziosamente (catch sotto) per OGNI gara.
    const textBlock = msg.content.find(b => b.type === 'text');
    if (!textBlock) return null;
    const text = textBlock.text.trim();
    // Il link del sito va inserito subito dopo il titolo (prima riga), non
    // lasciato scrivere a Claude: così chi legge il post lo vede sempre,
    // nella stessa posizione, indipendentemente da come il modello formatta
    // il resto — un'istruzione nel prompt rischierebbe di finire persa in
    // fondo al testo o omessa. Link generico al sito (non alla gara
    // specifica): l'obiettivo è portare traffico al sito in generale.
    const lines = text.split('\n');
    lines.splice(1, 0, '', SITE_URL);
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  } catch (e) {
    console.warn('[gara-share-text] Claude error:', e.message);
    return null;
  }
}

// Riga "Campione Regionale" per la gara (assegnato a mano da un admin sulla
// pagina gara, vedi /api/admin/regional-champions): aggiunta in coda al
// racconto pubblico e al testo social, così il titolo viene sottolineato
// anche nel commento della gara oltre che in tabella e sul profilo.
async function _regionalChampionLineFor(garaId) {
  try {
    const { data } = await supabase.from('regional_champion_titles')
      .select('atleta_nome, anno, disciplina, regione, fascia').eq('gara_id', garaId);
    if (!data || !data.length) return null;
    return data.map(t => {
      const prova = t.disciplina && t.disciplina !== 'STRADA' ? ` (${t.disciplina.toLowerCase()})` : '';
      const fascia = t.fascia === 'UNDER23' ? ' Under 23' : t.fascia === 'ELITE' ? ' Elite' : '';
      return `🥇 Campione Regionale${fascia}${t.regione ? ' ' + t.regione : ''} ${t.anno}${prova}: ${t.atleta_nome || 'atleta'}`;
    }).join('\n');
  } catch { return null; }
}

// ── Testo social della classifica: analisi dello stato della stagione e dei possibili ribaltoni ──
// I numeri li calcola il server (deterministici); Claude li racconta soltanto, senza poter inventare o ricalcolare.
// @@classfacts-begin
// Categoria del calendario (testo libero: "Esordienti 1° anno", "Donne Allieve", "Elite e Under 23"...) -> codice classifica (ELI_M, AL_F...)
function _calCatMatches(catText, catCode) {
  const t = String(catText || '').toLowerCase();
  const [cat, g] = String(catCode || '').split('_');
  const mixed = /m\/f|promiscua|multicat/.test(t);
  const donne = /donn|femmin|allieve/.test(t);
  if (!mixed && (g === 'F') !== donne) return false;
  const y1 = /1\D{0,3}\s*anno/.test(t), y2 = /2\D{0,3}\s*anno/.test(t);
  switch (cat) {
    case 'ELI': return /elite|under ?23|u23|classe 1|world ?tour|proseries/.test(t);
    case 'JUN': return /junior/.test(t);
    case 'AL':  return /allievi|allieve|\ball\b/.test(t);
    case 'ES1': return /esordienti/.test(t) && (y1 || !y2);
    case 'ES2': return /esordienti/.test(t) && (y2 || !y1);
    default: return false;
  }
}
function _classAnalysisFacts({ id, rows, resultsRaw, calendar, today, ctx, cxStagione }) {
  const [catCode, regionSlug, month] = String(id).split('__');
  const region = regionSlug ? regionSlug.replace(/_/g, ' ') : '';
  const diRegione = x => !region || stradaLib.normalizeRegion(x.regione) === stradaLib.normalizeRegion(region);
  const inCat = (resultsRaw || []).filter(r => r.data && r.data <= today && _codiceRiga(r) === catCode
    && diRegione(r)
    && (!month || r.data.split('-')[1] === month));
  const played = new Set(inCat.map(r => r.gara_id));
  const lastDate = inCat.reduce((m, r) => (r.data > m ? r.data : m), '');
  const future = (calendar || []).filter(g => g.data && g.data > today
    && diRegione(g)
    && (!month || g.data.split('-')[1] === month)
    && (cxStagione ? !/\bmaster\b|\bamatori\b|\bstage\b|relay/i.test(g.nome) : _calCatMatches(g.categoria, catCode))).sort((a, b) => a.data.localeCompare(b.data));   // nel ciclocross si corre per tutte le categorie nella stessa gara
  const R = future.length;
  // una vittoria vale sempre 15 punti x moltiplicatore della gara (verificato su tutte le gare 2026): e il massimo che una gara puo dare
  // nel ciclocross ci sono piu gare lo stesso giorno in regioni diverse: un atleta ne corre una sola, conta la piu pesante
  const perGiorno = {};
  if (cxStagione) future.forEach(g => { perGiorno[g.data] = Math.max(perGiorno[g.data] || 0, 15 * (Number(g.moltiplicatore) || 1)); });
  const palio = cxStagione ? Object.values(perGiorno).reduce((t, v) => t + v, 0) : future.reduce((t, g) => t + 15 * (Number(g.moltiplicatore) || 1), 0);
  const ago30 = new Date(Date.parse(today) - 30 * 86400000).toISOString().slice(0, 10);
  const lead = rows[0].punti;
  const rowsOf = id => inCat.filter(x => x.atleta_id === id);
  const garaName = x => String(x.nome_gara || x.gara_id || '').replace(/_\d{4}-\d{2}-\d{2}.*$/, '').replace(/_/g, ' ');
  const titolo = x => x.campionato_italiano ? 'campionato italiano' : x.campionato_regionale ? 'campionato regionale' : null;
  const longestWinStreak = list => {
    let best = 0, cur = 0;
    [...list].sort((p, q) => (p.data || '').localeCompare(q.data || '')).forEach(x => { cur = x.posizione === 1 ? cur + 1 : 0; if (cur > best) best = cur; });
    return best;
  };
  // andamento della stagione: chi era primo dopo ogni giornata di gare
  const byDate = new Map();
  inCat.forEach(x => { (byDate.get(x.data) || byDate.set(x.data, []).get(x.data)).push(x); });
  const pts = new Map(); let leaderId = null, leaderSince = null, changes = 0;
  [...byDate.keys()].sort().forEach(d => {
    byDate.get(d).forEach(x => pts.set(x.atleta_id, (pts.get(x.atleta_id) || 0) + (x.punti_effettivi || 0)));
    let top = leaderId, topP = leaderId ? pts.get(leaderId) || 0 : -1;
    pts.forEach((v, k) => { if (v > topP) { top = k; topP = v; } });
    if (top !== leaderId) { if (leaderId) changes++; leaderId = top; leaderSince = d; }
  });
  const atleti = rows.slice(0, 8).map((r, i) => {
    const mine = inCat.filter(x => x.atleta_id === r.atleta_id);
    const dist = Math.round((lead - r.punti) * 100) / 100;
    const prev = i > 0 ? rows[i - 1].punti : null;
    const wins = mine.filter(x => x.posizione === 1).sort((p, q) => (q.punti_effettivi || 0) - (p.punti_effettivi || 0) || (q.data || '').localeCompare(p.data || ''));
    const vitt = mine.filter(x => x.posizione === 1).sort((p, q) => (p.data || '').localeCompare(q.data || ''));
    const perMese = {}; vitt.forEach(x => { const m = String(x.data || '').slice(0, 7); perMese[m] = (perMese[m] || 0) + 1; });
    const ult = [...mine].sort((p, q) => (q.data || '').localeCompare(p.data || ''))[0];
    const big = i < 5 ? {
      prima_vittoria_della_stagione: vitt[0] ? { gara: garaName(vitt[0]), data: vitt[0].data } : null,
      ultima_vittoria_della_stagione: vitt.length ? { gara: garaName(vitt[vitt.length - 1]), data: vitt[vitt.length - 1].data } : null,
      vittorie_mese_per_mese: perMese,
      secondi_posti: mine.filter(x => x.posizione === 2).length, terzi_posti: mine.filter(x => x.posizione === 3).length,
      ultimo_risultato_registrato: ult ? { gara: garaName(ult), data: ult.data, posizione: ult.posizione } : null,
      vittorie_piu_importanti: wins.slice(0, 3).map(x => ({ gara: garaName(x), data: x.data, punti: x.punti_effettivi, livello: x.tipo, titolo: titolo(x) })),
      titoli_vinti: wins.filter(titolo).map(x => `${titolo(x)}: ${garaName(x)}`),
      podi_in_campionati: mine.filter(x => x.posizione >= 2 && x.posizione <= 3 && titolo(x)).map(x => `${x.posizione}° al ${titolo(x)}: ${garaName(x)}`),
      serie_massima_di_vittorie_consecutive: longestWinStreak(mine),
    } : {};
    return {
      posizione: i + 1, nome: `${r.nome} ${r.cognome}`.trim(), team: r.team || '', punti: r.punti,
      punti_di_ritardo_dal_primo: i === 0 ? 0 : dist,
      punti_di_ritardo_dal_precedente: i === 0 ? null : Math.round((prev - r.punti) * 100) / 100,
      vittorie: mine.filter(x => x.posizione === 1).length,
      podi: mine.filter(x => x.posizione >= 1 && x.posizione <= 3).length,
      piazzamenti_a_punti_registrati: new Set(mine.map(x => x.gara_id)).size,
      ...big,
      punti_ultimi_30_giorni: Math.round(mine.filter(x => x.data >= ago30).reduce((a, x) => a + (x.punti_effettivi || 0), 0) * 100) / 100,
      ...(i > 0 && R > 0 ? { puo_ancora_superare_il_primo: dist < palio } : {}),
    };
  });
  const yr = cxStagione ? Number(cxStagione.slice(0, 4)) + (month && Number(month) < 7 ? 1 : 0) : Number(ctx && ctx.anno) || Number(today.slice(0, 4));
  const fineMese = month ? new Date(Date.UTC(yr, parseInt(month, 10), 0)).toISOString().slice(0, 10) : null;
  const stato = month ? (today > fineMese ? 'mese_concluso' : 'mese_in_corso') : R === 0 ? 'conclusa' : R <= 3 ? 'ultime_gare' : played.size < 4 ? 'inizio' : 'in_corso';
  return {
    disciplina: cxStagione ? 'ciclocross' : 'strada', categoria: _CLASS_CAT_LABELS[catCode] || catCode, regione: region || null, mese: month ? _CLASS_MONTHS[parseInt(month, 10)] : null,
    oggi: today, stato_stagione: stato,
    contesto_del_post: {
      cosa_mostra_la_grafica: `${ctx && ctx.vista === 'team' ? 'classifica a squadre' : 'classifica atleti'} ${ctx && ctx.ordinamento === 'vittorie' ? 'ordinata per NUMERO DI VITTORIE (nelle righe, "punti" e il numero di vittorie)' : 'ordinata per punti'}`,
      periodo: month ? `SOLO il mese di ${_CLASS_MONTHS[parseInt(month, 10)]} ${yr}: contano soltanto i risultati di quel mese, non e la classifica generale della stagione` : `intera stagione ${cxStagione ? 'di ciclocross ' + cxStagione : yr} (classifica generale)`,
      territorio: region ? `solo le gare in ${region}` : 'tutta Italia',
      righe_nella_grafica: rows.length,
    },
    gare_con_risultati_registrati_nel_sito: played.size, gare_rimanenti_in_calendario: R,
    ultima_gara_disputata: lastDate || null,
    prossime_gare: future.slice(0, 3).map(g => ({ nome: g.nome, data: g.data, luogo: g.luogo || g.regione || '', tipo: g.tipo, moltiplicatore: g.moltiplicatore })),
    ultima_gara_in_calendario: future.length ? future[future.length - 1].data : null,
    punti_massimi_ancora_in_palio: palio,
    andamento_stagione: leaderId && leaderId === rows[0].atleta_id ? { cambi_di_leader_in_stagione: changes, primo_ininterrottamente_dal: leaderSince } : { cambi_di_leader_in_stagione: changes },
    primo_posto_matematicamente_assegnato: R === 0 || !atleti.some(x => x.puo_ancora_superare_il_primo),
    atleti,
  };
}
// @@classfacts-end
const _classTextCache = new Map();
app.post('/api/admin/classifica-share-text/:id', requireAdmin, async (req, res) => {
  try {
    const ai = getAnthropic();
    if (!ai) return res.json({ text: null, reason: 'ai_non_configurata' });
    const str = (v, n) => String(v == null ? '' : v).slice(0, n);
    const rows = (Array.isArray(req.body?.rows) ? req.body.rows : []).slice(0, 10)
      .map(r => ({ atleta_id: str(r.atleta_id, 120), cognome: str(r.cognome, 60), nome: str(r.nome, 60), team: str(r.team, 80), punti: Number(r.punti) || 0 }))
      .filter(r => r.cognome);
    if (!rows.length) return res.status(400).json({ error: 'nessuna riga' });
    const id = req.params.id, regen = req.query.regen === '1';
    const c0 = req.body?.contesto || {};
    const ctx = { vista: c0.vista === 'team' ? 'team' : 'atleti', ordinamento: c0.ordinamento === 'vittorie' ? 'vittorie' : 'punti', anno: Number(c0.anno) || null };
    const key = id + '|' + ctx.vista + '|' + ctx.ordinamento + '|' + rows.map(r => `${r.atleta_id}:${r.punti}`).join(',');
    const hit = _classTextCache.get(key);
    if (hit && !regen && Date.now() - hit.at < 6 * 3600e3) return res.json({ text: hit.text, cached: true });
    const { cxKey } = _classIdParti(id);
    const cx = cxKey ? await _cxStagioneClassifica(cxKey) : null;
    if (cxKey && !cx) return res.json({ text: null, reason: 'ciclocross_non_disponibile' });
    const { rows: resultsRaw, calendar } = cx || await _stradaStagioneClassifica();
    const today0 = new Date().toISOString().slice(0, 10);
    let facts;
    if (ctx.vista === 'team') {
      // classifica a squadre: le righe sono squadre, non atleti (niente duelli tra atleti)
      const { catCode, regionSlug, month } = _classIdParti(id);
      facts = {
        disciplina: cx ? 'ciclocross' : 'strada', categoria: _CLASS_CAT_LABELS[catCode] || catCode, oggi: today0,
        contesto_del_post: {
          cosa_mostra_la_grafica: `classifica a squadre ${ctx.ordinamento === 'vittorie' ? 'ordinata per NUMERO DI VITTORIE (accanto ai nomi c\'e il numero di vittorie)' : 'ordinata per punti'}`,
          periodo: month ? `SOLO il mese di ${_CLASS_MONTHS[parseInt(month, 10)]}: contano soltanto i risultati di quel mese` : `intera stagione ${cx ? 'di ciclocross ' + cx.stagione : Number(today0.slice(0, 4))} (classifica generale)`,
          territorio: regionSlug ? `solo le gare in ${regionSlug.replace(/_/g, ' ')}` : 'tutta Italia', righe_nella_grafica: rows.length,
        },
        squadre: rows.map((r, i) => ({ posizione: i + 1, squadra: `${r.nome} ${r.cognome}`.trim(), valore: r.punti, dettaglio: r.team || '' })),
        nota: 'del sito registriamo solo i primi 10 di ogni gara; non scrivere gare disputate dalle squadre',
      };
    } else {
      facts = _classAnalysisFacts({ id, rows, resultsRaw, calendar, today: today0, ctx, cxStagione: cx?.stagione });
    }
    const msg = await ai.messages.create({
      model: 'claude-sonnet-5',
      thinking: { type: 'disabled' },
      max_tokens: 1300,
      messages: [{ role: 'user', content: `Sei il cronista di italiacyclingstats.com, sito italiano di statistiche del ciclismo giovanile e dilettanti. Scrivi in italiano il testo di un post Facebook/Instagram che accompagna la grafica della classifica descritta nei dati. Deve far venire voglia di leggere: racconta una storia vera, con ritmo ed emozione, ma ogni numero e ogni fatto deve venire dai dati.

Stile: giornalismo sportivo vivo e umano, frasi brevi e frasi più lunghe alternate, qualche immagine efficace (mai ridondante), rispetto per ragazzi e ragazze che gareggiano. Si può usare qualche emoji sportiva nel testo (non troppe). Niente cliché vuoti ("saldamente", "momento di forma eccellente", "da sottolineare", "si fa notare", "segno di"), niente esclamazioni a raffica, niente gergo tecnico. Non ripetere due volte la stessa informazione.

DISCIPLINA (campo "disciplina"): se e "ciclocross" il post parla SOLO di ciclocross: scrivi "ciclocross" nel titolo, nomina la stagione come nei dati (es. 2026/27) e usa #Ciclocross tra gli hashtag; non parlare mai di strada.

CONTESTO DEL POST (campo "contesto_del_post", leggilo prima di scrivere): la grafica puo mostrare periodi e filtri diversi, e il testo deve raccontare QUELLO e non altro. Se il periodo e un MESE: la classifica conta solo i punti presi in quel mese, quindi racconta il mese (chi ha vinto di piu, chi ha guadagnato di piu, le gare del mese), non la stagione: non dire che "chiude la stagione" e non confrontare con la classifica generale se non e nei dati; se lo stato e "mese_in_corso" di' che mancano ancora gare, se e "mese_concluso" chiudi sul mese. Se c'e un territorio (regione), e una classifica regionale: nominala nel titolo e nel racconto. Se la grafica e ordinata per vittorie, il valore accanto ai nomi e il numero di vittorie e non i punti. Se e a squadre, le righe sono squadre. Se il periodo e l'intera stagione ed lo stato e "conclusa", e il racconto di fine stagione.

Struttura:
1. Titolo (una riga, con emoji): "🏆" + una frase breve e concreta che dica la cosa più importante, con la categoria (e regione/mese se presenti). Esempio di taglio: "🏆 ESORDIENTI DONNE: KUCHYNSKAYA CHIUDE DAVANTI". Niente slogan generici.
2. Paragrafo 1 – la protagonista/il protagonista: chi comanda, con quanti punti e quale vantaggio. Racconta COME ci è arrivato usando i dati: vittorie e podi (mai "su N gare"), la serie di vittorie consecutive se almeno 3, e soprattutto le vittorie più importanti ("vittorie_piu_importanti": nomina gara, data e punti della più pesante; se in "titoli_vinti" c'è un campionato, mettilo in primo piano). Se "andamento_stagione" dice da quando è primo ininterrottamente o quanti cambi di leader ci sono stati, usalo per dare il senso della stagione.
3. Paragrafo 2 – la seconda/il secondo: chi e, come e arrivata/o fin li (vittorie, podi, il successo piu importante con gara e data, la serie, un titolo se c'e), quanti punti di ritardo dal primo ("punti_di_ritardo_dal_primo": e una differenza, non un punteggio) e che stagione ha fatto (dove e quando ha vinto: "vittorie_mese_per_mese", "prima_vittoria_della_stagione"). Racconta una persona, non solo numeri.
4. Paragrafo 3 – la terza/il terzo: stessa cosa, con il tratto che lo distingue (per esempio tanti podi senza vittorie, una serie, la vittoria piu pesante, quanto e vicino al secondo). NIENTE confronti testa a testa tra gli atleti: ogni protagonista si racconta per quello che ha fatto lui.
5. Paragrafo 4 – la stagione (massimo 2 frasi), in base a "stato_stagione":
   - "conclusa": nessuna gara rimasta in calendario, classifica definitiva: una frase di chiusura, senza ripetere il vincitore già detto.
   - "mese_concluso": il mese e finito: una frase di chiusura sul mese (mai sulla stagione). "mese_in_corso": il mese non e finito, di' quante gare restano nel mese.
   - altrimenti: quante gare restano ("gare_rimanenti_in_calendario"), la prossima con data e luogo, quanti punti al massimo restano in palio ("punti_massimi_ancora_in_palio"; una vittoria vale 15 punti per il moltiplicatore della gara). Se "primo_posto_matematicamente_assegnato" è true di' che il primo posto non può più cambiare; altrimenti nomina chi può ancora superare il primo ("puo_ancora_superare_il_primo": true) e cosa gli servirebbe.
6. Una riga vuota, poi "📊 La classifica" e l'elenco: 🥇🥈🥉 per i primi tre poi 4. 5. 6. ... nel formato "Nome Cognome – Team – 375 pt". Se il "team" è chiaramente una nazionale o un paese (es. Italia, Brasile) omettilo dalla riga.
7. Una riga vuota e 5-6 hashtag pertinenti (#ItaliaCyclingStats, #CiclismoGiovanile, nome del vincitore, ecc.).

LIMITI DEI DATI (leggili bene): del sito registriamo SOLO i primi 10 di ogni gara. Quindi i numeri che contano i risultati di un atleta ('risultati_registrati', 'piazzamenti_a_punti_registrati') NON sono le gare che ha corso: potrebbe averne corse molte di piu, e magari senza entrare nei primi 10. Non scrivere MAI 'N gare disputate', 'in N gare', 'su N gare' e non fare rapporti tra vittorie e gare; di' invece 'N vittorie e M podi'. Il punteggio di un atleta e ESCLUSIVAMENTE il campo 'punti' (lo stesso della classifica che chiude il post): i campi 'punti_di_ritardo_*' sono differenze tra due atleti, non punteggi, e non vanno mai presentati come punti di qualcuno.

Regole ferree: usa SOLO i dati forniti; non inventare gare, nomi di avversari, risultati, emozioni attribuite alle persone ("era commossa", "ha stretto i denti") né numeri; non fare calcoli diversi da quelli già nei dati; ignora i campi null o vuoti; se un dato è poco significativo (es. serie di 1-2 vittorie) non citarlo. Scrivi i nomi in forma normale (Nome Cognome, non tutto maiuscolo). I paragrafi insieme tra 1000 e 1500 caratteri. Rispondi SOLO con il post, a partire dal titolo.

Dati (JSON):
${JSON.stringify(facts, null, 2)}` }],
    });
    const block = msg.content.find(b => b.type === 'text');
    if (!block) return res.json({ text: null, reason: 'nessun_testo' });
    const lines = block.text.trim().split('\n');
    lines.splice(1, 0, '', SITE_URL);
    const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    _classTextCache.set(key, { text, at: Date.now() });
    if (_classTextCache.size > 200) _classTextCache.delete(_classTextCache.keys().next().value);
    res.json({ text, ai: true });
  } catch (e) { console.warn('[classifica-share-text]', e.message); res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/gara-share-text/:id', requireAdmin, async (req, res) => {
  try {
    const id = req.params.id;
    // forceRegen (bottone "Rigenera") forza anche dati freschi: vedi
    // commento su readDataJsonFromGH — senza "fresh" qui, rigenerare subito
    // dopo che lo scraper pubblica avrebbe comunque riletto risultati vecchi
    // fino a 30 minuti dalla cache, vanificando il bottone.
    const forceRegen = req.query.regen === '1';
    const { cal, resultsRaw, calendar } = await _fetchCalAndResultsFor(id, { fresh: forceRegen });

    // Stessa tabella persistita usata dalla pagina gara pubblica (vedi
    // _generateAndStoreGaraNarrative) — un'unica generazione serve sia il
    // testo copiabile per i social sia il racconto sulla pagina, invece di
    // due cache separate che pagavano due volte la stessa chiamata Claude.
    const stored = forceRegen ? null : await queries.getGaraNarrative(id).catch(() => null);
    let aiText = stored?.text || null;
    if (!aiText) {
      aiText = await _generateAndStoreGaraNarrative(id, { fresh: forceRegen }).catch(() => null);
    }
    const champLine = await _regionalChampionLineFor(id);
    if (aiText) {
      const credit = await _photoCreditFor(id, cal).catch(() => null);
      let text = champLine ? `${aiText}\n\n${champLine}` : aiText;
      if (credit) text += `\n\n📷 Foto: ${credit}`;
      return res.json({ text, ai: true });
    }

    // Fallback: narrazione deterministica a template, senza chiamata AI
    // (Claude non configurato, o la generazione è fallita).
    const { raceName, date, luogo, top3, podiumLines } = await _buildGaraNarrative(id, cal, resultsRaw, calendar);
    const credit = await _photoCreditFor(id, cal).catch(() => null);
    const lines = [
      raceName.toUpperCase(),
      '',
      SITE_URL,
      [date, luogo].filter(Boolean).join(' · '),
      '',
      top3,
      '',
      podiumLines.join(' '),
      champLine ? '' : undefined,
      champLine || undefined,
      credit ? '' : undefined,
      credit ? `📷 Foto: ${credit}` : undefined,
    ].filter(l => l !== undefined && l !== null);
    res.json({ text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), ai: false });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Il testo AI (_buildGaraAiCaption) è pensato per un post social: titolo,
// link al sito, racconto, podio, hashtag. Sulla pagina gara pubblica il link
// al sito è ridondante (siamo già lì) e gli hashtag stonano in un paragrafo
// di prosa — qui si tolgono entrambi, tenendo titolo/racconto/podio intatti.
function _stripSocialExtrasForPage(text) {
  const lines = (text || '').split('\n').filter(l => {
    const t = l.trim();
    if (t === SITE_URL) return false;
    if (/^#\S*(\s+#\S*)*$/.test(t)) return false; // riga di soli hashtag
    return true;
  });
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function _fetchCalAndResultsFor(id, { fresh = false } = {}) {
  const [calRaw, resultsRaw] = await Promise.all([
    readDataJsonFromGH('calendar.json', { fresh }),
    readDataJsonFromGH('results_raw.json', { fresh }),
  ]);
  return _datiGara(id, calRaw, resultsRaw);
}

// Genera (Claude) e persiste (tabella gara_narratives) il racconto di una
// gara — condiviso da: generazione lazy al primo visitatore della pagina
// gara, sweep periodico (vedi _sweepGaraNarratives), backfill storico, e il
// bottone admin "Rigenera" nella modale di condivisione social.
async function _generateAndStoreGaraNarrative(id, { fresh = false } = {}) {
  const { cal, resultsRaw, calendar } = await _fetchCalAndResultsFor(id, { fresh });
  const text = await _buildGaraAiCaption(id, cal, resultsRaw, calendar);
  if (text) await queries.upsertGaraNarrative(id, text);
  return text;
}

// Fire-and-forget: non blocca la richiesta che l'ha innescata (chi visita la
// pagina per primo vede il vecchio testo a template, chi la ricarica poco
// dopo trova già il racconto AI pronto). Guard in memoria per evitare
// generazioni duplicate in parallelo sulla stessa gara.
const _narrativeGenInFlight = new Set();
function _scheduleGaraNarrativeGeneration(id) {
  if (_narrativeGenInFlight.has(id)) return;
  _narrativeGenInFlight.add(id);
  _generateAndStoreGaraNarrative(id)
    .catch(e => console.warn('[gara-narrative] generazione fallita:', id, e.message))
    .finally(() => _narrativeGenInFlight.delete(id));
}

// Ricontrolla periodicamente le gare recenti: i risultati possono ancora
// cambiare nei giorni subito dopo la corsa (correzioni FCI, risultati PCS
// esteri che arrivano in ritardo — vedi _mergeManualResultsIntoRaw), quindi
// un racconto generato subito dopo la gara può restare indietro. Richiamata
// da /api/cron/tick con un throttle proprio; genera/rigenera in un batch
// piccolo per giro per non bruciare in un colpo solo il budget Claude.
const GARA_NARRATIVE_RECENT_WINDOW_DAYS = 14;
const GARA_NARRATIVE_REFRESH_MS = 12 * 60 * 60 * 1000;
async function _sweepGaraNarratives() {
  try {
    const resultsRaw = await readDataJsonFromGH('results_raw.json');
    if (!resultsRaw) return;
    const today = new Date().toISOString().slice(0, 10);
    const cutoffRecent = new Date(Date.now() - GARA_NARRATIVE_RECENT_WINDOW_DAYS * 86400000).toISOString().slice(0, 10);
    const dateByGara = new Map();
    for (const r of resultsRaw) {
      if (!r.gara_id || !r.data || r.data > today) continue;
      if (!dateByGara.has(r.gara_id)) dateByGara.set(r.gara_id, r.data);
    }
    const cx = await _cxDati().catch(() => null);
    const cxIds = new Set();
    for (const r of (cx?.rows || [])) if (r.data >= cutoffRecent && r.data <= today && !dateByGara.has(r.gara_id)) { dateByGara.set(r.gara_id, r.data); cxIds.add(r.gara_id); }
    const existing = await queries.getAllGaraNarrativeIds().catch(() => []);
    const existingMap = new Map(existing.map(r => [r.gara_id, r.generated_at]));
    const missing = [], staleRecent = [];
    for (const [gid, date] of dateByGara) {
      const gen = existingMap.get(gid);
      if (!gen) { missing.push(gid); continue; }
      if (!cxIds.has(gid) && date >= cutoffRecent && (Date.now() - new Date(gen).getTime()) > GARA_NARRATIVE_REFRESH_MS) {
        staleRecent.push(gid);
      }
    }
    missing.sort((a, b) => dateByGara.get(b).localeCompare(dateByGara.get(a)));   // prima le gare piu' recenti
    const batch = [...missing, ...staleRecent].slice(0, 5);
    for (const gid of batch) {
      _scheduleGaraNarrativeGeneration(gid);
      await new Promise(r => setTimeout(r, 1500));
    }
    if (batch.length) console.log(`[gara-narrative] sweep: ${missing.length} mancanti, ${staleRecent.length} recenti da rinfrescare — avviate ${batch.length}`);
  } catch (e) { console.warn('[gara-narrative] sweep error:', e.message); }
}

// Rigenerazione forzata (admin) — usata dal backfill storico e disponibile
// per correggere a mano una gara specifica dopo una correzione risultati.
app.post('/api/admin/gara-narrative/:id/regenerate', requireAdmin, async (req, res) => {
  try {
    const text = await _generateAndStoreGaraNarrative(req.params.id);
    if (!text) return res.status(503).json({ error: 'Generazione non disponibile (AI non configurata o nessun risultato per questa gara)' });
    res.json({ ok: true, text });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Racconto AI (o, in sua assenza temporanea, la vecchia narrazione a
// template) mostrato sulla pagina della gara stessa, tra foto e classifica,
// visibile a tutti — non solo all'admin che copia il testo per i social.
app.get('/api/gara-narrative/:id', async (req, res) => {
  try {
    const id = req.params.id;
    // Credito fotografo: presente da sempre nel testo copiabile per i social
    // (/api/admin/gara-share-text) ma MAI su questa pagina pubblica — chi
    // legge il racconto sul sito non vedeva mai chi aveva scattato la foto,
    // segnalato dal vivo ("non mette il tag di chi ha messo la foto... lo
    // mette solo nella condivisione social"). cal serve solo per questo,
    // quindi va recuperato anche quando il racconto è già in cache.
    const { cal, resultsRaw, calendar } = await _fetchCalAndResultsFor(id);
    const credit = await _photoCreditFor(id, cal).catch(() => null);
    const stored = await queries.getGaraNarrative(id).catch(() => null);
    const champLine = await _regionalChampionLineFor(id);
    if (stored?.text) {
      let text = _stripSocialExtrasForPage(stored.text);
      if (champLine) text += `\n\n${champLine}`;
      if (credit) text += `\n\n📷 Foto: ${credit}`;
      return res.json({ text, ai: true });
    }
    // Nessun racconto AI ancora pronto per questa gara: la genera in
    // background per la prossima visita, intanto risponde subito con la
    // vecchia narrazione a template così la pagina non resta mai vuota.
    _scheduleGaraNarrativeGeneration(id);
    const { top3, podiumLines } = await _buildGaraNarrative(id, cal, resultsRaw, calendar);
    let text = [top3, podiumLines.join(' ')].filter(Boolean).join('\n\n');
    if (champLine) text += `\n\n${champLine}`;
    if (credit) text += `\n\n📷 Foto: ${credit}`;
    res.json({ text, top3, podiumText: podiumLines.join(' '), ai: false });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Anteprima Facebook/social per un video o una diretta condivisi dalla pagina
// Media (vedi window._mediaShareUrl in app.js) — stesso pattern di
// /og/gara/:id: un bot (Facebook/WhatsApp/ecc., niente JS) legge i meta tag
// con la copertina YouTube reale; un utente vero viene rediretto subito alla
// pagina Media pulita, che apre automaticamente il player giusto (vedi
// route() in app.js) — mai su youtube.com.
async function _findVideoByYtId(ytIdWanted) {
  const videos = await readDataJsonFromGH('videos.json') || {};
  for (const [garaId, arr] of Object.entries(videos)) {
    for (const v of (arr || [])) {
      const m = (v.url || '').match(/(?:v=|youtu\.be\/|embed\/)([a-zA-Z0-9_-]{11})/);
      if (m && m[1] === ytIdWanted) return { garaId, video: v };
    }
  }
  return null;
}
app.get('/og/media-live/:vid', async (req, res) => {
  const vid = req.params.vid;
  const redirect = `${SITE_URL}/media/live/${encodeURIComponent(vid)}`;
  if (!OG_BOT_RE.test(req.headers['user-agent'] || '')) return res.redirect(302, redirect);
  const hit = await _findVideoByYtId(vid);
  const title = hit?.video?.title || 'Diretta';
  const img   = `https://img.youtube.com/vi/${encodeURIComponent(vid)}/hqdefault.jpg`;
  res.send(ogHtml({
    title: `🔴 ${title}`,
    desc: 'Guarda la diretta su Italia Cycling Stats',
    img, redirect, canonical: redirect,
  }));
});
app.get('/og/media-video/:vid', async (req, res) => {
  const vid = req.params.vid;
  const redirect = `${SITE_URL}/media/video/${encodeURIComponent(vid)}`;
  if (!OG_BOT_RE.test(req.headers['user-agent'] || '')) return res.redirect(302, redirect);
  const hit = await _findVideoByYtId(vid);
  const title = hit?.video?.title || 'Video';
  const img   = `https://img.youtube.com/vi/${encodeURIComponent(vid)}/hqdefault.jpg`;
  res.send(ogHtml({
    title,
    desc: 'Guarda il video su Italia Cycling Stats',
    img, redirect, canonical: redirect,
  }));
});

// Condivisione di un profilo Media (creator o fotografo) — l'immagine è la
// cover del profilo, che per i canali YouTube importati in blocco È
// l'immagine profilo/logo del canale (salvata al momento dell'import).
app.get('/og/media/:id', async (req, res) => {
  const id = req.params.id;
  const redirect = `${SITE_URL}/media/${encodeURIComponent(id)}`;
  if (!OG_BOT_RE.test(req.headers['user-agent'] || '')) return res.redirect(302, redirect);
  const profile = await queries.getMediaProfileById(id).catch(() => null);
  if (!profile) return res.send(ogHtml({ title: 'Media', desc: 'Italia Cycling Stats', redirect, canonical: redirect }));
  const img = profile.cover_url ? (/^https?:\/\//.test(profile.cover_url) ? profile.cover_url : `${SITE_URL}${profile.cover_url}`) : null;
  res.send(ogHtml({
    title: profile.display_name || 'Media',
    desc: `Foto e video di ${profile.display_name || 'questo creator'} su Italia Cycling Stats`,
    img, redirect, canonical: redirect,
  }));
});

app.get('/og/atleta/:id', async (req, res) => {
  const id       = req.params.id;
  if (!OG_BOT_RE.test(req.headers['user-agent'] || '')) {
    return res.redirect(302, `${SITE_URL}/atleta/${encodeURIComponent(id)}`);
  }
  const [athletes, resultsRaw] = await Promise.all([
    readDataJsonFromGH('athletes.json'),
    readDataJsonFromGH('results_raw.json'),
  ]);
  const ath      = (athletes || {})[id] || {};
  const title    = `${ath.cognome||''} ${ath.nome||''}`.trim() || id;
  const cat      = _OG_CAT_MAP[ath.categoria] || ath.categoria || '';
  const parts    = [cat, ath.team_attuale].filter(Boolean);
  const puntiStagione = (await _numeriStagione('atleta', id))?.punti || ath.punti_totali;
  if (puntiStagione) parts.push(`${puntiStagione} pt`);
  if (ath.vittorie)     parts.push(`${ath.vittorie} vitt.`);
  const desc     = parts.join(' · ') || 'Ciclista — Italia Cycling Stats';
  const img      = `${API_BASE_URL}/api/og-image/atleta/${encodeURIComponent(id)}?v=${OG_IMG_VERSION}`;
  const redirect = `${SITE_URL}/atleta/${encodeURIComponent(id)}`;
  const canonical = redirect;
  // Ultimi risultati dell'atleta — contenuto reale per l'indicizzazione,
  // stesso pattern di filtro per atleta_id già usato altrove nel file.
  const recent = (resultsRaw || [])
    .filter(r => r.atleta_id === id)
    .sort((a, b) => (b.data || '').localeCompare(a.data || ''))
    .slice(0, 20);
  const bodyHtml = recent.length ? `<table>
    <thead><tr><th>Data</th><th>Gara</th><th>Pos</th><th>Punti</th></tr></thead>
    <tbody>${recent.map(r => `<tr>
      <td>${_ogHtmlEsc(r.data || '')}</td>
      <td>${_ogHtmlEsc(r.nome_gara || '')}</td>
      <td>${_ogHtmlEsc(r.posizione ?? '')}°</td>
      <td>${_ogHtmlEsc(r.punti_effettivi ?? 0)}</td>
    </tr>`).join('')}</tbody>
  </table>` : '';
  res.setHeader('Content-Type','text/html');
  res.send(ogHtml({ title, desc, img, redirect, canonical, bodyHtml }));
});

app.get('/og/team/:id', async (req, res) => {
  const id    = req.params.id;
  if (!OG_BOT_RE.test(req.headers['user-agent'] || '')) {
    return res.redirect(302, `${SITE_URL}/team/${encodeURIComponent(id)}`);
  }
  const [teams, athletes] = await Promise.all([
    readDataJsonFromGH('teams.json'),
    readDataJsonFromGH('athletes.json'),
  ]);
  const team  = (teams || {})[id] || {};
  const title = team.nome || id.replace(/_/g,' ');
  const roster = Object.values(athletes || {}).filter(a => a.team_id === id)
    .sort((a, b) => (b.punti_totali || 0) - (a.punti_totali || 0));
  const desc  = roster.length ? `${roster.length} corridori — Italia Cycling Stats` : 'Team — Italia Cycling Stats';
  const img   = `${API_BASE_URL}/api/og-image/team/${encodeURIComponent(id)}?v=${OG_IMG_VERSION}`;
  const redirect = `${SITE_URL}/team/${encodeURIComponent(id)}`;
  const canonical = redirect;
  // Elenco nominale del roster — contenuto reale al posto del solo conteggio.
  const bodyHtml = roster.length ? `<table>
    <thead><tr><th>Atleta</th><th>Categoria</th><th>Punti</th></tr></thead>
    <tbody>${roster.map(a => `<tr>
      <td>${_ogHtmlEsc(a.cognome || '')} ${_ogHtmlEsc(a.nome || '')}</td>
      <td>${_ogHtmlEsc(_OG_CAT_MAP[a.categoria] || a.categoria || '')}</td>
      <td>${_ogHtmlEsc(a.punti_totali ?? 0)}</td>
    </tr>`).join('')}</tbody>
  </table>` : '';
  res.setHeader('Content-Type','text/html');
  res.send(ogHtml({ title, desc, img, redirect, canonical, bodyHtml }));
});

const _CLASS_CAT_LABELS = { ELI_M:'Elite', ELI_F:'Elite Donne', JUN_M:'Juniores', JUN_F:'Juniores Donne',
  AL_M:'Allievi', AL_F:'Allieve', ES1_M:'Esordienti 1°', ES2_M:'Esordienti 2°',
  ES1_F:'Esordienti 1° Donne', ES2_F:'Esordienti 2° Donne' };
const _CLASS_MONTHS = ['','Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre'];

// Stesso codice categoria usato ovunque nel resto dell'app (getRankingFileCode
// lato client), versione minima lato server: dal suffisso del gara_id, con
// fallback su categoria se già in formato codice. Niente ATHLETE_GENDER_FIXES
// qui (lista di correzioni curate manualmente, non critica per un aggregato).
function _rankingCodeFromRow(r) {
  const m = (r.gara_id || '').match(/_(ELI|JUN|AL|ES1|ES2)_(M|F)$/i);
  if (m) return `${m[1].toUpperCase()}_${m[2].toUpperCase()}`;
  if (r.categoria && /^[A-Z0-9]+_[MF]$/.test(r.categoria)) return r.categoria;
  return null;
}

// Classifica in cui conta una riga: la strada la porta gia calcolata (strada.js, gare promiscue comprese), il ciclocross ce l'ha nel gara_id
const _codiceRiga = r => r.codice !== undefined ? r.codice : _rankingCodeFromRow(r);

// Ricostruisce una classifica (top 10) dai filtri codificati nell'id
// condiviso: "CATCODE__REGIONE_SLUG__MESE" (regione/mese opzionali, vuoti se
// nazionale/tutto l'anno). Nessun dato salvato lato server: si aggrega al volo
// con gli stessi risultati e le stesse regole della pagina Classifica (strada.js).
// opts.view: 'atleti' (default) o 'team' — aggrega per team_id invece che per
// atleta_id. opts.sort: 'punti' (default) o 'vittorie' — ordina/valorizza per
// numero di primi posti invece che per punteggio (r.score riflette sempre
// la metrica scelta, r.punti/r.wins restano entrambi disponibili).
async function _computeClassRanking(rawId, opts = {}) {
  const view = opts.view === 'team' ? 'team' : 'atleti';
  const sort = opts.sort === 'vittorie' ? 'vittorie' : 'punti';
  const { catCode, regionSlug, month, cxKey } = _classIdParti(rawId);
  const cx = cxKey ? await _cxStagioneClassifica(cxKey) : null;
  const dati = cxKey ? { rows: cx?.rows || [] } : await _stradaStagioneClassifica();
  const region = regionSlug ? regionSlug.replace(/_/g, ' ') : '';
  const ranking = stradaLib.classifica(dati.rows, { codice: catCode, regione: region, mese: month, view, sort, squadre: dati.squadre, codiceDi: _codiceRiga }).slice(0, 10);
  const catLabelText = (cxKey ? 'Ciclocross ' : '') + (_CLASS_CAT_LABELS[catCode] || catCode.replace(/_/g, ' '));
  const scopeLabel = region ? `Classifica ${region}` : 'Classifica Nazionale';
  const monthLabel = [month ? _CLASS_MONTHS[parseInt(month, 10)] : '', cx ? cx.stagione : ''].filter(Boolean).join(' ');
  return { cx, catCode, region, month, view, sort, catLabelText, scopeLabel, monthLabel, ranking };
}

app.get('/og/class/:id', async (req, res) => {
  if (!OG_BOT_RE.test(req.headers['user-agent'] || '')) {
    return res.redirect(302, `${SITE_URL}/classifica/${encodeURIComponent(req.params.id)}`);
  }
  const { catLabelText, scopeLabel, monthLabel, ranking } = await _computeClassRanking(req.params.id);
  const title = `Classifica ${catLabelText}`;
  const top3  = ranking.slice(0, 3).map(r => `${r.pos}° ${r.cognome} ${r.nome}`).join(' · ');
  const desc  = [scopeLabel, monthLabel, top3].filter(Boolean).join(' — ');
  const img   = `${API_BASE_URL}/api/og-image/class/${encodeURIComponent(req.params.id)}?v=${OG_IMG_VERSION}`;
  const redirect  = `${SITE_URL}/classifica/${encodeURIComponent(req.params.id)}`;
  const canonical = redirect;
  // Top 10 completa (ranking già la calcola per intero) invece dei soli primi 3.
  const bodyHtml = ranking.length ? `<table>
    <thead><tr><th>Pos</th><th>Atleta</th><th>Team</th><th>Punti</th></tr></thead>
    <tbody>${ranking.map(r => `<tr>
      <td>${_ogHtmlEsc(r.pos)}°</td>
      <td>${_ogHtmlEsc(r.cognome)} ${_ogHtmlEsc(r.nome)}</td>
      <td>${_ogHtmlEsc(r.team || '')}</td>
      <td>${_ogHtmlEsc(r.punti ?? 0)}</td>
    </tr>`).join('')}</tbody>
  </table>` : '';
  res.setHeader('Content-Type','text/html');
  res.send(ogHtml({ title, desc, img, redirect, canonical, bodyHtml }));
});

// Variante di /og/class/:id che rispecchia l'URL pulito reale della pagina
// classifica (#/classifica/:cat/:view/:sort — vedi _syncRankUrl lato client):
// nome della route allineato al prefisso "classifica" apposta, così la
// regola Cloudflare che rimanda i bot dal link pulito può limitarsi a
// anteporre "/og" al path invece di doverlo riscrivere. Copre sia la vista
// Team sia l'ordinamento per Vittorie, che /og/class/:id da solo non
// gestiva affatto (sempre e solo atleti/punti).
app.get('/og/classifica/:id/:view?/:sort?', async (req, res) => {
  const view = req.params.view === 'team' ? 'team' : 'atleti';
  const sort = req.params.sort === 'vittorie' ? 'vittorie' : 'punti';
  if (!OG_BOT_RE.test(req.headers['user-agent'] || '')) {
    const tail = [view !== 'atleti' ? view : null, sort !== 'punti' ? sort : null].filter(Boolean);
    return res.redirect(302, `${SITE_URL}/classifica/${encodeURIComponent(req.params.id)}${tail.length ? '/' + tail.join('/') : ''}`);
  }
  const { catLabelText, scopeLabel, monthLabel, ranking } = await _computeClassRanking(req.params.id, { view, sort });
  const scoreLabel = sort === 'vittorie' ? 'Vittorie' : 'Punti';
  const title = `Classifica ${view === 'team' ? 'Team ' : ''}${catLabelText}${sort === 'vittorie' ? ' — Vittorie' : ''}`;
  const top3  = ranking.slice(0, 3).map(r => `${r.pos}° ${view === 'team' ? r.team : `${r.cognome} ${r.nome}`}`).join(' · ');
  const desc  = [scopeLabel, monthLabel, top3].filter(Boolean).join(' — ');
  const img   = `${API_BASE_URL}/api/og-image/classifica/${encodeURIComponent(req.params.id)}/${view}/${sort}?v=${OG_IMG_VERSION}`;
  const tail = [view !== 'atleti' ? view : null, sort !== 'punti' ? sort : null].filter(Boolean);
  const redirect  = `${SITE_URL}/classifica/${encodeURIComponent(req.params.id)}${tail.length ? '/' + tail.join('/') : ''}`;
  const canonical = redirect;
  const bodyHtml = ranking.length ? `<table>
    <thead><tr><th>Pos</th><th>${view === 'team' ? 'Team' : 'Atleta'}</th>${view === 'team' ? '' : '<th>Team</th>'}<th>${_ogHtmlEsc(scoreLabel)}</th></tr></thead>
    <tbody>${ranking.map(r => `<tr>
      <td>${_ogHtmlEsc(r.pos)}°</td>
      <td>${view === 'team' ? _ogHtmlEsc(r.team || '') : `${_ogHtmlEsc(r.cognome)} ${_ogHtmlEsc(r.nome)}`}</td>
      ${view === 'team' ? '' : `<td>${_ogHtmlEsc(r.team || '')}</td>`}
      <td>${_ogHtmlEsc(r.score ?? 0)}</td>
    </tr>`).join('')}</tbody>
  </table>` : '';
  res.setHeader('Content-Type','text/html');
  res.send(ogHtml({ title, desc, img, redirect, canonical, bodyHtml }));
});

app.get('/api/og-image/classifica/:id/:view/:sort', async (req, res) => {
  try {
    const view = req.params.view === 'team' ? 'team' : 'atleti';
    const sort = req.params.sort === 'vittorie' ? 'vittorie' : 'punti';
    const cacheKey = `classifica_${req.params.id}_${view}_${sort}`;
    const buf = await _ogGenerateDeduped(cacheKey, async () => {
      const { catLabelText, region, monthLabel, ranking } = await _computeClassRanking(req.params.id, { view, sort });
      if (!ranking.length) return null;
      const svg = buildClassCardSvg({
        catLabel: catLabelText, region, month: monthLabel, rows: ranking, view,
        scoreLabel: sort === 'vittorie' ? 'VITTORIE' : 'PUNTI',
        scoreSuffix: sort === 'vittorie' ? 'V' : 'pt',
      });
      return await renderOgPng(svg);
    });
    if (!buf) return res.redirect('/assets/og-default.png');
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=1800');
    res.send(buf);
  } catch (e) { res.redirect('/assets/og-default.png'); }
});

// ── Auth routes ───────────────────────────────────────────────────────────────

// ── Limiti anti-abuso su login / registrazione / recupero password ───────────
// In memoria (si azzerano al riavvio). Il limite per email protegge dai
// tentativi sulla stessa password anche se l'IP cambia o viene falsificato
// (l'IP si legge da X-Forwarded-For, che un client può manipolare).
const _authHits = new Map(); // chiave → { n, scade }
function _authHitOk(chiave, max, finestraMs) {
  const ora = Date.now();
  const e = _authHits.get(chiave);
  if (!e || e.scade <= ora) { _authHits.set(chiave, { n: 1, scade: ora + finestraMs }); return true; }
  e.n++;
  return e.n <= max;
}
setInterval(() => { const ora = Date.now(); for (const [k, e] of _authHits) if (e.scade <= ora) _authHits.delete(k); }, 10 * 60 * 1000).unref();
function _clientIp(req) {
  const x = req.headers['x-forwarded-for'];
  return (x ? String(x).split(',')[0].trim() : (req.ip || '')) || 'sconosciuto';
}
const _MIN = 60 * 1000, _ORA = 60 * _MIN;
// regole: [per, max, finestra]
const _AUTH_LIMITI = {
  login:    [['ip', 60, 15 * _MIN], ['email', 10, 15 * _MIN]],
  register: [['ip', 10, _ORA]],
  forgot:   [['ip', 20, _ORA], ['email', 5, _ORA]],
  reset:    [['ip', 20, _ORA]],
  google:   [['ip', 60, 15 * _MIN]],
  verifica: [['ip', 30, _ORA]],
};

// ── Verifica dell'email ─────────────────────────────────────────────────────
// Token monouso in kv_store come il reset password; si consuma solo con il POST
// (aprire il link, anche da un'anteprima automatica, non lo esaurisce).
const EMAIL_VERIFICA_MS = 48 * _ORA;
async function _inviaVerificaEmail(user) {
  if (!supabase || !user?.id || !user.email) return false;
  const token = require('crypto').randomBytes(32).toString('hex');
  const { error } = await supabase.from('kv_store').upsert({
    key: `emailverify_${token}`,
    value: { user_id: user.id, email: user.email, expiresAt: Date.now() + EMAIL_VERIFICA_MS },
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
  const url = `${SITE_URL}/verifica-email?token=${token}`;
  sendEmail({
    to: user.email,
    subject: 'Conferma la tua email — Italia Cycling Stats',
    html: `<p>Benvenuto su Italia Cycling Stats.</p>
<p>Per confermare che questo indirizzo è tuo apri il link qui sotto:</p>
<p><a href="${url}" style="display:inline-block;padding:12px 22px;background:#e0135c;color:#fff;text-decoration:none;border-radius:8px;font-weight:600">Conferma email</a></p>
<p>Il link scade tra 48 ore. Se non ti sei iscritto tu, ignora questa email.</p>`,
    text: `Conferma la tua email: ${url} (scade tra 48 ore; ignora se non ti sei iscritto tu)`,
  }).catch(e => console.warn('[verifica-email] invio fallito:', e.message));
  return true;
}
// Legge e cancella in un colpo solo: due richieste uguali non possono usarlo entrambe.
async function _consumaToken(key) {
  const { data, error } = await supabase.from('kv_store').delete().eq('key', key).select('value');
  if (error) throw error;
  const v = data && data[0] && data[0].value;
  if (!v || Date.now() > v.expiresAt) return null;
  return v;
}
// Dopo un recupero dell'account i link di reset chiesti prima non devono più funzionare.
async function _annullaResetPassword(userId) {
  if (!supabase) return;
  const { error } = await supabase.from('kv_store').delete().like('key', 'pwreset_%').eq('value->>user_id', String(userId));
  if (error) console.warn('[reset] annullamento link:', error.message);
}
function authLimit(nome) {
  return (req, res, next) => {
    const ip = _clientIp(req);
    const email = String((req.body && req.body.email) || '').trim().toLowerCase().slice(0, 200);
    for (const [per, max, win] of _AUTH_LIMITI[nome]) {
      const valore = per === 'ip' ? ip : email;
      if (!valore) continue;
      if (!_authHitOk(`${nome}|${per}|${valore}`, max, win)) {
        return res.status(429).json({ error: 'Troppi tentativi: riprova più tardi.' });
      }
    }
    next();
  };
}

app.post('/api/auth/register', authLimit('register'), async (req, res) => {
  try {
    const { email, password, role, display_name } = req.body;
    const ALLOWED_ROLES = ['atleta', 'team', 'genitore', 'parente', 'appassionato', 'media'];
    if (!email || !password) return res.status(400).json({ error: 'Email e password obbligatorie' });
    if (password.length < 6)  return res.status(400).json({ error: 'Password minimo 6 caratteri' });
    if (!ALLOWED_ROLES.includes(role)) return res.status(400).json({ error: 'Tipo utente non valido' });

    const existing = await queries.getUserByEmail(email);
    if (existing) return res.status(409).json({ error: 'Email già registrata' });

    const hash = bcrypt.hashSync(password, 10);
    const user = await queries.createUser({
      email:        email.trim().toLowerCase(),
      password:     hash,
      role,
      display_name: display_name?.trim() || email.split('@')[0],
      email_verificata: false,
    });
    const verifica_inviata = await _inviaVerificaEmail(user).catch((e) => { console.warn('[verifica-email]', e.message); return false; });
    _avvisaNuovoIscritto(user, 'email');
    res.status(201).json({ token: makeToken(user), user, verifica_inviata });
  } catch (e) {
    res.status(500).json({ error: 'Errore durante la registrazione' });
  }
});

app.post('/api/auth/login', authLimit('login'), async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email e password obbligatorie' });

    const user = await queries.getUserByEmail(email.trim());
    if (!user) return res.status(401).json({ error: 'Credenziali non valide' });
    if (!user.password) return res.status(401).json({ error: 'Questo account usa l\'accesso con Google. Usa il pulsante "Accedi con Google".' });

    const ok = bcrypt.compareSync(password, user.password);
    if (!ok) return res.status(401).json({ error: 'Credenziali non valide' });

    await queries.updateLastLogin(user.id);
    const safe = await queries.getUserById(user.id);
    try { const _p = await queries.getAthleteProfile(user.id); if (_p?.atleta_id) safe.atleta_id = _p.atleta_id; } catch {}
    res.json({ token: makeToken(safe), user: safe });
  } catch (e) {
    res.status(500).json({ error: 'Errore durante il login' });
  }
});

// Accesso/collegamento con Google. Se l'email risulta già registrata (account
// creato con password) colleghiamo il google_id automaticamente: l'email è
// già stata verificata da Google, quindi è un collegamento sicuro. Se invece
// non esiste alcun account, rispondiamo needsRegistration così il frontend
// porta l'utente sul form di registrazione (serve comunque scegliere un ruolo
// e compilare i campi specifici, es. squadra/atleta collegato).
app.post('/api/auth/google', authLimit('google'), async (req, res) => {
  try {
    const { credential } = req.body || {};
    if (!credential) return res.status(400).json({ error: 'Credenziale Google mancante' });
    const { googleId, email, name, emailVerified } = await verifyGoogleCredential(credential);

    let user = await queries.getUserByGoogleId(googleId);
    if (!user) {
      const byEmail = await queries.getUserByEmail(email);
      if (byEmail) {
        const scelta = _sceltaAggancioGoogle(byEmail, googleId, emailVerified);
        if (scelta === 'rifiuta-email') return res.status(401).json({ error: 'Google non conferma l\'email di questo account: accedi con email e password.' });
        if (scelta === 'rifiuta-altro') return res.status(409).json({ error: 'Questo account è già collegato a un altro account Google.' });
        const fatto = scelta === 'recupera'
          ? await queries.recoverAccountWithGoogle(byEmail.id, googleId)
          : await queries.linkGoogleId(byEmail.id, googleId);
        if (!fatto) return res.status(409).json({ error: 'Questo account è già collegato a un altro account Google.' });
        _authDimentica(byEmail.id);
        if (scelta === 'recupera') await _annullaResetPassword(byEmail.id);
        user = byEmail;
      }
    }
    if (!user) {
      if (!emailVerified) return res.status(401).json({ error: 'Google non conferma l\'email di questo account: iscriviti con email e password.' });
      return res.json({ needsRegistration: true, email, name });
    }

    await queries.updateLastLogin(user.id);
    const safe = await queries.getUserById(user.id);
    try { const _p = await queries.getAthleteProfile(user.id); if (_p?.atleta_id) safe.atleta_id = _p.atleta_id; } catch {}
    res.json({ token: makeToken(safe), user: safe });
  } catch (e) {
    res.status(401).json({ error: 'Accesso con Google non riuscito: ' + e.message });
  }
});

app.post('/api/auth/google/register', authLimit('google'), async (req, res) => {
  try {
    const { credential, role, display_name } = req.body || {};
    const ALLOWED_ROLES = ['atleta', 'team', 'genitore', 'parente', 'appassionato', 'media'];
    if (!credential) return res.status(400).json({ error: 'Credenziale Google mancante' });
    if (!ALLOWED_ROLES.includes(role)) return res.status(400).json({ error: 'Tipo utente non valido' });

    const { googleId, email, name, emailVerified } = await verifyGoogleCredential(credential);
    if (!emailVerified) return res.status(401).json({ error: 'Google non conferma l\'email di questo account: iscriviti con email e password.' });

    const existingByGoogle = await queries.getUserByGoogleId(googleId);
    if (existingByGoogle) return res.status(409).json({ error: 'Account Google già registrato' });
    const existingByEmail = await queries.getUserByEmail(email);
    if (existingByEmail) return res.status(409).json({ error: 'Email già registrata' });

    const user = await queries.createUser({
      email:        email.trim().toLowerCase(),
      password:     null,
      google_id:    googleId,
      role,
      display_name: display_name?.trim() || name || email.split('@')[0],
      email_verificata: true,
    });
    _avvisaNuovoIscritto(user, 'Google');
    res.status(201).json({ token: makeToken(user), user });
  } catch (e) {
    res.status(401).json({ error: 'Registrazione con Google non riuscita: ' + e.message });
  }
});

// ── Recupero password ──────────────────────────────────────────────────────
// Le password sono hashate (bcrypt, one-way) — nessuno, admin compreso, può
// "vederle": l'unica soluzione corretta a "utente ha dimenticato la
// password" è reimpostarla, non recuperare quella vecchia. Token monouso a
// scadenza salvato in kv_store (stesso pattern già usato per videos/
// monthly-recap), niente tabella dedicata.
app.post('/api/auth/forgot-password', authLimit('forgot'), async (req, res) => {
  try {
    const { email } = req.body || {};
    if (!email) return res.status(400).json({ error: 'Email obbligatoria' });
    // Risposta identica sia che l'email esista sia che non esista: non deve
    // rivelare quali email sono registrate (evita enumerazione account).
    const generic = { ok: true, message: 'Se l\'indirizzo è registrato, riceverai a breve un\'email con le istruzioni.' };
    const user = await queries.getUserByEmail(email.trim());
    if (!user || !supabase) return res.json(generic);
    const token = require('crypto').randomBytes(32).toString('hex');
    const key = `pwreset_${token}`;
    const expiresAt = Date.now() + 60 * 60 * 1000; // 1 ora
    const { error } = await supabase.from('kv_store')
      .upsert({ key, value: { user_id: user.id, expiresAt }, updated_at: new Date().toISOString() });
    if (error) throw error;
    const resetUrl = `${SITE_URL}/reset-password?token=${token}`;
    // Non awaited: una connessione SMTP lenta o bloccata (comune su hosting
    // cloud per prevenire spam) non deve tenere appesa la risposta — l'utente
    // vede comunque subito il messaggio generico, l'email parte in background.
    sendEmail({
      to: user.email,
      subject: 'Reimposta la tua password — Italia Cycling Stats',
      html: `<p>Hai richiesto di reimpostare la password del tuo account ItaliacritResultati.</p>
<p><a href="${resetUrl}" style="display:inline-block;padding:12px 22px;background:#e65c00;color:#fff;text-decoration:none;border-radius:8px;font-weight:600">Reimposta password</a></p>
<p>Il link scade tra 1 ora. Se non hai richiesto tu il reset, ignora questa email — la tua password resta invariata.</p>`,
      text: `Reimposta la password: ${resetUrl} (scade tra 1 ora, ignora se non richiesto)`,
    }).catch(e => console.warn('[password-reset] invio email fallito:', e.message));
    res.json(generic);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/auth/reset-password', authLimit('reset'), async (req, res) => {
  try {
    const { token, password } = req.body || {};
    if (!token || !password) return res.status(400).json({ error: 'Dati mancanti' });
    if (password.length < 6) return res.status(400).json({ error: 'Password minimo 6 caratteri' });
    if (!supabase) return res.status(500).json({ error: 'Servizio non disponibile' });
    const v = await _consumaToken(`pwreset_${String(token).slice(0, 128)}`); // monouso, anche con due richieste insieme
    if (!v) return res.status(400).json({ error: 'Link non valido o scaduto — richiedine uno nuovo' });
    const hash = bcrypt.hashSync(password, 10);
    await queries.updatePassword(v.user_id, hash); // chiude anche le altre sessioni
    _authDimentica(v.user_id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/auth/verify-email', authLimit('verifica'), async (req, res) => {
  try {
    const { token } = req.body || {};
    if (!token || !supabase) return res.status(400).json({ error: 'Link non valido o scaduto' });
    const v = await _consumaToken(`emailverify_${String(token).slice(0, 128)}`);
    if (!v) return res.status(400).json({ error: 'Link non valido o scaduto: dal tuo profilo puoi chiederne uno nuovo.' });
    const ok = await queries.markEmailVerified(v.user_id, v.email);
    if (!ok) return res.status(400).json({ error: 'L\'email dell\'account è cambiata: chiedi un nuovo link dal profilo.' });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: 'Verifica non riuscita' }); }
});

// Nuovo link di verifica: al massimo 3 all'ora per account; risposta uguale in ogni caso.
app.post('/api/auth/resend-verification', requireAuth, authLimit('verifica'), async (req, res) => {
  try {
    const generic = { ok: true, message: 'Se l\'email non è ancora confermata, riceverai a breve un nuovo link.' };
    if (!_authHitOk(`reinvio|utente|${req.user.id}`, 3, _ORA)) return res.status(429).json({ error: 'Troppe richieste: riprova più tardi.' });
    const user = await queries.getUserById(req.user.id);
    if (user && !user.email_verificata) await _inviaVerificaEmail(user);
    res.json(generic);
  } catch (e) { res.status(500).json({ error: 'Invio non riuscito, riprova più tardi' }); }
});

app.get('/api/auth/me', requireAuth, async (req, res) => {
  try {
    const user = await queries.getUserById(req.user.id);
    if (!user) return res.status(404).json({ error: 'Utente non trovato' });
    try { const _p = await queries.getAthleteProfile(req.user.id); if (_p?.atleta_id) user.atleta_id = _p.atleta_id; } catch {}
    // Restituisce anche un token fresco: così eventuali cambi di ruolo
    // (es. fatti dall'admin) si propagano alla sessione dopo un refresh.
    res.json({ user, token: makeToken(user) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Profile routes ────────────────────────────────────────────────────────────

app.get('/api/profile', requireAuth, async (req, res) => {
  try {
    const { id, role } = req.user;
    let profile = null;
    if (role === 'atleta')                        profile = await queries.getAthleteProfile(id);
    else if (role === 'team')                     profile = await queries.getTeamProfile(id);
    else if (role === 'genitore' || role === 'parente') profile = await queries.getFamilyLinks(id);
    res.json({ profile });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Profilo personale dell'utente (campi liberi, tutti i ruoli)
app.get('/api/profile/details', requireAuth, async (req, res) => {
  try { res.json({ details: await queries.getUserDetails(req.user.id) || {} }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.patch('/api/profile/details', requireAuth, async (req, res) => {
  try {
    const b = req.body || {};
    const prima = (await queries.getUserDetails(req.user.id)) || {};
    // Un campo che la richiesta non manda resta com'era: chi ha una scheda atleta collegata
    // non manda più squadra e anno di nascita (li legge dalla scheda), e non devono sparire
    // (l'anno di nascita serve anche alle regole dei messaggi).
    const clip = (k, n) => String((Object.prototype.hasOwnProperty.call(b, k) ? b[k] : prima[k]) ?? '').trim().slice(0, n);
    const details = await queries.upsertUserDetails({
      user_id:        req.user.id,
      bio:            clip('bio', 500),
      location:       clip('location', 120),
      instagram:      clip('instagram', 120),
      facebook:       clip('facebook', 200),
      strava:         clip('strava', 200),
      website:        clip('website', 200),
      specialty:      clip('specialty', 60),
      birth_year:     clip('birth_year', 10),
      favorite_team:  clip('favorite_team', 120),
      staff_role:     clip('staff_role', 80),
      public_contact: clip('public_contact', 160),
      favorite_rider: clip('favorite_rider', 120),
    });
    const CAMPI = ['bio', 'location', 'instagram', 'facebook', 'strava', 'website', 'specialty', 'birth_year', 'favorite_team', 'staff_role', 'public_contact', 'favorite_rider'];
    const cambiati = CAMPI.filter(f => String(prima[f] ?? '') !== String(details[f] ?? ''));
    if (cambiati.length) {
      const pick = (o) => JSON.stringify(Object.fromEntries(cambiati.map(f => [f, o[f] ?? ''])));
      _logProfileChange(req, { kind: 'dati', entity_type: 'utente', entity_id: String(req.user.id), label: cambiati.join(', '), old_value: pick(prima), new_value: pick(details) });
    }
    res.json({ ok: true, details });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Partecipazione gare (atleta dichiara se parteciperà)
app.get('/api/participations', requireAuth, async (req, res) => {
  try { res.json({ participations: await queries.getRaceParticipations(req.user.id) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/participations/:gara_id', requireAuth, async (req, res) => {
  try {
    const { status, note } = req.body || {};
    if (!['yes','no','maybe'].includes(status)) return res.status(400).json({ error: 'Status non valido (yes/no/maybe)' });
    await queries.upsertRaceParticipation(req.user.id, req.params.gara_id, status, note || '');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/participations/:gara_id', requireAuth, async (req, res) => {
  try { await queries.deleteRaceParticipation(req.user.id, req.params.gara_id); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── ICS Virtual Cycling: giri dai rulli ──
// L'app (sul PC dell'utente) entra con email e password del sito (/api/auth/login) e invia qui i giri fatti:
// riepilogo, planimetria (punti x/y in metri), altimetria e serie di watt/battiti. Ogni utente vede solo i suoi.
const VC_MAX = { pianta: 4000, profilo: 1500, serie: 8000 };
function _vcGiroValido(b) {
  if (!b || typeof b !== 'object') return { errore: 'Dati del giro mancanti' };
  const num = (v, min, max) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : null; };
  const testo = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const km = num(b.km, 0, 1000), secondi = num(b.secondi, 1, 86400);
  if (km === null || secondi === null) return { errore: 'Km o durata non validi' };
  const lista = (v, max, larg) => {
    if (v == null) return [];
    if (!Array.isArray(v) || v.length > max) return null;
    const out = [];
    for (const p of v) {
      if (!Array.isArray(p) || p.length < 2 || p.length > larg) return null;
      const r = p.map(Number);
      if (!r.every(Number.isFinite)) return null;
      out.push(r.map(x => Math.round(x * 10) / 10));
    }
    return out;
  };
  const pianta = lista(b.pianta, VC_MAX.pianta, 3), profilo = lista(b.profilo, VC_MAX.profilo, 2), serie = lista(b.serie, VC_MAX.serie, 5);
  if (!pianta || !profilo || !serie) return { errore: 'Planimetria, altimetria o serie non valide (troppi punti o valori strani)' };
  const intero = (v, max) => { const n = num(v, 0, max); return n === null ? null : Math.round(n); };
  let fatto = b.fatto_il ? new Date(b.fatto_il) : new Date();
  if (isNaN(fatto) || fatto > new Date(Date.now() + 86400000) || fatto < new Date('2020-01-01')) fatto = new Date();
  return { giro: {
    titolo: testo(b.titolo, 160) || 'Giro sui rulli', percorso: testo(b.percorso, 200) || null, allenamento: testo(b.allenamento, 120) || null,
    km: Math.round(km * 100) / 100, secondi: Math.round(secondi), disl: intero(b.disl, 20000), watt_medi: intero(b.watt_medi, 3000),
    watt_max: intero(b.watt_max, 4000), fc_media: intero(b.fc_media, 250), fc_max: intero(b.fc_max, 250), kj: intero(b.kj, 50000),
    pianta, profilo, serie, app_ver: testo(b.app_ver, 40) || null, fatto_il: fatto.toISOString(),
  } };
}

app.post('/api/vc/giri', requireAuth, async (req, res) => {
  try {
    const v = _vcGiroValido(req.body);
    if (v.errore) return res.status(400).json({ error: v.errore });
    const r = await queries.vcInserisciGiro(req.user.id, v.giro);
    res.status(201).json({ ok: true, id: r.id, url: `${SITE_URL}/miei-giri/${r.id}` });
  } catch (e) { res.status(500).json({ error: 'Giro non salvato' }); }
});

app.get('/api/vc/giri', requireAuth, async (req, res) => {
  try { res.json({ giri: await queries.vcGiri(req.user.id) }); }
  catch (e) { res.status(500).json({ error: 'Giri non leggibili' }); }
});

app.get('/api/vc/giri/:id', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Giro non valido' });
  try {
    const g = await queries.vcGiro(req.user.id, id);
    if (!g) return res.status(404).json({ error: 'Giro non trovato' });
    res.json({ giro: g });
  } catch (e) { res.status(500).json({ error: 'Giro non leggibile' }); }
});

app.delete('/api/vc/giri/:id', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Giro non valido' });
  try { await queries.vcCancellaGiro(req.user.id, id); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: 'Giro non cancellato' }); }
});

// ID atleta generato a mano: stessa convenzione COGNOME_NOME già usata dal
// merge extra_roster lato frontend (app.js, slug(cognome+'_'+nome)) — così
// un atleta creato qui e uno creato manualmente nel vecchio file statico
// finiscono con lo stesso ID se sono la stessa persona, invece di duplicarsi.
function _athleteSlugBase(cognome, nome) {
  const s = `${cognome || ''}_${nome || ''}`.toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return s.toUpperCase();
}
async function _uniqueManualAthleteId(cognome, nome) {
  const base = _athleteSlugBase(cognome, nome) || 'ATLETA';
  let id = base, n = 1;
  while (await queries.getManualAthlete(id)) { n++; id = `${base}_${n}`; }
  return id;
}

// Categoria FCI dall'anno di nascita (fasce età standard della federazione,
// stagione = anno solare corrente): senza questo, un atleta auto-registrato
// senza corrispondenza FCI restava con categoria NULL — invisibile nelle
// classifiche/liste filtrate per categoria (la home dashboard, "Atleti",
// ecc. filtrano tutte per codice categoria).
function _categoriaFromBirthYear(birthYear, genere) {
  const by = parseInt(birthYear);
  if (!by || by < 1900 || by > new Date().getFullYear()) return null;
  const age = new Date().getFullYear() - by;
  const g = genere === 'F' ? 'F' : 'M';
  if (age <= 13) return `ES1_${g}`;
  if (age === 14) return `ES2_${g}`;
  if (age <= 16) return `AL_${g}`;
  if (age <= 18) return `JUN_${g}`;
  return `ELI_${g}`; // Under23/Elite: il sito non li distingue oltre ELI_M/ELI_F
}

app.post('/api/profile/link-athlete', requireAuth, async (req, res) => {
  try {
    if (req.user.role !== 'atleta') return res.status(403).json({ error: 'Solo per atleti' });
    let { atleta_id, fci_code, first_name, last_name, team, team_id, birth_year, genere } = req.body;
    genere = genere === 'F' ? 'F' : 'M';

    const existing = await queries.getAthleteProfile(req.user.id);
    if (existing && existing.status !== 'rejected') return res.status(409).json({ error: 'Profilo già presente' });
    if (existing) await queries.deleteRejectedAthleteProfile(req.user.id); // si può ripresentare

    // Non risulta fra gli atleti scrapati dalla FCI: gli si crea un atleta_id vero
    // e proprio (roster manuale, 0 punti finché non compaiono risultati reali).
    // Dal 29/11/2026 resta nascosto (manual_athletes.in_attesa) finché l'admin non
    // approva la richiesta: prima diventava pubblico subito.
    // Bug reale corretto qui (osservato su "Di Deo Elena"): senza genere e
    // categoria espliciti l'atleta finiva con genere M di default (sbagliato
    // per ogni donna) e categoria NULL (invisibile ovunque si filtri per
    // categoria); senza risoluzione del nome team in un team_id reale,
    // restava un'etichetta libera non collegata alla pagina squadra vera.
    let manual = null;
    if (!atleta_id && (first_name || last_name)) {
      atleta_id = await _uniqueManualAthleteId(last_name, first_name);
      // team_id arriva già risolto se l'utente ha scelto la squadra dalla
      // lista nel form (stesso widget usato dalla registrazione team) — il
      // fuzzy-match sul testo libero resta solo come fallback per chi ha
      // scritto il nome a mano senza selezionarlo dai suggerimenti.
      const teamMatch = !team_id && team ? _findExistingTeam(team, _buildTeamIndex(), genere) : null;
      manual = {
        atleta_id, cognome: (last_name || '').toUpperCase(), nome: (first_name || '').toUpperCase(),
        team_id: team_id || teamMatch?.tid || null, team: teamMatch?.nome || team || null,
        categoria: _categoriaFromBirthYear(birth_year, genere), genere,
        created_by: req.user.id,
      };
    }

    // Sempre in attesa: decide l'admin dalla sezione «Profili in attesa».
    const by = parseInt(birth_year, 10);
    await queries.createAthleteRequest({
      profile: {
        user_id: req.user.id,
        atleta_id: atleta_id || null,
        fci_code: fci_code || null,
        first_name: first_name || null,
        last_name: last_name || null,
        team: team || null,
        birth_year: by || null,
      },
      // Anno di nascita in entity_overrides (manual_athletes non ha la colonna):
      // serve alla pagina pubblica dopo l'approvazione (caso Di Deo Elena).
      manual, birthYear: manual && by ? by : null,
    });
    const gia = atleta_id && !manual ? await queries.getActiveAthleteOwners(atleta_id, req.user.id).catch(() => []) : [];
    notifyProfileRequest('athlete', `${first_name || ''} ${last_name || ''}`.trim() || atleta_id, req.user, gia[0]?.display_name);
    res.status(201).json({ ok: true, status: 'pending', atleta_id: atleta_id || null, generated: !!manual });
  } catch (e) {
    res.status(500).json({ error: 'Errore durante il collegamento' });
  }
});

// Un account team aggiunge al proprio roster un corridore che non risulta
// (ancora) fra gli atleti scrapati dalla FCI — crea subito un profilo visibile
// (0 punti/risultati finché non gareggia davvero), nessuna approvazione admin.
app.post('/api/team/add-athlete', requireAuth, async (req, res) => {
  try {
    if (req.user.role !== 'team') return res.status(403).json({ error: 'Solo per account team' });
    const profile = await queries.getTeamProfile(req.user.id);
    if (!profile || profile.status !== 'active' || !profile.team_id)
      return res.status(403).json({ error: 'Il tuo profilo team deve essere collegato a una squadra esistente prima di poter aggiungere corridori' });
    const { cognome, nome, categoria, genere } = req.body;
    if (!cognome?.trim() || !nome?.trim()) return res.status(400).json({ error: 'Nome e cognome obbligatori' });

    const atleta_id = await _uniqueManualAthleteId(cognome, nome);
    const row = await queries.createManualAthlete({
      atleta_id, cognome: cognome.trim().toUpperCase(), nome: nome.trim().toUpperCase(),
      team_id: profile.team_id, team: profile.team_name || profile.team_id,
      categoria: categoria || null, genere: genere === 'F' ? 'F' : 'M',
      created_by: req.user.id, source: 'team',
    });
    res.status(201).json({ ok: true, athlete: row });
  } catch (e) {
    res.status(500).json({ error: 'Errore durante l\'aggiunta del corridore' });
  }
});

// Stesso identico meccanismo di sopra, ma per l'admin: aggiungere un
// corridore a QUALSIASI team dalla sua pagina pubblica — prima questa
// possibilità esisteva SOLO per chi si era registrato come account "team"
// (dalla propria dashboard privata, non dalla pagina team), l'admin non
// aveva alcun modo di creare un nuovo atleta né di aggiungerlo a un
// roster, da nessuna parte del sito (segnalato dal vivo: "non vedo
// nemmeno la possibilità per me admin di creare corridori").
app.post('/api/admin/team/:teamId/add-athlete', requireAdmin, async (req, res) => {
  try {
    const team_id = req.params.teamId;
    const { cognome, nome, categoria, genere, team_name } = req.body;
    if (!cognome?.trim() || !nome?.trim()) return res.status(400).json({ error: 'Nome e cognome obbligatori' });

    const atleta_id = await _uniqueManualAthleteId(cognome, nome);
    const row = await queries.createManualAthlete({
      atleta_id, cognome: cognome.trim().toUpperCase(), nome: nome.trim().toUpperCase(),
      team_id, team: (team_name || team_id || '').trim(),
      categoria: categoria || null, genere: genere === 'F' ? 'F' : 'M',
      created_by: req.user.id, source: 'admin',
    });
    res.status(201).json({ ok: true, athlete: row });
  } catch (e) {
    res.status(500).json({ error: 'Errore durante l\'aggiunta del corridore' });
  }
});

// Roster manuale (team + auto-registrazioni), stessa forma di /api/data/pcs-extra-roster
// così il frontend può unirli con la stessa identica logica di merge già esistente.
// Cache in memoria 30 s con stale-while-revalidate: la query costava 1,3-1,9 s a
// OGNI caricamento del sito (336 KB). Un atleta aggiunto compare entro ~30 s.
let _manualAthletesCache = null, _manualAthletesTs = 0, _manualAthletesInflight = null;
// ── Rose dagli elenchi iscritti / partenti ─────────────────────────────────
// Chi compare negli elenchi della stagione con una squadra riconosciuta fa parte della sua rosa, anche senza piazzamenti.
// Chi ha risultati su strada nella stagione ha gia' la squadra presa dai risultati e non viene toccato.
let _slRosterCache = null, _slRosterTs = 0;
const _PREF_COGNOME = new Set(['DE', 'DI', 'DA', 'DAL', 'DEL', 'DELLA', 'DALLA', 'LA', 'LO', 'LI', 'LE', 'VAN', 'VON', 'D', 'SAN', 'SANTA', 'EL']);
function _slDividiNome(s) {
  const p = String(s || '').trim().toUpperCase().split(/\s+/);
  let n = 1;
  while (n < p.length - 1 && _PREF_COGNOME.has(p[n - 1])) n++;
  return { cognome: p.slice(0, n).join(' '), nome: p.slice(n).join(' ') };
}
const _ROSTER_CAT = { ESORDIENTI1: 'ES1_M', ESORDIENTI2: 'ES2_M', ALLIEVI: 'AL_M', JUNIORES: 'JUN_M', ELITE_UNDER23: 'ELI_M', DONNE_ALLIEVE: 'AL_F', DONNE_JUNIORES: 'JUN_F' };
// "A.S.D. Black Sheeps", "ASD BLACKSHEEPS" e "BLACKSHEEPS ASD" sono la stessa squadra
const _rosterKey = s => String(s || '').replace(/\./g, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().split(/[^A-Z0-9]+/).filter(w => w && w !== 'ASD' && w !== 'SSD').join('');
async function _startlistRoster(manualRows) {
  if (_slRosterCache && (Date.now() - _slRosterTs) < 600000) return _slRosterCache;
  const stagione = String(((await readDataJsonFromGH('results_raw.json').catch(() => null)) || []).reduce((m, r) => (String(r.data || '') > m ? String(r.data) : m), '').slice(0, 4) || new Date().getFullYear());
  // Ogni fonte per conto suo: se una non risponde (timeout del database) le altre valgono lo stesso.
  // Prima bastava un errore per perdere in silenzio tutte le rose (schede tornate alle squadre vecchie).
  const mancate = [];
  const fonte = async (nome, leggi, vuoto) => {
    for (let prova = 1; ; prova++) {
      try { return await leggi(); }
      catch (e) { if (prova >= 3) { mancate.push(nome); console.warn(`[rose] fonte ${nome} non letta: ${e.message}`); return vuoto; } await new Promise(r => setTimeout(r, 1500 * prova)); }
    }
  };
  const athletes = await readDataJsonFromGH('athletes.json');
  const teams = await readDataJsonFromGH('teams.json');
  // una alla volta, per non sommare le attese sul database
  // solo gli elenchi dall'autunno scorso: quelli degli anni passati servono alle pagine gara, non alle rose di oggi
  const lists = await fonte('elenchi', () => _iqAll(() => supabase.from('startlists').select('athlete_id,athlete_name,team_id,team_name,category,race_date,gara_id,nat').not('athlete_id', 'is', null).gte('race_date', `${stagione - 1}-09-01`).order('id')), []);
  const aliases = await fonte('nomi collegati', () => _iqAll(() => supabase.from('team_aliases').select('alias,team_id,team_name').order('alias')), []);
  const storico = await fonte('risultati ciclismo.info', () => _perId(() => supabase.from('ciclismo_results').select('id,atleta_id,team,categoria,data').eq('stagione', stagione).not('atleta_id', 'is', null)), []);
  const pcs = await fonte('risultati PCS', () => _iqAll(() => supabase.from('pcs_gara_results').select('atleta_id,rider_name,team_name,gara_id').eq('season', stagione).like('gara_id', 'CIC_%').not('atleta_id', 'is', null).order('id')), []);
  const gareCic = new Map(), idCic = [...new Set(pcs.map(r => r.gara_id.slice(4)))];
  for (let i = 0; i < idCic.length; i += 300) {
    const { data } = await supabase.from('cic_races').select('id,data,categoria').in('id', idCic.slice(i, i + 300));
    for (const g of data || []) gareCic.set('CIC_' + g.id, g);
  }
  const nomi = new Map(), byName = new Map();
  const nota = (id, nome) => { if (!id) return; if (!nomi.has(id)) nomi.set(id, nome || id); const k = _rosterKey(nome); if (k && !byName.has(k)) byName.set(k, id); };
  for (const a of aliases) { byName.set(_rosterKey(a.alias), a.team_id); if (a.team_name) nomi.set(a.team_id, a.team_name); }
  for (const [id, t] of Object.entries(teams || {})) nota(id, t.nome);
  for (const r of manualRows) if (r.source !== 'ciclismo_info') nota(r.team_id, r.team);
  for (const r of manualRows) nota(r.team_id, r.team);
  const daNome = n => _iqKeys(n).map(k => byName.get(_rosterKey(k))).find(Boolean);
  const idDaNome = n => String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const best = new Map(), senza = new Map();
  for (const r of lists) if (!((athletes || {})[r.athlete_id]?.risultati || []).length) senza.set(r.athlete_id, { nome_elenco: r.athlete_name, categoria: r.category });
  // vale la prova piu' recente; il ciclocross (id gara numerico) solo se non ce ne sono altre
  const prova = (id, voto, tid, nomeTeam, categoria, nomeElenco) => {
    if (!id || !tid || ((athletes || {})[id]?.risultati || []).length) return;
    const prima = best.get(id);
    if (!prima || voto > prima.voto) best.set(id, { voto, team_id: tid, team: nomi.get(tid) || nomeTeam || tid, categoria: categoria || prima?.categoria || '', nome_elenco: nomeElenco || prima?.nome_elenco || '' });
  };
  for (const r of lists) {
    if (!String(r.race_date || '').startsWith(stagione) || (r.nat && r.nat !== 'ITA')) continue;
    prova(r.athlete_id, (/^\d+_/.test(String(r.gara_id)) ? '0' : '1') + r.race_date, r.team_id || daNome(r.team_name), r.team_name, r.category, r.athlete_name);
  }
  const SELEZIONE = /NAZIONALE|RAPPRESENTATIVA|SELEZIONE|COMITATO/i;
  for (const r of storico) {
    if (!r.team || SELEZIONE.test(r.team)) continue;
    prova(r.atleta_id, '1' + (r.data || stagione), daNome(r.team) || idDaNome(r.team), r.team, _ROSTER_CAT[r.categoria], '');
  }
  for (const r of pcs) {
    if (!r.team_name || SELEZIONE.test(r.team_name)) continue;
    const g = gareCic.get(r.gara_id);
    prova(r.atleta_id, '1' + (g?.data || stagione), daNome(r.team_name) || idDaNome(r.team_name), r.team_name, _ROSTER_CAT[g?.categoria], r.rider_name);
  }
  best.senzaSquadra = senza;
  best.mancate = mancate;
  // lettura incompleta: se ce n'e' una completa precedente resta quella, e si riprova fra un minuto
  if (mancate.length && _slRosterCache && !_slRosterCache.mancate.length) { _slRosterTs = Date.now() - 540000; return _slRosterCache; }
  _slRosterCache = best; _slRosterTs = mancate.length ? Date.now() - 540000 : Date.now();
  return best;
}
async function _manualAthletesMapNow() {
  const rows = await queries.getAllManualAthletes();
  const result = {};
  const daElenchi = await _startlistRoster(rows).catch(e => { console.warn('rose dagli elenchi:', e.message); return new Map(); });
  const visti = new Set();
  const righe = rows.map(r => {
    visti.add(r.atleta_id);
    const e = daElenchi.get(r.atleta_id);
    if (!e || r.source !== 'ciclismo_info') return r;   // squadre decise da team, admin o coda import restano
    // la pagina della squadra precedente resta (storico), l'atleta passa nella rosa attuale
    if (r.team_id && !result[r.team_id]) result[r.team_id] = { nome: r.team || r.team_id, atleti: [], senzaTeam: false };
    return { ...r, team_id: e.team_id, team: e.team, categoria: e.categoria || r.categoria, source: 'segreteriagare' };
  });
  for (const [id, e] of daElenchi) {
    if (visti.has(id)) continue;
    righe.push({ atleta_id: id, ..._slDividiNome(e.nome_elenco || id.replace(/_/g, ' ')), team_id: e.team_id, team: e.team, categoria: e.categoria, genere: String(e.categoria || '').endsWith('_F') ? 'F' : 'M', source: 'segreteriagare' });
  }
  for (const [id, e] of daElenchi.senzaSquadra || []) {
    if (visti.has(id) || daElenchi.has(id)) continue;
    righe.push({ atleta_id: id, ..._slDividiNome(e.nome_elenco), team_id: null, team: null, categoria: e.categoria, genere: String(e.categoria || '').endsWith('_F') ? 'F' : 'M', source: 'segreteriagare' });
  }
  for (const r of righe) {
    const tid = r.team_id || '_SENZA_TEAM_';
    if (!result[tid]) result[tid] = { nome: r.team || tid, atleti: [], senzaTeam: !r.team_id };
    result[tid].atleti.push({ atleta_id: r.atleta_id, cognome: r.cognome, nome: r.nome, categoria: r.categoria || '', genere: r.genere || 'M', fonte: r.source || '' });
  }
  _manualAthletesCache = result; _manualAthletesTs = Date.now();
  return result;
}
function _manualAthletesMap() {
  if (_manualAthletesCache && (Date.now() - _manualAthletesTs) < 30000) return Promise.resolve(_manualAthletesCache);
  if (!_manualAthletesInflight) {
    const p = _manualAthletesMapNow();
    _manualAthletesInflight = p;
    const libera = () => { if (_manualAthletesInflight === p) _manualAthletesInflight = null; };
    p.then(libera, libera);
  }
  if (_manualAthletesCache) { _manualAthletesInflight.catch(() => {}); return Promise.resolve(_manualAthletesCache); }
  return _manualAthletesInflight;
}
app.get('/api/data/manual-athletes', async (req, res) => {
  try {
    const mappa = await _manualAthletesMap();
    res.set('X-Rose', _slRosterCache ? `${_slRosterCache.size} dagli elenchi; mancate: ${(_slRosterCache.mancate || []).join(', ') || 'nessuna'}` : 'non calcolate');
    res.json(mappa);
  }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Elenchi iscritti / partenti (SegreteriaGare) ────────────────────────────
// Pubblico: gli elenchi collegati a una gara (tabella startlists, caricata da segreteriagare-load.js).
app.get('/api/startlists/:gara_id', async (req, res) => {
  try {
    const { data, error } = await supabase.from('startlists').select('kind, bib, athlete_name, athlete_id, team_name, team_id, nat, cat_code, source_event')
      .eq('gara_id', req.params.gara_id).order('bib', { ascending: true }).limit(2000);
    if (error) throw error;
    const out = { iscritti: [], partenti: [] };
    for (const r of data || []) (out[r.kind] || (out[r.kind] = [])).push(r);
    res.set('Cache-Control', 'public, max-age=120');
    res.json(out);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Pubblico: le gare in cui un atleta compare tra gli iscritti o i partenti (anche senza piazzamento).
app.get('/api/startlists/atleta/:atletaId', async (req, res) => {
  try {
    const { data, error } = await supabase.from('startlists').select('kind, gara_id, race_date, category, team_name, team_id, source_event')
      .eq('athlete_id', req.params.atletaId).order('race_date', { ascending: false }).limit(500);
    if (error) throw error;
    res.set('Cache-Control', 'public, max-age=300');
    res.json({ righe: data || [] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Nomi con cui una squadra compare nelle fonti esterne (decisi dall'admin in coda import): servono ad agganciare i risultati ciclocross.
app.get('/api/data/team-aliases', async (req, res) => {
  try {
    const { data, error } = await supabase.from('team_aliases').select('alias, team_id').limit(1000);
    if (error) throw error;
    res.set('Cache-Control', 'public, max-age=60');
    res.json(Object.fromEntries((data || []).map(r => [r.alias, r.team_id])));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Coda di approvazione (atleti/squadre proposti dall'importazione SegreteriaGare).
const _iqNorm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
// Nei PDF il nome può avere in coda la regione tra parentesi: "ASD X - (Toscana)" vale anche come "ASD X".
const _iqKeys = s => [...new Set([_iqNorm(s), _iqNorm(String(s || '').replace(/\([^)]*\)/g, ''))])].filter(Boolean);
// Supabase restituisce al massimo 1000 righe per richiesta: si legge a pagine.
async function _iqAll(build) {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw error; all.push(...(data || [])); if (!data || data.length < 1000) return all;
  }
}
// Lettura a pagine "dall'ultimo id letto": veloce anche in fondo a tabelle grandi (a differenza di range/offset).
async function _perId(build) {
  const all = [];
  for (let ultimo = 0; ;) {
    const { data, error } = await build().gt('id', ultimo).order('id').limit(1000);
    if (error) throw error;
    all.push(...(data || []));
    if (!data || data.length < 1000) return all;
    ultimo = data[data.length - 1].id;
  }
}
// Per ogni "squadra nuova" aggiunge i corridori trovati negli elenchi (con gara e PDF), per poterla controllare.
async function _iqAddRiders(items) {
  const teams = items.filter(i => i.kind === 'squadra_nuova');
  if (!teams.length) return;
  const rows = await _iqAll(() => supabase.from('startlists').select('athlete_name,athlete_id,team_name,category,gara_id,race_date,source_file,kind').not('team_name', 'is', null).order('id'));
  const by = new Map();
  const add = (team, name, d) => {
    if (!name) return;
    for (const k of _iqKeys(team)) {
    if (!by.has(k)) by.set(k, new Map());
    const m = by.get(k), nk = _iqNorm(name).split(' ').sort().join(' ');
    if (!m.has(nk)) m.set(nk, { name, athlete_id: null, category: null, gare: [] });
    const r = m.get(nk);
    r.athlete_id = r.athlete_id || d.athlete_id || null; r.category = r.category || d.category || null;
    if (d.source_file && !r.gare.some(g => g.file === d.source_file)) r.gare.push({ file: d.source_file, gara_id: d.gara_id, data: d.race_date, kind: d.kind });
    }
  };
  rows.forEach(r => add(r.team_name, r.athlete_name, r));
  items.filter(i => i.kind === 'atleta_nuovo' && i.payload).forEach(i => add(i.payload.pdf_team, i.payload.pdf_name || i.payload.name, { category: i.payload.categoria }));
  teams.forEach(t => { t.riders = [...(by.get(_iqNorm(t.payload && t.payload.name)) || new Map()).values()]; });
}
app.get('/api/admin/import-queue', requireAdmin, async (req, res) => {
  try {
    const status = req.query.status || 'da_approvare';
    const all = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from('import_queue').select('*').eq('status', status).order('id').range(from, from + 999);
      if (error) throw error; all.push(...(data || [])); if (!data || data.length < 1000) break;
    }
    if (status === 'da_approvare') await _iqAddRiders(all);
    res.json({ items: all });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/import-queue/decide', requireAdmin, async (req, res) => {
  try {
    const { ids, action, team_id, team_name } = req.body || {};
    if (!Array.isArray(ids) || !ids.length || !['approve', 'discard'].includes(action)) return res.status(400).json({ error: 'ids e action (approve|discard) obbligatori' });
    const { data: rows, error } = await supabase.from('import_queue').select('*').in('id', ids).eq('status', 'da_approvare');
    if (error) throw error;
    const idPart = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/['’`´]/g, '').replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    let created = 0;
    for (const r of rows || []) {
      if (action === 'approve' && r.kind === 'atleta_nuovo' && r.payload && r.payload.atleta_id) {
        const p = r.payload;
        const tid = team_id || p.team_id || (p.pdf_team ? idPart(p.pdf_team) : null);
        const tnm = team_name || p.team || p.pdf_team || null;
        const { error: e1 } = await supabase.from('manual_athletes').upsert({ atleta_id: p.atleta_id, cognome: p.cognome, nome: p.nome, team_id: tid, team: tnm, categoria: p.categoria || null, genere: p.genere || 'M', created_by: null, source: 'segreteriagare' }, { onConflict: 'atleta_id', ignoreDuplicates: true });
        if (e1) throw e1;
        if (p.pdf_name) await supabase.from('startlists').update({ athlete_id: p.atleta_id, team_id: tid }).eq('athlete_name', p.pdf_name).is('athlete_id', null);
        created++;
      }
      await supabase.from('import_queue').update({ status: action === 'approve' ? 'approvato' : 'scartato', decided_at: new Date().toISOString() }).eq('id', r.id);
    }
    if (created) { _manualAthletesCache = null; }
    res.json({ ok: true, decisi: (rows || []).length, creati: created });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Collega una "squadra nuova" della coda a una squadra già esistente (o ne conferma una nuova):
// salva l'alias (riusato dalla sincronizzazione), aggiorna gli elenchi e crea gli atleti in attesa di quella squadra.
app.post('/api/admin/import-queue/link-team', requireAdmin, async (req, res) => {
  try {
    const { id, team_id, team_name } = req.body || {};
    if (!id || !team_id) return res.status(400).json({ error: 'id e team_id obbligatori' });
    const { data: row, error } = await supabase.from('import_queue').select('*').eq('id', id).eq('status', 'da_approvare').maybeSingle();
    if (error) throw error;
    if (!row || row.kind !== 'squadra_nuova') return res.status(404).json({ error: 'Voce non trovata' });
    const nrm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
    const pname = row.payload.name, key = nrm(pname);
    const tid = String(team_id).trim(), tnm = team_name || tid;
    await supabase.from('team_aliases').upsert({ alias: key, team_id: tid, team_name: tnm, source: 'segreteriagare' }, { onConflict: 'alias' });
    // elenchi: tutte le righe con quella squadra e senza team_id
    let sl = 0;
    const sls = await _iqAll(() => supabase.from('startlists').select('id,team_name').is('team_id', null).not('team_name', 'is', null).order('id'));
    const sids = sls.filter(r => _iqKeys(r.team_name).includes(key)).map(r => r.id);
    for (let i = 0; i < sids.length; i += 200) { await supabase.from('startlists').update({ team_id: tid }).in('id', sids.slice(i, i + 200)); sl += Math.min(200, sids.length - i); }
    // atleti in coda con questa squadra: ora la squadra è certa -> si creano
    const pend = await _iqAll(() => supabase.from('import_queue').select('*').eq('kind', 'atleta_nuovo').eq('status', 'da_approvare').order('id'));
    let created = 0;
    for (const a of pend.filter(a => a.payload && a.payload.atleta_id && nrm(a.payload.pdf_team) === key)) {
      const p = a.payload;
      const { error: e1 } = await supabase.from('manual_athletes').upsert({ atleta_id: p.atleta_id, cognome: p.cognome, nome: p.nome, team_id: tid, team: tnm, categoria: p.categoria || null, genere: p.genere || 'M', created_by: null, source: 'segreteriagare' }, { onConflict: 'atleta_id', ignoreDuplicates: true });
      if (e1) throw e1;
      if (p.pdf_name) await supabase.from('startlists').update({ athlete_id: p.atleta_id, team_id: tid }).eq('athlete_name', p.pdf_name).is('athlete_id', null);
      await supabase.from('import_queue').update({ status: 'approvato', decided_at: new Date().toISOString() }).eq('id', a.id);
      created++;
    }
    await supabase.from('import_queue').update({ status: 'approvato', decided_at: new Date().toISOString() }).eq('id', row.id);
    if (created) _manualAthletesCache = null;
    res.json({ ok: true, elenchi: sl, atleti_creati: created });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Storico squadre confermato (vedi team_lineage / pannello admin "Storico
// Team") — pubblico, sola lettura: usato dalla pagina team per mostrare la
// catena di nomi passati. Solo ~80-100 righe attese, cache 10 min così una
// visita a raffica di pagine team non fa una query per ognuna.
let _teamLineageCache = null, _teamLineageCacheTs = 0;
app.get('/api/data/team-lineage', async (req, res) => {
  try {
    if (!_teamLineageCache || (Date.now() - _teamLineageCacheTs) > 600000) {
      _teamLineageCache = await queries.getTeamLineageByStatus('confirmed');
      _teamLineageCacheTs = Date.now();
    }
    res.json({ links: _teamLineageCache });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/profile/link-team', requireAuth, async (req, res) => {
  try {
    if (req.user.role !== 'team') return res.status(403).json({ error: 'Solo per team' });
    const { team_id, team_name } = req.body;

    const existing = await queries.getTeamProfile(req.user.id);
    if (existing && existing.status !== 'rejected') return res.status(409).json({ error: 'Profilo già presente' });
    if (existing) await queries.deleteRejectedTeamProfile(req.user.id); // si può ripresentare

    // Sempre in attesa (dal 29/11/2026): decide l'admin.
    await queries.createTeamProfile({
      user_id: req.user.id,
      team_id: team_id || null,
      team_name: team_name || null,
      status: 'pending',
    });
    const gia = team_id ? await queries.getActiveTeamOwners(team_id, req.user.id).catch(() => []) : [];
    notifyProfileRequest('team', team_name || team_id, req.user, gia[0]?.display_name);
    res.status(201).json({ ok: true, status: 'pending' });
  } catch (e) {
    res.status(500).json({ error: 'Errore durante il collegamento' });
  }
});

app.post('/api/profile/link-family', requireAuth, async (req, res) => {
  try {
    if (!['genitore', 'parente'].includes(req.user.role))
      return res.status(403).json({ error: 'Solo per genitore/parente' });
    const { linked_atleta_id } = req.body;
    if (!linked_atleta_id) return res.status(400).json({ error: 'atleta_id obbligatorio' });

    // Dal 29/11/2026 di nuovo in attesa: chiunque poteva dichiararsi parente di
    // chiunque (anche di un minore). Decide l'admin.
    const gia = (await queries.getFamilyLinks(req.user.id)).find(l => l.linked_atleta_id === linked_atleta_id && l.status !== 'rejected');
    if (gia) return res.status(409).json({ error: 'Hai già chiesto questo collegamento', status: gia.status });
    await queries.createFamilyLink({
      user_id: req.user.id,
      linked_atleta_id,
      relation: req.user.role,
      status: 'pending',
    });
    notifyProfileRequest('family', String(linked_atleta_id).replace(/_/g, ' '), req.user);
    res.status(201).json({ ok: true, status: 'pending' });
  } catch (e) {
    res.status(500).json({ error: 'Errore durante il collegamento' });
  }
});

// ── Admin routes ──────────────────────────────────────────────────────────────

// Gare escluse (es. gare estere finite per errore nei risultati/classifica
// tramite lo scraper FCI — vedi gara_overrides, field='excluded'). Pubblico
// in lettura: il frontend lo usa per filtrare i dati statici GitHub Pages
// prima di calcolare punti/classifica, non serve autenticazione per leggerlo.
let _excludedGareCache = null, _excludedGareCacheTs = 0;
async function _leggiGareEscluse() {
  if (_excludedGareCache && (Date.now() - _excludedGareCacheTs) < 5 * 60 * 1000) return _excludedGareCache;
  const { data, error } = await supabase.from('gara_overrides')
    .select('gara_id').eq('field', 'excluded').eq('new_value', 'true');
  if (error) throw error;
  const excluded = [...new Set((data || []).map(r => r.gara_id))];
  _excludedGareCache = excluded;
  _excludedGareCacheTs = Date.now();
  return excluded;
}
app.get('/api/gara-overrides/excluded', async (req, res) => {
  try { res.json({ excluded: await _leggiGareEscluse() }); } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/admin/gare/:gara_id', requireAdmin, async (req, res) => {
  try {
    const gara_id = req.params.gara_id;
    const { error } = await supabase.from('gara_overrides').insert({
      gara_id, field: 'excluded', new_value: 'true', edited_by: req.user.id,
    });
    if (error) throw error;
    _excludedGareCache = null; // invalida la cache
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/gare/:gara_id/restore', requireAdmin, async (req, res) => {
  try {
    const gara_id = req.params.gara_id;
    const { error } = await supabase.from('gara_overrides')
      .delete().eq('gara_id', gara_id).eq('field', 'excluded');
    if (error) throw error;
    _excludedGareCache = null;
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Correzioni manuali ai campi di una gara (es. regione sbagliata nei dati
// FCI sorgente — capita quando la federazione tiene un record separato per
// ogni categoria della stessa manifestazione e chi inserisce i dati sbaglia
// la regione su una sola sotto-gara). Stessa tabella gara_overrides delle
// gare escluse, un field diverso per ogni campo corretto. Pubblico in
// lettura, come /excluded, per lo stesso motivo (il frontend lo applica
// prima di renderizzare i dati statici GitHub Pages).
const GARA_EDITABLE_FIELDS = ['nome', 'data', 'cat', 'km', 'media', 'tipo', 'regione'];
// Il pulsante generico "Modifica" sulla pagina gara (ADMIN_EDIT_FIELDS.gara:
// nome_gara/tipo/moltiplicatore/pcs_race_slug) scrive in entity_overrides
// (entity_type='gara'), una tabella DIVERSA da gara_overrides — le due non
// si parlavano affatto: una correzione fatta da "Modifica" (es. tipo/
// moltiplicatore sbagliati) non arrivava MAI ad applyGaraCorrections lato
// client (che legge solo questo endpoint), quindi restava invisibile
// ovunque tranne che, magari, nella UI di modifica stessa — segnalato dal
// vivo: "ho fatto la modifica alla gara ma non ha modificato nella pagina
// atleta" (in realtà non si vedeva da NESSUNA parte dopo un reload).
// Uniti qui i campi compatibili (tipo, moltiplicatore, nome→nome_gara) da
// entrambe le fonti, entity_overrides vince in caso di conflitto perché
// più recente/usata attivamente dall'admin.
const GARA_ENTITY_OV_FIELDS = ['tipo', 'moltiplicatore', 'nome_gara', 'tipo_manifestazione'];
let _garaCorrectionsCache = null, _garaCorrectionsCacheTs = 0;
async function _leggiCorrezioniGare() {
  if (_garaCorrectionsCache && (Date.now() - _garaCorrectionsCacheTs) < 5 * 60 * 1000) {
    return _garaCorrectionsCache;
  }
  const [{ data, error }, { data: entData, error: entErr }] = await Promise.all([
    supabase.from('gara_overrides').select('gara_id, field, new_value').in('field', GARA_EDITABLE_FIELDS),
    supabase.from('entity_overrides').select('entity_id, field, new_value')
      .eq('entity_type', 'gara').in('field', GARA_ENTITY_OV_FIELDS),
  ]);
  if (error) throw error;
  if (entErr) throw entErr;
  const corrections = {};
  for (const r of (data || [])) {
    if (!corrections[r.gara_id]) corrections[r.gara_id] = {};
    corrections[r.gara_id][r.field] = r.new_value;
  }
  for (const r of (entData || [])) {
    if (!corrections[r.entity_id]) corrections[r.entity_id] = {};
    corrections[r.entity_id][r.field] = r.new_value;
  }
  _garaCorrectionsCache = corrections;
  _garaCorrectionsCacheTs = Date.now();
  return corrections;
}
app.get('/api/gara-overrides/corrections', async (req, res) => {
  try { res.json({ corrections: await _leggiCorrezioniGare() }); } catch (e) { res.status(500).json({ error: e.message }); }
});

// Correzioni a singole righe risultato (es. genere/categoria sbagliati alla
// fonte SOLO per un atleta in una gara che mischia categorie/generi nella
// stessa pagina FCI — a differenza di gara_overrides, qui non si può
// correggere per gara_id perché cambierebbe anche gli altri atleti
// correttamente scrapati in quella stessa gara). risultato_key è sempre
// "atleta_id|data": non l'esatto gara_id, che ha un suffisso categoria/genere
// spesso diverso da quello con cui è stata fatta la correzione a mano.
const RISULTATO_EDITABLE_FIELDS = ['cat', 'genere', 'posizione'];
let _risultatoCorrectionsCache = null, _risultatoCorrectionsCacheTs = 0;
async function _leggiCorrezioniRisultati() {
  if (_risultatoCorrectionsCache && (Date.now() - _risultatoCorrectionsCacheTs) < 5 * 60 * 1000) return _risultatoCorrectionsCache;
  const { data, error } = await supabase.from('risultato_overrides')
    .select('risultato_key, field, new_value').in('field', RISULTATO_EDITABLE_FIELDS);
  if (error) throw error;
  const corrections = {};
  for (const r of (data || [])) {
    if (!corrections[r.risultato_key]) corrections[r.risultato_key] = {};
    corrections[r.risultato_key][r.field] = r.new_value;
  }
  _risultatoCorrectionsCache = corrections;
  _risultatoCorrectionsCacheTs = Date.now();
  return corrections;
}
app.get('/api/risultato-overrides/corrections', async (req, res) => {
  try { res.json({ corrections: await _leggiCorrezioniRisultati() }); } catch (e) { res.status(500).json({ error: e.message }); }
});

app.patch('/api/admin/gare/:gara_id', requireAdmin, async (req, res) => {
  try {
    const gara_id = req.params.gara_id;
    const rows = GARA_EDITABLE_FIELDS
      .filter(f => req.body[f] != null && String(req.body[f]).trim() !== '')
      .map(f => ({ gara_id, field: f, new_value: String(req.body[f]).trim(), edited_by: req.user.id }));
    if (!rows.length) return res.json({ ok: true });
    const { error } = await supabase.from('gara_overrides')
      .upsert(rows, { onConflict: 'gara_id,field' });
    if (error) throw error;
    _garaCorrectionsCache = null;
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Correzioni al nome di un team fatte dal pannello admin ("Modifica team").
// L'override finiva in entity_overrides ma nessuna pagina lo rileggeva mai —
// il modulo di modifica salvava un dato che non veniva più applicato da
// nessuna parte. Stesso pattern di /api/gara-overrides/corrections: pubblico
// in lettura, il frontend lo applica a globalData.teams subito dopo il
// caricamento dei dati, prima di qualunque render.
let _teamNomeCorrectionsCache = null, _teamNomeCorrectionsCacheTs = 0;
async function _leggiNomiSquadre() {
  if (_teamNomeCorrectionsCache && (Date.now() - _teamNomeCorrectionsCacheTs) < 5 * 60 * 1000) return _teamNomeCorrectionsCache;
  const { data, error } = await supabase.from('entity_overrides')
    .select('entity_id, new_value').eq('entity_type', 'team').eq('field', 'nome');
  if (error) throw error;
  const corrections = {};
  for (const r of (data || [])) {
    if (r.new_value) corrections[r.entity_id] = r.new_value;
  }
  _teamNomeCorrectionsCache = corrections;
  _teamNomeCorrectionsCacheTs = Date.now();
  return corrections;
}
app.get('/api/team-overrides/corrections', async (req, res) => {
  try { res.json({ corrections: await _leggiNomiSquadre() }); } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Registro delle modifiche ai profili (foto, dati, cover) ─────────────────
// Gli utenti pubblicano subito; l'admin le rivede dopo, da "Novità profili",
// e può approvarle o annullarle (si torna al valore precedente).
function _logProfileChange(req, c) {
  queries.logProfileChange({ user_id: req.user.id, role: req.user.role, ...c })
    .catch(e => console.warn('[profile_changes]', e.message));
}

// Di che profilo ha bisogno la persona collegata e se ha già la foto: serve al
// passo 2 dell'iscrizione e all'invito rivolto a chi è già iscritto.
app.get('/api/profile/completion', requireAuth, async (req, res) => {
  try {
    const { id, role } = req.user;
    let entity = null, collegamento = null; // collegamento: stato della richiesta (pending/rejected)
    if (role === 'atleta') {
      const p = await queries.getAthleteProfile(id);
      if (p && p.status !== 'active') collegamento = p.status;
      else if (p?.atleta_id) entity = { type: 'atleta', id: p.atleta_id, name: `${p.first_name || ''} ${p.last_name || ''}`.trim() || p.atleta_id.replace(/_/g, ' ') };
    } else if (role === 'team') {
      const p = await queries.getTeamProfile(id);
      if (p && p.status !== 'active') collegamento = p.status;
      else if (p?.team_id) entity = { type: 'team', id: p.team_id, name: p.team_name || p.team_id };
    } else if (role === 'media') {
      const p = await queries.getMediaProfileByUser(id);
      if (p) entity = { type: 'media', id: String(p.id), name: p.display_name, photo_url: p.cover_url || null };
      else if (await queries.getPendingMediaClaimByUser(id).catch(() => null)) collegamento = 'pending';
    } else if (role === 'genitore' || role === 'parente') {
      const links = await queries.getFamilyLinks(id).catch(() => []);
      if (links.some(l => l.status === 'pending')) collegamento = 'pending';
    }
    // Finché l'admin non approva, niente foto della scheda (il server la rifiuterebbe).
    if (!entity) return res.json({ role, entity: null, needs_photo: false, collegamento });
    if (entity.type !== 'media') entity.photo_url = await getEntityPhoto(entity.type, entity.id);
    res.json({ role, entity, needs_photo: !entity.photo_url });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/profile-changes', requireAdmin, async (req, res) => {
  try {
    const stato = ['nuovo', 'ok', 'annullato'].includes(req.query.stato) ? req.query.stato : null;
    const limit = Math.min(parseInt(req.query.limit, 10) || 100, 300);
    const [items, nuovi] = await Promise.all([queries.getProfileChanges(stato, limit), queries.countProfileChanges('nuovo')]);
    res.json({ items, nuovi: nuovi?.n || 0 });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/profile-changes/ok-tutti', requireAdmin, async (req, res) => {
  try {
    const items = await queries.getProfileChanges('nuovo', 500);
    for (const c of items) await queries.setProfileChangeStatus(c.id, 'ok', req.user.id);
    res.json({ ok: true, n: items.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/profile-changes/:id/ok', requireAdmin, async (req, res) => {
  try {
    const c = await queries.getProfileChange(parseInt(req.params.id, 10));
    if (!c) return res.status(404).json({ error: 'Modifica non trovata' });
    await queries.setProfileChangeStatus(c.id, 'ok', req.user.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// Annulla: rimette il valore che c'era prima (o toglie la foto se non ce n'era una).
app.post('/api/admin/profile-changes/:id/annulla', requireAdmin, async (req, res) => {
  try {
    const c = await queries.getProfileChange(parseInt(req.params.id, 10));
    if (!c) return res.status(404).json({ error: 'Modifica non trovata' });
    if (c.status === 'annullato') return res.json({ ok: true });
    if (c.kind === 'foto') {
      if (c.old_value) await queries.setEntityOverride({ entity_type: c.entity_type, entity_id: c.entity_id, field: 'photo_url', new_value: c.old_value, edited_by: req.user.id });
      else await queries.deleteEntityOverrideField(c.entity_type, c.entity_id, 'photo_url');
    } else if (c.kind === 'cover') {
      await queries.updateMediaProfileCover(parseInt(c.entity_id, 10), c.old_value || '');
    } else if (c.kind === 'dati') {
      const vecchi = JSON.parse(c.old_value || '{}');
      const att = (await queries.getUserDetails(c.user_id)) || {};
      const CAMPI = ['bio', 'location', 'instagram', 'facebook', 'strava', 'website', 'specialty', 'birth_year', 'favorite_team', 'staff_role', 'public_contact', 'favorite_rider'];
      const nuovo = { user_id: c.user_id };
      for (const f of CAMPI) nuovo[f] = f in vecchi ? vecchi[f] : (att[f] ?? '');
      await queries.upsertUserDetails(nuovo);
    } else {
      return res.status(400).json({ error: 'Questo tipo di modifica non si può annullare da qui' });
    }
    await queries.setProfileChangeStatus(c.id, 'annullato', req.user.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Popup d'iscrizione e imbuto ──────────────────────────────────────────────
// Il popup "Entra nel gruppo" si accende e si spegne da qui (kv_store 'join_popup')
// senza rilasciare nulla; 'pct' è la quota di visitatori che lo vede (rilascio
// graduale). L'imbuto conta solo eventi anonimi per giorno: nessun dato personale.
const _FUNNEL_EVENTI = ['popup_visto', 'popup_clic', 'registra_aperta', 'iscr_ruolo', 'iscr_dati', 'account_creato', 'collegato', 'passo2_aperto', 'foto_aggiunta', 'passo2_salvato'];
// Statistiche interne: ogni pagina aperta da un visitatore, senza cookie e senza dati personali.
// Il «visitatore unico» è un codice che cambia ogni giorno (IP + browser + sale segreto) e si butta dopo 2 giorni.
const _BOT_RE = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|whatsapp|telegram|curl|python|node-fetch|axios|monitor|uptime|ahrefs|semrush|pingdom|gtmetrix/i;
function _fonteDa(refHost) {
  const h = String(refHost || '').toLowerCase();
  if (!h) return 'Diretto';
  if (/google\./.test(h)) return 'Google';
  if (/bing\.|duckduckgo|yahoo|ecosia|brave\.|yandex|qwant/.test(h)) return 'Altri motori';
  if (/facebook|fb\.com|fb\.me|l\.facebook/.test(h)) return 'Facebook';
  if (/instagram/.test(h)) return 'Instagram';
  if (/whatsapp|wa\.me/.test(h)) return 'WhatsApp';
  if (/(^|\.)t\.co$|twitter|(^|\.)x\.com$/.test(h)) return 'X';
  if (/youtube|youtu\.be/.test(h)) return 'YouTube';
  if (/telegram|t\.me/.test(h)) return 'Telegram';
  return 'Altri siti';
}
app.post('/api/hit', async (req, res) => {
  try {
    const ua = String(req.headers['user-agent'] || '');
    if (!ua || _BOT_RE.test(ua)) return res.json({ ok: true });
    const ip = _clientIp(req);
    if (!_authHitOk(`hit|${ip}`, 600, _ORA)) return res.status(429).json({ ok: false });
    let page = String((req.body && req.body.page) || '').split('?')[0].slice(0, 120);
    if (page.startsWith('#')) page = page.slice(1);
    if (!page.startsWith('/')) page = '/' + page;
    if (/^\/(admin|reset|login|register|completa)/i.test(page)) page = '/' + page.split('/')[1].toLowerCase();
    if (page.length > 1) page = page.replace(/\/+$/, '');
    const nuova = !!(req.body && req.body.nuova);
    const fonte = nuova ? _fonteDa(String((req.body && req.body.ref) || '').slice(0, 120)) : null;
    const device = /iPad|Tablet/i.test(ua) ? 'Tablet' : /Mobi|Android|iPhone/i.test(ua) ? 'Telefono' : 'Computer';
    const day = new Date().toISOString().slice(0, 10);
    const hash = require('crypto').createHash('sha256').update(`${ip}|${ua}|${day}|${JWT_SECRET}`).digest('hex').slice(0, 24);
    await queries.recordHit({ hash, page, fonte, device, nuovaSessione: nuova });
    res.json({ ok: true });
  } catch (e) { res.json({ ok: false }); }
});
app.post('/api/admin/analytics/import-ga', requireAdmin, async (req, res) => {
  try {
    const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows.slice(0, 2000) : [];
    const ok = rows.filter(r => ['giorno', 'pagina', 'fonte'].includes(r.kind) && typeof r.key === 'string' && r.key.length <= 200);
    await queries.importGaStorico(ok);
    res.json({ ok: true, importate: ok.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/admin/analytics', requireAdmin, async (req, res) => {
  try { res.json(await queries.getAnalytics(req.query.days)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/track', async (req, res) => {
  const ev = String((req.body && req.body.e) || '');
  if (!_FUNNEL_EVENTI.includes(ev)) return res.status(400).json({ ok: false });
  if (!_authHitOk(`track|${_clientIp(req)}`, 200, _ORA)) return res.status(429).json({ ok: false });
  queries.trackFunnelEvent(ev).catch(() => {});
  res.json({ ok: true });
});
let _joinCfgCache = null, _joinCfgTs = 0;
async function _joinPopupCfg(fresco) {
  if (!fresco && _joinCfgCache && Date.now() - _joinCfgTs < 60000) return _joinCfgCache;
  const v = await kvRead('join_popup', null);
  _joinCfgCache = { on: !!(v && v.on), pct: Math.max(0, Math.min(100, parseInt(v && v.pct, 10) || 0)) };
  _joinCfgTs = Date.now();
  return _joinCfgCache;
}
app.get('/api/public/join-popup', async (req, res) => {
  try { res.set('Cache-Control', 'public, max-age=60'); res.json(await _joinPopupCfg()); }
  catch { res.json({ on: false, pct: 0 }); }
});
app.get('/api/admin/join-popup', requireAdmin, async (req, res) => {
  try { res.json(await _joinPopupCfg(true)); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/join-popup', requireAdmin, async (req, res) => {
  try {
    const on = !!(req.body && req.body.on);
    const pct = Math.max(0, Math.min(100, parseInt(req.body && req.body.pct, 10) || 0));
    await kvWrite('join_popup', { on, pct, by: req.user.id, at: new Date().toISOString() });
    _joinCfgCache = null;
    res.json({ ok: true, on, pct });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// ── Road to Pro: passaggi annunciati inseriti a mano ──
// La pagina /road-to-pro usa i registri UCI (data/road-to-pro.json) e i passaggi annunciati
// dai giornali (data/road-to-pro-annunciati.json). Qui l'admin aggiunge quelli che conosce
// prima che escano i registri, o nasconde una riga annunciata sbagliata (kv_store 'road_to_pro_manuali').
const _RTP_KEY = 'road_to_pro_manuali';
const _RTP_LIV = ['WT', 'PRO', 'CT'];
function _rtpTesto(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max); }
function _rtpRiga(b) {
  b = b || {};
  const a = parseInt(b.a, 10), n = _rtpTesto(b.n, 80), s = _rtpTesto(b.s, 80), da = _rtpTesto(b.da, 80);
  const l = _rtpTesto(b.l, 3).toUpperCase(), dl = _rtpTesto(b.dl, 3).toUpperCase(), t = _rtpTesto(b.t, 1), g = b.g === 'F' ? 'F' : 'M';
  if (!(a >= 2000 && a <= 2100)) throw new Error('Anno non valido');
  if (n.length < 3 || !s) throw new Error('Servono il nome e la squadra di arrivo');
  if (!_RTP_LIV.includes(l)) throw new Error('Livello non valido');
  if (dl && !_RTP_LIV.includes(dl)) throw new Error('Livello di partenza non valido');
  if (!['p', 'g', 's'].includes(t)) throw new Error('Tipo non valido');
  const id = _rtpTesto(b.id, 80).toUpperCase();
  if (id && !/^[A-Z0-9_]{2,80}$/.test(id)) throw new Error('Id atleta non valido');
  const f = _rtpTesto(b.f, 300);
  if (f && !/^https:\/\/[^\s"']+$/.test(f)) throw new Error('La fonte deve essere un indirizzo https');
  const r = { k: 'm' + require('crypto').randomBytes(5).toString('hex'), a, n, g, l, s, t };
  if (da) r.da = da;
  if (dl) r.dl = dl;
  if (id) r.id = id;
  if (f) r.f = f;
  return r;
}
async function _rtpDati() {
  const v = await kvRead(_RTP_KEY, null);
  return { righe: Array.isArray(v && v.righe) ? v.righe : [], nascosti: Array.isArray(v && v.nascosti) ? v.nascosti : [] };
}
app.get('/api/public/road-to-pro', async (req, res) => {
  try { res.set('Cache-Control', 'public, max-age=60'); res.json(await _rtpDati()); }
  catch { res.json({ righe: [], nascosti: [] }); }
});
app.post('/api/admin/road-to-pro', requireAdmin, async (req, res) => {
  try {
    let r;
    try { r = _rtpRiga(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
    const d = await _rtpDati();
    if (d.righe.length >= 500) return res.status(400).json({ error: 'Troppe righe: togline qualcuna' });
    d.righe.push(r);
    await kvWrite(_RTP_KEY, { ...d, by: req.user.id, at: new Date().toISOString() });
    res.json({ ok: true, riga: r });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// toglie una riga inserita a mano, oppure nasconde una riga annunciata del file
app.delete('/api/admin/road-to-pro/:k', requireAdmin, async (req, res) => {
  try {
    const k = String(req.params.k || '').slice(0, 40);
    if (!/^[a-z0-9_-]{2,40}$/i.test(k)) return res.status(400).json({ error: 'Chiave non valida' });
    const d = await _rtpDati();
    const prima = d.righe.length;
    d.righe = d.righe.filter(r => r.k !== k);
    if (d.righe.length === prima && !d.nascosti.includes(k)) d.nascosti.push(k);
    await kvWrite(_RTP_KEY, { ...d, by: req.user.id, at: new Date().toISOString() });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/admin/funnel', requireAdmin, async (req, res) => {
  try {
    const days = Math.max(1, Math.min(180, parseInt(req.query.days, 10) || 30));
    const [rows, nuovi, cfg] = await Promise.all([queries.getFunnel(days), queries.countUsersSince(days), _joinPopupCfg(true)]);
    const eventi = Object.fromEntries(_FUNNEL_EVENTI.map(e => [e, 0]));
    for (const r of rows) if (r.event in eventi) eventi[r.event] = r.n;
    res.json({ days, eventi, nuovi_utenti: nuovi?.n || 0, popup: cfg });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Segnale di presenza degli iscritti (ogni ~30 s mentre la pagina è aperta e visibile)
const _presenzaUltimo = new Map();
app.post('/api/presence', requireAuth, async (req, res) => {
  try {
    const uid = req.user.id;
    const now = Date.now();
    if (now - (_presenzaUltimo.get(uid) || 0) < 4000) return res.json({ ok: true });
    _presenzaUltimo.set(uid, now);
    if (_presenzaUltimo.size > 5000) _presenzaUltimo.clear();
    let page = String(req.body?.page || '').split('?')[0].slice(0, 200);
    if (!page.startsWith('/') && !page.startsWith('#')) page = '';
    if (/reset|token|password/i.test(page)) page = '';
    const title = String(req.body?.title || '').slice(0, 160);
    await queries.touchPresence(uid, page || null);
    if (page) {
      const last = await queries.getLastUserPage(uid);
      if (!last || last.page !== page) await queries.logUserPage(uid, page, title);
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/users/:id/pagine', requireAdmin, async (req, res) => {
  try { res.json({ pagine: await queries.getUserPages(parseInt(req.params.id, 10)) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/users', requireAdmin, async (req, res) => {
  try {
    const users = await queries.getAllUsers();
    const schede = [...new Set(users.flatMap(u => [((u.athlete_links || [])[0] || {}).atleta_id, ((u.team_links || [])[0] || {}).team_id]).filter(Boolean))];
    const [fotoKeys, covers, dettagli, presenze] = await Promise.all([
      queries.getPhotoOverrideKeysFor(schede).catch(() => []),
      queries.getMediaCoverByUser().catch(() => []),
      queries.getUserDetailsFilledIds().catch(() => []),
      queries.getPresenceAll().catch(() => []),
    ]);
    const presBy = new Map(presenze.map(p => [p.user_id, p]));
    for (const u of users) { const p = presBy.get(u.id); u.presenza = p ? { last_seen: p.last_seen, visits: p.visits, total_seconds: p.total_seconds, last_page: p.last_page } : null; }
    const foto = new Set(fotoKeys.map(r => `${r.entity_type}:${r.entity_id}`));
    const coverBy = new Map(covers.map(r => [r.user_id, r.cover_url]));
    const dett = new Set(dettagli.map(r => r.user_id));
    // completamento: collegato (profilo/atleti legati), foto, dati. null = non applicabile al ruolo
    for (const u of users) {
      let collegato = null, fotoOk = null;
      if (u.role === 'atleta') { const l = (u.athlete_links || [])[0]; collegato = !!(l && l.atleta_id); fotoOk = collegato ? foto.has(`atleta:${l.atleta_id}`) : false; }
      else if (u.role === 'team') { const l = (u.team_links || [])[0]; collegato = !!(l && l.team_id); fotoOk = collegato ? foto.has(`team:${l.team_id}`) : false; }
      else if (u.role === 'media') { collegato = coverBy.has(u.id); fotoOk = !!coverBy.get(u.id); }
      else if (u.role === 'genitore' || u.role === 'parente') { collegato = (u.family_links || []).length > 0; }
      u.completamento = { collegato, foto: fotoOk, dati: dett.has(u.id) };
    }
    res.json({ users });
  }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Titoli di Campione Regionale — a differenza del Campionato Italiano
// (rilevabile in automatico dal nome gara, vedi isCampIt lato client), chi
// vince la gara regionale non è sempre il campione regionale titolato
// (categorie/annate di nascita, selezioni ecc.): va assegnato a mano da un
// admin, poi il badge appare da solo sul profilo di chi è in questa tabella.
let _regionalChampionsCache = null, _regionalChampionsCacheTs = 0;
app.get('/api/regional-champions', async (req, res) => {
  try {
    if (_regionalChampionsCache && (Date.now() - _regionalChampionsCacheTs) < 5 * 60 * 1000) {
      return res.json({ titles: _regionalChampionsCache });
    }
    const { data, error } = await supabase.from('regional_champion_titles')
      .select('id, atleta_id, anno, categoria, disciplina, regione, note, gara_id, atleta_nome, fascia').order('anno', { ascending: false });
    if (error) throw error;
    _regionalChampionsCache = data || [];
    _regionalChampionsCacheTs = Date.now();
    res.json({ titles: _regionalChampionsCache });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/regional-champions', requireAdmin, async (req, res) => {
  try {
    const { atleta_id, anno, categoria, disciplina, regione, note, gara_id, atleta_nome, fascia } = req.body || {};
    if (!atleta_id || !anno || !categoria) return res.status(400).json({ error: 'atleta_id, anno e categoria sono obbligatori' });
    const DISCIPLINE = ['STRADA', 'CRONOMETRO', 'CRONOMETRO A SQUADRE', 'CRONOSCALATA', 'CICLOCROSS'];
    const disc = DISCIPLINE.includes(String(disciplina || '').toUpperCase()) ? String(disciplina).toUpperCase() : 'STRADA';
    // Una gara può avere PIÙ campioni (1° e 2° anno, Under 23 ed Elite, più regioni): un nuovo titolo si aggiunge
    // agli altri. Si riscrive solo quello dello stesso atleta nella stessa gara; gli errori si tolgono con la ✕.
    const fas = ['UNDER23', 'ELITE'].includes(String(fascia || '').toUpperCase()) ? String(fascia).toUpperCase() : null;
    const reg = (regione || '').trim() || null;
    if (gara_id) {
      const { error: delErr } = await supabase.from('regional_champion_titles').delete().eq('gara_id', gara_id).eq('atleta_id', atleta_id);
      if (delErr) throw delErr;
    }
    const { error } = await supabase.from('regional_champion_titles')
      .insert({ atleta_id, anno: parseInt(anno, 10), categoria, disciplina: disc, regione: reg, note: note || null, gara_id: gara_id || null, atleta_nome: atleta_nome || null, fascia: fas, created_by: req.user.id });
    if (error) throw error;
    _regionalChampionsCache = null;
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/admin/regional-champions/:id', requireAdmin, async (req, res) => {
  try {
    const { error } = await supabase.from('regional_champion_titles').delete().eq('id', parseInt(req.params.id, 10));
    if (error) throw error;
    _regionalChampionsCache = null;
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Storico squadre: coda di conferma per i collegamenti anno-per-anno
// proposti da server/detect-team-lineage.js (vedi migrazione team_lineage
// in db.js) — mai auto-collegati, un admin conferma/rifiuta ogni proposta.
app.get('/api/admin/team-lineage', requireAdmin, async (req, res) => {
  try {
    const status = ['pending', 'confirmed', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
    res.json({ items: await queries.getTeamLineageByStatus(status) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/team-lineage/:id/confirm', requireAdmin, async (req, res) => {
  try { await queries.reviewTeamLineage(parseInt(req.params.id, 10), 'confirmed', req.user.id); _teamLineageCache = null; res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/team-lineage/:id/reject', requireAdmin, async (req, res) => {
  try { await queries.reviewTeamLineage(parseInt(req.params.id, 10), 'rejected', req.user.id); _teamLineageCache = null; res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Omonimi: schede ciclismo.info ancora unite sotto lo stesso atleta_id ────
// L'admin vede per ogni profilo con più schede se è la stessa persona (la
// federazione ha due schede) o persone diverse, con le prove ricavate dai
// piazzamenti (server/omonimi-analisi.js). Le decisioni stanno in kv_store
// ('omonimi_decisioni'); gli anni di nascita di ciclismo.info in 'omonimi_anni'.
const OMO = require('./omonimi-analisi');
let _omoCache = null;
async function kvRead(key, def) {
  const { data } = await supabase.from('kv_store').select('value').eq('key', key).maybeSingle();
  return data?.value ?? def;
}
async function kvWrite(key, value) {
  const { error } = await supabase.from('kv_store').upsert({ key, value, updated_at: new Date().toISOString() });
  if (error) throw error;
}
async function omoFetchAll(table, select, order, extra) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    let q = supabase.from(table).select(select).order(order).range(from, from + 999);
    if (extra) q = extra(q);
    const { data, error } = await q;
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}
// L'analisi legge ~20.000 schede e i risultati dei gruppi a blocchi: decine di letture del database in fila.
// (05/12/2026) Una sola analisi alla volta; il risultato vale 6 ore e, scaduto, si usa ancora mentre si rifa
// in sottofondo: prima ogni apertura della dashboard dopo 10 minuti la rifaceva da capo e rallentava tutto il sito.
let _omoInCorso = null;
function omoBuild() {
  if (_omoCache && Date.now() - _omoCache.at < 6 * 3600 * 1000) return Promise.resolve(_omoCache.items);
  if (!_omoInCorso) _omoInCorso = omoCalcola().finally(() => { _omoInCorso = null; });
  if (_omoCache) { _omoInCorso.catch(() => {}); return Promise.resolve(_omoCache.items); }
  return _omoInCorso;
}
async function omoCalcola() {
  const ath = await omoFetchAll('ciclismo_athletes', 'ciclismo_id, atleta_id, nome_completo', 'ciclismo_id');
  const gruppi = new Map();
  for (const a of ath) {
    if (!a.atleta_id || /_(19|20)\d\d$/.test(a.atleta_id)) continue;
    if (!gruppi.has(a.atleta_id)) gruppi.set(a.atleta_id, []);
    gruppi.get(a.atleta_id).push(a);
  }
  const multi = [...gruppi.entries()].filter(([, v]) => v.length > 1);
  const byCid = new Map();
  for (let i = 0; i < multi.length; i += 30) {
    const chunk = multi.slice(i, i + 30).map(([id]) => id);
    const rows = await omoFetchAll('ciclismo_results', 'id, ciclismo_id, stagione, categoria, team, data, nome_gara, posizione', 'id', q => q.in('atleta_id', chunk));
    for (const r of rows) { if (!byCid.has(r.ciclismo_id)) byCid.set(r.ciclismo_id, []); byCid.get(r.ciclismo_id).push(r); }
  }
  const anni = await kvRead('omonimi_anni', {});
  const items = multi.map(([id, schede]) => {
    const sum = schede.map(a => OMO.riassumiScheda(a.ciclismo_id, byCid.get(a.ciclismo_id) || [], anni[a.ciclismo_id]));
    const v = OMO.valutaGruppo(sum);
    return {
      id, nome: schede[0].nome_completo, verdetto: v.verdetto, gruppi: v.gruppi,
      schede: sum.map(s => ({ cid: s.cid, anno: s.anno, stima: s.stimaNascita, gare: s.gare, da: s.da, a: s.a, cats: s.cats, teams: s.teams })),
      coppie: v.coppie.filter(c => c.motivi.length).map(c => ({ a: c.a, b: c.b, score: c.score, motivi: c.motivi.map(m => m.t) })),
    };
  });
  _omoCache = { at: Date.now(), items };
  return items;
}
const omoKey = it => it.schede.map(s => s.cid).sort().join(',');
const omoRiscontriKey = it => require('crypto').createHash('sha256')
  .update(JSON.stringify(it.coppie))
  .digest('hex');

// solo il numero da verificare, per la dashboard: non aspetta l'analisi (se non e pronta la avvia e risponde null)
app.get('/api/admin/omonimi/conteggio', requireAdmin, async (req, res) => {
  try {
    if (!_omoCache) { omoBuild().catch(() => {}); return res.json({ n: null }); }
    const items = await omoBuild(), dec = await kvRead('omonimi_decisioni', {});
    res.json({ n: items.filter(it => !(dec[it.id]?.key === omoKey(it)) && it.verdetto !== 'stessa').length });
  } catch (e) { res.status(500).json({ error: 'non disponibile' }); }
});

// ── Posizioni mancanti negli ordini d'arrivo (server/posizioni-mancanti.js) ──
// Stagione in corso, strada e ciclocross. "Non manca nessuno" resta in kv_store 'posizioni_mancanti_viste'.
const POSM = require('./posizioni-mancanti');
async function _posizioniMancanti({ fresh = false } = {}) {
  const idx = await readDataJsonFromGH('ciclocross/index.json', { fresh });
  if (!idx?.current) throw new Error('dati del ciclocross non disponibili');
  const [cal, res0, strada, manuali, viste] = await Promise.all([
    readDataJsonFromGH(`ciclocross/${idx.current}/calendar.json`, { fresh }), readDataJsonFromGH(`ciclocross/${idx.current}/results.json`, { fresh }),
    readDataJsonFromGH('posizioni_mancanti.json', { fresh }), queries.getAllManualResults(), kvRead('posizioni_mancanti_viste', {}),
  ]);
  if (!cal || !res0) throw new Error('dati del ciclocross non disponibili');
  const res = await _cxRigheManuali(cal, res0, { aggiornaFirma: false });
  return POSM.dividi([...POSM.mancantiCx(cal, res), ...POSM.mancantiStrada(strada, manuali)], viste);
}
// Dopo ogni giro dati: avviso agli admin solo per le gare con posti vuoti non ancora segnalati
async function _avvisaPosizioniMancanti() {
  const { aperte } = await _posizioniMancanti({ fresh: true });
  const gia = await kvRead('posizioni_mancanti_avvisi', {});
  const nuove = aperte.filter(x => gia[x.chiave] !== POSM.firma(x));
  const ora = Object.fromEntries(aperte.map(x => [x.chiave, POSM.firma(x)]));
  if (JSON.stringify(ora) !== JSON.stringify(gia)) await kvWrite('posizioni_mancanti_avvisi', ora);
  if (!nuove.length) return;
  const n = nuove.reduce((s, x) => s + x.mancanti.length, 0), x = nuove[0];
  await notifyAdmins({
    title: `🕳️ ${n === 1 ? 'Manca un corridore' : `Mancano ${n} corridori`} in classifica`,
    body: `${x.nome} (${x.cat.replace('_', ' ')}): ${x.mancanti.slice(0, 6).map(p => p + '°').join(', ')}${nuove.length > 1 ? ` · e altre ${nuove.length - 1} classifiche` : ''}`,
    url: '/#/admin?tab=posizioni-mancanti',
  });
}
app.get('/api/admin/posizioni-mancanti', requireAdmin, async (req, res) => {
  try { res.json(await _posizioniMancanti()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/posizioni-mancanti', requireAdmin, async (req, res) => {
  try {
    const { chiave, azione } = req.body || {};
    if (!['ok', 'riapri'].includes(azione)) return res.status(400).json({ error: 'azione non valida' });
    const { aperte, viste } = await _posizioniMancanti();
    const x = [...aperte, ...viste].find(v => v.chiave === chiave);
    if (!x) return res.status(404).json({ error: 'classifica non trovata' });
    const v = await kvRead('posizioni_mancanti_viste', {});
    if (azione === 'ok') v[chiave] = POSM.firma(x); else delete v[chiave];
    await kvWrite('posizioni_mancanti_viste', v);
    res.json(await _posizioniMancanti());
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/omonimi', requireAdmin, async (req, res) => {
  try {
    const [items, dec] = await Promise.all([omoBuild(), kvRead('omonimi_decisioni', {})]);
    const out = items.map(it => {
      const decisione = dec[it.id]?.key === omoKey(it) ? dec[it.id] : null;
      const decisioneDaRivedere = decisione?.esito === 'stessa' && it.verdetto === 'diverse'
        && decisione.riscontri !== omoRiscontriKey(it);
      return { ...it, decisione, decisioneDaRivedere };
    });
    res.json({ items: out });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Conserva i riscontri esaminati. Il profilo torna in coda se cambiano le
// schede o se emergono contraddizioni diverse da quelle già esaminate.
app.post('/api/admin/omonimi/:id/stessa', requireAdmin, async (req, res) => {
  try {
    const items = await omoBuild();
    const dec = await kvRead('omonimi_decisioni', {});
    const adesso = new Date().toISOString();
    const tutti = req.params.id === '*';
    let n = 0;
    for (const it of items) {
      if (tutti ? (it.verdetto !== 'stessa' || (dec[it.id] && dec[it.id].key === omoKey(it))) : it.id !== req.params.id) continue;
      dec[it.id] = {
        key: omoKey(it), esito: 'stessa', by: req.user.id, at: adesso, auto: tutti,
        riscontri: !tutti && it.verdetto === 'diverse' ? omoRiscontriKey(it) : undefined,
      };
      n++;
    }
    if (!n && !tutti) return res.status(404).json({ error: 'Profilo non trovato' });
    if (n) await kvWrite('omonimi_decisioni', dec);
    res.json({ ok: true, n });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/omonimi/:id/riapri', requireAdmin, async (req, res) => {
  try {
    const dec = await kvRead('omonimi_decisioni', {});
    delete dec[req.params.id];
    await kvWrite('omonimi_decisioni', dec);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// "Persona diversa": le schede indicate diventano un nuovo atleta_id
// <ID>_<anno di nascita> (stessa convenzione delle divisioni fatte finora).
// Righe PCS, override e profili utente restano sull'id originale: vengono
// solo contati e segnalati, si sistemano a mano.
const OMO_CAT = { ESORDIENTI1: 'ES1_M', ESORDIENTI2: 'ES2_M', ALLIEVI: 'AL_M', JUNIORES: 'JUN_M', ELITE_UNDER23: 'ELI_M', DONNE_ESORDIENTI: 'AL_F', DONNE_ALLIEVE: 'AL_F', DONNE_JUNIORES: 'JUN_F' };
app.post('/api/admin/omonimi/:id/dividi', requireAdmin, async (req, res) => {
  try {
    const id = req.params.id;
    const cids = [...new Set((req.body.cids || []).map(String))];
    const anno = parseInt(req.body.anno, 10);
    if (!cids.length || !(anno >= 1940 && anno <= new Date().getFullYear())) return res.status(400).json({ error: 'Servono le schede e un anno di nascita valido' });
    const { data: ath, error } = await supabase.from('ciclismo_athletes').select('ciclismo_id, atleta_id, nome_completo').eq('atleta_id', id);
    if (error) throw error;
    const ids = new Set((ath || []).map(a => String(a.ciclismo_id)));
    if (!cids.every(c => ids.has(c))) return res.status(400).json({ error: 'Una scheda non appartiene a questo profilo' });
    if (cids.length >= ids.size) return res.status(400).json({ error: 'Almeno una scheda deve restare sul profilo originale' });
    const nuovo = `${id}_${anno}`;
    const { data: esiste } = await supabase.from('ciclismo_athletes').select('ciclismo_id').eq('atleta_id', nuovo).limit(1);
    if (esiste && esiste.length) return res.status(409).json({ error: `L'id ${nuovo} esiste già` });
    for (const t of ['ciclismo_athletes', 'ciclismo_results', 'ciclismo_gara_media']) {
      const { error: e } = await supabase.from(t).update({ atleta_id: nuovo }).in('ciclismo_id', cids);
      if (e && t !== 'ciclismo_gara_media') throw e;
    }
    // profilo base, come fa backfill-split-manual-athletes.js
    const { data: last } = await supabase.from('ciclismo_results').select('team, categoria, stagione').eq('atleta_id', nuovo).order('stagione', { ascending: false }).limit(1).maybeSingle();
    const nome = (ath.find(a => cids.includes(String(a.ciclismo_id))) || ath[0]).nome_completo || id.replace(/_/g, ' ');
    const parts = String(nome).trim().split(/\s+/);
    const genere = /DONNE/i.test(last?.categoria || '') ? 'F' : 'M';
    const team = last?.team || null;
    await supabase.from('manual_athletes').upsert({
      atleta_id: nuovo, cognome: parts[0] || nome, nome: parts.slice(1).join(' ') || '-',
      team_id: team ? team.trim().toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') : null,
      team, categoria: OMO_CAT[last?.categoria] || (genere === 'F' ? 'AL_F' : 'AL_M'), genere, created_by: null, source: 'ciclismo_info',
    }, { onConflict: 'atleta_id', ignoreDuplicates: true });
    const rimaste = {};
    for (const [t, col] of [['pcs_results', 'atleta_id'], ['pcs_team_history', 'atleta_id'], ['pcs_gara_results', 'atleta_id'], ['entity_overrides', 'entity_id']]) {
      const { count } = await supabase.from(t).select('*', { count: 'exact', head: true }).eq(col, id);
      if (count) rimaste[t] = count;
    }
    _omoCache = null;
    res.json({ ok: true, nuovo, rimaste });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Albo d'oro: decisioni dell'admin sulle gare dal nome simile ─────────────
// scripts/build_race_series.py unisce da solo i casi sicuri; le coppie dubbie
// (data/albo/review.json) le decide un admin: "stessa gara" le unisce, "gare
// diverse" le toglie dalla coda. Le decisioni stanno in kv_store ('albo_manual')
// e il sito le applica al volo sopra le serie già costruite.
const ALBO_MANUAL_PATH = path.join(__dirname, '../data/albo_manual_runtime.json');
async function readAlboManual() {
  if (supabase) {
    const { data, error } = await supabase.from('kv_store').select('value').eq('key', 'albo_manual').maybeSingle();
    if (error) console.error('[albo-manual] read error:', error.message);
    return data?.value || { merges: [], distinct: [] };
  }
  try { return JSON.parse(fs.readFileSync(ALBO_MANUAL_PATH, 'utf8')); } catch { return { merges: [], distinct: [] }; }
}
async function writeAlboManual(obj) {
  if (supabase) {
    const { error } = await supabase.from('kv_store').upsert({ key: 'albo_manual', value: obj, updated_at: new Date().toISOString() });
    if (error) throw new Error('Supabase write error: ' + error.message);
    return;
  }
  fs.writeFileSync(ALBO_MANUAL_PATH, JSON.stringify(obj, null, 2));
}
let _alboManualCache = null, _alboManualCacheTs = 0;
app.get('/api/data/albo-manual', async (req, res) => {
  try {
    if (!_alboManualCache || (Date.now() - _alboManualCacheTs) > 300000) { _alboManualCache = await readAlboManual(); _alboManualCacheTs = Date.now(); }
    res.set('Cache-Control', 'public, max-age=120');
    res.json(_alboManualCache);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/albo-manual', requireAdmin, async (req, res) => {
  try {
    const { a, b, g, decision } = req.body || {};
    const band = ['ELI', 'JUN', 'AL', 'ES', ''].includes(req.body && req.body.band) ? (req.body.band || '') : '';
    if (!a || !b || !['M', 'F'].includes(g) || !['merge', 'distinct', 'undo'].includes(decision)) return res.status(400).json({ error: 'Dati non validi' });
    const cur = await readAlboManual();
    const same = x => x.g === g && (x.band || '') === band && ((x.a === a && x.b === b) || (x.a === b && x.b === a));
    cur.merges = (cur.merges || []).filter(x => !same(x));
    cur.distinct = (cur.distinct || []).filter(x => !same(x));
    if (decision === 'merge') cur.merges.push({ a, b, g, band });
    if (decision === 'distinct') cur.distinct.push({ a, b, g, band });
    await writeAlboManual(cur);
    _alboManualCache = cur; _alboManualCacheTs = Date.now();
    res.json({ ok: true, merges: cur.merges.length, distinct: cur.distinct.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

const VALID_ROLES = ['atleta', 'team', 'genitore', 'parente', 'appassionato', 'media', 'admin'];

// Cambio ruolo utente (admin)
async function _adminSetUserRole(req, res) {
  try {
    const userId = parseInt(req.params.id, 10);
    if (!userId) return res.status(400).json({ error: 'ID utente non valido' });
    const { role } = req.body || {};
    if (!VALID_ROLES.includes(role)) return res.status(400).json({ error: 'Ruolo non valido' });
    if (userId === req.user.id) return res.status(400).json({ error: 'Non puoi modificare il tuo stesso ruolo' });
    const updated = await queries.updateUserRole(userId, role);
    if (!updated) return res.status(404).json({ error: 'Utente non trovato' });
    _authDimentica(userId); // il nuovo ruolo vale subito, anche per i token già emessi
    res.json({ ok: true, user: updated });
  } catch (e) { res.status(500).json({ error: e.message }); }
}
app.patch('/api/admin/users/:id', requireAdmin, _adminSetUserRole);
app.post('/api/admin/users/:id/role', requireAdmin, _adminSetUserRole);

// Crea account di prova puliti, uno per ruolo (admin).
// I profili fasulli da collegare sono in data/extra_roster.json (atleti/team)
// e in media_profiles (xpix, canali video) — creati da ensureScraperMediaProfiles().
app.post('/api/admin/seed-test-accounts', requireAdmin, async (req, res) => {
  try {
    const password = (req.body?.password || 'Prova2026!').toString();
    if (password.length < 6) return res.status(400).json({ error: 'Password troppo corta (min 6)' });
    const hash = bcrypt.hashSync(password, 10);
    const accounts = [
      { email: 'prova-atleta@italiacrit.test',      role: 'atleta',      display_name: 'Prova Atleta'      },
      { email: 'prova-team@italiacrit.test',         role: 'team',        display_name: 'Prova Team'        },
      { email: 'prova-media-foto@italiacrit.test',   role: 'media',       display_name: 'Prova Media Foto'  },
      { email: 'prova-media-video@italiacrit.test',  role: 'media',       display_name: 'Prova Media Video' },
      { email: 'prova-genitore@italiacrit.test',     role: 'genitore',    display_name: 'Prova Genitore'    },
      { email: 'prova-parente@italiacrit.test',      role: 'parente',     display_name: 'Prova Parente'     },
      { email: 'prova-appassionato@italiacrit.test', role: 'appassionato',display_name: 'Prova Appassionato'},
    ];
    const results = [];
    for (const a of accounts) {
      const existing = await queries.getUserByEmail(a.email);
      if (!existing) await queries.createUser({ email: a.email, password: hash, role: a.role, display_name: a.display_name });
      results.push({ email: a.email, role: a.role, created: !existing });
    }
    res.json({
      ok: true, password, accounts: results,
      note: 'Profili fasulli da collegare: atleti "Prova" nel Team di Prova ASD (cerca "prova" o "rossi"); profili media: xpix.it, canali YouTube.',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Eliminazione utente (admin)
app.delete('/api/admin/users/:id', requireAdmin, async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    if (!userId) return res.status(400).json({ error: 'ID utente non valido' });
    if (userId === req.user.id) return res.status(400).json({ error: 'Non puoi eliminare il tuo stesso account' });
    await queries.deleteUser(userId);
    _authDimentica(userId);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/pending', requireAdmin, async (req, res) => {
  try { res.json({ pending: await queries.getPendingProfiles() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Si decidono solo richieste ancora in attesa: 404 se già decisa o inesistente
// (un doppio clic o due schede aperte non cambiano una decisione già presa).
app.post('/api/admin/approve', requireAdmin, async (req, res) => {
  try {
    const { type } = req.body || {};
    const id = parseInt(req.body?.id, 10);
    if (!id) return res.status(400).json({ error: 'ID non valido' });
    let fatto;
    if      (type === 'athlete')     fatto = await queries.approveAthleteProfile(id);
    else if (type === 'team')        fatto = await queries.approveTeamProfile(id);
    else if (type === 'family')      fatto = await queries.approveFamilyLink(id);
    else if (type === 'media')       fatto = await queries.approveMediaProfile(id);
    else if (type === 'media_claim') fatto = await queries.approveMediaClaim(id);
    else return res.status(400).json({ error: 'Tipo non valido' });
    if (!fatto) return res.status(404).json({ error: 'Richiesta già decisa o non trovata' });
    if (type === 'athlete') { _manualAthletesCache = null; _manualAthletesTs = 0; } // l'atleta creato a mano diventa pubblico
    res.json({ ok: true });
  } catch (e) {
    if (/già/.test(e.message)) return res.status(409).json({ error: e.message });
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/admin/reject', requireAdmin, async (req, res) => {
  try {
    const { type } = req.body || {};
    const id = parseInt(req.body?.id, 10);
    if (!id) return res.status(400).json({ error: 'ID non valido' });
    let fatto;
    if      (type === 'athlete')     fatto = await queries.rejectAthleteProfile(id);
    else if (type === 'team')        fatto = await queries.rejectTeamProfile(id);
    else if (type === 'family')      fatto = await queries.rejectFamilyLink(id);
    else if (type === 'media')       fatto = await queries.rejectMediaProfile(id);
    else if (type === 'media_claim') fatto = await queries.rejectMediaClaim(id);
    else return res.status(400).json({ error: 'Tipo non valido' });
    if (!fatto) return res.status(404).json({ error: 'Richiesta già decisa o non trovata' });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/overrides', requireAdmin, async (req, res) => {
  try {
    res.json({
      gare:      await queries.getAllGaraOverrides(),
      risultati: await queries.getAllRisultatoOverrides(),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/override/gara', requireAdmin, async (req, res) => {
  try {
    const { gara_id, field, old_value, new_value } = req.body;
    if (!gara_id || !field) return res.status(400).json({ error: 'Campi mancanti' });
    await queries.setGaraOverride({ gara_id, field, old_value: old_value ?? null, new_value, edited_by: req.user.id });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/override/risultato', requireAdmin, async (req, res) => {
  try {
    const { risultato_key, field, old_value, new_value } = req.body;
    if (!risultato_key || !field) return res.status(400).json({ error: 'Campi mancanti' });
    await queries.setRisultatoOverride({ risultato_key, field, old_value: old_value ?? null, new_value, edited_by: req.user.id });
    _risultatoCorrectionsCache = null;
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/gara-overrides/:gara_id', requireAdmin, async (req, res) => {
  try { res.json({ overrides: await queries.getGaraOverrides(req.params.gara_id) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/override/entity', requireAdmin, async (req, res) => {
  try {
    const { entity_type, entity_id, field, new_value } = req.body;
    if (!entity_type || !entity_id || !field) return res.status(400).json({ error: 'Campi mancanti' });
    if (entity_type === 'gara' && field === 'tipo_manifestazione' && !/^(?:regionale|nazionale|internazionale|campionato_regionale|campionato_italiano)(?:\|[1-4])?$/.test(new_value)) {
      return res.status(400).json({ error: 'Tipologia di gara non valida' });
    }
    await queries.setEntityOverride({ entity_type, entity_id, field, new_value, edited_by: req.user.id });
    if (entity_type === 'gara' && GARA_ENTITY_OV_FIELDS.includes(field)) {
      _garaCorrectionsCache = null;
      if (field === 'tipo_manifestazione') _cxTutteCache.rows = null;
    }
    if (entity_type === 'team' && field === 'nome') _teamNomeCorrectionsCache = null;

    // Sincronizza extra_roster.json per nomi team e team_id atleti
    const rosterPath = path.join(__dirname, '..', 'data', 'extra_roster.json');
    try {
      const roster = JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
      if (entity_type === 'team' && field === 'nome' && roster[entity_id]) {
        roster[entity_id].nome = new_value;
        fs.writeFileSync(rosterPath, JSON.stringify(roster, null, 2), 'utf8');
      }
    } catch (fsErr) {
      console.warn('[admin] sync extra_roster.json fallito:', fsErr.message);
    }

    // Sincronizza pcs_race_slug su Supabase (letto da pcs-race-scraper.js)
    if (entity_type === 'gara' && field === 'pcs_race_slug' && supabase) {
      try {
        const { error: sbErr } = await supabase
          .from('entity_overrides')
          .upsert(
            { entity_type: 'gara', entity_id, field: 'pcs_race_slug', new_value: new_value || null, edited_by: null },
            { onConflict: 'entity_type,entity_id,field' }
          );
        if (sbErr) console.warn('[admin] sync pcs_race_slug su Supabase fallito:', sbErr.message);
        else console.log(`[admin] pcs_race_slug "${new_value}" salvato su Supabase per gara ${entity_id}`);
      } catch (sbEx) {
        console.warn('[admin] sync pcs_race_slug su Supabase eccezione:', sbEx.message);
      }
    }

    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/override/entity/:type/:id', async (req, res) => {
  try {
    const overrides = await queries.getEntityOverrides(req.params.type, req.params.id);
    const map = {};
    overrides.forEach(o => { map[o.field] = o.new_value; });
    res.json({ overrides: map });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Schede di altri siti incollate dall'admin (archivio dell'atleta) ──
// L'amministratore apre la scheda del corridore su un sito che sappiamo leggere, ne copia il sorgente e lo incolla nella
// pagina atleta: il sito si riconosce dall'indirizzo della pagina e si salvano solo i fatti (risultati di tutte le
// stagioni, classifiche, medaglie, ranking) in kv_store 'archivio:<atleta_id>' -> { <fonte>: dati }; social e anno di
// nascita vanno negli override dell'atleta solo se mancano. Nessuna immagine. Un nuovo sito = un nuovo lettore qui sotto.
const { leggiCx24 } = require('./cx24');
const LETTORI_SCHEDA = [
  { fonte: 'cyclocross24', host: /(^|\.)cyclocross24\.com$/i, disciplina: 'ciclocross', leggi: leggiCx24 },
];
function _lettoreScheda(html) {
  const u = (String(html).match(/<link[^>]+rel=['"]canonical['"][^>]*href=['"]([^'"]+)/i) || String(html).match(/<meta[^>]+property=['"]og:url['"][^>]*content=['"]([^'"]+)/i) || [])[1];
  let host = ''; try { host = new URL(u).hostname; } catch {}
  return { host, lettore: LETTORI_SCHEDA.find(l => l.host.test(host)) };
}
const _archivioMem = new Map();   // atleta_id -> { ts, v }
const _archivioId = id => /^[A-Za-z0-9_'.-]{2,80}$/.test(String(id || ''));
// anteprima su un indirizzo fuori da /api/admin: il sito ricarica la scheda dopo ogni modifica admin, qui non si modifica nulla
app.post(['/api/admin/archivio/:atleta_id', '/api/archivio-anteprima/:atleta_id'], requireAdmin, async (req, res) => {
  try {
    const id = req.params.atleta_id;
    if (!_archivioId(id)) return res.status(400).json({ error: 'Atleta non valido' });
    const html = String((req.body && req.body.html) || '');
    if (html.length < 200) return res.status(400).json({ error: 'Incolla il sorgente completo della pagina del corridore' });
    if (html.length > 5e6) return res.status(413).json({ error: 'Pagina troppo grande' });
    const { host, lettore } = _lettoreScheda(html);
    if (!lettore) return res.status(422).json({ error: `Non so ancora leggere le pagine di ${host || 'questo sito'}. Siti che so leggere: ${LETTORI_SCHEDA.map(l => l.fonte).join(', ')}.` });
    let dati;
    try { dati = lettore.leggi(html); } catch (e) { return res.status(422).json({ error: e.message }); }
    dati = { ...dati, fonte: lettore.fonte, disciplina: lettore.disciplina };
    const ov = {};
    for (const o of await queries.getEntityOverrides('atleta', id)) ov[o.field] = o.new_value;
    const nuovi = {};
    for (const k of ['instagram', 'facebook', 'strava', 'website']) if (dati.social?.[k] && !ov[k] && !ov[k + '_url']) nuovi[k] = dati.social[k];
    if (/^\d{4}-\d{2}-\d{2}$/.test(dati.nascita || '') && !ov.anno_nascita) nuovi.anno_nascita = dati.nascita.slice(0, 4);
    if (!req.path.startsWith('/api/admin/')) return res.json({ anteprima: true, dati, nuovi });
    dati.importato = new Date().toISOString();
    const tutte = (await kvRead('archivio:' + id, null)) || {};
    tutte[lettore.fonte] = dati;
    await kvWrite('archivio:' + id, tutte);
    for (const [field, new_value] of Object.entries(nuovi)) await queries.setEntityOverride({ entity_type: 'atleta', entity_id: id, field, new_value, edited_by: req.user.id });
    _archivioMem.delete(id);
    res.json({ ok: true, dati, nuovi });
  } catch (e) { console.warn('[archivio]', e.message); res.status(500).json({ error: e.message }); }
});
app.delete('/api/admin/archivio/:atleta_id/:fonte', requireAdmin, async (req, res) => {
  try {
    const id = req.params.atleta_id;
    if (!_archivioId(id)) return res.status(400).json({ error: 'Atleta non valido' });
    const tutte = (await kvRead('archivio:' + id, null)) || {};
    delete tutte[req.params.fonte];
    await kvWrite('archivio:' + id, tutte);
    _archivioMem.delete(id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/archivio/atleta/:atleta_id', async (req, res) => {
  try {
    const id = req.params.atleta_id;
    if (!_archivioId(id)) return res.status(400).json({ error: 'Atleta non valido' });
    let c = _archivioMem.get(id);
    if (!c || Date.now() - c.ts > 10 * 60e3) {
      c = { ts: Date.now(), v: (await kvRead('archivio:' + id, null)) || null };
      if (_archivioMem.size > 3000) _archivioMem.clear();
      _archivioMem.set(id, c);
    }
    res.json(c.v);
  } catch (e) { res.status(500).json({ error: 'non disponibile' }); }
});

app.get('/api/admin/all-entity-overrides', requireAdmin, async (req, res) => {
  try { res.json({ overrides: await queries.getAllEntityOverrides() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Admin: modifica atleta (nome/cognome/team) → salva come entity overrides ──
app.patch('/api/admin/atleti/:id', requireAdmin, async (req, res) => {
  try {
    const aid = req.params.id;
    const { cognome, nome, team, team_id } = req.body;
    const fields = [];
    if (cognome !== undefined) fields.push({ field: 'cognome', new_value: cognome });
    if (nome    !== undefined) fields.push({ field: 'nome',    new_value: nome    });
    if (team    !== undefined) fields.push({ field: 'team',    new_value: team    });
    if (team_id !== undefined) fields.push({ field: 'team_id', new_value: team_id });
    await Promise.all(fields.map(f =>
      queries.setEntityOverride({ entity_type: 'atleta', entity_id: aid, ...f, edited_by: req.user.id })
    ));

    // Sincronizza extra_roster.json: sposta l'atleta nel team corretto
    if (team_id !== undefined) {
      const rosterPath = path.join(__dirname, '..', 'data', 'extra_roster.json');
      try {
        const roster = JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
        let atletaEntry = null;
        // Trova e rimuovi dall'attuale bucket
        for (const [tid, bucket] of Object.entries(roster)) {
          if (!Array.isArray(bucket.atleti)) continue;
          const idx = bucket.atleti.findIndex(a => a.atleta_id === aid);
          if (idx !== -1) {
            [atletaEntry] = bucket.atleti.splice(idx, 1);
            if (bucket.atleti.length === 0) delete roster[tid];
            break;
          }
        }
        if (atletaEntry && team_id) {
          // Aggiorna il team nell'entry
          atletaEntry.team_id = team_id;
          if (!roster[team_id]) roster[team_id] = { nome: team || team_id, atleti: [] };
          roster[team_id].atleti.push(atletaEntry);
          fs.writeFileSync(rosterPath, JSON.stringify(roster, null, 2), 'utf8');
        }
      } catch (fsErr) {
        console.warn('[admin] sync extra_roster.json fallito:', fsErr.message);
      }
    }

    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Photo upload ──────────────────────────────────────────────────────────────

app.post('/api/upload/photo', requireAuth, upload.single('photo'), async (req, res) => {
  try {
    const { entity_type, entity_id } = req.body;
    if (!entity_type || !entity_id) return res.status(400).json({ error: 'Dati mancanti' });
    if (!req.file) return res.status(400).json({ error: 'Nessun file ricevuto' });

    const user = req.user;
    if (user.role !== 'admin') {
      if (entity_type === 'atleta' && user.role === 'atleta') {
        const profile = await queries.getAthleteProfile(user.id);
        if (!profile || profile.atleta_id !== entity_id || profile.status !== 'active')
          return res.status(403).json({ error: 'Profilo atleta non collegato o non verificato' });
      } else if (entity_type === 'team' && user.role === 'team') {
        const profile = await queries.getTeamProfile(user.id);
        if (!profile || profile.team_id !== entity_id || profile.status !== 'active')
          return res.status(403).json({ error: 'Profilo team non collegato o non verificato' });
      } else if (entity_type === 'atleta' && user.role === 'team') {
        // Un team verificato può modificare la foto profilo degli atleti del
        // proprio roster (staff/DS spesso hanno le foto più prontamente
        // dell'atleta stesso) — mancava del tutto, un team riceveva sempre
        // 403 su qualsiasi atleta, segnalato dall'utente.
        const profile = await queries.getTeamProfile(user.id);
        if (!profile || profile.status !== 'active')
          return res.status(403).json({ error: 'Profilo team non collegato o non verificato' });
        const athletes = (await readDataJsonFromGH('athletes.json')) || {};
        if (athletes[entity_id]?.team_id !== profile.team_id)
          return res.status(403).json({ error: 'Atleta non nel roster del tuo team' });
      } else {
        return res.status(403).json({ error: 'Non autorizzato' });
      }
    }

    const filename  = await savePhoto(req, req.file);
    const photo_url = `/photos/${filename}`;
    const fotoPrima = (await queries.getEntityOverrides(entity_type, entity_id).catch(() => []))
      .find(r => r.field === 'photo_url')?.new_value || null;
    await queries.setEntityOverride({
      entity_type, entity_id, field: 'photo_url', new_value: photo_url, edited_by: user.id,
    });
    if (user.role !== 'admin') {
      _logProfileChange(req, { kind: 'foto', entity_type, entity_id, label: String(entity_id).replace(/_/g, ' '), field: 'photo_url', old_value: fotoPrima, new_value: photo_url });
    }
    res.json({ ok: true, photo_url });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Race Photos ───────────────────────────────────────────────────────────────

app.post('/api/race-photos/upload', requireAuth, upload.single('photo'), async (req, res) => {
  try {
    const { gara_id, caption, photographer, atleta_ids } = req.body;
    if (!gara_id) return res.status(400).json({ error: 'gara_id mancante' });
    if (!req.file) return res.status(400).json({ error: 'Nessun file ricevuto' });
    const display_name = req.user.display_name || req.user.email;
    // Marchiato nel file stesso (non solo mostrato sopra a schermo): anche
    // scaricando la foto il credit resta impresso — vedi _watermarkPhoto.
    const filename = await savePhoto(req, req.file, photographer || display_name);
    const status       = req.user.role === 'admin' ? 'approved' : 'pending';
    // Normalizza i tag corridori in CSV pulito di atleta_id
    const tags = String(atleta_ids || '').split(',').map(s => s.trim()).filter(Boolean);
    await queries.insertRacePhoto({
      gara_id, user_id: req.user.id, display_name,
      filename, caption: caption || '', photographer: photographer || '', status,
      atleta_ids: [...new Set(tags)].join(','),
    });
    _ogInvalidateGara(gara_id);
    res.json({ ok: true, status });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/race-photos', async (req, res) => {
  try { res.json({ photos: await queries.getAllApprovedRacePhotos() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/race-photos/:gara_id', async (req, res) => {
  try { res.json({ photos: await queries.getApprovedRacePhotos(req.params.gara_id) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Contatori della dashboard in una sola risposta piccola (05/12/2026): prima la dashboard faceva una richiesta per
// coda e scaricava le code intere (xpix ~1,2 MB, storico squadre ~0,4 MB) solo per contarle, tutte insieme mentre
// il sito caricava i suoi dati: pannello lento e server occupato. null = conteggio non riuscito.
app.get('/api/admin/riepilogo', requireAdmin, async (req, res) => {
  const conta = (p, f) => Promise.resolve().then(p).then(f).catch(e => { console.warn('[riepilogo]', e.message); return null; });
  const inAttesa = l => (l || []).filter(q => q.status === 'pending').length;
  const [foto, xpix, video, yt, ic, profili, utenti, social, storico] = await Promise.all([
    conta(() => queries.getPendingRacePhotos(), l => (l || []).length),
    conta(() => readXpixQueue(), inAttesa),
    conta(() => readPendingVideos(), l => (l || []).length),
    conta(() => readYTQueue(), inAttesa),
    conta(() => readICQueue(), inAttesa),
    conta(() => queries.getPendingProfiles(), l => (l || []).length),
    conta(() => queries.getAllUsers(), l => (l || []).length),
    conta(() => readSocialQueue(), inAttesa),
    conta(() => queries.getTeamLineageByStatus('pending'), l => (l || []).length),
  ]);
  res.json({ foto, xpix, video, yt, ic, profili, utenti, social, storico });
});

app.get('/api/admin/race-photos/pending', requireAdmin, async (req, res) => {
  try { res.json({ photos: await queries.getPendingRacePhotos() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/race-photos/:id/approve', requireAdmin, async (req, res) => {
  try {
    const ph = await queries.getRacePhotoById(req.params.id).catch(() => null);
    await queries.approveRacePhoto(req.params.id);
    _ogInvalidateGara(ph?.gara_id);
    res.json({ ok: true });
  }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/race-photos/:id/reject', requireAdmin, async (req, res) => {
  try {
    const ph = await queries.getRacePhotoById(req.params.id).catch(() => null);
    await queries.rejectRacePhoto(req.params.id);
    _ogInvalidateGara(ph?.gara_id);
    res.json({ ok: true });
  }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.patch('/api/admin/race-photos/:id', requireAdmin, async (req, res) => {
  try {
    const { caption, photographer, gara_id, atleta_ids } = req.body;
    // Il pannello "tagga corridori" rapido invia solo atleta_ids (nessun
    // campo caption/photographer nel body): aggiornare comunque quelle due
    // colonne con "|| ''" le azzerava ad ogni tag, cancellando la
    // didascalia esistente. Aggiorna caption/photographer solo se il body
    // li include davvero, e in tal caso mantieni l'altro campo invariato
    // se non è stato inviato.
    if (caption !== undefined || photographer !== undefined) {
      const photo = await queries.getRacePhotoById(req.params.id);
      await queries.updateRacePhoto({
        id: req.params.id,
        caption:      caption      !== undefined ? caption      : (photo?.caption      || ''),
        photographer: photographer !== undefined ? photographer : (photo?.photographer || ''),
      });
    }
    // Cambio annata/gara: aggiorna il gara_id della foto
    if (gara_id) {
      const prev = await queries.getRacePhotoById(req.params.id).catch(() => null);
      await queries.updateRacePhotoGara(req.params.id, gara_id);
      _ogInvalidateGara(prev?.gara_id); _ogInvalidateGara(gara_id);
    }
    // Tag corridori (l'admin può impostare la lista completa)
    if (atleta_ids !== undefined) {
      const photo = await queries.getRacePhotoById(req.params.id);
      const prevSet = new Set(String(photo?.atleta_ids || '').split(',').map(s => s.trim()).filter(Boolean));
      const tags = [...new Set(String(atleta_ids || '').split(',').map(s => s.trim()).filter(Boolean))];
      await queries.setRacePhotoTags(req.params.id, tags.join(','));
      if (photo) notifyPhotoTag(photo, tags.filter(id => !prevSet.has(id)), req.user.id);
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Tag/untag di sé stessi su una foto gara.
// Un account atleta approvato può aggiungere/togliere SOLO il proprio atleta_id;
// l'admin può taggare/togliere un atleta_id qualsiasi (passato nel body).
app.post('/api/race-photos/:id/self-tag', requireAuth, async (req, res) => {
  try {
    const photo = await queries.getRacePhotoById(req.params.id);
    if (!photo) return res.status(404).json({ error: 'Foto non trovata' });
    let targetId = null;
    if (req.user.role === 'admin' && req.body.atleta_id) {
      targetId = String(req.body.atleta_id).trim();
    } else {
      const prof = await queries.getAthleteProfile(req.user.id);
      if (!prof || !['active','approved'].includes(prof.status) || !prof.atleta_id)
        return res.status(403).json({ error: 'Solo gli atleti verificati possono taggarsi' });
      targetId = String(prof.atleta_id).trim();
    }
    if (!targetId) return res.status(400).json({ error: 'atleta_id mancante' });
    const tagged = req.body.tagged !== false; // default: aggiungi
    const cur = new Set(String(photo.atleta_ids || '').split(',').map(s => s.trim()).filter(Boolean));
    if (tagged) cur.add(targetId); else cur.delete(targetId);
    await queries.setRacePhotoTags(req.params.id, [...cur].join(','));
    res.json({ ok: true, atleta_ids: [...cur].join(',') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Tag corridori da parte di un utente iscritto (qualsiasi ruolo loggato).
// AGGIUNGE i corridori indicati ai tag esistenti (merge): un utente non può
// rimuovere i tag messi da altri. La rimozione resta all'admin.
app.post('/api/race-photos/:id/tag', requireAuth, async (req, res) => {
  try {
    const photo = await queries.getRacePhotoById(req.params.id);
    if (!photo) return res.status(404).json({ error: 'Foto non trovata' });
    const add = String(req.body.atleta_ids || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!add.length) return res.status(400).json({ error: 'Nessun corridore selezionato' });
    const cur = new Set(String(photo.atleta_ids || '').split(',').map(s => s.trim()).filter(Boolean));
    const newlyAdded = add.filter(id => !cur.has(id));
    add.forEach(id => cur.add(id));
    const csv = [...cur].join(',');
    await queries.setRacePhotoTags(req.params.id, csv);
    notifyPhotoTag(photo, newlyAdded, req.user.id); // notifica i taggati (no auto-tag)
    res.json({ ok: true, atleta_ids: csv });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Tag corridori su una foto di album ESTERNO (xpix / ciclismo.info).
// Le foto esterne non sono in race_photos: i tag vivono nella mappa
// entry.tags{ photoUrl: csv }. Add-only (merge) + notifica ai taggati.
app.post('/api/ext-photos/tag', requireAuth, async (req, res) => {
  try {
    const { source, gara_id, photo_url, atleta_ids } = req.body || {};
    if (!gara_id || !photo_url) return res.status(400).json({ error: 'Dati mancanti' });
    const store = source === 'ic'
      ? { read: readICPhotos, write: writeICPhotos }
      : { read: readXpixPhotos, write: writeXpixPhotos };
    const photos = await store.read();
    const entry = photos[gara_id];
    if (!entry) return res.status(404).json({ error: 'Foto non trovata' });
    const add = String(atleta_ids || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!add.length) return res.status(400).json({ error: 'Nessun corridore selezionato' });
    if (!entry.tags) entry.tags = {};
    const cur = new Set(String(entry.tags[photo_url] || '').split(',').map(s => s.trim()).filter(Boolean));
    const newly = add.filter(id => !cur.has(id));
    add.forEach(id => cur.add(id));
    entry.tags[photo_url] = [...cur].join(',');
    await store.write(photos);
    notifyPhotoTag({ gara_id, id: null }, newly, req.user.id);
    res.json({ ok: true, atleta_ids: entry.tags[photo_url] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Rimuove il proprio tag da una foto di album esterno. Solo il proprietario
// dell'atleta_id (o un admin) può rimuovere.
app.post('/api/ext-photos/untag', requireAuth, async (req, res) => {
  try {
    const { source, gara_id, photo_url, atleta_id } = req.body || {};
    if (!gara_id || !photo_url || !atleta_id) return res.status(400).json({ error: 'Dati mancanti' });
    const profiles = await queries.getProfilesByAtletaId(atleta_id);
    const owns = profiles.some(p => p.user_id === req.user.id) || req.user.role === 'admin';
    if (!owns) return res.status(403).json({ error: 'Non autorizzato' });
    const store = source === 'ic'
      ? { read: readICPhotos, write: writeICPhotos }
      : { read: readXpixPhotos, write: writeXpixPhotos };
    const photos = await store.read();
    const entry = photos[gara_id];
    if (!entry) return res.status(404).json({ error: 'Foto non trovata' });
    if (!entry.tags?.[photo_url]) return res.json({ ok: true, atleta_ids: '' });
    const remaining = String(entry.tags[photo_url]).split(',').map(s => s.trim()).filter(id => id && id !== String(atleta_id));
    entry.tags[photo_url] = remaining.join(',');
    await store.write(photos);
    res.json({ ok: true, atleta_ids: entry.tags[photo_url] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/admin/race-photos/:id', requireAdmin, async (req, res) => {
  try {
    const photo = await queries.getRacePhotoById(req.params.id);
    if (!photo) return res.status(404).json({ error: 'Foto non trovata' });
    await queries.deleteRacePhoto(req.params.id);
    await deletePhoto(photo.filename);
    _ogInvalidateGara(photo.gara_id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Ricalcola le didascalie delle race_photos col vincitore della LORO annata/gara.
// Aggiorna solo le caption nel formato auto "COGNOME Nome - Team | Gara".
app.post('/api/admin/race-photos/fix-captions', requireAdmin, async (req, res) => {
  try {
    const results = readDataJson('results_raw.json') || [];
    // mappa gara_id → vincitore (posizione minima)
    const winnerByGara = {};
    for (const r of results) {
      if (!r.gara_id || !r.posizione) continue;
      const cur = winnerByGara[r.gara_id];
      if (!cur || r.posizione < cur.posizione) winnerByGara[r.gara_id] = r;
    }
    const photos = await queries.getAllApprovedRacePhotos();
    let fixed = 0;
    for (const p of photos) {
      const w = winnerByGara[p.gara_id];
      if (!w) continue;
      const expected = `${w.cognome} ${w.nome} - ${w.team} | ${w.nome_gara || ''}`.trim();
      // Aggiorna solo se la caption sembra auto-generata (contiene " | ") o è diversa dall'attesa
      const looksAuto = !p.caption || / \| /.test(p.caption || '');
      if (looksAuto && p.caption !== expected) {
        await queries.updateRacePhoto({ id: p.id, caption: expected, photographer: p.photographer || '' });
        fixed++;
      }
    }
    res.json({ ok: true, fixed, total: photos.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Health ────────────────────────────────────────────────────────────────────

app.get('/api/health', (req, res) => res.json({ ok: true, ts: new Date().toISOString() }));

// ── Statistiche aggregate reali per la nuova homepage-dashboard (locale,
// non ancora collegata al sito in produzione — vedi richiesta utente
// "riprogetta la homepage, solo in locale"). Numeri veri dal DB storico
// (ciclismo_results, 2007-2026), non inventati. Cache in memoria 10 minuti:
// sono query di aggregazione su ~300k righe, non ha senso rifarle a ogni
// caricamento della home.
let _statsOverviewCache = null, _statsOverviewCacheAt = 0;
const STATS_CACHE_MS = 10 * 60 * 1000;
app.get('/api/stats/overview', async (req, res) => {
  try {
    if (_statsOverviewCache && (Date.now() - _statsOverviewCacheAt) < STATS_CACHE_MS) {
      return res.json(_statsOverviewCache);
    }

    // COUNT(*) diretto — supportato nativamente da PostgREST, veloce.
    const { count: risultatiStorici } = await supabase.from('ciclismo_results')
      .select('*', { count: 'exact', head: true });

    // COUNT(DISTINCT ...) NON è disponibile via PostgREST/supabase-js senza
    // una funzione RPC lato DB (e rawQuery/pg diretto richiede DATABASE_URL,
    // non impostato in locale — solo SUPABASE_SECRET) — si pagina leggendo
    // solo le 3 colonne che servono e si deduplica lato Node. Una sola
    // passata per tutte e tre insieme (non tre passate separate). Su ~296k
    // righe, qualche secondo: accettabile con la cache di 10 minuti sopra,
    // per una dashboard locale di anteprima non ancora in produzione.
    const atletiSet = new Set(), gareSet = new Set(), stagioniSet = new Set();
    {
      const PAGE = 1000;
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabase.from('ciclismo_results')
          .select('atleta_id, gara_ciclismo_url, stagione')
          .order('id').range(from, from + PAGE - 1);
        if (error) throw error;
        if (!data || !data.length) break;
        for (const r of data) {
          if (r.atleta_id) atletiSet.add(r.atleta_id);
          if (r.gara_ciclismo_url) gareSet.add(r.gara_ciclismo_url);
          if (r.stagione) stagioniSet.add(r.stagione);
        }
        if (data.length < PAGE) break;
      }
    }
    const stagioniOrdinate = [...stagioniSet].sort();

    // "Oggi X anni fa" — un vincitore storico lo stesso giorno/mese di oggi,
    // in un anno passato. Filtro lato client sul giorno/mese (niente
    // funzione SQL disponibile via PostgREST per questo confronto).
    const oggiMMDD = new Date().toISOString().slice(5, 10);
    const annoCorrente = new Date().getFullYear();
    let oggiAnniFa = null;
    {
      const { data } = await supabase.from('ciclismo_results')
        .select('data, stagione, nome_gara, gara_ciclismo_url, ciclismo_id')
        .eq('posizione', 1)
        .lt('stagione', String(annoCorrente))
        .not('data', 'is', null)
        .order('stagione', { ascending: false })
        .limit(2000); // pesca ampio, poi filtra per giorno/mese lato client
      const match = (data || []).find(r => (r.data || '').slice(5, 10) === oggiMMDD);
      if (match) {
        let nomeCompleto = null;
        if (match.ciclismo_id) {
          const { data: ath } = await supabase.from('ciclismo_athletes')
            .select('nome_completo').eq('ciclismo_id', match.ciclismo_id).maybeSingle();
          nomeCompleto = ath?.nome_completo || null;
        }
        oggiAnniFa = { ...match, nome_completo: nomeCompleto, anni_fa: annoCorrente - parseInt(match.stagione, 10) };
      }
    }

    // Gara più antica nel database (prima stagione coperta).
    let garaPiuAntica = null;
    if (stagioniOrdinate.length) {
      const { data, error } = await supabase.from('ciclismo_results')
        .select('nome_gara, stagione, gara_ciclismo_url, data')
        .eq('stagione', stagioniOrdinate[0])
        .order('data', { ascending: true })
        .limit(1);
      if (error) console.error('[stats/overview] garaPiuAntica:', error.message);
      garaPiuAntica = data?.[0] || null;
    }

    const out = {
      generatedAt: new Date().toISOString(),
      storico: {
        atleti_storici: atletiSet.size,
        risultati_storici: risultatiStorici || 0,
        gare_storiche: gareSet.size,
        stagioni_storiche: stagioniOrdinate.length,
        prima_stagione: stagioniOrdinate[0] || null,
        ultima_stagione: stagioniOrdinate[stagioniOrdinate.length - 1] || null,
      },
      archivio: {
        oggiAnniFa,
        garaPiuAntica,
      },
    };
    _statsOverviewCache = out;
    _statsOverviewCacheAt = Date.now();
    res.json(out);
  } catch (e) {
    console.error('[stats/overview]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── Cron esterno (keepalive GitHub Actions) ────────────────────────────────────
// Risponde subito (tiene Render sveglio) e lancia le sync in background.
// Così le sync girano anche se l'setInterval interno si è fermato per uno sleep.
let _lastCronSync = 0;
let _lastScrapeTrigger = 0;
let _lastCxTrigger = 0;
let _lastLiveCheck = 0;
let _lastMonthlyRecapCheck = 0;
let _lastNarrativeSweep = 0;
// Triggera il workflow scrape su GitHub Actions (indipendente dal cron GitHub
// che è inaffidabile). Richiede GH_DISPATCH_TOKEN (PAT con scope actions:write).
function triggerScrapeWorkflow(file = 'scrape.yml') {   // scrape.yml (strada) o cx-import.yml (ciclocross)
  const token = process.env.GH_DISPATCH_TOKEN;
  const repo  = process.env.GH_REPO || 'Vezz90/italiacrit';
  if (!token) { console.warn('[cron] GH_DISPATCH_TOKEN mancante — scrape non triggerato'); return; }
  const https = require('https');
  const body  = JSON.stringify({ ref: 'main' });
  const req = https.request({
    hostname: 'api.github.com',
    path: `/repos/${repo}/actions/workflows/${file}/dispatches`,
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'italiacrit-cron',
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    },
  }, r => {
    let resp = '';
    r.on('data', c => resp += c);
    r.on('end', () => {
      if (r.statusCode === 204) console.log('[cron] scrape workflow dispatch OK (204)');
      else console.warn(`[cron] scrape dispatch HTTP ${r.statusCode}: ${resp.slice(0,200)}`);
    });
  });
  req.on('error', e => console.warn('[cron] dispatch scrape error:', e.message));
  req.write(body);
  req.end();
}

// Un giro ogni 30 minuti nella stagione: strada marzo-ottobre, ciclocross settembre-febbraio (FCI e SegreteriaGare)
function avviaScrapeDiStagione() {
  const now = Date.now(), month = new Date().getMonth() + 1, MEZZORA = 30 * 60 * 1000;
  if (month >= 3 && month <= 10 && now - _lastScrapeTrigger >= MEZZORA) { _lastScrapeTrigger = now; triggerScrapeWorkflow(); }
  if ((month >= 9 || month <= 2) && now - _lastCxTrigger >= MEZZORA) { _lastCxTrigger = now; triggerScrapeWorkflow('cx-import.yml'); }
}

// Test manuale: triggera lo scrape SUBITO e riporta lo status GitHub (diagnostica token)
// ── Protezioni: limite di richieste e indirizzi push ammessi ────────────────
function rateLimit({ windowMs, max, key }) {
  const hits = new Map();
  setInterval(() => { const n = Date.now(); for (const [k, v] of hits) if (v.reset <= n) hits.delete(k); }, Math.max(windowMs, 60000)).unref();
  return (req, res, next) => {
    const k = (key ? key(req) : _clientIp(req)), n = Date.now();
    let h = hits.get(k);
    if (!h || h.reset <= n) { h = { c: 0, reset: n + windowMs }; hits.set(k, h); }
    if (++h.c > max) { res.set('Retry-After', String(Math.ceil((h.reset - n) / 1000))); return res.status(429).json({ error: 'Troppe richieste: riprova tra poco.' }); }
    next();
  };
}
// Le notifiche push vanno solo ai servizi dei browser: un indirizzo qualsiasi farebbe contattare al server un sito scelto da chi si iscrive.
const _PUSH_HOSTS = [/(^|\.)fcm\.googleapis\.com$/i, /^android\.googleapis\.com$/i, /(^|\.)push\.services\.mozilla\.(com|org)$/i, /(^|\.)push\.apple\.com$/i, /(^|\.)notify\.windows\.com$/i];
function isAllowedPushEndpoint(ep) {
  try {
    if (typeof ep !== 'string' || ep.length > 1500) return false;
    const u = new URL(ep);
    return u.protocol === 'https:' && !u.port && !u.username && !u.password && _PUSH_HOSTS.some(r => r.test(u.hostname));
  } catch { return false; }
}
const _b64url = /^[A-Za-z0-9_\-+/=]{8,200}$/;
const _pushLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 20 });
const _tickLimiter = rateLimit({ windowMs: 60 * 1000, max: 30 });

app.get('/api/cron/test-scrape', requireAdmin, async (req, res) => {
  const token = process.env.GH_DISPATCH_TOKEN;
  const repo  = process.env.GH_REPO || 'Vezz90/italiacrit';
  if (!token) return res.json({ ok: false, error: 'GH_DISPATCH_TOKEN non impostato su Render' });
  const https = require('https');
  const body  = JSON.stringify({ ref: 'main' });
  const ghReq = https.request({
    hostname: 'api.github.com',
    path: `/repos/${repo}/actions/workflows/scrape.yml/dispatches`,
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'italiacrit-cron',
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    },
  }, r => {
    let resp = ''; r.on('data', c => resp += c);
    r.on('end', () => res.json({ ok: r.statusCode === 204, status: r.statusCode, repo, response: resp.slice(0, 300) }));
  });
  ghReq.on('error', e => res.json({ ok: false, error: e.message }));
  ghReq.write(body); ghReq.end();
});

// ── Admin: Scraper status + manual trigger ────────────────────────────────────
app.get('/api/admin/scraper/status', requireAdmin, async (req, res) => {
  const token = process.env.GH_DISPATCH_TOKEN;
  const repo  = process.env.GH_REPO || 'Vezz90/italiacrit';
  let lastRun = null, lastCxRun = null;
  if (token) {
    try {
      const ghRes = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/scrape.yml/runs?per_page=1`, {
        headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/vnd.github.v3+json', 'User-Agent': 'ItaliacritServer/1.0' }
      });
      const data = await ghRes.json();
      const run = data.workflow_runs?.[0];
      if (run) lastRun = { id: run.id, status: run.status, conclusion: run.conclusion, created_at: run.created_at, updated_at: run.updated_at, html_url: run.html_url };
    } catch (e) { /* non bloccare */ }
    try {
      const cxRes = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/cx-import.yml/runs?per_page=1`, {
        headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/vnd.github.v3+json', 'User-Agent': 'ItaliacritServer/1.0' }
      });
      const run = (await cxRes.json()).workflow_runs?.[0];
      if (run) lastCxRun = { id: run.id, status: run.status, conclusion: run.conclusion, created_at: run.created_at, updated_at: run.updated_at, html_url: run.html_url };
    } catch (e) { /* non bloccare */ }
  }
  res.json({
    token_set:      !!token,
    anthropic_set:  !!process.env.ANTHROPIC_API_KEY,
    fb_set:         !!(process.env.FB_PAGE_ID && process.env.FB_PAGE_TOKEN),
    ig_state:       (_igStatusCache.ics && _igStatusCache.ics.v && _igStatusCache.ics.v.state) || null,
    last_trigger_ts: _lastScrapeTrigger || null,
    last_sync_ts:    _lastCronSync      || null,
    last_gh_run:     lastRun,
    last_cx_run:     lastCxRun,
  });
});

app.post('/api/admin/scraper/trigger', requireAdmin, async (req, res) => {
  if (!process.env.GH_DISPATCH_TOKEN) return res.status(400).json({ error: 'GH_DISPATCH_TOKEN non configurato su Render' });
  const cx = (req.body || {}).quale === 'cx';
  triggerScrapeWorkflow(cx ? 'cx-import.yml' : 'scrape.yml');
  res.json({ ok: true, message: cx ? 'Ciclocross avviato su GitHub: i risultati arrivano in pochi minuti' : 'Dispatch inviato a GitHub Actions — controlla lo stato tra 1-2 minuti' });
});

app.get('/api/cron/tick', _tickLimiter, (req, res) => {
  if (process.env.CRON_TOKEN && req.query.t !== process.env.CRON_TOKEN && req.headers['x-cron-token'] !== process.env.CRON_TOKEN) return res.status(401).json({ error: 'non autorizzato' });
  res.json({ ok: true, ts: new Date().toISOString() });
  const now = Date.now();
  // Tiene calde le cache più lente del caricamento iniziale (se sono ancora
  // fresche non fa nulla; se scadute le ricostruisce in background).
  _buildPcsRosterMap().catch(() => {});
  _manualAthletesMap().catch(() => {});
  // Sync foto/video: max una volta ogni 25 min
  if (now - _lastCronSync >= 25 * 60 * 1000) {
    _lastCronSync = now;
    (async () => {
      try { await autoXpixSync(); }    catch (e) { console.warn('[cron] xpix:', e.message); }
      try { await autoYoutubeSync(); } catch (e) { console.warn('[cron] yt:', e.message); }
      try { await autoICSync(); }      catch (e) { console.warn('[cron] ic:', e.message); }
    })();
  }
  avviaScrapeDiStagione();   // risultati: ogni 30 minuti
  // Controlla se una diretta programmata per oggi è appena iniziata e, se
  // sì, notifica tutti gli iscritti — max una volta ogni 3 min (il pinger
  // esterno colpisce /cron/tick ogni ~10 min, questo throttle protegge solo
  // da eventuali ping più ravvicinati, es. più utenti sul sito insieme).
  if (now - _lastLiveCheck >= 3 * 60 * 1000) {
    _lastLiveCheck = now;
    checkLiveTransitionsAndNotify();
  }
  // Riepilogo mensile: la funzione stessa esce subito se non è il giorno 1
  // (controllo economico), il throttle qui evita solo query Supabase
  // ripetute inutilmente da più tick ravvicinati proprio il giorno 1 — la
  // vera protezione da invii doppi è il flag persistito in kv_store.
  if (now - _lastMonthlyRecapCheck >= 10 * 60 * 1000) {
    _lastMonthlyRecapCheck = now;
    _checkMonthlyRecap();
  }
  // Racconti AI delle gare (pagina pubblica + testo social): genera quelli
  // mancanti e rinfresca quelli recenti — vedi _sweepGaraNarratives. Max una
  // volta ogni 30 min per non bruciare il budget Claude ad ogni tick.
  if (now - _lastNarrativeSweep >= 30 * 60 * 1000) {
    _lastNarrativeSweep = now;
    _sweepGaraNarratives();
  }
});

// ── Push notifications ──────────────────────────────────────────────────────
// Chiave pubblica VAPID (serve al client per subscribe)
app.get('/api/push/public-key', (req, res) => {
  res.json({ key: VAPID_PUBLIC || null });
});

// Registra una subscription (utente anche anonimo)
app.post('/api/push/subscribe', _pushLimiter, async (req, res) => {
  try {
    const { subscription } = req.body;
    if (!subscription?.endpoint || !subscription.keys) return res.status(400).json({ error: 'subscription non valida' });
    if (!isAllowedPushEndpoint(subscription.endpoint) || !_b64url.test(String(subscription.keys.p256dh || '')) || !_b64url.test(String(subscription.keys.auth || ''))) {
      return res.status(400).json({ error: 'subscription non valida' });
    }
    let userId = null;
    const auth = req.headers.authorization;
    if (auth?.startsWith('Bearer ')) {
      try { userId = (await _utenteDaToken(auth.slice(7)))?.id || null; } catch {}
    }
    await rawQuery(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (endpoint) DO UPDATE SET p256dh=$2, auth=$3, user_id=COALESCE($4, push_subscriptions.user_id)`,
      [subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, userId]
    );
    // 10/12/2026: il dispositivo resta legato anche agli account con cui ci si era entrati prima
    if (userId) await rawQuery(
      `INSERT INTO push_subscription_users (endpoint, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [subscription.endpoint, userId]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Rimuove una subscription (disiscrizione)
app.post('/api/push/unsubscribe', async (req, res) => {
  try {
    const { endpoint } = req.body;
    if (endpoint) await rawQuery(`DELETE FROM push_subscriptions WHERE endpoint=$1`, [endpoint]).catch(()=>{});
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Admin: invia una notifica push manuale a tutti
app.post('/api/admin/push/broadcast', requireAdmin, async (req, res) => {
  try {
    const { title, body, url } = req.body;
    if (!title) return res.status(400).json({ error: 'title obbligatorio' });
    const r = await sendPushToAll({ title, body: body || '', url });
    res.json({ ok: true, ...r });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Notifica nuovi risultati — chiamato dal workflow GitHub dopo lo scrape.
// Protetto da token (SCRAPE_NOTIFY_TOKEN) per evitare abusi.
const SCRAPE_NOTIFY_TOKEN = process.env.SCRAPE_NOTIFY_TOKEN || '';
app.post('/api/internal/notify-results', async (req, res) => {
  try {
    if (!SCRAPE_NOTIFY_TOKEN || req.headers['x-notify-token'] !== SCRAPE_NOTIFY_TOKEN) return res.status(403).json({ error: 'token non valido' });
    const { count, title, body } = req.body || {};
    const r = await sendPushToAll({
      title: title || '🏁 Nuovi risultati disponibili',
      body:  body  || (count ? `${count} nuove gare aggiornate` : 'Le classifiche sono state aggiornate'),
      url: '/#/risultati',
    });
    // Background: accoda post social + notifica follower
    queueSocialPostsForToday().catch(e => console.warn('[social] queue error:', e.message));
    rescrapeRecentFbPosts().catch(() => {});
    notifyFollowers().catch(e => console.warn('[follow] notify error:', e.message));
    notifyRankChanges().catch(e => console.warn('[rank] notify error:', e.message));
    _warmRecentOgImages().catch(e => console.warn('[og-warm] notify error:', e.message));
    _reconcilePendingStageVideos().catch(e => console.warn('[videos] reconcile error:', e.message));
    _avvisaPosizioniMancanti().catch(e => console.warn('[posizioni] avviso:', e.message));
    res.json({ ok: true, ...r });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── VIDEO MANAGEMENT ──────────────────────────────────────────────────────
// Persistenza: Supabase (kv_store) in produzione, file JSON in locale
const VIDEOS_PATH         = path.join(__dirname, '../data/videos.json');
const PENDING_VIDEOS_PATH = path.join(__dirname, '../data/pending_videos.json');

// Copie in memoria degli elenchi grandi in kv_store (05/12/2026): xpix_photos (1,7 MB), ic_photos e videos erano letti
// dal database a ogni grafica, anteprima e pagina (circa 900 letture di xpix in 50 minuti): il database rallentava
// fino a non rispondere. Valgono 2 minuti e si svuotano a ogni scrittura; una lettura sola alla volta per chiave.
function _kvMemMappa() { return globalThis.__icsKvMem || (globalThis.__icsKvMem = new Map()); }
function _kvMemSvuota(key) { _kvMemMappa().delete(key); }
async function _kvMemLeggi(key) {
  const m = _kvMemMappa(), c = m.get(key);
  if (c && c.val !== undefined && Date.now() - c.ts < 120e3) return c.val;
  if (c && c.p) return c.p;
  const p = supabase.from('kv_store').select('value').eq('key', key).maybeSingle()
    .then(({ data, error }) => _kvRead(key, data, error, {}))
    .then(val => { m.set(key, { ts: Date.now(), val }); return val; })
    .catch(e => { if (m.get(key) && m.get(key).p === p) m.delete(key); throw e; });
  m.set(key, { ...(c || {}), p });
  return p;
}
async function readVideos() {
  if (supabase) {
    return _kvMemLeggi('videos');
  }
  try { return JSON.parse(fs.readFileSync(VIDEOS_PATH, 'utf8')); } catch { return {}; }
}
async function writeVideos(obj) {
  _kvMemSvuota('videos');
  if (supabase) {
    const { error } = await supabase.from('kv_store')
      .upsert({ key: 'videos', value: obj, updated_at: new Date().toISOString() });
    if (error) throw new Error('Supabase write error: ' + error.message);
    setImmediate(() => publishNewVideosToFacebook(obj).catch(e => console.warn('[social-video]', e.message)));
    return;
  }
  fs.writeFileSync(VIDEOS_PATH, JSON.stringify(obj, null, 2));
}

// Trova il gara_id REALE (con suffisso categoria, es. _ELI_M) per una chiave
// video sintetica "calId::dataTappa" (vedi window._maddSubmitStageVideo),
// una volta che la FCI ha pubblicato i risultati di quella tappa. calId è
// l'id calendario del PRIMO giorno del giro (es. "..._MONT_BLANC_2026-07-16");
// le tappe successive seguono sempre il pattern
// "{stessoPrefisso}_{ordinale}_TAPPA_{dataTappa}" nel calendario — cerchiamo
// quindi per data + prefisso id, non per nome (più affidabile, stesso
// pattern già verificato per Giro d'Italia Next Gen/Women).
function _findRealGaraIdForPendingVideo(gid) {
  const idx = gid.lastIndexOf('::');
  if (idx === -1) return null;
  const calId = gid.slice(0, idx);
  const stageDate = gid.slice(idx + 2);
  const tourPrefix = calId.replace(/_\d{4}-\d{2}-\d{2}$/, '');
  const calendar = readDataJson('calendar.json') || [];
  const candidates = calendar.filter(c => c.data === stageDate && c.id.startsWith(tourPrefix));
  if (!candidates.length) return null;
  const resultsRaw = readDataJson('results_raw.json') || [];
  const resultedIds = new Set(resultsRaw.map(r => r.gara_id));
  for (const c of candidates) {
    const withCat = [...resultedIds].find(rid => rid.startsWith(c.id + '_'));
    if (withCat) return withCat;
  }
  return null;
}

function _normVideoName(s) {
  return String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ').trim();
}

// Caso diverso dal precedente: la voce calendario a cui è agganciato il
// video ESISTE (non è una chiave sintetica) ma non ha mai ricevuto
// risultati — tipicamente un doppione creato con un nome leggermente
// diverso da quello poi usato per i risultati reali (es. "50 GRAN PREMIO
// SPORTIVI DI POGGIANA - 50 TROFEO BONIN COSTRUZIONI - ..." per il video,
// "50 GRAN PREMIO SPORTIVI DI POGGIANA UNDER23" per i risultati — stesso
// giorno, stesso evento, nomi diversi). Cerca un'altra voce calendario
// nello stesso giorno CON risultati reali e un buon numero di parole in
// comune con quella orfana.
function _findRealGaraIdForOrphanCalendarVideo(gid) {
  if (gid.includes('::')) return null;
  const calendar = readDataJson('calendar.json') || [];
  const own = calendar.find(c => c.id === gid);
  if (!own) return null;
  const resultsRaw = readDataJson('results_raw.json') || [];
  const resultedIds = new Set(resultsRaw.map(r => r.gara_id));
  if ([...resultedIds].some(rid => rid === gid || rid.startsWith(gid + '_'))) return null; // ha già risultati, non è orfana
  const ownWords = new Set(_normVideoName(own.nome).split(' ').filter(w => w.length > 4));
  if (!ownWords.size) return null;
  let best = null, bestScore = 0;
  for (const c of calendar) {
    if (c.id === gid || c.data !== own.data) continue;
    const withCat = [...resultedIds].find(rid => rid.startsWith(c.id + '_'));
    if (!withCat) continue;
    const cWords = new Set(_normVideoName(c.nome).split(' ').filter(w => w.length > 4));
    let score = 0;
    for (const w of ownWords) if (cWords.has(w)) score++;
    if (score > bestScore) { bestScore = score; best = withCat; }
  }
  // Richiedi almeno 2 parole significative in comune (es. "GRAN PREMIO
  // SPORTIVI POGGIANA") per evitare falsi positivi tra gare diverse dello
  // stesso giorno con un solo termine generico condiviso.
  return bestScore >= 2 ? best : null;
}

// Sposta le "dirette caricate in anticipo" (chiave sintetica) sul gara_id
// reale non appena i risultati di quella tappa vengono pubblicati —
// altrimenti restano per sempre invisibili sulla pagina della gara (si
// vedono solo nella sezione Media/Dirette, che le recupera con un fallback
// SOLO per la visualizzazione, mai persistito). Va richiamata dopo ogni
// scrape (vedi /api/internal/notify-results) e resta comunque disponibile
// come azione admin per un giro manuale.
async function _reconcilePendingStageVideos() {
  const videos = await readVideos();
  let changed = false;
  for (const gid of Object.keys(videos)) {
    const realId = gid.includes('::')
      ? _findRealGaraIdForPendingVideo(gid)
      : _findRealGaraIdForOrphanCalendarVideo(gid);
    if (!realId) continue;
    const arr = videos[gid] || [];
    if (!videos[realId]) videos[realId] = [];
    const existingUrls = new Set(videos[realId].map(v => v.url));
    for (const v of arr) { if (!existingUrls.has(v.url)) videos[realId].push(v); }
    delete videos[gid];
    changed = true;
    console.log(`[videos] riconciliata diretta in anticipo: ${gid} → ${realId}`);
  }
  if (changed) await writeVideos(videos);
  return changed;
}

// ══════════════════════════════════════════════════════════════════════════════
// Riepilogo mensile (per animare la pagina social oltre ai soli risultati
// gara): top atleti/team del mese per punti, generato automaticamente il
// giorno 1 (notifica push all'admin) e comunque generabile a mano per
// qualsiasi mese dalla dashboard admin. Testo pronto da copiare, stesso
// principio del testo FB per la singola gara (_buildGaraNarrative).
// ══════════════════════════════════════════════════════════════════════════════
const _MONTH_NAMES_IT = ['Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre'];
const _RECAP_CAT_ORDER = ['ES1_M','ES1_F','ES2_M','ES2_F','AL_M','AL_F','JUN_M','JUN_F','ELI_M','ELI_F'];
const _RECAP_CAT_LABELS = {
  ES1_M:'Esordienti 1° anno M', ES1_F:'Esordienti 1° anno F',
  ES2_M:'Esordienti 2° anno M', ES2_F:'Esordienti 2° anno F',
  AL_M:'Allievi', AL_F:'Allieve', JUN_M:'Juniores M', JUN_F:'Juniores F',
  ELI_M:'Elite/U23 M', ELI_F:'Elite/U23 F',
};

function _computeMonthlyRecap(resultsRaw, year, month) {
  const prefix = `${year}-${String(month).padStart(2, '0')}`;
  const rows = (resultsRaw || []).filter(r => (r.data || '').startsWith(prefix));
  const byAthlete = new Map(), byTeam = new Map(), garaSet = new Set();
  // Aggregazione anche per categoria+sesso — serve per le card individuali
  // "atleta/team del mese" per ogni categoria, richieste in aggiunta al
  // riepilogo generale (che resta top-5 assoluto, senza distinzione).
  const byCatAthlete = new Map(), byCatTeam = new Map();
  for (const r of rows) {
    if (r.gara_id) garaSet.add(r.gara_id);
    const pts = r.punti_effettivi || 0;
    const pos = Number(r.posizione);
    const catCode = _rankingCodeFromRow(r);
    if (r.atleta_id) {
      if (!byAthlete.has(r.atleta_id)) byAthlete.set(r.atleta_id, { atleta_id: r.atleta_id, cognome: r.cognome, nome: r.nome, team: r.team, punti: 0, wins: 0, podi: 0 });
      const a = byAthlete.get(r.atleta_id);
      a.punti += pts;
      if (pos === 1) a.wins++;
      if (pos >= 1 && pos <= 3) a.podi++;
      if (catCode) {
        if (!byCatAthlete.has(catCode)) byCatAthlete.set(catCode, new Map());
        const m = byCatAthlete.get(catCode);
        if (!m.has(r.atleta_id)) m.set(r.atleta_id, { atleta_id: r.atleta_id, cognome: r.cognome, nome: r.nome, team: r.team, punti: 0, p1: 0, p2: 0, p3: 0, gareSet: new Set() });
        const ca = m.get(r.atleta_id);
        ca.punti += pts;
        if (pos === 1) ca.p1++; else if (pos === 2) ca.p2++; else if (pos === 3) ca.p3++;
        if (r.gara_id) ca.gareSet.add(r.gara_id);
      }
    }
    if (r.team_id) {
      if (!byTeam.has(r.team_id)) byTeam.set(r.team_id, { team_id: r.team_id, nome: r.team, punti: 0, wins: 0 });
      const t = byTeam.get(r.team_id);
      t.punti += pts;
      if (pos === 1) t.wins++;
      if (catCode) {
        if (!byCatTeam.has(catCode)) byCatTeam.set(catCode, new Map());
        const m = byCatTeam.get(catCode);
        if (!m.has(r.team_id)) m.set(r.team_id, { team_id: r.team_id, nome: r.team, punti: 0, p1: 0, p2: 0, p3: 0 });
        const ct = m.get(r.team_id);
        ct.punti += pts;
        if (pos === 1) ct.p1++; else if (pos === 2) ct.p2++; else if (pos === 3) ct.p3++;
      }
    }
  }
  const byCategory = {};
  for (const cat of _RECAP_CAT_ORDER) {
    const athletes = [...(byCatAthlete.get(cat) || new Map()).values()]
      .map(a => ({ ...a, gare: a.gareSet.size, gareSet: undefined }))
      .sort((a, b) => b.punti - a.punti);
    const teams = [...(byCatTeam.get(cat) || new Map()).values()].sort((a, b) => b.punti - a.punti);
    if (athletes.length || teams.length) {
      byCategory[cat] = { label: _RECAP_CAT_LABELS[cat], topAthlete: athletes[0] || null, topTeam: teams[0] || null };
    }
  }
  return {
    year, month,
    totalGare: garaSet.size,
    totalRisultati: rows.length,
    topAthletes: [...byAthlete.values()].sort((a, b) => b.punti - a.punti).slice(0, 5),
    topTeams: [...byTeam.values()].sort((a, b) => b.punti - a.punti).slice(0, 5),
    byCategory,
  };
}

function _monthlyRecapText(recap) {
  const lines = [];
  lines.push(`RIEPILOGO ${_MONTH_NAMES_IT[recap.month - 1].toUpperCase()} ${recap.year}`);
  lines.push(`${recap.totalGare} gare disputate`);
  lines.push('');
  if (recap.topAthletes.length) {
    lines.push('🏆 TOP ATLETI DEL MESE');
    recap.topAthletes.forEach((a, i) => lines.push(`${i + 1}. ${a.cognome} ${a.nome} (${a.team || 'N/D'}) — ${a.punti} pt, ${a.wins} vittorie`));
    lines.push('');
  }
  if (recap.topTeams.length) {
    lines.push('🚴 TOP TEAM DEL MESE');
    recap.topTeams.forEach((t, i) => lines.push(`${i + 1}. ${t.nome || t.team_id} — ${t.punti} pt, ${t.wins} vittorie`));
  }
  return lines.join('\n');
}

app.get('/api/admin/monthly-recap/latest', requireAdmin, async (req, res) => {
  try {
    if (!supabase) return res.json({ recap: null });
    const { data, error } = await supabase.from('kv_store').select('key, value')
      .like('key', 'monthly_recap_%').order('key', { ascending: false }).limit(1);
    if (error) throw error;
    res.json({ recap: data?.[0]?.value || null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/monthly-recap/:year/:month', requireAdmin, async (req, res) => {
  try {
    const year = parseInt(req.params.year, 10), month = parseInt(req.params.month, 10);
    if (!year || !month || month < 1 || month > 12) return res.status(400).json({ error: 'anno/mese non validi' });
    const resultsRaw = readDataJson('results_raw.json') || [];
    const recap = _computeMonthlyRecap(resultsRaw, year, month);
    res.json({ recap, text: _monthlyRecapText(recap) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Controllo automatico, chiamato da /api/cron/tick: se oggi è il giorno 1
// del mese e il riepilogo del mese appena concluso non è ancora stato
// generato (flag persistito in kv_store, sopravvive ai redeploy — a
// differenza di una variabile in memoria), lo genera e notifica l'admin via
// push. Il flag stesso è la protezione da invii doppi, niente throttle
// separato necessario.
async function _checkMonthlyRecap() {
  if (!supabase) return;
  const now = new Date();
  if (now.getDate() !== 1) return;
  let month = now.getMonth(); // 0-based: mese-1 = mese scorso (1-based)
  let year = now.getFullYear();
  if (month === 0) { month = 12; year -= 1; }
  const key = `monthly_recap_${year}-${String(month).padStart(2, '0')}`;
  try {
    const { data } = await supabase.from('kv_store').select('key').eq('key', key).single();
    if (data) return; // già generato/inviato per questo mese
    const resultsRaw = readDataJson('results_raw.json') || [];
    const recap = _computeMonthlyRecap(resultsRaw, year, month);
    const text = _monthlyRecapText(recap);
    const { error } = await supabase.from('kv_store')
      .upsert({ key, value: { ...recap, text }, updated_at: now.toISOString() });
    if (error) throw error;
    const admins = await rawQuery(`SELECT id FROM users WHERE role='admin'`).then(r => r.rows).catch(() => []);
    for (const a of admins) {
      sendPushToUser(a.id, {
        title: '📊 Riepilogo mensile pronto',
        body: `${_MONTH_NAMES_IT[month - 1]} ${year}: ${recap.topAthletes[0] ? recap.topAthletes[0].cognome + ' ' + recap.topAthletes[0].nome + ' in testa' : 'testo pronto in dashboard'}.`,
        url: '/#/dashboard',
      }).catch(() => {});
    }
    console.log(`[monthly-recap] Generato e notificato per ${year}-${month}`);
  } catch (e) { console.warn('[monthly-recap] error:', e.message); }
}

// ══════════════════════════════════════════════════════════════════════════════
// Percorsi gara ricostruiti automaticamente (vedi server/route-builder.js) —
// oggetto in kv_store chiave "race_routes", indicizzato per calendar id
// (condiviso fra tutte le categorie della stessa gara/evento).
// ══════════════════════════════════════════════════════════════════════════════
const { buildRaceRoute } = require('./route-builder');

async function readRaceRoutes() {
  if (supabase) {
    const { data, error } = await supabase.from('kv_store').select('value').eq('key', 'race_routes').single();
    if (error && error.code !== 'PGRST116') console.error('[race_routes] read error:', error.message);
    return data?.value || {};
  }
  return {};
}
async function writeRaceRoutes(obj) {
  if (supabase) {
    const { error } = await supabase.from('kv_store')
      .upsert({ key: 'race_routes', value: obj, updated_at: new Date().toISOString() });
    if (error) throw new Error('Supabase write error: ' + error.message);
  }
}

app.get('/api/race-route/:calId', async (req, res) => {
  const routes = await readRaceRoutes();
  const r = routes[req.params.calId];
  if (!r) return res.status(404).json({ error: 'Percorso non disponibile' });
  res.json(r);
});

// Job in background (come pcs-import/xpix): geocodifica + instradamento
// hanno un ritmo imposto dalle policy dei servizi gratuiti usati (Nominatim
// max ~1 richiesta/sec), quindi un giro completo su tutto il calendario
// richiede diversi minuti — non può essere sincrono su una singola richiesta HTTP.
let _routeBuilderJob = null; // { running, log[], done, total, skipped, failed, startedAt }

app.post('/api/admin/route-builder/run', requireAdmin, async (req, res) => {
  if (_routeBuilderJob?.running) return res.status(409).json({ error: 'Già in corso' });
  const force = !!req.body?.force;
  const limit = req.body?.limit ? parseInt(req.body.limit, 10) : null;

  _routeBuilderJob = { running: true, log: [], done: 0, total: 0, skipped: 0, failed: 0, startedAt: new Date().toISOString() };
  res.json({ ok: true, message: 'Generazione percorsi avviata in background' });

  (async () => {
    const job = _routeBuilderJob;
    try {
      const [calendar, raceDetails] = await Promise.all([
        readDataJsonFromGH('calendar.json'),
        readDataJsonFromGH('race_details.json'),
      ]);
      const routes = await readRaceRoutes();
      // Una voce per calendar id — l'evento, non la singola categoria.
      let todo = (calendar || []).filter(g => g.id && (force || !routes[g.id]));
      if (limit) todo = todo.slice(0, limit);
      job.total = todo.length;
      job.log.push(`${todo.length} gare da elaborare (su ${(calendar||[]).length} nel calendario).`);

      for (const g of todo) {
        // race_details.json è indicizzato con la stessa convenzione degli id
        // di calendar.json (stesso slug nome+data) — verificato sui dati reali.
        const det = (raceDetails || {})[g.id];
        if (!det) { job.skipped++; job.done++; continue; }
        try {
          const built = await buildRaceRoute(det);
          if (built) {
            routes[g.id] = built;
            await writeRaceRoutes(routes);
            job.log.push(`✓ ${g.nome} — ${built.isCircuit ? 'circuito (segnaposto)' : (built.geometry ? built.distanceKm + ' km' : 'solo partenza')}`);
          } else {
            job.skipped++;
            job.log.push(`— ${g.nome}: testo insufficiente, saltata`);
          }
        } catch (e) {
          job.failed++;
          job.log.push(`✗ ${g.nome}: ${e.message}`);
        }
        job.done++;
        if (job.log.length > 300) job.log = job.log.slice(-300);
      }
      job.log.push(`Completato: ${job.done} elaborate, ${job.skipped} saltate, ${job.failed} errori.`);
    } catch (e) {
      job.log.push('ERRORE FATALE: ' + e.message);
    } finally {
      job.running = false;
    }
  })();
});

app.get('/api/admin/route-builder/status', requireAdmin, (req, res) => {
  if (!_routeBuilderJob) return res.json({ running: false, log: [], done: 0, total: 0 });
  res.json(_routeBuilderJob);
});
async function readPendingVideos() {
  if (supabase) {
    const { data, error } = await supabase.from('kv_store').select('value').eq('key', 'pending_videos').single();
    if (error && error.code !== 'PGRST116') console.error('[pending] read error:', error.message);
    return data?.value || [];
  }
  try { return JSON.parse(fs.readFileSync(PENDING_VIDEOS_PATH, 'utf8')); } catch { return []; }
}
async function writePendingVideos(arr) {
  if (supabase) {
    const { error } = await supabase.from('kv_store')
      .upsert({ key: 'pending_videos', value: arr, updated_at: new Date().toISOString() });
    if (error) throw new Error('Supabase write error: ' + error.message);
    return;
  }
  fs.writeFileSync(PENDING_VIDEOS_PATH, JSON.stringify(arr, null, 2));
}

// Endpoint PUBBLICO — usato dal frontend in produzione invece del file statico
// Serve sempre la versione live di videos.json (aggiornata dall'admin)
app.get('/api/videos', async (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.json(await readVideos());
});

// Lista tutti i video approvati (senza cache — legge sempre dal disco)
app.get('/api/admin/videos', requireAdmin, async (req, res) => {
  res.json(await readVideos());
});

// Endpoint pubblico: c'è una diretta IN CORSO ORA da segnalare all'apertura
// del sito? Limita il controllo ai video is_live la cui gara_id contiene una
// data entro ±1 giorno da oggi (le dirette più vecchie sono già concluse da
// tempo, non ha senso ricontrollarle a ogni apertura) — poi verifica lo stato
// reale su YouTube (liveStreamingDetails.actualStartTime senza actualEndTime)
// tramite lo stesso helper già usato per la coda scraper.
// Raccoglie i candidati "diretta di oggi" (video/tappe con is_live=true e
// data == oggi) e il loro stato live/orario da YouTube — condiviso fra
// /api/live-now (chiamato dal client) e checkLiveTransitionsAndNotify()
// (chiamato dal cron server-side per le notifiche push, indipendente da
// eventuali utenti collegati in quel momento).
async function _getLiveNowState() {
  if (!YOUTUBE_API_KEY) return { candidates: [], infoById: {}, todayStr: '' };
  const videos = await readVideos();
  // Data odierna nel fuso delle gare (Italia), non UTC del server: vicino
  // alla mezzanotte le due possono differire di un giorno.
  const todayStr = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
  const candidates = []; // { gid, v, videoId, dateStr }
  // I bucket "virtuali" (Presentazioni/Programmi TV/Altro — nessuna gara
  // collegata, vedi window.openMediaAddForm) non hanno nessuna data-gara da
  // leggere dalla chiave: senza questa eccezione una diretta lì dentro
  // restava marcata "in corso" per sempre, mai controllata su YouTube e
  // quindi mai spostata automaticamente tra i video normali a fine diretta
  // (segnalato dal vivo). Sono bucket piccoli (poche righe): controllarli
  // sempre, senza il filtro "solo data di oggi", ha un costo trascurabile.
  const EXTRA_BUCKET_KEYS = new Set(['__PRESENTAZIONI__', '__PROGRAMMI_TV__', '__ALTRO__']);
  for (const [gid, arr] of Object.entries(videos)) {
    const isExtraBucket = EXTRA_BUCKET_KEYS.has(gid);
    for (const v of (arr || [])) {
      if (!v.is_live) continue;
      let dateStr;
      if (isExtraBucket) {
        dateStr = todayStr; // bypass del filtro data — vedi commento sopra
      } else {
        // Una tappa caricata in anticipo (chiave sintetica "calId::data tappa",
        // vedi window._maddSubmitStageVideo) ha la data della TAPPA dopo "::",
        // non quella di inizio del giro embedded nel calId — usarla altrimenti
        // il banner/countdown/notifica scatterebbe (o non scatterebbe mai) nel
        // giorno sbagliato per ogni tappa successiva alla prima.
        const stageIdx = gid.lastIndexOf('::');
        dateStr = stageIdx !== -1 ? gid.slice(stageIdx + 2) : (gid.match(/_(\d{4}-\d{2}-\d{2})/) || [])[1];
        // Confronto sulla data ESATTA di oggi, non una tolleranza di ±1 giorno:
        // un organizzatore che apre lo streaming in "sala d'attesa" con un
        // giorno di anticipo (isLiveNow risulta vero su YouTube anche prima
        // che la gara inizi davvero) altrimenti veniva mostrato/notificato un
        // giorno prima del reale inizio della tappa.
        if (dateStr !== todayStr) continue;
      }
      const videoId = _extractYouTubeId(v.url);
      if (!videoId) continue;
      candidates.push({ gid, v, videoId, dateStr });
    }
  }
  if (!candidates.length) return { candidates, infoById: {}, todayStr };
  const infoById = await fetchVideosInfoBatch(candidates.map(c => c.videoId), YOUTUBE_API_KEY);
  return { candidates, infoById, todayStr };
}

// ── Notifiche push "diretta iniziata" ────────────────────────────────────
// Persistenza dei video_id già notificati oggi (kv_store, sopravvive ai
// riavvii del server free-tier) — evita di rinotificare la stessa diretta
// ad ogni tick del cron finché resta "isLiveNow".
async function readLiveNotified() {
  if (supabase) {
    const { data, error } = await supabase.from('kv_store').select('value').eq('key', 'live_notified').maybeSingle();
    if (error) console.error('[live-notified] read error:', error.message);
    return data?.value || {};
  }
  return {};
}
async function writeLiveNotified(obj) {
  if (supabase) {
    const { error } = await supabase.from('kv_store').upsert({ key: 'live_notified', value: obj, updated_at: new Date().toISOString() });
    if (error) console.error('[live-notified] write error:', error.message);
  }
}

// Manda la notifica push per ogni candidato isLiveNow non ancora notificato
// oggi. Riusata sia dal cron server-side sia (con throttle condiviso) dalle
// chiamate client a /api/live-now, così la notifica parte più rapidamente
// quando c'è già qualcuno sul sito, senza dover aspettare il prossimo tick
// del pinger esterno (~10 min) né fare una seconda chiamata a YouTube.
async function _notifyLiveCandidates(liveCands, todayStr) {
  if (!liveCands.length) return;
  try {
    const notified = await readLiveNotified();
    let changed = false;
    for (const c of liveCands) {
      if (notified[c.videoId]) continue;
      // Chiave sintetica "calId::data tappa": la gara reale non esiste
      // ancora, rimanda alla pagina del calendario (l'unica esistente finora).
      const cleanGid = c.gid.includes('::') ? c.gid.split('::')[0] : c.gid;
      await sendPushToAll({
        title: '🔴 Diretta iniziata!',
        body: c.v.title || 'Una diretta è appena iniziata',
        url: `/gara/${encodeURIComponent(cleanGid)}`,
      });
      notified[c.videoId] = todayStr;
      changed = true;
    }
    // Pulizia: tieni solo le ultime 48h, altrimenti l'oggetto cresce all'infinito
    for (const [vid, d] of Object.entries(notified)) {
      if (d === todayStr) continue;
      if ((Date.now() - new Date(d).getTime()) / 86400000 > 2) delete notified[vid];
    }
    if (changed) await writeLiveNotified(notified);
  } catch (e) { console.warn('[live-notify]', e.message); }
}

// Chiamata dal cron server-side (vedi /api/cron/tick): rileva il momento
// esatto in cui una diretta programmata passa da "non ancora iniziata" a
// "isLiveNow" su YouTube, e manda una notifica push a tutti gli iscritti —
// funziona anche per chi non ha il sito aperto in quel momento.
async function checkLiveTransitionsAndNotify() {
  try {
    const { candidates, infoById, todayStr } = await _getLiveNowState();
    const liveCands = candidates.filter(c => infoById[c.videoId]?.isLiveNow);
    await _notifyLiveCandidates(liveCands, todayStr);
  } catch (e) { console.warn('[live-notify]', e.message); }
}

app.get('/api/live-now', async (req, res) => {
  res.set('Cache-Control', 'no-cache');
  try {
    const { candidates, infoById, todayStr } = await _getLiveNowState();
    if (!candidates.length) return res.json({ live: null, upcoming: null });

    const todayMs = Date.now();
    // Notifica push opportunistica: se c'è già traffico sul sito la diretta
    // appena iniziata viene notificata subito invece di aspettare il
    // prossimo tick del pinger esterno (~10 min) — throttle condiviso con
    // /api/cron/tick tramite _lastLiveCheck, quindi anche con molti client
    // collegati in parallelo la scansione non riparte più di una volta ogni
    // 3 min, e non blocca la risposta a questa richiesta (fire-and-forget).
    if (Date.now() - _lastLiveCheck >= 3 * 60 * 1000) {
      _lastLiveCheck = Date.now();
      const liveCandsForNotify = candidates.filter(c => infoById[c.videoId]?.isLiveNow);
      _notifyLiveCandidates(liveCandsForNotify, todayStr);
    }
    const allLiveNow = candidates.filter(c => infoById[c.videoId]?.isLiveNow);
    const liveNow = allLiveNow[0];
    if (liveNow) {
      const toLive = c => ({
        gara_id: c.gid,
        title: c.v.title || c.gid,
        channel: c.v.channel || '',
        url: c.v.url,
        video_id: c.videoId,
      });
      return res.json({
        live: toLive(liveNow),
        // Fino a 2 dirette in contemporanea (multi-schermo): null se ce n'è
        // solo una, altrimenti le prime 2 trovate — il client mostra un
        // pulsante "guarda entrambe" solo quando questo campo è valorizzato.
        liveSecond: allLiveNow.length > 1 ? toLive(allLiveNow[1]) : null,
        upcoming: null,
      });
    }

    // Nessuna diretta attiva ORA: se una di oggi ha un orario programmato
    // futuro noto (scheduledStartTime, salvato al momento dell'inserimento
    // del link — vedi _fetchYouTubeVideoMeta), la segnaliamo come "upcoming"
    // per mostrare un countdown sul sito prima che inizi davvero.
    // (candidates è già filtrato sulla data di oggi da _getLiveNowState)
    const upcomingCands = candidates
      .map(c => ({ ...c, scheduledStart: c.v.scheduled_start || infoById[c.videoId]?.scheduledStartTime || null }))
      .filter(c => c.scheduledStart && new Date(c.scheduledStart).getTime() > todayMs)
      .sort((a, b) => new Date(a.scheduledStart) - new Date(b.scheduledStart));
    const next = upcomingCands[0];

    res.json({
      live: null,
      upcoming: next ? {
        gara_id: next.gid,
        title: next.v.title || next.gid,
        channel: next.v.channel || '',
        url: next.v.url,
        video_id: next.videoId,
        scheduled_start: next.scheduledStart,
      } : null,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Stato "è ancora davvero live" per OGNI diretta di oggi (non solo le prime
// due mostrate dal banner) — usato dalla pagina Media per spostare una
// diretta appena conclusa fuori dalla sezione "In Diretta Ora" verso "A
// seguire", invece di lasciarla lì semplicemente perché la sua data è
// ancora quella di oggi (is_live=true è un flag statico impostato
// all'inserimento, non riflette da solo la fine reale della trasmissione).
app.get('/api/live-status-today', async (req, res) => {
  res.set('Cache-Control', 'no-cache');
  try {
    const { candidates, infoById } = await _getLiveNowState();
    const status = {};
    for (const c of candidates) status[c.videoId] = !!infoById[c.videoId]?.isLiveNow;
    res.json(status);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Recupera i metadati REALI del video da YouTube — data di pubblicazione
// (snippet.publishedAt) e logo del canale — per gli inserimenti manuali che
// altrimenti avrebbero sempre la data odierna (rendendo inutile un
// ordinamento cronologico "dal più vecchio al più recente") e un'iniziale
// generica al posto del vero logo del canale.
// Ritorna { published_at, channel_avatar } con valori null quando non
// disponibili (URL non riconosciuto, manca la API key, chiamata fallita) —
// i chiamanti ricadono sulla data odierna / iniziale come prima.
async function _fetchYouTubeVideoMeta(url) {
  const videoId = _extractYouTubeId(url);
  if (!videoId || !YOUTUBE_API_KEY) return { published_at: null, channel_avatar: null, scheduled_start: null };
  try {
    const info = (await fetchVideosInfoBatch([videoId], YOUTUBE_API_KEY))[videoId];
    if (!info) return { published_at: null, channel_avatar: null, scheduled_start: null };
    const channel_avatar = info.channelId ? await _getChannelAvatar(info.channelId) : null;
    return { published_at: info.publishedAt || null, channel_avatar, scheduled_start: info.scheduledStartTime || null };
  } catch { return { published_at: null, channel_avatar: null, scheduled_start: null }; }
}

// Metadati (titolo, nome pagina, copertina) di un link video Facebook,
// via scraping dei meta tag Open Graph della pagina pubblica — NON la
// Graph API (che richiederebbe un'app Meta con access token): Facebook
// serve questi tag già pronti a chi si presenta con lo user-agent del
// proprio crawler ufficiale (usato da WhatsApp/Messenger per le anteprime
// dei link), quindi funziona per qualunque video pubblico senza
// autenticazione. Segue anche i redirect dei link "condividi" (facebook.com/share/v/...).
//
// Restituisce anche canonical_url: il player pubblico incorporabile
// (plugins/video.php) NON accetta un link "condividi" (facebook.com/share/v/...,
// verificato dal vivo — mostra "Video non disponibile" anche seguendo il
// redirect da solo) né un link di una diretta ancora sotto /watch/live/?v=...
// (stesso errore) — vuole l'URL canonico finale, ed è lo stesso identico
// video sotto /watch/?v=... (diretta) o /pagina/videos/ID/ (video normale).
// Quindi l'URL salvato per un video Facebook deve sempre essere quello
// risolto qui, non quello incollato dall'admin.
async function _fetchFacebookVideoMeta(url, _depth = 0) {
  const empty = { title: null, channel: null, thumbnail: null, canonical_url: null };
  if (_depth > 3) return empty;
  const https = require('https');
  try {
    const result = await new Promise((resolve, reject) => {
      const req = https.get(url, {
        headers: { 'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)' },
      }, (r) => {
        if ([301, 302, 303, 307, 308].includes(r.statusCode) && r.headers.location) {
          r.resume();
          return resolve({ redirect: r.headers.location });
        }
        let data = '';
        r.on('data', d => data += d);
        r.on('end', () => resolve({ html: data }));
      });
      req.on('error', reject);
      req.setTimeout(10000, () => req.destroy(new Error('timeout')));
    });
    if (result.redirect) return _fetchFacebookVideoMeta(result.redirect, _depth + 1);
    const html = result.html || '';
    const og = (prop) => {
      const m = html.match(new RegExp(`<meta[^>]+property=["']og:${prop}["'][^>]+content=["']([^"']*)["']`, 'i'))
        || html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+property=["']og:${prop}["']`, 'i'));
      return m ? m[1].replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&') : null;
    };
    // /watch/live/?v=ID non è accettato dal player, /watch/?v=ID (stesso ID) sì.
    const canonical = (og('url') || url).replace(/\/watch\/live\/(\?|$)/i, '/watch/$1');
    return { title: og('title'), channel: og('site_name'), thumbnail: og('image'), canonical_url: canonical };
  } catch { return empty; }
}

// Usato dal form "Aggiungi video" in admin per compilare da solo titolo e
// nome pagina quando si incolla un link Facebook, come già succede per
// YouTube via oEmbed (che invece non serve qui, girando lato client, perché
// il fetch diretto a facebook.com dal browser è bloccato da CORS).
app.get('/api/fb-video-meta', requireAuth, async (req, res) => {
  const url = req.query.url;
  if (!url || !/^https?:\/\/(www\.|m\.|web\.)?(facebook\.com|fb\.watch)\//i.test(url)) {
    return res.status(400).json({ error: 'URL Facebook non valido' });
  }
  res.json(await _fetchFacebookVideoMeta(url));
});

// Submit URL YouTube (utenti autenticati)
app.post('/api/videos/submit', requireAuth, async (req, res) => {
  try {
    const { gara_id, cal_id, url, title, description, channel, atleta_ids, is_live } = req.body;
    if (!gara_id || !url) return res.status(400).json({ error: 'gara_id e url obbligatori' });
    // Usa sempre gara_id (include la categoria es. _JUN_M, _ELI_M) come chiave
    // così ogni categoria della stessa gara ha i propri video separati
    const key = gara_id;
    const tags = [...new Set(String(atleta_ids || '').split(',').map(s => s.trim()).filter(Boolean))].join(',');
    const ytMeta = await _fetchYouTubeVideoMeta(url);
    if (req.user.role === 'admin') {
      const videos = await readVideos();
      if (!videos[key]) videos[key] = [];
      if (videos[key].some(v => v.url === url)) return res.status(409).json({ error: 'Video già presente' });
      videos[key].push({ url, title: title || url, description: description || '', channel: channel || req.user.display_name || 'Admin', published_at: ytMeta.published_at || new Date().toISOString().slice(0,10), channel_avatar: ytMeta.channel_avatar, atleta_ids: tags, is_live: !!is_live, scheduled_start: ytMeta.scheduled_start });
      await writeVideos(videos);
      return res.json({ ok: true, status: 'approved' });
    }
    const pending = await readPendingVideos();
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2,7);
    pending.push({ id, gara_id, cal_id: key, type: 'youtube', url, title: title || url, description: description || '', channel: channel || '', atleta_ids: tags, is_live: !!is_live, published_at: ytMeta.published_at, channel_avatar: ytMeta.channel_avatar, scheduled_start: ytMeta.scheduled_start, submitted_by: req.user.display_name || req.user.email, submitted_at: new Date().toISOString() });
    await writePendingVideos(pending);
    res.json({ ok: true, status: 'pending' });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Upload file video (utenti autenticati) — multer inline per evitare dipendenza da videoUpload rimosso
const videoUpload = multer({
  storage: supabase ? multer.memoryStorage() : multer.diskStorage({
    destination: UPLOADS_DIR,
    filename: (req, file, cb) => cb(null, 'vid_' + Date.now() + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 500 * 1024 * 1024, files: 2, parts: 30 },
  fileFilter: (req, file, cb) => {
    if (/^video\/(mp4|quicktime|x-msvideo|webm|x-matroska)$/.test(file.mimetype)) cb(null, true);
    else cb(new Error('Solo file video MP4, MOV, AVI, WebM, MKV'));
  },
});

app.post('/api/videos/upload-file', requireAuth, videoUpload.single('video'), async (req, res) => {
  try {
    const { gara_id, cal_id, title, channel, atleta_ids } = req.body; // cal_id ignorato, usiamo sempre gara_id
    if (!gara_id) return res.status(400).json({ error: 'gara_id mancante' });
    if (!req.file) return res.status(400).json({ error: 'Nessun file ricevuto' });
    const vtags = [...new Set(String(atleta_ids || '').split(',').map(s => s.trim()).filter(Boolean))].join(',');
    const ext = path.extname(req.file.originalname).toLowerCase() || '.mp4';
    const filename = `vid_${Date.now()}${ext}`;
    let videoUrl;
    if (supabase) {
      const { error } = await supabase.storage.from('videos').upload(filename, req.file.buffer, { contentType: req.file.mimetype, upsert: true });
      if (error) throw new Error(error.message);
      videoUrl = supabase.storage.from('videos').getPublicUrl(filename).data.publicUrl;
    } else {
      fs.writeFileSync(path.join(UPLOADS_DIR, filename), req.file.buffer || fs.readFileSync(req.file.path));
      videoUrl = `/uploads/${filename}`;
    }
    const key = gara_id; // usa sempre gara_id (con categoria) come chiave
    if (req.user.role === 'admin') {
      const videos = await readVideos();
      if (!videos[key]) videos[key] = [];
      videos[key].push({ url: videoUrl, title: title || filename, description: '', channel: channel || req.user.display_name || 'Admin', published_at: new Date().toISOString().slice(0,10), atleta_ids: vtags });
      await writeVideos(videos);
      return res.json({ ok: true, status: 'approved', url: videoUrl });
    }
    const pending = await readPendingVideos();
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2,7);
    pending.push({ id, gara_id, cal_id: key, type: 'upload', url: videoUrl, title: title || filename, description: '', channel: channel || '', atleta_ids: vtags, submitted_by: req.user.display_name || req.user.email, submitted_at: new Date().toISOString() });
    await writePendingVideos(pending);
    res.json({ ok: true, status: 'pending', url: videoUrl });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Admin: lista video in attesa di approvazione
// Sposta a mano le "dirette caricate in anticipo" sul gara_id reale, senza
// aspettare il prossimo scrape (vedi _reconcilePendingStageVideos).
app.post('/api/admin/videos/reconcile-pending', requireAdmin, async (req, res) => {
  try { res.json({ ok: true, changed: await _reconcilePendingStageVideos() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/videos/pending', requireAdmin, async (req, res) => {
  res.json({ videos: await readPendingVideos() });
});

// Admin: approva video in attesa
app.post('/api/admin/videos/pending/:id/approve', requireAdmin, async (req, res) => {
  try {
    const pending = await readPendingVideos();
    const i = pending.findIndex(v => v.id === req.params.id);
    if (i === -1) return res.status(404).json({ error: 'Non trovato' });
    const v = pending[i];
    const videos = await readVideos();
    const key = v.cal_id || v.gara_id;
    if (!videos[key]) videos[key] = [];
    videos[key].push({ url: v.url, title: v.title, description: v.description || '', channel: v.channel || v.submitted_by || '', published_at: v.published_at || (v.submitted_at || '').slice(0, 10), channel_avatar: v.channel_avatar || null, atleta_ids: v.atleta_ids || '', is_live: !!v.is_live, scheduled_start: v.scheduled_start || null });
    await writeVideos(videos);
    pending.splice(i, 1);
    await writePendingVideos(pending);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Admin: rifiuta video in attesa
app.post('/api/admin/videos/pending/:id/reject', requireAdmin, async (req, res) => {
  try {
    const pending = await readPendingVideos();
    const i = pending.findIndex(v => v.id === req.params.id);
    if (i === -1) return res.status(404).json({ error: 'Non trovato' });
    pending.splice(i, 1);
    await writePendingVideos(pending);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Aggiungi video manualmente a una gara (admin diretto, senza pending)
app.post('/api/admin/videos/:calId', requireAdmin, async (req, res) => {
  try {
    const { calId } = req.params;
    const { url, title, channel, description } = req.body;
    if (!url) return res.status(400).json({ error: 'url obbligatorio' });
    const videos = await readVideos();
    if (!videos[calId]) videos[calId] = [];
    // Evita duplicati per URL
    if (videos[calId].some(v => v.url === url)) return res.status(409).json({ error: 'Video già presente per questa gara' });
    const ytMeta = await _fetchYouTubeVideoMeta(url);
    videos[calId].push({
      url, title: title || url,
      description: description || '',
      channel: channel || 'Admin',
      published_at: ytMeta.published_at || new Date().toISOString().slice(0,10),
      channel_avatar: ytMeta.channel_avatar,
      score: 1,
    });
    await writeVideos(videos);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Sposta un video da una gara a un'altra
app.post('/api/admin/videos/:calId/:idx/move', requireAdmin, async (req, res) => {
  try {
    const { calId, idx } = req.params;
    const { newCalId } = req.body;
    if (!newCalId) return res.status(400).json({ error: 'newCalId obbligatorio' });
    const videos = await readVideos();
    if (!videos[calId]?.[parseInt(idx)]) return res.status(404).json({ error: 'Video non trovato' });
    const v = videos[calId].splice(parseInt(idx), 1)[0];
    if (!videos[calId].length) delete videos[calId];
    if (!videos[newCalId]) videos[newCalId] = [];
    videos[newCalId].unshift(v);
    await writeVideos(videos);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/admin/videos/:calId/:idx', requireAdmin, async (req, res) => {
  try {
    const { calId, idx } = req.params;
    const videos = await readVideos();
    if (!videos[calId]) return res.status(404).json({ error: 'Gara non trovata' });
    videos[calId].splice(parseInt(idx), 1);
    if (!videos[calId].length) delete videos[calId];
    await writeVideos(videos);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Promuove un video a principale. Lo sposta nella chiave "primary_key" (quella
// letta per prima dalla pagina) e lo mette in cima, così diventa l'hero.
app.post('/api/admin/videos/:calId/:idx/promote', requireAdmin, async (req, res) => {
  try {
    const { calId, idx } = req.params;
    const { primary_key } = req.body || {};
    const videos = await readVideos();
    const list = videos[calId];
    const i = parseInt(idx);
    if (!list || !list[i]) return res.status(404).json({ error: 'Video non trovato' });
    const [v] = list.splice(i, 1);
    if (!list.length) delete videos[calId];

    const dest = primary_key || calId;
    if (!videos[dest]) videos[dest] = [];
    // rimuovi eventuale duplicato già presente nella dest
    videos[dest] = videos[dest].filter(x => x.url !== v.url);
    videos[dest].unshift(v);
    await writeVideos(videos);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Tag corridori su un video (admin imposta la lista completa)
app.post('/api/admin/videos/:calId/:idx/tags', requireAdmin, async (req, res) => {
  try {
    const { calId, idx } = req.params;
    const { atleta_ids } = req.body;
    const videos = await readVideos();
    const v = videos[calId] && videos[calId][parseInt(idx)];
    if (!v) return res.status(404).json({ error: 'Video non trovato' });
    v.atleta_ids = [...new Set(String(atleta_ids || '').split(',').map(s => s.trim()).filter(Boolean))].join(',');
    await writeVideos(videos);
    res.json({ ok: true, atleta_ids: v.atleta_ids });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Self-tag su un video: atleta verificato aggiunge/toglie sé stesso;
// admin può taggare un atleta_id qualsiasi (body.atleta_id).
app.post('/api/videos/:calId/:idx/self-tag', requireAuth, async (req, res) => {
  try {
    const { calId, idx } = req.params;
    const videos = await readVideos();
    const v = videos[calId] && videos[calId][parseInt(idx)];
    if (!v) return res.status(404).json({ error: 'Video non trovato' });
    let targetId = null;
    if (req.user.role === 'admin' && req.body.atleta_id) {
      targetId = String(req.body.atleta_id).trim();
    } else {
      const prof = await queries.getAthleteProfile(req.user.id);
      if (!prof || !['active','approved'].includes(prof.status) || !prof.atleta_id)
        return res.status(403).json({ error: 'Solo gli atleti verificati possono taggarsi' });
      targetId = String(prof.atleta_id).trim();
    }
    if (!targetId) return res.status(400).json({ error: 'atleta_id mancante' });
    const tagged = req.body.tagged !== false;
    const cur = new Set(String(v.atleta_ids || '').split(',').map(s => s.trim()).filter(Boolean));
    if (tagged) cur.add(targetId); else cur.delete(targetId);
    v.atleta_ids = [...cur].join(',');
    await writeVideos(videos);
    res.json({ ok: true, atleta_ids: v.atleta_ids });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Cambia annata di un video esordienti: target = 'ES1' | 'ES2' | 'both'
app.post('/api/admin/videos/:calId/:idx/set-year', requireAdmin, async (req, res) => {
  try {
    const { calId, idx } = req.params;
    const { target } = req.body;
    const videos = await readVideos();
    const list = videos[calId];
    const i = parseInt(idx);
    if (!list || !list[i]) return res.status(404).json({ error: 'Video non trovato' });
    const m = calId.match(/^(.+)_ES([12])_([MF])$/);
    if (!m) return res.status(400).json({ error: 'Non è una gara esordienti' });
    const es1 = `${m[1]}_ES1_${m[3]}`, es2 = `${m[1]}_ES2_${m[3]}`;
    const v = list[i];

    // Rimuovi il video dalla chiave corrente
    list.splice(i, 1);
    if (!list.length) delete videos[calId];

    const addTo = (key) => {
      if (!videos[key]) videos[key] = [];
      if (!videos[key].some(x => x.url === v.url)) videos[key].push(v);
    };
    if (target === 'both') { addTo(es1); addTo(es2); }
    else if (target === 'ES2') addTo(es2);
    else addTo(es1);

    await writeVideos(videos);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.patch('/api/admin/videos/:calId/:idx', requireAdmin, async (req, res) => {
  try {
    const { calId, idx } = req.params;
    const { url, title, channel, is_live, live_ended } = req.body;
    const videos = await readVideos();
    if (!videos[calId]?.[parseInt(idx)]) return res.status(404).json({ error: 'Video non trovato' });
    const v = videos[calId][parseInt(idx)];
    if (url) v.url = url;
    if (title !== undefined) v.title = title;
    if (channel !== undefined) v.channel = channel;
    if (is_live !== undefined) v.is_live = !!is_live;
    // Distinto da is_live: per le dirette senza rilevamento automatico (es.
    // Facebook, che non ha un equivalente della YouTube Data API) permette di
    // segnare a mano "questa diretta è finita" mantenendo il badge 🔴 DIRETTA
    // (storico) ma spostandola fuori da "In Diretta Ora" — stesso comportamento
    // che per YouTube avviene da solo tramite /api/live-status-today.
    if (live_ended !== undefined) v.live_ended = !!live_ended;
    await writeVideos(videos);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ══════════════════════════════════════════════════════════════════════════════
// PCS Photo Import (admin)
// ══════════════════════════════════════════════════════════════════════════════

const { importPcsPhotos } = require('./pcs-scraper');

// Stato import in memoria — un solo job alla volta
let _pcsImportJob = null; // { running, log[], stats }

app.post('/api/admin/pcs-import', requireAdmin, async (req, res) => {
  if (_pcsImportJob?.running) return res.status(409).json({ error: 'Import già in corso' });

  const cats = req.body.cats || ['ELI_M', 'ELI_F', 'JUN_M', 'JUN_F'];
  const skipExisting = req.body.skipExisting !== false;

  _pcsImportJob = { running: true, log: [], stats: null, startedAt: new Date().toISOString() };
  res.json({ ok: true, message: 'Import avviato in background' });

  importPcsPhotos(supabase, queries, {
    cats,
    skipExisting,
    onProgress: msg => {
      console.log(msg);
      if (_pcsImportJob) _pcsImportJob.log.push(msg);
    },
  })
    .then(stats => { if (_pcsImportJob) { _pcsImportJob.running = false; _pcsImportJob.stats = stats; } })
    .catch(e  => { if (_pcsImportJob) { _pcsImportJob.running = false; _pcsImportJob.log.push('ERRORE: ' + e.message); } });
});

app.get('/api/admin/pcs-import/status', requireAdmin, (req, res) => {
  if (!_pcsImportJob) return res.json({ running: false, log: [], stats: null });
  res.json(_pcsImportJob);
});

// ══════════════════════════════════════════════════════════════════════════════
// Import completo (Playwright) — foto + social per atleti e team
// ══════════════════════════════════════════════════════════════════════════════

let _fullImportJob = null; // { running, log[], startedAt, exitCode }

app.post('/api/admin/full-import', requireAdminOrLocal, (req, res) => {
  // Questo script apre un browser sul PC locale — non può girare su Render
  if (process.env.RENDER) return res.status(400).json({ error: 'Import disponibile solo in locale (non su Render). Usa Avvia.bat e accedi a localhost:8002.' });
  if (_fullImportJob?.running) return res.status(409).json({ error: 'Import già in corso' });

  const { spawn } = require('child_process');
  const mode = req.body.mode || 'all'; // 'all' | 'athletes' | 'teams'
  const force = !!req.body.force;

  // mode: 'all' | 'athletes' | 'teams' | 'fc' | 'fc-athletes' | 'fc-teams'
  const scriptArgs = [];
  if (mode === 'athletes' || mode === 'fc-athletes') scriptArgs.push('--athletes');
  if (mode === 'teams'    || mode === 'fc-teams')    scriptArgs.push('--teams');
  if (mode.startsWith('fc'))                         scriptArgs.push('--fc');
  if (force)                                         scriptArgs.push('--force');

  const scriptPath = path.join(__dirname, 'run-import.js');
  const secret = process.env.SUPABASE_SECRET;
  if (!secret) return res.status(500).json({ error: 'SUPABASE_SECRET non impostato sul server' });

  _fullImportJob = { running: true, log: [], startedAt: new Date().toISOString(), exitCode: null };
  res.json({ ok: true, message: 'Import avviato — apri Chrome e attendi' });

  const proc = spawn(process.execPath, [scriptPath, ...scriptArgs], {
    env: { ...process.env, SUPABASE_SECRET: secret },
    cwd: __dirname,
  });

  const onLine = line => {
    if (!_fullImportJob) return;
    console.log('[import]', line);
    _fullImportJob.log.push(line);
    if (_fullImportJob.log.length > 2000) _fullImportJob.log.shift();
  };

  let buf = '';
  proc.stdout.on('data', d => {
    buf += d.toString();
    const lines = buf.split('\n');
    buf = lines.pop();
    lines.forEach(onLine);
  });
  proc.stderr.on('data', d => {
    d.toString().split('\n').filter(Boolean).forEach(l => onLine('[ERR] ' + l));
  });
  proc.on('close', code => {
    if (buf) onLine(buf);
    if (_fullImportJob) { _fullImportJob.running = false; _fullImportJob.exitCode = code; }
    console.log('[import] terminato con codice', code);
  });
});

app.get('/api/admin/full-import/status', requireAdminOrLocal, (req, res) => {
  if (!_fullImportJob) return res.json({ running: false, log: [], startedAt: null });
  res.json(_fullImportJob);
});

app.delete('/api/admin/full-import', requireAdminOrLocal, (req, res) => {
  if (_fullImportJob) _fullImportJob = { ..._fullImportJob, running: false, log: [...(_fullImportJob.log||[]), '--- Reset manuale ---'] };
  res.json({ ok: true });
});

// Import media per un singolo atleta (usato dopo cambio team)
app.post('/api/admin/import-atleta', requireAdminOrLocal, (req, res) => {
  if (process.env.RENDER) return res.status(400).json({ error: 'Import disponibile solo in locale' });
  if (_fullImportJob?.running) return res.status(409).json({ error: 'Import già in corso' });

  const { atleta_id, nome, cognome } = req.body || {};
  if (!atleta_id || !nome || !cognome) return res.status(400).json({ error: 'atleta_id, nome, cognome obbligatori' });

  const { spawn } = require('child_process');
  const scriptPath = path.join(__dirname, 'run-import.js');
  const secret = process.env.SUPABASE_SECRET;
  if (!secret) return res.status(500).json({ error: 'SUPABASE_SECRET non impostato' });

  _fullImportJob = { running: true, log: [], startedAt: new Date().toISOString(), exitCode: null };
  res.json({ ok: true, message: `Import avviato per ${cognome} ${nome}` });

  const proc = spawn(process.execPath, [
    scriptPath,
    '--athletes', '--force',
    `--atleta-id=${atleta_id}`,
    `--nome=${nome}`,
    `--cognome=${cognome}`,
  ], { env: { ...process.env, SUPABASE_SECRET: secret }, cwd: __dirname });

  const onLine = line => {
    if (!_fullImportJob) return;
    console.log('[import-atleta]', line);
    _fullImportJob.log.push(line);
  };
  let buf = '';
  proc.stdout.on('data', d => {
    buf += d.toString();
    const lines = buf.split('\n'); buf = lines.pop(); lines.forEach(onLine);
  });
  proc.stderr.on('data', d => d.toString().split('\n').filter(Boolean).forEach(l => onLine('[ERR] ' + l)));
  proc.on('close', code => {
    if (buf) onLine(buf);
    if (_fullImportJob) { _fullImportJob.running = false; _fullImportJob.exitCode = code; }
    console.log('[import-atleta] terminato con codice', code);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// PCS Risultati — lettura dati dalla tabella pcs_results
// ══════════════════════════════════════════════════════════════════════════════

// Risultati PCS per una gara del circuito (pos 11+, distacchi, ecc.)
app.get('/api/pcs-results/gara/:garaId', async (req, res) => {
  try {
    // Prima leggi dalla tabella race-page (completa), poi fallback su per-atleta
    const { data: raceData, error: raceErr } = await supabase
      .from('pcs_gara_results')
      .select('atleta_id, rider_name, team_name, posizione, distacco, pcs_race_slug')
      .eq('gara_id', req.params.garaId)
      .order('posizione', { ascending: true })
      .limit(300);
    if (!raceErr && raceData && raceData.length) {
      return res.json(raceData);
    }
    // Fallback: per-atleta (risultati parziali dallo scraper profilo)
    const { data, error } = await supabase
      .from('pcs_results')
      .select('atleta_id, gara_name, posizione, distacco, pcs_race_slug')
      .eq('gara_id', req.params.garaId)
      .order('posizione', { ascending: true })
      .limit(200);
    if (error) throw error;
    res.json(data || []);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Supabase limita di default a 1000 righe per query (il .limit(5000) viene ignorato).
// Pagina con .range() per leggere TUTTI i profili pcs_atleta — altrimenti gli atleti
// oltre il 1000° spariscono dal frontend (pagina 404).
async function _fetchAllPcsProfiles(select = 'entity_id, new_value') {
  if (!supabase) return [];
  const all = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('entity_overrides').select(select)
      .eq('entity_type', 'pcs_atleta').eq('field', 'profile')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    if (!data || !data.length) break;
    all.push(...data);
    if (data.length < PAGE) break;
  }
  return all;
}

// Tutti i risultati PCS per un atleta (circuito + extra)
// Restituisce atleti creati da import PCS, in formato extra_roster.json (per il frontend)
// Pagina tutte le righe pcs_gara_results con un atleta_id (oltre il limite di 1000 di Supabase)
async function _fetchAllPcsResultRiders() {
  if (!supabase) return [];
  const all = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    // Il roster "extra" descrive gli atleti di OGGI: le gare dell'archivio storico (CIC_*) e quelle di stagioni passate (data nel gara_id)
    // sono state importate da PCS con tutti i partecipanti, ma non devono far comparire corridori di anni fa nel roster della squadra di allora.
    const { data, error } = await supabase
      .from('pcs_gara_results').select('atleta_id, rider_name, team_name, gara_id')
      .not('atleta_id', 'is', null).not('gara_id', 'like', 'CIC\\_%').range(from, from + PAGE - 1);
    if (error) throw error;
    if (!data || !data.length) break;
    const _cy = new Date().getFullYear();
    for (const r of data) {
      const yr = parseInt(((String(r.gara_id || '')).match(/(\d{4})-\d{2}-\d{2}/) || [])[1] || '0', 10);
      if (yr && yr < _cy) continue;
      all.push(r);
    }
    if (data.length < PAGE) break;
  }
  return all;
}

// Pagina gli override di team su entity atleta (modifica profilo) — priorità massima
async function _fetchAllAtletaTeamOverrides() {
  if (!supabase) return {};
  const map = {};
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('entity_overrides').select('entity_id, field, new_value')
      .eq('entity_type', 'atleta').in('field', ['team', 'team_id']).range(from, from + PAGE - 1);
    if (error) throw error;
    if (!data || !data.length) break;
    for (const o of data) { (map[o.entity_id] ||= {})[o.field] = o.new_value; }
    if (data.length < PAGE) break;
  }
  return map;
}

// Risolve identità + team di un atleta PCS unendo le fonti. Priorità del team:
//   override atleta (team_id/team) > profilo pcs_atleta > fuzzy match nome > derivato dal nome.
function _resolvePcsAthlete(aid, sample, profMap, ovMap, teamIndex) {
  const prof = profMap[aid] || {};
  const ov   = ovMap[aid]   || {};
  let cognome = prof.cognome, nome = prof.nome;
  if (!cognome && !nome && sample?.rider_name) {
    const parsed = _parsePcsRiderName(sample.rider_name);
    cognome = parsed.cognome; nome = parsed.nome;
  }
  // Ultimo fallback: deriva da atleta_id (COGNOME_NOME, ultimo segmento = nome)
  if (!cognome && !nome && aid) {
    const parts = aid.split('_');
    nome = (parts.pop() || '').toUpperCase();
    cognome = parts.join(' ').toUpperCase();
  }
  const categoria = prof.categoria || _garaIdToCategoria(sample?.gara_id || '');
  const genere    = prof.genere || (categoria.endsWith('_F') ? 'F' : 'M');
  let teamId   = (ov.team_id || '').trim() || (prof.team_id || '').trim() || null;
  let teamNome = (ov.team || '').trim() || prof.team_nome || sample?.team_name || 'SCONOSCIUTO';
  if (!teamId) {
    const real = _findExistingTeam(teamNome, teamIndex, genere);
    if (real) { teamId = real.tid; teamNome = real.nome; }
    else teamId = _makeTeamId(teamNome);
  } else {
    // se il team_id risolto è reale, usa il suo nome ufficiale
    const realById = teamIndex.find(e => e.tid === teamId);
    if (realById) teamNome = realById.nome;
  }
  return { cognome, nome, categoria, genere, team_id: teamId, team_nome: teamNome };
}

// Insieme delle chiavi atleti FCI (athletes.json), cache 5 min.
let _fciKeysCache = null, _fciKeysTs = 0;
function _fciAthleteKeys() {
  if (_fciKeysCache && (Date.now() - _fciKeysTs) < 300000) return _fciKeysCache;
  let keys = new Set();
  try {
    const p = path.join(__dirname, '..', 'data', 'athletes.json');
    keys = new Set(Object.keys(JSON.parse(fs.readFileSync(p, 'utf8'))));
  } catch {}
  _fciKeysCache = keys; _fciKeysTs = Date.now();
  return keys;
}

function _levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      d[i][j] = a[i - 1] === b[j - 1] ? d[i - 1][j - 1]
        : 1 + Math.min(d[i - 1][j], d[i][j - 1], d[i - 1][j - 1]);
    }
  }
  return d[m][n];
}

// Indice cognome|team_id → [nome,...] degli atleti FCI, TENENDO CONTO degli
// eventuali override di squadra (stesso ovMap che risolve i candidati PCS,
// vedi _resolvePcsAthlete) — altrimenti il confronto usa due team_id diversi
// per la stessa persona (es. SAVEKIN_ILIA ha team_id "NEUTRAL_TEAM" nei dati
// FCI grezzi ma è stato riassegnato a "LOKOMOTIV_MANAS" via override, quindi
// senza applicare l'override qui il match cognome+squadra non scatterebbe
// mai). Serve a scartare i "fantasmi" PCS-only che sono in realtà lo STESSO
// atleta FCI con una trascrizione diversa del nome (es. nomi cirillici:
// "ILIA" negli esiti FCI vs "ILYA" nel roster PCS). Ricostruito ad ogni
// chiamata di _buildPcsRosterMap (già cache 90s a quel livello).
// Parole "vuote" per il confronto a sottoinsieme sotto — un nome/cognome
// composto ("Jose Juan", "Di Luna") non deve far fallire il match solo
// perché contiene una preposizione o una particella che l'altra fonte non
// riporta allo stesso modo.
const _FCI_DUP_NOISE = new Set(['DE','DEL','DELLA','DI','DA','LA','LO','LE','Y','VAN','VON','DER','DEN']);
function _fciDupWords(s) {
  return String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Z\s]/g, ' ').split(/\s+/).filter(w => w.length >= 2 && !_FCI_DUP_NOISE.has(w));
}
function _buildFciFuzzyIndex(ovMap) {
  const byCognomeTeam = new Map();
  // Indice per squadra: copre il caso in cui cognome/nome sono stati divisi
  // nel punto SBAGLIATO (nome composto, es. "Balliana Enrico Andrea" letto
  // come cognome "Balliana Enrico" + nome "Andrea") — un confronto per
  // cognome ESATTO come sopra non troverebbe mai il match, perché anche il
  // campo cognome differisce tra le due fonti, non solo il nome.
  const byTeam = new Map();
  try {
    const p = path.join(__dirname, '..', 'data', 'athletes.json');
    const all = JSON.parse(fs.readFileSync(p, 'utf8'));
    for (const a of Object.values(all)) {
      if (!a.cognome) continue;
      const teamId = ovMap[a.id]?.team_id || a.team_id;
      if (!teamId) continue;
      const key = `${a.cognome.toUpperCase()}|${teamId}`;
      if (!byCognomeTeam.has(key)) byCognomeTeam.set(key, []);
      byCognomeTeam.get(key).push((a.nome || '').toUpperCase());
      const words = _fciDupWords(`${a.cognome} ${a.nome || ''}`);
      if (words.length >= 2) {
        if (!byTeam.has(teamId)) byTeam.set(teamId, []);
        byTeam.get(teamId).push(words);
      }
    }
  } catch {}
  return { byCognomeTeam, byTeam };
}

// Un candidato PCS-only è un probabile "fantasma" duplicato se esiste già
// un atleta FCI nella stessa squadra che è quasi certamente la stessa
// persona, per uno di due motivi:
// 1) stesso cognome ESATTO e nome a distanza di edit <= 2 (soglia bassa
//    apposta: sorelle/fratelli con stesso cognome e stessa squadra sono
//    rari ma possibili, non vogliamo scartarli) — refuso/trascrizione,
//    es. "Marco"/"Marko";
// 2) le parole di cognome+nome del candidato sono un SOTTOINSIEME di
//    quelle di un atleta FCI della stessa squadra (o viceversa), almeno 2
//    parole — copre sia un nome composto troncato ("Brandon" ⊂ "Brandon
//    Davide") sia un cognome/nome divisi nel punto sbagliato da una delle
//    due fonti ("Balliana Enrico"+"Andrea" vs "Balliana"+"Enrico Andrea":
//    l'insieme di parole {Balliana,Enrico,Andrea} coincide comunque) —
//    segnalato dal vivo con screenshot, profili "fantasma" (zero risultati
//    propri) mai scartati perché il controllo 1) da solo non li vedeva.
function _isLikelyFciDuplicate(fuzzyIndex, cognome, nome, teamId) {
  if (!cognome || !teamId) return false;
  const { byCognomeTeam, byTeam } = fuzzyIndex;
  if (nome) {
    const names = byCognomeTeam.get(`${cognome.toUpperCase()}|${teamId}`);
    const n = nome.toUpperCase();
    if (names && names.some(fciNome => fciNome === n || _levenshtein(fciNome, n) <= 2)) return true;
  }
  const candWords = _fciDupWords(`${cognome} ${nome || ''}`);
  if (candWords.length < 2) return false;
  const teamList = byTeam.get(teamId);
  if (!teamList) return false;
  const candSet = new Set(candWords);
  for (const fciWords of teamList) {
    const fciSet = new Set(fciWords);
    const shorter = candSet.size <= fciSet.size ? candSet : fciSet;
    const longer = candSet.size <= fciSet.size ? fciSet : candSet;
    if (shorter.size >= 2 && [...shorter].every(w => longer.has(w))) return true;
  }
  return false;
}

// Costruisce la mappa team_id → { nome, atleti[] } degli atleti PCS.
// IMPORTANTE: include SOLO atleti PCS-only (non in athletes.json). Gli atleti FCI
// hanno già un team dai risultati ufficiali; il loro team si cambia solo con un
// override esplicito, applicato a parte dal frontend (così non finiscono nel team
// sbagliato per via di un team_name PCS incoerente, es. nazionali/guest).
// Cache in-memory: questa funzione pagina 3 tabelle Supabase intere (pcs_gara_results
// arriva a 10mila+ righe) a OGNI caricamento del sito da OGNI visitatore — misurato
// a ~3.6s in produzione, il singolo endpoint più lento del caricamento iniziale.
// I dati sottostanti cambiano solo per azioni admin (import/rematch/merge PCS),
// quindi un TTL breve più invalidazione esplicita sui punti di scrittura elimina
// quasi tutto il costo per il caso comune senza rischiare dati stantii a lungo.
let _pcsRosterMapCache = null, _pcsRosterMapTs = 0;
const _PCS_ROSTER_CACHE_TTL = 90000;
function _invalidatePcsRosterCache() { _pcsRosterMapCache = null; _pcsRosterInflight = null; }
// Stale-while-revalidate: oltre il TTL si serve subito l'ultima mappa e la si
// ricostruisce in background (una ricostruzione alla volta). Prima, allo scadere
// dei 90 s, il primo visitatore aspettava 4-8 s (e il frontend dopo 4 s rinuncia
// e mostra il sito senza gli atleti PCS). Dopo un'invalidazione esplicita (azione
// admin) non c'è nulla da servire: si aspetta la mappa nuova, come prima.
let _pcsRosterInflight = null;
function _buildPcsRosterMap() {
  const fresca = _pcsRosterMapCache && (Date.now() - _pcsRosterMapTs) < _PCS_ROSTER_CACHE_TTL;
  if (fresca) return Promise.resolve(_pcsRosterMapCache);
  if (!_pcsRosterInflight) {
    const p = _buildPcsRosterMapNow();
    _pcsRosterInflight = p;
    const libera = () => { if (_pcsRosterInflight === p) _pcsRosterInflight = null; };
    p.then(libera, libera);
  }
  if (_pcsRosterMapCache) { _pcsRosterInflight.catch(() => {}); return Promise.resolve(_pcsRosterMapCache); }
  return _pcsRosterInflight;
}
async function _buildPcsRosterMapNow() {
  const [riders, profRows, ovMap] = await Promise.all([
    _fetchAllPcsResultRiders(),
    _fetchAllPcsProfiles(),
    _fetchAllAtletaTeamOverrides(),
  ]);
  const profMap = {};
  for (const r of profRows) { try { profMap[r.entity_id] = JSON.parse(r.new_value); } catch {} }
  const teamIndex = _buildTeamIndex();
  const fciKeys = _fciAthleteKeys();

  const seen = {};
  for (const r of riders) { if (r.atleta_id && !seen[r.atleta_id]) seen[r.atleta_id] = r; }
  for (const aid of Object.keys(profMap)) { if (!(aid in seen)) seen[aid] = null; }
  for (const aid of Object.keys(ovMap)) { if (!(aid in seen)) seen[aid] = null; }
  // togli gli atleti FCI: li gestisce il frontend coi dati ufficiali + override
  for (const aid of Object.keys(seen)) { if (fciKeys.has(aid)) delete seen[aid]; }

  const fuzzyIndex = _buildFciFuzzyIndex(ovMap);
  const result = {};
  for (const aid of Object.keys(seen)) {
    const a = _resolvePcsAthlete(aid, seen[aid], profMap, ovMap, teamIndex);
    if (!a.cognome && !a.nome) continue;
    // Stesso cognome + stessa squadra + nome quasi identico a un atleta FCI
    // già esistente (vedi _isLikelyFciDuplicate): quasi certamente lo stesso
    // corridore con una trascrizione diversa del nome, non un fantasma
    // nuovo — saltalo invece di creare un secondo profilo duplicato.
    if (_isLikelyFciDuplicate(fuzzyIndex, a.cognome, a.nome, a.team_id)) continue;
    if (!result[a.team_id]) result[a.team_id] = { nome: a.team_nome, atleti: [] };
    if (!result[a.team_id].atleti.find(x => x.atleta_id === aid)) {
      result[a.team_id].atleti.push({ atleta_id: aid, cognome: a.cognome, nome: a.nome, categoria: a.categoria, genere: a.genere });
    }
  }
  _pcsRosterMapCache = result; _pcsRosterMapTs = Date.now();
  return result;
}

app.get('/api/data/pcs-extra-roster', async (req, res) => {
  if (!supabase) return res.json({});
  try { res.json(await _buildPcsRosterMap()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Mappa atleta_id → { team_id, team } degli override manuali di team (entity atleta).
// Usata dal frontend per riassegnare gli atleti FCI al team scelto (atleti + risultati).
app.get('/api/data/atleta-team-overrides', async (req, res) => {
  if (!supabase) return res.json({});
  try { res.json(await _fetchAllAtletaTeamOverrides()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Righe risultato aggiunte/corrette a mano da un admin (persistono su Postgres,
// così sopravvivono a redeploy e a nuovi passaggi dello scraper FCI, che
// sovrascrive results_raw.json ma non tocca questa tabella). Il frontend le
// unisce a resultsRaw al caricamento di globalData.
// ordini d'arrivo di ciclocross inseriti a mano (li unisce ciclocross.js ai dati del ciclocross)
app.get('/api/data/manual-results-cx', async (req, res) => {
  try {
    const [cross, legacy] = await Promise.all([queries.getCxManualResults(), queries.getAllManualResults()]);
    const ids = await _cxCalendarIds(legacy.map(r => r.gara_id));
    const righe = _cxSelectManualRows(legacy, cross, ids);
    res.json(righe.map(({ id, gara_id, posizione, cognome, nome, atleta_id, team, tempo, updated_at }) =>
      ({ id, gara_id, posizione, cognome, nome, atleta_id, team, tempo, updated_at })));
  } catch (e) { console.warn('[manual-results-cx]', e.message); res.status(500).json({ error: 'non disponibile' }); }
});

async function _manualiStrada() {
  const rows = await queries.getAllManualResults();
  const cx = await _cxCalendarIds(rows.map(r => r.gara_id));
  return rows.filter(r => !cx.has(cxLib.raceBaseId(r.gara_id)));
}
app.get('/api/data/manual-results', async (req, res) => {
  try {
    res.json(_dropSupersededManualResults(await _manualiStrada()));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Una riga manuale è "superata" quando lo scraper FCI ha nel frattempo
// pubblicato un risultato REALE per lo stesso atleta nella stessa data — il
// gara_id scrapato spesso ha un suffisso categoria/genere diverso da quello
// usato per l'inserimento manuale (fatto sul gara_id del calendario, ancora
// senza suffisso), quindi il confronto va fatto su (atleta_id, data) e non
// sul gara_id esatto. Qui la nascondiamo solo dalla risposta (il frontend fa
// lo stesso identico filtro) senza toccare il DB: la riga resta visibile e
// cancellabile a mano dalla pagina admin di gestione risultati.
function _dropSupersededManualResults(rows) {
  if (!Array.isArray(rows) || !rows.length) return rows || [];
  const resultsRaw = readDataJson('results_raw.json') || [];
  const realKeys = new Set(resultsRaw.filter(r => r.atleta_id && r.data).map(r => `${r.atleta_id}|${r.data}`));
  return rows.filter(r => !(r.atleta_id && r.data && realKeys.has(`${r.atleta_id}|${r.data}`)));
}

// Stessa tabella punti-base dello scraper FCI (scraper/fci_complete_scraper.py BASE_PTS)
const _MANUAL_BASE_PTS = { 1: 15, 2: 12, 3: 10, 4: 8, 5: 6, 6: 5, 7: 4, 8: 3, 9: 2, 10: 1 };

// I km sono uguali per tutti i corridori della stessa gara: se non specificato,
// li prende da un'altra riga (manuale o scrapata) della stessa gara_id.
async function _resolveManualKm(garaId) {
  try {
    const siblings = await queries.getManualResults(garaId);
    const fromManual = siblings.find(r => r.km)?.km;
    if (fromManual) return fromManual;
  } catch {}
  const resultsRaw = readDataJson('results_raw.json') || [];
  const fromScraped = resultsRaw.find(r => r.gara_id === garaId && r.km)?.km;
  return fromScraped || '';
}

// Crea il profilo pcs_atleta (Supabase + extra_roster.json) se l'atleta inserito a
// mano non esiste ancora da nessuna parte — stesso meccanismo usato per gli atleti
// creati dall'import PCS, così ha subito una scheda profilo e finisce nel roster
// del team giusto invece di restare "orfano".
async function _ensureManualAthleteProfile({ atletaId, cognome, nome, teamId, teamNome, categoria, genere }) {
  if (_fciAthleteKeys().has(atletaId)) return false; // già un atleta FCI, non toccare
  if (supabase) {
    const { data: existing } = await supabase.from('entity_overrides')
      .select('id').eq('entity_type', 'pcs_atleta').eq('field', 'profile').eq('entity_id', atletaId).maybeSingle();
    if (existing) return false; // profilo già presente
    const { error } = await supabase.from('entity_overrides').upsert([{
      entity_type: 'pcs_atleta', entity_id: atletaId, field: 'profile',
      new_value: JSON.stringify({ cognome, nome, team_id: teamId, team_nome: teamNome, categoria, genere }),
      edited_by: null,
    }], { onConflict: 'entity_type,entity_id,field' });
    if (error) { console.warn('[manual-result] creazione profilo fallita:', error.message); return false; }
  }
  // Roster locale (fallback quando Supabase non è raggiungibile dal frontend)
  try {
    const rosterPath = path.join(__dirname, '..', 'data', 'extra_roster.json');
    let roster = {};
    try { roster = JSON.parse(fs.readFileSync(rosterPath, 'utf8')); } catch {}
    if (!roster[teamId]) roster[teamId] = { nome: teamNome, atleti: [] };
    if (!roster[teamId].atleti.find(a => a.atleta_id === atletaId)) {
      roster[teamId].atleti.push({ atleta_id: atletaId, nome, cognome, categoria, genere });
      fs.writeFileSync(rosterPath, JSON.stringify(roster, null, 2), 'utf8');
      _commitExtraRosterToGH(roster).catch(() => {});
    }
  } catch (e) { console.warn('[manual-result] extra_roster.json update fallito:', e.message); }
  return true;
}

// Corpo condiviso tra l'inserimento admin (pannello gestionale) e quello
// pubblico via foto ordine d'arrivo (vedi POST /api/gara/:garaId/manual-result
// più sotto) — stessa identica logica di risoluzione atleta/team/punti,
// solo endpoint e permessi diversi. edited_by traccia sempre il vero utente
// che ha inviato la riga (admin o appassionato), utile per capire la fonte
// in caso di correzioni da fare.
let _socialQueueTimer = null;
function scheduleSocialQueue(ms = 90000) {
  clearTimeout(_socialQueueTimer);
  _socialQueueTimer = setTimeout(() => queueSocialPostsForToday().catch(e => console.warn('[social] queue:', e.message)), ms);
}
async function _submitManualResult(req, res) {
  try {
    const garaId = req.params.garaId;
    const { posizione, cognome, nome, team, tempo, km, media,
            nome_gara, data, categoria, genere, tipo, moltiplicatore,
            campionato_regionale, campionato_italiano, regione, punti_override, atleta_id: atletaIdOverride, disciplina, manual_id } = req.body || {};
    if (manual_id != null && req.user?.role !== 'admin') return res.status(403).json({ error: 'Accesso riservato agli amministratori' });
    if (manual_id != null && (!Number.isInteger(manual_id) || manual_id < 1 || manual_id > 2147483647)) {
      return res.status(400).json({ error: 'Modifica del risultato manuale non valida' });
    }
    // ciclocross: la riga resta nel ciclocross (punti e classifiche del ciclocross), mai tra i risultati su strada.
    // Lo decide il server dal calendario del ciclocross, non il modulo: una gara di ciclocross resta tale anche se il body dice altro
    const cxCal = (await _cxCalendarIds([garaId])).has(cxLib.raceBaseId(garaId));
    if (disciplina === 'ciclocross' && !cxCal) return res.status(400).json({ error: 'Questa gara non è nel calendario del ciclocross' });
    const isCx = cxCal;
    const cognomeU = String(cognome || '').trim().toUpperCase();
    const nomeU    = String(nome || '').trim().toUpperCase();
    const teamU    = String(team || '').trim().toUpperCase();
    // Cognome è opzionale SOLO se c'è un team: serve per le gare a squadre
    // (crono a squadre), dove si vuole correggere posizione/distacco/nome
    // squadra di una riga SENZA per forza indicare già un corridore — niente
    // atleta_id in quel caso, la riga conta solo per la classifica squadre
    // (nessun finto "atleta" creato, vedi sotto).
    if (!posizione || (!cognomeU && !teamU)) return res.status(400).json({ error: 'posizione e (cognome o team) obbligatori' });
    const pos      = parseInt(posizione, 10);
    const mult     = parseInt(moltiplicatore, 10) || 1;
    const puntiBase = _MANUAL_BASE_PTS[pos] || 0;
    // Scala ridotta per formati minori (es. "tipo pista": pochi partecipanti,
    // non rappresentativa come una gara normale — l'admin può forzare il
    // punteggio EFFETTIVO invece di quello calcolato dalla tabella standard,
    // senza toccare punti_base (resta lo storico "quanto varrebbe normalmente").
    const puntiOverride = punti_override != null && punti_override !== '' ? Math.round(Number(punti_override)) : null;
    // atleta_id esplicito (usato dal form "Aggiungi risultati" quando il
    // corridore è stato appena creato lì per lì da un profilo omonimo GIA'
    // ESISTENTE ma in un'altra categoria/team: _uniqueManualAthleteId ha
    // dovuto disambiguare l'id, es. "PELHAN_TJAS_2" invece del semplice
    // "PELHAN_TJAS" già occupato — segnalato dal vivo: senza questo, ricalcolare
    // l'id qui dal solo cognome/nome tornava a collidere col profilo vecchio,
    // vanificando la disambiguazione appena fatta e mischiando il risultato
    // nuovo sotto la categoria/team sbagliati). Va bene solo se combacia
    // ancora con cognome/nome della riga, altrimenti si ignora.
    const atletaId = (atletaIdOverride && String(atletaIdOverride).startsWith(_makeAtletaId(cognomeU, nomeU)))
      ? String(atletaIdOverride)
      : (cognomeU ? _makeAtletaId(cognomeU, nomeU) : '');

    // "Tipo pista": la regola (punteggio dimezzato, SOLO i primi 5, zero da
    // qui in poi) deve valere per QUALSIASI riga aggiunta a questa gara —
    // anche a mano dal pannello admin, che non passa punti_override e non
    // sa nulla di questa eccezione. Se una gara ha già almeno una riga
    // tipo_pista, si eredita per ogni nuova riga sulla stessa gara_id,
    // indipendentemente da cosa arriva nel body: senza, aggiungere un 6°
    // classificato dal pannello gli assegnava punti pieni da tabella
    // standard invece di azzerarli.
    let effectiveTipo = tipo || 'regionale';
    if (effectiveTipo !== 'tipo_pista') {
      const siblings = await queries.getManualResults(garaId).catch(() => []);
      if (siblings.some(s => s.tipo === 'tipo_pista')) effectiveTipo = 'tipo_pista';
    }
    const TIPO_PISTA_POINTS = { 1: 7, 2: 6, 3: 5, 4: 4, 5: 3 };
    const puntiEffettiviFinal = effectiveTipo === 'tipo_pista'
      ? (TIPO_PISTA_POINTS[pos] || 0)
      : (puntiOverride != null ? puntiOverride : puntiBase * mult);

    // Team: fuzzy-match su teams.json (rispettando il genere) così finisce nel
    // team reale invece di crearne uno doppione con una stringa leggermente diversa
    let finalTeamId = teamU ? _makeTeamId(teamU) : '';
    let finalTeamNome = teamU;
    if (teamU) {
      const resolved = _findExistingTeam(teamU, _buildTeamIndex(), genere || '');
      if (resolved) { finalTeamId = resolved.tid; finalTeamNome = resolved.nome; }
    }

    // Km: se non specificato, eredita quello della gara (uguale per tutti)
    const finalKm = km || await _resolveManualKm(garaId);

    if (atletaId && atletaId !== '_' && !isCx) {   // nel ciclocross i corridori vengono dai risultati: niente profilo su strada
      // Il profilo pcs_atleta vuole la categoria in formato CODICE (es. "AL_F",
      // "ES1_F"), non l'etichetta leggibile ("Allievi", "Esordienti 1° Anno") che
      // arriva dal form — altrimenti getRankingFileCode non la riconosce e la
      // pagina team non riesce a metterla nel tab/roster giusto. _garaIdToCategoria
      // legge il codice dal SUFFISSO del gara_id (es. "..._AL_M") — ma non ogni
      // gara_id ce l'ha (es. gare a squadre/miste come questa, segnalato dal
      // vivo: "..._2026-09-06" senza suffisso), e in quel caso ricade sul
      // default hardcoded 'ELI_M', SBAGLIATO per qualunque altra categoria
      // (creato un profilo Allievi mostrato come Elite-Under23). Se il body
      // porta già un codice valido (il form bulk lo manda sempre così, vedi
      // _mrDeriveMeta lato client), va preferito al fallback da gara_id.
      const _CAT_CODE_RE = /^(ELI|JUN|AL|ES1|ES2)_[MF]$/;
      const profCategoria = (categoria && _CAT_CODE_RE.test(categoria)) ? categoria : _garaIdToCategoria(garaId);
      const profGenere = (genere === 'M' || genere === 'F') ? genere : (profCategoria.endsWith('_F') ? 'F' : 'M');
      await _ensureManualAthleteProfile({
        atletaId, cognome: cognomeU, nome: nomeU,
        teamId: finalTeamId, teamNome: finalTeamNome,
        categoria: profCategoria, genere: profGenere,
      });
    }

    const row = await queries.upsertManualResult({
      gara_id: garaId,
      posizione: pos,
      cognome: cognomeU,
      nome: nomeU,
      atleta_id: atletaId,
      team: finalTeamNome,
      team_id: finalTeamId,
      tempo: tempo || '',
      nome_gara: nome_gara || '',
      data: data || '',
      categoria: categoria || '',
      genere: genere || '',
      tipo: effectiveTipo,
      moltiplicatore: mult,
      campionato_regionale: !!campionato_regionale,
      campionato_italiano: !!campionato_italiano,
      regione: regione || '',
      km: finalKm || '',
      media: media || '',
      punti_base: puntiBase,
      punti_effettivi: puntiEffettiviFinal,
      edited_by: req.user.id,
      disciplina: isCx ? 'ciclocross' : 'strada',
      manual_id,
    });
    if (!row) return res.status(404).json({ error: 'Risultato manuale non trovato per questa gara' });
    // 13/12/2026: reinserendo un ordine d'arrivo, dove cambiava l'atleta restava anche la riga vecchia nella stessa posizione
    // (il conflitto e su gara, posizione e atleta) e la pagina mescolava vecchio e nuovo (Allievi donne di Legnaro)
    if (req.user?.role === 'admin' && manual_id == null && row.id) await queries.deleteOlderManualAtPosition(garaId, pos, row.id).catch(e => console.warn('[manual-result] pulizia posizione', e.message));
    if (isCx) _cxTutteCache.rows = null;
    if (req.user?.role === 'admin' && !isCx && manual_id == null && req.body.source !== 'pdf') scheduleSocialQueue();   // pubblicazione automatica dopo 90 s (le altre righe del podio arrivano a ruota)
    res.json({ ok: true, row });
  } catch (e) { res.status(500).json({ error: e.message }); }
}

app.post('/api/admin/gara/:garaId/manual-result', requireAdmin, _submitManualResult);
// Stesso endpoint per chi non è admin ma è loggato — permette agli
// appassionati di inserire risultati (tipicamente trascritti da una foto
// dell'ordine d'arrivo ufficiale, vedi /api/gara/:garaId/ocr-arrivo) senza
// aspettare che passi lo scraper FCI. Richiesta esplicita dell'utente
// 2026-09-03: "deve essere anche possibile da parte degli appassionati".
app.post('/api/gara/:garaId/manual-result', requireAuth, _submitManualResult);

// Chiamato UNA VOLTA dal client dopo un invio massivo di risultati (bulk
// form), non per ogni riga — altrimenti una foto con 40 corridori manderebbe
// 40 notifiche identiche. Notifica gli admin solo se chi ha inserito NON è
// admin (un admin non ha bisogno di essere avvisato delle proprie azioni).
app.post('/api/gara/:garaId/manual-result-notify', requireAuth, async (req, res) => {
  try {
    if (req.user.role === 'admin') return res.json({ ok: true, skipped: true });
    const { nome_gara, count, source } = req.body || {};
    const who = req.user.display_name || req.user.email || 'un utente';
    const r = await sendPushToAdmins({
      title: '📋 Nuovo inserimento risultati',
      body: `${who} ha inserito ${count || ''} risultat${count === 1 ? 'o' : 'i'} per "${nome_gara || req.params.garaId}"${source === 'ocr' ? ' (da foto ordine d\'arrivo)' : ''}`,
      url: `/#/gara/${req.params.garaId}`,
    });
    res.json({ ok: true, ...r });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Estrae l'ordine d'arrivo da una foto del foglio ufficiale FCI (richiesta
// esplicita dell'utente 2026-09-03: molti circoli lo pubblicano/affiggono
// prima che i risultati arrivino sullo scraper). Ritorna righe grezze
// {pos, cognome, nome, team, tempo} — la RISOLUZIONE vera e propria
// (abbinamento all'atleta esistente per categoria/genere, creazione nuovo
// se non trovato, fuzzy-match del team) resta quella già in uso nel form
// "Aggiungi risultati" (window._mrBulkSearch/_submitManualResult):
// qui si legge solo la carta, non si inventa nessuna logica nuova di
// matching, come chiesto esplicitamente ("fai sempre riferimento al
// sistema che c'è già").
// PDF dell'ordine d'arrivo (29/11/2026): puo avere piu categorie, anche amatoriali. Si tengono SOLO le categorie agonistiche
// del sito (Esordienti, Allievi, Juniores, Elite/Under 23, uomini e donne), ciascuna con la sua classifica; le altre si elencano come scartate.
const _OCR_CAT_OK = /^(ELI|JUN|AL|ES1|ES2|ES)_[MF]$/;
const _ocrPdfUsi = new Map();   // utente|giorno -> PDF letti
async function _ocrArrivoPdf(ai, pdfBase64, pagina = '') {
  const NOMI = { ELI: 'Elite/Under 23', JUN: 'Juniores', AL: 'Allievi', ES1: 'Esordienti 1° anno', ES2: 'Esordienti 2° anno' };
  const suggerimento = pagina ? `\n\nIl PDF e stato caricato dalla pagina della categoria ${NOMI[pagina.slice(0, -2)]} ${pagina.endsWith('_F') ? 'donne' : 'uomini'} (codice "${pagina}"). Se il PDF NON scrive il sesso o la categoria della classifica (per esempio c'e solo "AL1"/"AL2" su ogni riga, senza titolo), usa il codice "${pagina}". Se invece il PDF li scrive, valgono quelli del PDF.` : '';
  const msg = await ai.messages.create({
    model: 'claude-sonnet-5',
    thinking: { type: 'disabled' },   // vedi la rotta qui sotto: l'SDK installato non legge i blocchi "thinking"
    max_tokens: 16000,
    messages: [{
      role: 'user',
      content: [
        { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdfBase64 } },
        { type: 'text', text: `Questo PDF contiene l'ordine d'arrivo (classifica) di una gara di ciclismo italiana, su strada o di ciclocross, e puo avere PIU categorie, ognuna con la sua classifica.

Tieni SOLO le categorie agonistiche giovanili ed elite, con questo codice:
- "ES1" = Esordienti 1° anno, "ES2" = Esordienti 2° anno, "ES" = Esordienti senza anno indicato
- "AL" = Allievi / Allieve
- "JUN" = Juniores / Juniores donne
- "ELI" = Elite, Under 23, U23, Elite/Under 23, Open agonisti (Elite)
Aggiungi "_M" per uomini e "_F" per donne (es. "AL_F" = Donne Allieve, "ES2_M" = Esordienti 2° anno uomini).

SCARTA SEMPRE (non trascriverle) tutte le categorie amatoriali o non agonistiche: Master (M1, M2 ... M8, MW, W1, W2...), Amatori, Cicloamatori, Elite Sport, Debuttanti, Veterani, Gentlemen, Supergentlemen, Junior Sport, Primavera, Giovanissimi (G1 ... G6), Promozionali, Cicloturisti, e-bike. Se non sei sicuro che una categoria sia agonistica giovanile/elite, SCARTALA.
"AL1"/"AL2" (Allievi 1° e 2° anno) e "JU1"/"JU2" sono la STESSA categoria (AL o JUN): una sola classifica, con "pos" dalla colonna della posizione di categoria (POS_CAT o simile).
Se una classifica mescola categorie diverse (es. "Allievi + Juniores" in un'unica tabella con la categoria scritta su ogni riga), dividila per categoria usando la colonna categoria di ogni riga, e scarta le righe di categorie amatoriali. In questo caso "pos" e la posizione dentro la propria categoria (1, 2, 3... in ordine di arrivo).

Rispondi SOLO con un oggetto JSON, niente altro testo e niente markdown:
{"categorie":[{"codice":"ES1_M","nome":"come scritto nel PDF","righe":[{"pos":1,"cognome":"ROSSI","nome":"MARIO","team":"NOME SOCIETA","tempo":"00:35:12"}]}],"scartate":["nomi delle categorie scartate, come scritti nel PDF"]}

Regole per le righe: trascrivi esattamente cognome, nome e societa come sono scritti (cognome e nome tutto maiuscolo; se c'e un solo campo "Cognome e Nome" il cognome e di solito la prima parola o le prime parole); "tempo" e il tempo o il distacco se c'e, altrimenti stringa vuota; ignora ritirati, non partiti, squalificati e righe senza posizione. Se il PDF non e un ordine d'arrivo di ciclismo rispondi {"categorie":[],"scartate":[]}.${suggerimento}` },
      ],
    }],
  });
  const text = (msg.content.find(b => b.type === 'text')?.text || '').trim();
  let out;
  try { out = JSON.parse(text.replace(/^```json\s*|\s*```$/g, '').trim()); }
  catch (e) { console.warn('[ocr-arrivo pdf] risposta non leggibile, lunghezza', text.length); throw new Error('Non sono riuscito a leggere il PDF: riprova o inserisci a mano'); }
  const scartate = Array.isArray(out?.scartate) ? out.scartate.map(x => String(x).trim()).filter(Boolean) : [];
  const categorie = [];
  for (const c of (Array.isArray(out?.categorie) ? out.categorie : [])) {
    let codice = String(c?.codice || '').trim().toUpperCase().replace(/^(AL|JU)[12](?=_|$)/, (m, b) => (b === 'JU' ? 'JUN' : 'AL')).replace(/^JU(?=_|$)/, 'JUN');
    // senza il sesso (es. "AL"): vale quello della pagina da cui si e caricato il PDF, se e la stessa categoria
    if (/^(ELI|JUN|AL|ES1|ES2)$/.test(codice) && pagina.startsWith(codice + '_')) codice = pagina;
    if (!_OCR_CAT_OK.test(codice)) { if (c?.nome || codice) scartate.push(String(c.nome || codice)); continue; }   // doppio controllo: solo le categorie del sito
    const righe = (Array.isArray(c.righe) ? c.righe : []).map(r => ({
      pos: parseInt(r.pos, 10) || 0,
      cognome: String(r.cognome || '').trim().toUpperCase(),
      nome: String(r.nome || '').trim().toUpperCase(),
      team: String(r.team || '').trim().toUpperCase(),
      tempo: String(r.tempo || '').trim(),
    })).filter(r => r.pos > 0 && (r.cognome || r.team)).sort((a, b) => a.pos - b.pos);
    if (righe.length) categorie.push({ codice, nome: String(c.nome || codice).trim(), righe });
  }
  return { ok: true, categorie, scartate };
}

app.post('/api/gara/:garaId/ocr-arrivo', requireAuth, async (req, res) => {
  try {
    const ai = getAnthropic();
    if (!ai) return res.status(503).json({ error: 'Estrazione automatica non disponibile al momento' });
    const { image, media_type } = req.body || {};
    if (!image) return res.status(400).json({ error: 'immagine mancante' });
    if (media_type === 'application/pdf') {   // PDF: piu categorie, senza amatori
      // ogni lettura costa: solo PDF veri, non troppo grandi, e al massimo 30 al giorno per utente
      if (typeof image !== 'string' || !image.startsWith('JVBER')) return res.status(400).json({ error: 'Il file non è un PDF' });
      if (image.length > 10 * 1024 * 1024) return res.status(413).json({ error: 'Il PDF è troppo grande (massimo 7 MB)' });
      const oggi = new Date().toISOString().slice(0, 10), chi = `${req.user.id}|${oggi}`;
      const usati = _ocrPdfUsi.get(chi) || 0;
      if (usati >= 30) return res.status(429).json({ error: 'Hai già letto 30 PDF oggi: riprova domani' });
      _ocrPdfUsi.set(chi, usati + 1);
      if (_ocrPdfUsi.size > 5000) for (const k of _ocrPdfUsi.keys()) if (!k.endsWith(oggi)) _ocrPdfUsi.delete(k);
      const pagina = /^(ELI|JUN|AL|ES1|ES2)_[MF]$/.test(String(req.body.categoria || '')) ? req.body.categoria : '';
      return res.json(await _ocrArrivoPdf(ai, image, pagina));
    }
    const mediaType = ['image/jpeg', 'image/png', 'image/webp'].includes(media_type) ? media_type : 'image/jpeg';

    const msg = await ai.messages.create({
      model: 'claude-sonnet-5',
      // SDK Anthropic installato (0.26.1) è precedente all'introduzione dei
      // blocchi "thinking" nella risposta — claude-sonnet-5 ragiona SEMPRE
      // in automatico anche senza chiederlo (a differenza dei modelli
      // precedenti), e un SDK così vecchio non sa deserializzare quel tipo
      // di blocco: la chiamata falliva prima ancora di restituire una
      // risposta, silenziosamente (catch a monte), per OGNI generazione AI
      // del sito da quando il model id è stato aggiornato. Disattivarlo
      // esplicitamente (supportato su questo modello) evita il problema
      // senza dover aggiornare l'SDK in produzione.
      thinking: { type: 'disabled' },
      max_tokens: 2000,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: image } },
          { type: 'text', text: `Questa è la foto di un foglio ufficiale "ORDINE D'ARRIVO" della Federazione Ciclistica Italiana, compilato a macchina o a mano dal giudice di gara. Trascrivi SOLO la tabella dei corridori arrivati (le colonne tipiche sono: N°/Dors., UCI Id, Tessera, Naz., Data di nascita, Cognome e Nome, Tempo, Società) in un array JSON, un oggetto per riga, con questi campi:
- "pos": posizione di arrivo (numero progressivo a sinistra, colonna "N°" — NON il numero di dorsale/pettorale se sono colonne diverse)
- "cognome": cognome del corridore, tutto maiuscolo
- "nome": nome del corridore, tutto maiuscolo (se la riga ha un solo campo "Cognome e Nome" unito, separali: il cognome è di solito la/le prima/e parola/e, spesso in grassetto o in maiuscolo pieno rispetto al nome)
- "team": nome della squadra/società, così come scritto (se troncato dal bordo del foglio o dalla foto, trascrivi comunque quello che si legge, non completarlo a indovinare)
- "tempo": tempo o distacco della riga, se presente (es. "03:59:21" per il primo, "00:20" per un distacco) — stringa vuota se non leggibile o assente

Regole importanti:
- Trascrivi ESATTAMENTE quello che è scritto, lettera per lettera — non correggere ortografia, non italianizzare nomi stranieri, non completare parole tagliate.
- Se un campo è illeggibile o tagliato dal bordo della foto, mettici comunque quello che si vede parzialmente (es. "ROSAR" se il resto è tagliato) — MAI lasciare vuoto un cognome se qualcosa si legge, e MAI inventare le lettere mancanti.
- Ignora completamente le righe "Seguono i corridori" con solo numeri di dorsale (quelli sono i ritirati/non ancora processati, non hanno un ordine di arrivo).
- Ignora l'intestazione della tabella e qualunque riga vuota.
- Se il foglio non è affatto un ordine d'arrivo di ciclismo (foto sbagliata), rispondi con un array vuoto [].

Rispondi SOLO con l'array JSON, niente altro testo prima o dopo, niente markdown.` },
        ],
      }],
    });
    // Vedi commento su _buildGaraAiCaption: con claude-sonnet-5 content[0]
    // può essere un blocco "thinking", non il testo.
    const text = (msg.content.find(b => b.type === 'text')?.text || '').trim();
    let rows;
    try {
      const jsonStr = text.replace(/^```json\s*|\s*```$/g, '').trim();
      rows = JSON.parse(jsonStr);
    } catch (e) {
      console.warn('[ocr-arrivo] risposta non parsabile come JSON:', text.slice(0, 300));
      return res.status(502).json({ error: 'Non sono riuscito a leggere la tabella dalla foto — riprova con una foto più a fuoco o inserisci a mano' });
    }
    if (!Array.isArray(rows)) rows = [];
    rows = rows
      .map(r => ({
        pos: parseInt(r.pos, 10) || 0,
        cognome: String(r.cognome || '').trim().toUpperCase(),
        nome: String(r.nome || '').trim().toUpperCase(),
        team: String(r.team || '').trim().toUpperCase(),
        tempo: String(r.tempo || '').trim(),
      }))
      .filter(r => r.pos > 0 && (r.cognome || r.team))
      .sort((a, b) => a.pos - b.pos);
    res.json({ ok: true, rows });
  } catch (e) {
    console.warn('[ocr-arrivo] errore:', e.message);
    res.status(500).json({ error: 'Estrazione fallita: ' + e.message });
  }
});

app.delete('/api/admin/gara/:garaId/manual-arrival', requireAdmin, async (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 2000 || ids.some(id => !Number.isInteger(id) || id < 1 || id > 2147483647)) {
    return res.status(400).json({ error: 'Selezione dell’ordine d’arrivo non valida' });
  }
  try {
    const removed = await queries.deleteManualArrival(req.params.garaId, [...new Set(ids)]);
    _cxTutteCache.rows = null;
    res.json({ ok: true, removed: removed.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/admin/manual-result/:id', requireAdmin, async (req, res) => {
  try {
    await queries.deleteManualResult(req.params.id);
    _cxTutteCache.rows = null;
    res.json({ ok: true });
  }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Roster PCS di un singolo team — fallback on-demand per la pagina team
app.get('/api/pcs-team/:teamId', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non disponibile' });
  try {
    const tid = req.params.teamId;
    const map = await _buildPcsRosterMap();
    const bucket = map[tid];
    if (!bucket) return res.status(404).json({ error: 'Team PCS non trovato' });
    res.json({ team_id: tid, team_nome: bucket.nome, atleti: bucket.atleti });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Profilo PCS di un singolo atleta — fallback on-demand quando non è in globalData
app.get('/api/pcs-athlete/:id', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non disponibile' });
  try {
    const aid = req.params.id;
    const [profR, ovs, sample, pcsPro, pcsTeamHist] = await Promise.all([
      supabase.from('entity_overrides').select('new_value')
        .eq('entity_type', 'pcs_atleta').eq('field', 'profile').eq('entity_id', aid).maybeSingle(),
      supabase.from('entity_overrides').select('field, new_value')
        .eq('entity_type', 'atleta').in('field', ['team', 'team_id']).eq('entity_id', aid),
      supabase.from('pcs_gara_results').select('rider_name, team_name, gara_id')
        .eq('atleta_id', aid).limit(1).maybeSingle(),
      // Circuito pro (Tour/Giro/Vuelta ecc., non solo gare italiane) — un
      // corridore straniero che ha corso in Italia da giovane (es. Pogačar,
      // Evenepoel) può avere risultati ciclismo.info storici ma nessuna
      // gara pcs_gara_results né roster italiano: senza questo controllo la
      // scheda dava 404 anche per i più grandi nomi del ciclismo mondiale.
      supabase.from('pcs_results').select('season').eq('atleta_id', aid).order('season', { ascending: false }).limit(1).maybeSingle(),
      // Squadra più recente nota da PCS (pcs-athlete-import.js) — sostituisce
      // il generico "PROFESSIONISTA" quando disponibile. Limitata all'anno
      // corrente: PCS pubblica anche i contratti futuri già firmati, che
      // qui sembrerebbero solo un errore di battitura sulla data.
      supabase.from('pcs_team_history').select('team, season').eq('atleta_id', aid)
        .lte('season', new Date().getFullYear()).order('season', { ascending: false }).limit(1).maybeSingle(),
    ]);
    const profMap = {}; if (profR.data?.new_value) { try { profMap[aid] = JSON.parse(profR.data.new_value); } catch {} }
    const ovMap = { [aid]: {} }; for (const o of (ovs.data || [])) ovMap[aid][o.field] = o.new_value;
    if (!profMap[aid] && !sample.data && !(ovs.data || []).length) {
      if (pcsPro.data) {
        // Nome derivato dall'id (COGNOME_NOME) in mancanza di meglio — pcs_results
        // non salva il nome per riga, solo i risultati; team non disponibile
        // da questa fonte (i grandi giri non hanno un roster italiano noto qui).
        const parts = aid.split('_');
        const nome = (parts.pop() || '').replace(/_/g, ' ');
        const cognome = parts.join(' ');
        return res.json({
          atleta_id: aid, cognome, nome,
          categoria: '', genere: ovMap[aid].genere || 'M',
          team_id: ovMap[aid].team_id || null, team_nome: ovMap[aid].team || pcsTeamHist.data?.team || 'PROFESSIONISTA',
        });
      }
      // Nessuna traccia PCS: prova come atleta noto solo da ciclismo.info
      // (profilo creato automaticamente dagli scraper storici in manual_athletes,
      // mai apparso in una gara PCS/FCI con roster proprio) — senza questo
      // fallback la scheda dava 404 anche se l'atleta è cliccabile ovunque
      // sul sito (classifica storica, roster team, gare storiche).
      const { data: manual } = await supabase.from('manual_athletes').select('*').eq('atleta_id', aid).maybeSingle();
      if (manual) {
        return res.json({
          atleta_id: aid,
          cognome: manual.cognome || '',
          nome: manual.nome || '',
          categoria: manual.categoria || '',
          genere: manual.genere || 'M',
          team_id: manual.team_id || null,
          team_nome: manual.team || 'SCONOSCIUTO',
        });
      }
      return res.status(404).json({ error: 'Atleta PCS non trovato' });
    }
    const a = _resolvePcsAthlete(aid, sample.data, profMap, ovMap, _buildTeamIndex());
    res.json({ atleta_id: aid, ...a });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Storia squadra-per-anno da PCS (vedi pcs-athlete-import.js) — un
// professionista puro (mai in un roster italiano) non ha altra fonte per
// sapere con chi corresse in una stagione passata.
app.get('/api/pcs-team-history/:atletaId', async (req, res) => {
  try {
    const { data, error } = await supabase.from('pcs_team_history')
      .select('season, team, team_pcs_slug, tier').eq('atleta_id', req.params.atletaId).order('season', { ascending: false });
    if (error) throw error;
    res.json(data || []);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/pcs-results/atleta/:atletaId', async (req, res) => {
  // Senza ?season, ritorna TUTTE le stagioni — usato dal widget "Top
  // results/Teams" stile PCS, che aggrega l'intera carriera, non solo
  // l'anno in corso (a differenza delle altre chiamate a questo endpoint),
  // E dalle pillole STAGIONE del profilo atleta per sapere quali anni PCS
  // ha in più rispetto a ciclismo.info (vedi _loadCiclismoStorico/
  // setAtletaCiclismoYear in app.js). Il limite di 500 (ordinati dal più
  // recente) tagliava fuori gli anni più vecchi per una carriera lunga —
  // es. Kwiatkowski, ~1200 risultati in 20 stagioni: il 2007 non arrivava
  // mai al frontend, pur essendo nel database (segnalato dall'utente).
  // PostgREST impone comunque un tetto di 1000 righe per chiamata anche
  // quando si chiede un .limit() più alto (stesso limite già incontrato
  // altrove in questo progetto) — un .limit(5000) da solo restava a 1000
  // righe reali, che per un professionista prolifico (Kwiatkowski, oltre
  // 1000 risultati in carriera) tagliava comunque fuori gli anni più
  // vecchi. Pagina davvero quando non c'è un filtro stagione.
  try {
    const select = 'gara_name, data, posizione, distacco, pcs_race_slug, pcs_url, gara_id, country, season';
    if (req.query.season) {
      const { data, error } = await supabase.from('pcs_results').select(select)
        .eq('atleta_id', req.params.atletaId).eq('season', parseInt(req.query.season))
        .order('data', { ascending: false });
      if (error) throw error;
      return res.json(_pcsSoloStrada(data));
    }
    const rows = [];
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase.from('pcs_results').select(select)
        .eq('atleta_id', req.params.atletaId).order('data', { ascending: false })
        .range(from, from + PAGE - 1);
      if (error) throw error;
      if (!data || !data.length) break;
      rows.push(..._pcsSoloStrada(data));
      if (data.length < PAGE) break;
    }
    // Piazzamenti nelle gare del sito oltre quelli ufficiali (pcs_gara_results): contano nelle gare della stagione e della carriera.
    // Le gare d'archivio (CIC_) arrivano gia' da /ciclismo-results/atleta.
    const { data: nostre } = await supabase.from('pcs_gara_results').select('gara_id, posizione, distacco')
      .eq('atleta_id', req.params.atletaId).not('gara_id', 'like', 'CIC\\_%').limit(500);
    const viste = new Set();
    const extra = [];
    for (const r of nostre || []) {
      const m = String(r.gara_id || '').match(/^(.*?)_(\d{4}-\d{2}-\d{2})/);
      if (!m || !r.posizione || viste.has(r.gara_id)) continue;
      viste.add(r.gara_id);
      extra.push({ gara_name: m[1].replace(/_/g, ' '), data: m[2], posizione: r.posizione, distacco: r.distacco, pcs_race_slug: null, pcs_url: null, gara_id: r.gara_id, country: 'it', season: +m[2].slice(0, 4), sito: true });
    }
    res.json([...extra, ...rows]);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Storico ciclismo.info per un atleta: tutte le stagioni/gare/posizioni/team
// importate (vedi server/ciclismo-import-single.js), raggruppabile per anno
// lato frontend.
const _cicResCache = new Map();   // atletaId -> { ts, json }: la risposta richiede 4 giri verso Supabase (anche 5 s a freddo), i dati storici cambiano di rado
app.get('/api/ciclismo-results/atleta/:atletaId', async (req, res) => {
  try {
    const _hit = _cicResCache.get(req.params.atletaId);
    if (_hit && Date.now() - _hit.ts < 2 * 60000) return res.json(_hit.json);
    const _send = res.json.bind(res);
    res.json = (body) => { if (body && Array.isArray(body.risultati)) { if (_cicResCache.size > 400) _cicResCache.delete(_cicResCache.keys().next().value); _cicResCache.set(req.params.atletaId, { ts: Date.now(), json: body }); } return _send(body); };
    const { data, error } = await supabase
      .from('ciclismo_results')
      .select('stagione, categoria, team, posizione, data, regione, luogo, nome_gara, gara_ciclismo_url, km, punti_stagione')
      .eq('atleta_id', req.params.atletaId)
      .order('data', { ascending: false })
      .limit(1000);
    if (error) throw error;
    const { data: athData } = await supabase
      .from('ciclismo_athletes')
      .select('data_nascita')
      .eq('atleta_id', req.params.atletaId)
      .maybeSingle();

    // Corridori scoperti SOLO tramite "Importa PCS" su una gara storica
    // (mai scrapati da ciclismo.info, zero righe proprie qui sopra): senza
    // questo il loro piazzamento restava invisibile ovunque, pur essendo
    // presente sulla pagina della gara stessa. Si aggiungono come righe
    // sintetiche, prendendo i metadati della gara (nome/data/stagione/ecc.)
    // da un'altra riga qualunque che condivide lo stesso id sintetico
    // CIC_<id> (scoperta tramite un altro corridore della stessa gara).
    const risultati = data || [];
    try {
      const { data: pcsRows } = await supabase
        .from('pcs_gara_results')
        .select('gara_id, posizione, team_name, rider_name')
        .eq('atleta_id', req.params.atletaId)
        .like('gara_id', 'CIC_%');
      const haveGaraIds = new Set(risultati.map(r => 'CIC_' + ciclismoGaraId(r.gara_ciclismo_url)));
      const missing = (pcsRows || []).filter(p => !haveGaraIds.has(p.gara_id));
      if (missing.length) {
        const gids = [...new Set(missing.map(p => p.gara_id.replace(/^CIC_/, '')))];
        // UNA sola ricerca su cic_races (id, nome, data, ...) invece di una ILIKE lenta per ogni gara: con l'import PCS delle gare storiche
        // un atleta puo' avere decine di gare "solo PCS" e la pagina impiegava oltre 10 secondi.
        const { data: cicRows } = await supabase.from('cic_races').select('id, nome, data, categoria, regione, luogo, stagione').in('id', gids);
        const cicById = new Map((cicRows || []).map(r => [String(r.id), r]));
        const _slugN = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
        for (const gid of gids) {
          const c = cicById.get(gid);
          if (!c || !c.data) continue;
          const d = String(c.data).slice(0, 10).split('-');
          const sample = { stagione: c.stagione, categoria: c.categoria, regione: c.regione, luogo: c.luogo, nome_gara: c.nome, data: c.data,
            gara_ciclismo_url: `http://archivio.ciclismo.info/gara_archivio_${gid}_${d[0]}_${d[1]}_${d[2]}_${_slugN(c.nome)}.htm` };
          const p = missing.find(m => m.gara_id === 'CIC_' + gid);
          risultati.push({
            stagione: sample.stagione, categoria: sample.categoria, team: (p.team_name || '').toUpperCase(),
            posizione: p.posizione, data: sample.data, regione: sample.regione, luogo: sample.luogo,
            nome_gara: sample.nome_gara, gara_ciclismo_url: sample.gara_ciclismo_url, km: null,
          });
        }
      }
    } catch { /* opzionale, non bloccare la risposta principale */ }

    res.json({ risultati, data_nascita: athData ? athData.data_nascita : null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Foto storiche ciclismo.info per un atleta o un team (vedi
// server/ciclismo-gara-media.js) — raggruppabili per anno lato frontend
// esattamente come /ciclismo-results/atleta.
app.get('/api/ciclismo-media/atleta/:atletaId', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('ciclismo_gara_media')
      .select('stagione, categoria, team, nome_gara, caption, photo_url, data, gara_ciclismo_url, posizione')
      .eq('atleta_id', req.params.atletaId)
      .not('photo_url', 'is', null)
      .order('data', { ascending: false })
      .limit(500);
    if (error) throw error;
    // Foto caricate a mano (race_photos, tabella separata da
    // ciclismo_gara_media) taggate a questo atleta — vedi commento su
    // queries.getRacePhotosForAthlete. Richiede DATABASE_URL (non
    // disponibile in locale): se manca, fallisce silenziosamente e la
    // risposta resta comunque quella di ciclismo_gara_media da sola,
    // come prima di questa aggiunta.
    let racePhotos = [];
    try { racePhotos = await queries.getRacePhotosForAthlete(req.params.atletaId); } catch {}
    const merged = [
      ...(data || []),
      ...racePhotos.map(p => ({
        stagione: p.stagione || '', categoria: p.categoria || '', team: '',
        nome_gara: p.nome_gara || p.caption || '', caption: p.caption || p.photographer || '',
        photo_url: '/photos/' + p.filename, data: p.data || null,
        gara_ciclismo_url: p.gara_ciclismo_url || '', posizione: p.posizione || null,
      })),
    ];
    res.json({ media: merged });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Il nome squadra su ciclismo.info varia da un anno all'altro (sponsor
// aggiunti/rimossi: "MASTROMARCO FC NIBALI" oggi era "MASTROMARCO SENSI FC
// NIBALI" nel 2020) — un match esatto (ilike senza wildcard) perdeva quasi
// tutto lo storico. Si ancora sulla parola più lunga/distintiva del nome
// registrato (di solito il vero nome del title sponsor) e si cerca quella
// come sottostringa, in entrambe le direzioni non serve: la parola-fulcro
// resta stabile anche quando il resto del nome cambia.
function teamAnchorPattern(teamName) {
  const words = String(teamName || '').split(/\s+/).filter(w => w.replace(/[^A-Za-z0-9]/g, '').length >= 4);
  const anchor = words.sort((a, b) => b.length - a.length)[0] || teamName;
  return `%${anchor}%`;
}

// Storico ciclismo.info per un TEAM: tutti i risultati dei corridori che
// hanno gareggiato con quel nome squadra, con il nome atleta (join su
// ciclismo_athletes) — usato per costruire il roster per anno lato frontend.
app.get('/api/ciclismo-results/team', async (req, res) => {
  const teamName = req.query.team;
  if (!teamName) return res.status(400).json({ error: 'team mancante' });
  try {
    // Stesso bug del cap PostgREST a 1000 righe (vedi /ciclismo-results/races)
    // — un team con più stagioni/categorie può facilmente superare 1000 righe.
    const data = [];
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data: page, error } = await supabase
        .from('ciclismo_results')
        .select('stagione, categoria, team, posizione, data, nome_gara, ciclismo_id, atleta_id, punti_stagione')
        .ilike('team', teamAnchorPattern(teamName))
        .order('data', { ascending: false })
        .range(from, from + PAGE - 1);
      if (error) throw error;
      if (!page || !page.length) break;
      data.push(...page);
      if (page.length < PAGE || data.length >= 5000) break;
    }
    const ciclismoIds = [...new Set(data.map(r => r.ciclismo_id))];
    let nomeById = new Map();
    for (let i = 0; i < ciclismoIds.length; i += 300) {
      const chunk = ciclismoIds.slice(i, i + 300);
      const { data: athData, error: athErr } = await supabase.from('ciclismo_athletes').select('ciclismo_id, nome_completo').in('ciclismo_id', chunk);
      if (athErr) continue;
      for (const a of (athData || [])) nomeById.set(a.ciclismo_id, a.nome_completo);
    }
    const risultati = (data || []).map(r => ({ ...r, nome_completo: nomeById.get(r.ciclismo_id) || r.ciclismo_id }));
    res.json({ risultati });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Estrae l'id numerico interno di ciclismo.info dall'URL della gara — sempre
// subito prima della data (YYYY_MM_DD), es.
// ".../gara_elite_under23_30124_2022_10_04_calvatone_..." -> "30124". Usato
// come identificativo stabile per le pagine gara interne (#/gara/CIC_<id>),
// così i link restano sul nostro sito invece di puntare a ciclismo.info.
function ciclismoGaraId(url) {
  const m = String(url || '').match(/_(\d+)_(\d{4})_(\d{2})_(\d{2})_/);
  return m ? m[1] : null;
}

// Pattern ILIKE tollerante alla punteggiatura: il client normalizza sempre i
// nomi-base togliendo apostrofi/trattini/virgole (_raceBaseName, "CITTA' DI
// BRESCIA" -> "CITTA DI BRESCIA") prima di mandarli come ?q=, ma nome_gara
// nel DB li mantiene — un ILIKE '%CITTA DI BRESCIA%' letterale non trova mai
// "CITTA' DI BRESCIA" (l'apostrofo in mezzo spezza la sottostringa). Bug
// reale: OGNI gara con un apostrofo nel nome (comune in italiano — "Città'",
// "Sant'Anna" ecc.) restava senza albo d'oro. '%' tra le parole invece di uno
// letterale tollera qualunque punteggiatura/spaziatura in mezzo.
function _ilikeWordsPattern(q) {
  const words = String(q || '').trim().split(/\s+/).filter(Boolean);
  return words.length ? `%${words.join('%')}%` : '%%';
}

// Elenco gare ciclismo.info per una stagione — raggruppate per gara (stesso
// gara_ciclismo_url), usato dalla pagina Risultati per gli anni storici
// (fino al 2007) non coperti dai dati nativi FCI.
// Ricerca gare storiche ciclismo.info per la barra di ricerca del sito —
// prima cercava SOLO tra le gare native 2026 (getRacesIndex lato client,
// costruito da globalData.resultsRaw), quindi una gara importata da
// ciclismo.info non usciva mai in ricerca, nemmeno scrivendone il nome per
// intero (segnalato dall'utente). Filtro grezzo per sottostringa qui, il
// client applica _raceBaseName per raggruppare le edizioni in una voce
// sola per gara (stesso approccio già usato per le gare native).
app.get('/api/ciclismo-results/search-races', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return res.json({ results: [] });
    const { data, error } = await supabase.from('ciclismo_results')
      .select('nome_gara, stagione, gara_ciclismo_url, regione, data')
      .ilike('nome_gara', _ilikeWordsPattern(q))
      .order('stagione', { ascending: false })
      .limit(500);
    if (error) throw error;
    res.json({ results: data || [] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Storia di una gara attraverso gli anni ("albo d'oro") — collega le
// edizioni storiche ciclismo.info tra loro E con l'eventuale edizione
// nativa 2026 tramite il nome base della gara (stesso normalizzatore già
// usato lato client per l'edizione nativa, _raceBaseName/raceSeriesKey —
// qui solo un filtro grezzo per nome, l'uguaglianza esatta la fa il
// client dopo aver normalizzato). Ritorna il podio (1°-3°) di ogni
// edizione trovata, non l'intera classifica — pagina pensata per una
// lettura veloce "chi ha vinto quale anno".
app.get('/api/ciclismo-results/race-history', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (q.length < 3) return res.json({ editions: [] });
    const { data, error } = await supabase.from('ciclismo_results')
      .select('stagione, categoria, nome_gara, data, posizione, gara_ciclismo_url, regione, luogo, atleta_id, ciclismo_id, team')
      .ilike('nome_gara', _ilikeWordsPattern(q))
      .lte('posizione', 3)
      .order('stagione', { ascending: false })
      .limit(3000);
    if (error) throw error;
    const rows = data || [];
    const ids = [...new Set(rows.map(r => r.ciclismo_id).filter(Boolean))];
    let nomeById = new Map();
    if (ids.length) {
      const { data: ath } = await supabase.from('ciclismo_athletes').select('ciclismo_id, nome_completo').in('ciclismo_id', ids);
      nomeById = new Map((ath || []).map(a => [a.ciclismo_id, a.nome_completo]));
    }
    res.json({ editions: rows.map(r => ({ ...r, nome_completo: nomeById.get(r.ciclismo_id) || null })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Estrae gli URL delle "edizioni precedenti / gare correlate" dal blocco che
// ciclismo.info stampa in fondo a ogni pagina gara — un elenco CURATO da
// loro stessi (non indovinato per somiglianza di nome). Risolve alla radice
// il problema del confronto per nome-base: lo stesso Giro del Belvedere è
// stato chiamato in modi diversi negli anni ("…DI VILLA DI CORDIGNANO",
// "GIRO BELVEDERE" invece di "GIRO DEL BELVEDERE" ecc.) e un confronto
// testuale non li collegava mai — segnalato dall'utente (Modolo, vincitore
// 2009, mancava dall'albo d'oro). Qui non serve interpretare quel testo:
// basta l'elenco di URL, i dati veri (podio, anno) restano quelli già
// strutturati in ciclismo_results.
function _parseRelatedEditionUrls(html, seedUrl) {
  const marker = html.indexOf('Edizioni precedenti o Gare correlate');
  if (marker === -1) return [];
  // Fermarsi alla chiusura della tabella, non a una finestra di caratteri
  // fissa: con una finestra larga (80000, per stare larghi su pagine con
  // tabella grande) su una pagina più corta del previsto si finiva oltre la
  // tabella, dentro sezioni della pagina con link ad ALTRE gare (footer,
  // "notizie correlate") — inquinando l'albo d'oro con gare senza nessuna
  // relazione reale (bug osservato: "GRAN PREMIO ANPI…" comparso nello
  // storico del Giro del Belvedere).
  const tableEnd = html.indexOf('</table>', marker);
  const block = html.slice(marker, tableEnd === -1 ? marker + 80000 : tableEnd);
  let origin;
  try { origin = new URL(seedUrl).origin; } catch { return []; }
  const hrefRe = /href="([^"]+\.htm)"/gi;
  const urls = new Set();
  let m;
  while ((m = hrefRe.exec(block))) {
    let href = m[1];
    if (href.startsWith('/')) href = origin + href;
    else if (!/^https?:/i.test(href)) continue;
    if (href === seedUrl) continue;
    urls.add(href);
  }
  return [...urls];
}

// Albo d'oro "vero": invece di raggruppare per nome-base (fragile, vedi
// sopra), usa il collegamento autoritativo di ciclismo.info tra le edizioni
// e recupera il podio (già strutturato) di ognuna dai nostri dati.
// ?url= URL ciclismo.info dell'edizione più recente conosciuta (seed) —
// preferito perché il blocco "edizioni precedenti" di ciclismo.info guarda
// solo indietro nel tempo, quindi partire dall'edizione più recente dà la
// catena più lunga possibile in un colpo solo.
// ?q= alternativa: nome (base) da cui trovare da soli l'edizione più recente.
app.get('/api/ciclismo-results/albo-doro', async (req, res) => {
  try {
    let seedUrl = String(req.query.url || '').trim();
    const q = String(req.query.q || '').trim();
    if (!seedUrl && q.length >= 3) {
      const { data } = await supabase.from('ciclismo_results')
        .select('gara_ciclismo_url')
        .ilike('nome_gara', _ilikeWordsPattern(q))
        .order('stagione', { ascending: false })
        .limit(1);
      seedUrl = data?.[0]?.gara_ciclismo_url || '';
    }
    if (!seedUrl) return res.json({ editions: [], relatedCount: 0 });

    const CACHE_MS = 30 * 24 * 60 * 60 * 1000; // 30 giorni — uno storico non cambia
    let relatedUrls = null;
    const { data: cached } = await supabase.from('ciclismo_race_relations')
      .select('related_urls, scraped_at').eq('seed_url', seedUrl).maybeSingle();
    if (cached && (Date.now() - new Date(cached.scraped_at).getTime()) < CACHE_MS) {
      relatedUrls = cached.related_urls || [];
    } else {
      // Cache assente/scaduta: NON si aspetta il fetch live a ciclismo.info
      // (poteva richiedere diversi secondi, rendendo la pagina gara lentissima
      // ad aprirsi — segnalato dall'utente, "un'eternità"). Si risponde SUBITO
      // con quel che c'è (il fallback per sottostringa sotto copre comunque la
      // maggior parte dei casi), e si aggiorna la cache in background: il
      // prossimo visitatore della stessa gara troverà il collegamento
      // preciso già pronto, senza dover aspettare lui la prima volta.
      relatedUrls = cached?.related_urls || [];
      fetch(seedUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } })
        .then(r => r.ok ? r.text() : null)
        .then(html => {
          const urls = html ? _parseRelatedEditionUrls(html, seedUrl) : [];
          return supabase.from('ciclismo_race_relations').upsert(
            { seed_url: seedUrl, related_urls: urls, scraped_at: new Date().toISOString() },
            { onConflict: 'seed_url' }
          );
        })
        .catch(() => {}); // best-effort, non deve far fallire la richiesta corrente
    }

    // Match per ID numerico della gara, non per URL esatto: lo slug che
    // ciclismo.info stampa nel blocco "edizioni correlate" a volte differisce
    // da quello salvato nel nostro DB per la stessa gara (es. "elite-under23"
    // con trattino nel blocco correlato contro "elite_under23" con underscore
    // nell'URL scrapato) — solo il numero-gara incorporato nell'URL resta
    // stabile tra le due forme.
    const _raceIdFromUrl = u => { const m = String(u || '').match(/_(\d+)_(\d{4})_(\d{2})_(\d{2})_/); return m ? m[1] : null; };
    const wantedIds = [...new Set([seedUrl, ...relatedUrls].map(_raceIdFromUrl).filter(Boolean))];
    if (!wantedIds.length) return res.json({ editions: [], relatedCount: 0 });
    // "_" in un pattern ILIKE è un WILDCARD (un carattere qualsiasi), non un
    // underscore letterale: senza escape, "%_2332_%" può matchare l'id 2332
    // incorporato per puro caso dentro l'URL di una gara TOTALMENTE diversa
    // (bug reale osservato: gare estranee comparse nello storico del Giro
    // del Belvedere). "\_" lo rende letterale.
    const orExpr = wantedIds.map(id => `gara_ciclismo_url.ilike.%\\_${id}\\_%`).join(',');
    const { data: rows, error } = await supabase.from('ciclismo_results')
      .select('stagione, nome_gara, data, posizione, gara_ciclismo_url, atleta_id, ciclismo_id, team')
      .or(orExpr)
      .lte('posizione', 3)
      .order('stagione', { ascending: false });
    if (error) throw error;
    let rowsArr = rows || [];

    // Fallback: nessuna edizione collegata trovata (ciclismo.info non genera
    // il blocco "edizioni correlate" per tutte le gare — capita spesso sulle
    // gare regionali/di categoria minore, es. "Piccola San Geo" — segnalato
    // dall'utente). Senza questo, quelle gare restavano SENZA storico anche
    // quando lo abbiamo davvero nel nostro DB. Riusa il vecchio confronto per
    // sottostringa del nome (meno preciso del collegamento per ID, ma meglio
    // di niente quando l'unica alternativa è nessun albo d'oro).
    if (wantedIds.length <= 1 && q.length >= 3) {
      const { data: broadRows } = await supabase.from('ciclismo_results')
        .select('stagione, nome_gara, data, posizione, gara_ciclismo_url, atleta_id, ciclismo_id, team')
        .ilike('nome_gara', _ilikeWordsPattern(q))
        .lte('posizione', 3)
        .order('stagione', { ascending: false })
        .limit(3000);
      const seen = new Set(rowsArr.map(r => `${r.gara_ciclismo_url}|${r.stagione}|${r.ciclismo_id}`));
      for (const r of (broadRows || [])) {
        const k = `${r.gara_ciclismo_url}|${r.stagione}|${r.ciclismo_id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        rowsArr.push(r);
      }
    }

    const ids = [...new Set(rowsArr.map(r => r.ciclismo_id).filter(Boolean))];
    let nomeById = new Map();
    if (ids.length) {
      const { data: ath } = await supabase.from('ciclismo_athletes').select('ciclismo_id, nome_completo').in('ciclismo_id', ids);
      nomeById = new Map((ath || []).map(a => [a.ciclismo_id, a.nome_completo]));
    }
    res.json({
      editions: rowsArr.map(r => ({ ...r, nome_completo: nomeById.get(r.ciclismo_id) || null })),
      relatedCount: wantedIds.length,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/ciclismo-results/races', async (req, res) => {
  const anno = req.query.anno;
  if (!anno) return res.status(400).json({ error: 'anno mancante' });
  try {
    // PostgREST tronca sempre a max_rows (di solito 1000) indipendentemente
    // da .limit() — un anno con più di 1000 risultati perdeva silenziosamente
    // parte delle righe (bug reale osservato: 1°/3° posto di una gara
    // mancanti dal podio, solo il 2° rientrava nella prima pagina). Pagina
    // con .range() come già fatto altrove in questo file per lo stesso motivo.
    const data = [];
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data: page, error } = await supabase
        .from('ciclismo_results')
        .select('gara_ciclismo_url, nome_gara, data, categoria, regione, luogo, posizione, atleta_id, ciclismo_id, team')
        .eq('stagione', anno)
        .not('gara_ciclismo_url', 'is', null)
        .range(from, from + PAGE - 1);
      if (error) throw error;
      if (!page || !page.length) break;
      data.push(...page);
      if (page.length < PAGE) break;
    }
    const byUrl = new Map();
    for (const r of data) {
      const gid = ciclismoGaraId(r.gara_ciclismo_url);
      if (!gid) continue;
      if (!byUrl.has(gid)) {
        byUrl.set(gid, { id: gid, nome: r.nome_gara, data: r.data, regione: r.regione, luogo: r.luogo, url: r.gara_ciclismo_url, byCategory: new Map(), n_partecipanti: 0 });
      }
      const ev = byUrl.get(gid);
      ev.n_partecipanti++;
      if (!r.categoria) continue;
      if (!ev.byCategory.has(r.categoria)) ev.byCategory.set(r.categoria, []);
      if (r.posizione) ev.byCategory.get(r.categoria).push({ posizione: r.posizione, atleta_id: r.atleta_id, ciclismo_id: r.ciclismo_id, team: r.team });
    }
    // Nomi atleta per il podio (join su ciclismo_athletes, come /team). Un
    // anno intero può avere MIGLIAIA di ciclismo_id distinti — oltre a
    // superare il cap PostgREST a 1000 righe (stesso bug già corretto sopra
    // per i risultati), .in() con migliaia di id rischia anche di sforare i
    // limiti di lunghezza URL. Si spezza in blocchi da 300.
    const allCiclismoIds = new Set();
    for (const ev of byUrl.values()) for (const rows of ev.byCategory.values()) for (const r of rows) if (r.ciclismo_id) allCiclismoIds.add(r.ciclismo_id);
    let nomeById = new Map();
    const idsArr = [...allCiclismoIds];
    const CHUNK = 300;
    for (let i = 0; i < idsArr.length; i += CHUNK) {
      const chunk = idsArr.slice(i, i + CHUNK);
      const { data: athData, error: athErr } = await supabase.from('ciclismo_athletes').select('ciclismo_id, nome_completo').in('ciclismo_id', chunk);
      if (athErr) continue;
      for (const a of (athData || [])) nomeById.set(a.ciclismo_id, a.nome_completo);
    }
    const races = [...byUrl.values()].map(ev => {
      const categorie = {};
      for (const [cat, rows] of ev.byCategory) {
        // Dedup per atleta (ciclismo_id) prima del taglio al podio — una
        // risposta parziale/instabile di Supabase sotto carico (query che va
        // in retry lato client, o righe rilette due volte dallo scraper di
        // colmatura buchi) poteva far comparire lo stesso corridore due o
        // tre volte come "1°" nel podio (bug osservato dal vivo).
        const seenAthlete = new Set();
        const dedupedRows = rows.filter(r => {
          const key = r.ciclismo_id || r.atleta_id;
          if (!key) return true;
          if (seenAthlete.has(key)) return false;
          seenAthlete.add(key);
          return true;
        });
        const top3 = dedupedRows.sort((a, b) => a.posizione - b.posizione).slice(0, 3)
          .map(r => ({ posizione: r.posizione, atleta_id: r.atleta_id, nome_completo: nomeById.get(r.ciclismo_id) || r.ciclismo_id, team: r.team }));
        categorie[cat] = top3;
      }
      return { id: ev.id, nome: ev.nome, data: ev.data, regione: ev.regione, luogo: ev.luogo, url: ev.url, n_partecipanti: ev.n_partecipanti, categorie };
    }).sort((a, b) => (b.data || '').localeCompare(a.data || ''));

    // Foto gara (una per evento, se disponibile) — stessa card visiva del
    // 2026, che mostra sempre una foto quando c'è.
    try {
      const { data: mediaData } = await supabase
        .from('ciclismo_gara_media')
        .select('gara_ciclismo_url, photo_url')
        .eq('stagione', anno)
        .not('photo_url', 'is', null)
        .limit(5000);
      const photoByUrl = new Map();
      for (const m of (mediaData || [])) if (!photoByUrl.has(m.gara_ciclismo_url)) photoByUrl.set(m.gara_ciclismo_url, m.photo_url);
      for (const r of races) if (photoByUrl.has(r.url)) r.photo_url = photoByUrl.get(r.url);
    } catch { /* foto opzionale */ }
    res.json({ races });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Classifica storica per un anno ciclismo.info — usa il punteggio REALE già
// calcolato da ciclismo.info (punti_stagione, uguale su ogni riga
// dell'atleta in quella stagione), non una stima nostra: le gare storiche
// non hanno un moltiplicatore reale noto (regionale/nazionale/ecc.) per
// applicare il nostro sistema di punteggio in modo affidabile.
app.get('/api/ciclismo-results/classifica', async (req, res) => {
  const anno = req.query.anno;
  if (!anno) return res.status(400).json({ error: 'anno mancante' });
  try {
    const data = [];
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data: page, error } = await supabase
        .from('ciclismo_results')
        .select('ciclismo_id, atleta_id, categoria, team, punti_stagione')
        .eq('stagione', anno)
        .not('punti_stagione', 'is', null)
        .range(from, from + PAGE - 1);
      if (error) throw error;
      if (!page || !page.length) break;
      data.push(...page);
      if (page.length < PAGE) break;
    }
    // Dedup per ciclismo_id (punti_stagione è ripetuto su ogni riga dello
    // stesso atleta) — tiene l'ultima riga vista, tutte identiche per punti.
    const byAthlete = new Map();
    for (const r of data) {
      if (!r.ciclismo_id || !r.categoria) continue;
      byAthlete.set(r.ciclismo_id, r);
    }
    const allCiclismoIds = [...byAthlete.keys()];
    let nomeById = new Map();
    const CHUNK = 300;
    for (let i = 0; i < allCiclismoIds.length; i += CHUNK) {
      const chunk = allCiclismoIds.slice(i, i + CHUNK);
      const { data: athData, error: athErr } = await supabase.from('ciclismo_athletes').select('ciclismo_id, nome_completo').in('ciclismo_id', chunk);
      if (athErr) continue;
      for (const a of (athData || [])) nomeById.set(a.ciclismo_id, a.nome_completo);
    }
    const classifica = {};
    for (const r of byAthlete.values()) {
      if (!classifica[r.categoria]) classifica[r.categoria] = [];
      classifica[r.categoria].push({
        ciclismo_id: r.ciclismo_id, atleta_id: r.atleta_id,
        nome_completo: nomeById.get(r.ciclismo_id) || r.ciclismo_id,
        team: r.team, punti: r.punti_stagione,
      });
    }
    for (const cat of Object.keys(classifica)) {
      classifica[cat].sort((a, b) => b.punti - a.punti);
      classifica[cat].forEach((r, i) => { r.pos = i + 1; });
    }
    res.json({ classifica });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Ordine di arrivo completo per UNA gara ciclismo.info (tutte le categorie
// che condividono lo stesso id gara — es. Esordienti 1°/2° anno insieme,
// come già fa la pagina gara nativa).
app.get('/api/ciclismo-results/gara/:ciclismoGaraId', async (req, res) => {
  const gid = req.params.ciclismoGaraId;
  if (!gid) return res.status(400).json({ error: 'id mancante' });
  try {
    const { data, error } = await supabase
      .from('ciclismo_results')
      .select('posizione, atleta_id, ciclismo_id, team, categoria, nome_gara, data, regione, luogo, gara_ciclismo_url')
      .ilike('gara_ciclismo_url', `%_${gid}_2%`)
      .order('posizione', { ascending: true })
      .limit(500);
    if (error) throw error;
    // Il match per sottostringa può prendere altre gare il cui id numerico è
    // suffisso del nostro (es. "130124" contiene "30124") — filtro esatto sul
    // gruppo catturato dalla stessa regex usata per costruire l'elenco.
    const rows = (data || []).filter(r => ciclismoGaraId(r.gara_ciclismo_url) === gid);
    const ciclismoIds = [...new Set(rows.map(r => r.ciclismo_id))];
    let nomeById = new Map();
    if (ciclismoIds.length) {
      const { data: athData } = await supabase.from('ciclismo_athletes').select('ciclismo_id, nome_completo').in('ciclismo_id', ciclismoIds);
      nomeById = new Map((athData || []).map(a => [a.ciclismo_id, a.nome_completo]));
    }
    const risultati = rows.map(r => ({ ...r, nome_completo: nomeById.get(r.ciclismo_id) || r.ciclismo_id }));

    // Foto della gara (stessa card "FOTO & VIDEO" del 2026) — join per url,
    // stesso filtro-per-id-esatto delle righe risultati qui sopra.
    let media = [];
    try {
      const { data: mediaRows } = await supabase
        .from('ciclismo_gara_media')
        .select('photo_url, caption, posizione, atleta_id, ciclismo_id, gara_ciclismo_url')
        .ilike('gara_ciclismo_url', `%_${gid}_2%`)
        .not('photo_url', 'is', null)
        .limit(50);
      media = (mediaRows || []).filter(m => ciclismoGaraId(m.gara_ciclismo_url) === gid);
    } catch { /* foto opzionali */ }

    res.json({ risultati, media });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

function _ciclismoNormalizeToAtletaId(nomeCompleto) {
  return String(nomeCompleto || '')
    .toUpperCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

// Admin: aggiunge a mano un risultato mancante a una gara storica
// ciclismo.info (es. una posizione mai scoperta perché il corridore non
// è mai comparso nella classifica stagionale — vedi nota in
// ciclismo-backfill.js: l'enumerazione passa dagli atleti in classifica,
// non dalla pagina gara, quindi un piazzamento basso/isolato può restare
// invisibile pur essendo presente sulla pagina reale della gara).
app.post('/api/admin/ciclismo-gara/:ciclismoGaraId/add-result', requireAdmin, async (req, res) => {
  const gid = req.params.ciclismoGaraId;
  const { posizione, nome_completo, team, categoria } = req.body || {};
  if (!posizione || !nome_completo) return res.status(400).json({ error: 'posizione e nome mancanti' });
  try {
    // Recupera i metadati della gara (nome/data/regione/luogo/url) da una riga esistente
    const { data: sample } = await supabase
      .from('ciclismo_results')
      .select('gara_ciclismo_url, nome_gara, data, regione, luogo, stagione, categoria')
      .ilike('gara_ciclismo_url', `%_${gid}_2%`)
      .limit(1).maybeSingle();
    if (!sample) return res.status(404).json({ error: 'Gara non trovata' });

    const atletaId = _ciclismoNormalizeToAtletaId(nome_completo);
    const athletes = (await readDataJsonFromGH('athletes.json')) || {};
    const matchedAtletaId = athletes[atletaId] ? atletaId : null;

    // ciclismo_id sintetico negativo per non collidere con id reali scrapati
    // (numerici positivi) — questa riga non ha un profilo ciclismo.info
    // proprio, è stata inserita a mano.
    const manualCiclismoId = `manual_${gid}_${posizione}_${Date.now()}`;

    const { error } = await supabase.from('ciclismo_results').upsert({
      ciclismo_id: manualCiclismoId, atleta_id: matchedAtletaId,
      stagione: sample.stagione, categoria: categoria || sample.categoria,
      team: team || null, posizione: parseInt(posizione, 10),
      data: sample.data, regione: sample.regione, luogo: sample.luogo,
      nome_gara: sample.nome_gara, gara_ciclismo_url: sample.gara_ciclismo_url,
    }, { onConflict: 'ciclismo_id,stagione,data,nome_gara' });
    if (error) throw error;
    res.json({ ok: true, atleta_id: matchedAtletaId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Admin: ritenta il collegamento atleta_id per le righe di questa gara che
// ne sono ancora prive (stessa logica di ciclismo-create-profiles.js, ma
// scoped a UNA gara — utile dopo aver corretto/aggiunto risultati a mano).
app.post('/api/admin/ciclismo-gara/:ciclismoGaraId/rimatch', requireAdmin, async (req, res) => {
  const gid = req.params.ciclismoGaraId;
  try {
    const { data: rows, error } = await supabase
      .from('ciclismo_results')
      .select('ciclismo_id, atleta_id, gara_ciclismo_url')
      .ilike('gara_ciclismo_url', `%_${gid}_2%`)
      .is('atleta_id', null);
    if (error) throw error;
    const exact = (rows || []).filter(r => ciclismoGaraId(r.gara_ciclismo_url) === gid);
    if (!exact.length) return res.json({ ok: true, updated: 0, total: 0 });

    const ciclismoIds = [...new Set(exact.map(r => r.ciclismo_id))];
    const { data: athRows } = await supabase.from('ciclismo_athletes').select('ciclismo_id, nome_completo, atleta_id').in('ciclismo_id', ciclismoIds);
    const athletes = (await readDataJsonFromGH('athletes.json')) || {};

    let updated = 0, created = 0;
    for (const a of (athRows || [])) {
      const derivedId = a.atleta_id || _ciclismoNormalizeToAtletaId(a.nome_completo);
      if (!derivedId) continue;
      let finalId = null;
      if (athletes[derivedId]) {
        finalId = derivedId; // atleta FCI nativo
      } else {
        const { data: manualExisting } = await supabase.from('manual_athletes').select('atleta_id').eq('atleta_id', derivedId).maybeSingle();
        if (manualExisting) {
          finalId = derivedId; // profilo ciclismo.info già creato per un'altra gara
        } else {
          // Mai visto da nessuna parte: crea un profilo minimo (stesso
          // comportamento di ciclismo-create-profiles.js), così anche un
          // piazzamento isolato scoperto a mano ottiene un profilo cliccabile.
          const nomeParts = String(a.nome_completo || '').trim().split(/\s+/);
          const cognome = nomeParts[0] || a.nome_completo;
          const nome = nomeParts.slice(1).join(' ') || '-';
          const { error: insErr } = await supabase.from('manual_athletes').upsert({
            atleta_id: derivedId, cognome, nome, source: 'ciclismo_info',
          }, { onConflict: 'atleta_id', ignoreDuplicates: true });
          if (!insErr) { finalId = derivedId; created++; }
        }
      }
      if (!finalId) continue;
      await supabase.from('ciclismo_results').update({ atleta_id: finalId }).eq('ciclismo_id', a.ciclismo_id).is('atleta_id', null);
      await supabase.from('ciclismo_athletes').update({ atleta_id: finalId }).eq('ciclismo_id', a.ciclismo_id).is('atleta_id', null);
      updated++;
    }
    res.json({ ok: true, updated, created, total: exact.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/ciclismo-media/team', async (req, res) => {
  const teamName = req.query.team;
  if (!teamName) return res.status(400).json({ error: 'team mancante' });
  try {
    const { data, error } = await supabase
      .from('ciclismo_gara_media')
      .select('stagione, categoria, team, nome_gara, caption, photo_url, data, gara_ciclismo_url, atleta_id, ciclismo_id, posizione')
      .ilike('team', teamAnchorPattern(teamName))
      .not('photo_url', 'is', null)
      .order('data', { ascending: false })
      .limit(500);
    if (error) throw error;
    res.json({ media: data || [] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Tutti i risultati (dei NOSTRI atleti) per UNA gara estera specifica —
// usato per il modale "risultati gara" al posto del link esterno a PCS: la
// gara resta consultabile sul sito invece di mandare il traffico via.
app.get('/api/pcs-results/gara-estera', async (req, res) => {
  const raceSlug = req.query.race_slug;
  const season = parseInt(req.query.season) || new Date().getFullYear();
  if (!raceSlug) return res.status(400).json({ error: 'race_slug mancante' });
  try {
    // Elenco arrivo COMPLETO (tutti i finisher, non solo i nostri atleti) —
    // vedi server/pcs-race-fullresults-import.js. Ancora in backfill: per le
    // gare non ancora coperte ripiega sulla vecchia fonte (solo i nostri
    // atleti coinvolti) invece di restituire una lista vuota.
    const { data: full, error: eFull } = await supabase
      .from('pcs_race_full_results')
      .select('posizione, atleta_id, nome_completo, team, country, distacco')
      .eq('pcs_race_slug', raceSlug)
      .eq('season', season)
      .order('posizione', { ascending: true, nullsFirst: false })
      .limit(500);
    if (eFull) throw eFull;
    if (full && full.length) {
      return res.json(full.map(r => ({
        posizione: r.posizione, atleta_id: r.atleta_id, nome: r.nome_completo,
        team: r.team, country: r.country, distacco: r.distacco,
      })));
    }

    const { data, error } = await supabase
      .from('pcs_results')
      .select('atleta_id, gara_name, data, posizione, distacco, country, pcs_url')
      .eq('pcs_race_slug', raceSlug)
      .eq('season', season)
      .order('posizione', { ascending: true, nullsFirst: false })
      .limit(500);
    if (error) throw error;
    res.json((data || []).map(r => ({ ...r, nome: null, team: null })));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Risultati da pcs_gara_results per un atleta (pos 11+ nelle gare circuito)
app.get('/api/pcs-results/gare-atleta/:atletaId', async (req, res) => {
  const season = parseInt(req.query.season) || new Date().getFullYear();
  try {
    const { data, error } = await supabase
      .from('pcs_gara_results')
      .select('gara_id, posizione, distacco, pcs_race_slug, rider_name, team_name')
      .eq('atleta_id', req.params.atletaId)
      .like('gara_id', `%${season}-%`)
      .order('gara_id', { ascending: false })
      .limit(200);
    if (error) throw error;
    res.json(data || []);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Come /pcs-results/gare-atleta ma per gare storiche ciclismo.info: i
// gara_id sintetici (CIC_<id>) non contengono l'anno nella stringa, quindi
// il filtro %season%- di sopra non li trova mai. Qui il chiamante passa
// direttamente la lista di CIC_id di quell'atleta per quell'anno (presa da
// ciclismo_results lato client), niente filtro per stagione.
app.get('/api/pcs-results/gare-atleta-ciclismo/:atletaId', async (req, res) => {
  const garaIds = String(req.query.gara_ids || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!garaIds.length) return res.json([]);
  try {
    const { data, error } = await supabase
      .from('pcs_gara_results')
      .select('gara_id, posizione, distacco, pcs_race_slug, rider_name, team_name')
      .eq('atleta_id', req.params.atletaId)
      .in('gara_id', garaIds)
      .limit(200);
    if (error) throw error;
    res.json(data || []);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Risultati da pcs_gara_results per un team (pos 11+ nelle gare circuito)
app.get('/api/pcs-results/gare-team/:teamId', async (req, res) => {
  const season = parseInt(req.query.season) || new Date().getFullYear();
  try {
    // Cerca gli atleta_id del team dalla query string (passati dal frontend)
    const atletiIds = (req.query.atleti || '').split(',').filter(Boolean);
    if (!atletiIds.length) return res.json([]);
    const { data, error } = await supabase
      .from('pcs_gara_results')
      .select('gara_id, atleta_id, posizione, distacco, pcs_race_slug, rider_name, team_name')
      .in('atleta_id', atletiIds)
      .like('gara_id', `%${season}-%`)
      .order('gara_id', { ascending: false })
      .limit(500);
    if (error) throw error;
    res.json(data || []);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Avvia lo scraper pcs-results.js in background
app.post('/api/admin/pcs-import', requireAdminOrLocal, (req, res) => {
  if (process.env.RENDER) return res.status(400).json({ error: 'Disponibile solo in locale' });
  if (_fullImportJob?.running) return res.status(409).json({ error: 'Import già in corso' });

  const { spawn } = require('child_process');
  const scriptPath = path.join(__dirname, 'pcs-results.js');
  const secret = process.env.SUPABASE_SECRET;
  if (!secret) return res.status(500).json({ error: 'SUPABASE_SECRET non impostato' });

  const extraArgs = [];
  if (req.body.force)      extraArgs.push('--force');
  if (req.body.atleta_id)  extraArgs.push(`--atleta-id=${req.body.atleta_id}`);
  if (req.body.season)     extraArgs.push(`--season=${req.body.season}`);

  _fullImportJob = { running: true, log: [], startedAt: new Date().toISOString(), exitCode: null };
  res.json({ ok: true, message: 'Scraping PCS risultati avviato' });

  const proc = spawn(process.execPath, [scriptPath, ...extraArgs], {
    env: { ...process.env, SUPABASE_SECRET: secret }, cwd: __dirname,
  });
  const onLine = line => { if (_fullImportJob) { console.log('[pcs-results]', line); _fullImportJob.log.push(line); } };
  let buf = '';
  proc.stdout.on('data', d => { buf += d; const lines = buf.split('\n'); buf = lines.pop(); lines.forEach(onLine); });
  proc.stderr.on('data', d => d.toString().split('\n').filter(Boolean).forEach(l => onLine('[ERR] ' + l)));
  proc.on('close', code => { if (buf) onLine(buf); if (_fullImportJob) { _fullImportJob.running = false; _fullImportJob.exitCode = code; } });
});

// Avvia pcs-race-scraper.js in background (risultati completi pagina gara)
app.post('/api/admin/pcs-race-import', requireAdminOrLocal, (req, res) => {
  if (process.env.RENDER) return res.status(400).json({ error: 'Disponibile solo in locale' });
  if (_fullImportJob?.running) return res.status(409).json({ error: 'Import già in corso' });

  const { spawn } = require('child_process');
  const scriptPath = path.join(__dirname, 'pcs-race-scraper.js');
  const secret = process.env.SUPABASE_SECRET;
  if (!secret) return res.status(500).json({ error: 'SUPABASE_SECRET non impostato' });

  const extraArgs = [];
  if (req.body.force)    extraArgs.push('--force');
  if (req.body.gara_id)  extraArgs.push(`--gara-id=${req.body.gara_id}`);
  if (req.body.season)   extraArgs.push(`--season=${req.body.season}`);

  _fullImportJob = { running: true, log: [], startedAt: new Date().toISOString(), exitCode: null };
  res.json({ ok: true, message: 'Scraping PCS gare avviato' });

  const proc = spawn(process.execPath, [scriptPath, ...extraArgs], {
    env: { ...process.env, SUPABASE_SECRET: secret }, cwd: __dirname,
  });
  const onLine = line => { if (_fullImportJob) { console.log('[pcs-race]', line); _fullImportJob.log.push(line); } };
  let buf = '';
  proc.stdout.on('data', d => { buf += d; const lines = buf.split('\n'); buf = lines.pop(); lines.forEach(onLine); });
  proc.stderr.on('data', d => d.toString().split('\n').filter(Boolean).forEach(l => onLine('[ERR] ' + l)));
  proc.on('close', code => { if (buf) onLine(buf); if (_fullImportJob) { _fullImportJob.running = false; _fullImportJob.exitCode = code; } });
});

// Normalizza nome per confronto (rimuove accenti, lowercase, solo alfanumerici)
function _normName(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// Normalizza per ID (come roster-import.js: trattino, poi uppercase, poi _ al posto di -)
function _normForId(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase();
}

// Genera atleta_id da cognome + nome (stesso algoritmo di roster-import.js)
function _makeAtletaId(cognome, nome) {
  return _normForId(cognome) + '_' + _normForId(nome);
}

// Genera team_id da nome team
function _makeTeamId(teamName) {
  return _normForId(teamName);
}

// "Squash": rimuove TUTTO ciò che non è alfanumerico (anche spazi) → confronto robusto
// "TEAM MAZZOLA PGC" e "TEAM MAZZOLA P.G.C. U23" → "teammazzolapgc" / "teammazzolapgcu23"
function _squashTeam(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

// Cerca un team esistente (in teams.json) con nome quasi identico al nome PCS.
// Strategia: 1) squash esatto su nome o id, 2) contenimento squash (min 6 char).
// Niente match per singola parola: troppo rischioso (unirebbe team diversi che
// condividono una parola comune). Restituisce { tid, nome } del team reale o null.
function _findExistingTeam(pcsName, teamEntries, genere) {
  const sq = _squashTeam(pcsName);
  if (!sq) return null;
  // 1) esatto su nome o id (rispettando il genere)
  for (const e of teamEntries) {
    if (!_genderOk(e, genere)) continue;
    if (e.nameSq === sq || e.idSq === sq) return { tid: e.tid, nome: e.nome };
  }
  // 2) contenimento (entrambe le direzioni). Per evitare falsi positivi quando il
  // nome reale è una parola corta comune (es. "VPT VENETO PROJECT TEAM" vs "VENETO"),
  // richiedi che le due stringhe siano di lunghezza simile: il più corto deve essere
  // almeno il 60% del più lungo. Così "TEAM MAZZOLA PGC" ~ "TEAM MAZZOLA P.G.C. U23"
  // (82%) passa, mentre "veneto" dentro "vptvenetoprojectteam" (30%) viene scartato.
  if (sq.length >= 6) {
    for (const e of teamEntries) {
      if (!_genderOk(e, genere)) continue;
      if (e.nameSq.length < 6) continue;
      if (!(e.nameSq.includes(sq) || sq.includes(e.nameSq))) continue;
      const shorter = Math.min(sq.length, e.nameSq.length);
      const longer  = Math.max(sq.length, e.nameSq.length);
      if (shorter / longer >= 0.6) return { tid: e.tid, nome: e.nome };
    }
  }
  return null;
}

// Costruisce l'indice dei team reali da teams.json (per il fuzzy match).
// Ricava i generi (M/F) in cui ogni team compete da `punti_per_cat` (es. {JUN_M, ES1_M})
// così non si uniscono team maschili con femminili. Cache 5 min (teams.json è 4MB).
let _teamIndexCache = null, _teamIndexTs = 0;
function _buildTeamIndex() {
  if (_teamIndexCache && (Date.now() - _teamIndexTs) < 300000) return _teamIndexCache;
  const out = [];
  try {
    const teamsPath = path.join(__dirname, '..', 'data', 'teams.json');
    const obj = JSON.parse(fs.readFileSync(teamsPath, 'utf8'));
    for (const [tid, t] of Object.entries(obj)) {
      const nome = t.nome || tid;
      const genders = new Set();
      for (const cat of Object.keys(t.punti_per_cat || {})) {
        if (cat.endsWith('_M')) genders.add('M');
        else if (cat.endsWith('_F')) genders.add('F');
      }
      out.push({ tid, nome, nameSq: _squashTeam(nome), idSq: _squashTeam(tid), genders });
    }
  } catch {}
  _teamIndexCache = out; _teamIndexTs = Date.now();
  return out;
}

// Un team reale è compatibile col genere richiesto se compete in quel genere
// (oppure se non abbiamo dati di genere — non blocchiamo in mancanza d'info).
function _genderOk(entry, genere) {
  if (!genere) return true;
  if (!entry.genders || entry.genders.size === 0) return true;
  return entry.genders.has(genere);
}

// Rivaluta categoria/genere e team di ogni profilo pcs_atleta.
// Storicamente _garaIdToCategoria non riconosceva _AL_/_ES1_/_ES2_ e ricadeva
// sempre su 'ELI_M': i profili creati PRIMA del fix hanno genere/categoria
// sbagliati salvati nel JSON (es. atlete Esordienti/Allieve segnate 'M' e
// quindi cercate/messe in un team maschile). Qui si ricalcola categoria/genere
// da una riga campione dei risultati PCS di quell'atleta (con la regex corretta)
// e SOLO SE cambia si aggiorna il profilo e si ri-fa il fuzzy match del team.
// Rende "↺ Rimatch Atleti" capace di auto-correggere anche questi casi vecchi.
async function _fixPcsAthleteTeams() {
  if (!supabase) return 0;
  const teamIndex = _buildTeamIndex();
  if (!teamIndex.length) return 0;
  let fixed = 0;
  try {
    // Prima gara nota di ogni atleta, per ricalcolare categoria/genere corretti.
    // Include sia le righe PCS sia i risultati inseriti a mano (manual_results):
    // un atleta creato SOLO da un risultato manuale non ha righe in pcs_gara_results,
    // quindi senza questa seconda fonte il suo profilo non verrebbe mai ricontrollato.
    const sampleGaraByAtleta = {};
    for (const r of await _fetchAllPcsResultRiders()) {
      if (r.atleta_id && !sampleGaraByAtleta[r.atleta_id]) sampleGaraByAtleta[r.atleta_id] = r.gara_id;
    }
    for (const r of await queries.getAllManualResults()) {
      if (r.atleta_id && !sampleGaraByAtleta[r.atleta_id]) sampleGaraByAtleta[r.atleta_id] = r.gara_id;
    }

    const data = await _fetchAllPcsProfiles('id, entity_id, new_value');
    for (const row of (data || [])) {
      let p; try { p = JSON.parse(row.new_value); } catch { continue; }
      let changed = false;

      const sampleGara = sampleGaraByAtleta[row.entity_id];
      if (sampleGara) {
        const realCat = _garaIdToCategoria(sampleGara);
        const realGen = realCat.endsWith('_F') ? 'F' : 'M';
        if (realCat !== p.categoria || realGen !== p.genere) {
          p.categoria = realCat; p.genere = realGen; changed = true;
        }
      }

      const real = _findExistingTeam(p.team_nome || '', teamIndex, p.genere);
      if (real && real.tid !== p.team_id) { p.team_id = real.tid; p.team_nome = real.nome; changed = true; }

      if (changed) {
        const { error } = await supabase.from('entity_overrides')
          .update({ new_value: JSON.stringify(p) }).eq('id', row.id);
        if (!error) fixed++;
      }
    }
  } catch (e) { console.warn('[pcs] fix team profili fallito:', e.message); }
  return fixed;
}

// Divide nome PCS "COGNOME Nome" → { cognome, nome } tutto uppercase
// PCS: parole senza lettere minuscole = cognome; prima parola con lowercase = inizio nome
function _parsePcsRiderName(fullName) {
  if (!fullName) return { cognome: '', nome: '' };
  const words = fullName.trim().split(/\s+/);
  if (words.length === 1) return { cognome: words[0].toUpperCase(), nome: '' };
  let firstLower = words.findIndex(w => /[a-z]/.test(w));
  if (firstLower <= 0) firstLower = words.length - 1; // all-caps: last word = nome
  return {
    cognome: words.slice(0, firstLower).join(' ').toUpperCase(),
    nome:    words.slice(firstLower).join(' ').toUpperCase(),
  };
}

// Estrae categoria (es. ELI_M, JUN_F, ES1_F) dal gara_id.
// BUG STORICO: mancavano AL (Allievi), ES1/ES2 (Esordienti) — un gara_id che
// finiva con _ES1_F o _AL_F non veniva mai riconosciuto e ricadeva sempre sul
// default 'ELI_M', facendo finire atlete donne nel team/categoria maschile.
function _garaIdToCategoria(garaId) {
  const m = (garaId || '').match(/_(ELI|JUN|AL|ES1|ES2)_(M|F)$/i);
  return m ? m[0].slice(1).toUpperCase() : 'ELI_M';
}

// Committa extra_roster.json su GitHub via Contents API (usa GH_DISPATCH_TOKEN)
async function _commitExtraRosterToGH(rosterData) {
  const token = process.env.GH_DISPATCH_TOKEN;
  const repo  = process.env.GH_REPO || 'Vezz90/italiacrit';
  if (!token) { console.warn('[pcs] GH_DISPATCH_TOKEN mancante — extra_roster non persistito su GitHub'); return; }
  try {
    const content = Buffer.from(JSON.stringify(rosterData, null, 2), 'utf8').toString('base64');
    const filePath = 'data/extra_roster.json';
    const apiBase  = `https://api.github.com/repos/${repo}/contents/${filePath}`;
    const headers  = {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'italiacrit-server',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    const getResp = await fetch(apiBase, { headers });
    if (!getResp.ok) throw new Error(`GET SHA: HTTP ${getResp.status}`);
    const { sha } = await getResp.json();
    const putResp = await fetch(apiBase, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'chore: add PCS athletes/teams from web import', content, sha }),
    });
    if (!putResp.ok) throw new Error(`PUT: HTTP ${putResp.status} — ${(await putResp.text()).slice(0, 200)}`);
    console.log('[pcs] extra_roster.json committato su GitHub');
  } catch (e) {
    console.warn('[pcs] commit extra_roster su GitHub fallito:', e.message);
  }
}

// Crea atleti e team mancanti, aggiorna atleta_id nelle righe.
// Idempotente: ricrea il profilo per ogni atleta_id che non esiste ancora tra
// gli atleti noti (athletes.json + extra_roster.json + Supabase pcs_atleta),
// anche se la riga aveva già un atleta_id impostato da un import precedente.
// Restituisce il numero di profili nuovi salvati su Supabase.
async function _createMissingPcsAthletes(rows, garaId) {
  const rosterPath = path.join(__dirname, '..', 'data', 'extra_roster.json');
  const athletesPath = path.join(__dirname, '..', 'data', 'athletes.json');

  // Carica mappe esistenti
  let roster = {};
  try { roster = JSON.parse(fs.readFileSync(rosterPath, 'utf8')); } catch {}
  let athletesKeys = new Set();
  try { athletesKeys = new Set(Object.keys(JSON.parse(fs.readFileSync(athletesPath, 'utf8')))); } catch {}

  // Set di atleta_id già noti: athletes.json + extra_roster.json + Supabase pcs_atleta
  const knownIds = new Set(athletesKeys);
  for (const bucket of Object.values(roster)) {
    for (const a of (bucket.atleti || [])) knownIds.add(a.atleta_id);
  }
  if (supabase) {
    try {
      const data = await _fetchAllPcsProfiles('entity_id');
      for (const r of (data || [])) knownIds.add(r.entity_id);
    } catch (e) { console.warn('[pcs] load pcs_atleta ids fallito:', e.message); }
  }

  // Indice dei team reali (teams.json) per il fuzzy match
  const teamIndex = _buildTeamIndex();

  const categoria = _garaIdToCategoria(garaId);
  const genere    = categoria.endsWith('_F') ? 'F' : 'M';
  const toUpsert  = [];
  let created = 0;
  let modified = false;

  for (const row of rows) {
    if (!row.rider_name) continue;

    // Se ha già un atleta_id che corrisponde a un atleta noto, lascialo così
    if (row.atleta_id && knownIds.has(row.atleta_id)) continue;

    const { cognome, nome } = _parsePcsRiderName(row.rider_name);
    if (!cognome) continue;

    const atletaId = _makeAtletaId(cognome, nome);
    if (!atletaId || atletaId === '_') continue;

    row.atleta_id = atletaId;

    // Già noto (anche se la riga prima non lo aveva)? niente da creare
    if (knownIds.has(atletaId)) continue;

    // Team: prima cerca un team reale (teams.json) con nome quasi identico,
    // così l'atleta finisce nel team già esistente invece di crearne un doppione.
    const pcsTeamNome = (row.team_name || 'SCONOSCIUTO').toUpperCase();
    const existing    = _findExistingTeam(pcsTeamNome, teamIndex, genere);
    const teamId      = existing ? existing.tid  : _makeTeamId(pcsTeamNome);
    const teamNome    = existing ? existing.nome : pcsTeamNome;

    // Registra l'atleta nel roster sotto il team_id risolto (reale o nuovo) così
    // il frontend lo associa al team corretto
    if (!roster[teamId]) { roster[teamId] = { nome: teamNome, atleti: [] }; modified = true; }
    if (!roster[teamId].atleti.find(a => a.atleta_id === atletaId)) {
      roster[teamId].atleti.push({ atleta_id: atletaId, nome, cognome, categoria, genere });
      modified = true;
    }
    knownIds.add(atletaId);
    created++;

    toUpsert.push({
      entity_type: 'pcs_atleta', entity_id: atletaId, field: 'profile',
      new_value: JSON.stringify({ cognome, nome, team_id: teamId, team_nome: teamNome, categoria, genere }),
      edited_by: null,
    });
  }

  // Salva su Supabase (persistente, sopravvive ai redeploy) — atteso, così sappiamo se fallisce
  if (supabase && toUpsert.length) {
    const { error } = await supabase.from('entity_overrides')
      .upsert(toUpsert, { onConflict: 'entity_type,entity_id,field' });
    if (error) console.warn('[pcs] Supabase upsert pcs_atleta fallito:', error.message);
    else console.log(`[pcs] ${toUpsert.length} profili pcs_atleta salvati su Supabase`);
  }

  if (modified) {
    try { fs.writeFileSync(rosterPath, JSON.stringify(roster, null, 2), 'utf8'); }
    catch (e) { console.warn('[pcs] extra_roster.json write failed:', e.message); }
    _commitExtraRosterToGH(roster).catch(() => {});
  }

  return created;
}

// Costruisce mappa nome→atleta_id dagli atleti nel sistema
function _buildAthleteMap() {
  const map = new Map();
  try {
    const athletesPath = path.join(__dirname, '..', 'data', 'athletes.json');
    const obj = JSON.parse(fs.readFileSync(athletesPath, 'utf8'));
    for (const [id, a] of Object.entries(obj)) {
      const c = a.cognome || '', n = a.nome || '';
      if (!c && !n) continue;
      map.set(_normName(c + ' ' + n), id);
      map.set(_normName(n + ' ' + c), id);
    }
  } catch {}
  // Anche extra_roster.json
  try {
    const rosterPath = path.join(__dirname, '..', 'data', 'extra_roster.json');
    const obj = JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
    for (const entry of Object.values(obj)) {
      for (const a of (entry.atleti || [])) {
        if (!a.atleta_id) continue;
        const c = a.cognome || '', n = a.nome || '';
        map.set(_normName(c + ' ' + n), a.atleta_id);
        map.set(_normName(n + ' ' + c), a.atleta_id);
      }
    }
  } catch {}
  return map;
}

// Versione async che include anche gli atleti PCS salvati su Supabase
async function _buildAthleteMapAsync() {
  const map = _buildAthleteMap();
  if (!supabase) return map;
  try {
    const { data } = await supabase
      .from('entity_overrides')
      .select('entity_id, new_value')
      .eq('entity_type', 'pcs_atleta')
      .eq('field', 'profile')
      .limit(5000);
    for (const row of (data || [])) {
      try {
        const p = JSON.parse(row.new_value);
        const c = p.cognome || '', n = p.nome || '';
        map.set(_normName(c + ' ' + n), row.entity_id);
        map.set(_normName(n + ' ' + c), row.entity_id);
      } catch {}
    }
  } catch {}
  return map;
}

// Estrae il primo orario valido (M:SS o H:MM:SS) dalla cella tempo di PCS.
// PCS mette due span (visibile + nascosto) con lo stesso valore → cheerio.text()
// li concatena ("1:501:50", "3:54:043:54:04", ",,1:50"). Prendiamo solo il primo
// token orario così il distacco è pulito.
function _extractPcsTime(raw) {
  if (!raw) return null;
  const s = String(raw);
  // Cronometro PCS: il tempo è "M.SS,hh" (punto = minuti.secondi, virgola = centesimi),
  // es. "0.15,65" = +0:15, "29.03,54" = 29:03. Lo normalizziamo in "M:SS".
  // La virgola distingue questo formato dalla colonna media (es. "45.838", senza virgola).
  const tt = s.match(/(\d{1,3})\.(\d{2}),\d+/);
  if (tt && parseInt(tt[2], 10) < 60) return `${tt[1]}:${tt[2]}`;
  const m = s.match(/\d{1,2}:\d{2}(?::\d{2})?/);
  return m ? m[0] : null;
}

// Converte un orario PCS ("M:SS" o "H:MM:SS") in secondi.
function _pcsTimeToSec(raw) {
  const t = _extractPcsTime(raw);
  if (!t) return null;
  const p = t.split(':').map(Number);
  if (p.some(isNaN)) return null;
  if (p.length === 3) return p[0] * 3600 + p[1] * 60 + p[2];
  if (p.length === 2) return p[0] * 60 + p[1];
  return p[0];
}

// Sceglie la colonna del DISTACCO in modo robusto: in ogni classifica il distacco
// cresce con la posizione, quindi tra le colonne con valori orari scegliamo quella
// i cui secondi sono monotòni crescenti (ignorando il vincitore). Questo evita di
// leggere colonne sbagliate (es. "Today"/UCI) nelle pagine GC e cronometro PCS.
// `iTimeHeader` (colonna dedotta dall'header) è usata solo come tiebreak.
function _pickGapColumn(rawRows, nCols, skip, iTimeHeader) {
  const ordered = rawRows.filter(r => r.pos >= 2).sort((a, b) => a.pos - b.pos);
  let best = -1, bestScore = -1;
  for (let c = 0; c < nCols; c++) {
    if (skip.has(c)) continue;
    const seq = ordered.map(r => r.colSec[c]);
    const present = seq.filter(v => v != null);
    if (present.length < Math.max(3, Math.floor(seq.length * 0.6))) continue;
    let ok = 0, tot = 0, prev = null;
    for (const v of seq) {
      if (v == null) continue;
      if (prev != null) { tot++; if (v >= prev) ok++; }
      prev = v;
    }
    if (tot === 0) continue;
    const monoFrac = ok / tot;
    if (monoFrac < 0.85) continue;
    // punteggio: monotonìa + copertura + bonus se è la colonna tempo da header
    const score = monoFrac + (present.length / seq.length) * 0.05 + (c === iTimeHeader ? 0.1 : 0);
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return best >= 0 ? best : iTimeHeader;
}

// Estrae tabella risultati dall'HTML con cheerio
// PCS mette il link del team DENTRO la cella del rider → usa solo il primo <a> per il nome
function _parsePcsResultsHtml(html, garaId, season, pcsSlug) {
  const cheerio = require('cheerio');
  const $ = cheerio.load(html);
  const athleteMap = _buildAthleteMap();
  const rows = [];
  $('table').each((_, table) => {
    if (rows.length) return false;
    // Salta le tabelle dentro i tab NASCOSTI di PCS (.hide): nelle pagine a tappe
    // la pagina contiene sia la tappa sia il GC sia le altre classifiche, ma solo
    // il tab attivo è visibile. Parsare la prima tabella prenderebbe quella sbagliata.
    if ($(table).parents('.hide').length) return;
    const headers = $(table).find('th').map((_, el) => $(el).text().trim().toLowerCase()).get();
    const hasRnk   = headers.some(h => /rnk|pos|#/.test(h));
    const hasRider = headers.some(h => /rider|name|cyclist/.test(h));
    if (!hasRnk || !hasRider) return;
    let iPos = -1, iRider = -1, iTeam = -1, iTime = -1;
    headers.forEach((h, i) => {
      if (iPos   < 0 && /rnk|pos|#/.test(h))           iPos   = i;
      if (iRider < 0 && /rider|name|cyclist/.test(h))  iRider = i;
      if (iTeam  < 0 && /team/.test(h))                 iTeam  = i;
      if (iTime  < 0 && /time|gap|\//.test(h))         iTime  = i;
    });

    const linkFirst = cell => {
      const c = $(cell);
      const a = c.find('a').first();
      return (a.length ? a.text() : c.text()).replace(/\s+/g, ' ').trim();
    };
    const fullText = cell => $(cell).text().replace(/\s+/g, ' ').trim();

    // Primo passaggio: raccogli tutte le righe con i secondi di OGNI colonna
    const raw = [];
    let nCols = 0;
    $(table).find('tbody tr').each((_, tr) => {
      const cells = $(tr).find('td').toArray();
      if (cells.length < 2) return;
      nCols = Math.max(nCols, cells.length);
      const pos = parseInt(fullText(cells[iPos]));
      const rider = iRider >= 0 ? linkFirst(cells[iRider]) : '';
      if (!pos || !rider) return;
      raw.push({
        pos, rider,
        team: iTeam >= 0 ? linkFirst(cells[iTeam]) : '',
        colSec:  cells.map(c => _pcsTimeToSec(fullText(c))),
        colText: cells.map(c => fullText(c)),
      });
    });
    if (!raw.length) return;

    // Scegli la colonna distacco per monotonìa
    const skip = new Set([iPos, iRider, iTeam].filter(i => i >= 0));
    const gapCol = _pickGapColumn(raw, nCols, skip, iTime);

    for (const r of raw) {
      const distacco = r.pos === 1 ? null
        : (gapCol >= 0 ? _extractPcsTime(r.colText[gapCol]) : null);
      rows.push({
        gara_id: garaId, season, posizione: r.pos, rider_name: r.rider,
        team_name: r.team || null, distacco,
        pcs_race_slug: pcsSlug, atleta_id: athleteMap.get(_normName(r.rider)) || null,
      });
    }
  });
  return rows;
}

// Ripassa i risultati inseriti a mano (manual_results): riempie i km mancanti
// (ereditandoli da un'altra riga della stessa gara), crea il profilo atleta se
// manca e ri-fa il fuzzy match del team — utile per le righe inserite prima di
// questi fix, o quando la gara non ha righe PCS (quindi il rematch normale la
// salterebbe del tutto).
async function _backfillManualResults(garaId) {
  const rows = garaId ? await queries.getManualResults(garaId) : await queries.getAllManualResults();
  let fixed = 0;
  for (const row of rows) {
    let changed = false;
    let km = row.km;
    if (!km) { km = await _resolveManualKm(row.gara_id); if (km) changed = true; }

    let teamId = row.team_id, teamNome = row.team;
    if (row.team) {
      const resolved = _findExistingTeam(row.team, _buildTeamIndex(), row.genere || '');
      if (resolved && resolved.tid !== row.team_id) { teamId = resolved.tid; teamNome = resolved.nome; changed = true; }
    }

    if (row.atleta_id) {
      // Categoria in formato codice (vedi commento nell'endpoint manual-result)
      const profCategoria = _garaIdToCategoria(row.gara_id);
      const profGenere = profCategoria.endsWith('_F') ? 'F' : 'M';
      const created = await _ensureManualAthleteProfile({
        atletaId: row.atleta_id, cognome: row.cognome, nome: row.nome || '',
        teamId, teamNome, categoria: profCategoria, genere: profGenere,
      });
      if (created) changed = true;
    }

    if (!changed) continue;
    await queries.upsertManualResult({
      gara_id: row.gara_id, posizione: row.posizione, cognome: row.cognome, nome: row.nome || '',
      atleta_id: row.atleta_id, team: teamNome, team_id: teamId, tempo: row.tempo || '',
      nome_gara: row.nome_gara || '', data: row.data || '', categoria: row.categoria || '',
      genere: row.genere || '', tipo: row.tipo || 'regionale', moltiplicatore: row.moltiplicatore || 1,
      campionato_regionale: !!row.campionato_regionale, campionato_italiano: !!row.campionato_italiano,
      regione: row.regione || '', km: km || '', media: row.media || '',
      punti_base: row.punti_base || 0, punti_effettivi: row.punti_effettivi || 0,
      edited_by: row.edited_by,
    });
    fixed++;
  }
  return fixed;
}

// Rimatch atleta_id su tutte le righe di pcs_gara_results già importate
app.post('/api/admin/pcs-rematch-athletes', requireAdmin, async (req, res) => {
  try {
    const garaId = req.query.gara_id || null;
    const manualFixed = await _backfillManualResults(garaId);
    // _fixPcsAthleteTeams ricontrolla TUTTI i profili pcs_atleta (non solo quelli
    // di questa gara): deve girare sempre, non solo quando la gara ha righe PCS,
    // altrimenti cliccare "Rimatch" su una gara FCI-nativa (senza righe PCS, es.
    // un campionato italiano con solo risultati manuali) non correggerebbe mai
    // categoria/genere di un profilo creato/sbagliato lì.
    const teamFixed = await _fixPcsAthleteTeams();

    if (!supabase) return res.json({ ok: true, updated: 0, total: 0, newAtleti: 0, teamFixed, manualFixed });

    // Carica tutte le righe (con team_name per poter creare profili)
    let query = supabase.from('pcs_gara_results').select('id, gara_id, rider_name, team_name, atleta_id');
    if (garaId) query = query.eq('gara_id', garaId);
    const { data: sbRows, error } = await query.limit(5000);
    if (error) throw error;
    if (!sbRows?.length) return res.json({ ok: true, updated: 0, total: 0, newAtleti: 0, teamFixed, manualFixed });

    // Ricorda l'atleta_id originale per capire cosa è cambiato
    for (const row of sbRows) row._orig = row.atleta_id || null;

    // Prima: match per nome con atleti già nel sistema (inclusi i PCS su Supabase)
    const athleteMap = await _buildAthleteMapAsync();
    for (const row of sbRows) {
      if (!row.atleta_id) {
        const matched = athleteMap.get(_normName(row.rider_name)) || null;
        if (matched) row.atleta_id = matched;
      }
    }

    // Secondo: per OGNI riga, assicura un atleta_id valido e crea i profili mancanti.
    // Idempotente: ricrea profili anche per righe con atleta_id che non esiste più
    // (es. profili persi in un redeploy passato).
    const byGara = {};
    for (const row of sbRows) {
      const gid = row.gara_id || garaId || 'UNKNOWN_ELI_M';
      (byGara[gid] ||= []).push(row);
    }
    let newAtleti = 0;
    for (const [gid, garaRows] of Object.entries(byGara)) {
      newAtleti += await _createMissingPcsAthletes(garaRows, gid);
    }

    // Aggiorna Supabase solo per le righe il cui atleta_id è cambiato
    let updated = 0;
    for (const row of sbRows) {
      if (row.atleta_id && row.atleta_id !== row._orig) {
        await supabase.from('pcs_gara_results').update({ atleta_id: row.atleta_id }).eq('id', row.id);
        updated++;
      }
    }

    console.log(`[rematch] ${updated}/${sbRows.length} righe aggiornate, ${newAtleti} nuovi profili, ${teamFixed} team corretti, ${manualFixed} risultati manuali sistemati`);
    _invalidatePcsRosterCache();
    res.json({ ok: true, updated, total: sbRows.length, newAtleti, teamFixed, manualFixed });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Suggerisce, per ogni team PCS NON ancora collegato a un team reale, i possibili
// team reali simili (parole condivise / contenimento) da unire manualmente.
function _teamSuggestions(pcsNome, teamEntries, genere) {
  const sq = _squashTeam(pcsNome);
  const STOP = new Set(['team','cycling','asd','club','sc','gs','uc','us','ssd','ciclistica','velo','pro','racing']);
  const words = w => String(w || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .split(/[^a-z0-9]+/).filter(x => x.length >= 4 && !STOP.has(x));
  const pcsWords = new Set(words(pcsNome));
  const out = [];
  for (const e of teamEntries) {
    if (!_genderOk(e, genere)) continue;   // non suggerire team di genere diverso
    let score = 0;
    // parole significative condivise
    const realWords = words(e.nome);
    for (const w of realWords) if (pcsWords.has(w)) score += 3;
    // contenimento squash
    if (sq.length >= 5 && e.nameSq.length >= 5 && (e.nameSq.includes(sq) || sq.includes(e.nameSq))) score += 4;
    if (score > 0) out.push({ tid: e.tid, nome: e.nome, score });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, 4);
}

// Elenco dei team PCS (profili pcs_atleta) con possibili corrispondenze reali
app.get('/api/admin/pcs-team-suggestions', requireAdmin, async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Supabase non disponibile' });
    const teamIndex = _buildTeamIndex();
    const realIds = new Set(teamIndex.map(e => e.tid));
    const data = await _fetchAllPcsProfiles('new_value');
    // Raggruppa per team PCS (tiene traccia del genere prevalente del gruppo)
    const groups = {};
    for (const row of (data || [])) {
      let p; try { p = JSON.parse(row.new_value); } catch { continue; }
      const tid = p.team_id || 'SCONOSCIUTO';
      if (realIds.has(tid)) continue;            // già un team reale → niente da suggerire
      if (!groups[tid]) groups[tid] = { team_id: tid, team_nome: p.team_nome || tid, count: 0, genere: p.genere || null };
      groups[tid].count++;
    }
    const list = Object.values(groups)
      .filter(g => g.team_id !== 'SCONOSCIUTO')
      .map(g => ({ ...g, candidates: _teamSuggestions(g.team_nome, teamIndex, g.genere) }))
      .filter(g => g.candidates.length)
      .sort((a, b) => b.candidates[0].score - a.candidates[0].score);
    res.json(list);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Unisci tutti gli atleti di un team PCS in un team reale (o rinomina manualmente)
app.post('/api/admin/pcs-merge-team', requireAdmin, async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Supabase non disponibile' });
    const { from_id, to_id, to_nome } = req.body || {};
    if (!from_id || !to_id || !to_nome) return res.status(400).json({ error: 'from_id, to_id e to_nome richiesti' });
    const data = await _fetchAllPcsProfiles('id, entity_id, new_value');

    // Protezione genere: il team reale di destinazione deve competere nel genere
    // degli atleti che stiamo spostando (evita di unire uomini con donne).
    const targetTeam = _buildTeamIndex().find(e => e.tid === to_id);
    const srcGeneri = new Set();
    for (const row of (data || [])) {
      try { const p = JSON.parse(row.new_value); if ((p.team_id || 'SCONOSCIUTO') === from_id && p.genere) srcGeneri.add(p.genere); } catch {}
    }
    if (targetTeam && targetTeam.genders && targetTeam.genders.size) {
      const incompat = [...srcGeneri].filter(g => !targetTeam.genders.has(g));
      if (incompat.length) {
        return res.status(409).json({
          error: `Genere incompatibile: "${to_nome}" compete in ${[...targetTeam.genders].join('/')}, ` +
                 `ma stai spostando atleti ${incompat.join('/')}. Scegli un team del genere corretto.`,
        });
      }
    }

    let updated = 0;
    for (const row of (data || [])) {
      let p; try { p = JSON.parse(row.new_value); } catch { continue; }
      if ((p.team_id || 'SCONOSCIUTO') !== from_id) continue;
      p.team_id = to_id; p.team_nome = to_nome;
      const { error: uErr } = await supabase.from('entity_overrides')
        .update({ new_value: JSON.stringify(p) }).eq('id', row.id);
      if (!uErr) {
        updated++;
        // Rimuovi override atleta/team(_id) che vincerebbero sulla visualizzazione
        await supabase.from('entity_overrides').delete()
          .eq('entity_type', 'atleta').eq('entity_id', row.entity_id).in('field', ['team', 'team_id']);
      }
    }
    _invalidatePcsRosterCache();
    res.json({ ok: true, updated });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Elenco atleti PCS con team sconosciuto o assente
app.get('/api/admin/pcs-orphan-athletes', requireAdmin, async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Supabase non disponibile' });
    const data = await _fetchAllPcsProfiles('entity_id, new_value');
    const out = [];
    for (const row of (data || [])) {
      let p; try { p = JSON.parse(row.new_value); } catch { continue; }
      const tid = (p.team_id || '').trim();
      if (!tid || tid === 'SCONOSCIUTO') {
        out.push({ atleta_id: row.entity_id, cognome: p.cognome || '', nome: p.nome || '', team_nome: p.team_nome || '' });
      }
    }
    out.sort((a, b) => (a.cognome || '').localeCompare(b.cognome || ''));
    res.json(out);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Assegna manualmente un team a un atleta PCS
app.post('/api/admin/pcs-set-athlete-team', requireAdmin, async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Supabase non disponibile' });
    const { atleta_id, team_id, team_nome } = req.body || {};
    if (!atleta_id || !team_id || !team_nome) return res.status(400).json({ error: 'atleta_id, team_id e team_nome richiesti' });
    // Carica il profilo se esiste, altrimenti creane uno (anche per atleti senza profilo,
    // es. quelli con solo override o solo righe risultato)
    const { data: existing } = await supabase
      .from('entity_overrides').select('new_value')
      .eq('entity_type', 'pcs_atleta').eq('field', 'profile').eq('entity_id', atleta_id).maybeSingle();
    let p = {};
    if (existing?.new_value) { try { p = JSON.parse(existing.new_value); } catch {} }
    if (!p.cognome && !p.nome) {
      const { data: s } = await supabase.from('pcs_gara_results')
        .select('rider_name, gara_id').eq('atleta_id', atleta_id).limit(1).maybeSingle();
      if (s?.rider_name) { const pn = _parsePcsRiderName(s.rider_name); p.cognome = pn.cognome; p.nome = pn.nome; }
      const cat = p.categoria || _garaIdToCategoria(s?.gara_id || '');
      p.categoria = cat; p.genere = p.genere || (cat.endsWith('_F') ? 'F' : 'M');
    }
    p.team_id = team_id; p.team_nome = team_nome;
    const { error: uErr } = await supabase.from('entity_overrides').upsert(
      { entity_type: 'pcs_atleta', entity_id: atleta_id, field: 'profile', new_value: JSON.stringify(p), edited_by: null },
      { onConflict: 'entity_type,entity_id,field' });
    if (uErr) throw uErr;
    // Rimuovi eventuali override atleta/team(_id) che vincerebbero sulla visualizzazione,
    // così il team appena assegnato è quello mostrato e linkato.
    await supabase.from('entity_overrides').delete()
      .eq('entity_type', 'atleta').eq('entity_id', atleta_id).in('field', ['team', 'team_id']);
    _invalidatePcsRosterCache();
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Import risultati PCS — prima prova HTTP fetch, poi Playwright headless come fallback
app.post('/api/admin/gara/:garaId/pcs-import', requireAdmin, async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Supabase non disponibile' });
    const garaId = req.params.garaId;

    // Leggi slug configurato su Supabase
    const { data: ovRow } = await supabase
      .from('entity_overrides')
      .select('new_value')
      .eq('entity_type', 'gara').eq('entity_id', garaId).eq('field', 'pcs_race_slug')
      .single();
    if (!ovRow?.new_value) return res.status(404).json({ error: 'Slug PCS non configurato per questa gara' });
    const pcsSlug = ovRow.new_value.replace(/\/result$/, '').replace(/\/$/, '');
    const season = parseInt(pcsSlug.match(/\/(\d{4})/)?.[1]) || new Date().getFullYear();

    const PCS = 'https://www.procyclingstats.com';
    const hasPfx = /^(race|national-race|stage-race|one-day-race)\//.test(pcsSlug);
    const urls = hasPfx
      ? [`${PCS}/${pcsSlug}/result`, `${PCS}/${pcsSlug}`]
      : [`${PCS}/race/${pcsSlug}/result`, `${PCS}/race/${pcsSlug}`,
         `${PCS}/national-race/${pcsSlug}/result`, `${PCS}/national-race/${pcsSlug}`];

    const reqHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'it-IT,it;q=0.9,en;q=0.8',
      'Cache-Control': 'no-cache',
    };

    const hasResults = t => t.includes('<table') && (t.toLowerCase().includes('rider') || t.toLowerCase().includes('cyclist'));

    // Tentativo 1: HTTP fetch semplice
    let html = null, usedUrl = null;
    for (const url of urls) {
      try {
        const resp = await fetch(url, { headers: reqHeaders, redirect: 'follow' });
        console.log(`[pcs-import] fetch ${url} → ${resp.status}`);
        if (!resp.ok) continue;
        const text = await resp.text();
        if (hasResults(text)) { html = text; usedUrl = url; break; }
      } catch (e) { console.log(`[pcs-import] fetch error: ${e.message}`); }
    }

    // Tentativo 2: Playwright headless (bypassa anti-bot Cloudflare)
    if (!html) {
      console.log('[pcs-import] fetch bloccato, provo Playwright headless…');
      let browser;
      try {
        const { chromium } = require('playwright');
        browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] });
        const ctx = await browser.newContext({
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          locale: 'it-IT', viewport: { width: 1280, height: 800 },
        });
        await ctx.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); });
        const page = await ctx.newPage();
        for (const url of urls) {
          try {
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
            const finalUrl = page.url();
            console.log(`[pcs-import] playwright → ${finalUrl}`);
            if (finalUrl === 'https://www.procyclingstats.com/' || finalUrl.includes('pagenotfound')) continue;
            await page.waitForTimeout(1500);
            const text = await page.content();
            if (hasResults(text)) { html = text; usedUrl = url; break; }
          } catch (e) { console.log(`[pcs-import] playwright nav error: ${e.message}`); }
        }
      } catch (e) { console.log('[pcs-import] Playwright non disponibile:', e.message); }
      finally { if (browser) await browser.close().catch(() => {}); }
    }

    if (!html) return res.status(502).json({
      error: `PCS non ha restituito risultati. Verifica che lo slug "${pcsSlug}" esista su procyclingstats.com`
    });
    console.log(`[pcs-import] pagina trovata: ${usedUrl}`);

    const parsedRows = _parsePcsResultsHtml(html, garaId, season, pcsSlug);
    if (!parsedRows.length) return res.status(422).json({ error: 'Nessun corridore trovato nella pagina PCS. Struttura tabella non riconosciuta.' });

    const newAtleti = await _createMissingPcsAthletes(parsedRows, garaId);
    await supabase.from('pcs_gara_results').delete().eq('gara_id', garaId);
    const { error: insErr } = await supabase.from('pcs_gara_results').insert(parsedRows);
    if (insErr) throw insErr;

    console.log(`[pcs-import] ${garaId}: ${parsedRows.length} corridori salvati, ${newAtleti} nuovi profili creati`);
    _invalidatePcsRosterCache();
    res.json({ ok: true, riders: parsedRows.length, newAtleti, slug: pcsSlug, url: usedUrl });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Legge i risultati di una pagina PCS SENZA scrivere nulla nel database: restituisce le righe con l'atleta ICS
// collegato (atleta_id) cosi' l'admin sceglie cosa inserire come risultato vero (con punti e moltiplicatore).
// Accetta uno slug ("race/world-championship-me-u23/2026"), un link PCS completo oppure l'HTML incollato.
app.post('/api/admin/pcs-fetch-results', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    let html = b.html && String(b.html).length > 100 ? String(b.html) : null;
    let slug = String(b.slug || '').trim().replace(/^https?:\/\/(www\.)?procyclingstats\.com\//i, '').replace(/[?#].*$/, '').replace(/\/result\/?$/, '').replace(/\/$/, '');
    let usedUrl = null;
    if (!html) {
      if (!slug) return res.status(400).json({ error: 'Indica lo slug o il link della gara su ProCyclingStats' });
      const PCS = 'https://www.procyclingstats.com';
      const hasPfx = /^(race|national-race|stage-race|one-day-race)\//.test(slug);
      const urls = hasPfx ? [`${PCS}/${slug}/result`, `${PCS}/${slug}`] : [`${PCS}/race/${slug}/result`, `${PCS}/race/${slug}`];
      const hdr = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36', 'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'it-IT,it;q=0.9,en;q=0.8' };
      const hasResults = x => x.includes('<table') && (x.toLowerCase().includes('rider') || x.toLowerCase().includes('cyclist'));
      for (const url of urls) {
        try { const r = await fetch(url, { headers: hdr, redirect: 'follow', signal: AbortSignal.timeout(20000) }); if (!r.ok) continue; const tx = await r.text(); if (hasResults(tx)) { html = tx; usedUrl = url; break; } } catch (_) {}
      }
      if (!html) {
        let browser;
        try {
          const { chromium } = require('playwright');
          browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] });
          const ctx = await browser.newContext({ userAgent: hdr['User-Agent'], locale: 'it-IT', viewport: { width: 1280, height: 800 } });
          await ctx.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); });
          const page = await ctx.newPage();
          for (const url of urls) {
            try {
              await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
              const fu = page.url();
              if (fu === 'https://www.procyclingstats.com/' || fu.includes('pagenotfound')) continue;
              await page.waitForTimeout(1500);
              const tx = await page.content();
              if (hasResults(tx)) { html = tx; usedUrl = url; break; }
            } catch (_) {}
          }
        } catch (_) {}
        finally { if (browser) await browser.close().catch(() => {}); }
      }
      if (!html) return res.status(502).json({ error: `PCS non ha restituito risultati per "${slug}" (anti-bot o slug errato). Apri la pagina risultati su PCS, copia il sorgente (tasto destro > Visualizza sorgente) e incollalo nel campo apposito.`, blocked: true });
    }
    const rows = _parsePcsResultsHtml(html, 'tmp', new Date().getFullYear(), slug || 'html');
    if (!rows.length) return res.status(422).json({ error: 'Nessun corridore trovato nella pagina PCS (struttura non riconosciuta).' });
    // nazionalita' dalla bandierina PCS accanto al nome (es. class "flag it")
    const nat = {};
    try {
      const $ = require('cheerio').load(html);
      $('table tbody tr').each((_, tr) => {
        const a = $(tr).find('a[href^="rider/"]').first(), fl = $(tr).find('.flag').first();
        if (!a.length || !fl.length) return;
        const cls = (fl.attr('class') || '').split(/\s+/).find(c => c !== 'flag' && /^[a-z]{2}$/.test(c));
        if (cls) nat[a.text().replace(/\s+/g, ' ').trim()] = cls.toUpperCase();
      });
    } catch (_) {}
    res.json({ ok: true, url: usedUrl, total: rows.length, rows: rows.map(r => ({ posizione: r.posizione, rider_name: r.rider_name, team_name: r.team_name, distacco: r.distacco, atleta_id: r.atleta_id, nation: nat[r.rider_name] || null })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Import completo Campionati Mondiali / Europei da PCS ──────────────────────────────────────────────
// Una pagina PCS di campionato ha un menu con tutte le categorie dell'anno (MU, MJ, WE, WJ, WU, anche a
// cronometro). Si importano gli ITALIANI gia' presenti in ICS come risultati veri (punti = tabella x moltiplicatore).
// Escluse: ME (uomini elite), ME (TT) e le staffette miste (nome con "+").
const _CH_EXCLUDE = new Set(['ME', 'ME (TT)']);
const _CH_CLASS = {
  MU: { cat: 'ELI', gen: 'M', nome: 'Under 23' }, MJ: { cat: 'JUN', gen: 'M', nome: 'Juniores' },
  WE: { cat: 'ELI', gen: 'F', nome: 'Donne Elite' }, WU: { cat: 'ELI', gen: 'F', nome: 'Donne Under 23' }, WJ: { cat: 'JUN', gen: 'F', nome: 'Donne Juniores' },
};
async function _pcsGetHtml(slugOrUrl) {
  const PCS = 'https://www.procyclingstats.com';
  const slug = String(slugOrUrl || '').trim().replace(/^https?:\/\/(www\.)?procyclingstats\.com\//i, '').replace(/[?#].*$/, '').replace(/\/$/, '');
  if (!slug) throw new Error('slug PCS mancante');
  const url = `${PCS}/${slug}`;
  const hdr = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36', 'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'it-IT,it;q=0.9,en;q=0.8' };
  const ok = x => x.includes('<table') && x.toLowerCase().includes('rider');
  try { const r = await fetch(url, { headers: hdr, redirect: 'follow', signal: AbortSignal.timeout(25000) }); if (r.ok) { const tx = await r.text(); if (ok(tx) || tx.includes('<select')) return tx; } } catch (_) {}
  let browser;
  try {
    const { chromium } = require('playwright');
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] });
    const ctx = await browser.newContext({ userAgent: hdr['User-Agent'], locale: 'it-IT', viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(1500);
    const tx = await page.content();
    if (tx.includes('<select')) return tx;
  } catch (_) {}
  finally { if (browser) await browser.close().catch(() => {}); }
  throw new Error('PCS non raggiungibile (anti-bot) per ' + slug);
}
app.post('/api/admin/championships/classes', requireAdmin, async (req, res) => {
  try {
    const html = await _pcsGetHtml(req.body && req.body.url);
    const cheerio = require('cheerio');
    const $ = cheerio.load(html);
    const slugStart = String((req.body && req.body.url) || '');
    const year = (slugStart.match(/(20\d\d)/) || [])[1] || String(new Date().getFullYear());
    const found = new Map();
    $('option').each((_, o) => {
      const label = $(o).text().replace(/\s+/g, ' ').trim();
      const val = ($(o).attr('value') || '').trim();
      if (!/^race\//.test(val) || !/^(M|W)[EUJ]( \(TT\))?$/.test(label)) return;
      const years = val.match(/20\d\d/g) || [];
      if (years.length && years.some(y => y !== year)) return;          // anno diverso: scartata
      if (!found.has(label) || (years.length && !found.get(label).years.length)) found.set(label, { label, slug: val, years });
    });
    const classes = [...found.values()].map(c => ({ label: c.label, slug: c.slug, tt: /\(TT\)/.test(c.label), base: c.label.replace(/ \(TT\)/, '') }))
      .filter(c => !_CH_EXCLUDE.has(c.label) && _CH_CLASS[c.base]);
    const skipped = [...new Set([...$('option').map((_, o) => $(o).text().replace(/\s+/g, ' ').trim()).get().filter(l => /^(M|W)[EUJ]( \(TT\))?$|\+/.test(l) && !classes.some(c => c.label === l))])];
    res.json({ year, classes, skipped });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/championships/class', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const label = String(b.label || ''), base = label.replace(/ \(TT\)/, ''), tt = /\(TT\)/.test(label);
    const cl = _CH_CLASS[base];
    if (!cl || _CH_EXCLUDE.has(label)) return res.status(400).json({ error: 'Categoria non importabile: ' + label });
    const mult = Math.max(1, Math.min(4, parseInt(b.mult, 10) || 3));
    const event = b.event === 'wc' ? 'Campionato del Mondo' : 'Campionato Europeo';
    const html = await _pcsGetHtml(b.slug);
    const cheerio = require('cheerio');
    const $ = cheerio.load(html);
    const dm = html.match(/\b(\d{1,2}) (January|February|March|April|May|June|July|August|September|October|November|December) (20\d\d)\b/);
    if (!dm) return res.status(422).json({ error: 'Data della gara non trovata su PCS' });
    const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
    const data = `${dm[3]}-${String(MONTHS.indexOf(dm[2]) + 1).padStart(2, '0')}-${String(dm[1]).padStart(2, '0')}`;
    const nomeGara = `${event} ${tt ? 'a cronometro' : 'su strada'} - ${cl.nome}`;
    const slugName = nomeGara.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const garaId = `${slugName}_${data}_${cl.cat}_${cl.gen}`;
    const rows = _parsePcsResultsHtml(html, 'tmp', parseInt(dm[3], 10), b.slug);
    const nat = {};
    $('table tbody tr').each((_, tr) => {
      const a = $(tr).find('a[href^="rider/"]').first(), fl = $(tr).find('.flag').first();
      if (!a.length || !fl.length) return;
      const k = (fl.attr('class') || '').split(/\s+/).find(x => x !== 'flag' && /^[a-z]{2}$/.test(x));
      if (k) nat[a.text().replace(/\s+/g, ' ').trim()] = k.toUpperCase();
    });
    let athletes = {};
    try { athletes = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'athletes.json'), 'utf8')); } catch (_) {}
    const plan = [], notFound = [];
    for (const r of rows) {
      if (nat[r.rider_name] !== 'IT') continue;
      const a = r.atleta_id && athletes[r.atleta_id];
      const pts = (_MANUAL_BASE_PTS[r.posizione] || 0) * mult;
      if (!a) { notFound.push({ posizione: r.posizione, nome: r.rider_name }); continue; }
      plan.push({ posizione: r.posizione, atleta_id: r.atleta_id, cognome: a.cognome, nome: a.nome, team: a.team_attuale || '', punti: pts });
    }
    const out = { garaId, nome_gara: nomeGara, data, categoria: `${cl.cat}_${cl.gen}`, mult, totale_pcs: rows.length, italiani: plan, non_trovati: notFound };
    if (b.dry) return res.json({ ok: true, dry: true, ...out });
    let saved = 0;
    for (const p of plan) {
      const fake = { params: { garaId }, user: req.user, body: { posizione: p.posizione, cognome: p.cognome, nome: p.nome, team: p.team, tempo: '', atleta_id: p.atleta_id, nome_gara: nomeGara, data, categoria: `${cl.cat}_${cl.gen}`, genere: cl.gen, tipo: 'internazionale', moltiplicatore: mult, regione: '' } };
      const cap = { code: 200, body: null, status(c) { this.code = c; return this; }, json(o) { this.body = o; return this; } };
      await _submitManualResult(fake, cap);
      if (cap.code === 200 && cap.body && cap.body.ok) saved++;
    }
    res.json({ ok: true, ...out, salvati: saved });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Import risultati PCS da HTML incollato manualmente (bypassa anti-bot)
app.post('/api/admin/gara/:garaId/pcs-import-html', requireAdmin, async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Supabase non disponibile' });
    const garaId = req.params.garaId;
    const html   = req.body?.html;
    if (!html || html.length < 100) return res.status(400).json({ error: 'HTML mancante o troppo corto' });

    // Leggi slug da Supabase per associare i risultati
    const { data: ovRow } = await supabase
      .from('entity_overrides').select('new_value')
      .eq('entity_type', 'gara').eq('entity_id', garaId).eq('field', 'pcs_race_slug').single();
    const pcsSlug = (ovRow?.new_value || '').replace(/\/result$/, '').replace(/\/$/, '') || garaId;
    const season  = parseInt(pcsSlug.match(/\/(\d{4})/)?.[1]) || new Date().getFullYear();

    const parsedRows = _parsePcsResultsHtml(html, garaId, season, pcsSlug);
    if (!parsedRows.length) return res.status(422).json({ error: 'Nessun corridore trovato. Assicurati di aver incollato il sorgente della pagina risultati PCS.' });

    const newAtleti = await _createMissingPcsAthletes(parsedRows, garaId);
    await supabase.from('pcs_gara_results').delete().eq('gara_id', garaId);
    const { error: insErr } = await supabase.from('pcs_gara_results').insert(parsedRows);
    if (insErr) throw insErr;

    console.log(`[pcs-import-html] ${garaId}: ${parsedRows.length} corridori salvati, ${newAtleti} nuovi profili creati`);
    _invalidatePcsRosterCache();
    res.json({ ok: true, riders: parsedRows.length, newAtleti, slug: pcsSlug });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ══════════════════════════════════════════════════════════════════════════════
// YouTube Auto-Scraper
// ══════════════════════════════════════════════════════════════════════════════
const { DEFAULT_CHANNELS, fetchAllChannels, fetchVideoDuration, fetchVideoLiveInfo, fetchVideosInfoBatch, fetchChannelAvatars, resolveHandle } = require('./youtube-scraper');
// YouTube Data API v3 (opzionale): se impostata, usata al posto dello scraping
// della pagina watch per durata/stato-diretta, perché lo scraping viene ormai
// bloccato da YouTube (risposta 429 + redirect a un consent/CAPTCHA wall) sugli
// IP dei server cloud come Render. Mai hardcodare: solo da env/.env.local.
const YOUTUBE_API_KEY = process.env.YOUTUBE_API_KEY || '';

// Cache in-memory (per-processo) channelId → URL logo canale, per non rifare
// la stessa chiamata channels.list ad ogni video dello stesso canale.
const _channelAvatarCache = {};
async function _getChannelAvatar(channelId) {
  if (!channelId || !YOUTUBE_API_KEY) return null;
  if (channelId in _channelAvatarCache) return _channelAvatarCache[channelId];
  const map = await fetchChannelAvatars([channelId], YOUTUBE_API_KEY);
  const url = map[channelId] || null;
  _channelAvatarCache[channelId] = url;
  return url;
}

const YT_CHANNELS_PATH = path.join(__dirname, '../data/youtube_channels.json');
const YT_QUEUE_PATH    = path.join(__dirname, '../data/youtube_queue.json');

async function readYTChannels() {
  if (supabase) {
    const { data, error } = await supabase.from('kv_store').select('value').eq('key', 'yt_channels').single();
    if (error && error.code !== 'PGRST116') console.error('[yt_channels] read error:', error.message);
    return data?.value || DEFAULT_CHANNELS;
  }
  try { return JSON.parse(fs.readFileSync(YT_CHANNELS_PATH, 'utf8')); } catch { return DEFAULT_CHANNELS; }
}

async function writeYTChannels(arr) {
  if (supabase) {
    const { error } = await supabase.from('kv_store')
      .upsert({ key: 'yt_channels', value: arr, updated_at: new Date().toISOString() });
    if (error) throw new Error('Supabase write: ' + error.message);
    return;
  }
  fs.writeFileSync(YT_CHANNELS_PATH, JSON.stringify(arr, null, 2));
}

// Canali YouTube registrati per l'import automatico continuo in Media Video
// (popolato da POST /api/admin/media/import-channel al primo import massiccio).
async function readYTMediaChannels() {
  if (supabase) {
    const { data, error } = await supabase.from('kv_store').select('value').eq('key', 'yt_media_channels').single();
    if (error && error.code !== 'PGRST116') console.error('[yt_media_channels] read error:', error.message);
    return data?.value || [];
  }
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '../data/yt_media_channels.json'), 'utf8')); } catch { return []; }
}
async function writeYTMediaChannels(arr) {
  if (supabase) {
    const { error } = await supabase.from('kv_store')
      .upsert({ key: 'yt_media_channels', value: arr, updated_at: new Date().toISOString() });
    if (error) throw new Error('Supabase write: ' + error.message);
    return;
  }
  fs.writeFileSync(path.join(__dirname, '../data/yt_media_channels.json'), JSON.stringify(arr, null, 2));
}

// Feed podcast registrati per il sync automatico delle nuove puntate (stesso
// concetto di yt_media_channels, per i podcast importati via RSS/Spotify).
async function readPodcastFeeds() {
  if (supabase) {
    const { data, error } = await supabase.from('kv_store').select('value').eq('key', 'podcast_feeds').single();
    if (error && error.code !== 'PGRST116') console.error('[podcast_feeds] read error:', error.message);
    return data?.value || [];
  }
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '../data/podcast_feeds.json'), 'utf8')); } catch { return []; }
}
async function writePodcastFeeds(arr) {
  if (supabase) {
    const { error } = await supabase.from('kv_store')
      .upsert({ key: 'podcast_feeds', value: arr, updated_at: new Date().toISOString() });
    if (error) throw new Error('Supabase write: ' + error.message);
    return;
  }
  fs.writeFileSync(path.join(__dirname, '../data/podcast_feeds.json'), JSON.stringify(arr, null, 2));
}

// Rileva se un video YouTube è uno Short — la durata NON è un segnale
// affidabile (dal 2024 YouTube accetta Shorts fino a 3 minuti, e ci sono
// video normali per i social altrettanto brevi): l'unico modo corretto è
// quello che usa YouTube stesso, cioè se l'URL youtube.com/shorts/{id}
// resta tale o viene rimandato automaticamente a /watch?v= (un video NON
// Short non ha una pagina /shorts/ propria, quindi redirige).
async function isYouTubeShort(videoId) {
  try {
    const r = await fetch(`https://www.youtube.com/shorts/${videoId}`, { redirect: 'follow' });
    return r.url.includes('/shorts/');
  } catch { return false; } // errore di rete: non escludiamo per un dubbio
}
async function filterOutShorts(videoIds, includeShorts) {
  if (includeShorts) return new Set();
  const shorts = new Set();
  const CONCURRENCY = 8;
  for (let i = 0; i < videoIds.length; i += CONCURRENCY) {
    const batch = videoIds.slice(i, i + CONCURRENCY);
    const results = await Promise.all(batch.map(async id => [id, await isYouTubeShort(id)]));
    for (const [id, isShort] of results) if (isShort) shorts.add(id);
  }
  return shorts;
}

// Controlla i canali registrati per novità (solo la prima pagina della
// playlist upload, cioè i più recenti) e importa in automatico i video nuovi
// nel palinsesto scelto al momento della registrazione del canale.
async function syncMediaChannels() {
  if (!YOUTUBE_API_KEY) return { added: 0 };
  const channels = await readYTMediaChannels();
  let added = 0;
  for (const ch of channels) {
    try {
      const plUrl = `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&playlistId=${ch.uploadsPlaylist}&maxResults=25&key=${YOUTUBE_API_KEY}`;
      const plResp = await fetch(plUrl).then(r => r.json());
      if (plResp.error) { console.warn('[media-yt-sync] errore canale', ch.displayName, plResp.error.message); continue; }
      const existing = await queries.getMediaVideosByProfile(ch.profileId);
      const existingUrls = new Set(existing.map(v => v.url));
      const candidateIds = (plResp.items || []).map(it => it.snippet?.resourceId?.videoId).filter(Boolean);
      const shorts = await filterOutShorts(candidateIds, ch.includeShorts);
      const liveInfoById = await fetchVideosInfoBatch(candidateIds, YOUTUBE_API_KEY);
      for (const item of (plResp.items || [])) {
        const vid = item.snippet?.resourceId?.videoId;
        if (!vid) continue;
        if (shorts.has(vid)) continue;
        const url = `https://www.youtube.com/watch?v=${vid}`;
        if (existingUrls.has(url)) continue;
        await queries.createMediaVideo({
          media_profile_id: ch.profileId, palinsesto: ch.palinsesto,
          title: item.snippet?.title || 'Video',
          description: (item.snippet?.description || '').slice(0, 500),
          source_type: 'link', url,
          thumbnail_url: item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url || '',
          published_at: item.snippet?.publishedAt || null,
          series: ch.series || null,
          is_live: !!liveInfoById[vid]?.isLiveContent,
          scheduled_start: liveInfoById[vid]?.scheduledStartTime || null,
        });
        added++;
      }
      // Ricontrolla le dirette di QUESTO creator già segnate is_live ma non
      // ancora concluse: appena YouTube smette di segnarle come "in corso",
      // le spostiamo fuori dal badge "🔴 diretta ora".
      const stillLive = existing.filter(v => v.is_live && !v.live_ended);
      if (stillLive.length) {
        const liveCheck = await fetchVideosInfoBatch(stillLive.map(v => { const m = (v.url||'').match(/[?&]v=([\w-]+)/); return m ? m[1] : null; }).filter(Boolean), YOUTUBE_API_KEY);
        for (const v of stillLive) {
          const m = (v.url || '').match(/[?&]v=([\w-]+)/);
          const vid2 = m ? m[1] : null;
          const info = vid2 ? liveCheck[vid2] : null;
          // isLiveNow è true SOLO mentre la trasmissione è realmente in corso
          // (actualStartTime presente, actualEndTime assente) — appena YouTube
          // registra la fine, questo passa a false e segniamo la diretta conclusa.
          if (info && !info.isLiveNow) await queries.markMediaVideoLiveEnded(v.id);
        }
      }
    } catch (e) { console.warn('[media-yt-sync] errore canale', ch.displayName, e.message); }
  }
  return { added };
}

app.post('/api/admin/media/sync-channels', requireAdmin, async (req, res) => {
  try { res.json({ ok: true, ...(await syncMediaChannels()) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Lettura di un valore kv_store che poi viene riscritto (coda video, video assegnati, album foto): un errore di rete/database NON deve mai
// diventare "vuoto", altrimenti chi legge-poi-scrive (le sincronizzazioni automatiche) sovrascrive i dati veri. Il 19/10/2026, durante un
// sovraccarico del database, la sync dei canali YouTube ha letto coda e video come vuoti, ha rimesso in coda 61 video gia assegnati e perso
// gli stati approvato/scartato. Ora: errore -> ultima copia valida in memoria; se non c'e, si lancia e la sync si ferma senza scrivere.
const _kvLastGood = new Map();
function _kvRead(key, data, error, dflt) {
  if (error && error.code !== 'PGRST116') {
    if (_kvLastGood.has(key)) { console.warn(`[kv ${key}] errore di lettura, uso l'ultima copia valida:`, error.message); return _kvLastGood.get(key); }
    throw new Error(`[kv ${key}] lettura fallita e nessuna copia valida: ${error.message}`);
  }
  const v = data && data.value != null ? data.value : dflt;
  _kvLastGood.set(key, v);
  return v;
}
async function readYTQueue() {
  if (supabase) {
    const { data, error } = await supabase.from('kv_store').select('value').eq('key', 'yt_queue').maybeSingle();
    return _kvRead('yt_queue', data, error, []);
  }
  try { return JSON.parse(fs.readFileSync(YT_QUEUE_PATH, 'utf8')); } catch { return []; }
}

async function writeYTQueue(arr) {
  if (supabase) {
    const { error } = await supabase.from('kv_store')
      .upsert({ key: 'yt_queue', value: arr, updated_at: new Date().toISOString() });
    if (error) throw new Error('Supabase write: ' + error.message);
    return;
  }
  fs.writeFileSync(YT_QUEUE_PATH, JSON.stringify(arr, null, 2));
}

// GET canali configurati
app.get('/api/admin/youtube/channels', requireAdmin, async (req, res) => {
  try { res.json({ channels: await readYTChannels() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// PUT canali (salva configurazione completa)
app.put('/api/admin/youtube/channels', requireAdmin, async (req, res) => {
  try {
    const { channels } = req.body;
    if (!Array.isArray(channels)) return res.status(400).json({ error: 'channels deve essere un array' });
    await writeYTChannels(channels);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST sync: fetch RSS di tutti i canali abilitati, aggiunge nuovi video alla queue
async function doYoutubeSync() {
  const channels   = await readYTChannels();
  const allVideos  = await readVideos();
  const queue      = await readYTQueue();

  // URL già noti (approvati in videos o già in coda)
  const knownUrls = new Set([
    ...queue.map(q => q.url),
    ...Object.values(allVideos).flat().map(v => v.url),
  ]);

  const fetched = await fetchAllChannels(channels);
  let added = 0;

  // Tieni solo video dal 2026 in poi: anno nel titolo, oppure data di pubblicazione 2026+
  const _isVideoRecent = (v) => {
    const yearsInTitle = (v.title || '').match(/\b(20\d{2})\b/g);
    if (yearsInTitle) return Math.max(...yearsInTitle.map(Number)) >= 2026;
    const pubYear = parseInt((v.published_at || '').slice(0, 4), 10);
    return !pubYear || pubYear >= 2026; // se non c'è anno, includi
  };

  // Raccogli prima tutti i nuovi video candidati, poi chiedi durata/diretta in
  // blocco (batch da 50 con l'API ufficiale se c'è una key, altrimenti scraping
  // uno a uno come fallback) invece di una richiesta HTTP per video nel loop.
  const candidates = [];
  for (const [chId, videos] of Object.entries(fetched)) {
    const ch = channels.find(c => c.id === chId);
    for (const v of videos) {
      if (knownUrls.has(v.url)) continue;
      if (!_isVideoRecent(v)) continue;
      knownUrls.add(v.url);
      const videoId = (v.url.match(/[?&]v=([\w-]+)/) || [])[1];
      candidates.push({ chId, ch, v, videoId });
    }
  }

  let liveInfoById = {};
  if (YOUTUBE_API_KEY) {
    liveInfoById = await fetchVideosInfoBatch(candidates.map(c => c.videoId), YOUTUBE_API_KEY);
  }

  // Loghi canale (logo reale al posto dell'iniziale generica sulle card) —
  // un'unica chiamata batch per tutti i channelId distinti coinvolti.
  let avatarByChannelId = {};
  if (YOUTUBE_API_KEY) {
    const chIds = [...new Set(Object.values(liveInfoById).map(v => v.channelId).filter(Boolean))];
    avatarByChannelId = await fetchChannelAvatars(chIds, YOUTUBE_API_KEY);
  }

  for (const { chId, ch, v, videoId } of candidates) {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    // Segnale diretta: richiede isLiveContent (trasmesso via infrastruttura
    // live di YouTube) E (durata > 1 ora O ancora in corso ora) — isLiveContent
    // da solo include anche le "Premiere" (video normali con anteprima
    // programmata) e dirette brevi (interviste post-gara), che non sono la
    // gara vera; una diretta ancora in corso non ha durata finalizzata, quindi
    // conta comunque. Usato come suggerimento automatico nella queue, l'admin
    // conferma o toglie.
    const liveInfo = videoId
      ? (liveInfoById[videoId] || (YOUTUBE_API_KEY ? { duration: null, isLiveContent: false, isLiveNow: false } : await fetchVideoLiveInfo(videoId)))
      : { duration: null, isLiveContent: false, isLiveNow: false };
    const { duration, isLiveContent, isLiveNow } = liveInfo;
    queue.push({
      id,
      channel_id:   chId,
      channel_name: ch?.name || chId,
      url:          v.url,
      title:        v.title,
      published_at: liveInfo.publishedAt || v.published_at,
      channel_avatar: liveInfo.channelId ? (avatarByChannelId[liveInfo.channelId] || null) : null,
      thumbnail:    v.thumbnail,
      status:       'pending',
      suggested_gara_id: null,
      added_at:     new Date().toISOString(),
      duration_seconds: duration,
      // diretta E (>39min O in corso ora): soglia scelta per lasciar fuori
      // gare "regolari" più brevi di un video normale (che potrebbero durare
      // anche 15-30 min) pur restando sotto l'ora delle gare Esordienti/
      // Allievi più lunghe, evitando falsi positivi da trailer/interviste.
      is_live_guess: !!(isLiveContent && (isLiveNow || (duration && duration > 2340))),
    });
    added++;
  }

  const nonPending = queue.filter(q => q.status !== 'pending');
  const pending    = queue
    .filter(q => q.status === 'pending')
    .sort((a, b) => (b.added_at || '').localeCompare(a.added_at || ''))
    .slice(0, 200);
  const trimmed = [...nonPending, ...pending];
  await writeYTQueue(trimmed);
  return { added, total: trimmed.length };
}

app.post('/api/admin/youtube/sync', requireAdmin, async (req, res) => {
  try {
    const r = await doYoutubeSync();
    res.json({ ok: true, ...r });
  } catch (e) {
    console.error('[yt-sync] errore:', e.message);
    res.status(500).json({ error: e.message });
  }
});

async function autoYoutubeSync() {
  try {
    const r = await doYoutubeSync();
    if (r.added) {
      console.log(`[yt-auto] ${r.added} nuovi video aggiunti alla coda`);
      // solo agli admin (e' la coda di revisione): il link usa la query nell'hash, ora gestita dal router
      const _yq = await readYTQueue().catch(() => []);
      await notifyAdminsReview('yt', r.added, _yq.filter(q => q.status === 'pending').length);
    }
  } catch (e) { console.warn('[yt-auto] Errore:', e.message); }
}

async function autoMediaChannelsSync() {
  try {
    const r = await syncMediaChannels();
    if (r.added) console.log(`[media-yt-auto] ${r.added} nuovi video importati automaticamente in Media Video`);
  } catch (e) { console.warn('[media-yt-auto] Errore:', e.message); }
}

// Ricontrolla i feed podcast registrati: nuove puntate pubblicate dall'ultimo
// giro vengono importate da sole, stesso principio del sync canali YouTube.
async function syncPodcastFeeds() {
  const feeds = await readPodcastFeeds();
  let added = 0;
  for (const feed of feeds) {
    try {
      const xml = await fetch(feed.feedUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); });
      const { items } = _parsePodcastRss(xml);
      const existing = await queries.getMediaVideosByProfile(feed.profileId);
      const existingUrls = new Set(existing.map(v => v.url));
      for (const ep of items) {
        if (existingUrls.has(ep.url)) continue;
        await queries.createMediaVideo({
          media_profile_id: feed.profileId, palinsesto: feed.palinsesto, title: ep.title, description: ep.description,
          source_type: 'link', url: ep.url, thumbnail_url: ep.thumbnail_url, published_at: ep.published_at,
        });
        added++;
      }
    } catch (e) { console.warn('[podcast-sync] errore feed', feed.displayName, e.message); }
  }
  return { added };
}
async function autoPodcastFeedsSync() {
  try {
    const r = await syncPodcastFeeds();
    if (r.added) console.log(`[podcast-auto] ${r.added} nuove puntate importate automaticamente`);
  } catch (e) { console.warn('[podcast-auto] Errore:', e.message); }
}

// GET queue
app.get('/api/admin/youtube/queue', requireAdmin, async (req, res) => {
  try { res.json({ queue: await readYTQueue() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// POST approva: assegna video a una gara e lo pubblica
// Bucket "virtuali" nella stessa mappa videos[] (chiave = gara_id normalmente)
// per contenuti NON legati a nessuna gara specifica: presentazioni squadra,
// programmi TV. Riusano tutta l'infrastruttura esistente (readVideos/
// writeVideos, la stessa pagina Media) invece di uno storage separato.
// "altro": video reali (spesso di gara) che lo scraper trova ma non riesce a
// collegare a nessuna gara del calendario (titolo troppo diverso, gara
// straniera, gara non ancora censita) — prima restavano bloccati in coda
// senza un modo pulito per pubblicarli comunque.
const MEDIA_EXTRA_BUCKETS = { presentazione: '__PRESENTAZIONI__', programma_tv: '__PROGRAMMI_TV__', altro: '__ALTRO__' };

app.post('/api/admin/youtube/queue/:id/approve', requireAdmin, async (req, res) => {
  try {
    const { gara_id, gara_ids, title, channel, is_live, tipo } = req.body;
    // "Presentazione"/"Programma TV": non serve nessuna gara, va nel bucket virtuale.
    const extraBucket = MEDIA_EXTRA_BUCKETS[tipo];
    const targets = extraBucket
      ? [extraBucket]
      : (Array.isArray(gara_ids) && gara_ids.length ? gara_ids : (gara_id ? [gara_id] : []));
    if (!targets.length) return res.status(400).json({ error: 'gara_id obbligatorio' });

    const queue = await readYTQueue();
    const i = queue.findIndex(q => q.id === req.params.id);
    if (i === -1) return res.status(404).json({ error: 'Non trovato' });

    const item   = queue[i];
    const videos = await readVideos();
    for (const gid of targets) {
      if (!videos[gid]) videos[gid] = [];
      if (!videos[gid].some(v => v.url === item.url)) {
        videos[gid].push({
          url:          item.url,
          title:        title   || item.title,
          description:  '',
          channel:      channel || item.channel_name || '',
          published_at: item.published_at || new Date().toISOString().slice(0, 10),
          channel_avatar: item.channel_avatar || null,
          is_live:      !!is_live,
          duration_seconds: item.duration_seconds || null,
        });
      }
    }
    await writeVideos(videos);

    queue[i].status            = 'approved';
    queue[i].approved_gara_id  = targets[0];
    queue[i].approved_gara_ids = targets;
    await writeYTQueue(queue);

    res.json({ ok: true, targets });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Aggiunta manuale diretta di Presentazioni/Programmi TV (nessuna gara da
// scegliere) dalla pagina Media — per reinserire a mano video già scartati
// dalla coda scraper, o per contenuti che non passano mai dallo scraper.
app.post('/api/admin/media/extra', requireAdmin, async (req, res) => {
  try {
    const { tipo, url, title, channel, is_live } = req.body;
    const bucket = MEDIA_EXTRA_BUCKETS[tipo];
    if (!bucket) return res.status(400).json({ error: 'tipo non valido (presentazione | programma_tv | altro)' });
    if (!url) return res.status(400).json({ error: 'url obbligatorio' });
    const videos = await readVideos();
    if (!videos[bucket]) videos[bucket] = [];
    if (videos[bucket].some(v => v.url === url)) return res.status(409).json({ error: 'Video già presente' });
    const ytMeta = await _fetchYouTubeVideoMeta(url);
    videos[bucket].push({
      url, title: title || url, channel: channel || '',
      published_at: ytMeta.published_at || new Date().toISOString().slice(0, 10),
      channel_avatar: ytMeta.channel_avatar,
      // Prima non c'era proprio modo di segnare una diretta qui (checkbox
      // assente sia lato form sia salvataggio) — una gara/evento non
      // collegabile a nessuna gara del sito (es. una diretta professionistica
      // fuori dal circuito FCI) non poteva mai comparire tra le Dirette,
      // segnalato dal vivo.
      is_live: !!is_live,
    });
    await writeVideos(videos);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/admin/media/extra/:tipo/:idx', requireAdmin, async (req, res) => {
  try {
    const bucket = MEDIA_EXTRA_BUCKETS[req.params.tipo];
    if (!bucket) return res.status(400).json({ error: 'tipo non valido' });
    const idx = parseInt(req.params.idx, 10);
    const videos = await readVideos();
    if (!videos[bucket] || !videos[bucket][idx]) return res.status(404).json({ error: 'Non trovato' });
    videos[bucket].splice(idx, 1);
    await writeVideos(videos);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Ricontrolla TUTTI i video YouTube già pubblicati (videos.json) contro il
// criterio vero (isLiveContent E durata > 1 ora): marca is_live quelli non
// ancora segnalati che lo soddisfano, E smarca quelli già segnalati che NON
// lo soddisfano più (falsi positivi da run precedenti, es. con la sola
// isLiveContent, che prende anche "Premiere" e dirette brevi non-gara) — così
// non serve controllare i video uno a uno a mano.
// Con YOUTUBE_API_KEY impostata usa la Data API v3 in batch da 50 (nessuna
// nuova ricerca: sono gli stessi ID video già nel nostro DB, solo lookup);
// senza key ripiega sullo scraping della pagina watch uno a uno, che YouTube
// blocca sistematicamente dagli IP dei server cloud (vedi fetchVideoLiveInfo).
app.post('/api/admin/youtube/detect-live', requireAdmin, async (req, res) => {
  try {
    const videos = await readVideos();
    const candidates = [];
    for (const [gid, arr] of Object.entries(videos)) {
      (arr || []).forEach((v, idx) => {
        const vid = (v.url || '').match(/[?&]v=([\w-]+)/)?.[1] || (v.url || '').match(/youtu\.be\/([\w-]+)/)?.[1];
        if (!vid) return;
        candidates.push({ gid, idx, vid, wasLive: !!v.is_live });
      });
    }
    let checked = 0, marked = 0, unmarked = 0;
    const reasonCounts = {}; // diagnostica: perché un video NON è stato marcato

    const _apply = (c, dur, isLiveContent, isLiveNow, reason) => {
      checked++;
      // Una diretta ANCORA IN CORSO (isLiveNow) qualifica sempre, anche se la
      // durata non è ancora nota/finalizzata da YouTube — altrimenti una gara
      // trasmessa in questo momento sparirebbe dal sito proprio mentre è utile
      // vederla, prima che il video superi "sulla carta" la soglia di durata.
      // Soglia 39 min: lascia fuori video "normali" più brevi (che potrebbero
      // durare 15-30 min) restando sotto le gare Esordienti/Allievi più lunghe
      // (spesso 40-50 min), evitando falsi positivi da trailer/interviste.
      const qualifies = isLiveContent && (isLiveNow || (dur && dur > 2340));
      if (qualifies && !c.wasLive) {
        videos[c.gid][c.idx].is_live = true;
        if (dur) videos[c.gid][c.idx].duration_seconds = dur;
        marked++;
      } else if (!qualifies && c.wasLive) {
        videos[c.gid][c.idx].is_live = false;
        unmarked++;
        const key = reason || (isLiveContent ? 'live_ma_troppo_breve' : 'non_diretta');
        reasonCounts[key] = (reasonCounts[key] || 0) + 1;
      } else if (!qualifies) {
        const key = reason || (isLiveContent ? 'live_ma_troppo_breve' : 'non_diretta');
        reasonCounts[key] = (reasonCounts[key] || 0) + 1;
      }
    };

    if (YOUTUBE_API_KEY) {
      const infoById = await fetchVideosInfoBatch(candidates.map(c => c.vid), YOUTUBE_API_KEY);
      for (const c of candidates) {
        const info = infoById[c.vid] || { duration: null, isLiveContent: false, isLiveNow: false, reason: 'not_returned_by_api' };
        _apply(c, info.duration, info.isLiveContent, info.isLiveNow, info.reason);
      }
    } else {
      const CONCURRENCY = 5;
      for (let i = 0; i < candidates.length; i += CONCURRENCY) {
        const batch = candidates.slice(i, i + CONCURRENCY);
        await Promise.all(batch.map(async (c) => {
          const { duration: dur, isLiveContent, reason } = await fetchVideoLiveInfo(c.vid);
          _apply(c, dur, isLiveContent, false, reason || 'no_api_key_scraping_fallback');
        }));
      }
    }
    if (marked || unmarked) await writeVideos(videos);
    res.json({ ok: true, checked, marked, unmarked, total: candidates.length, reasonCounts });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Ricalcola data di pubblicazione reale + logo canale per TUTTI i video già
// salvati in videos.json (incluse Presentazioni/Programmi TV). Serve per i
// video aggiunti a mano PRIMA che _fetchYouTubeVideoMeta esistesse: quelli
// hanno published_at = data di inserimento (non quella vera di YouTube),
// che rende inutile l'ordinamento cronologico, e nessun channel_avatar
// (mostrano l'iniziale generica). Va lanciato una tantum dall'admin.
app.post('/api/admin/youtube/backfill-metadata', requireAdmin, async (req, res) => {
  try {
    if (!YOUTUBE_API_KEY) return res.status(400).json({ error: 'YOUTUBE_API_KEY non configurata' });
    const videos = await readVideos();
    const candidates = [];
    for (const [gid, arr] of Object.entries(videos)) {
      (arr || []).forEach((v, idx) => {
        const vid = _extractYouTubeId(v.url);
        if (!vid) return;
        candidates.push({ gid, idx, vid });
      });
    }
    const infoById = await fetchVideosInfoBatch(candidates.map(c => c.vid), YOUTUBE_API_KEY);
    const chIds = [...new Set(Object.values(infoById).map(v => v.channelId).filter(Boolean))];
    const avatarByChannelId = await fetchChannelAvatars(chIds, YOUTUBE_API_KEY);

    let updated = 0;
    for (const c of candidates) {
      const info = infoById[c.vid];
      if (!info) continue;
      const v = videos[c.gid][c.idx];
      let changed = false;
      if (info.publishedAt && v.published_at !== info.publishedAt) { v.published_at = info.publishedAt; changed = true; }
      const avatar = info.channelId ? (avatarByChannelId[info.channelId] || null) : null;
      if (avatar && v.channel_avatar !== avatar) { v.channel_avatar = avatar; changed = true; }
      if (v.is_live && info.scheduledStartTime && v.scheduled_start !== info.scheduledStartTime) { v.scheduled_start = info.scheduledStartTime; changed = true; }
      if (changed) updated++;
    }
    if (updated) await writeVideos(videos);
    res.json({ ok: true, checked: candidates.length, updated });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DELETE scarta (dismiss)
app.delete('/api/admin/youtube/queue/:id', requireAdmin, async (req, res) => {
  try {
    const queue = await readYTQueue();
    const i = queue.findIndex(q => q.id === req.params.id);
    if (i === -1) return res.status(404).json({ error: 'Non trovato' });
    queue[i].status = 'dismissed';
    await writeYTQueue(queue);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ══════════════════════════════════════════════════════════════════════════════
// XPIX AUTO-FOTO
// ══════════════════════════════════════════════════════════════════════════════
const { fetchXpixCandidates, fetchPhotosForAlbum, fetchAllAlbums, fetchAlbumBySlug, isCyclingRelevant, isRecent } = require('./xpix-scraper');

const XPIX_QUEUE_PATH  = path.join(__dirname, '../data/xpix_queue.json');
const XPIX_PHOTOS_PATH = path.join(__dirname, '../data/xpix_photos.json');

async function readXpixQueue() {
  if (supabase) {
    // maybeSingle: nessuna riga → data null (ok). Errore reale → lancia, così i
    // chiamanti (sync/approve) NON sovrascrivono la coda con un array vuoto e non
    // perdono gli stati approvato/scartato per un errore transitorio di rete.
    const { data, error } = await supabase.from('kv_store').select('value').eq('key', 'xpix_queue').maybeSingle();
    if (error) throw new Error('read xpix_queue: ' + error.message);
    return data?.value || [];
  }
  try { return JSON.parse(fs.readFileSync(XPIX_QUEUE_PATH, 'utf8')); } catch { return []; }
}
async function writeXpixQueue(arr) {
  if (supabase) {
    const { error } = await supabase.from('kv_store')
      .upsert({ key: 'xpix_queue', value: arr, updated_at: new Date().toISOString() });
    if (error) throw new Error('Supabase write xpix_queue: ' + error.message);
    return;
  }
  fs.writeFileSync(XPIX_QUEUE_PATH, JSON.stringify(arr, null, 2));
}

const _fotoPub = { xpix: { ts: 0, body: null, p: null }, ic: { ts: 0, body: null, p: null } };   // risposte pubbliche di /api/xpix-photos e /api/ic-photos, vedi sotto
async function readXpixPhotos() {
  if (supabase) {
    return _kvMemLeggi('xpix_photos');
  }
  try { return JSON.parse(fs.readFileSync(XPIX_PHOTOS_PATH, 'utf8')); } catch { return {}; }
}
async function writeXpixPhotos(obj) {
  _kvMemSvuota('xpix_photos');
  _fotoPub.xpix.ts = 0; _fotoPub.xpix.body = null;
  if (supabase) {
    const { error } = await supabase.from('kv_store')
      .upsert({ key: 'xpix_photos', value: obj, updated_at: new Date().toISOString() });
    if (error) throw new Error('Supabase write xpix_photos: ' + error.message);
    return;
  }
  fs.writeFileSync(XPIX_PHOTOS_PATH, JSON.stringify(obj, null, 2));
}

// GET coda xpix (admin)
app.get('/api/admin/xpix/queue', requireAdmin, async (req, res) => {
  try { res.json({ queue: await readXpixQueue() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// POST sync: scarica nuovi album da xpix, aggiunge alla coda
app.post('/api/admin/xpix/sync', requireAdmin, async (req, res) => {
  try {
    const queue      = await readXpixQueue();
    // Escludi tutto ciò che l'admin ha già visto (pending, approved, dismissed)
    const knownSlugs = new Set(queue.map(q => q.album_slug));

    const candidates = await fetchXpixCandidates(knownSlugs, 20);
    let added = 0;

    for (const c of candidates) {
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      queue.push({
        id,
        album_id:    c.album_id,
        album_name:  c.album_name,
        album_slug:  c.album_slug,
        photo_count: c.photo_count,
        photos:      c.photos || [],       // array URL watermarked
        photo_url:   c.photo_url,          // selezionata (default: prima)
        album_page:  c.album_page,
        status:            'pending',
        suggested_gara_id: null,
        added_at:          new Date().toISOString(),
      });
      added++;
    }

    try { await hydrateXpixPending(queue, 8); } catch (e) { console.warn('[xpix-sync] foto:', e.message); }

    // Riconcilia con le foto GIÀ pubblicate: se un album è presente in xpix_photos
    // ma in coda risulta ancora "pending" (es. la coda era stata resettata), segnalo
    // come approvato — così non ricompare tra le foto da approvare.
    try {
      const published = await readXpixPhotos();
      const garaBySlug = {};
      for (const [gid, ph] of Object.entries(published || {})) {
        if (ph?.album_slug) (garaBySlug[ph.album_slug] ||= []).push(gid);
      }
      for (const item of queue) {
        if (item.status === 'pending' && item.album_slug && garaBySlug[item.album_slug]) {
          item.status = 'approved';
          item.approved_gara_ids = garaBySlug[item.album_slug];
          item.approved_gara_id  = garaBySlug[item.album_slug][0];
        }
      }
    } catch (e) { console.warn('[xpix-sync] riconciliazione foto:', e.message); }

    // Mantieni tutti gli approvati/scartati + max 200 pending più recenti
    const nonPending = queue.filter(q => q.status !== 'pending');
    const pending    = queue.filter(q => q.status === 'pending')
      .sort((a, b) => (b.added_at || '').localeCompare(a.added_at || ''))
      .slice(0, 200);
    const trimmed = [...nonPending, ...pending];
    await writeXpixQueue(trimmed);

    res.json({ ok: true, added, total: trimmed.length });
  } catch (e) {
    console.error('[xpix-sync]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST add-by-url: aggiunge manualmente un album dalla URL/slug xpix, bypassa tutti i filtri
app.post('/api/admin/xpix/add-by-url', requireAdmin, async (req, res) => {
  try {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'url obbligatorio' });

    const album = await fetchAlbumBySlug(url);
    if (!album) return res.status(404).json({ error: 'Album non trovato su xpix.it (slug non trovato nel taxonomy)' });

    const photos = await fetchPhotosForAlbum(album);
    if (!photos.length) return res.status(404).json({ error: `Album trovato (${album.name}) ma nessuna foto disponibile` });

    const queue = await readXpixQueue();
    // Se già presente rimuovi il vecchio (lo sostituiamo con versione fresca)
    const existing = queue.findIndex(q => q.album_slug === album.slug);
    if (existing !== -1) queue.splice(existing, 1);

    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    queue.push({
      id,
      album_id:    album.id,
      album_name:  album.name,
      album_slug:  album.slug,
      photo_count: album.count,
      photos,
      photo_url:   photos[0],
      album_page:  `https://www.xpix.it/negozio/?yith_wcan=1&filter=open&pixy_album=${encodeURIComponent(album.slug)}`,
      status:      'pending',
      suggested_gara_id: null,
      added_at:    new Date().toISOString(),
      added_manually: true,
    });

    const nonPending = queue.filter(q => q.status !== 'pending');
    const pending    = queue.filter(q => q.status === 'pending')
      .sort((a, b) => (b.added_at || '').localeCompare(a.added_at || ''))
      .slice(0, 200);
    await writeXpixQueue([...nonPending, ...pending]);

    res.json({ ok: true, album_name: album.name, slug: album.slug, photos_count: photos.length });
  } catch (e) {
    console.error('[xpix-add-by-url]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST cleanup-queue: rimuove dalla coda tutti gli album non 2026+
app.post('/api/admin/xpix/cleanup-queue', requireAdmin, async (req, res) => {
  try {
    const queue = await readXpixQueue();
    const before = queue.length;
    const kept = queue.filter(q => {
      const name = q.album_name || q.album_slug || '';
      const years = name.match(/\b(20\d{2})\b/g);
      if (!years) return true; // nessun anno → tieni
      return Math.max(...years.map(Number)) >= 2026;
    });
    await writeXpixQueue(kept);
    res.json({ ok: true, removed: before - kept.length, kept: kept.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET diagnosi: mostra tutti gli album xpix con motivo eventuale filtro
app.get('/api/admin/xpix/diagnose', requireAdmin, async (req, res) => {
  try {
    const queue = await readXpixQueue();
    const knownPending  = new Set(queue.filter(q => q.status === 'pending').map(q => q.album_slug));
    const knownApproved = new Set(queue.filter(q => q.status === 'approved').map(q => q.album_slug));
    const knownDismissed= new Set(queue.filter(q => q.status === 'dismissed').map(q => q.album_slug));

    const allAlbums = await fetchAllAlbums();
    const report = allAlbums.slice(0, 200).map(a => {
      let skip = null;
      if (knownPending.has(a.slug))   skip = 'in_coda_pending';
      else if (knownApproved.has(a.slug))  skip = 'approved';
      else if (knownDismissed.has(a.slug)) skip = 'dismissed_riproposto';
      else if (!isRecent(a.name))     skip = 'filtro_vecchio';
      else if (!isCyclingRelevant(a.name)) skip = 'filtro_irrilevante';
      return { id: a.id, name: a.name, slug: a.slug, count: a.count, skip };
    });

    const byReason = {};
    report.forEach(r => {
      const k = r.skip || 'nuovo_da_processare';
      if (!byReason[k]) byReason[k] = 0;
      byReason[k]++;
    });

    res.json({ total: allAlbums.length, shown: report.length, summary: byReason, albums: report });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST approva: salva la foto xpix come foto della gara
app.post('/api/admin/xpix/queue/:id/approve', requireAdmin, async (req, res) => {
  try {
    const { gara_id, selected_photo_url, atleta_ids } = req.body;
    if (!gara_id) return res.status(400).json({ error: 'gara_id obbligatorio' });
    // Tag corridori (CSV) da applicare ALLA foto selezionata, così appare sul
    // profilo dell'atleta indicato (oltre che nella gallery della gara).
    const tagCsv = String(atleta_ids || '').split(',').map(s => s.trim()).filter(Boolean).join(',');

    const queue = await readXpixQueue();
    const i = queue.findIndex(q => q.id === req.params.id);
    if (i === -1) return res.status(404).json({ error: 'Non trovato' });

    const item   = queue[i];
    const photos = await readXpixPhotos();
    // un solo album per gara: se la gara ne ha gia' uno diverso, si chiede conferma invece di sostituirlo in silenzio
    const _prev = photos[gara_id];
    if (_prev && _prev.album_slug && _prev.album_slug !== item.album_slug && !req.body.force) {
      return res.status(409).json({ error: `OCCUPATA|${_prev.album_name || ''}|${(_prev.photos || []).length}` });
    }

    // Ricarica SEMPRE tutte le foto fresche dal sito (l'item in coda potrebbe
    // averne solo alcune o nessuna se aggiunto col sync veloce).
    let albumPhotos = item.photos || [];
    try {
      const fresh = await fetchPhotosForAlbum({ id: item.album_id, slug: item.album_slug });
      if (fresh.length) albumPhotos = fresh;
    } catch (e) { console.warn('[xpix-approve] refresh photos:', e.message); }

    // Salva foto selezionata (hero) + intero array per la gallery
    const chosenUrl = selected_photo_url || item.photo_url || albumPhotos[0];
    // Preserva i tag già assegnati (più approvazioni della stessa gara con foto
    // diverse → ogni foto può avere il suo corridore) e aggiungi quello nuovo.
    const prevTags = (photos[gara_id] && photos[gara_id].tags) || {};
    if (tagCsv) prevTags[chosenUrl] = tagCsv;
    photos[gara_id] = {
      url:        chosenUrl,
      photos:     albumPhotos.length ? albumPhotos : [chosenUrl],
      album_name: item.album_name,
      album_slug: item.album_slug,
      album_page: item.album_page,
      source:     'xpix',
      gara_id,
      tags:       prevTags,
      approved_at: new Date().toISOString(),
    };
    await writeXpixPhotos(photos);
    // Aggiorna anche l'item in coda con le foto fresche
    queue[i].photos = albumPhotos;

    // Accumula le gare approvate (stesso album può coprire M e F)
    if (!queue[i].approved_gara_ids) queue[i].approved_gara_ids = [];
    if (!queue[i].approved_gara_ids.includes(gara_id)) queue[i].approved_gara_ids.push(gara_id);
    queue[i].approved_gara_id = gara_id;
    queue[i].status            = 'approved';
    await writeXpixQueue(queue);

    // ── Crea automaticamente il media_album (Gallery fotografi) ──────────────
    // Così non serve eseguire il Seed xpix manualmente dopo ogni approvazione.
    try {
      // 1. Trova o crea profilo xpix.it di sistema
      let xpixProfile = await rawQuery(
        `SELECT * FROM media_profiles WHERE user_id IS NULL AND display_name = 'xpix.it' LIMIT 1`
      ).then(r => r.rows[0]);
      if (!xpixProfile) {
        const r = await rawQuery(
          `INSERT INTO media_profiles (user_id, display_name, bio, website, instagram, status)
           VALUES (NULL, 'xpix.it', 'Fotografia ciclismo agonistico italiano', 'https://www.xpix.it', 'xpix.it', 'active')
           RETURNING *`
        );
        xpixProfile = r.rows[0];
      }
      const photoUrls = albumPhotos.length ? albumPhotos : [chosenUrl];
      // 2. Trova album esistente o creane uno nuovo
      let albumId = await rawQuery(
        `SELECT id FROM media_albums WHERE media_profile_id=$1 AND gara_id=$2 LIMIT 1`,
        [xpixProfile.id, gara_id]
      ).then(r => r.rows[0]?.id);
      if (!albumId) {
        const album = await queries.createMediaAlbum({
          media_profile_id: xpixProfile.id,
          gara_id,
          title: item.album_name || item.album_slug,
          description: '',
        });
        albumId = album.id;
      }
      // 3. Conta le foto già presenti; se mancano, sincronizza (svuota e ricarica tutte)
      const existingCount = await rawQuery(
        `SELECT COUNT(*)::int AS n FROM media_photos WHERE album_id=$1`, [albumId]
      ).then(r => r.rows[0]?.n || 0);
      if (existingCount < photoUrls.length) {
        await rawQuery(`DELETE FROM media_photos WHERE album_id=$1`, [albumId]);
        let ord = 0;
        for (const url of photoUrls) {
          await queries.addMediaPhoto({ album_id: albumId, filename: null, ext_url: url, caption: '', ord: ord++ });
        }
      }
    } catch (e2) {
      // Non blocca la risposta se la gallery fallisce
      console.warn('[xpix-approve] media_album creation failed:', e2.message);
    }

    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST refresh-photos: ricarica le foto di un album già in coda
app.post('/api/admin/xpix/queue/:id/refresh-photos', requireAdmin, async (req, res) => {
  try {
    const queue = await readXpixQueue();
    const i = queue.findIndex(q => q.id === req.params.id);
    if (i === -1) return res.status(404).json({ error: 'Non trovato' });

    const item   = queue[i];
    const photos = await fetchPhotosForAlbum(
      { id: item.album_id, slug: item.album_slug }
      // usa default maxPhotos=50 per prendere tutto l'album
    );

    queue[i].photos    = photos;
    queue[i].photo_url = photos[0] || item.photo_url;
    await writeXpixQueue(queue);

    res.json({ ok: true, photos_count: photos.length, photos });
  } catch (e) {
    console.error('[xpix-refresh]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// DELETE scarta
app.delete('/api/admin/xpix/queue/:id', requireAdmin, async (req, res) => {
  try {
    const queue = await readXpixQueue();
    const i = queue.findIndex(q => q.id === req.params.id);
    if (i === -1) return res.status(404).json({ error: 'Non trovato' });
    queue[i].status = 'dismissed';
    await writeXpixQueue(queue);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PATCH ripristina album scartato → pending (per ri-approvarlo)
app.patch('/api/admin/xpix/queue/:id/restore', requireAdmin, async (req, res) => {
  try {
    const queue = await readXpixQueue();
    const i = queue.findIndex(q => q.id === req.params.id);
    if (i === -1) return res.status(404).json({ error: 'Non trovato' });
    queue[i].status = 'pending';
    delete queue[i].approved_gara_id;
    delete queue[i].approved_gara_ids;
    await writeXpixQueue(queue);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DELETE rimuovi foto xpix approvata da una gara
app.delete('/api/admin/xpix/photos/:gara_id', requireAdmin, async (req, res) => {
  try {
    const photos = await readXpixPhotos();
    delete photos[req.params.gara_id];
    await writeXpixPhotos(photos);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ══════════════════════════════════════════════════════════════════════════════
// ITALIACICLISMO.NET AUTO-FOTO
// ══════════════════════════════════════════════════════════════════════════════
const { fetchItaliaciclismoCandidates, fetchPhotosForGara: fetchICPhotosForGara } = require('./italiaciclismo-scraper');

const IC_QUEUE_PATH  = path.join(__dirname, '../data/ic_queue.json');
const IC_PHOTOS_PATH = path.join(__dirname, '../data/ic_photos.json');

async function readICQueue() {
  if (supabase) {
    const { data, error } = await supabase.from('kv_store').select('value').eq('key', 'ic_queue').maybeSingle();
    return _kvRead('ic_queue', data, error, []);
  }
  try { return JSON.parse(fs.readFileSync(IC_QUEUE_PATH, 'utf8')); } catch { return []; }
}
async function writeICQueue(arr) {
  if (supabase) {
    const { error } = await supabase.from('kv_store')
      .upsert({ key: 'ic_queue', value: arr, updated_at: new Date().toISOString() });
    if (error) throw new Error('Supabase write ic_queue: ' + error.message);
    return;
  }
  fs.writeFileSync(IC_QUEUE_PATH, JSON.stringify(arr, null, 2));
}
async function readICPhotos() {
  if (supabase) {
    return _kvMemLeggi('ic_photos');
  }
  try { return JSON.parse(fs.readFileSync(IC_PHOTOS_PATH, 'utf8')); } catch { return {}; }
}
async function writeICPhotos(obj) {
  _kvMemSvuota('ic_photos');
  _fotoPub.ic.ts = 0; _fotoPub.ic.body = null;
  if (supabase) {
    const { error } = await supabase.from('kv_store')
      .upsert({ key: 'ic_photos', value: obj, updated_at: new Date().toISOString() });
    if (error) throw new Error('Supabase write ic_photos: ' + error.message);
    return;
  }
  fs.writeFileSync(IC_PHOTOS_PATH, JSON.stringify(obj, null, 2));
}

// ── Social Post Queue ─────────────────────────────────────────────────────────
const SOCIAL_QUEUE_KEY  = 'social_queue';
const SOCIAL_QUEUE_PATH = path.join(__dirname, '../data/social-queue.json');

async function readSocialQueue() {
  if (supabase) {
    const { data } = await supabase.from('kv_store').select('value').eq('key', SOCIAL_QUEUE_KEY).single();
    return data?.value || [];
  }
  try { return JSON.parse(fs.readFileSync(SOCIAL_QUEUE_PATH, 'utf8')); } catch { return []; }
}
async function writeSocialQueue(arr) {
  if (supabase) {
    await supabase.from('kv_store').upsert({ key: SOCIAL_QUEUE_KEY, value: arr, updated_at: new Date().toISOString() });
    return;
  }
  fs.writeFileSync(SOCIAL_QUEUE_PATH, JSON.stringify(arr, null, 2));
}

// Pubblicazione automatica su Facebook: interruttore salvato in kv_store ('social_auto').
// Default SPENTO. Anche se acceso non pubblica nulla finche' FB_PAGE_ID e FB_PAGE_TOKEN
// non sono configurati su Render. Limite di sicurezza: al massimo SOCIAL_AUTO_MAX_PER_RUN
// post per ogni giro, uno ogni pochi secondi, mai oltre un post per gara.
const SOCIAL_AUTO_KEY = 'social_auto';
const SOCIAL_AUTO_MAX_PER_RUN = 25;
const SOCIAL_AUTO_MAX_PER_DAY = 500; // tetto di sicurezza (non limita i weekend pieni: ogni risultato viene pubblicato)
async function readSocialAuto() {
  if (supabase) {
    const { data } = await supabase.from('kv_store').select('value').eq('key', SOCIAL_AUTO_KEY).maybeSingle();
    return data?.value || { enabled: false };
  }
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '../data/social-auto.json'), 'utf8')); } catch { return { enabled: false }; }
}
async function writeSocialAuto(obj) {
  if (supabase) {
    const { error } = await supabase.from('kv_store').upsert({ key: SOCIAL_AUTO_KEY, value: obj, updated_at: new Date().toISOString() });
    if (error) throw new Error('Supabase write error: ' + error.message);
    return;
  }
  fs.writeFileSync(path.join(__dirname, '../data/social-auto.json'), JSON.stringify(obj, null, 2));
}
const _fbConfigured = () => !!(process.env.FB_PAGE_ID && process.env.FB_PAGE_TOKEN);

async function generateSocialCaption({ nome_gara, winner_label, category, winner_team, date, link }) {
  const ai = getAnthropic();
  if (!ai) return `🏁 ${nome_gara}\n🥇 ${winner_label}${category ? ' — ' + category : ''}\n🔗 ${link}`;
  try {
    const msg = await ai.messages.create({
      model: 'claude-sonnet-5',
      // SDK Anthropic installato (0.26.1) è precedente all'introduzione dei
      // blocchi "thinking" nella risposta — claude-sonnet-5 ragiona SEMPRE
      // in automatico anche senza chiederlo (a differenza dei modelli
      // precedenti), e un SDK così vecchio non sa deserializzare quel tipo
      // di blocco: la chiamata falliva prima ancora di restituire una
      // risposta, silenziosamente (catch a monte), per OGNI generazione AI
      // del sito da quando il model id è stato aggiornato. Disattivarlo
      // esplicitamente (supportato su questo modello) evita il problema
      // senza dover aggiornare l'SDK in produzione.
      thinking: { type: 'disabled' },
      max_tokens: 300,
      messages: [{
        role: 'user',
        content: `Scrivi una caption per Facebook in italiano per questo risultato di ciclismo su strada. Massimo 220 caratteri totali incluso link. Includi emoji sportive, tono entusiasta. Termina con il link. Non inventare dettagli non forniti.

Gara: ${nome_gara}
Vincitore/Vincitrice: ${winner_label}
Categoria: ${category || '—'}
Team: ${winner_team || '—'}
Data: ${date || '—'}
Link: ${link}`
      }]
    });
    // Vedi commento su _buildGaraAiCaption: con claude-sonnet-5 content[0]
    // può essere un blocco "thinking", non il testo.
    const textBlock = msg.content.find(b => b.type === 'text');
    return textBlock ? textBlock.text.trim() : null;
  } catch (e) {
    console.warn('[social] Claude caption error:', e.message);
    return `🏁 ${nome_gara}\n🥇 ${winner_label}${category ? ' (' + category + ')' : ''}\n🔗 ${link}`;
  }
}

// Pubblica il post come LINK alla pagina della gara: Facebook ne ricava da solo la card
// (foto/podio) e chi clicca arriva sul sito. Il link nudo al sito nel testo viene tolto.
async function postGaraLinkToFacebook(post, caption) {
  if (!await _warmGaraFacebookPreview(post.gara_id)) {
    throw new Error('Anteprima gara non pronta per Facebook. Il post resta in coda.');
  }
  const link = `${SITE_URL}/gara/${encodeURIComponent(post.gara_id)}`;
  // 05/12/2026: oltre alla grafica deve rispondere anche la pagina che Facebook legge (stesso indirizzo e stesso
  // user agent): con il database bloccato dava 502 e il post usciva con l'anteprima "italiacyclingstats.com 502"
  // e senza immagine, che Facebook poi non aggiorna piu sui post gia pubblicati
  if (!await _paginaGaraPronta(link)) {
    throw new Error('La pagina della gara non risponde: il post resta in coda.');
  }
  const text = String(caption || '').split('\n').filter(l => l.trim().replace(/\/$/, '') !== SITE_URL).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return postToFacebook(text, null, link);
}
async function _paginaGaraPronta(link) {
  try {
    const r = await fetch(link, {
      headers: { 'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)' },
      redirect: 'follow', signal: AbortSignal.timeout(25000),
    });
    if (!r.ok) return false;
    return /property=["']og:image["']/i.test(await r.text());
  } catch { return false; }
}
async function postToFacebook(caption, photoUrl, linkUrl) {
  const pageId = process.env.FB_PAGE_ID;
  const token  = process.env.FB_PAGE_TOKEN;
  if (!pageId || !token) throw new Error('FB_PAGE_ID o FB_PAGE_TOKEN non configurati su Render');
  const endpoint = photoUrl && !linkUrl
    ? `https://graph.facebook.com/v19.0/${pageId}/photos`
    : `https://graph.facebook.com/v19.0/${pageId}/feed`;
  const body = photoUrl && !linkUrl
    ? { url: photoUrl, caption, access_token: token }
    : { message: caption, ...(linkUrl ? { link: linkUrl } : {}), access_token: token };
  const r = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json();
  if (data.error) throw new Error(`Facebook API: ${data.error.message} (code ${data.error.code})`);
  return data;
}

// Immagine e credit del post: la stessa grafica della condivisione dal sito (foto della gara
// + podio, oppure card risultati se non c'e' foto) e la riga "Foto: fotografo" nel testo.
async function _socialMediaFor(garaId) {
  let credit = null;
  try {
    const { cal } = await _fetchCalAndResultsFor(garaId, {});
    credit = await _photoCreditFor(garaId, cal);
  } catch (e) { console.warn('[social] credit foto non disponibile:', e.message); }
  return { photo_url: _garaOgImageUrl(garaId), credit };
}
const _withCredit = (text, credit) => {
  const s = String(text || '').trim();
  if (!credit || /📷\s*Foto/i.test(s)) return s;
  return `${s}\n\n📷 Foto: ${credit}`;
};

// Post gia' presenti sulla pagina Facebook (anche pubblicati a mano): evita doppioni.
// Una gara conta come gia' condivisa se un post della pagina, uscito entro 10 giorni dalla gara,
// contiene il suo link oppure tutte le parole significative del suo nome.
let _fbFeedCache = { ts: 0, posts: null }, _fbFeedLastError = '';
async function fetchFbPagePosts({ fresh = false } = {}) {
  if (!_fbConfigured()) return null;
  if (!fresh && _fbFeedCache.posts && Date.now() - _fbFeedCache.ts < 5 * 60 * 1000) return _fbFeedCache.posts;
  // 1o tentativo completo (100 post con allegati); se Facebook rifiuta ("troppi dati", timeout) 2o piu' leggero (25 post, senza allegati)
  // Facebook rifiuta a volte campi aggregati (errore "deprecate_post_aggregated_fields_for_attachement"): si scende a richieste via via piu' semplici
  const attempts = [
    { edge: 'published_posts', fields: 'message,link,created_time,permalink_url', limit: 100, pages: 3 },
    { edge: 'published_posts', fields: 'message,created_time,permalink_url', limit: 100, pages: 3 },
    { edge: 'posts', fields: 'message,created_time', limit: 50, pages: 2 },
    { edge: 'feed', fields: 'message,created_time', limit: 50, pages: 2 },
    { edge: 'posts', fields: 'message,link,created_time,attachments%7Btitle,description,url%7D', limit: 100, pages: 3 },
  ];
  for (const a of attempts) {
    try {
      const posts = [];
      let url = `https://graph.facebook.com/v19.0/${process.env.FB_PAGE_ID}/${a.edge}?fields=${a.fields}&limit=${a.limit}&access_token=${encodeURIComponent(process.env.FB_PAGE_TOKEN)}`;
      for (let i = 0; i < a.pages && url; i++) {
        const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
        const j = await r.json();
        if (j.error) throw new Error(`${j.error.message} (code ${j.error.code}${j.error.error_subcode ? '/' + j.error.error_subcode : ''})`);
        for (const x of (j.data || [])) {
          const att = (x.attachments && x.attachments.data && x.attachments.data[0]) || {};
          posts.push({ id: x.id || '', created: x.created_time || '', text: [x.message, x.link, x.permalink_url, att.title, att.description, att.url].filter(Boolean).join(' ') });
        }
        url = j.paging && j.paging.next;
      }
      _fbFeedCache = { ts: Date.now(), posts }; _fbFeedLastError = '';
      return posts;
    } catch (e) {
      _fbFeedLastError = (a.edge + ': ' + String(e.message || e)).slice(0, 260);
      console.warn('[social] lettura post pagina Facebook fallita:', _fbFeedLastError);
    }
  }
  return null;
}
const _fbNorm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const _FB_STOP = new Set(['gran', 'premio', 'trofeo', 'della', 'delle', 'degli', 'dello', 'memorial', 'classifica', 'generale', 'prova', 'tappa', 'prima', 'seconda', 'terza', 'quarta', 'quinta', 'sesta', 'settima', 'ottava', 'giro', 'coppa', 'città', 'citta']);
function fbPostFor(post, fbPosts) {
  if (!fbPosts) return null;
  const gid = String(post.gara_id || '');
  const day = String(post.date || '').slice(0, 10);
  const base = day ? Date.parse(day) : NaN;
  const words = [...new Set(_fbNorm(post.gara_name).split(' ').filter(w => w.length >= 4 && !/^\d+$/.test(w)))];
  const sig = words.filter(w => !_FB_STOP.has(w));
  const need = sig.length ? sig : words;
  for (const f of fbPosts) {
    const raw = f.text || '';
    if (gid && (raw.includes(gid) || raw.includes(encodeURIComponent(gid)))) return f;
    // post gia' pubblicato da noi per un'altra categoria dello stesso evento (riconosciuto dal suo id): non conta per questa
    const _ownGid = fbPosts._own && f.id ? fbPosts._own.get(String(f.id)) : null;
    if (_ownGid && gid && _ownGid !== gid) {
      const cOf = s => (String(s).match(/_([A-Z0-9]+_[MF])$/) || [])[1] || '';
      if (cOf(_ownGid) && cOf(gid) && cOf(_ownGid) !== cOf(gid)) continue;
    }
    // un post nostro che porta al link di un'ALTRA categoria dello stesso evento (es. Allievi vs Esordienti) non vale come post di questa:
    // senza questo controllo, pubblicata una categoria, le altre con lo stesso nome risultavano "gia' presenti" e non uscivano mai
    const _lm = raw.match(/italiacyclingstats\.com\/gara\/([^\s?#]+)/);
    if (_lm && gid) {
      let other = _lm[1]; try { other = decodeURIComponent(other); } catch (_) {}
      const catOf = s => (String(s).match(/_([A-Z0-9]+_[MF])$/) || [])[1] || '';
      if (catOf(other) && catOf(gid) && catOf(other) !== catOf(gid)) continue;
    }
    if (!need.length) continue;
    if (!isNaN(base)) {
      const c = Date.parse(f.created);
      if (!isNaN(c) && (c < base - 86400000 || c > base + 10 * 86400000)) continue;
    }
    const n = ' ' + _fbNorm(raw) + ' ';
    if (need.every(w => n.includes(' ' + w))) return f;
  }
  return null;
}

// Se la pubblicazione automatica e' accesa (e Facebook configurato) pubblica i post in attesa piu' recenti.
let _socialAutoRunning = false;
// Registra l'esito dell'ultimo giro (anche i motivi per cui NON si pubblica) e lo mostra nel pannello Coda Social
async function publishPendingSocialAuto(opts = {}) {
  let res;
  try { res = await _publishPendingSocialAutoInner(opts); }
  catch (e) { res = { error: String(e.message || e).slice(0, 200) }; }
  try { await _kvSet('social_auto_last', { at: new Date().toISOString(), force: !!opts.force, ...res }); } catch (_) {}
  return res;
}
async function _publishPendingSocialAutoInner({ force = false } = {}) {
  if (_socialAutoRunning) return { skipped: 'in corso' };
  const cfg = await readSocialAuto();
  if (!cfg.enabled && !force) return { skipped: 'spento' };
  if (!_fbConfigured()) return { skipped: 'facebook non configurato' };
  _socialAutoRunning = true;
  try {
    const queue = await readSocialQueue();
    const alreadyPosted = new Set(queue.filter(p => p.status === 'posted').map(p => p.gara_id));
    const fbPosts = await fetchFbPagePosts({ fresh: true });
    if (fbPosts) fbPosts._own = new Map(queue.filter(q => q.fb_post_id).map(q => [String(q.fb_post_id), q.gara_id]));
    if (!fbPosts) return { skipped: 'non riesco a leggere i post della pagina Facebook: per evitare doppioni non pubblico', fb_error: _fbFeedLastError };
    for (let i = 0; i < queue.length; i++) {
      const q = queue[i];
      if (q.status !== 'pending') continue;
      const hit = fbPostFor(q, fbPosts);
      if (hit) { queue[i] = { ...q, status: 'posted', fb_existing: true, posted_at: hit.created || new Date().toISOString() }; alreadyPosted.add(q.gara_id); }
    }
    await writeSocialQueue(queue);
    // solo post recenti (oggi/ieri): niente arretrato quando si accende l'interruttore
    const cutoff = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
    const cutoffChamp = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
    const todayStr = new Date().toISOString().slice(0, 10);
    const postedToday = queue.filter(p => p.auto && p.status === 'posted' && String(p.posted_at || '').slice(0, 10) === todayStr).length;
    const room = force ? SOCIAL_AUTO_MAX_PER_RUN : Math.max(0, Math.min(SOCIAL_AUTO_MAX_PER_RUN, SOCIAL_AUTO_MAX_PER_DAY - postedToday));
    const todo = queue.filter(p => p.status === 'pending' && !alreadyPosted.has(p.gara_id) && String(p.date || '').slice(0, 10) >= (p.championship ? cutoffChamp : cutoff)).slice(0, room);
    let posted = 0;
    for (const post of todo) {
      const idx = queue.findIndex(p => p.id === post.id);
      try {
        const fb = await postGaraLinkToFacebook(post, String(post.caption || '').trim());
        queue[idx] = { ...post, status: 'posted', auto: true, error: null, fb_post_id: fb.id || fb.post_id || null, posted_at: new Date().toISOString() };
        alreadyPosted.add(post.gara_id); posted++;
      } catch (e) {
        queue[idx] = { ...post, error: String(e.message || e).slice(0, 300), last_try_at: new Date().toISOString() };
        console.warn('[social] pubblicazione automatica fallita:', post.gara_id, e.message);
      }
      await writeSocialQueue(queue);
      await new Promise(r => setTimeout(r, 4000));
    }
    if (posted) console.log(`[social] pubblicati automaticamente ${posted} post su Facebook`);
    return { posted };
  } finally { _socialAutoRunning = false; }
}

// ── Video e dirette collegati a una gara: pubblicati subito sulla Pagina Facebook ─────────────────────
// Si attiva da solo quando un video/diretta viene salvato su una gara (writeVideos) e ogni 30 minuti come ripresa.
// Interruttore: kv "social_video_auto" (acceso di default). Registro anti-doppioni: kv "social_video_log".
// Alla prima esecuzione tutti i video gia' presenti vengono segnati come "gia' visti" (nessuna pubblicazione arretrata).
const SOCIAL_VIDEO_AUTO_KEY = 'social_video_auto', SOCIAL_VIDEO_LOG_KEY = 'social_video_log';
async function _kvGet(key) {
  if (!supabase) return null;
  const { data } = await supabase.from('kv_store').select('value').eq('key', key).maybeSingle();
  return data ? data.value : null;
}
async function _kvSet(key, value) {
  if (!supabase) return;
  const { error } = await supabase.from('kv_store').upsert({ key, value, updated_at: new Date().toISOString() });
  if (error) throw new Error('Supabase write error: ' + error.message);
}
const _videoKey = u => { const m = String(u || '').match(/(?:v=|youtu\.be\/|\/videos\/|\/live\/)([\w-]{6,})/); return (m ? m[1] : String(u || '')).slice(0, 80); };
// Sezioni "speciali" della pagina Media: non sono gare, il post parla del video e rimanda alla sezione
const _VIDEO_SECTIONS = {
  '__PROGRAMMI_TV__': { label: 'Programma TV', emoji: '📺', page: 'programmi-tv' },
  '__PRESENTAZIONI__': { label: 'Presentazione di squadra', emoji: '🎽', page: 'presentazioni' },
  '__ALTRO__': { label: 'Video', emoji: '🎥', page: 'altro' },
};
const _decodeEntities = s => { let o = String(s || ''), prev; for (let i = 0; i < 3 && o !== prev; i++) { prev = o; o = _decodeEntitiesOnce(o); } return o; };
const _decodeEntitiesOnce = s => String(s || '').replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(+d))
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, ' ').trim();
async function _videoCaptionAI({ kind, nome, categoria, luogo, title, channel, description }) {
  const ai = getAnthropic();
  if (!ai) return null;
  try {
    const msg = await ai.messages.create({
      model: 'claude-sonnet-5', thinking: { type: 'disabled' }, max_tokens: 220,
      messages: [{ role: 'user', content: `Scrivi il testo di un post Facebook in italiano per presentare un contenuto video ai follower di una pagina di ciclismo giovanile e dilettantistico italiano.
Regole: massimo 2-3 righe brevi (non oltre 260 caratteri), tono vivace, 1 o 2 emoji adatte al contenuto, nessun hashtag, nessun link, nessuna virgoletta attorno al testo. Parla di CIO' CHE SI GUARDA nel video, usando SOLO i dati qui sotto: non inventare nomi, risultati, vincitori o dettagli che non compaiono. Se e' una diretta dillo chiaramente (se c'e' l'orario, citalo); se e' un video di una gara gia' disputata o di altro tipo (festa, presentazione, intervista, programma) non dire che e' in diretta e non scrivere "rivedi la gara" se non e' una gara.

Tipo di contenuto: ${kind}
Gara: ${nome || '— (non e\' una gara)'}
Categoria: ${categoria || '—'}
Luogo: ${luogo || '—'}
Titolo del video: ${title || '—'}
Canale: ${channel || '—'}
Descrizione: ${String(description || '').slice(0, 400) || '—'}` }],
    });
    const tb = msg.content.find(b => b.type === 'text');
    let out = tb ? tb.text.trim() : '';
    out = out.replace(/https?:\/\/\S+/g, '').replace(/#\w+/g, '').replace(/^["“«]|["”»]$/g, '').replace(/[ \t]+\n/g, '\n').trim();
    return out && out.length >= 10 && out.length <= 420 ? out : null;
  } catch (e) { console.warn('[social-video] testo AI non disponibile:', e.message); return null; }
}
const _ytIdOf = u => { const s = String(u || ''); if (!/(?:youtube\.com|youtu\.be)/i.test(s)) return null; const m = s.match(/[?&]v=([\w-]{6,20})/) || s.match(/youtu\.be\/([\w-]{6,20})/) || s.match(/youtube\.com\/(?:shorts|embed|live)\/([\w-]{6,20})/); return m ? m[1] : null; };
// Dove porta il post: sempre il NOSTRO sito, con il lettore incorporato (mai youtube.com)
function _watchUrlFor(gid, v, section) {
  const id = _ytIdOf(v && v.url);
  if (id) return `${SITE_URL}/media/${v.is_live ? 'live' : 'video'}/${id}`;
  return section ? `${SITE_URL}/media/${section.page}` : `${SITE_URL}/gara/${encodeURIComponent(gid)}`;   // video non YouTube (es. Facebook): pagina della gara/sezione, dove si vede incorporato
}
const _thumbCache = new Map();
async function _ytThumb(id) {
  if (_thumbCache.has(id)) return _thumbCache.get(id);
  let url = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  try { const r = await fetch(`https://i.ytimg.com/vi/${id}/maxresdefault.jpg`, { method: 'HEAD', signal: AbortSignal.timeout(5000) }); if (r.ok) url = `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`; } catch (_) {}
  _thumbCache.set(id, url); return url;
}
// meta tag (titolo, descrizione, miniatura) per /media/live/:id e /media/video/:id: servono all'anteprima di Facebook e a Google
async function _videoHeadMeta(kind, id) {
  const videos = await readVideos();
  let hit = null, gid = null;
  for (const [g, arr] of Object.entries(videos || {})) {
    if (!Array.isArray(arr)) continue;
    for (const v of arr) { if (v && _ytIdOf(v.url) === id && (!hit || !!v.is_live === (kind === 'live'))) { hit = v; gid = g; } }
  }
  if (!hit) return null;
  const title = _decodeEntities(hit.title) || 'Video';
  const section = _VIDEO_SECTIONS[gid] || null;
  let nome = '';
  if (!section && gid && !gid.startsWith('__') && !gid.startsWith('CIC_')) { const cal = _findCalEntryForNativeGaraId((await readDataJsonFromGH('calendar.json').catch(() => null)) || [], gid); nome = cal && cal.nome || ''; }
  const live = !!hit.is_live;
  const desc = [live ? 'Diretta' : (section ? section.label : 'Video'), hit.channel, nome].filter(Boolean).join(' · ') + ' — guardalo su Italia Cycling Stats.';
  const canonical = `${SITE_URL}/media/${kind}/${id}`, thumb = await _ytThumb(id);
  const up = new Date(hit.published_at || '');
  // pagina del video = "pagina di visualizzazione": il video e' il contenuto principale, con i suoi dati strutturati (Search Console: "il video non si trova su una pagina di visualizzazione")
  const jsonld = [{ '@context': 'https://schema.org', '@type': 'VideoObject', name: title.slice(0, 110), description: desc.slice(0, 300),
    thumbnailUrl: [thumb, `https://i.ytimg.com/vi/${id}/hqdefault.jpg`], uploadDate: (isNaN(up) ? new Date() : up).toISOString(),
    embedUrl: `https://www.youtube.com/embed/${id}`, contentUrl: `https://www.youtube.com/watch?v=${id}`, url: canonical }];
  return { title: `${live ? '🔴 ' : ''}${title} | ICS`, desc, canonical, ogImage: thumb, jsonld,
    noscript: `<h1>${_ogHtmlEsc(title)}</h1><p>${_ogHtmlEsc(desc)}</p><iframe src="https://www.youtube.com/embed/${id}" title="${_ogHtmlEsc(title)}" width="560" height="315"></iframe>` };
}
// sitemap dedicata ai video: una voce per ogni pagina di visualizzazione /media/video/<id>
app.get('/sitemap-video.xml', async (req, res) => {
  try {
    const X = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const videos = await readVideos(), seen = new Set(); let out = '';
    for (const arr of Object.values(videos || {})) {
      if (!Array.isArray(arr)) continue;
      for (const v of arr) {
        const y = v && _ytIdOf(v.url); if (!y || seen.has(y) || v.is_live) continue; seen.add(y);
        const t = _decodeEntities(v.title) || 'Video';
        out += `  <url><loc>${SITE_URL}/media/video/${y}</loc><video:video><video:thumbnail_loc>https://i.ytimg.com/vi/${y}/hqdefault.jpg</video:thumbnail_loc><video:title>${X(t.slice(0, 100))}</video:title><video:description>${X(String(v.description || `${t} — Italia Cycling Stats`).slice(0, 300))}</video:description><video:player_loc>https://www.youtube.com/embed/${y}</video:player_loc>${/^\d{4}-\d{2}-\d{2}/.test(v.published_at || '') ? `<video:publication_date>${String(v.published_at).slice(0, 10)}</video:publication_date>` : ''}</video:video></url>\n`;
      }
    }
    res.setHeader('Content-Type', 'application/xml; charset=utf-8'); res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">\n${out}</urlset>`);
  } catch (e) { res.status(500).send('<!-- sitemap error -->'); }
});
let _videoPostRunning = false, _videoPostAgain = null, _nextLiveDue = null;
async function publishNewVideosToFacebook(videos) {
  if (!supabase || !_fbConfigured()) return { skipped: 'facebook non configurato' };
  if (_videoPostRunning) { _videoPostAgain = videos; return { skipped: 'in corso' }; }
  _videoPostRunning = true;
  try {
    const cfg = (await _kvGet(SOCIAL_VIDEO_AUTO_KEY)) || { enabled: true };
    let log = await _kvGet(SOCIAL_VIDEO_LOG_KEY);
    const all = [];
    for (const [gid, arr] of Object.entries(videos || {})) {
      if (!Array.isArray(arr) || gid.includes('::')) continue;     // tappe ancora senza gara reale: si pubblicano quando vengono associate
      for (const v of arr) if (v && v.url) all.push({ gid, v, key: `${gid}|${_videoKey(v.url)}` });
    }
    if (!log) {                                                   // prima volta: tutto quello che c'e' gia' e' "visto"
      log = { seen: all.map(x => x.key), posted: [] };
      await _kvSet(SOCIAL_VIDEO_LOG_KEY, log);
      return { baseline: all.length };
    }
    if (!cfg.enabled) return { skipped: 'spento' };
    const seen = new Set(log.seen || []);
    const today = Date.now();
    const calendar = (await readDataJsonFromGH('calendar.json').catch(() => null)) || [];
    let posted = 0;
    let nextDue = null;                       // prossimo momento in cui una diretta programmata va pubblicata
    for (const x of all) {
      if (seen.has(x.key)) continue;
      if (x.gid.startsWith('CIC_')) { seen.add(x.key); continue; }   // gara storica: niente post
      const sched = x.v.is_live && x.v.scheduled_start ? Date.parse(x.v.scheduled_start) : NaN;
      let startNote = '';
      if (!isNaN(sched)) {
        // diretta con orario: si pubblica 5 minuti prima dell'inizio (o subito, se e' gia' iniziata da meno di 6 ore)
        const due = sched - 5 * 60000;
        if (today < due) {
          if (due - today < 48 * 3600000) nextDue = nextDue == null ? due : Math.min(nextDue, due);
          continue;                           // non ancora: si riprova al prossimo controllo (ogni minuto vicino all'orario)
        }
        if (today > sched + 6 * 3600000) { seen.add(x.key); continue; }   // diretta finita da un pezzo
        const mins = Math.round((sched - today) / 60000);
        startNote = mins > 1 ? `tra ${mins} minuti (ore ${new Date(sched).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' })})` : 'IN CORSO';
      } else {
        // senza orario (o video normale): solo gare vicine nel tempo (da 3 giorni fa a domani); un video su una gara vecchia non va sulla Pagina
        const d = (x.gid.match(/(\d{4}-\d{2}-\d{2})/) || [])[1] || String(x.v.published_at || '').slice(0, 10);
        const ms = d ? Date.parse(d) : NaN;
        if (isNaN(ms) || ms < today - 7 * 86400000 || ms > today + 2 * 86400000) { seen.add(x.key); continue; }
      }
      if (posted >= 5) break;
      const section = _VIDEO_SECTIONS[x.gid] || (x.gid.startsWith('__') ? { label: 'Video', emoji: '🎥', page: 'video' } : null);
      const cal = section ? null : _findCalEntryForNativeGaraId(calendar, x.gid);
      const nome = section ? '' : (cal?.nome || x.gid.replace(/_\d{4}-\d{2}-\d{2}.*$/, '').replace(/_/g, ' '));
      const luogo = cal?.luogo || cal?.regione || '';
      const live = !!x.v.is_live;
      const title = _decodeEntities(x.v.title);
      const siteLink = section ? `${SITE_URL}/media/${section.page}` : `${SITE_URL}/gara/${encodeURIComponent(x.gid)}`;
      const kind = live ? (startNote === 'IN CORSO' ? 'DIRETTA IN CORSO' : startNote ? `DIRETTA ${startNote}` : 'DIRETTA') : (section ? section.label.toUpperCase() : 'VIDEO (gara gia\' disputata)');
      // testo: scritto dall'AI su cio' che si guarda (titolo del video, gara, canale), con ripiego sul titolo
      let body = await _videoCaptionAI({ kind, nome, categoria: cal?.categoria || '', luogo, title, channel: x.v.channel, description: _decodeEntities(x.v.description) });
      if (!body) {
        body = live
          ? `🔴 DIRETTA${startNote ? ' ' + startNote : ''} — ${nome || title}${[cal?.categoria, luogo].filter(Boolean).length ? '\n' + [cal?.categoria, luogo].filter(Boolean).join(' · ') : ''}`
          : `${section ? section.emoji : '🎥'} ${title}${nome ? '\n' + nome + (cal?.categoria ? ' · ' + cal.categoria : '') : ''}`;
      }
      const lines = [
        body,
        '',
        x.v.channel ? `📺 ${x.v.channel}` : '',
        section ? `Altri video su Italia Cycling Stats: ${siteLink}` : `Risultati e classifiche su Italia Cycling Stats: ${siteLink}`,
      ].filter((l, i, a) => l !== '' || (a[i - 1] !== '' && i < a.length - 1));
      try {
        const fb = await postToFacebook(lines.join('\n'), null, _watchUrlFor(x.gid, x.v, section));
        seen.add(x.key); posted++;
        (log.posted = log.posted || []).push({ gara_id: x.gid, url: x.v.url, watch: _watchUrlFor(x.gid, x.v, section), live, fb_id: fb.id || fb.post_id || null, at: new Date().toISOString() });
        if (log.posted.length > 300) log.posted = log.posted.slice(-300);
        console.log(`[social-video] pubblicato su Facebook: ${live ? 'diretta' : 'video'} ${nome}`);
      } catch (e) {
        console.warn('[social-video] pubblicazione fallita:', x.gid, e.message);   // non si segna come visto: ritenta al giro dopo
        (log.errors = log.errors || []).push({ gara_id: x.gid, url: x.v.url, error: String(e.message).slice(0, 200), at: new Date().toISOString() });
        log.errors = log.errors.slice(-30);
      }
      await new Promise(r => setTimeout(r, 3000));
    }
    log.seen = [...seen].slice(-4000);
    await _kvSet(SOCIAL_VIDEO_LOG_KEY, log);
    _nextLiveDue = nextDue;
    return { posted };
  } finally {
    _videoPostRunning = false;
    if (_videoPostAgain) { const v = _videoPostAgain; _videoPostAgain = null; setImmediate(() => publishNewVideosToFacebook(v).catch(() => {})); }
  }
}
app.get('/api/admin/social/video-auto', requireAdmin, async (req, res) => {
  try {
    const cfg = (await _kvGet(SOCIAL_VIDEO_AUTO_KEY)) || { enabled: true };
    const log = (await _kvGet(SOCIAL_VIDEO_LOG_KEY)) || {};
    res.json({ enabled: cfg.enabled !== false, fb_configured: _fbConfigured(), posted: (log.posted || []).slice(-8).reverse(), errors: (log.errors || []).slice(-3).reverse() });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/social/video-auto', requireAdmin, async (req, res) => {
  try {
    const enabled = !!(req.body && req.body.enabled);
    if (enabled && !_fbConfigured()) return res.status(400).json({ error: 'Facebook non configurato' });
    await _kvSet(SOCIAL_VIDEO_AUTO_KEY, { enabled, updated_at: new Date().toISOString() });
    res.json({ ok: true, enabled });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Chiede a Facebook di rileggere l'anteprima (foto/podio) delle pagine gara dei post recenti: quando una foto
// arriva dopo la pubblicazione, l'anteprima del post si aggiorna da sola senza ripubblicare.
// Ogni gara viene riletta al massimo ogni 3 ore, per 4 giorni dopo la pubblicazione.
let _fbRescrapeAt = {};
async function rescrapeRecentFbPosts() {
  if (!_fbConfigured()) return;
  try {
    const queue = await readSocialQueue();
    const since = Date.now() - 4 * 86400000;
    const recent = queue.filter(p => p.status === 'posted' && !p.fb_existing && Date.parse(p.posted_at || '') >= since).slice(-40);
    for (const p of recent) {
      if ((_fbRescrapeAt[p.gara_id] || 0) > Date.now() - 3 * 3600000) continue;
      const url = `${SITE_URL}/gara/${encodeURIComponent(p.gara_id)}`;
      try {
        if (!await _warmGaraFacebookPreview(p.gara_id)) continue;
        _fbRescrapeAt[p.gara_id] = Date.now();
        await fetch(`https://graph.facebook.com/v19.0/?id=${encodeURIComponent(url)}&scrape=true&access_token=${encodeURIComponent(process.env.FB_PAGE_TOKEN)}`, { method: 'POST', signal: AbortSignal.timeout(20000) });
      } catch (e) { console.warn('[social] rescrape fallito:', p.gara_id, e.message); }
      await new Promise(r => setTimeout(r, 1500));
    }
  } catch (e) { console.warn('[social] rescrape error:', e.message); }
}

// Genera e accoda un post per ogni gara con risultato di oggi/ieri ancora non in coda.
async function queueSocialPostsForToday() {
  try {
    // dati aggiornati dallo scraper (GitHub Pages), NON il file locale del server: quello resta fermo al momento dell'ultimo deploy
    const results = (await readDataJsonFromGH('results_raw.json', { fresh: true })) || readDataJson('results_raw.json') || [];
    const today     = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const winners = {};
    for (const r of results) {
      const d = (r.data_gara || r.data || r.date || '').slice(0, 10);
      if (d !== today && d !== yesterday) continue;
      if (Number(r.posizione) !== 1 || !r.gara_id) continue;
      if (!winners[r.gara_id]) winners[r.gara_id] = r;
    }
    // Campionati Mondiali/Europei (inseriti a mano o importati da PCS, non passano dallo scraper FCI): si accodano se
    // negli ultimi 10 giorni e con almeno un italiano nei primi 10 (team ITALIA), uno per categoria/prova.
    const champGara = new Set();
    try {
      const manual = await queries.getAllManualResults();
      const cutoffM = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
      const byG = new Map();
      for (const r of manual || []) {
        const d = String(r.data || '').slice(0, 10);
        if (!d || d < cutoffM || d > today || !/campionat\w*\s+(del\s+mondo|europe)/i.test(r.nome_gara || '')) continue;
        if (!byG.has(r.gara_id)) byG.set(r.gara_id, []);
        byG.get(r.gara_id).push(r);
      }
      for (const [gid, rows] of byG) {
        if (!rows.some(r => r.posizione <= 10 && /^ITALIA$/i.test(String(r.team || '').trim()))) continue;
        const w = rows.find(r => r.posizione === 1);
        if (!w || winners[gid]) continue;
        winners[gid] = { ...w, data_gara: String(w.data).slice(0, 10) };
        champGara.add(gid);
      }
    } catch (e) { console.warn('[social] campionati manuali non letti:', e.message); }
    // Risultati inseriti a mano da un ADMIN (gara non ancora/mai nello scraper FCI), di oggi o ieri. Quelli inseriti da utenti
    // normali (foto ordine d'arrivo, genitori, media) non si pubblicano da soli: non sono verificati.
    try {
      const { data: admins } = await supabase.from('users').select('id').eq('role', 'admin');
      const adminIds = new Set((admins || []).map(a => a.id));
      const manual2 = await queries.getAllManualResults();
      for (const r of manual2 || []) {
        const d = String(r.data || '').slice(0, 10);
        if ((d !== today && d !== yesterday) || Number(r.posizione) !== 1 || !r.gara_id || !adminIds.has(r.edited_by)) continue;
        if (!winners[r.gara_id]) winners[r.gara_id] = { ...r, data_gara: d };
      }
    } catch (e) { console.warn('[social] gare manuali admin non lette:', e.message); }
    // ciclocross (05/12/2026): anche i vincitori del ciclocross di oggi e ieri, una voce per gara e categoria
    try {
      const cx = await _cxDati({ fresh: true });
      for (const r of (cx?.rows || [])) {
        const d = String(r.data || '').slice(0, 10);
        if ((d !== today && d !== yesterday) || Number(r.posizione) !== 1 || !r.gara_id) continue;
        if (!winners[r.gara_id]) winners[r.gara_id] = { ...r, data_gara: d };
      }
    } catch (e) { console.warn('[social] ciclocross non letto:', e.message); }
    const garaIds = Object.keys(winners);
    if (!garaIds.length) return;
    const queue = await readSocialQueue();
    const existing = new Set(queue.map(p => p.gara_id));
    const xpix = await readXpixPhotos();
    const ic   = await readICPhotos();
    const fbPosts = await fetchFbPagePosts();
    if (fbPosts) fbPosts._own = new Map(queue.filter(q => q.fb_post_id).map(q => [String(q.fb_post_id), q.gara_id]));
    for (const garaId of garaIds) {
      if (existing.has(garaId)) continue;
      const r = winners[garaId];
      const hit = fbPostFor({ gara_id: garaId, gara_name: r.nome_gara || garaId, date: (r.data_gara || r.data || r.date || '').slice(0, 10) }, fbPosts);
      if (hit) {
        // gia' sulla pagina: la segno come pubblicata, senza spendere una generazione AI
        queue.push({ id: `${garaId}_${Date.now()}`, created_at: new Date().toISOString(), gara_id: garaId, gara_name: r.nome_gara || garaId, winner: `${r.cognome || ''} ${r.nome || ''}`.trim(), category: r.categoria || '', winner_team: r.team || '', date: (r.data_gara || r.data || r.date || '').slice(0, 10), caption: '', photo_url: null, link: null, status: 'posted', fb_existing: true, fb_post_id: null, posted_at: hit.created || new Date().toISOString() });
        continue;
      }
      const nome_gara    = r.nome_gara || garaId;
      const winner_label = `${r.cognome || ''} ${r.nome || ''}`.trim();
      const category     = r.categoria || r.category || '';
      const winner_team  = r.team || '';
      const date         = (r.data_gara || r.data || r.date || '').slice(0, 10);
      const link         = `https://italiacyclingstats.com/#/gara/${encodeURIComponent(garaId)}`;
      const media        = await _socialMediaFor(garaId);
      const photoUrl     = media.photo_url;
      // testo completo generato dall'AI (titolo, racconto, podio, hashtag); se non riesce, la caption breve
      let caption = null;
      try { caption = await _generateAndStoreGaraNarrative(garaId, { fresh: true }); } catch (e) { console.warn('[social] racconto AI non disponibile:', e.message); }
      if (!caption) caption = await generateSocialCaption({ nome_gara, winner_label, category, winner_team, date, link });
      caption = _withCredit(caption, media.credit);
      queue.push({ id: `${garaId}_${Date.now()}`, created_at: new Date().toISOString(), gara_id: garaId, gara_name: nome_gara, winner: winner_label, category, winner_team, date, caption, photo_url: photoUrl, link, status: 'pending', fb_post_id: null, ...(champGara.has(garaId) ? { championship: true } : {}) });
    }
    await writeSocialQueue(queue);
    await publishPendingSocialAuto().catch(e => console.warn('[social] auto-publish error:', e.message));
    console.log(`[social] ${garaIds.length} gare controllate, ${garaIds.filter(g => !existing.has(g)).length} nuovi post in coda`);
  } catch (e) { console.warn('[social] queueSocialPostsForToday error:', e.message); }
}

app.get('/api/admin/ic/queue', requireAdmin, async (req, res) => {
  try { res.json({ queue: await readICQueue() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Gestione foto esterne GIÀ pubblicate (xpix + ciclismo.info) ────────────────
// Sposta/estende/rimuove una foto da una gara all'altra, anche cross ES1/ES2.
const _photoStore = {
  xpix: { read: () => readXpixPhotos(), write: (o) => writeXpixPhotos(o) },
  ic:   { read: () => readICPhotos(),   write: (o) => writeICPhotos(o) },
};
function _resolveStore(source) { return _photoStore[source] || _photoStore.xpix; }

// COPIA/ESTENDE: copia l'entry foto da from_gara_id verso uno o più to_gara_ids
// PROMUOVE una foto a principale: porta l'URL in cima all'array photos[] e su .url
app.post('/api/admin/photos/promote', requireAdmin, async (req, res) => {
  try {
    const { source, gara_id, photo_url } = req.body;
    if (!gara_id || !photo_url) return res.status(400).json({ error: 'gara_id e photo_url obbligatori' });
    const store = _resolveStore(source);
    const photos = await store.read();
    const entry = photos[gara_id];
    if (!entry) return res.status(404).json({ error: `Nessuna foto per ${gara_id}` });
    const arr = Array.isArray(entry.photos) ? [...entry.photos] : (entry.url ? [entry.url] : []);
    const i = arr.indexOf(photo_url);
    if (i > 0) { arr.splice(i, 1); arr.unshift(photo_url); }
    else if (i === -1) { arr.unshift(photo_url); }
    entry.photos = arr;
    entry.url = photo_url; // la principale è quella mostrata come hero
    await store.write(photos);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/photos/extend', requireAdmin, async (req, res) => {
  try {
    const { source, from_gara_id, to_gara_ids } = req.body;
    const store = _resolveStore(source);
    const photos = await store.read();
    const src = photos[from_gara_id];
    if (!src) return res.status(404).json({ error: `Nessuna foto per ${from_gara_id}` });
    const targets = Array.isArray(to_gara_ids) ? to_gara_ids : [to_gara_ids];
    let n = 0;
    for (const gid of targets) {
      if (!gid || gid === from_gara_id) continue;
      photos[gid] = { ...src, gara_id: gid };
      n++;
    }
    await store.write(photos);
    res.json({ ok: true, copied: n });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// SPOSTA: copia su to_gara_id e rimuove from_gara_id.
// Cerca la sorgente con fallback ES1↔ES2 e, se non specificata, in entrambe le sorgenti.
app.post('/api/admin/photos/move', requireAdmin, async (req, res) => {
  try {
    let { source, from_gara_id, to_gara_id } = req.body;
    if (!to_gara_id) return res.status(400).json({ error: 'to_gara_id obbligatorio' });

    // Candidati chiave origine (compresa la versione ES alternata)
    const altEs = from_gara_id.replace(/_ES([12])_([MF])$/, (_,n,g)=>`_ES${n==='1'?'2':'1'}_${g}`);
    const keyCands = [from_gara_id, altEs];
    // Sorgenti da provare: quella indicata, poi l'altra come fallback
    const srcOrder = source === 'ic' ? ['ic','xpix'] : ['xpix','ic'];

    let foundStore = null, foundKey = null, foundPhotos = null;
    for (const s of srcOrder) {
      const store = _resolveStore(s);
      const photos = await store.read();
      const k = keyCands.find(kk => photos[kk]);
      if (k) { foundStore = store; foundKey = k; foundPhotos = photos; source = s; break; }
    }
    if (!foundStore) return res.status(404).json({ error: `Foto non trovata (cercata in xpix e ic per ${from_gara_id})` });

    foundPhotos[to_gara_id] = { ...foundPhotos[foundKey], gara_id: to_gara_id };
    if (to_gara_id !== foundKey) delete foundPhotos[foundKey];
    await foundStore.write(foundPhotos);
    res.json({ ok: true, source, moved_from: foundKey, to: to_gara_id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DIAGNOSI: cerca una foto per frammento di gara_id in tutte le sorgenti
app.get('/api/admin/photos/find', requireAdmin, async (req, res) => {
  try {
    const q = (req.query.q || '').toUpperCase();
    const out = {};
    for (const s of ['xpix','ic']) {
      const photos = await _resolveStore(s).read();
      out[s] = Object.keys(photos).filter(k => k.toUpperCase().includes(q));
    }
    res.json(out);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// RIMUOVE una foto esterna da una gara
app.delete('/api/admin/photos/:source/:gara_id', requireAdmin, async (req, res) => {
  try {
    const store = _resolveStore(req.params.source);
    const photos = await store.read();
    delete photos[req.params.gara_id];
    await store.write(photos);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

async function doICSync(maxNew = 60) {
  let queue       = await readICQueue();
  const nowMs     = Date.now();
  // Le foto su ciclismo.info arrivano anche dopo giorni: una gara trovata "senza foto" si ricontrolla ogni ~20 ore finche'
  // ha meno di 21 giorni (max 10 tentativi). Prima restava "senza foto" per sempre e le foto uscite dopo non si vedevano mai.
  const _raceTs   = u => { const m = String(u).match(/_(\d{4})_(\d{2})_(\d{2})_/); return m ? Date.parse(`${m[1]}-${m[2]}-${m[3]}`) : NaN; };
  const _recheck  = q => q.status === 'no_photo' && (nowMs - _raceTs(q.gara_url)) < 21 * 86400000
    && (!q.checked_at || nowMs - Date.parse(q.checked_at) > 20 * 3600000) && (q.tries || 1) < 10;
  // knownUrls = già in coda (pending/approved/dismissed) OPPURE già controllate senza foto (e non da ricontrollare)
  const knownUrls = new Set(queue.filter(q => !_recheck(q)).map(q => q.gara_url));
  const { results, checkedNoPhoto } = await fetchItaliaciclismoCandidates(knownUrls, Math.max(maxNew, 100));
  const foundUrls = new Set(results.map(r => r.gara_url));
  queue = queue.filter(q => !(q.status === 'no_photo' && foundUrls.has(q.gara_url)));   // ora ha foto: via il vecchio "senza foto"
  let added = 0;
  for (const c of results) {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    queue.push({
      id,
      gara_url:  c.gara_url,
      categoria: c.categoria,
      date:      c.date,
      name:      c.name,
      photos:    c.photos,
      photo_url: c.photo_url,
      status:            'pending',
      suggested_gara_id: null,
      added_at:          new Date().toISOString(),
    });
    added++;
  }
  // Marca le gare senza foto così non vengono riprovate ogni volta (slot liberi per le altre)
  for (const url of (checkedNoPhoto || [])) {
    const old = queue.find(q => q.status === 'no_photo' && q.gara_url === url);
    if (old) { old.checked_at = new Date().toISOString(); old.tries = (old.tries || 1) + 1; }
    else queue.push({ id: 'np_' + Math.random().toString(36).slice(2, 9), gara_url: url, status: 'no_photo', checked_at: new Date().toISOString(), tries: 1 });
  }
  // Conserva non-pending (approved/dismissed/no_photo) + max 200 pending recenti
  const nonPending = queue.filter(q => q.status !== 'pending');
  const pending    = queue.filter(q => q.status === 'pending')
    .sort((a, b) => (b.added_at || '').localeCompare(a.added_at || ''))
    .slice(0, 200);
  const trimmed = [...nonPending, ...pending];
  await writeICQueue(trimmed);
  return { added, total: pending.length };
}

app.post('/api/admin/ic/sync', requireAdmin, async (req, res) => {
  try {
    const r = await doICSync(60);
    res.json({ ok: true, ...r });
  } catch (e) {
    console.error('[ic-sync]', e.message);
    res.status(500).json({ error: e.message });
  }
});

async function autoICSync() {
  try {
    const r = await doICSync(60);
    if (r.added) {
      console.log(`[ic-auto] ${r.added} nuove foto gara aggiunte alla coda`);
      await notifyAdminsReview('ic', r.added, r.total);
    }
  } catch (e) { console.warn('[ic-auto] Errore:', e.message); }
}

app.post('/api/admin/ic/queue/:id/approve', requireAdmin, async (req, res) => {
  try {
    const { gara_id, selected_photo_url, atleta_ids } = req.body;
    if (!gara_id) return res.status(400).json({ error: 'gara_id obbligatorio' });
    const tagCsv = String(atleta_ids || '').split(',').map(s => s.trim()).filter(Boolean).join(',');
    const queue = await readICQueue();
    const i = queue.findIndex(q => q.id === req.params.id);
    if (i === -1) return res.status(404).json({ error: 'Non trovato' });
    const item   = queue[i];
    const photos = await readICPhotos();
    const chosenUrl = selected_photo_url || item.photo_url;
    const prevTags = (photos[gara_id] && photos[gara_id].tags) || {};
    if (tagCsv) prevTags[chosenUrl] = tagCsv;
    photos[gara_id] = {
      url:        chosenUrl,
      gara_url:   item.gara_url,
      name:       item.name,
      gara_id,
      source:     'italiaciclismo',
      tags:       prevTags,
      approved_at: new Date().toISOString(),
    };
    await writeICPhotos(photos);
    queue[i].status = 'approved';
    queue[i].approved_gara_id = gara_id;
    await writeICQueue(queue);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Ricarica tutte le foto di una gara già in coda (recupera scatti aggiuntivi)
app.post('/api/admin/ic/queue/:id/refresh-photos', requireAdmin, async (req, res) => {
  try {
    const queue = await readICQueue();
    const i = queue.findIndex(q => q.id === req.params.id);
    if (i === -1) return res.status(404).json({ error: 'Non trovato' });
    const photos = await fetchICPhotosForGara(queue[i].gara_url);
    queue[i].photos    = photos;
    queue[i].photo_url = photos[0] || queue[i].photo_url;
    await writeICQueue(queue);
    res.json({ ok: true, photos_count: photos.length, photos });
  } catch (e) {
    console.error('[ic-refresh]', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/admin/ic/queue/:id', requireAdmin, async (req, res) => {
  try {
    const queue = await readICQueue();
    const i = queue.findIndex(q => q.id === req.params.id);
    if (i === -1) return res.status(404).json({ error: 'Non trovato' });
    queue[i].status = 'dismissed';
    await writeICQueue(queue);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/ic-photos', (req, res) => _fotoPubManda(res, _fotoPub.ic, readICPhotos));

// Proxy immagini ciclismo.info: il sito è solo HTTP, il browser HTTPS le blocca
// come mixed content. Scarica lato server e ri-serve via HTTPS.
const _icImgCache = new Map(); // url → { buf, ct, ts }
const _xpixImgCache = new Map(); // url → { buf, ct, ts }
app.get('/api/ic-image', async (req, res) => {
  try {
    const target = req.query.url;
    if (!target || !/^https?:\/\/[a-z]+\.ciclismo\.info\//i.test(target)) {
      return res.status(400).send('url non valido');
    }
    // Cache in memoria 1h
    const cached = _icImgCache.get(target);
    if (cached && (Date.now() - cached.ts) < 3600000) {
      res.set('Content-Type', cached.ct);
      res.set('Cache-Control', 'public, max-age=86400');
      return res.send(cached.buf);
    }
    // ciclismo.info ora risponde 301 http→https: senza seguire il redirect
    // ogni foto (tutte salvate con URL http://) tornava 502 e restava rotta.
    // Segue fino a 3 redirect, solo verso altri sottodomini ciclismo.info.
    const fetchImg = (urlStr, hops) => {
      const lib = urlStr.startsWith('https') ? require('https') : require('http');
      const u = new URL(urlStr);
      const proxyReq = lib.request(
        { hostname: u.hostname, path: u.pathname + u.search, method: 'GET',
          rejectUnauthorized: false, headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 15000 },
        proxyRes => {
          const loc = proxyRes.headers.location;
          if ([301, 302, 307, 308].includes(proxyRes.statusCode) && loc && hops < 3) {
            proxyRes.resume();
            const next = new URL(loc, urlStr).toString();
            if (!/^https?:\/\/[a-z]+\.ciclismo\.info\//i.test(next)) { res.status(502).send('redirect non consentito'); return; }
            return fetchImg(next, hops + 1);
          }
          if (proxyRes.statusCode !== 200) { res.status(502).send('fetch fallito'); proxyRes.resume(); return; }
          const chunks = [];
          proxyRes.on('data', c => chunks.push(c));
          proxyRes.on('end', () => {
            const buf = Buffer.concat(chunks);
            const ct = proxyRes.headers['content-type'] || 'image/jpeg';
            _icImgCache.set(target, { buf, ct, ts: Date.now() });
            if (_icImgCache.size > 500) _icImgCache.delete(_icImgCache.keys().next().value);
            res.set('Content-Type', ct);
            res.set('Cache-Control', 'public, max-age=86400');
            res.send(buf);
          });
        }
      );
      proxyReq.on('error', () => { if (!res.headersSent) res.status(502).send('errore proxy'); });
      proxyReq.on('timeout', () => { proxyReq.destroy(); if (!res.headersSent) res.status(504).send('timeout'); });
      proxyReq.end();
    };
    fetchImg(target, 0);
  } catch (e) { res.status(500).send(e.message); }
});

// Proxy immagini xpix.it: il loro storage (xpix.fsn1.your-objectstorage.com)
// non manda alcun header CORS, quindi un fetch(mode:'cors') diretto dal
// browser fallisce SEMPRE (non è un problema di rete lenta) — impediva alla
// grafica di condivisione di usare la foto xpix come sfondo. Stesso
// meccanismo già usato per ciclismo.info sopra.
app.get('/api/xpix-image', async (req, res) => {
  try {
    const target = req.query.url;
    if (!target || !/^https:\/\/xpix\.fsn1\.your-objectstorage\.com\//i.test(target)) {
      return res.status(400).send('url non valido');
    }
    const cached = _xpixImgCache.get(target);
    if (cached && (Date.now() - cached.ts) < 3600000) {
      res.set('Content-Type', cached.ct);
      res.set('Cache-Control', 'public, max-age=86400');
      return res.send(cached.buf);
    }
    const got = await _fetchWithRetry(target, { tries: 4, timeout: 15000 });
    if (!got.buf) return res.status(502).send('fetch fallito');
    _xpixImgCache.set(target, { buf: got.buf, ct: got.ct, ts: Date.now() });
    if (_xpixImgCache.size > 500) _xpixImgCache.delete(_xpixImgCache.keys().next().value);
    res.set('Content-Type', got.ct);
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(got.buf);
  } catch (e) { res.status(500).send(e.message); }
});

// GET foto xpix approvate (endpoint pubblico usato dal frontend)
// Elenchi pubblici foto xpix e ciclismo.info in memoria (05/12/2026): letti dal database a ogni visita arrivavano in
// 13-40 s o fallivano con 502, e le pagine Risultati e Gara restavano sul caricamento. Si tiene la risposta pronta per
// 10 minuti (si svuota quando l'elenco viene modificato); scaduta, si manda quella vecchia e intanto si rilegge.
function _fotoPubRileggi(c, leggi) {
  if (!c.p) {
    c.p = leggi()
      .then(photos => { c.body = JSON.stringify({ photos: Object.values(photos || {}) }); c.ts = Date.now(); })
      .finally(() => { c.p = null; });
  }
  return c.p;
}
async function _fotoPubManda(res, c, leggi) {
  try {
    if (!c.body) await _fotoPubRileggi(c, leggi);
    else if (Date.now() - c.ts > 10 * 60e3) _fotoPubRileggi(c, leggi).catch(() => {});
    res.set('Cache-Control', 'public, max-age=300');   // il browser la riusa per 5 minuti senza richiederla
    res.type('application/json').send(c.body);
  } catch (e) { res.status(500).json({ error: e.message }); }
}
app.get('/api/xpix-photos', (req, res) => _fotoPubManda(res, _fotoPub.xpix, readXpixPhotos));
// pronte gia all'avvio e rilette ogni 10 minuti in sottofondo: nessuna visita aspetta piu il database (se una lettura
// fallisce resta buona l'ultima copia)
if (process.env.RENDER) {
  const _fotoPubAggiorna = () => {
    _fotoPubRileggi(_fotoPub.xpix, readXpixPhotos).catch(e => console.warn('[foto] xpix:', e.message));
    _fotoPubRileggi(_fotoPub.ic, readICPhotos).catch(e => console.warn('[foto] ic:', e.message));
  };
  setTimeout(_fotoPubAggiorna, 15 * 1000);
  setInterval(_fotoPubAggiorna, 10 * 60 * 1000);
}

// PATCH xpix-photos: aggiorna gara_id di una voce (per correggere mismatch)
app.patch('/api/admin/xpix/photos/relink', requireAdmin, async (req, res) => {
  try {
    let { old_gara_id, new_gara_id, album_slug } = req.body;
    if (!new_gara_id) return res.status(400).json({ error: 'new_gara_id obbligatorio' });
    // Estrai gara_id se è stato incollato un URL completo (#/gara/XXX)
    const m = String(new_gara_id).match(/#\/gara\/([^?&\s]+)/);
    if (m) new_gara_id = decodeURIComponent(m[1]);
    new_gara_id = new_gara_id.trim();

    const photos = await readXpixPhotos();
    // Trova l'entry: prima per old_gara_id, poi (fallback) per album_slug
    let srcKey = (old_gara_id && photos[old_gara_id]) ? old_gara_id : null;
    if (!srcKey && album_slug) {
      srcKey = Object.keys(photos).find(k => photos[k].album_slug === album_slug);
    }
    if (!srcKey) return res.status(404).json({ error: `Foto xpix non trovate (gara_id: ${old_gara_id||'?'}, slug: ${album_slug||'?'})` });
    old_gara_id = srcKey;

    const entry = { ...photos[old_gara_id], gara_id: new_gara_id };

    // Ricarica tutte le foto fresche dal sito (l'entry vecchia poteva averne 1 sola)
    let albumPhotos = entry.photos || [];
    if (entry.album_slug) {
      try {
        const albInfo = await fetchAlbumBySlug(entry.album_slug);
        if (albInfo) {
          const fresh = await fetchPhotosForAlbum(albInfo);
          if (fresh.length) albumPhotos = fresh;
        }
      } catch (e) { console.warn('[relink] refresh:', e.message); }
    }
    entry.photos = albumPhotos;
    entry.url    = entry.url || albumPhotos[0];

    if (new_gara_id !== old_gara_id) delete photos[old_gara_id];
    photos[new_gara_id] = entry;
    await writeXpixPhotos(photos);

    // Sincronizza il media_album per la nuova gara
    try {
      let xpixProfile = await rawQuery(
        `SELECT * FROM media_profiles WHERE user_id IS NULL AND display_name = 'xpix.it' LIMIT 1`
      ).then(r => r.rows[0]);
      if (!xpixProfile) {
        const r = await rawQuery(
          `INSERT INTO media_profiles (user_id, display_name, bio, website, instagram, status)
           VALUES (NULL, 'xpix.it', 'Fotografia ciclismo agonistico italiano', 'https://www.xpix.it', 'xpix.it', 'active') RETURNING *`
        );
        xpixProfile = r.rows[0];
      }
      // Rimuovi eventuale media_album della vecchia gara
      if (new_gara_id !== old_gara_id) {
        await rawQuery(`DELETE FROM media_albums WHERE media_profile_id=$1 AND gara_id=$2`, [xpixProfile.id, old_gara_id]).catch(()=>{});
      }
      let albumId = await rawQuery(
        `SELECT id FROM media_albums WHERE media_profile_id=$1 AND gara_id=$2 LIMIT 1`,
        [xpixProfile.id, new_gara_id]
      ).then(r => r.rows[0]?.id);
      if (!albumId) {
        const album = await queries.createMediaAlbum({
          media_profile_id: xpixProfile.id, gara_id: new_gara_id,
          title: entry.album_name || entry.album_slug, description: '',
        });
        albumId = album.id;
      }
      // Svuota e ricarica tutte le foto
      await rawQuery(`DELETE FROM media_photos WHERE album_id=$1`, [albumId]);
      let ord = 0;
      for (const url of albumPhotos) {
        await queries.addMediaPhoto({ album_id: albumId, filename: null, ext_url: url, caption: '', ord: ord++ });
      }
    } catch (e2) { console.warn('[relink] media_album:', e2.message); }

    res.json({ ok: true, new_gara_id, photos_count: albumPhotos.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Media profiles ────────────────────────────────────────────────────────────

// Crea profilo media (richiesta, va approvata dall'admin)
app.post('/api/profile/media', requireAuth, async (req, res) => {
  try {
    if (req.user.role !== 'media') return res.status(403).json({ error: 'Solo per account Media/Fotografo' });
    const existing = await queries.getMediaProfileByUser(req.user.id);
    if (existing) return res.status(409).json({ error: 'Profilo già presente' });
    const { display_name, bio, website, instagram, facebook, media_type } = req.body;
    if (!display_name?.trim()) return res.status(400).json({ error: 'Il nome è obbligatorio' });
    if (!['foto', 'video', 'entrambi'].includes(media_type)) return res.status(400).json({ error: 'Specifica se Media Foto, Media Video o entrambi' });
    const profile = await queries.createMediaProfile({
      user_id: req.user.id,
      display_name: display_name.trim(),
      bio: bio?.trim() || '',
      website: website?.trim() || '',
      instagram: instagram?.trim() || '',
      facebook: facebook?.trim() || '',
      media_type,
    });
    // Pubblicazione diretta (nov 2026): niente approvazione, l'admin puo' sempre rifiutarlo dopo.
    await queries.approveMediaProfile(profile.id);
    profile.status = 'active';
    res.status(201).json({ ok: true, profile });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Aggiorna profilo media (utente media o admin)
app.patch('/api/profile/media', requireAuth, async (req, res) => {
  try {
    const profile = await queries.getMediaProfileByUser(req.user.id);
    if (!profile && req.user.role !== 'admin') return res.status(404).json({ error: 'Profilo non trovato' });
    const { display_name, bio, website, instagram, facebook, media_type } = req.body;
    await queries.updateMediaProfile({
      id: profile.id,
      display_name: display_name?.trim() || profile.display_name,
      bio: bio?.trim() ?? profile.bio,
      website: website?.trim() ?? profile.website,
      instagram: instagram?.trim() ?? profile.instagram,
      facebook: facebook?.trim() ?? (profile.facebook || ''),
      media_type: ['foto', 'video', 'entrambi'].includes(media_type) ? media_type : (profile.media_type || 'foto'),
    });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Lista pubblica profili media approvati
app.get('/api/media/profiles', async (req, res) => {
  try { res.json({ profiles: await queries.getApprovedMediaProfiles() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Ricerca atleti "storici" (ciclismo.info, stagioni 2007-2025) — la barra di
// ricerca del sito cercava finora SOLO in athletes.json (roster nativo della
// stagione 2026 in corso), quindi chiunque avesse gareggiato solo negli anni
// storici non saltava mai fuori, nemmeno scrivendone il nome per intero
// (bug segnalato dall'utente: cercando "Rinaldi Luca 1990" niente risultati,
// pur essendo un atleta reale con carriera 2008-2010 nel database). Include
// l'anno di nascita quando noto: è lo stesso dato che ha permesso di scoprire
// e separare gli omonimi (es. i due "Rinaldi Luca" — uno nato nel 1990, uno
// nel 2004), quindi mostrarlo in ricerca aiuta a scegliere la persona giusta
// invece di aprire un profilo a caso con lo stesso nome.
app.get('/api/search-storico', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (q.length < 2) return res.json({ results: [] });

    const tokens = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 4);
    let query = supabase.from('ciclismo_athletes').select('ciclismo_id, atleta_id, nome_completo, data_nascita').limit(200);
    for (const t of tokens) query = query.ilike('nome_completo', `%${t}%`);
    const { data: rows, error } = await query;
    if (error) throw error;

    // Un atleta_id per riga finale: prendi la prima data_nascita nota nel
    // gruppo (dopo la separazione degli omonimi, ogni atleta_id è una sola
    // persona, ma può avere più ciclismo_id per via delle iscrizioni ripetute
    // negli anni).
    const byAtletaId = new Map();
    for (const r of rows || []) {
      let e = byAtletaId.get(r.atleta_id);
      if (!e) { e = { atleta_id: r.atleta_id, nome_completo: r.nome_completo, ciclismoIds: [], data_nascita: null }; byAtletaId.set(r.atleta_id, e); }
      e.ciclismoIds.push(r.ciclismo_id);
      if (!e.data_nascita && r.data_nascita) e.data_nascita = r.data_nascita;
    }
    const atletaIds = [...byAtletaId.keys()].slice(0, 12);
    if (!atletaIds.length) return res.json({ results: [] });

    const { data: results, error: e2 } = await supabase.from('ciclismo_results')
      .select('atleta_id, stagione, team')
      .in('atleta_id', atletaIds);
    if (e2) throw e2;

    const meta = new Map();
    for (const r of results || []) {
      let m = meta.get(r.atleta_id);
      if (!m) { m = { firstYear: r.stagione, lastYear: r.stagione, lastTeam: r.team, lastTeamYear: r.stagione }; meta.set(r.atleta_id, m); }
      if (r.stagione < m.firstYear) m.firstYear = r.stagione;
      if (r.stagione > m.lastYear) m.lastYear = r.stagione;
      if (r.stagione >= m.lastTeamYear) { m.lastTeam = r.team; m.lastTeamYear = r.stagione; }
    }

    const out = atletaIds.map(id => {
      const e = byAtletaId.get(id);
      const m = meta.get(id) || {};
      const parts = (e.nome_completo || '').trim().split(/\s+/);
      const anno = e.data_nascita ? (String(e.data_nascita).match(/(\d{4})/) || [])[1] : null;
      return {
        atleta_id: id,
        nome_completo: e.nome_completo,
        team: m.lastTeam || '',
        anni: m.firstYear && m.lastYear ? `${m.firstYear}-${m.lastYear}` : '',
        anno_nascita: anno || null,
      };
    });
    res.json({ results: out });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Lista profili media scrapati e liberi (per utenti media che vogliono rivendicarli)
app.get('/api/media/profiles/unclaimed', requireAuth, async (req, res) => {
  try {
    if (req.user.role !== 'media') return res.status(403).json({ error: 'Solo per account Media/Fotografo' });
    res.json({ profiles: await queries.getUnclaimedMediaProfiles() });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Rivendica un profilo media già esistente (scrapato). Dal 29/11/2026 resta una
// richiesta (media_claims): la proprietà passa solo quando l'admin approva.
app.post('/api/media/profile/:id/claim', requireAuth, async (req, res) => {
  try {
    if (req.user.role !== 'media') return res.status(403).json({ error: 'Solo per account Media/Fotografo' });
    const id = parseInt(req.params.id, 10);
    if (!id) return res.status(400).json({ error: 'Profilo non valido' });
    const existing = await queries.getMediaProfileByUser(req.user.id);
    if (existing) return res.status(409).json({ error: 'Hai già un profilo media collegato' });
    const inAttesa = await queries.getPendingMediaClaimByUser(req.user.id);
    if (inAttesa) return res.status(409).json({ error: `Hai già chiesto «${inAttesa.display_name}»: la richiesta è in attesa di verifica.`, status: 'pending' });
    const p = await queries.getMediaProfileOwner(id).catch(() => null);
    if (!p) return res.status(404).json({ error: 'Profilo non trovato' });
    if (p.user_id) {
      notifyProfileContention('media', p.display_name, req.user, p.owner_name);
      return res.status(409).json({ error: 'Profilo già collegato a un altro account: ho avvisato l\'amministratore.' });
    }
    const claim = await queries.createMediaClaim(id, req.user.id);
    notifyProfileRequest('media', p.display_name, req.user);
    res.json({ ok: true, status: 'pending', claim_id: claim.id, profile: { id: p.id, display_name: p.display_name, status: 'pending' } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Profilo media singolo (pubblico) con album e video
app.get('/api/media/profile/:id', async (req, res) => {
  try {
    const profile = await queries.getMediaProfileById(req.params.id);
    if (!profile) return res.status(404).json({ error: 'Profilo non trovato' });
    const albums  = await queries.getMediaAlbumsByProfile(profile.id);
    const videos  = await queries.getMediaVideosByProfile(profile.id);
    const stats   = await queries.countMediaPhotosByProfile(profile.id);
    res.json({ profile, albums, videos, stats });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Album e video di una gara (pubblico)
app.get('/api/media/gara/:gara_id', async (req, res) => {
  try {
    const [albums, videos] = await Promise.all([
      queries.getMediaAlbumsByGara(req.params.gara_id),
      queries.getMediaVideosByGara(req.params.gara_id),
    ]);
    res.json({ albums, videos });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Middleware media/admin ─────────────────────────────────────────────────────
function requireMediaOrAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== 'media' && req.user.role !== 'admin')
      return res.status(403).json({ error: 'Solo per account Media/Fotografo' });
    next();
  });
}

// Crea album
app.post('/api/media/album', requireMediaOrAdmin, async (req, res) => {
  try {
    const profile = req.user.role === 'admin'
      ? await queries.getMediaProfileById(req.body.media_profile_id)
      : await queries.getMediaProfileByUser(req.user.id);
    if (!profile) return res.status(404).json({ error: 'Profilo media non trovato' });
    const { gara_id, title, description } = req.body;
    if (!title?.trim()) return res.status(400).json({ error: 'Titolo obbligatorio' });
    const album = await queries.createMediaAlbum({
      media_profile_id: profile.id,
      gara_id: gara_id || null,
      title: title.trim(),
      description: description?.trim() || '',
    });
    res.status(201).json({ ok: true, album });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Modifica album
app.patch('/api/media/album/:id', requireMediaOrAdmin, async (req, res) => {
  try {
    const album = await queries.getMediaAlbum(req.params.id);
    if (!album) return res.status(404).json({ error: 'Album non trovato' });
    // verifica ownership se non admin
    if (req.user.role !== 'admin') {
      const profile = await queries.getMediaProfileByUser(req.user.id);
      if (!profile || album.media_profile_id !== profile.id)
        return res.status(403).json({ error: 'Non autorizzato' });
    }
    const { title, gara_id, description } = req.body;
    await queries.updateMediaAlbum({
      id: album.id,
      title: title?.trim() || album.title,
      gara_id: gara_id !== undefined ? (gara_id || null) : album.gara_id,
      description: description?.trim() ?? album.description,
    });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Elimina album
app.delete('/api/media/album/:id', requireMediaOrAdmin, async (req, res) => {
  try {
    const album = await queries.getMediaAlbum(req.params.id);
    if (!album) return res.status(404).json({ error: 'Album non trovato' });
    if (req.user.role !== 'admin') {
      const profile = await queries.getMediaProfileByUser(req.user.id);
      if (!profile || album.media_profile_id !== profile.id)
        return res.status(403).json({ error: 'Non autorizzato' });
    }
    // Cancella foto locali dell'album
    const photos = await queries.getMediaPhotosByAlbum(album.id);
    for (const p of photos) { if (p.filename) await deletePhoto(p.filename).catch(() => {}); }
    await queries.deleteMediaAlbum(album.id);

    // Se l'album era xpix, segna gallery_deleted per evitare che seed-xpix lo rircei
    if (album.gara_id) {
      const xpixPhotos = await readXpixPhotos().catch(() => ({}));
      if (xpixPhotos[album.gara_id]) {
        xpixPhotos[album.gara_id].gallery_deleted = true;
        await writeXpixPhotos(xpixPhotos).catch(() => {});
      }
    }

    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Media videos (Media Video: link esterno YouTube/Instagram/TikTok o file caricato) ──

const MEDIA_PALINSESTI = ['highlights', 'interviste', 'vlog', 'podcast'];

// Elenco pubblico (sezione Media → tab Creator), filtrabile per palinsesto
app.get('/api/media/videos', async (req, res) => {
  try {
    const { palinsesto } = req.query;
    res.json({ videos: await queries.getAllMediaVideos(palinsesto || null) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Profili che pubblicano video (registrati da un utente, non scrapati) — striscia avatar
app.get('/api/media/video-creators', async (req, res) => {
  try { res.json({ profiles: await queries.getVideoCreatorProfiles() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Dirette dei creator attualmente in corso — badge "🔴 diretta ora" sui
// cerchietti Creator/canale e sul profilo (vedi syncMediaChannels per come
// vengono rilevate/aggiornate).
app.get('/api/media/live-now', async (req, res) => {
  try { res.json({ live: await queries.getLiveMediaVideosNow() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Contatore visualizzazioni — un video Media Video caricato/collegato da un creator
app.post('/api/media/video/:id/view', async (req, res) => {
  try { await queries.incrementMediaVideoView(req.params.id); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Contatore visualizzazioni — video del sistema esistente (gara/dirette/presentazioni/
// programmi TV/altro), tracciati per chiave testuale visto che non hanno un ID DB.
app.post('/api/videos/view', async (req, res) => {
  try {
    const key = (req.body?.key || '').toString().trim();
    if (!key) return res.status(400).json({ error: 'key mancante' });
    await queries.incrementLegacyVideoView(key);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Mappa video_key → visualizzazioni per i video del sistema esistente (letta in blocco
// all'apertura della sezione Media, invece di una richiesta per ogni card).
app.get('/api/videos/views', async (req, res) => {
  try {
    const rows = await queries.getAllLegacyVideoViews();
    const map = {};
    for (const r of rows) map[r.video_key] = r.views;
    res.json({ views: map });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Import in blocco di TUTTI (fino a un limite) i video di un canale YouTube
// come Media Video — evita di doverli aggiungere uno per uno a mano. Crea
// (o riusa) un profilo media "senza utente" per il canale, stesso schema
// già usato per i fotografi scrapati (xpix.it, ecc.), e ci appende i video
// trovati con il palinsesto scelto.
app.post('/api/admin/media/import-channel', requireAdmin, async (req, res) => {
  try {
    if (!YOUTUBE_API_KEY) return res.status(400).json({ error: 'YOUTUBE_API_KEY non configurata' });
    const { channel, palinsesto, limit, includeShorts } = req.body;
    if (!channel?.trim()) return res.status(400).json({ error: 'Canale mancante (URL, @handle o channel ID)' });
    if (!MEDIA_PALINSESTI.includes(palinsesto)) return res.status(400).json({ error: 'Palinsesto non valido' });
    const maxVideos = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 300);

    const raw = channel.trim();
    let uploadsPlaylist, channelTitle, channelThumb;
    let seriesName = null; // nome della playlist, solo se si importa una playlist specifica

    // Link playlist (es. .../playlist?list=PLxxxx): importa direttamente quella
    // playlist invece delle uploads del canale — utile per prendere solo una
    // serie/rassegna specifica invece di tutto quello che un canale pubblica.
    // Il profilo creato/riusato resta comunque quello del CANALE proprietario
    // (non uno per playlist), così più playlist dello stesso canale confluiscono
    // nello stesso creator — ma il nome della playlist viene salvato su ogni
    // video (colonna series) per poterle distinguere nel profilo (due playlist
    // diverse dello stesso canale, es. "Ciclismo 360" e "A Ruota Libera" di
    // Eurosport, altrimenti finiscono mescolate senza modo di separarle).
    const listMatch = raw.match(/[?&]list=([\w-]+)/);
    if (listMatch) {
      uploadsPlaylist = listMatch[1];
      const plMetaResp = await fetch(`https://www.googleapis.com/youtube/v3/playlists?part=snippet&id=${uploadsPlaylist}&key=${YOUTUBE_API_KEY}`).then(r => r.json());
      const plItem = plMetaResp.items?.[0];
      if (!plItem) return res.status(404).json({ error: 'Playlist non trovata — controlla che sia pubblica' });
      channelTitle = plItem.snippet?.channelTitle || plItem.snippet?.title || raw;
      seriesName = plItem.snippet?.title || null;
      const chUrl = `https://www.googleapis.com/youtube/v3/channels?part=snippet&id=${plItem.snippet?.channelId}&key=${YOUTUBE_API_KEY}`;
      const chResp = plItem.snippet?.channelId ? await fetch(chUrl).then(r => r.json()) : {};
      channelThumb = chResp.items?.[0]?.snippet?.thumbnails?.medium?.url || plItem.snippet?.thumbnails?.medium?.url || plItem.snippet?.thumbnails?.default?.url || '';
    } else {
      // Risolvi l'input (URL/@handle/ID) in un channel_id (UCxxxxxxxx...).
      let channelId = null;
      const idMatch = raw.match(/(UC[\w-]{22})/);
      if (idMatch) {
        channelId = idMatch[1];
      } else {
        // Estrae l'handle: cerca "@nome" ovunque nella stringa (non ancorato alla
        // fine) perché URL come .../@canale/videos altrimenti facevano catturare
        // "videos" invece del vero handle.
        const atMatch = raw.match(/@([\w.-]+)/);
        const pathMatch = !atMatch && raw.match(/youtube\.com\/(?:c\/|user\/)([\w.-]+)/);
        const handle = atMatch ? atMatch[1] : (pathMatch ? pathMatch[1] : raw.replace(/\/+$/, '').split('/').pop());
        // Endpoint ufficiale forHandle (richiede solo la API key, già
        // disponibile qui) invece dello scraping HTML di resolveHandle() —
        // quest'ultimo è pensato per il fallback SENZA API key e può fallire
        // silenziosamente quando YouTube cambia la struttura della pagina.
        const byHandleUrl = `https://www.googleapis.com/youtube/v3/channels?part=id&forHandle=${encodeURIComponent(handle)}&key=${YOUTUBE_API_KEY}`;
        const byHandleResp = await fetch(byHandleUrl).then(r => r.json());
        channelId = byHandleResp.items?.[0]?.id || await resolveHandle(handle);
      }
      if (!channelId) return res.status(404).json({ error: 'Canale non trovato — prova a incollare l\'URL completo del canale' });

      // Titolo/logo del canale + playlist "uploads" (tutti i video pubblicati) in una chiamata.
      const chUrl = `https://www.googleapis.com/youtube/v3/channels?part=snippet,contentDetails&id=${channelId}&key=${YOUTUBE_API_KEY}`;
      const chResp = await fetch(chUrl).then(r => r.json());
      const chItem = chResp.items?.[0];
      if (!chItem) return res.status(404).json({ error: 'Canale non trovato su YouTube' });
      channelTitle = chItem.snippet?.title || raw;
      channelThumb = chItem.snippet?.thumbnails?.medium?.url || chItem.snippet?.thumbnails?.default?.url || '';
      uploadsPlaylist = chItem.contentDetails?.relatedPlaylists?.uploads;
      if (!uploadsPlaylist) return res.status(404).json({ error: 'Nessun video pubblico trovato per questo canale' });
    }

    // Trova o crea il profilo media "senza utente" per questo canale (stesso
    // pattern dei fotografi scrapati) — riusato ai giri successivi cercandolo per nome.
    let profile = (await queries.getUnclaimedMediaProfiles()).find(p => p.display_name === channelTitle);
    if (!profile) {
      profile = await queries.createMediaProfile({ user_id: null, display_name: channelTitle, media_type: 'video' });
      await queries.approveMediaProfile(profile.id);
      if (channelThumb) await queries.updateMediaProfileCover(profile.id, channelThumb);
    }

    // Pagina la playlist "uploads" finché non si raggiunge il limite richiesto.
    // La playlist "uploads" contiene Shorts e video normali mescolati (l'API
    // non li distingue a livello di playlistItems): per ogni pagina, controllo
    // isYouTubeShort() reale (redirect di youtube.com/shorts/{id}) e scarto
    // quelli — la durata NON basta, ci sono Shorts fino a 3 minuti.
    // Limite di 10 pagine (500 candidati grezzi) per non sprecare quota se un
    // canale ha moltissimi Shorts e pochissimi video "veri".
    const videos = [];
    let pageToken = '';
    let pagesFetched = 0;
    while (videos.length < maxVideos && pagesFetched < 10) {
      const plUrl = `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&playlistId=${uploadsPlaylist}&maxResults=50&pageToken=${pageToken}&key=${YOUTUBE_API_KEY}`;
      const plResp = await fetch(plUrl).then(r => r.json());
      if (plResp.error) throw new Error(plResp.error.message || 'Errore API YouTube (playlistItems)');
      pagesFetched++;
      const pageItems = (plResp.items || []).map(item => ({
        vid: item.snippet?.resourceId?.videoId,
        title: item.snippet?.title || 'Video',
        description: (item.snippet?.description || '').slice(0, 500),
        thumbnail_url: item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url || '',
        published_at: item.snippet?.publishedAt || null,
      })).filter(x => x.vid);

      const shorts = await filterOutShorts(pageItems.map(x => x.vid), includeShorts);
      for (const x of pageItems) {
        if (shorts.has(x.vid)) continue;
        videos.push({ vid: x.vid, url: `https://www.youtube.com/watch?v=${x.vid}`, title: x.title, description: x.description, thumbnail_url: x.thumbnail_url, published_at: x.published_at });
        if (videos.length >= maxVideos) break;
      }
      pageToken = plResp.nextPageToken;
      if (!pageToken) break;
    }

    // Sistema dirette (stesso di quello per le gare, vedi fetchVideosInfoBatch):
    // scopre quali video importati sono/sono stati trasmessi in diretta, così
    // le dirette dei creator si vedono col player già usato per le gare, senza
    // che l'admin debba segnalarle a mano.
    const liveInfoById = await fetchVideosInfoBatch(videos.map(v => v.vid), YOUTUBE_API_KEY);
    for (const v of videos) {
      const info = liveInfoById[v.vid];
      v.is_live = !!info?.isLiveContent;
      v.scheduled_start = info?.scheduledStartTime || null;
    }

    // Salta i video già importati in precedenza per questo profilo (stesso URL).
    const existing = await queries.getMediaVideosByProfile(profile.id);
    const existingUrls = new Set(existing.map(v => v.url));
    let imported = 0;
    for (const v of videos) {
      if (existingUrls.has(v.url)) continue;
      await queries.createMediaVideo({
        media_profile_id: profile.id, palinsesto, title: v.title, description: v.description,
        source_type: 'link', url: v.url, thumbnail_url: v.thumbnail_url, published_at: v.published_at,
        series: seriesName, is_live: v.is_live, scheduled_start: v.scheduled_start,
      });
      imported++;
    }
    // Registra il canale per la sincronizzazione automatica dei prossimi video
    // (vedi syncMediaChannels/autoMediaChannelsSync) così i video nuovi che il
    // canale pubblica in futuro vengono importati da soli, senza rifare
    // l'import manuale.
    const mediaChannels = await readYTMediaChannels();
    const idx = mediaChannels.findIndex(c => c.uploadsPlaylist === uploadsPlaylist);
    const entry = { uploadsPlaylist, palinsesto, profileId: profile.id, displayName: channelTitle, includeShorts: !!includeShorts, series: seriesName };
    if (idx >= 0) mediaChannels[idx] = entry; else mediaChannels.push(entry);
    await writeYTMediaChannels(mediaChannels);

    res.json({ ok: true, imported, skipped: videos.length - imported, profile: { id: profile.id, display_name: channelTitle } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Import podcast (Spotify/RSS) in blocco, stesso concetto dei canali YouTube ──
// Spotify richiede un account Premium per l'app per leggere show/puntate via
// API ufficiale (restrizione imposta da Spotify, non aggirabile) — ma la
// maggior parte dei podcast ha comunque un feed RSS pubblico, ospitato altrove
// (Podomatic, Anchor/Spotify for Podcasters, Buzzsprout, ecc.), che Spotify
// stesso importa per distribuirlo. Se l'utente incolla un link Spotify,
// risolviamo il feed passando dal nome dello show (oEmbed, pubblico, nessuna
// restrizione) cercato su iTunes (API pubblica, restituisce feedUrl per la
// maggior parte dei podcast). Se incolla direttamente un URL di feed, lo
// usiamo così com'è.
async function _resolvePodcastFeedUrl(input) {
  const raw = input.trim();
  const showMatch = raw.match(/open\.spotify\.com\/show\/([a-zA-Z0-9]+)/);
  const episodeMatch = !showMatch && raw.match(/open\.spotify\.com\/episode\/([a-zA-Z0-9]+)/);
  if (!showMatch && !episodeMatch) return raw; // non è un link Spotify: trattalo già come feed RSS

  let showName = '';
  if (showMatch) {
    const oembed = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/show/${showMatch[1]}`)}`).then(r => r.json()).catch(() => null);
    // Il campo "title" dell'oEmbed di uno show è l'ultima puntata, non il nome
    // dello show — il nome vero va preso dal <title>/JSON della pagina pubblica.
    const html = await fetch(`https://open.spotify.com/show/${showMatch[1]}`, { headers: { 'User-Agent': 'Mozilla/5.0' } }).then(r => r.text()).catch(() => '');
    const nameMatch = html.match(/"name"\s*:\s*"([^"]{2,80})"/) || html.match(/<title>([^<|]+)/);
    showName = (nameMatch?.[1] || oembed?.title || '').trim();
  } else {
    // Da un link a un SINGOLO episodio non c'è modo diretto di risalire allo
    // show ID, ma la <meta name="description"> di Spotify segue sempre il
    // formato "Listen to this episode from {NomeShow} on Spotify. ..." —
    // pattern stabile e pubblico, nessuna API richiesta.
    const html = await fetch(`https://open.spotify.com/episode/${episodeMatch[1]}`, { headers: { 'User-Agent': 'Mozilla/5.0' } }).then(r => r.text()).catch(() => '');
    const descMatch = html.match(/Listen to this episode from (.+?) on Spotify\./);
    showName = (descMatch?.[1] || '').trim();
  }
  if (!showName) throw new Error('Non riesco a risalire al nome dello show da questo link Spotify');
  const itunesResp = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(showName)}&entity=podcast&country=IT`).then(r => r.json());
  const hit = itunesResp.results?.find(r => r.feedUrl);
  if (!hit) throw new Error(`Nessun feed RSS pubblico trovato per "${showName}" — prova a incollare direttamente l'URL del feed RSS, se lo conosci`);
  return hit.feedUrl;
}

// Parsing RSS minimale (stesso approccio già usato per l'RSS di YouTube in
// youtube-scraper.js) — sufficiente per titolo/audio/data/copertina di ogni
// puntata, senza dipendenze XML esterne.
function _parsePodcastRss(xml) {
  const decodeEntities = (s) => (s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  const stripCdata = (s) => decodeEntities((s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/, '$1').replace(/<[^>]+>/g, '')).trim();
  const channelEnd = xml.indexOf('<item');
  const channelBlock = channelEnd > 0 ? xml.slice(0, channelEnd) : xml;
  const channelTitle = stripCdata(channelBlock.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '');
  const channelImage = channelBlock.match(/<itunes:image[^>]*href="([^"]+)"/)?.[1]
    || channelBlock.match(/<image>[\s\S]*?<url>([^<]+)<\/url>/)?.[1] || '';
  const items = [];
  const itemRe = /<item[\s\S]*?<\/item>/g;
  const blocks = xml.match(itemRe) || [];
  for (const block of blocks) {
    const title = stripCdata(block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '') || 'Episodio';
    const description = stripCdata(block.match(/<description>([\s\S]*?)<\/description>/)?.[1] || '').slice(0, 500);
    const enclosureUrl = block.match(/<enclosure[^>]*url="([^"]+)"/)?.[1] || '';
    const pubDateRaw = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1]?.trim() || '';
    const published_at = pubDateRaw ? new Date(pubDateRaw).toISOString() : null;
    const thumbnail_url = block.match(/<itunes:image[^>]*href="([^"]+)"/)?.[1] || channelImage;
    if (enclosureUrl) items.push({ title, description, url: enclosureUrl, thumbnail_url, published_at: published_at && !isNaN(Date.parse(published_at)) ? published_at : null });
  }
  return { channelTitle, channelImage, items };
}

app.post('/api/admin/media/import-podcast', requireAdmin, async (req, res) => {
  try {
    const { input, palinsesto, limit } = req.body;
    if (!input?.trim()) return res.status(400).json({ error: 'Link Spotify o URL feed RSS mancante' });
    if (!MEDIA_PALINSESTI.includes(palinsesto)) return res.status(400).json({ error: 'Palinsesto non valido' });
    const maxEpisodes = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);

    const feedUrl = await _resolvePodcastFeedUrl(input);
    const xml = await fetch(feedUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }).then(r => { if (!r.ok) throw new Error(`Feed non raggiungibile (HTTP ${r.status})`); return r.text(); });
    const { channelTitle, channelImage, items } = _parsePodcastRss(xml);
    if (!channelTitle) return res.status(404).json({ error: 'Feed RSS non valido o vuoto' });

    let profile = (await queries.getUnclaimedMediaProfiles()).find(p => p.display_name === channelTitle);
    if (!profile) {
      profile = await queries.createMediaProfile({ user_id: null, display_name: channelTitle, media_type: 'video' });
      await queries.approveMediaProfile(profile.id);
      if (channelImage) await queries.updateMediaProfileCover(profile.id, channelImage);
    }

    const existing = await queries.getMediaVideosByProfile(profile.id);
    const existingUrls = new Set(existing.map(v => v.url));
    let imported = 0;
    for (const ep of items.slice(0, maxEpisodes)) {
      if (existingUrls.has(ep.url)) continue;
      await queries.createMediaVideo({
        media_profile_id: profile.id, palinsesto, title: ep.title, description: ep.description,
        source_type: 'link', url: ep.url, thumbnail_url: ep.thumbnail_url, published_at: ep.published_at,
      });
      imported++;
    }
    // Registra il feed per il sync automatico delle prossime puntate (vedi
    // syncPodcastFeeds/autoPodcastFeedsSync).
    const feeds = await readPodcastFeeds();
    const idx = feeds.findIndex(f => f.feedUrl === feedUrl);
    const entry = { feedUrl, palinsesto, profileId: profile.id, displayName: channelTitle };
    if (idx >= 0) feeds[idx] = entry; else feeds.push(entry);
    await writePodcastFeeds(feeds);

    res.json({ ok: true, imported, skipped: items.length - imported, profile: { id: profile.id, display_name: channelTitle } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Crea video — link esterno (YouTube/Instagram/TikTok, nessun upload)
app.post('/api/media/video', requireMediaOrAdmin, async (req, res) => {
  try {
    const profile = req.user.role === 'admin'
      ? await queries.getMediaProfileById(req.body.media_profile_id)
      : await queries.getMediaProfileByUser(req.user.id);
    if (!profile) return res.status(404).json({ error: 'Profilo media non trovato' });
    const { gara_id, palinsesto, title, description, url } = req.body;
    if (!title?.trim()) return res.status(400).json({ error: 'Titolo obbligatorio' });
    if (!url?.trim()) return res.status(400).json({ error: 'Link obbligatorio' });
    if (!MEDIA_PALINSESTI.includes(palinsesto)) return res.status(400).json({ error: 'Palinsesto non valido' });
    const video = await queries.createMediaVideo({
      media_profile_id: profile.id,
      gara_id: gara_id || null,
      palinsesto,
      title: title.trim(),
      description: description?.trim() || '',
      source_type: 'link',
      url: url.trim(),
    });
    res.status(201).json({ ok: true, video });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Crea video — file caricato (stesso multer/bucket "videos" già usato altrove)
app.post('/api/media/video/upload', requireMediaOrAdmin, videoUpload.single('video'), async (req, res) => {
  try {
    const profile = req.user.role === 'admin'
      ? await queries.getMediaProfileById(req.body.media_profile_id)
      : await queries.getMediaProfileByUser(req.user.id);
    if (!profile) return res.status(404).json({ error: 'Profilo media non trovato' });
    const { gara_id, palinsesto, title, description } = req.body;
    if (!title?.trim()) return res.status(400).json({ error: 'Titolo obbligatorio' });
    if (!req.file) return res.status(400).json({ error: 'Nessun file ricevuto' });
    if (!MEDIA_PALINSESTI.includes(palinsesto)) return res.status(400).json({ error: 'Palinsesto non valido' });
    const ext = path.extname(req.file.originalname).toLowerCase() || '.mp4';
    const filename = `vid_${Date.now()}${ext}`;
    let videoUrl;
    if (supabase) {
      const { error } = await supabase.storage.from('videos').upload(filename, req.file.buffer, { contentType: req.file.mimetype, upsert: true });
      if (error) throw new Error(error.message);
      videoUrl = supabase.storage.from('videos').getPublicUrl(filename).data.publicUrl;
    } else {
      fs.writeFileSync(path.join(UPLOADS_DIR, filename), req.file.buffer || fs.readFileSync(req.file.path));
      videoUrl = `/uploads/${filename}`;
    }
    const video = await queries.createMediaVideo({
      media_profile_id: profile.id,
      gara_id: gara_id || null,
      palinsesto,
      title: title.trim(),
      description: description?.trim() || '',
      source_type: 'upload',
      url: videoUrl,
      filename,
    });
    res.status(201).json({ ok: true, video });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Modifica video (titolo/descrizione/palinsesto/gara collegata)
app.patch('/api/media/video/:id', requireMediaOrAdmin, async (req, res) => {
  try {
    const video = await queries.getMediaVideo(req.params.id);
    if (!video) return res.status(404).json({ error: 'Video non trovato' });
    if (req.user.role !== 'admin') {
      const profile = await queries.getMediaProfileByUser(req.user.id);
      if (!profile || video.media_profile_id !== profile.id)
        return res.status(403).json({ error: 'Non autorizzato' });
    }
    const { title, gara_id, palinsesto, description } = req.body;
    if (palinsesto !== undefined && !MEDIA_PALINSESTI.includes(palinsesto)) return res.status(400).json({ error: 'Palinsesto non valido' });
    await queries.updateMediaVideo({
      id: video.id,
      title: title?.trim() || video.title,
      gara_id: gara_id !== undefined ? (gara_id || null) : video.gara_id,
      palinsesto: palinsesto || video.palinsesto,
      description: description?.trim() ?? video.description,
    });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Elimina video
app.delete('/api/media/video/:id', requireMediaOrAdmin, async (req, res) => {
  try {
    const video = await queries.getMediaVideo(req.params.id);
    if (!video) return res.status(404).json({ error: 'Video non trovato' });
    if (req.user.role !== 'admin') {
      const profile = await queries.getMediaProfileByUser(req.user.id);
      if (!profile || video.media_profile_id !== profile.id)
        return res.status(403).json({ error: 'Non autorizzato' });
    }
    if (video.source_type === 'upload' && video.filename) {
      if (supabase) await supabase.storage.from('videos').remove([video.filename]).catch(() => {});
      else fs.unlinkSync(path.join(UPLOADS_DIR, video.filename));
    }
    await queries.deleteMediaVideo(video.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Upload foto in album (multiple, max 20 per richiesta)
const uploadMedia = multer({
  storage: supabase ? multer.memoryStorage() : multer.diskStorage({
    destination: UPLOADS_DIR,
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
      cb(null, `media_${Date.now()}_${Math.random().toString(36).slice(2,7)}${ext}`);
    },
  }),
  limits: { fileSize: 25 * 1024 * 1024, files: 20, parts: 80 },
  fileFilter: (req, file, cb) => {
    if (/^image\/(jpeg|png|webp)$/.test(file.mimetype)) cb(null, true);
    else cb(new Error('Solo immagini JPEG, PNG, WebP'));
  },
});

// Foto profilo/logo del profilo Media — in fase di creazione o in un secondo
// momento (usato sia dal form "Crea profilo" sia dal pulsante "Cambia foto"
// in dashboard/modifica profilo).
app.post('/api/profile/media/cover', requireMediaOrAdmin, uploadMedia.single('cover'), async (req, res) => {
  try {
    const profile = req.user.role === 'admin' && req.body.media_profile_id
      ? await queries.getMediaProfileById(req.body.media_profile_id)
      : await queries.getMediaProfileByUser(req.user.id);
    if (!profile) return res.status(404).json({ error: 'Profilo media non trovato' });
    if (!req.file) return res.status(400).json({ error: 'Nessuna immagine ricevuta' });
    const ext = path.extname(req.file.originalname).toLowerCase() || '.jpg';
    const filename = `media_cover_${profile.id}_${Date.now()}${ext}`;
    if (supabase) {
      const { error } = await supabase.storage.from('photos').upload(filename, req.file.buffer, { contentType: req.file.mimetype, upsert: true });
      if (error) throw new Error(error.message);
    } else {
      fs.writeFileSync(path.join(UPLOADS_DIR, filename), req.file.buffer || fs.readFileSync(req.file.path));
    }
    const cover_url = `/photos/${filename}`;
    await queries.updateMediaProfileCover(profile.id, cover_url);
    if (req.user.role !== 'admin') {
      _logProfileChange(req, { kind: 'cover', entity_type: 'media', entity_id: String(profile.id), label: profile.display_name, field: 'cover_url', old_value: profile.cover_url || null, new_value: cover_url });
    }
    res.json({ ok: true, cover_url });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/media/album/:id/photos', requireMediaOrAdmin, uploadMedia.array('photos', 20), async (req, res) => {
  try {
    const album = await queries.getMediaAlbum(req.params.id);
    if (!album) return res.status(404).json({ error: 'Album non trovato' });
    if (req.user.role !== 'admin') {
      const profile = await queries.getMediaProfileByUser(req.user.id);
      if (!profile || album.media_profile_id !== profile.id)
        return res.status(403).json({ error: 'Non autorizzato' });
    }
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: 'Nessun file ricevuto' });

    // Ottieni l'ordine corrente massimo
    const existingPhotos = await queries.getMediaPhotosByAlbum(album.id);
    let startOrd = existingPhotos.length;

    const saved = [];
    for (const file of files) {
      const ext      = path.extname(file.originalname).toLowerCase() || '.jpg';
      const filename = `media_${Date.now()}_${Math.random().toString(36).slice(2,7)}${ext}`;
      if (supabase) {
        const { error } = await supabase.storage.from('photos').upload(filename, file.buffer, { contentType: file.mimetype, upsert: true });
        if (error) throw new Error(error.message);
      } else {
        fs.writeFileSync(path.join(UPLOADS_DIR, filename), file.buffer || fs.readFileSync(file.path));
      }
      const photo = await queries.addMediaPhoto({ album_id: album.id, filename, caption: '', ord: startOrd++ });
      saved.push(photo);
    }
    res.status(201).json({ ok: true, photos: saved });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Foto singola di un album (pubblico)
app.get('/api/media/album/:id/photos', async (req, res) => {
  try {
    const photos = await queries.getMediaPhotosByAlbum(req.params.id);
    res.json({ photos });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Elimina singola foto
app.delete('/api/media/photo/:id', requireMediaOrAdmin, async (req, res) => {
  try {
    const photo = await queries.getMediaPhotoById(req.params.id);
    if (!photo) return res.status(404).json({ error: 'Foto non trovata' });
    if (req.user.role !== 'admin') {
      const album   = await queries.getMediaAlbum(photo.album_id);
      const profile = await queries.getMediaProfileByUser(req.user.id);
      if (!profile || album.media_profile_id !== profile.id)
        return res.status(403).json({ error: 'Non autorizzato' });
    }
    const deleted = await queries.deleteMediaPhoto(photo.id);
    if (deleted?.filename) await deletePhoto(deleted.filename).catch(() => {});
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Aggiorna caption di una foto
app.patch('/api/media/photo/:id', requireMediaOrAdmin, async (req, res) => {
  try {
    const photo = await queries.getMediaPhotoById(req.params.id);
    if (!photo) return res.status(404).json({ error: 'Foto non trovata' });
    if (req.user.role !== 'admin') {
      const album   = await queries.getMediaAlbum(photo.album_id);
      const profile = await queries.getMediaProfileByUser(req.user.id);
      if (!profile || album.media_profile_id !== profile.id)
        return res.status(403).json({ error: 'Non autorizzato' });
    }
    await pool.query(`UPDATE media_photos SET caption=$2 WHERE id=$1`, [photo.id, req.body.caption || '']);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Purchase requests ─────────────────────────────────────────────────────────

// Richiedi acquisto foto (utente loggato → notifica al fotografo)
app.post('/api/media/photo/:id/request-purchase', requireAuth, async (req, res) => {
  try {
    const photo = await queries.getMediaPhotoById(req.params.id);
    if (!photo) return res.status(404).json({ error: 'Foto non trovata' });
    const album = await queries.getMediaAlbum(photo.album_id);
    if (!album) return res.status(404).json({ error: 'Album non trovato' });

    const requester = await queries.getUserById(req.user.id);
    const request   = await queries.createPurchaseRequest({
      media_photo_id: photo.id,
      requester_id:   req.user.id,
      message:        req.body.message || '',
    });

    // Recupera email del fotografo (se ha account)
    if (album.media_profile_id) {
      const prof = await queries.getMediaProfileById(album.media_profile_id);
      if (prof?.user_id) {
        const photographer = await queries.getUserById(prof.user_id);
        if (photographer?.email) {
          // Log acquisto — in produzione qui si invierebbe una email
          console.log(`[purchase] Richiesta da ${requester.email} al fotografo ${photographer.email} per foto ${photo.id} — album "${album.title}"`);
          // TODO: integrare invio email (es. SendGrid/Nodemailer)
        }
      }
    }

    res.json({ ok: true, request });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Richiesta acquisto tramite URL foto (da carousel — non richiede ID DB)
app.post('/api/media/photo/by-url/request-purchase', requireAuth, async (req, res) => {
  try {
    const { src, album_title, photographer_name, message } = req.body;
    if (!src) return res.status(400).json({ error: 'URL foto mancante' });
    const requester = await queries.getUserById(req.user.id);

    // Cerca il profilo media del fotografo tramite display_name
    const profiles = await queries.getApprovedMediaProfiles();
    const profile  = profiles.find(p => p.display_name === photographer_name);
    let photographerEmail = null;
    let photographerUserId = null;
    if (profile?.user_id) {
      const photographer = await queries.getUserById(profile.user_id);
      photographerEmail  = photographer?.email || null;
      photographerUserId = profile.user_id;
    }

    const requesterLabel = requester.display_name || requester.email;
    const notifBody = `${requesterLabel} vuole acquistare una tua foto dall'album "${album_title}".\nMessaggio: ${message || '—'}\nContatto: ${requester.email}`;

    await sendNotification({
      user_id:       photographerUserId,
      type:          'purchase_request',
      push:          { url: '/#/profilo' },
      title:         `🛒 Richiesta acquisto foto`,
      body:          notifBody,
      data:          { src, album_title, photographer_name, requester_email: requester.email, requester_name: requesterLabel, message },
      email_to:      photographerEmail,
      email_subject: `[ItaliacritResultati] Richiesta acquisto foto — "${album_title}"`,
      email_html: `
        <h2 style="color:#e65c00;margin-top:0">🛒 Nuova richiesta di acquisto foto</h2>
        <p><strong>${requesterLabel}</strong> è interessato/a ad acquistare una tua foto.</p>
        <table style="border-collapse:collapse;width:100%;margin:16px 0">
          <tr style="background:#f9f9f9"><td style="padding:8px 12px;color:#666;width:120px">Album</td>
              <td style="padding:8px 12px"><strong>${album_title}</strong></td></tr>
          <tr><td style="padding:8px 12px;color:#666">Messaggio</td>
              <td style="padding:8px 12px">${message || '<em>—</em>'}</td></tr>
          <tr style="background:#f9f9f9"><td style="padding:8px 12px;color:#666">Email contatto</td>
              <td style="padding:8px 12px"><a href="mailto:${requester.email}">${requester.email}</a></td></tr>
        </table>`,
    });

    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Admin: Social Post Queue ──────────────────────────────────────────────────

app.get('/api/admin/social/queue', requireAdmin, async (req, res) => {
  try { res.json({ queue: await readSocialQueue() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Pubblica su Facebook (con eventuale caption modificata dall'admin)
app.post('/api/admin/social/:id/approve', requireAdmin, async (req, res) => {
  try {
    const queue = await readSocialQueue();
    const idx = queue.findIndex(p => p.id === req.params.id);
    if (idx < 0) return res.status(404).json({ error: 'Post non trovato' });
    const post = queue[idx];
    const finalCaption = ((req.body.caption || post.caption) + '').trim();
    const fbResult = await postGaraLinkToFacebook(post, finalCaption);
    queue[idx] = { ...post, caption: finalCaption, status: 'posted', fb_post_id: fbResult.id || fbResult.post_id || null, posted_at: new Date().toISOString() };
    await writeSocialQueue(queue);
    res.json({ ok: true, fb: fbResult });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/social/:id/reject', requireAdmin, async (req, res) => {
  try {
    const queue = await readSocialQueue();
    const idx = queue.findIndex(p => p.id === req.params.id);
    if (idx < 0) return res.status(404).json({ error: 'Post non trovato' });
    queue[idx].status = 'rejected';
    await writeSocialQueue(queue);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Rigenera la caption con Claude
app.post('/api/admin/social/:id/regenerate', requireAdmin, async (req, res) => {
  try {
    const queue = await readSocialQueue();
    const idx = queue.findIndex(p => p.id === req.params.id);
    if (idx < 0) return res.status(404).json({ error: 'Post non trovato' });
    const post = queue[idx];
    const media = await _socialMediaFor(post.gara_id);
    let caption = null;
    try { caption = await _generateAndStoreGaraNarrative(post.gara_id, { fresh: true }); } catch (e) { console.warn('[social] racconto AI non disponibile:', e.message); }
    if (!caption) caption = await generateSocialCaption({ nome_gara: post.gara_name, winner_label: post.winner, category: post.category, winner_team: post.winner_team, date: post.date, link: post.link });
    caption = _withCredit(caption, media.credit);
    queue[idx] = { ...post, caption, photo_url: media.photo_url, status: 'pending' };
    await writeSocialQueue(queue);
    res.json({ ok: true, caption });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Instagram: collegamento all'account professionale della Pagina + impostazioni ─────────
// Instagram si pubblica dalla stessa app Meta di Facebook: serve un account Instagram PROFESSIONALE collegato
// alla Pagina e i permessi instagram_basic + instagram_content_publish nel token (FB_PAGE_TOKEN).
const SOCIAL_IG_KEY = 'social_instagram';
const IG_DEFAULTS = { feed: false, story: false, hashtags: '#ciclismo #ciclismogiovanile #ItaliaCyclingStats #juniores #allievi #esordienti', link_line: 'Risultati completi sul sito: link nel profilo', credit: true };
async function readSocialIg() {
  let v = null;
  if (supabase) {
    const { data } = await supabase.from('kv_store').select('value').eq('key', SOCIAL_IG_KEY).maybeSingle();
    v = data && data.value;
  } else {
    try { v = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/social-instagram.json'), 'utf8')); } catch { v = null; }
  }
  return { ...IG_DEFAULTS, ...(v || {}) };
}
async function writeSocialIg(obj) {
  if (supabase) {
    const { error } = await supabase.from('kv_store').upsert({ key: SOCIAL_IG_KEY, value: obj, updated_at: new Date().toISOString() });
    if (error) throw new Error('Supabase write error: ' + error.message);
    return;
  }
  fs.writeFileSync(path.join(__dirname, '../data/social-instagram.json'), JSON.stringify(obj, null, 2));
}
// Account Instagram gestiti: ICS (FB_PAGE_ID/FB_PAGE_TOKEN) e, se configurato, Toscana Crit
// (FB_PAGE_ID_TOSCANA/FB_PAGE_TOKEN_TOSCANA = Pagina Facebook a cui e' collegato il suo Instagram).
function _igAccounts() {
  const list = [];
  if (_fbConfigured()) list.push({ key: 'ics', label: 'ICS', pageId: process.env.FB_PAGE_ID, token: process.env.FB_PAGE_TOKEN });
  if (process.env.FB_PAGE_ID_TOSCANA && process.env.FB_PAGE_TOKEN_TOSCANA) list.push({ key: 'toscana', label: 'Toscana Crit', pageId: process.env.FB_PAGE_ID_TOSCANA, token: process.env.FB_PAGE_TOKEN_TOSCANA });
  return list;
}
const _igAcc = key => _igAccounts().find(a => a.key === (key || 'ics')) || null;
let _igStatusCache = {};
let _igLastLinked = {};
async function instagramStatus(force, accKey = 'ics') {
  const acc = _igAcc(accKey);
  if (!acc) return { state: 'no_fb' };
  const hit = _igStatusCache[accKey];
  if (!force && hit && hit.v && Date.now() - hit.ts < 60000) return hit.v;
  const tk = encodeURIComponent(acc.token);
  let out;
  try {
    const r = await fetch(`https://graph.facebook.com/v19.0/${acc.pageId}?fields=instagram_business_account%7Bid,username,name,profile_picture_url,followers_count,media_count%7D&access_token=${tk}`, { signal: AbortSignal.timeout(12000) });
    const j = await r.json();
    if (j.error) out = { state: 'error', message: j.error.message, code: j.error.code };
    else if (!j.instagram_business_account) out = { state: 'not_linked' };
    else {
      const ig = j.instagram_business_account;
      out = { state: 'linked', ig };
      // il permesso di pubblicazione si verifica con la quota di pubblicazione dell'account
      try {
        const q = await fetch(`https://graph.facebook.com/v19.0/${ig.id}/content_publishing_limit?fields=quota_usage,config&access_token=${tk}`, { signal: AbortSignal.timeout(12000) });
        const qj = await q.json();
        if (qj.error) out.publish = { ok: false, message: qj.error.message, code: qj.error.code };
        else { const d = (qj.data && qj.data[0]) || {}; out.publish = { ok: true, used: d.quota_usage || 0, total: (d.config && d.config.quota_total) || 100 }; }
      } catch (e) { out.publish = { ok: false, message: e.message }; }
    }
  } catch (e) { out = { state: 'error', message: e.message }; }
  _igStatusCache[accKey] = { ts: Date.now(), v: out };
  if (out.state === 'linked') _igLastLinked[accKey] = out;
  return out;
}
app.get('/api/admin/social/instagram', requireAdmin, async (req, res) => {
  try {
    const force = req.query.force === '1';
    const accounts = [];
    for (const a of _igAccounts()) accounts.push({ key: a.key, label: a.label, status: await instagramStatus(force, a.key) });
    res.json({ status: accounts.find(a => a.key === 'ics')?.status || { state: 'no_fb' }, accounts, toscana_configured: accounts.some(a => a.key === 'toscana'), settings: await readSocialIg(), fb_configured: _fbConfigured() });
  }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/social/instagram', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const cur = await readSocialIg();
    const next = {
      feed: b.feed != null ? !!b.feed : cur.feed,
      story: b.story != null ? !!b.story : cur.story,
      hashtags: b.hashtags != null ? String(b.hashtags).slice(0, 600) : cur.hashtags,
      link_line: b.link_line != null ? String(b.link_line).slice(0, 200) : cur.link_line,
      credit: b.credit != null ? !!b.credit : cur.credit,
      updated_at: new Date().toISOString(),
    };
    await writeSocialIg(next);
    res.json({ ok: true, settings: next });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Interruttore "pubblica automaticamente su Facebook\"
app.get('/api/admin/social/auto', requireAdmin, async (req, res) => {
  try { const cfg = await readSocialAuto(); res.json({ enabled: !!cfg.enabled, fb_configured: _fbConfigured(), max_per_run: SOCIAL_AUTO_MAX_PER_RUN, max_per_day: SOCIAL_AUTO_MAX_PER_DAY, last: await _kvGet('social_auto_last').catch(() => null) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/social/auto', requireAdmin, async (req, res) => {
  try {
    const enabled = !!(req.body && req.body.enabled);
    if (enabled && !_fbConfigured()) return res.status(400).json({ error: 'Facebook non configurato: mancano FB_PAGE_ID e FB_PAGE_TOKEN su Render' });
    await writeSocialAuto({ enabled, updated_at: new Date().toISOString(), by: req.user && req.user.id });
    res.json({ ok: true, enabled });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// Pubblica adesso i post in attesa (stessi limiti dell'automatico), anche con l'interruttore spento
app.post('/api/admin/social/publish-pending', requireAdmin, async (req, res) => {
  try {
    if (!_fbConfigured()) return res.status(400).json({ error: 'Facebook non configurato' });
    res.json({ ok: true, ...(await publishPendingSocialAuto({ force: true })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Arretrato del ciclocross su Facebook (05/12/2026) ──────────────────────────────────────────────────────────────
// Un post per ogni categoria di ogni gara gia corsa nella stagione. Si accoda tutto (senza pubblicare) e poi, solo se
// l'admin lo accende, esce UN post ogni SOCIAL_ARRETRATO_MIN minuti tra le 7 e le 23 (ora italiana), dal piu vecchio.
// Il testo (racconto AI) si scrive al momento di pubblicare, uno alla volta; prima di ogni post si controlla la pagina.
const SOCIAL_ARRETRATO_MIN = 15;   // velocita predefinita; l'admin la sceglie dal pannello tra 1, 2, 5 e 15 minuti
const _ARRETRATO_PASSI = [1, 2, 5, 15];
const _dalGiorno = st => (/^\d{4}-\d{2}-\d{2}$/.test(String(st && st.dal || '')) ? st.dal : '');
const _daPubblicare = (p, st) => p.arretrato && p.status === 'pending' && (!_dalGiorno(st) || String(p.date || '') >= _dalGiorno(st));
const _ogniMin = st => (_ARRETRATO_PASSI.includes(Number(st && st.ogni_min)) ? Number(st.ogni_min) : SOCIAL_ARRETRATO_MIN);
async function _cxVincitoriStagione() {
  const cx = await _cxDati();
  const out = new Map();
  for (const r of (cx?.rows || [])) if (Number(r.posizione) === 1 && r.gara_id && !out.has(r.gara_id)) out.set(r.gara_id, r);
  return [...out.values()].sort((a, b) => String(a.data).localeCompare(String(b.data)) || String(a.gara_id).localeCompare(String(b.gara_id)));
}
app.post('/api/admin/social/cx-arretrato', requireAdmin, async (req, res) => {
  try {
    const ieri = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    const queue = await readSocialQueue(), gia = new Set(queue.map(p => p.gara_id));
    let aggiunti = 0;
    for (const r of await _cxVincitoriStagione()) {
      const d = String(r.data || '').slice(0, 10);
      if (!d || d >= ieri || gia.has(r.gara_id)) continue;   // oggi e ieri li accoda gia il giro normale
      queue.push({
        id: `${r.gara_id}_${Date.now()}_${aggiunti}`, created_at: new Date().toISOString(), gara_id: r.gara_id,
        gara_name: r.nome_gara || r.gara_id, winner: `${r.cognome || ''} ${r.nome || ''}`.trim(), category: `${r.categoria || ''}${r.genere === 'F' ? ' donne' : ''}`,
        winner_team: r.team || '', date: d, caption: '', photo_url: `${API_BASE_URL}/api/og-image/gara/${encodeURIComponent(r.gara_id)}`,
        status: 'pending', arretrato: true, disciplina: 'ciclocross',
      });
      aggiunti++;
    }
    await writeSocialQueue(queue);
    res.json({ ok: true, aggiunti });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/admin/social/cx-arretrato', requireAdmin, async (req, res) => {
  try {
    const queue = (await readSocialQueue()).filter(p => p.arretrato);
    const st = await kvRead('social_arretrato', {});
    const attesa = queue.filter(p => _daPubblicare(p, st));
    const saltati = queue.filter(p => p.status === 'pending' && !_daPubblicare(p, st)).length;
    // anteprima dei prossimi 5 (05/12/2026): grafica e testo come usciranno; se il resoconto non c'e ancora lo si prepara
    // in sottofondo (uno per gara, con l'AI) e compare al prossimo caricamento
    const anteprima = await Promise.all(attesa.slice(0, 5).map(async q => {
      let testo = String(q.caption || '').trim();
      if (!testo) {
        const st = await queries.getGaraNarrative(q.gara_id).catch(() => null);
        if (st && st.text) testo = st.text; else _scheduleGaraNarrativeGeneration(q.gara_id);
      }
      const media = testo ? await _socialMediaFor(q.gara_id).catch(() => ({})) : {};
      return { gara_id: q.gara_id, gara: q.gara_name, categoria: q.category, vincitore: q.winner, data: q.date,
        immagine: `${API_BASE_URL}/api/og-image/gara/${encodeURIComponent(q.gara_id)}`, testo: testo ? _withCredit(testo, media.credit) : null };
    }));
    res.json({
      anteprima,
      attivo: !!st.attivo, ogni_min: _ogniMin(st), passi: _ARRETRATO_PASSI, dal: _dalGiorno(st), saltati, ultimo: st.ultimo || null, ultimo_errore: st.errore || null,
      in_coda: attesa.length, pubblicati: queue.filter(p => p.status === 'posted').length, errori: queue.filter(p => p.status === 'errore').length,
      disponibili: (await _cxVincitoriStagione()).length,
      prossimi: attesa.slice(0, 10).map(p => ({ gara: p.gara_name, categoria: p.category, vincitore: p.winner, data: p.date, gara_id: p.gara_id })),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/social/cx-arretrato/stato', requireAdmin, async (req, res) => {
  try {
    const st = await kvRead('social_arretrato', {});
    const attivo = req.body && 'attivo' in req.body ? !!req.body.attivo : !!st.attivo;
    if (attivo && !_fbConfigured()) return res.status(400).json({ error: 'Facebook non configurato' });
    const ogni = req.body && _ARRETRATO_PASSI.includes(Number(req.body.ogni_min)) ? Number(req.body.ogni_min) : _ogniMin(st);
    const dal = req.body && 'dal' in req.body ? (/^\d{4}-\d{2}-\d{2}$/.test(String(req.body.dal)) ? req.body.dal : '') : _dalGiorno(st);
    await kvWrite('social_arretrato', { ...st, attivo, ogni_min: ogni, dal, cambiato: new Date().toISOString(), da: req.user && req.user.id });
    res.json({ ok: true, attivo, ogni_min: ogni, dal });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
let _arretratoInCorso = false;
// 05/12/2026: gare gia mandate a Facebook da questo server (gara_id -> ora). Se la coda non si salva (database lento)
// o Facebook risponde con un errore dopo aver creato il post, la gara non si ripubblica: col database bloccato
// lo stesso post era uscito 3 volte
const _arretratoInviati = new Map();
const _ARRETRATO_PAUSA_ERRORE = 15 * 60e3;   // dopo un errore di Facebook si riprova solo dopo 15 minuti e dopo aver riletto la pagina
async function _pubblicaArretrato() {
  if (_arretratoInCorso || !_fbConfigured()) return;
  const ora = Number(new Intl.DateTimeFormat('it-IT', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Europe/Rome' }).format(new Date()));
  if (ora < 7 || ora >= 23) return;
  const st = await kvRead('social_arretrato', {});
  if (!st.attivo || (st.ultimo && Date.now() - Date.parse(st.ultimo) < _ogniMin(st) * 60e3 - 20000)) return;
  _arretratoInCorso = true;
  // l'attesa si conta dall'INIZIO del giro: il resoconto AI e la lettura di Facebook richiedono qualche secondo e,
  // contandola dalla fine, con il controllo ogni 60 s un passo da 2 minuti diventava di 3
  const inizio = new Date().toISOString();
  try {
    const queue = await readSocialQueue();
    const i = queue.findIndex(p => _daPubblicare(p, st) && !(p.riprova_dopo && Date.parse(p.riprova_dopo) > Date.now()));
    if (i < 0) { await kvWrite('social_arretrato', { ...st, attivo: false, finito: new Date().toISOString() }); return; }   // finito: si spegne
    const q = queue[i];
    const fp = await fetchFbPagePosts({ fresh: true });
    if (!fp) { await kvWrite('social_arretrato', { ...st, errore: 'non riesco a leggere la pagina Facebook: riprovo al prossimo giro' }); return; }
    fp._own = new Map(queue.filter(x => x.fb_post_id).map(x => [String(x.fb_post_id), x.gara_id]));
    if (_arretratoInviati.has(q.gara_id)) { queue[i] = { ...q, status: 'posted', posted_at: _arretratoInviati.get(q.gara_id) }; await writeSocialQueue(queue); return; }
    const gia = fbPostFor(q, fp);
    if (gia) { queue[i] = { ...q, status: 'posted', fb_existing: true, posted_at: gia.created || new Date().toISOString() }; await writeSocialQueue(queue); return; }   // gia sulla pagina: si passa al prossimo giro senza consumare l'attesa
    let caption = String(q.caption || '').trim();
    // prima il resoconto gia salvato (lo stesso mostrato nell'anteprima del pannello), poi uno nuovo
    if (!caption) caption = ((await queries.getGaraNarrative(q.gara_id).catch(() => null)) || {}).text || '';
    if (!caption) caption = await _generateAndStoreGaraNarrative(q.gara_id, {}).catch(() => null) || '';
    if (!caption) caption = `🏁 ${q.gara_name}\n🥇 ${q.winner}${q.category ? ' — ' + q.category : ''}${q.winner_team ? ' (' + q.winner_team + ')' : ''}\n📅 ${q.date}\n#ciclocross #ciclismo`;
    const media = await _socialMediaFor(q.gara_id).catch(() => ({}));
    caption = _withCredit(caption, media.credit);
    try {
      const fb = await postGaraLinkToFacebook(q, caption);
      _arretratoInviati.set(q.gara_id, new Date().toISOString());
      queue[i] = { ...q, caption, status: 'posted', auto: true, error: null, fb_post_id: fb.id || fb.post_id || null, posted_at: new Date().toISOString() };
      _fbFeedCache = { ts: 0, posts: null };
      await kvWrite('social_arretrato', { ...st, ultimo: inizio, errore: null });
    } catch (e) {
      // grafica o pagina non pronte (sito lento): si riprova al giro dopo senza consumare i 3 tentativi
      const tentativi = (q.tentativi || 0) + (/resta in coda/.test(String(e.message || e)) ? 0 : 1);
      // un errore di Facebook puo arrivare anche quando il post e stato creato: prima di riprovare si aspetta che compaia
      // tra i post della pagina (controllo fbPostFor all'inizio del giro)
      const daFacebook = !/resta in coda/.test(String(e.message || e));
      queue[i] = { ...q, caption, tentativi, error: String(e.message || e).slice(0, 200), status: tentativi >= 3 ? 'errore' : 'pending',
        riprova_dopo: daFacebook ? new Date(Date.now() + _ARRETRATO_PAUSA_ERRORE).toISOString() : null };
      await kvWrite('social_arretrato', { ...st, ultimo: inizio, errore: String(e.message || e).slice(0, 200) });
    }
    await writeSocialQueue(queue);
  } catch (e) { console.warn('[social] arretrato:', e.message); }
  finally { _arretratoInCorso = false; }
}
if (process.env.RENDER) setInterval(() => _pubblicaArretrato().catch(() => {}), 60 * 1000);

// Pubblicazione da pagina gara (pulsante admin): stato/anteprima e invio del singolo post
async function _garaSocialInfo(garaId) {
  const resultsRaw = (await readDataJsonFromGH('results_raw.json')) || [];
  let rows = resultsRaw.filter(r => r.gara_id === garaId);
  // le gare di ciclocross non sono in results_raw.json: senza nome e data il controllo "gia pubblicata"
  // (fbPostFor) confronta solo le parole del nome e scambia per doppione ogni gara con lo stesso organizzatore
  if (!rows.length) rows = await _cxRigheGara(garaId).catch(() => []);
  const w = rows.find(r => Number(r.posizione) === 1) || rows[0] || {};
  return { gara_name: w.nome_gara || garaId, winner: `${w.cognome || ''} ${w.nome || ''}`.trim(), category: w.categoria || '', winner_team: w.team || '', date: String(w.data || '').slice(0, 10) };
}
async function _cxRigheGara(id) {
  // stagione corrente con gli ordini d'arrivo inseriti a mano, poi tutte le stagioni
  const d = await _datiGara(id, [], []).catch(() => null);
  let rows = ((d && d.resultsRaw) || []).filter(r => r.gara_id === id);
  if (rows.length) return rows;
  const tutte = await _cxTutte();
  rows = tutte.filter(r => r.gara_id === id);
  return rows.length ? rows : tutte.filter(r => String(r.gara_id).startsWith(id + '_'));
}
// se i dati non danno la data della gara, nome e data dalla voce in coda social (se c'e)
function _infoDaCoda(info, queue, id) {
  if (info.date) return info;
  const q = (queue || []).find(p => p.gara_id === id && p.date);
  return q ? { ...info, gara_name: q.gara_name || info.gara_name, date: String(q.date).slice(0, 10) } : info;
}
app.get('/api/admin/social/gara/:id', requireAdmin, async (req, res) => {
  try {
    const id = req.params.id;
    const queue = await readSocialQueue();
    const info = _infoDaCoda(await _garaSocialInfo(id), queue, id);
    const mine = queue.filter(p => p.gara_id === id);
    const done = mine.find(p => p.status === 'posted');
    if (done) return res.json({ fb_configured: _fbConfigured(), posted: true, posted_at: done.posted_at || null });
    let checkFailed = false;
    if (_fbConfigured()) {
      const fp = await fetchFbPagePosts({ fresh: true });
      if (!fp) checkFailed = true;
      const hit = fbPostFor({ gara_id: id, gara_name: info.gara_name, date: info.date }, fp);
      if (hit) return res.json({ fb_configured: true, posted: true, posted_at: hit.created || null, existing: true });
    }
    const media = await _socialMediaFor(id);
    const pending = mine.find(p => p.status === 'pending');
    let caption = pending && pending.caption;
    if (!caption) {
      const stored = await queries.getGaraNarrative(id).catch(() => null);
      caption = (stored && stored.text) || await _generateAndStoreGaraNarrative(id, {}).catch(() => null);
    }
    if (!caption) caption = await generateSocialCaption({ nome_gara: info.gara_name, winner_label: info.winner, category: info.category, winner_team: info.winner_team, date: info.date, link: `${SITE_URL}/gara/${encodeURIComponent(id)}` });
    res.json({ fb_configured: _fbConfigured(), posted: false, check_failed: checkFailed, caption: _withCredit(caption, media.credit), link: `${SITE_URL}/gara/${encodeURIComponent(id)}` });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/social/gara/:id/publish', requireAdmin, async (req, res) => {
  try {
    if (!_fbConfigured()) return res.status(400).json({ error: 'Facebook non configurato' });
    const id = req.params.id;
    const caption = String((req.body && req.body.caption) || '').trim();
    if (!caption) return res.status(400).json({ error: 'Testo vuoto' });
    const info = _infoDaCoda(await _garaSocialInfo(id), await readSocialQueue(), id);
    const fp = await fetchFbPagePosts({ fresh: true });
    if (!fp) return res.status(409).json({ error: 'Non riesco a leggere i post della pagina Facebook: per evitare doppioni non pubblico. Riprova tra poco.' });
    if (fbPostFor({ gara_id: id, gara_name: info.gara_name, date: info.date }, fp)) return res.status(409).json({ error: 'Questa gara risulta già pubblicata sulla pagina Facebook.', already: true });
    const fb = await postGaraLinkToFacebook({ gara_id: id }, caption);
    _fbFeedCache = { ts: 0, posts: null };
    const queue = await readSocialQueue();
    const entry = { ...info, gara_id: id, caption, link: `${SITE_URL}/gara/${encodeURIComponent(id)}`, status: 'posted', manual: true, fb_post_id: fb.id || fb.post_id || null, posted_at: new Date().toISOString() };
    const idx = queue.findIndex(p => p.gara_id === id && p.status === 'pending');
    if (idx >= 0) queue[idx] = { ...queue[idx], ...entry };
    else queue.push({ id: `${id}_${Date.now()}`, created_at: new Date().toISOString(), photo_url: null, ...entry });
    await writeSocialQueue(queue);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Trigger manuale accodamento post social (utile per test)
app.post('/api/admin/social/queue-now', requireAdmin, async (req, res) => {
  try {
    await queueSocialPostsForToday();
    const queue = await readSocialQueue();
    res.json({ ok: true, total: queue.length, pending: queue.filter(p => p.status === 'pending').length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Condivisione foto su profilo atleta tramite URL
app.post('/api/media/photo/by-url/share', requireAuth, async (req, res) => {
  try {
    const { src, album_title, photographer_name } = req.body;
    if (!src) return res.status(400).json({ error: 'URL foto mancante' });

    // Cerca la foto nel DB per url o ext_url
    const row = await rawQuery(
      `SELECT mp.id, mp.album_id FROM media_photos mp WHERE mp.ext_url = $1 OR (mp.filename IS NOT NULL AND $1 LIKE '%' || mp.filename || '%') LIMIT 1`,
      [src]
    ).then(r => r.rows[0]);
    const athleteProfile = await queries.getAthleteProfile(req.user.id);
    if (row) {
      await queries.createAthleteShare({
        media_photo_id:     row.id,
        athlete_profile_id: athleteProfile?.id || null,
        user_id:            req.user.id,
      });
    }

    // Notifica al fotografo (se ha account)
    if (photographer_name) {
      const sharer      = await queries.getUserById(req.user.id);
      const profiles    = await queries.getApprovedMediaProfiles();
      const profile     = profiles.find(p => p.display_name === photographer_name);
      if (profile?.user_id) {
        const photographer    = await queries.getUserById(profile.user_id);
        const sharerLabel     = sharer.display_name || sharer.email;
        const albumLabel      = album_title ? `dall'album "${album_title}"` : '';
        const notifBody       = `${sharerLabel} ha condiviso una tua foto ${albumLabel} sul proprio profilo atleta.`;
        await sendNotification({
          user_id:       profile.user_id,
          type:          'photo_shared',
          push:          { url: '/#/profilo' },
          title:         `📌 Foto condivisa sul profilo atleta`,
          body:          notifBody,
          data:          { src, album_title, sharer_email: sharer.email, sharer_name: sharerLabel },
          email_to:      photographer?.email,
          email_subject: `[ItaliacritResultati] Un atleta ha condiviso una tua foto`,
          email_html: `
            <h2 style="color:#2563eb;margin-top:0">📌 Foto condivisa sul profilo atleta</h2>
            <p><strong>${sharerLabel}</strong> ha condiviso una tua foto ${albumLabel} sul proprio profilo atleta di ItaliacritResultati.</p>`,
        });
      }
    }

    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Lista richieste acquisto per il fotografo loggato
app.get('/api/media/purchase-requests', requireMediaOrAdmin, async (req, res) => {
  try {
    const profile = req.user.role === 'admin'
      ? { id: req.query.profile_id }
      : await queries.getMediaProfileByUser(req.user.id);
    if (!profile) return res.status(404).json({ error: 'Profilo non trovato' });
    const requests = await queries.getPurchaseRequestsForPhotographer(profile.id);
    res.json({ requests });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Athlete shares ─────────────────────────────────────────────────────────────

// Atleta condivide una foto sul proprio profilo
app.post('/api/media/photo/:id/share', requireAuth, async (req, res) => {
  try {
    const photo = await queries.getMediaPhotoById(req.params.id);
    if (!photo) return res.status(404).json({ error: 'Foto non trovata' });
    const athleteProfile = await queries.getAthleteProfile(req.user.id);
    await queries.createAthleteShare({
      media_photo_id:     photo.id,
      athlete_profile_id: athleteProfile?.id || null,
      user_id:            req.user.id,
    });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Notifications API ─────────────────────────────────────────────────────────

// Lista notifiche (max 50, più recenti prima)
app.get('/api/notifications', requireAuth, async (req, res) => {
  try {
    const notifications = await queries.getNotificationsForUser(req.user.id, 50);
    res.json({ notifications });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Conteggio non lette (usato dal polling frontend)
app.get('/api/notifications/count', requireAuth, async (req, res) => {
  try {
    const row = await queries.countUnreadNotifications(req.user.id);
    res.json({ count: row?.count || 0 });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Segna tutte come lette (chiamato all'apertura del pannello)
app.patch('/api/notifications/read-all', requireAuth, async (req, res) => {
  try {
    await queries.markAllNotificationsRead(req.user.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Segna una come letta
app.patch('/api/notifications/:id/read', requireAuth, async (req, res) => {
  try {
    await queries.markNotificationRead(req.params.id, req.user.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Elimina una notifica
app.delete('/api/notifications/:id', requireAuth, async (req, res) => {
  try {
    await queries.deleteNotification(req.params.id, req.user.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Admin: seed xpix → media albums ──────────────────────────────────────────
app.post('/api/admin/media/seed-xpix', requireAdmin, async (req, res) => {
  try {
    // 1. Crea (o trova) profilo "xpix.it" — utente_id NULL = profilo di sistema
    let xpixProfile = await rawQuery(`SELECT * FROM media_profiles WHERE user_id IS NULL AND display_name = 'xpix.it' LIMIT 1`).then(r => r.rows[0]);
    if (!xpixProfile) {
      const r = await rawQuery(
        `INSERT INTO media_profiles (user_id, display_name, bio, website, instagram, status)
         VALUES (NULL, 'xpix.it', 'Fotografia ciclismo agonistico italiano', 'https://www.xpix.it', 'xpix.it', 'active')
         RETURNING *`
      );
      xpixProfile = r.rows[0];
    }

    // 2. Leggi xpix_queue da Supabase per avere le foto complete degli album
    const xpixQueue = await readXpixQueue();
    const xpixPhotos = await readXpixPhotos();

    // Mappa slug → item di coda (con photos[])
    const queueBySlug = {};
    for (const item of xpixQueue) {
      if (item.album_slug && item.photos?.length) queueBySlug[item.album_slug] = item;
    }

    const force = !!req.body?.force; // force=true → ignora gallery_deleted
    let created = 0, skipped = 0;
    for (const [gara_id, xpixEntry] of Object.entries(xpixPhotos)) {
      const slug = xpixEntry.album_slug;
      if (!slug) { skipped++; continue; }
      if (xpixEntry.gallery_deleted && !force) { skipped++; continue; }

      // Salta se album già presente
      const existing = await rawQuery(
        `SELECT id FROM media_albums WHERE media_profile_id=$1 AND gara_id=$2 LIMIT 1`,
        [xpixProfile.id, gara_id]
      ).then(r => r.rows[0]);
      if (existing) { skipped++; continue; }

      // Crea album
      const album = await queries.createMediaAlbum({
        media_profile_id: xpixProfile.id,
        gara_id,
        title: xpixEntry.album_name || slug,
        description: '',
      });

      // Aggiungi le foto: usa photos[] dalla queue se disponibili, altrimenti solo la foto hero
      const photoUrls = queueBySlug[slug]?.photos?.length
        ? queueBySlug[slug].photos
        : [xpixEntry.url];

      let ord = 0;
      for (const url of photoUrls) {
        await queries.addMediaPhoto({ album_id: album.id, filename: null, ext_url: url, caption: '', ord: ord++ });
      }
      created++;
    }

    res.json({ ok: true, created, skipped, profile_id: xpixProfile.id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Messaging API ─────────────────────────────────────────────────────────────

// Dal 29/11/2026 i nuovi messaggi erano sospesi in attesa delle regole (blocco,
// segnalazione, tutela dei minori), arrivate il 09/12/2026. Si accendono con
// MESSAGGI_ATTIVI=1 su Render oppure dal pannello admin (kv_store 'messaggi_attivi').
// Le conversazioni esistenti restano sempre leggibili.
const MESSAGGI_ATTIVI = process.env.MESSAGGI_ATTIVI === '1';
let _msgAccesiCache = { v: false, scade: 0 };
async function _messaggiAccesi() {
  if (MESSAGGI_ATTIVI) return true;
  if (_msgAccesiCache.scade > Date.now()) return _msgAccesiCache.v;
  let v = false;
  try {
    if (supabase) {
      const { data } = await supabase.from('kv_store').select('value').eq('key', 'messaggi_attivi').maybeSingle();
      v = !!(data && data.value && data.value.attivi === true);
    }
  } catch (e) { console.warn('[messaggi] stato non leggibile:', e.message); }
  _msgAccesiCache = { v, scade: Date.now() + 60 * 1000 };
  return v;
}
async function _messaggiSospesi(res) {
  if (await _messaggiAccesi()) return false;
  res.status(403).json({ error: 'I messaggi sono sospesi per ora.', sospesi: true });
  return true;
}
// Testo dell'utente dentro l'HTML dell'email di avviso.
function _escHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function _emailMessaggio(senderLabel, body) {
  return `
          <h2 style="color:#2563eb;margin-top:0">✉ Nuovo messaggio</h2>
          <p>Hai ricevuto un messaggio da <strong>${_escHtml(senderLabel)}</strong>:</p>
          <blockquote style="border-left:3px solid #2563eb;margin:16px 0;padding:8px 16px;background:#f0f4ff;border-radius:0 6px 6px 0">
            ${_escHtml(body).replace(/\r?\n/g, '<br/>')}
          </blockquote>`;
}

// ── Regole dei messaggi (09/12/2026) ──
const MSG_MAX_CARATTERI = 2000, MSG_MAX_ORA = 30, MSG_MAX_CONV_GIORNO = 10;
// Minore: un anno di nascita conosciuto dice meno di 18 anni. Chi ha una scheda atleta
// collegata ma nessun anno conosciuto si tratta come minore (quasi tutti i corridori del sito lo sono).
function _eMinore(eta, annoOggi) {
  const anni = ((eta && eta.anni) || []).map(Number).filter(a => a > 1900 && a <= annoOggi);
  if (anni.length) return anni.some(a => annoOggi - a < 18);
  return !!(eta && eta.atleta);
}
// Decide se si può scrivere: null = sì, altrimenti { codice, motivo } da mostrare a chi scrive.
// s: dati da datiRegoleMessaggi + mitt_minore/dest_minore; nuova: si apre una conversazione; lunghezza del testo.
function _regoleMessaggio(s, nuova, lunghezza) {
  const no = (codice, motivo) => ({ codice, motivo });
  if (!s || !s.dest_esiste) return no('utente', 'Utente non trovato.');
  const admin = s.mitt_role === 'admin';
  if (s.mitt_vietati && !admin) return no('vietato', 'Il tuo account non può più inviare messaggi. Per chiarimenti scrivi a info@italiacyclingstats.com.');
  if (!s.mitt_verificata && !admin) return no('email', 'Per scrivere messaggi devi prima confermare il tuo indirizzo email.');
  if (s.blocco_da_mitt) return no('bloccato-da-te', 'Hai bloccato questo utente: sbloccalo per scrivergli.');
  if (s.blocco_da_dest && !admin) return no('bloccato', 'Non puoi scrivere a questo utente.');
  if (s.dest_minore && !admin && !s.dest_ha_scritto) return no('minore', 'Per tutelare i minori non puoi scrivere per primo a questo utente: potrai rispondergli se ti scrive lui.');
  if (lunghezza > MSG_MAX_CARATTERI) return no('lungo', `Il messaggio è troppo lungo (massimo ${MSG_MAX_CARATTERI} caratteri).`);
  if (!admin && (s.msg_ultima_ora || 0) >= MSG_MAX_ORA) return no('troppi', 'Hai inviato troppi messaggi nell\'ultima ora: riprova più tardi.');
  if (!admin && nuova && (s.conv_nuove_oggi || 0) >= MSG_MAX_CONV_GIORNO) return no('troppe-conv', 'Hai iniziato troppe conversazioni oggi: riprova domani.');
  return null;
}
async function _controllaScrittura(mitt, dest, convId, nuova, lunghezza) {
  const anno = new Date().getFullYear();
  const [s, etaDest] = await Promise.all([queries.datiRegoleMessaggi(mitt, dest, convId), queries.etaUtente(dest)]);
  if (s) s.dest_minore = _eMinore(etaDest, anno);
  return _regoleMessaggio(s, nuova, lunghezza);
}

app.get('/api/messages/stato', requireAuth, async (req, res) => res.json({ attivi: await _messaggiAccesi() }));

// Ricerca utenti registrati per display_name (per avviare conversazione da inbox)
app.get('/api/users/search', requireAuth, async (req, res) => {
  try {
    if (await _messaggiSospesi(res)) return;
    const q = (req.query.q || '').trim();
    if (q.length < 2) return res.json({ users: [] });
    // non compare chi ha bloccato chi cerca
    const rows = await rawQuery(
      `SELECT id, display_name, role FROM users
       WHERE id != $1 AND display_name ILIKE $2
         AND NOT EXISTS (SELECT 1 FROM message_blocks b WHERE b.blocker_id = users.id AND b.blocked_id = $1)
       ORDER BY display_name LIMIT 15`,
      [req.user.id, `%${q}%`]
    ).then(r => r.rows);
    res.json({ users: rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Lookup utente da atleta_id (per bottone "Scrivi" su profilo atleta)
app.get('/api/users/lookup', requireAuth, async (req, res) => {
  try {
    let user = null;
    if (req.query.atleta_id) {
      user = await queries.getUserByAtletaId(req.query.atleta_id);
    } else if (req.query.team_profile_id) {
      user = await queries.getUserByTeamProfileId(req.query.team_profile_id);
    } else if (req.query.team_name) {
      // Cerca tramite nome team
      const row = await rawQuery(
        `SELECT u.id, u.display_name, u.role FROM users u JOIN team_profiles tp ON tp.user_id=u.id WHERE LOWER(tp.team_name)=LOWER($1) AND tp.status='active' LIMIT 1`,
        [req.query.team_name]
      ).then(r => r.rows[0] || null);
      user = row;
    } else if (req.query.media_profile_id) {
      const prof = await queries.getMediaProfileById(req.query.media_profile_id);
      if (prof?.user_id) user = await queries.getUserById(prof.user_id);
    }
    if (!user) return res.json({ user: null });
    // Non esporre dati sensibili; si dice già qui se si può scrivere (minori, blocchi...)
    const no = user.id === req.user.id ? null : await _controllaScrittura(req.user.id, user.id, null, true, 0).catch(() => null);
    res.json({ user: { id: user.id, display_name: user.display_name, role: user.role }, puo_scrivere: !no, motivo: no ? no.motivo : null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Conteggio messaggi non letti
app.get('/api/messages/unread-count', requireAuth, async (req, res) => {
  try {
    const row = await queries.countUnreadMessages(req.user.id);
    res.json({ count: row?.count || 0 });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Lista conversazioni dell'utente loggato
app.get('/api/messages/conversations', requireAuth, async (req, res) => {
  try {
    const conversations = await queries.getConversationsForUser(req.user.id);
    res.json({ conversations });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Avvia (o trova) conversazione + invia primo messaggio
app.post('/api/messages/conversations', requireAuth, async (req, res) => {
  try {
    if (await _messaggiSospesi(res)) return;
    const { body } = req.body;
    const other_user_id = parseInt(req.body.other_user_id, 10);
    if (!other_user_id) return res.status(400).json({ error: 'other_user_id mancante' });
    if (other_user_id === req.user.id) return res.status(400).json({ error: 'Non puoi scrivere a te stesso' });
    const testo = typeof body === 'string' ? body.trim() : '';

    // conversazione già aperta: le regole guardano anche se l'altro ha già scritto
    const a = Math.min(req.user.id, other_user_id), b = Math.max(req.user.id, other_user_id);
    const esistente = await rawQuery(`SELECT id FROM conversations WHERE user_a=$1 AND user_b=$2`, [a, b]).then(r => r.rows[0] || null);
    const no = await _controllaScrittura(req.user.id, other_user_id, esistente && esistente.id, !esistente, testo.length);
    if (no) {
      // si può sempre riaprire una conversazione che esiste già, per leggerla
      if (esistente && !testo) return res.json({ ok: true, conversation_id: esistente.id, message: null, puo_scrivere: false, motivo: no.motivo });
      return res.status(403).json({ error: no.motivo, codice: no.codice });
    }

    const conv = await queries.getOrCreateConversation(req.user.id, other_user_id);
    let msg = null;
    if (testo) {
      msg = await queries.sendMessage(conv.id, req.user.id, testo);
      // Notifica al destinatario
      const sender = await queries.getUserById(req.user.id);
      const senderLabel = sender.display_name || sender.email;
      const recipient = await queries.getUserById(other_user_id);
      await sendNotification({
        user_id:       other_user_id,
        type:          'new_message',
        title:         `✉ Messaggio da ${senderLabel}`,
        body:          testo.slice(0, 200),
        data:          { conversation_id: conv.id, sender_id: req.user.id, sender_name: senderLabel },
        push:          { url: `/#/messaggi/${conv.id}` },
        email_to:      recipient?.email,
        email_subject: `[ItaliacritResultati] Nuovo messaggio da ${senderLabel}`,
        email_html: _emailMessaggio(senderLabel, testo),
      });
    }
    res.json({ ok: true, conversation_id: conv.id, message: msg });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Messaggi di una conversazione
app.get('/api/messages/conversations/:id', requireAuth, async (req, res) => {
  try {
    const conv = await queries.getConversationById(req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversazione non trovata' });
    // Verifica che l'utente faccia parte della conversazione
    if (conv.user_a !== req.user.id && conv.user_b !== req.user.id) {
      return res.status(403).json({ error: 'Accesso negato' });
    }
    const messages = await queries.getMessages(conv.id, 100);
    // Segna come letti
    await queries.markConversationRead(conv.id, req.user.id);
    // si dice al sito se si può rispondere e perché no (blocco, minori, divieto...)
    const altro = conv.user_a === req.user.id ? conv.user_b : conv.user_a;
    const accesi = await _messaggiAccesi();
    const no = accesi ? await _controllaScrittura(req.user.id, altro, conv.id, false, 0).catch(() => null) : null;
    const bloccati = await queries.bloccatiDa(req.user.id).catch(() => []);
    res.json({
      conversation: conv, messages,
      puo_scrivere: accesi && !no, motivo: !accesi ? 'I messaggi sono sospesi per ora.' : no ? no.motivo : null,
      bloccato_da_me: bloccati.some(x => x.blocked_id === altro),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Invia messaggio in conversazione esistente
app.post('/api/messages/conversations/:id/send', requireAuth, async (req, res) => {
  try {
    const conv = await queries.getConversationById(req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversazione non trovata' });
    if (conv.user_a !== req.user.id && conv.user_b !== req.user.id) {
      return res.status(403).json({ error: 'Accesso negato' });
    }
    if (await _messaggiSospesi(res)) return;
    const body = (typeof req.body.body === 'string' ? req.body.body : '').trim();
    if (!body) return res.status(400).json({ error: 'Messaggio vuoto' });

    const other_user_id = conv.user_a === req.user.id ? conv.user_b : conv.user_a;
    const no = await _controllaScrittura(req.user.id, other_user_id, conv.id, false, body.length);
    if (no) return res.status(403).json({ error: no.motivo, codice: no.codice });

    const msg = await queries.sendMessage(conv.id, req.user.id, body);

    // Notifica all'altro utente
    const sender    = await queries.getUserById(req.user.id);
    const recipient = await queries.getUserById(other_user_id);
    const senderLabel = sender.display_name || sender.email;
    await sendNotification({
      user_id:       other_user_id,
      type:          'new_message',
      title:         `✉ Messaggio da ${senderLabel}`,
      body:          body.slice(0, 200),
      data:          { conversation_id: conv.id, sender_id: req.user.id, sender_name: senderLabel },
      push:          { url: `/#/messaggi/${conv.id}` },
      email_to:      recipient?.email,
      email_subject: `[ItaliacritResultati] Nuovo messaggio da ${senderLabel}`,
      email_html: _emailMessaggio(senderLabel, body),
    });

    res.json({ ok: true, message: msg });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Segna conversazione come letta (chiamato all'apertura)
app.patch('/api/messages/conversations/:id/read', requireAuth, async (req, res) => {
  try {
    const conv = await queries.getConversationById(req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversazione non trovata' });
    if (conv.user_a !== req.user.id && conv.user_b !== req.user.id) {
      return res.status(403).json({ error: 'Accesso negato' });
    }
    await queries.markConversationRead(conv.id, req.user.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Blocca / sblocca l'altro utente di una conversazione (o un utente qualunque)
app.post('/api/messages/blocchi', requireAuth, async (req, res) => {
  try {
    const altro = parseInt(req.body && req.body.user_id, 10);
    if (!altro || altro === req.user.id) return res.status(400).json({ error: 'Utente non valido' });
    if (req.body.blocca === false) await queries.sbloccaUtente(req.user.id, altro);
    else await queries.bloccaUtente(req.user.id, altro);
    res.json({ ok: true, bloccato: req.body.blocca !== false });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Segnala una conversazione (e, se indicato, un suo messaggio) all'admin
app.post('/api/messages/segnala', requireAuth, async (req, res) => {
  try {
    if (!_authHitOk(`segnala|${req.user.id}`, 10, _ORA)) return res.status(429).json({ error: 'Troppe segnalazioni, riprova più tardi' });
    const conv = await queries.getConversationById(req.body && req.body.conversation_id);
    if (!conv || (conv.user_a !== req.user.id && conv.user_b !== req.user.id)) return res.status(404).json({ error: 'Conversazione non trovata' });
    const altro = conv.user_a === req.user.id ? conv.user_b : conv.user_a;
    let message_id = parseInt(req.body.message_id, 10) || null;
    if (message_id) {
      const m = await rawQuery(`SELECT id FROM messages WHERE id=$1 AND conversation_id=$2 AND sender_id=$3`, [message_id, conv.id, altro]).then(r => r.rows[0]);
      if (!m) message_id = null;
    }
    const reason = String((req.body && req.body.motivo) || '').trim().slice(0, 500);
    const r = await queries.segnalaConversazione({ reporter_id: req.user.id, reported_id: altro, conversation_id: conv.id, message_id, reason });
    if (req.body.blocca) await queries.bloccaUtente(req.user.id, altro);
    notifyAdmins({ title: '🚩 Nuova segnalazione di un messaggio', body: reason ? reason.slice(0, 120) : 'Apri il pannello per leggerla', url: '/#/admin?tab=messaggi' });
    res.json({ ok: true, id: r.id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Pannello admin: messaggi ──
app.get('/api/admin/messaggi/stato', requireAdmin, async (req, res) => {
  _msgAccesiCache.scade = 0;
  res.json({ attivi: await _messaggiAccesi(), da_render: MESSAGGI_ATTIVI });
});
app.post('/api/admin/messaggi/stato', requireAdmin, async (req, res) => {
  try {
    const attivi = !!(req.body && req.body.attivi === true);
    const { error } = await supabase.from('kv_store').upsert({ key: 'messaggi_attivi', value: { attivi, da: req.user.id, il: new Date().toISOString() }, updated_at: new Date().toISOString() });
    if (error) throw new Error(error.message);
    _msgAccesiCache = { v: attivi, scade: Date.now() + 60 * 1000 };
    res.json({ ok: true, attivi: await _messaggiAccesi(), da_render: MESSAGGI_ATTIVI });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// Segnalazioni con gli ultimi messaggi della conversazione, per decidere
app.get('/api/admin/messaggi/segnalazioni', requireAdmin, async (req, res) => {
  try {
    const status = req.query.tutte === '1' ? null : 'aperta';
    const elenco = await queries.segnalazioniMessaggi(status);
    for (const r of elenco) {
      const msgs = await queries.getMessages(r.conversation_id, 500);
      r.messaggi = msgs.slice(-30).map(m => ({ id: m.id, sender_id: m.sender_id, sender_name: m.sender_name, body: m.body, created_at: m.created_at }));
      delete r.reported_email;
    }
    res.json({ segnalazioni: elenco });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// esito: 'archivia' (nessun problema) oppure 'vieta' (l'utente segnalato non può più inviare messaggi)
app.post('/api/admin/messaggi/segnalazioni/:id', requireAdmin, async (req, res) => {
  try {
    const esito = req.body && req.body.esito === 'vieta' ? 'vieta' : 'archivia';
    const r = await queries.chiudiSegnalazione(req.params.id, req.user.id, esito);
    if (!r) return res.status(404).json({ error: 'Segnalazione non trovata' });
    if (esito === 'vieta') await queries.impostaMessaggiVietati(r.reported_id, true);
    res.json({ ok: true, segnalazione: r });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// Ridà (o toglie) il permesso di scrivere a un utente
app.post('/api/admin/messaggi/vietati/:userId', requireAdmin, async (req, res) => {
  try {
    const r = await queries.impostaMessaggiVietati(parseInt(req.params.userId, 10), !!(req.body && req.body.vietati));
    if (!r) return res.status(404).json({ error: 'Utente non trovato' });
    res.json({ ok: true, ...r });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('[error]', err.message);
  res.status(err.status || 500).json({ error: err.message || 'Errore interno del server' });
});

// ── Startup ───────────────────────────────────────────────────────────────────

// Garantisce l'esistenza dei profili media delle sorgenti scrapate (user_id NULL),
// così sono sempre presenti e rivendicabili da un utente media.
async function ensureScraperMediaProfiles() {
  const sources = [
    { name: 'xpix.it', bio: 'Fotografia ciclismo agonistico italiano', website: 'https://www.xpix.it', instagram: 'xpix.it' },
  ];

  // Pulizia: rimuove il profilo italiaciclismo.net se non rivendicato (non più usato)
  try {
    await rawQuery(`DELETE FROM media_profiles WHERE user_id IS NULL AND display_name = 'italiaciclismo.net'`);
  } catch (e) { console.warn('[startup] pulizia italiaciclismo.net:', e.message); }
  // Aggiunge anche un profilo per ogni canale video (YouTube) abilitato
  try {
    const channels = await readYTChannels();
    for (const ch of (channels || [])) {
      if (!ch || ch.enabled === false || !ch.name) continue;
      const url = ch.type === 'channel_id' ? `https://www.youtube.com/channel/${ch.value}`
                : ch.type === 'handle'      ? `https://www.youtube.com/@${ch.value}`
                : ch.type === 'username'    ? `https://www.youtube.com/@${ch.value}`
                : '';
      sources.push({ name: ch.name, bio: 'Canale video di ciclismo italiano', website: url, instagram: '' });
    }
  } catch (e) { console.warn('[startup] lettura canali video:', e.message); }

  for (const s of sources) {
    try {
      const existing = await rawQuery(
        `SELECT id FROM media_profiles WHERE user_id IS NULL AND display_name = $1 LIMIT 1`, [s.name]
      ).then(r => r.rows[0]);
      if (!existing) {
        await rawQuery(
          `INSERT INTO media_profiles (user_id, display_name, bio, website, instagram, status)
           VALUES (NULL, $1, $2, $3, $4, 'active')`,
          [s.name, s.bio, s.website, s.instagram]
        );
        console.log(`[startup] Creato profilo media sorgente "${s.name}"`);
      }
    } catch (e) { console.warn(`[startup] ensureScraperMediaProfiles "${s.name}":`, e.message); }
  }
}

// Sync xpix automatica ogni 6 ore (senza richiedere azione admin)
// Gli album trovati dalla sync entrano in coda senza foto (veloce): le scarica subito qui, e riprova a ogni giro per quelli ancora vuoti
// (xpix a volte carica le foto dopo aver creato l'album). Prima restavano vuoti finche qualcuno premeva "Ricarica foto".
async function hydrateXpixPending(queue, max = 6) {
  let done = 0, filled = 0;
  for (const it of queue) {
    if (done >= max) break;
    if (it.status !== 'pending' || (it.photos && it.photos.length) || !it.album_id) continue;
    if (Date.now() - Date.parse(it.added_at || 0) > 5 * 864e5) continue;   // album vecchi di oltre 5 giorni: solo a mano
    done++;
    try {
      const ph = await fetchPhotosForAlbum({ id: it.album_id, slug: it.album_slug });
      if (ph.length) { it.photos = ph; it.photo_url = it.photo_url || ph[0]; it.photo_count = ph.length; filled++; }
    } catch (e) { console.warn('[xpix-auto] foto album', it.album_slug, e.message); }
  }
  return filled;
}

async function autoXpixSync() {
  try {
    console.log('[xpix-auto] Avvio sync automatica...');
    const queue      = await readXpixQueue();
    const knownSlugs = new Set(queue.map(q => q.album_slug));
    const candidates = await fetchXpixCandidates(knownSlugs, 30);
    let added = 0;
    for (const c of candidates) {
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      queue.push({ id, album_id: c.album_id, album_name: c.album_name,
        album_slug: c.album_slug, album_page: c.album_page,
        photo_url: c.photo_url, photos: c.photos, photo_count: c.photo_count,
        status: 'pending', added_at: new Date().toISOString() });
      added++;
    }
    const filled = await hydrateXpixPending(queue);
    if (added || filled) {
      // Mantieni max 200 pending
      const nonPending = queue.filter(q => q.status !== 'pending');
      const pending    = queue.filter(q => q.status === 'pending').slice(0, 200);
      await writeXpixQueue([...nonPending, ...pending]);
      console.log(`[xpix-auto] ${added} nuovi album aggiunti alla coda, foto caricate per ${filled}`);
      if (added) await notifyAdminsReview('xpix', added, pending.length);
    } else console.log('[xpix-auto] Nessun nuovo album');
  } catch (e) {
    console.warn('[xpix-auto] Errore:', e.message);
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// ── FOLLOW ATLETI / TEAM ──────────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

// Restituisce la lista completa dei follow dell'utente
app.get('/api/follow/list', requireAuth, async (req, res) => {
  try {
    const [atleti, teams] = await Promise.all([
      queries.getAtletaFollows(req.user.id),
      queries.getTeamFollows(req.user.id),
    ]);
    res.json({ atleti: atleti.map(r => r.atleta_id), teams: teams.map(r => r.team_id) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Toggle follow atleta
app.post('/api/follow/atleta/:id', requireAuth, async (req, res) => {
  try {
    const atletaId = req.params.id;
    const existing = await queries.getFollowersByAtleta(atletaId).then(rows => rows.some(r => r.user_id === req.user.id));
    if (existing) {
      await queries.unfollowAtleta(req.user.id, atletaId);
      res.json({ following: false });
    } else {
      await queries.followAtleta(req.user.id, atletaId);
      res.json({ following: true });
    }
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Toggle follow team
app.post('/api/follow/team/:id', requireAuth, async (req, res) => {
  try {
    const teamId = req.params.id;
    const existing = await queries.getFollowersByTeam(teamId).then(rows => rows.some(r => r.user_id === req.user.id));
    if (existing) {
      await queries.unfollowTeam(req.user.id, teamId);
      res.json({ following: false });
    } else {
      await queries.followTeam(req.user.id, teamId);
      res.json({ following: true });
    }
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Notifica follower dopo scrape ─────────────────────────────────────────────
// Chiamata da notify-results: trova atleti con nuovi risultati oggi e notifica
// i loro follower (esclude l'atleta stesso se ha un profilo utente).
// Notifiche a chi segue atleti e squadre (05/12/2026). Prima partivano solo dalla chiamata notify-results del
// workflow GitHub (marzo-ottobre) e solo per la strada: da novembre i risultati li aggiornano le automazioni del PC,
// che non chiamano il server, e nessuno riceveva nulla. Ora il server controlla da solo ogni 20 minuti i risultati
// di oggi e di ieri (strada e ciclocross) e avvisa una sola volta per risultato (registro in kv_store, resiste ai riavvii).
let _notificheInCorso = null;
function notifyFollowers() {
  if (!_notificheInCorso) _notificheInCorso = _notificaSeguaci().finally(() => { _notificheInCorso = null; });
  return _notificheInCorso;
}
async function _notificaSeguaci() {
  try {
    const oggi = new Date().toISOString().slice(0, 10), ieri = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    const recenti = r => { const d = String(r.data || '').slice(0, 10); return d === oggi || d === ieri; };
    const strada = ((await readDataJsonFromGH('results_raw.json').catch(() => null)) || []).filter(recenti);
    const cx = (((await _cxDati().catch(() => null)) || {}).rows || []).filter(recenti);
    const righe = [...strada.map(r => ({ ...r, _disc: 'strada' })), ...cx.map(r => ({ ...r, _disc: 'ciclocross' }))];
    if (!righe.length) return;
    const [segueAtleti, segueSquadre, inviate] = await Promise.all([
      queries.getAllAtletaFollows(), rawQuery(`SELECT user_id, team_id FROM team_follows`).then(r => r.rows).catch(() => []),
      kvRead('notifiche_risultati_inviate', {}),
    ]);
    const perAtleta = new Map(), perSquadra = new Map();
    for (const { user_id, atleta_id } of segueAtleti) { if (!perAtleta.has(atleta_id)) perAtleta.set(atleta_id, new Set()); perAtleta.get(atleta_id).add(user_id); }
    for (const { user_id, team_id } of segueSquadre) { if (!perSquadra.has(team_id)) perSquadra.set(team_id, new Set()); perSquadra.get(team_id).add(user_id); }
    // per ogni atleta e squadra seguiti: il miglior piazzamento per gara
    const migliore = new Map();
    for (const r of righe) {
      const pos = Number(r.posizione) || 999;
      for (const [chi, id] of [['a', r.atleta_id], ['t', r.team_id]]) {
        if (!id || !(chi === 'a' ? perAtleta : perSquadra).has(id)) continue;
        const k = `${chi}|${id}|${r.gara_id}`, prima = migliore.get(k);
        if (!prima || pos < (Number(prima.posizione) || 999)) migliore.set(k, r);
      }
    }
    let n = 0;
    for (const [k, r] of migliore) {
      if (inviate[k]) continue;
      inviate[k] = oggi;
      const squadra = k.startsWith('t|');
      const chi = squadra ? (r.team || r.team_id) : `${r.cognome || ''} ${r.nome || ''}`.trim();
      const pos = r.posizione ? `${r.posizione}° posto` : 'nuovo risultato';
      const title = `${squadra ? '🛡️' : '🚴'} ${chi} — ${pos}`;
      const body = `${r.nome_gara || r.gara_id || ''}${r.categoria ? ' · ' + r.categoria : ''}${r._disc === 'ciclocross' ? ' · ciclocross' : ''}`;
      const url = `/#/gara/${encodeURIComponent(r.gara_id || '')}`;
      for (const userId of (squadra ? perSquadra : perAtleta).get(squadra ? r.team_id : r.atleta_id)) {
        queries.createNotification({ user_id: userId, type: 'risultato', title, body, data: { url } }).catch(() => {});
        sendPushToUser(userId, { title, body, url }).catch(() => {});
        n++;
      }
    }
    // il registro tiene solo gli ultimi 4 giorni
    const limite = new Date(Date.now() - 4 * 864e5).toISOString().slice(0, 10);
    for (const k of Object.keys(inviate)) if (inviate[k] < limite) delete inviate[k];
    await kvWrite('notifiche_risultati_inviate', inviate);
    if (n) console.log(`[follow] ${n} notifiche di risultati inviate`);
  } catch (e) { console.warn('[follow] notifiche:', e.message); }
}
if (process.env.RENDER) setInterval(() => notifyFollowers().catch(() => {}), 20 * 60 * 1000);

// Precarica la grafica OG (foto/podio) delle gare con risultati appena
// importati, chiamando in autonomia il proprio endpoint subito dopo lo
// scraping — così la cache in-memory (_ogCache, 30 min) è già calda quando
// qualcuno condivide il link, invece di lasciare che il PRIMO a farlo sia
// il crawler di Facebook stesso: la primissima generazione può richiedere
// diversi secondi (foto + composizione avatar) e Facebook può arrendersi
// prima che finisca, mostrando poi l'anteprima senza immagine.
async function _warmRecentOgImages() {
  try {
    const results   = readDataJson('results_raw.json') || [];
    const today     = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const recentGaraIds = new Set();
    for (const r of results) {
      const d = (r.data || '').slice(0, 10);
      if ((d === today || d === yesterday) && r.gara_id) recentGaraIds.add(r.gara_id);
    }
    if (!recentGaraIds.size) return;
    // Concorrenza limitata (3 alla volta) invece di sparare tutte le
    // richieste in parallelo: con molte gare della stessa giornata (es. un
    // weekend pieno), generarle tutte insieme si rallentavano a vicenda per
    // CPU/rete condivisa — probabile causa reale di parte dei timeout sul
    // percorso foto inseguiti in questa sessione, non solo cold-start.
    // Attesa (non piu' fire-and-forget) cosi' la funzione ritorna solo
    // quando la cache e' davvero calda per tutte, utile anche per il log.
    const ids = [...recentGaraIds];
    let done = 0, failed = 0;
    const CONCURRENCY = 3;
    async function worker() {
      while (ids.length) {
        const garaId = ids.shift();
        try {
          const r = await fetch(`http://localhost:${PORT}/api/og-image/gara/${encodeURIComponent(garaId)}`);
          if (r.ok) done++; else failed++;
        } catch { failed++; }
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, recentGaraIds.size) }, worker));
    console.log(`[og-warm] Precaricate ${done}/${recentGaraIds.size} grafiche OG per gare recenti${failed ? ` (${failed} fallite)` : ''}`);
  } catch (e) { console.warn('[og-warm] error:', e.message); }
}

// ── Notifica variazione posizione in classifica ──────────────────────────────
// Chiamata da notify-results insieme a notifyFollowers(): per ogni atleta con
// risultati recenti (oggi/ieri), ricalcola la sua posizione in classifica
// (stessa categoria via _rankingCodeFromRow) confrontando il totale punti
// PRIMA e DOPO l'inclusione dei risultati recenti — stessa logica di trend
// già usata lato client in updateRankTable(), qui applicata per decidere se
// notificare. Notifica sia l'atleta stesso (se ha un account collegato) sia
// i suoi follower.
async function notifyRankChanges() {
  try {
    const results = readDataJson('results_raw.json') || [];
    const today     = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

    const recentAtleti = new Set();
    for (const r of results) {
      const d = (r.data || '').slice(0, 10);
      if ((d === today || d === yesterday) && r.atleta_id) recentAtleti.add(r.atleta_id);
    }
    if (!recentAtleti.size) return;

    // Raggruppa i risultati per categoria di classifica (un atleta appartiene
    // sempre a una sola categoria) e somma i punti totali per atleta, sia
    // includendo che escludendo i risultati recenti.
    const byCat = {}; // catCode → rows[]
    for (const r of results) {
      if (!r.atleta_id) continue;
      const cat = _rankingCodeFromRow(r);
      if (!cat) continue;
      (byCat[cat] = byCat[cat] || []).push(r);
    }

    const changes = {}; // atleta_id → { cat, curPos, prevPos, isNew }
    const nomiById = {};
    for (const [cat, rows] of Object.entries(byCat)) {
      const curPts = {}, prevPts = {};
      for (const r of rows) {
        const pts = Number(r.punti_effettivi) || 0;
        curPts[r.atleta_id] = (curPts[r.atleta_id] || 0) + pts;
        const d = (r.data || '').slice(0, 10);
        if (d !== today && d !== yesterday) prevPts[r.atleta_id] = (prevPts[r.atleta_id] || 0) + pts;
        if (!nomiById[r.atleta_id]) nomiById[r.atleta_id] = `${r.cognome || ''} ${r.nome || ''}`.trim();
      }
      const rankOf = (ptsMap) => {
        const rank = {};
        Object.entries(ptsMap).sort(([, a], [, b]) => b - a).forEach(([id], i) => { rank[id] = i + 1; });
        return rank;
      };
      const curRank = rankOf(curPts), prevRank = rankOf(prevPts);
      for (const id of Object.keys(curPts)) {
        if (!recentAtleti.has(id)) continue;
        const cur = curRank[id];
        const prev = prevRank[id];
        if (prev == null) changes[id] = { cat, curPos: cur, isNew: true };
        else if (cur !== prev) changes[id] = { cat, curPos: cur, prevPos: prev, isNew: false };
      }
    }
    if (!Object.keys(changes).length) return;

    const allFollows = await queries.getAllAtletaFollows();
    const byAtleta = {};
    for (const { user_id, atleta_id } of allFollows) {
      if (!byAtleta[atleta_id]) byAtleta[atleta_id] = new Set();
      byAtleta[atleta_id].add(user_id);
    }

    for (const [atletaId, ch] of Object.entries(changes)) {
      const nome = nomiById[atletaId] || '';
      const title = ch.isNew
        ? `📊 ${nome} è entrato in classifica`
        : ch.curPos < ch.prevPos
          ? `📈 ${nome} sale al ${ch.curPos}° posto`
          : `📉 ${nome} scende al ${ch.curPos}° posto`;
      const body = ch.isNew
        ? `${ch.curPos}° posto in classifica`
        : `Classifica: ${ch.prevPos}° → ${ch.curPos}°`;
      const url = `/#/classifica/${encodeURIComponent(ch.cat)}`;

      const recipients = new Set(byAtleta[atletaId] || []);
      try {
        const u = await queries.getUserByAtletaId(atletaId);
        if (u) recipients.add(u.id);
      } catch {}
      for (const userId of recipients) {
        sendPushToUser(userId, { title, body, url }).catch(() => {});
      }
    }
    console.log(`[rank] Notifiche variazione classifica inviate per ${Object.keys(changes).length} atleti`);
  } catch (e) { console.warn('[rank] notifyRankChanges error:', e.message); }
}

// ══════════════════════════════════════════════════════════════════════════════
// ── COMMENTI GARE ─────────────────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

app.get('/api/comments/:garaId', async (req, res) => {
  try {
    const comments = await queries.getGaraComments(req.params.garaId);
    res.json({ comments });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/comments/:garaId', requireAuth, async (req, res) => {
  try {
    const body = (req.body.body || '').trim();
    if (!body || body.length > 500) return res.status(400).json({ error: 'Commento non valido (max 500 caratteri)' });
    const user = await queries.getUserById(req.user.id);
    const display_name = user.display_name || user.email.split('@')[0];
    const comment = await queries.addGaraComment(req.params.garaId, req.user.id, display_name, body);
    res.json({ ok: true, comment });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/comments/:id', requireAuth, async (req, res) => {
  try {
    const isAdmin = req.user.role === 'admin';
    await queries.deleteGaraComment(req.params.id, req.user.id, isAdmin);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ══════════════════════════════════════════════════════════════════════════════
// ── PCS PHOTO PROXY ───────────────────────────────────────────────────────────
// Fetches rider profile photos from ProCyclingStats (hotlink-protected) and
// caches them in Supabase Storage so subsequent requests are served from CDN.
// ══════════════════════════════════════════════════════════════════════════════

function pcsSlug(name) {
  return (name || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// In-memory cache: slug → { url, ts } (url can be null = not found)
const _pcsCache = new Map();
const PCS_CACHE_TTL = 24 * 60 * 60 * 1000; // 24h

app.get('/api/pcs-photo', async (req, res) => {
  const name = (req.query.name || '').trim();
  if (!name) return res.json({ url: null });

  const slug = pcsSlug(name);
  if (!slug) return res.json({ url: null });

  // In-memory cache hit
  const cached = _pcsCache.get(slug);
  if (cached && (Date.now() - cached.ts) < PCS_CACHE_TTL) {
    return res.json({ url: cached.url });
  }

  const storagePath = `pcs/${slug}.jpeg`;
  const publicUrl   = `${SUPABASE_PUB}/photos/${storagePath}`;

  // Check Supabase: try to list the file in the pcs/ folder
  if (supabase) {
    try {
      const { data: listed } = await supabase.storage.from('photos').list('pcs', { search: `${slug}.jpeg`, limit: 1 });
      if (listed?.some(f => f.name === `${slug}.jpeg`)) {
        _pcsCache.set(slug, { url: publicUrl, ts: Date.now() });
        return res.json({ url: publicUrl });
      }
    } catch {}
  }

  // Fetch from PCS
  const pcsUrl = `https://www.procyclingstats.com/images/riders/lg/${slug}.jpeg`;
  try {
    const pcsRes = await fetch(pcsUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        'Referer':    'https://www.procyclingstats.com/',
        'Accept':     'image/jpeg,image/*,*/*',
      },
      signal: AbortSignal.timeout(10000),
    });

    if (!pcsRes.ok) {
      _pcsCache.set(slug, { url: null, ts: Date.now() });
      return res.json({ url: null });
    }

    const buffer = Buffer.from(await pcsRes.arrayBuffer());

    // Save to Supabase for permanent caching
    if (supabase) {
      try {
        const { error } = await supabase.storage.from('photos').upload(storagePath, buffer, {
          contentType: 'image/jpeg',
          upsert: true,
        });
        if (!error) {
          _pcsCache.set(slug, { url: publicUrl, ts: Date.now() });
          return res.json({ url: publicUrl });
        }
      } catch {}
    }

    // Supabase unavailable — proxy the image directly
    _pcsCache.set(slug, { url: null, ts: Date.now() }); // don't cache proxied responses
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(buffer);
  } catch {
    _pcsCache.set(slug, { url: null, ts: Date.now() });
    res.json({ url: null });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// ── AI ASSISTANT ──────────────────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

const _aiRateLimit = new Map(); // ip → { count, resetAt }
function checkAiRateLimit(ip) {
  const now = Date.now();
  const entry = _aiRateLimit.get(ip);
  if (!entry || entry.resetAt < now) {
    _aiRateLimit.set(ip, { count: 1, resetAt: now + 60 * 60 * 1000 });
    return true;
  }
  if (entry.count >= 30) return false;
  entry.count++;
  return true;
}

app.post('/api/ai/ask', async (req, res) => {
  try {
    const ip = req.ip || req.headers['x-forwarded-for'] || 'unknown';
    if (!checkAiRateLimit(ip)) return res.status(429).json({ error: 'Troppo richieste — riprova tra un\'ora' });
    const question = (req.body.question || '').trim().slice(0, 400);
    if (!question) return res.status(400).json({ error: 'Domanda vuota' });
    const ai = getAnthropic();
    if (!ai) return res.status(503).json({ error: 'AI non disponibile al momento' });

    // Legge da GitHub Pages (stessa fonte del frontend → dati intera stagione).
    const [results, calendar, teamsRaw] = await Promise.all([
      readDataJsonFromGH('results_raw.json').then(d => d || []),
      readDataJsonFromGH('calendar.json').then(d => d || []),
      readDataJsonFromGH('teams.json').then(d => d || {}),
    ]);
    const q = question.toLowerCase();

    // ── Intervallo date dati disponibili ──────────────────────────────────────
    const allDates = results.map(r => r.data).filter(Boolean).sort();
    const dataFrom = allDates[0] || '?';
    const dataTo   = allDates[allDates.length - 1] || '?';

    // ── Helper: catCode da un risultato ──────────────────────────────────────
    function getCatCode(r) {
      const m = (r.gara_id || '').match(/_([A-Z0-9]+)_([MF])$/);
      if (m) { let b = m[1]; if (b.startsWith('AL')) b = 'AL'; const g = r.genere === 'F' ? 'F' : r.genere === 'M' ? 'M' : m[2]; return `${b}_${g}`; }
      if (r.categoria && /^[A-Z0-9]+_[MF]$/.test(r.categoria)) return r.categoria;
      return null;
    }

    // ── Rilevamento categoria ─────────────────────────────────────────────────
    const CAT_MAP = [
      { code:'AL_M',  kws:['allievi','allievo'] },
      { code:'AL_F',  kws:['allieve','allieva','donne alliev'] },
      { code:'JUN_M', kws:['juniores','junior','juniori'] },
      { code:'JUN_F', kws:['juniores donne','junior donne','junior femmin'] },
      { code:'ELI_M', kws:['elite','under 23','under23','u23'] },
      { code:'ELI_F', kws:['elite donne','donne elite','elite femmin'] },
      { code:'ES_M',  kws:['esordienti','esordiente'] },
      { code:'ES_F',  kws:['esordienti donne','donne esordienti'] },
    ];
    const matchedCats = CAT_MAP.filter(c => c.kws.some(kw => q.includes(kw))).map(c => c.code);

    // ── Rilevamento atleta (fuzzy match su cognome) ───────────────────────────
    const athleteMap = {};
    for (const r of results) {
      if (!r.atleta_id || !r.cognome) continue;
      const key = r.atleta_id;
      if (!athleteMap[key]) athleteMap[key] = { id: key, cognome: r.cognome.toLowerCase(), nome: r.nome || '', fullName: `${r.cognome} ${r.nome || ''}`.trim(), team: r.team || '', cat: getCatCode(r) };
    }
    const matchedAthletes = Object.values(athleteMap).filter(a =>
      a.cognome.length >= 4 && q.includes(a.cognome)
    );

    // ── Rilevamento gara nella domanda (word-based, robusto a trattini/spazi/numeri) ──
    const gareInDomanda = [];
    {
      // stopWords per il match esatto: NON include "giro", "trofeo", "coppa", "gran", "premio"
      // perché fanno parte di nomi propri di gare ("Giro della Pace", "Trofeo Laigueglia" ecc.)
      const stopWords = new Set(['di','del','della','dei','delle','degli','il','lo','la','le','un','una','al','alla','in','a','e','per','su','con']);
      // Parole significative nella domanda (min 3 chars, no stop words)
      const qWords = q.replace(/[''°\-]/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !stopWords.has(w));
      const byGaraId = {};
      for (const r of results) {
        if (!r.gara_id) continue;
        if (!byGaraId[r.gara_id]) byGaraId[r.gara_id] = { nome: r.nome_gara || r.gara_id, data: r.data || '', rows: [] };
        byGaraId[r.gara_id].rows.push(r);
      }
      for (const [gid, g] of Object.entries(byGaraId)) {
        const nomeLow = g.nome.toLowerCase().replace(/[''°\-]/g, ' ');
        const nomeWords = nomeLow.split(/\s+/).filter(w => w.length >= 3 && !stopWords.has(w));
        const hits = nomeWords.filter(w => qWords.some(qw => qw.includes(w) || w.includes(qw)));
        const threshold = nomeWords.length >= 3 ? 2 : 1;
        if (hits.length >= threshold) {
          const sorted = g.rows.sort((a,b) => Number(a.posizione)-Number(b.posizione));
          gareInDomanda.push({ gid, nome: g.nome, data: g.data, hits: hits.length, top5: sorted.filter(r => Number(r.posizione) <= 5) });
        }
      }
      // Ordina: prima per hit count (match più preciso), poi per data più recente. Max 5.
      gareInDomanda.sort((a,b) => (b.hits - a.hits) || (b.data||'').localeCompare(a.data||'')).splice(5);

      // ── Suggerimenti quando non si trova la gara esatta ─────────────────────
      // Se non ci sono match precisi, cerca con soglia 1 parola su parole più corte (>=3 chars)
      // e propone le 5 gare più simili come opzioni.
      if (gareInDomanda.length === 0 && qWords.length > 0) {
        const suggestions = [];
        for (const [gid, g] of Object.entries(byGaraId)) {
          const nomeLow = g.nome.toLowerCase().replace(/[''°\-]/g, ' ');
          const nomeWords = nomeLow.split(/\s+/).filter(w => w.length >= 3 && !stopWords.has(w));
          const hits = nomeWords.filter(w => qWords.some(qw => qw.includes(w) || w.includes(qw)));
          if (hits.length >= 1) suggestions.push({ gid, nome: g.nome, data: g.data, hits: hits.length });
        }
        suggestions.sort((a,b) => (b.hits - a.hits) || (b.data||'').localeCompare(a.data||'')).splice(12);
        if (suggestions.length > 0) {
          const suggLines = suggestions.map(s => `  - ${s.nome} (${s.data})`).join('\n');
          contextParts.push(`GARE SIMILI TROVATE (nessuna corrispondenza esatta — mostra queste come opzioni all'utente):\n${suggLines}`);
        }
      }
    }
    // Salvo i suggerimenti strutturati per passarli al frontend come bottoni
    const _aiSuggestions = (gareInDomanda.length === 0)
      ? ((() => {
          const byGaraId2 = {};
          for (const r of results) {
            if (!r.gara_id) continue;
            if (!byGaraId2[r.gara_id]) byGaraId2[r.gara_id] = { nome: r.nome_gara||r.gara_id, data: r.data||'', gid: r.gara_id };
          }
          const stopW2 = new Set(['di','del','della','dei','delle','degli','il','lo','la','le','un','una','al','alla','in','a','e','per','su','con']);
          const qW2 = q.replace(/[''°\-]/g,' ').split(/\s+/).filter(w=>w.length>=3&&!stopW2.has(w));
          return Object.values(byGaraId2)
            .map(g => {
              const nw = g.nome.toLowerCase().replace(/[''°\-]/g,' ').split(/\s+/).filter(w=>w.length>=3&&!stopW2.has(w));
              const h = nw.filter(w=>qW2.some(qw=>qw.includes(w)||w.includes(qw))).length;
              return { ...g, hits: h };
            })
            .filter(g=>g.hits>=1)
            .sort((a,b)=>(b.hits-a.hits)||(b.data||'').localeCompare(a.data||''))
            .slice(0,10)
            .map(g=>({ nome: g.nome, data: g.data, gara_id: g.gid }));
        })())
      : [];

    // ── Profilo atleta completo ───────────────────────────────────────────────
    const atletaBlocks = [];
    for (const ath of matchedAthletes.slice(0, 2)) {
      const athRes = results.filter(r => r.atleta_id === ath.id);
      const wins = athRes.filter(r => Number(r.posizione) === 1);
      const podiums = athRes.filter(r => Number(r.posizione) <= 3);
      const lastDate = athRes.reduce((mx, r) => (r.data||'') > mx ? r.data : mx, '');
      const cut30 = new Date(lastDate || new Date()); cut30.setDate(cut30.getDate()-30);
      const recent = athRes.filter(r => r.data && r.data >= cut30.toISOString().split('T')[0]).sort((a,b)=>(b.data||'').localeCompare(a.data||''));
      const cats = [...new Set(athRes.map(r=>getCatCode(r)).filter(Boolean))];
      const teamNow = athRes.sort((a,b)=>(b.data||'').localeCompare(a.data||''))[0]?.team || ath.team;
      const recentLines = recent.slice(0, 8).map(r => `  ${r.data} — ${r.nome_gara||r.gara_id} → ${r.posizione}° (${r.punti_effettivi||0}pt)`);
      atletaBlocks.push(`ATLETA: ${ath.fullName.toUpperCase()}
Team attuale: ${teamNow}
Categoria: ${cats.join(', ')}
Stagione: ${wins.length} vittorie, ${podiums.length} podi, ${athRes.length} gare disputate
Risultati recenti (ultimi 30gg):
${recentLines.join('\n') || '  nessuna gara recente'}`);
    }

    // ── Statistiche categoria (vittorie, punti) ───────────────────────────────
    const catBlocks = [];
    const catsToShow = matchedCats.length > 0 ? matchedCats : [];
    for (const catCode of catsToShow) {
      const catRes = results.filter(r => getCatCode(r) === catCode);
      if (!catRes.length) continue;
      // Vittorie
      const winsMap = {};
      for (const r of catRes) {
        if (Number(r.posizione) !== 1 || !r.atleta_id) continue;
        if (!winsMap[r.atleta_id]) winsMap[r.atleta_id] = { nome: `${r.cognome} ${r.nome}`, team: r.team||'', wins: 0, podiums: 0 };
        winsMap[r.atleta_id].wins++;
      }
      for (const r of catRes) {
        if (Number(r.posizione) > 3 || !r.atleta_id || !winsMap[r.atleta_id]) continue;
        winsMap[r.atleta_id].podiums++;
      }
      const topWinners = Object.values(winsMap).sort((a,b)=>b.wins-a.wins).slice(0,10);
      // Punti (classifica)
      const ptsMap = {};
      for (const r of catRes) {
        if (!r.atleta_id) continue;
        if (!ptsMap[r.atleta_id]) ptsMap[r.atleta_id] = { nome:`${r.cognome} ${r.nome}`, team:r.team||'', pts:0 };
        ptsMap[r.atleta_id].pts += r.punti_effettivi || 0;
      }
      const topPts = Object.values(ptsMap).sort((a,b)=>b.pts-a.pts).slice(0,5);
      catBlocks.push(`CATEGORIA ${catCode}:
Classifica punti: ${topPts.map((a,i)=>`${i+1}. ${a.nome} (${a.team}) ${a.pts}pt`).join(' | ')}
Classifica vittorie: ${topWinners.map((a,i)=>`${i+1}. ${a.nome} (${a.team}) ${a.wins}V`).join(' | ')}`);
    }

    // ── Movers per categoria ──────────────────────────────────────────────────
    function srvRankSnapshot(resSet, catCode, beforeDate) {
      const pts = {};
      for (const r of resSet) {
        if (getCatCode(r) !== catCode || !r.atleta_id || !r.data) continue;
        if (beforeDate && r.data >= beforeDate) continue;
        pts[r.atleta_id] = (pts[r.atleta_id] || 0) + (r.punti_effettivi || 0);
      }
      const rankMap = {};
      Object.entries(pts).filter(([,v])=>v>0).sort(([,a],[,b])=>b-a)
        .forEach(([id],i)=>{ rankMap[id]=i+1; });
      return rankMap;
    }
    function srvComputeMovers(snapNow, snapBefore, resSet, posLimit=30) {
      const names = {};
      for (const r of resSet) {
        if (r.atleta_id && !names[r.atleta_id])
          names[r.atleta_id] = `${r.cognome||''} ${r.nome||''}`.trim() + (r.team ? ` (${r.team})` : '');
      }
      const list = [];
      for (const [aid, posNow] of Object.entries(snapNow)) {
        const posOld = snapBefore[aid];
        if (!posOld || posOld === posNow) continue;
        const gain = posOld - posNow;
        list.push({ aid, name: names[aid]||aid, pos: posNow, gain });
      }
      return {
        up: list.filter(m=>m.gain>=1&&m.pos<=posLimit).sort((a,b)=>b.gain-a.gain).slice(0,5),
        dn: list.filter(m=>m.gain<=-1&&(m.pos-m.gain)<=posLimit).sort((a,b)=>a.gain-b.gain).slice(0,5),
      };
    }
    // Calcola movers per le categorie rilevanti (o ELI_M di default)
    const moversCats = matchedCats.length > 0 ? matchedCats.slice(0, 3) : ['ELI_M','JUN_M'];
    const moversBlocks = [];
    for (const catCode of moversCats) {
      const catRes = results.filter(r => getCatCode(r) === catCode);
      if (catRes.length < 5) continue;
      const lastD = catRes.reduce((mx,r)=>(r.data||'')>mx?r.data:mx,'');
      const snapNow = srvRankSnapshot(catRes, catCode, null);
      const windows = [lastD, 7, 14, 21, 30, 45, 60];
      let best = null;
      for (const w of windows) {
        const cutDate = typeof w === 'string' ? w : (()=>{const d=new Date(lastD||new Date());d.setDate(d.getDate()-w);return d.toISOString().split('T')[0];})();
        const snapBefore = srvRankSnapshot(catRes, catCode, cutDate);
        if (Object.keys(snapBefore).length < 3) continue;
        const mv = srvComputeMovers(snapNow, snapBefore, catRes);
        if (mv.up.length + mv.dn.length >= 1) { best = { mv, cutDate }; break; }
      }
      if (best) {
        const { mv, cutDate } = best;
        const lines = [
          ...mv.up.map(m=>`  ↑ +${m.gain} pos → #${m.pos}: ${m.name}`),
          ...mv.dn.map(m=>`  ↓ ${m.gain} pos → #${m.pos}: ${m.name}`),
        ];
        moversBlocks.push(`MOVERS ${catCode} (vs ${cutDate}):\n${lines.join('\n')}`);
      }
    }

    // ── Raccolta contesto finale (dichiarata qui per usarla anche nel blocco team) ──
    const contextParts = [];

    // ── Dati team ─────────────────────────────────────────────────────────────
    const teamsList = Object.values(teamsRaw);
    let teamBlock = '';
    if (teamsList.length > 0) {
      // Controlla se la domanda menziona un team specifico
      const matchedTeams = teamsList.filter(t => {
        const tNorm = (t.nome || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ');
        return tNorm.split(/\s+/).some(w => w.length >= 4 && q.includes(w));
      });
      if (matchedTeams.length > 0) {
        teamBlock = matchedTeams.slice(0, 2).map(t => {
          const recentRes = (t.risultati || []).sort((a,b)=>(b.data||'').localeCompare(a.data||'')).slice(0,5);
          const roster = (t.atleti || []).map(id => id.replace(/_/g,' ')).join(', ');
          return `TEAM: ${t.nome}\nPunti totali: ${t.punti_totali||0}\nRoster: ${roster||'—'}\nUltimi risultati:\n${recentRes.map(r=>`  ${r.data} — ${r.nome_gara} → ${r.posizione||'?'}° (${r.atleta_cognome} ${r.atleta_nome})`).join('\n')}`;
        }).join('\n\n');
      } else {
        // Classifica top 10 team sempre disponibile
        const topTeams = teamsList.sort((a,b)=>(b.punti_totali||0)-(a.punti_totali||0)).slice(0,10);
        teamBlock = `TOP TEAM (punti stagione):\n${topTeams.map((t,i)=>`  ${i+1}. ${t.nome} — ${t.punti_totali||0}pt`).join('\n')}`;
      }
      contextParts.push(teamBlock);
    }

    // ── Ultime gare ───────────────────────────────────────────────────────────
    const byGaraLatest = {};
    for (const r of results) {
      if (!r.gara_id) continue;
      if (!byGaraLatest[r.gara_id]) byGaraLatest[r.gara_id] = { data: r.data||'', rows: [] };
      byGaraLatest[r.gara_id].rows.push(r);
    }
    const latestGare = Object.entries(byGaraLatest)
      .sort(([,a],[,b]) => b.data.localeCompare(a.data))
      .slice(0, 5)
      .map(([id, { rows }]) => {
        const sorted = rows.sort((a,b)=>Number(a.posizione)-Number(b.posizione));
        const top3 = sorted.filter(r=>Number(r.posizione)<=3);
        return `${id} (${rows[0]?.data||''}): ${top3.map(r=>`${r.posizione}° ${r.cognome} ${r.nome} (${r.team||''})`).join(', ')}`;
      });

    // ── Gare specifiche nominate nella domanda ────────────────────────────────
    // Mostra tutte le gare trovate (già ordinate per rilevanza); max 5
    const gareBlock = gareInDomanda.map(g =>
      `GARA: ${g.nome} (${g.data}, ${g.hits} parole corrispondenti)\n` +
      g.top5.map(r=>`  ${r.posizione}° ${r.cognome} ${r.nome} (${r.team||''})`).join('\n')
    );

    // ── Calendario rilevante ──────────────────────────────────────────────────
    const today = new Date().toISOString().split('T')[0];
    const prossimeGare = calendar.filter(g => g.data >= today).sort((a,b)=>(a.data||'').localeCompare(b.data||'')).slice(0, 5)
      .map(g => `${g.data} — ${g.nome||''} (${g.localita||''})`);

    // ── System prompt finale ──────────────────────────────────────────────────
    if (atletaBlocks.length) contextParts.push(atletaBlocks.join('\n\n'));
    if (catBlocks.length) contextParts.push(catBlocks.join('\n\n'));
    if (gareBlock.length) contextParts.push(gareBlock.join('\n\n'));
    if (moversBlocks.length) contextParts.push(moversBlocks.join('\n\n'));
    contextParts.push(`ULTIME GARE:\n${latestGare.join('\n')}`);
    if (prossimeGare.length) contextParts.push(`PROSSIME GARE:\n${prossimeGare.join('\n')}`);

    // Indica esplicitamente se sono stati trovati dati specifici per la domanda
    const hasAthleteData = atletaBlocks.length > 0;
    const hasRaceData    = gareBlock.length > 0;
    const hasCatData     = catBlocks.length > 0;

    const systemPrompt = `Sei VEZZ, l'assistente AI di ICS (Italia Cycling Stats), esperto di ciclismo agonistico italiano.
Archivio dati: ${dataFrom} → ${dataTo}.

REGOLE — rispettale sempre:
1. Rispondi SOLO in italiano.
2. I dati qui sotto sono la tua fonte di verità. Se trovi dati pertinenti, usali senza esitare.
3. NON dire mai "non ho dati" se nei DATI qui sotto c'è qualcosa di rilevante.
4. Se la domanda è ambigua, mostra i dati più vicini e spiega brevemente il nome corretto.
5. Se vedi la sezione "GARE SIMILI TROVATE", NON dire "non ho dati" — presentala all'utente come lista di opzioni con la frase: "Non ho trovato '[nome cercato]' nell'archivio. Forse intendevi una di queste?" seguita dalla lista numerata delle gare simili.
6. Dì "non ho questi dati" SOLO per cose davvero assenti: notizie esterne, contratti, doping, anni non in archivio.
7. Nella sezione MOVERS trovi chi ha guadagnato/perso posizioni di recente.

STILE DI RISPOSTA — applica sempre questo formato:
- Niente emoji, niente frasi introduttive tipo "Ho trovato la gara che cerchi!" — vai diretto ai dati.
- Per una GARA usa questo schema:
    [Nome gara] — [data] — [categoria]
    1. Cognome Nome (Team)
    2. Cognome Nome (Team)
    3. Cognome Nome (Team)
    4. ...
- Per un ATLETA usa questo schema:
    [Nome Cognome] — [Team] — [Categoria]
    Stagione: X vittorie, Y podi, Z gare
    Ultimi risultati:
    - data: gara → posizione
- Per una CLASSIFICA usa lista numerata senza fronzoli.
- Risposte brevi e precise. Niente ripetizioni. Niente "spero di aver risposto alla tua domanda".

${hasRaceData ? 'ATTENZIONE: dati specifici sulla gara richiesta presenti — presentali come risposta principale.\n' : ''}${hasAthleteData ? 'ATTENZIONE: dati specifici sull\'atleta richiesto presenti — presentali come risposta principale.\n' : ''}${hasCatData ? 'ATTENZIONE: classifiche specifiche per la categoria richiesta presenti — presentale come risposta principale.\n' : ''}
DATI DISPONIBILI:
${contextParts.join('\n\n')}
`;

    // Multi-turn: aggiungi history precedente (max 6 scambi passati)
    const rawHistory = Array.isArray(req.body.history) ? req.body.history : [];
    const safeHistory = rawHistory
      .filter(m => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .slice(-10)
      .map(m => ({ role: m.role, content: m.content.trim().slice(0, 600) }));
    const messages = [...safeHistory, { role: 'user', content: question }];

    const msg = await ai.messages.create({
      model: 'claude-sonnet-5',
      // SDK Anthropic installato (0.26.1) è precedente all'introduzione dei
      // blocchi "thinking" nella risposta — claude-sonnet-5 ragiona SEMPRE
      // in automatico anche senza chiederlo (a differenza dei modelli
      // precedenti), e un SDK così vecchio non sa deserializzare quel tipo
      // di blocco: la chiamata falliva prima ancora di restituire una
      // risposta, silenziosamente (catch a monte), per OGNI generazione AI
      // del sito da quando il model id è stato aggiornato. Disattivarlo
      // esplicitamente (supportato su questo modello) evita il problema
      // senza dover aggiornare l'SDK in produzione.
      thinking: { type: 'disabled' },
      max_tokens: 600,
      system: systemPrompt,
      messages
    });
    // Vedi commento su _buildGaraAiCaption: con claude-sonnet-5 content[0]
    // può essere un blocco "thinking", non il testo.
    const textBlock = msg.content.find(b => b.type === 'text');
    res.json({ answer: textBlock ? textBlock.text.trim() : '', suggestions: _aiSuggestions });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ══════════════════════════════════════════════════════════════════════════════
// ── OG IMAGE DINAMICHE ────────────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

const _ogCache = new Map(); // key → { buf, ts }
const _ogShortLived = new Set(); // chiavi la cui card e' un ripiego senza foto: restano in cache solo ~90 s
const OG_TTL   = 30 * 60 * 1000; // 30 minuti
// Deduplica generazioni concorrenti per la stessa chiave: senza questa mappa,
// due richieste quasi simultanee sulla stessa immagine ancora non in cache
// (tipicamente: il pre-riscaldamento nostro + Facebook che scrapa nello
// stesso istante) rifanno ENTRAMBE da zero il lavoro pesante (foto + sharp),
// invece che la seconda aspetti il risultato della prima già in corso — con
// due generazioni da 5-6s in corsa, la richiesta di Facebook può comunque
// arrivare tardi e trovare l'anteprima vuota.
const _ogInFlight = new Map(); // key → Promise<Buffer|null>
async function _ogGenerateDeduped(cacheKey, generator) {
  const cached = _ogCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < OG_TTL) return cached.buf;
  const pending = _ogInFlight.get(cacheKey);
  if (pending) return pending;
  const promise = (async () => {
    try {
      const buf = await generator();
      if (buf) {
        const short = _ogShortLived.delete(cacheKey);
        _ogCache.set(cacheKey, { buf, ts: short ? Date.now() - OG_TTL + 90 * 1000 : Date.now() });
        return buf;
      }
      // Generazione fallita (timeout, foto irraggiungibile, ecc.): se esiste
      // già una versione buona precedente (anche scaduta), la riserviamo
      // invece di cadere sul logo generico. Senza questo, basta che Facebook
      // ri-scrapi il link in un momento sfortunato per perdere la foto da un
      // post già pubblicato — anche se il sito torna a generarla bene un
      // minuto dopo, il danno sulla condivisione è già fatto e resta a lungo
      // (Facebook non ri-scrapa da solo). Aggiorniamo il timestamp così non
      // si ritenta la generazione ad ogni richiesta finché non ne va a buon fine una vera.
      if (cached) { cached.ts = Date.now(); return cached.buf; }
      return null;
    } catch (e) {
      console.warn('[og] generazione fallita per', cacheKey, ':', e.message);
      if (cached) { cached.ts = Date.now(); return cached.buf; }
      return null;
    } finally {
      _ogInFlight.delete(cacheKey);
    }
  })();
  _ogInFlight.set(cacheKey, promise);
  return promise;
}

// s ?? '' (non s || ''): un valore statistico 0 (es. "3° posti: 0") è
// legittimo e deve mostrare la cifra "0", non sparire come stringa vuota —
// con || il numero 0 è falsy e veniva scartato, lasciando la cella statistica
// vuota invece di mostrare "0" (bug osservato live: "3° POSTI" senza numero).
const _ogEsc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

// Cornice condivisa (sfondo scuro, bagliore rosso, accento a sinistra, logo,
// footer col tricolore) — stessa identità visiva "Velon" delle card che il
// sito genera lato client per Instagram (generateShareCanvas/_bg/_header/
// _footer), portata qui per il preview automatico di Facebook così le
// immagini condivise sono coerenti indipendentemente dal canale.
function _ogWrap(body, { headerRight } = {}) {
  const W = 1200, H = 630, headerH = 58, footerH = 38;
  const logo = _ogLogoDataUri();
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="ogBg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0c0e12"/><stop offset="60%" stop-color="#0a0c10"/><stop offset="100%" stop-color="#070809"/>
    </linearGradient>
    <radialGradient id="ogGlow" cx="92%" cy="0%" r="90%">
      <stop offset="0%" stop-color="#e8001d" stop-opacity="0.12"/><stop offset="100%" stop-color="#e8001d" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="ogHero" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#e8001d"/><stop offset="100%" stop-color="#f5c400"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#ogBg)"/>
  <rect width="${W}" height="${H}" fill="url(#ogGlow)"/>
  <rect x="0" y="0" width="6" height="${H}" fill="#e8001d"/>
  ${logo ? `<image href="${logo}" x="24" y="${Math.round((headerH-42)/2)}" width="128" height="42" preserveAspectRatio="xMidYMid meet"/>`
         : `<text x="24" y="${Math.round(headerH*0.6)}" font-family="Arial,Helvetica,sans-serif" font-size="22" font-weight="900" fill="white">ICS</text>`}
  ${headerRight || ''}
  <rect x="0" y="${headerH}" width="${W}" height="1" fill="rgba(255,255,255,0.07)"/>
  ${body}
  <rect x="0" y="${H-footerH}" width="${W}" height="1" fill="rgba(255,255,255,0.07)"/>
  <rect x="24" y="${H-footerH+18}" width="14" height="3" fill="#009246"/>
  <rect x="38" y="${H-footerH+18}" width="14" height="3" fill="#f0f0ee"/>
  <rect x="52" y="${H-footerH+18}" width="14" height="3" fill="#ce2b37"/>
  <text x="${W-24}" y="${H-footerH+27}" font-family="Arial,Helvetica,sans-serif" font-size="16" fill="rgba(255,255,255,0.35)" text-anchor="end">@italiacrit · italiacyclingstats.com</text>
</svg>`;
}

function _ogStatCell(x, y, w, h, val, label, color) {
  const fsV = Math.min(Math.round(h * 0.34), Math.round(w * 0.30));
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="rgba(255,255,255,0.04)"/>
    <rect x="${x}" y="${y}" width="${w}" height="4" rx="2" fill="${color}"/>
    <text x="${x+w/2}" y="${y+h*0.58}" font-family="Arial,Helvetica,sans-serif" font-size="${fsV}" font-weight="900" fill="${color}" text-anchor="middle">${_ogEsc(val)}</text>
    <text x="${x+w/2}" y="${y+h*0.82}" font-family="Arial,Helvetica,sans-serif" font-size="14" font-weight="600" fill="rgba(255,255,255,0.42)" text-anchor="middle" letter-spacing="0.5">${_ogEsc(label)}</text>`;
}

function _ogStatHero(x, y, w, h, val, label, grad) {
  const fsV = Math.round(h * 0.40);
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="rgba(255,255,255,0.045)" stroke="rgba(255,255,255,0.09)"/>
    <text x="${x+w/2}" y="${y+h*0.58}" font-family="Arial,Helvetica,sans-serif" font-size="${fsV}" font-weight="900" fill="${grad ? 'url(#ogHero)' : '#f5c400'}" text-anchor="middle">${_ogEsc(val)}</text>
    <text x="${x+w/2}" y="${y+h*0.82}" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="600" fill="rgba(255,255,255,0.46)" text-anchor="middle" letter-spacing="1">${_ogEsc(label)}</text>`;
}

// Contenuto della card atleta (senza cornice): cognome/nome grandi, team,
// due box "hero" (punti stagione + posizione in classifica), griglia di 4
// statistiche colorate (oro/argento/bronzo/bianco). pad tenuto come
// parametro (usato sempre con lo stesso valore da buildAtletaCardSvg) per
// simmetria con _teamCardBody.
function _atletaCardBody(pad, { cognome, nome, team, punti, pos, p1, p2, p3, p4_10 }) {
  const cTop = 100, cBot = 578, right = 1200 - 66;
  const fsC = (cognome || '').length > 12 ? 56 : 72;
  const nameY = cTop + fsC;
  const nomeY = nameY + Math.round(fsC * 0.46 * 1.55);
  const teamY = nomeY + 40;
  const heroTop = teamY + 28, heroH = 128, gap = 24;
  const boxW = (right - pad - gap) / 2;
  const gridTop = heroTop + heroH + 30, gridH = cBot - gridTop;
  const cw = (right - pad - 24 * 3) / 4;
  const cells = [['VITTORIE', p1, '#f5c400'], ['2° POSTI', p2, '#cfcfcf'], ['3° POSTI', p3, '#cd7f32'], ['4°-10°', p4_10, '#f0f0f0']];
  return `
    <text x="${pad}" y="${nameY}" font-family="Arial,Helvetica,sans-serif" font-size="${fsC}" font-weight="900" fill="#f4f4f4">${_ogEsc((cognome || '').toUpperCase())}</text>
    <text x="${pad}" y="${nomeY}" font-family="Arial,Helvetica,sans-serif" font-size="${Math.round(fsC * 0.46)}" font-weight="700" fill="#e8001d">${_ogEsc((nome || '').toUpperCase())}</text>
    ${team ? `<text x="${pad}" y="${teamY}" font-family="Arial,Helvetica,sans-serif" font-size="24" font-weight="600" fill="rgba(255,255,255,0.55)">${_ogEsc(team.slice(0, 40))}</text>` : ''}
    ${_ogStatHero(pad, heroTop, boxW, heroH, punti, 'PUNTI STAGIONE', true)}
    ${_ogStatHero(pad + boxW + gap, heroTop, boxW, heroH, pos ? `${pos}°` : '—', 'IN CLASSIFICA', false)}
    ${cells.map((c, i) => _ogStatCell(pad + i * (cw + 24), gridTop, cw, gridH, c[1], c[0], c[2])).join('')}`;
}
function buildAtletaCardSvg(data) {
  const pad = 66;
  const headerRight = data.badge ? `<text x="1176" y="35" font-family="Arial,Helvetica,sans-serif" font-size="20" font-weight="700" fill="#e8001d" text-anchor="end" letter-spacing="1">${_ogEsc(data.badge.toUpperCase())}</text>` : '';
  return _ogWrap(_atletaCardBody(pad, data), { headerRight });
}

// Stesso schema per la card team (senza cornice): nome grande, hero punti
// totali, griglia statistiche (vittorie/podi/gare/corridori) — versione
// semplificata rispetto alla card atleta (niente box "miglior atleta":
// richiederebbe calcolare il ranking di ogni corridore per categoria, fuori
// scope per un'immagine di preview).
function _teamCardBody(pad, { nome, punti, wins, top3, races, riders }) {
  const cTop = 100, cBot = 578, right = 1200 - 66;
  const fsN = (nome || '').length > 20 ? 46 : 62;
  const nameY = cTop + fsN;
  const heroTop = nameY + 40, heroH = 150;
  const gridTop = heroTop + heroH + 34, gridH = cBot - gridTop;
  const cw = (right - pad - 24 * 3) / 4;
  const cells = [['VITTORIE', wins, '#f5c400'], ['PODI', top3, '#cfcfcf'], ['GARE', races, '#cd7f32'], ['CORRIDORI', riders, '#f0f0f0']];
  return `
    <text x="${pad}" y="${nameY}" font-family="Arial,Helvetica,sans-serif" font-size="${fsN}" font-weight="900" fill="#f4f4f4">${_ogEsc((nome || '').toUpperCase().slice(0, 34))}</text>
    ${_ogStatHero(pad, heroTop, right - pad, heroH, punti, 'PUNTI TOTALI STAGIONE', true)}
    ${cells.map((c, i) => _ogStatCell(pad + i * (cw + 24), gridTop, cw, gridH, c[1], c[0], c[2])).join('')}`;
}
function buildTeamCardSvg(data) {
  const pad = 66;
  const headerRight = `<text x="1176" y="35" font-family="Arial,Helvetica,sans-serif" font-size="20" font-weight="700" fill="#e8001d" text-anchor="end" letter-spacing="1">${_ogEsc(data.badge || 'TEAM')}</text>`;
  return _ogWrap(_teamCardBody(pad, data), { headerRight });
}

// Card classifica: intestazione "CLASSIFICA <categoria>" (+ regione/mese se
// filtrata) a destra, righe numerate con colore oro/argento/bronzo pei primi 3.
// Pannello classifica per l'immagine Facebook con foto: la foto della vittoria piu recente del primo a sinistra, la classifica a destra
function buildClassSplitPanelSvg({ catLabel, region, month, rows = [], panelW, H, scoreSuffix = 'pt' }) {
  const pad = 34, ink = '#f4f5f7', muted = 'rgba(244,245,247,.55)';
  const medal = ['#f5c400', '#dadada', '#cd7f32'];
  const sub = [region ? String(region).toUpperCase() : 'ITALIA', month ? String(month).toUpperCase() : ''].filter(Boolean).join(' · ');
  const top = 118, bottom = H - 46, n = Math.min(rows.length, 10) || 1, rH = Math.floor((bottom - top) / n);
  const fit = (t, base, avail) => { const est = String(t || '').length * base * 0.58; return est > avail ? Math.max(11, Math.floor(base * avail / est)) : base; };
  const rowsHtml = rows.slice(0, 10).map((r, i) => {
    const mid = top + i * rH + rH / 2, name = `${r.cognome || ''} ${r.nome || ''}`.trim(), nm = r.team || '';
    const fs = fit(name, i === 0 ? 20 : 17, panelW - pad * 2 - 150);
    return `${i % 2 === 0 ? `<rect x="${pad - 10}" y="${top + i * rH}" width="${panelW - pad * 2 + 20}" height="${rH}" fill="rgba(255,255,255,.035)"/>` : ''}
    <rect x="${pad}" y="${mid - 13}" width="30" height="26" rx="6" fill="${i < 3 ? medal[i] : 'rgba(255,255,255,.1)'}"/>
    <text x="${pad + 15}" y="${mid + 6}" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="800" fill="${i < 3 ? '#1a1200' : 'rgba(255,255,255,.6)'}" text-anchor="middle">${i + 1}</text>
    <text x="${pad + 44}" y="${mid - (nm ? 1 : -6)}" font-family="Arial,Helvetica,sans-serif" font-size="${fs}" font-weight="700" fill="${ink}">${_ogEsc(name.slice(0, 30))}</text>
    ${nm ? `<text x="${pad + 44}" y="${mid + 15}" font-family="Arial,Helvetica,sans-serif" font-size="12" fill="${muted}">${_ogEsc(String(nm).slice(0, 34))}</text>` : ''}
    <text x="${panelW - pad}" y="${mid + 7}" font-family="Arial,Helvetica,sans-serif" font-size="${i === 0 ? 22 : 18}" font-weight="800" fill="#f5c400" text-anchor="end">${_ogEsc(String(Math.round((r.score != null ? r.score : r.punti) * 100) / 100))} <tspan font-size="12" font-weight="600" fill="${muted}">${scoreSuffix}</tspan></text>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${panelW}" height="${H}" viewBox="0 0 ${panelW} ${H}">
    <rect width="${panelW}" height="${H}" fill="#10141c"/>
    <rect width="5" height="${H}" fill="#e8001d"/>
    <text x="${pad}" y="46" font-family="Arial,Helvetica,sans-serif" font-size="14" font-weight="800" fill="#e8001d" letter-spacing="2">CLASSIFICA</text>
    <text x="${pad}" y="84" font-family="Arial,Helvetica,sans-serif" font-size="${fit(String(catLabel || '').toUpperCase(), 32, panelW - pad * 2)}" font-weight="800" fill="${ink}">${_ogEsc(String(catLabel || '').toUpperCase())}</text>
    <text x="${pad}" y="106" font-family="Arial,Helvetica,sans-serif" font-size="13" font-weight="600" fill="${muted}" letter-spacing="1">${_ogEsc(sub)}</text>
    ${rowsHtml}
    <text x="${pad}" y="${H - 16}" font-family="Arial,Helvetica,sans-serif" font-size="12" fill="rgba(255,255,255,.4)">italiacyclingstats.com</text>
  </svg>`;
}

function buildClassCardSvg({ catLabel, region, month, rows = [], view = 'atleti', scoreLabel = 'PUNTI', scoreSuffix = 'pt' }) {
  const pad = 60, top = 88, bottom = 578;
  const medal = ['#f5c400', '#dadada', '#cd7f32'];
  const headerRight = `
    <text x="1176" y="34" font-family="Arial,Helvetica,sans-serif" font-size="21" font-weight="700" fill="#f2f2f2" text-anchor="end">${_ogEsc((catLabel || '').toUpperCase())}</text>
    <text x="${1176 - (catLabel || '').length * 12 - 14}" y="34" font-family="Arial,Helvetica,sans-serif" font-size="21" font-weight="500" fill="rgba(255,255,255,0.42)" text-anchor="end" letter-spacing="1">CLASSIFICA${view === 'team' ? ' TEAM' : ''}</text>
    ${region ? `<text x="1176" y="50" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="600" fill="#f5c400" text-anchor="end">${_ogEsc(region.toUpperCase())}</text>` : ''}
    ${month ? `<text x="${region ? 1176 - region.length*9 - 14 : 1176}" y="50" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="600" fill="rgba(255,255,255,0.45)" text-anchor="end">${_ogEsc(month.toUpperCase())}</text>` : ''}`;
  const rH = Math.round((bottom - top - 30) / Math.max(rows.length, 1));
  const rowsHtml = rows.slice(0, 10).map((r, i) => {
    const ry = top + 30 + i * rH, mid = ry + rH / 2;
    const col = i < 3 ? medal[i] : 'rgba(255,255,255,0.45)';
    const name = view === 'team' ? (r.team || '') : `${r.cognome || ''} ${r.nome || ''}`.trim();
    return `${i % 2 === 0 ? `<rect x="${pad}" y="${ry}" width="${1200-pad*2}" height="${rH}" fill="rgba(255,255,255,0.022)"/>` : ''}
    ${i < 3 ? `<rect x="${pad+8}" y="${mid - rH*0.3}" width="3" height="${rH*0.6}" fill="${col}"/>` : ''}
    <text x="${pad+30}" y="${mid+8}" font-family="Arial,Helvetica,sans-serif" font-size="22" font-weight="700" fill="${col}">${r.pos}°</text>
    <text x="${pad+80}" y="${mid+8}" font-family="Arial,Helvetica,sans-serif" font-size="22" font-weight="700" fill="#f0f0f0">${_ogEsc(name.slice(0, 26))}</text>
    ${view === 'team' ? '' : `<text x="${pad+560}" y="${mid+8}" font-family="Arial,Helvetica,sans-serif" font-size="17" fill="rgba(255,255,255,0.42)">${_ogEsc((r.team || '').slice(0, 30))}</text>`}
    <text x="${1200-pad-10}" y="${mid+8}" font-family="Arial,Helvetica,sans-serif" font-size="22" font-weight="700" fill="#f5c400" text-anchor="end">${_ogEsc(r.score)} ${scoreSuffix}</text>`;
  }).join('');
  const body = `
    <text x="${pad}" y="${top+8}" font-family="Arial,Helvetica,sans-serif" font-size="13" font-weight="600" fill="rgba(255,255,255,0.34)" letter-spacing="1.5">POS</text>
    <text x="${pad+80}" y="${top+8}" font-family="Arial,Helvetica,sans-serif" font-size="13" font-weight="600" fill="rgba(255,255,255,0.34)" letter-spacing="1.5">${view === 'team' ? 'TEAM' : 'ATLETA'}</text>
    <text x="${1200-pad-10}" y="${top+8}" font-family="Arial,Helvetica,sans-serif" font-size="13" font-weight="600" fill="rgba(255,255,255,0.34)" text-anchor="end" letter-spacing="1.5">${_ogEsc(scoreLabel)}</text>
    <rect x="${pad}" y="${top+16}" width="1080" height="1" fill="rgba(255,255,255,0.06)"/>
    ${rowsHtml}`;
  return _ogWrap(body, { headerRight });
}

// Logo ICS come data URI base64 (cache) per embeddarlo negli SVG OG
let _ogLogoUri = null;
function _ogLogoDataUri() {
  if (_ogLogoUri !== null) return _ogLogoUri;
  try {
    const p = path.join(FRONTEND_DIR, 'assets', 'logo.png');
    _ogLogoUri = 'data:image/png;base64,' + fs.readFileSync(p).toString('base64');
  } catch { _ogLogoUri = ''; }
  return _ogLogoUri;
}

// Logo xpix.it (stesso file usato lato client, vedi _getXpixLogo in app.js)
// per l'attribuzione con logo vero — non solo testo — anche sulla grafica
// generata server-side per Facebook.
let _ogXpixLogoUri = null;
function _ogXpixLogoDataUri() {
  if (_ogXpixLogoUri !== null) return _ogXpixLogoUri;
  try {
    const p = path.join(FRONTEND_DIR, 'assets', 'xpix-logo.png');
    _ogXpixLogoUri = 'data:image/png;base64,' + fs.readFileSync(p).toString('base64');
  } catch { _ogXpixLogoUri = ''; }
  return _ogXpixLogoUri;
}

// Immagine OG di fallback per una gara: logo ICS in alto + nome gara sotto.
function buildGaraNameSvg(title, subtitle) {
  const esc = s => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  // Wrap del nome gara su massimo 2 righe
  const words = String(title || '').trim().split(/\s+/);
  const lines = []; let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > 22 && cur) { lines.push(cur); cur = w; }
    else cur = (cur ? cur + ' ' : '') + w;
    if (lines.length === 2) break;
  }
  if (cur && lines.length < 2) lines.push(cur);
  if (lines.length === 2 && words.join(' ').length > lines.join(' ').length) lines[1] += '…';
  const fontSize = lines.some(l => l.length > 16) ? 58 : 70;
  const startY = lines.length === 2 ? 400 : 430;
  const titleTspans = lines.map((l, i) => `<text x="600" y="${startY + i*(fontSize+8)}" font-family="Arial,Helvetica,sans-serif" font-size="${fontSize}" font-weight="900" fill="white" text-anchor="middle">${esc(l)}</text>`).join('');
  const logo = _ogLogoDataUri();
  return `<svg width="1200" height="630" xmlns="http://www.w3.org/2000/svg">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="1200" y2="630" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e293b"/></linearGradient></defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect x="0" y="0" width="10" height="630" fill="#e8001d"/>
  ${logo ? `<image href="${logo}" x="470" y="90" width="260" height="160" preserveAspectRatio="xMidYMid meet"/>` : `<text x="600" y="200" font-family="Arial,Helvetica,sans-serif" font-size="40" font-weight="900" fill="white" text-anchor="middle">ICS — ITALIA CYCLING STATS</text>`}
  ${titleTspans}
  ${subtitle ? `<text x="600" y="${startY + lines.length*(fontSize+8) + 10}" font-family="Arial,Helvetica,sans-serif" font-size="30" fill="#94a3b8" text-anchor="middle">${esc(subtitle.slice(0,60))}</text>` : ''}
  <text x="600" y="595" font-family="Arial,Helvetica,sans-serif" font-size="22" fill="#e8001d" font-weight="600" text-anchor="middle">italiacyclingstats.com</text>
</svg>`;
}

// Tempo vincitore da km/media (stessa formula di _calcWinnerTime lato client).
function _ogWinnerTime(km, media) {
  const k = parseFloat(km), m = parseFloat(media);
  if (!k || !m) return '';
  const totalSec = Math.round(k / m * 3600);
  const h = Math.floor(totalSec / 3600);
  const min = Math.floor((totalSec % 3600) / 60);
  const sec = totalSec % 60;
  const mm = String(min).padStart(2, '0'), ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}h ${mm}'${ss}"` : `${mm}'${ss}"`;
}
// Distacco FCI "a 14\"" → "+14\"" (stessa pulizia di _fmtGap lato client).
function _ogFmtGap(tempo) {
  if (!tempo || !String(tempo).trim()) return 'ST';
  return String(tempo).trim().replace(/^a\s*/, '+');
}

// Card OG per una gara SENZA foto disponibile: stessa lista risultati (fino
// a 10) mostrata nelle grafiche Instagram/Post generate lato client, invece
// della card generica con solo il nome della gara — più informativa e
// coerente su tutti i canali di condivisione, non solo su chi ha una foto
// caricata. Righe compatte e centrate verticalmente quando i risultati sono
// pochi (stesso fix applicato a _drawGaraColumn lato client), non stirate a
// riempire tutto lo spazio disponibile.
function buildGaraResultsCardSvg({ title, catLabel, date, mult, km, media, winnerTime, results = [] }) {
  const pad = 60;
  const medal = ['#f5c400', '#dadada', '#cd7f32'];
  // Niente regione in card: il dato non è sempre affidabile nei risultati
  // gara (a differenza della categoria, sempre corretta) — meglio ometterla
  // che rischiare di mostrarne una sbagliata su un'immagine pubblica.
  const headerRight = `
    <text x="1176" y="38" font-family="Arial,Helvetica,sans-serif" font-size="21" font-weight="800" fill="#e8001d" text-anchor="end" letter-spacing="1">${_ogEsc((catLabel || '').toUpperCase())}</text>`;

  const titleStr = (title || '').toUpperCase();
  const fsT = titleStr.length > 34 ? Math.max(26, Math.round(42 * 34 / titleStr.length)) : 42;
  const metaParts = [date, mult ? `×${mult}` : '', km ? `${km} km` : '', media ? `${media} km/h` : '', winnerTime ? `⏱ ${winnerTime}` : ''].filter(Boolean);

  const listTop0 = 150, listBot = 578;
  results = results.slice().sort((a, b) => Number(a.posizione) - Number(b.posizione)).slice(0, 10);   // ora le gare possono avere l'ordine d'arrivo completo
  const n = results.length;
  const availH = listBot - listTop0;
  const rH = n ? Math.min(Math.round(availH / n), Math.round(availH / 6)) : 0;
  const listTop = listTop0 + Math.round((availH - rH * n) / 2);

  const rowsHtml = results.slice(0, 10).map((r, i) => {
    const ry = listTop + i * rH, mid = ry + rH / 2;
    const isFirst = i === 0;
    // staffette: la squadra al posto del corridore, i componenti accanto; ciclocross: niente tempi (non «ST»)
    const squadra = !r.atleta_id && !r.cognome && !r.nome && r.team;
    const name = squadra ? r.team : `${r.cognome || ''} ${r.nome || ''}`.trim();
    const accanto = squadra ? (r.membri || '') : (r.team || '');
    const distacco = r._cx ? '' : _ogFmtGap(r.tempo);
    return `${isFirst
        ? `<rect x="${pad}" y="${ry + 2}" width="${1200 - pad * 2}" height="${rH - 4}" rx="8" fill="rgba(245,196,0,0.07)" stroke="rgba(245,196,0,0.35)"/>`
        : (i % 2 === 0 ? `<rect x="${pad}" y="${ry}" width="${1200 - pad * 2}" height="${rH}" fill="rgba(255,255,255,0.022)"/>` : '')}
    <rect x="${pad + 10}" y="${mid - 15}" width="42" height="30" rx="6" fill="${i < 3 ? medal[i] : 'rgba(255,255,255,0.08)'}"/>
    <text x="${pad + 31}" y="${mid + 7}" font-family="Arial,Helvetica,sans-serif" font-size="17" font-weight="800" fill="${i < 3 ? '#1a1200' : 'rgba(255,255,255,0.5)'}" text-anchor="middle">${String(i + 1).padStart(2, '0')}</text>
    <text x="${pad + 68}" y="${mid + 7}" font-family="Arial,Helvetica,sans-serif" font-size="23" font-weight="700" fill="${i < 3 ? '#f4f4f4' : 'rgba(255,255,255,0.88)'}">${_ogEsc(name.slice(0, 26))}</text>
    <text x="${pad + 560}" y="${mid + 7}" font-family="Arial,Helvetica,sans-serif" font-size="16" fill="rgba(255,255,255,0.4)">${_ogEsc(accanto.slice(0, squadra ? 40 : 26))}</text>
    <text x="${1200 - pad - 10}" y="${mid + 7}" font-family="Arial,Helvetica,sans-serif" font-size="19" font-weight="700" fill="${isFirst ? 'rgba(245,196,0,0.85)' : 'rgba(255,255,255,0.4)'}" text-anchor="end">${_ogEsc(isFirst ? (winnerTime || '') : distacco)}</text>`;
  }).join('');

  const body = `
    <text x="${pad}" y="102" font-family="Arial,Helvetica,sans-serif" font-size="${fsT}" font-weight="800" fill="#f4f4f4">${_ogEsc(titleStr)}</text>
    <text x="${pad}" y="128" font-family="Arial,Helvetica,sans-serif" font-size="18" fill="rgba(255,255,255,0.4)">${_ogEsc(metaParts.join('   ·   '))}</text>
    <rect x="${pad}" y="138" width="${1200 - pad * 2}" height="1" fill="rgba(255,255,255,0.08)"/>
    ${rowsHtml}`;
  return _ogWrap(body, { headerRight });
}

async function renderOgPng(svgStr) {
  try {
    const sharp = require('sharp');
    // JPEG invece di PNG per l'output finale: le card sono foto/pannelli
    // scuri con testo, non grafica piatta — PNG lossless le rendeva 3-5
    // volte piu' pesanti del necessario per un'immagine di anteprima social,
    // un costo diretto in banda (rilevante dopo l'aggiornamento al piano
    // Render Pro per aver esaurito i GB inclusi).
    return await sharp(Buffer.from(svgStr)).flatten({ background: '#0a0c10' }).jpeg({ quality: 85, mozjpeg: true }).toBuffer();
  } catch (e) {
    // Se sharp non supporta SVG, restituisci null (fallback al logo statico)
    console.warn('[og-image] sharp SVG error:', e.message);
    return null;
  }
}

app.get('/api/og-image/atleta/:id', async (req, res) => {
  try {
    const atletaId = req.params.id;
    const cacheKey = `atleta_${atletaId}`;
    // _ogGenerateDeduped: se la generazione fallisce ma esiste già una
    // versione buona precedente (anche scaduta), la riserve invece del logo
    // generico — vedi commento sulla funzione per il perché.
    const buf = await _ogGenerateDeduped(cacheKey, async () => {
      // Statistiche atleta (servono sia per la card foto+testo sia per quella
      // di solo testo): athletes.json da GitHub, affidabile su Render.
      const athletes = (await readDataJsonFromGH('athletes.json')) || {};
      const a = athletes[atletaId] || {};
      const cognome = a.cognome || '', nomeP = a.nome || '';
      const ris = a.risultati || [];
      const p1 = ris.filter(r => Number(r.posizione) === 1).length;
      const p2 = ris.filter(r => Number(r.posizione) === 2).length;
      const p3 = ris.filter(r => Number(r.posizione) === 3).length;
      const p4_10 = ris.filter(r => Number(r.posizione) >= 4 && Number(r.posizione) <= 10).length;
      const badge = (a.categoria || '').replace(/_/g, ' ');
      // Posizione in classifica di categoria: stessi criteri della pagina
      // Classifiche (punti_totali stagionali), confrontata con gli atleti della
      // stessa categoria/genere.
      let pos = null;
      if (a.categoria && a.genere) {
        const peers = Object.values(athletes)
          .filter(x => x.categoria === a.categoria && x.genere === a.genere && (x.punti_totali || 0) > 0)
          .sort((x, y) => (y.punti_totali || 0) - (x.punti_totali || 0));
        const idx = peers.findIndex(x => x.id === atletaId);
        if (idx >= 0) pos = idx + 1;
      }
      const cardData = { cognome, nome: nomeP, team: a.team_attuale || '', badge, punti: a.punti_totali || 0, pos, p1, p2, p3, p4_10 };
      // Stile del video della stagione (come le grafiche di Condividi); se non riesce, la card di prima
      try {
        const photo = await getEntityPhoto('atleta', atletaId).catch(() => null);
        const foto = photo ? await _fetchRawImageBuffer(photo).catch(() => null) : null;
        const n = await _numeriStagione('atleta', atletaId);
        const dati = { ...cardData, badge: _OG_CAT_MAP[a.categoria] || badge, ...(n ? { punti: n.punti, pos: n.pos, p1: n.p1, p2: n.p2, p3: n.p3, p4_10: n.p4_10, badge: _OG_CAT_MAP[n.codice] || badge } : {}) };
        const nuova = await ogStileVideo.immagineAtleta(dati, { logo: _ogLogoDataUri(), foto });
        if (nuova) return nuova;
      } catch (e) { console.warn('[og] atleta in stile video non riuscita:', e.message); }

      // Card di testo piena larghezza (nome, badge, hero punti+posizione,
      // griglia statistiche) sempre come base; se l'atleta ha una foto profilo,
      // sovrapponiamo un avatar circolare in alto a destra — stesso layout
      // della card "Post Quadrato" generata lato client (generateShareCanvas),
      // indicato dall'utente come riferimento esatto da seguire.
      const svg = buildAtletaCardSvg(cardData);
      let b;
      try {
        const photo = await getEntityPhoto('atleta', atletaId);  // URL pubblico o null
        b = photo ? await _ogCardWithAvatar(svg, photo) : null;
      } catch { b = null; }
      if (!b) b = await renderOgPng(svg);
      return b;
    });
    if (!buf) return res.redirect('/assets/og-default.png');
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=1800');
    res.send(buf);
  } catch (e) { res.redirect('/assets/og-default.png'); }
});

// Estrae l'id video da un URL YouTube (watch?v=, youtu.be/, embed/).
function _extractYouTubeId(url) {
  if (!url) return null;
  const m = url.match(/[?&]v=([\w-]{11})/) || url.match(/youtu\.be\/([\w-]{11})/) || url.match(/embed\/([\w-]{11})/);
  return m ? m[1] : null;
}

// Scarica una foto (file locale in uploads/ o URL) come buffer grezzo, senza
// ridimensionarla — il resize/crop dipende da dove verrà usata (sfondo pieno
// per le gare, pannello stretto per le card atleta/team a due colonne).
// Il bucket di xpix risponde a tratti 503 (sovraccarico): si riprova qualche volta prima di arrendersi
async function _fetchWithRetry(url, { tries = 4, timeout = 12000 } = {}) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ItaliaCyclingStatsBot/1.0; +https://italiacyclingstats.com)' } });
      if (r.ok) return { buf: Buffer.from(await r.arrayBuffer()), ct: r.headers.get('content-type') || 'image/jpeg', status: 200 };
      last = r.status;
      if (r.status < 500 && r.status !== 429) break;
    } catch (e) { last = e.message; }
    await new Promise(res => setTimeout(res, 500 * (i + 1)));
  }
  return { buf: null, ct: null, status: last };
}
async function _fetchRawImageBuffer(filename, limits = { tries: 4, timeout: 8000 }) {
  if (!filename) return null;
  try {
    const local = path.join(UPLOADS_DIR, filename);
    if (fs.existsSync(local)) return fs.readFileSync(local);
    const url = /^https?:\/\//.test(filename)
      ? filename
      : `${SUPABASE_PUB}/photos/${filename.replace(/^\/+/, '')}`;
    // User-Agent "da browser": alcuni object storage esterni (es. xpix.it,
    // ospitato su un bucket Hetzner) rifiutano o rallentano richieste con lo
    // User-Agent generico di Node/undici usato di default da fetch() — le
    // foto xpix nella card di condivisione fallivano silenziosamente e
    // ricadevano sul logo statico, senza errore visibile nei log.
    const got = await _fetchWithRetry(url, limits);
    if (!got.buf) { console.error(`[og-image] fetch fallito (${got.status}) per ${url}`); return null; }
    return got.buf;
  } catch (e) { console.error(`[og-image] fetch eccezione per ${filename}:`, e.message); return null; }
}

// Sceglie la strategia di posizionamento per un ritaglio "cover": per le
// foto orizzontali/quadrate 'attention' (analisi entropia/salienza di sharp)
// funziona bene, il ritaglio necessario è modesto. Per le foto VERTICALI
// (tipiche degli scatti da smartphone all'arrivo) il ritaglio verso un
// formato largo è invece drastico — su un caso reale verificato (foto
// 1152x2048 ridotta a una fascia di soli 630px) 'attention' ha scelto lo
// striscione/l'arco d'arrivo sopra la testa del corridore (alto contrasto
// per le righe del tessuto e il fogliame degli alberi) invece del corridore
// stesso, che pur essendo il soggetto ha meno "rumore" visivo grezzo di
// quanto ne rilevi l'euristica. In verticale il fotografo inquadra quasi
// sempre il soggetto vicino al centro: il centro geometrico ('centre',
// default di sharp) si è dimostrato molto più affidabile in questo caso.
function _ogCropPosition(meta) {
  const sharp = require('sharp');
  return (meta && meta.height > meta.width * 1.15) ? 'centre' : sharp.strategy.attention;
}

// Carica una foto e la adatta a 1200x630 PNG (sfondo pieno, usato per le gare).
// Rettangolo di ritaglio manuale — stessa formula di _photoCoverRect lato
// client (app.js), qui su meta.width/height di sharp invece che su un
// elemento Image del DOM. Usato SOLO quando l'admin ha regolato a mano
// zoom/posizione nella modale di condivisione (altrimenti si continua a
// usare il ritaglio automatico 'attention'/'centre' già esistente, che
// resta il default per tutte le gare mai regolate a mano).
function _photoCoverRectServer(meta, W, H, adjust) {
  const { scale = 1, offsetX = 0, offsetY = 0 } = adjust || {};
  const ir = meta.width / meta.height, cr = W / H;
  let baseSw, baseSh;
  if (ir > cr) { baseSh = meta.height; baseSw = baseSh * cr; }
  else { baseSw = meta.width; baseSh = baseSw / cr; }
  const s = Math.max(1.12, scale);
  let sw = baseSw / s, sh = baseSh / s;
  let sx = (meta.width - baseSw) / 2 + (baseSw - sw) / 2 - offsetX * (baseSw / W);
  let sy = (meta.height - baseSh) / 2 + (baseSh - sh) / 2 - offsetY * (baseSh / H);
  sx = Math.max(0, Math.min(sx, meta.width - sw));
  sy = Math.max(0, Math.min(sy, meta.height - sh));
  return { left: Math.round(sx), top: Math.round(sy), width: Math.max(1, Math.round(sw)), height: Math.max(1, Math.round(sh)) };
}
// Un adjust è "attivo" solo se scale/offset si discostano davvero dal default
// — evita di deviare sul ritaglio manuale (e invalidare la cache) per un
// oggetto {scale:1,offsetX:0,offsetY:0} passato ma non voluto dall'utente.
function _hasImgAdjust(adjust) {
  return !!adjust && (adjust.scale > 1.001 || Math.abs(adjust.offsetX || 0) > 0.5 || Math.abs(adjust.offsetY || 0) > 0.5);
}

const { calcola: _calcolaRitaglioGara } = require('../foto-inquadratura');
const { trovaSoggetto: _trovaSoggettoGara, dimensioniFoto: _dimensioniFotoGara } = require('./foto-soggetto');

async function _ritaglioAutomaticoGara(raw, meta, w, h, adjust, verticalCenter) {
  const focus = await _trovaSoggettoGara(raw);
  return _rettangoloRitaglioGara(meta, w, h, focus, adjust, verticalCenter);
}

function _rettangoloRitaglioGara(meta, w, h, focus, adjust, verticalCenter) {
  const size = _dimensioniFotoGara(meta);
  const rect = _calcolaRitaglioGara(size.width, size.height, w, h, focus, adjust || {}, verticalCenter);
  if (!rect) return null;
  const left = Math.round(rect.sx), top = Math.round(rect.sy);
  return {
    left, top, width: Math.min(size.width - left, Math.max(1, Math.round(rect.sw))),
    height: Math.min(size.height - top, Math.max(1, Math.round(rect.sh))),
  };
}

async function _photoToOgPng(filename, adjust) {
  const raw = await _fetchRawImageBuffer(filename);
  if (!raw) return null;
  try {
    const sharp = require('sharp');
    const meta = await sharp(raw).metadata();
    const pipeline = _hasImgAdjust(adjust)
      ? sharp(raw).extract(_photoCoverRectServer(meta, 1200, 630, adjust)).resize(1200, 630, { fit: 'fill' })
      : sharp(raw).resize(1200, 630, { fit: 'cover', position: _ogCropPosition(meta) });
    // Qualità alta (95): a 85 le foto condivise su FB apparivano visibilmente
    // compresse/sgranate — questa è l'immagine finale mostrata nell'anteprima
    // social, vale la pena di qualche KB in più.
    return await pipeline.jpeg({ quality: 95, mozjpeg: true }).toBuffer();
  } catch { return null; }
}

// Card "divisa" (scelta dall'utente tra 3 alternative mostrate a confronto):
// foto INTERA a sinistra, mai coperta da testo, + pannello scuro pieno a
// destra con titolo/podio. Sostituisce la vecchia card a foto intera con
// overlay in degradé (buildGaraResultOverlaySvg, rimossa): su una foto
// podio — soggetto quasi sempre nei due terzi BASSI dell'inquadratura — il
// degradé cadeva esattamente sopra i volti e il podio stesso, la parte più
// importante della foto. Il pannello, superficie piatta indipendente dal
// contenuto della foto, resta sempre leggibile qualunque sia la
// composizione dello scatto (non richiede nessuna analisi del soggetto).
// Genera solo il pannello destro (panelW x H): la foto a sinistra viene
// preparata e composta separatamente, vedi _photoSplitOgPng sotto.
function buildGaraSplitPanelSvg({ catLabel, title, subtitle, results = [], credit = null, panelW, H }) {
  const pad = 40;
  const innerW = panelW - pad * 2;
  const ink = '#f4f5f7', muted = 'rgba(244,245,247,.6)', accent = '#e8001d';
  const medal = ['#f0b400', '#c9ccd1', '#c17a3f'];
  const titleStr = (title || '').toUpperCase();

  // Wrap multi-riga (non solo il taglio-a-una-riga di prima): il pannello è
  // più stretto della vecchia card a piena larghezza, un titolo lungo ci
  // deve stare su 2-3 righe leggibili invece di essere tagliato a metà parola.
  const wrap = (text, fontSize, maxW, maxLines) => {
    const maxChars = Math.max(6, Math.floor(maxW / (fontSize * 0.56)));
    const words = text.split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = '';
    for (const w of words) {
      const test = cur ? cur + ' ' + w : w;
      if (test.length > maxChars && cur) { lines.push(cur); cur = w; } else cur = test;
    }
    if (cur) lines.push(cur);
    if (lines.length > maxLines) {
      lines.length = maxLines;
      lines[maxLines - 1] = lines[maxLines - 1].slice(0, -3) + '...';
    }
    return lines;
  };
  const titleFs = titleStr.length > 34 ? 27 : 31;
  const titleLines = wrap(titleStr, titleFs, innerW, 3);

  const eyebrowY = 54;
  const titleStartY = 92;
  const titleLineH = titleFs + 7;
  const titleHtml = titleLines.map((line, i) =>
    `<text x="${pad}" y="${titleStartY + i * titleLineH}" font-family="Arial,Helvetica,sans-serif" font-size="${titleFs}" font-weight="800" fill="${ink}">${_ogEsc(line)}</text>`
  ).join('');
  const afterTitleY = titleStartY + (titleLines.length - 1) * titleLineH;
  const subtitleY = afterTitleY + 34;

  const rowsTop = subtitleY + 26;
  const rowsBottom = H - 78;
  const n = Math.min(results.length, 3);
  const rH = Math.round((rowsBottom - rowsTop) / n);

  const rows3 = results.slice(0, n).map((r) => {
    const isTeamResult = !r.atleta_id && (r.team || r.team_id);
    const name = isTeamResult ? (r.team || r.team_id) : `${r.cognome || ''} ${r.nome || ''}`.trim();
    const team = isTeamResult ? (r.membri || '') : (r.team || '');   // staffette: i componenti sotto la squadra
    return { r, name, team };
  });
  const fitRow = (text, base, avail) => {
    const est = (text || '').length * base * 0.58;
    return est > avail ? Math.max(12, Math.floor(base * avail / est)) : base;
  };
  const nameFs = rows3.reduce((min, { name }) => Math.min(min, fitRow(name, 22, innerW - 54)), 22);
  const teamFs = rows3.reduce((min, { team }) => Math.min(min, fitRow(team, 14.5, innerW - 54)), 14.5);
  const badgeSize = 30;

  const rowsHtml = rows3.map(({ r, name, team }, i) => {
    const ry = rowsTop + i * rH;
    const mid = ry + rH / 2;
    const time = r._cx ? '' : r.posizione === 1 ? (r.tempo || '') : _ogFmtGap(r.tempo);   // ciclocross: niente tempi
    return `
    ${i > 0 ? `<line x1="${pad}" y1="${ry}" x2="${panelW - pad}" y2="${ry}" stroke="rgba(255,255,255,0.12)"/>` : ''}
    <rect x="${pad}" y="${mid - badgeSize / 2 - 9}" width="${badgeSize}" height="${badgeSize}" rx="6" fill="${medal[i]}"/>
    <text x="${pad + badgeSize / 2}" y="${mid - badgeSize / 2 - 9 + badgeSize / 2 + 5}" font-family="Arial,Helvetica,sans-serif" font-size="14" font-weight="800" fill="#1a1200" text-anchor="middle">${String(r.posizione ?? i + 1).padStart(2, '0')}</text>
    <text x="${pad + badgeSize + 16}" y="${mid - 9}" font-family="Arial,Helvetica,sans-serif" font-size="${nameFs}" font-weight="800" fill="${ink}">${_ogEsc(name)}</text>
    ${team ? `<text x="${pad + badgeSize + 16}" y="${mid + 14}" font-family="Arial,Helvetica,sans-serif" font-size="${teamFs}" font-weight="600" fill="${muted}">${_ogEsc(team)}</text>` : ''}
    ${time ? `<text x="${panelW - pad}" y="${mid - 9}" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="700" fill="${muted}" text-anchor="end">${_ogEsc(time)}</text>` : ''}`;
  }).join('');

  // Logo e nome sito ingranditi e a piena opacità (prima erano piccoli e
  // sbiaditi al 55% — richiesta esplicita dell'utente "voglio che si legga
  // meglio il sito e il logo" dopo aver visto le 3 card a confronto).
  const logo = _ogLogoDataUri();
  const logoH = 34, logoW = 102;
  const footerLogoY = H - 58;
  const siteTextY = H - 58 + logoH / 2 + 6;

  return `<svg width="${panelW}" height="${H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${panelW}" height="${H}" fill="#181c24"/>
  <text x="${pad}" y="${eyebrowY}" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="800" letter-spacing="2" fill="${accent}">RISULTATI${catLabel ? ' · ' + _ogEsc((catLabel || '').toUpperCase()) : ''}</text>
  ${titleHtml}
  ${subtitle ? `<text x="${pad}" y="${subtitleY}" font-family="Arial,Helvetica,sans-serif" font-size="16" fill="${muted}">${_ogEsc(subtitle)}</text>` : ''}
  ${rowsHtml}
  <line x1="${pad}" y1="${rowsBottom}" x2="${panelW - pad}" y2="${rowsBottom}" stroke="rgba(255,255,255,0.14)"/>
  ${logo ? `<image href="${logo}" x="${pad}" y="${footerLogoY}" width="${logoW}" height="${logoH}" preserveAspectRatio="xMidYMid meet"/>` : ''}
  <text x="${pad + (logo ? logoW + 14 : 0)}" y="${siteTextY}" font-family="Arial,Helvetica,sans-serif" font-size="18" font-weight="800" fill="${ink}">italiacyclingstats.com</text>
  ${/xpix/i.test(credit || '') && _ogXpixLogoDataUri()
    ? `<image href="${_ogXpixLogoDataUri()}" x="${pad}" y="${H - 30}" width="16" height="16" preserveAspectRatio="xMidYMid meet"/>
       <text x="${pad + 20}" y="${H - 17}" font-family="Arial,Helvetica,sans-serif" font-size="12.5" font-weight="600" fill="${muted}">xpix.it</text>`
    : credit ? `<text x="${pad}" y="${H - 14}" font-family="Arial,Helvetica,sans-serif" font-size="12.5" font-weight="600" fill="${muted}">📷 ${_ogEsc(credit)}</text>` : ''}
</svg>`;
}

// Anteprima del link Facebook, con lo stesso pannello podio nei tre casi.
function buildGaraFacebookSvg({ title, catLabel, date, place, results }, { racePhoto = '', profilePhoto = '', credit = '' } = {}) {
  const x = 504, right = 1156, contentW = right - x;
  const logo = _ogLogoDataUri();
  const xpix = credit && /xpix/i.test(credit) ? _ogXpixLogoDataUri() : null;
  const fit = (s, preferred, width) => Math.min(preferred, Math.max(1, Math.floor(width / Math.max(1, String(s).length * 0.64))));
  const text = (value, xPos, y, size, { fill = '#fff7ef', weight = 700, anchor = 'start' } = {}) =>
    `<text x="${xPos}" y="${y}" font-family="Arial,Helvetica,sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${_ogEsc(value)}</text>`;
  const displayName = r => [r.cognome, r.nome].filter(Boolean).join(' ') || r.team || r.team_id || '';
  const winnerName = displayName(results[0] || {});
  const name = String(title || '').trim().toUpperCase();
  const ordinal = name.match(/^(\d+[°º]\s+\S+)\s+(.+)$/);
  const titleBody = ordinal ? ordinal[2] : name;
  const words = titleBody.split(/\s+/).filter(Boolean);
  let titleLines = [titleBody];
  if (fit(titleBody, 72, contentW) < 47 && words.length > 1) {
    const middle = titleBody.length / 2;
    let cut = words[0].length;
    for (let i = 0, offset = 0; i < words.length - 1; i++) {
      offset += words[i].length;
      if (Math.abs(offset - middle) < Math.abs(cut - middle)) cut = offset;
      offset++;
    }
    titleLines = [titleBody.slice(0, cut), titleBody.slice(cut).trim()];
  }
  const compact = titleLines.length > 1;
  const titleSize = Math.min(...titleLines.map(line => fit(line, compact ? 48 : 75, contentW)));
  const subject = [results[0]?._cx ? 'CICLOCROSS' : 'STRADA', catLabel].filter(Boolean).join('  /  ').toUpperCase();
  const dateLine = [date, place].filter(Boolean).join(' · ').toUpperCase();
  const stripes = Array.from({ length: 14 }, (_, i) =>
    `<path d="M${178 + i * 26} 0l-183 630" stroke="#293b55" stroke-width="2"/>`).join('');
  const portraitPanel = `<rect width="464" height="630" fill="#101e32"/>
    <path d="M398 0H464V64L302 630H236Z" fill="#351934"/>
    <g clip-path="url(#gara-fb-pane)">${stripes}</g>
    ${profilePhoto
      ? `<rect x="85" y="115" width="294" height="342" rx="15" fill="#08111e" stroke="#516581" stroke-width="2"/>
         <image href="${profilePhoto}" x="93" y="123" width="278" height="326" clip-path="url(#gara-fb-profile)"/>`
      : `<text x="222" y="382" font-family="Arial,Helvetica,sans-serif" font-weight="800" font-size="280" text-anchor="middle" fill="#13243c" stroke="#576b89" stroke-width="4">01</text>
         <rect x="80" y="447" width="66" height="4" fill="#df135b"/>`}
    ${text('VINCITORE', 80, 497, 21, { fill: '#ffb8d1' })}
    ${text(winnerName, 80, 537, fit(winnerName, 30, 352))}`;
  const racePanel = `<image href="${racePhoto}" width="464" height="630"/>
    <rect x="0" y="412" width="464" height="218" fill="url(#gara-fb-shade)"/>
    ${credit ? `<rect x="35" y="519" width="57" height="4" fill="#df135b"/>
      ${text('Foto di gara', 35, 560, 24)}
      ${xpix ? `<image href="${xpix}" x="35" y="574" width="23" height="23"/>` : ''}
      ${text(xpix ? 'xpix.it' : credit, xpix ? 65 : 35, 593, fit(credit, 20, 382), { fill: '#d7e2f0', weight: 400 })}` : ''}`;

  const medals = ['#ffc56f', '#d8e4f2', '#e9a485'];
  const rows = results.slice(0, 3).map((r, i) => {
    const y = 333 + i * 76;
    const rider = displayName(r);
    const team = r.atleta_id ? r.team || '' : r.membri || (r.cognome || r.nome ? r.team || '' : '');
    const time = r._cx ? '' : Number(r.posizione) === 1 ? (r.tempo || '') : _ogFmtGap(r.tempo);
    const maxW = right - 584 - (time ? 132 : 14);
    return `<rect x="${x}" y="${y}" width="${contentW}" height="69" fill="${i === 0 ? '#33182d' : '#0f1d30'}"/>
      ${i === 0 ? `<rect x="${x}" y="${y}" width="5" height="69" fill="#df135b"/>` : ''}
      ${text(String(r.posizione ?? i + 1).padStart(2, '0'), 541, y + 46, 32, { fill: medals[i], anchor: 'middle' })}
      ${text(rider, 584, y + (team ? 31 : 44), fit(rider, 27, maxW))}
      ${team ? text(team, 584, y + 55, fit(team, 19, maxW), { fill: '#c9d8e8', weight: 400 }) : ''}
      ${time ? text(time, right - 12, y + 43, fit(time, 19, 110), { fill: '#d8e4f2', anchor: 'end' }) : ''}`;
  }).join('');

  return `<svg width="1200" height="630" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <clipPath id="gara-fb-pane"><rect width="464" height="630"/></clipPath>
      <clipPath id="gara-fb-profile"><rect x="93" y="123" width="278" height="326" rx="10"/></clipPath>
      <linearGradient id="gara-fb-shade" x2="0%" y2="100%"><stop stop-color="#08111e" stop-opacity="0"/><stop offset="1" stop-color="#08111e"/></linearGradient>
    </defs>
    <rect width="1200" height="630" fill="#08111e"/>
    ${racePhoto ? racePanel : portraitPanel}
    <rect x="464" width="5" height="630" fill="#df135b"/>
    ${logo ? `<image href="${logo}" x="${x}" y="30" width="148" height="62" preserveAspectRatio="xMidYMid meet"/>` : text('ICS', x, 71, 34)}
    ${text(subject, right, 64, fit(subject, 20, 470), { fill: '#c7d7e9', anchor: 'end' })}
    <rect x="${x}" y="109" width="69" height="4" fill="#df135b"/>
    ${ordinal ? text(ordinal[1], x, 165, fit(ordinal[1], 38, contentW), { fill: '#ffb8d1' }) : ''}
    ${titleLines.map((line, i) => text(line, x, (compact ? 206 : 251) + i * 48, titleSize)).join('')}
    ${text(dateLine, x, 292, fit(dateLine, 21, contentW), { fill: '#c4d4e6' })}
    <path d="M${x} 314H${right}" stroke="#3a4b64" stroke-width="2"/>
    ${rows}
    ${text('Ordine d’arrivo completo sul sito', x, 600, 19, { fill: '#d5e0ee', weight: 400 })}
    ${text('italiacyclingstats.com', right, 600, 18, { fill: '#c7d5e6', weight: 400, anchor: 'end' })}
  </svg>`;
}

async function _garaFacebookPhoto(source, adjust, profile = false) {
  const raw = await _fetchRawImageBuffer(source);
  if (!raw) return '';
  try {
    const sharp = require('sharp');
    const [w, h] = profile ? [278, 326] : [464, 630];
    const meta = await sharp(raw).metadata();
    const focus = profile ? null : await _trovaSoggettoGara(raw);
    if (focus?.group && !_hasImgAdjust(adjust)) {
      const { width, height } = _dimensioniFotoGara(meta);
      if (focus.w * width > Math.min(width, height * w / h) * 0.9) {
        const [backdrop, group] = await Promise.all([
          sharp(raw).rotate().resize(w, h, { fit: 'cover' }).blur(20).modulate({ brightness: 0.60 }).toBuffer(),
          sharp(raw).rotate().resize(w, h, { fit: 'inside' }).toBuffer(),
        ]);
        const image = await sharp(backdrop).composite([{ input: group, gravity: 'centre' }]).jpeg({ quality: 90 }).toBuffer();
        return 'data:image/jpeg;base64,' + image.toString('base64');
      }
    }
    const crop = focus ? _rettangoloRitaglioGara(meta, w, h, focus, adjust, 0.45) : null;
    const photo = crop
      ? sharp(raw).rotate().extract(crop).resize(w, h, { fit: 'fill' })
      : !profile && _hasImgAdjust(adjust)
        ? sharp(raw).extract(_photoCoverRectServer(meta, w, h, adjust)).resize(w, h, { fit: 'fill' })
        : sharp(raw).resize(w, h, { fit: 'cover', position: profile ? 'top' : _ogCropPosition(meta) });
    return 'data:image/jpeg;base64,' + (await photo.jpeg({ quality: 90 }).toBuffer()).toString('base64');
  } catch (e) {
    console.warn('[og-image] ritaglio Facebook fallito:', e.message);
    return '';
  }
}

// Compone la card divisa: foto (ritaglio "cover", stessa strategia
// _ogCropPosition del resto delle card gara) a sinistra larga photoW, e il
// pannello SVG (buildGaraSplitPanelSvg) a destra — su un canvas 1200xH pieno
// del colore del pannello, così i due pezzi si accostano senza cuciture.
async function _photoSplitOgPng(filename, panelSvg, adjust, photoW, H) {
  const raw = await _fetchRawImageBuffer(filename);
  if (!raw) return null;
  try {
    const sharp = require('sharp');
    const W = 1200;
    const meta = await sharp(raw).metadata();
    const photoPipeline = _hasImgAdjust(adjust)
      ? sharp(raw).extract(_photoCoverRectServer(meta, photoW, H, adjust)).resize(photoW, H, { fit: 'fill' })
      : sharp(raw).resize(photoW, H, { fit: 'cover', position: _ogCropPosition(meta) });
    const photoBuf = await photoPipeline.jpeg({ quality: 95, mozjpeg: true }).toBuffer();
    const panelBuf = await sharp(Buffer.from(panelSvg)).png().toBuffer();
    const base = sharp({ create: { width: W, height: H, channels: 3, background: '#181c24' } });
    return await base.composite([
      { input: photoBuf, left: 0, top: 0 },
      { input: panelBuf, left: photoW, top: 0 },
    ]).jpeg({ quality: 95, mozjpeg: true }).toBuffer();
  } catch (e) { console.error('[og-image] split card fallita:', e.message); return null; }
}

// Ritaglia una foto in un cerchio (avatar), stesso trattamento della card
// "Post Quadrato" generata lato client (generateShareCanvas/_drawAtleta):
// avatar circolare in alto a destra, non una foto a piena pagina o a
// pannello — è il riferimento visivo esatto indicato dall'utente.
async function _ogCircleAvatar(photoSource, diameter) {
  const raw = await _fetchRawImageBuffer(photoSource);
  if (!raw) return null;
  try {
    const sharp = require('sharp');
    // Ancorato in alto ('top'), non centro/attenzione come le foto gara: le
    // foto profilo (headshot PCS) hanno quasi sempre il viso nella parte alta
    // dell'inquadratura — stessa convenzione già usata lato client per
    // l'avatar della card atleta (_drawAtleta: "ritaglia dall'alto, viso in
    // cima") e per il crop dell'immagine profilo nella pagina atleta
    // (object-position: 50% 0%). Un ritaglio centrato, corretto per le foto
    // di gara (soggetto a figura intera), su un headshot stretto in un
    // cerchio piccolo tagliava il viso in modo molto più evidente.
    const resized = await sharp(raw).resize(diameter, diameter, { fit: 'cover', position: 'top' }).toBuffer();
    const mask = Buffer.from(`<svg width="${diameter}" height="${diameter}"><circle cx="${diameter/2}" cy="${diameter/2}" r="${diameter/2}" fill="#fff"/></svg>`);
    const circle = await sharp(resized).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
    // Bordo sottile per staccare l'avatar dallo sfondo scuro
    const ring = Buffer.from(`<svg width="${diameter}" height="${diameter}"><circle cx="${diameter/2}" cy="${diameter/2}" r="${diameter/2-1}" fill="none" stroke="rgba(255,255,255,0.25)" stroke-width="2"/></svg>`);
    return await sharp(circle).composite([{ input: ring }]).png().toBuffer();
  } catch { return null; }
}

// Compone la card di testo (piena larghezza, stessa identità delle card
// senza foto) con un avatar circolare sovrapposto in alto a destra, quando
// l'atleta/team ha una foto profilo.
async function _ogCardWithAvatar(cardSvg, photoSource, { diameter = 150, cx = 1200 - 66 - 150, cy = 74 } = {}) {
  const buf = await renderOgPng(cardSvg);
  if (!buf) return null;
  const avatar = await _ogCircleAvatar(photoSource, diameter);
  if (!avatar) return buf;
  try {
    const sharp = require('sharp');
    return await sharp(buf).composite([{ input: avatar, left: Math.round(cx), top: Math.round(cy) }]).jpeg({ quality: 85, mozjpeg: true }).toBuffer();
  } catch { return buf; }
}

// Percorso "con foto" (foto gara a piena pagina + risultati in overlay),
// estratto in una funzione a parte per poterlo mettere in gara contro un
// timeout in _generateGaraOgBuffer — vedi commento lì. Ritorna il buffer
// JPEG o null.
async function _generateGaraPhotoBuffer(garaId, card, adjust, cal) {
  try {
    const toImage = async (photoSource, credit) => {
      if (!card.results.length) return _photoToOgPng(photoSource, adjust);
      const racePhoto = await _garaFacebookPhoto(photoSource, adjust);
      return racePhoto ? renderOgPng(buildGaraFacebookSvg(card, { racePhoto, credit })) : null;
    };

    // Alias id calendario (cal.id, quando trovato): il nome ESTESO ufficiale
    // di una gara finisce spesso nell'id di CALENDARIO ("...INSIEME_NELLO_
    // SPORT_3_PROVA_CHALLENGE..."), mentre il gara_id NATIVO scrapato dalla
    // FCI usa una forma più corta ("33_TRIESTE_GORIZIA_UDINE_...")  — una
    // foto caricata a mano viene quasi sempre taggata con l'id di
    // calendario (l'unico noto prima che i risultati siano scrapati), quindi
    // NESSUNO dei 3 alias sotto (che derivano solo dal gara_id nativo con
    // semplici tagli di prefisso/suffisso) può mai combaciare — la pagina
    // vera del sito la trova comunque tramite il cascade di matching
    // completo lato client (garaToCalId), che questo codice server-side non
    // replica. Senza cal.id qui, la condivisione Facebook cadeva sul video
    // come ripiego anche quando la foto esisteva ed era già visibile sulla
    // pagina — segnalato dal vivo (33° Trieste-Gorizia-Udine).
    const uploadedIds = [garaId, ...(cal?.id && cal.id !== garaId ? [cal.id] : [])];
    let uploaded = [];
    for (const uid of uploadedIds) {
      uploaded = await queries.getApprovedRacePhotos(uid).catch(() => []);
      if (uploaded && uploaded.length) break;
    }
    if (uploaded && uploaded.length) {
      const buf = await toImage(uploaded[0].filename || uploaded[0].photo_url, uploaded[0].photographer || null);
      if (buf) return buf;
    }
    const aliases = [garaId, garaId.replace(/^\d+_/, ''), garaId.replace(/_[A-Z0-9]+_[MF]$/, ''), ...(cal?.id ? [cal.id] : [])];
    const [xpix, ic] = await Promise.all([readXpixPhotos(), readICPhotos()]);
    for (const [src, srcCredit] of [[xpix, 'xpix.it'], [ic, 'ciclismo.info']]) {
      for (const alias of aliases) {
        const entry = src[alias];
        if (entry && (entry.url || entry.filename)) {
          // se il file principale non e' raggiungibile (il bucket di xpix risponde a tratti 503) si prova con le altre foto dello stesso album
          const cands = [...new Set([entry.url || entry.filename, ...(Array.isArray(entry.photos) ? entry.photos : [])].filter(Boolean))].slice(0, 5);
          for (const c of cands) {
            const buf = await toImage(c, srcCredit);
            if (buf) return buf;
          }
        }
      }
    }

    if (card.results.length) return null;
    // Niente foto: se c'è un video collegato, usa la sua miniatura come
    // copertina (a piena larghezza, senza pannello podio — la miniatura
    // YouTube è già bassa risoluzione, dividerla a metà la renderebbe
    // illeggibile) — meglio di una card generica se almeno un contenuto
    // reale della gara esiste. Un video può essere stato collegato usando
    // il gara_id del calendario (prima dello scraping) invece di quello
    // reale suffissato: stessi alias usati sopra per le foto.
    const allVideos = await readVideos().catch(() => ({}));
    for (const alias of aliases) {
      const vids = allVideos[alias];
      if (vids && vids.length) {
        const vidId = _extractYouTubeId(vids[0].url);
        if (vidId) {
          const buf = await _photoToOgPng(`https://img.youtube.com/vi/${vidId}/hqdefault.jpg`);
          if (buf) return buf;
        }
      }
    }
  } catch (e) { console.error(`[og-image] lookup foto fallito per ${garaId}:`, e.message); }
  return null;
}

function _officialCxPreviewRows(garaId) {
  const race = _localCxRace(garaId);
  if (!race) return null;
  const file = `ciclocross/${cxLib.seasonOfRace(garaId)}/results.json`;
  const all = _ghCache[file]?.data || readDataJson(file) || [];
  const official = all.filter(row => String(row.gara) === String(race.fci_id));
  const rows = cxLib.buildCx([race], official)
    .rows.filter(row => row.gara_id === garaId).sort((a, b) => a.posizione - b.posizione);
  // senza il vincitore (es. uno straniero, che la FCI non pubblica) l'ordine e' incompleto: meglio non mostrarlo
  if (rows[0]?.posizione !== 1) return null;
  return { cal: { ...race, id: cxLib.calendarId(race) }, resultsRaw: rows, calendar: [] };
}

async function _generateGaraOgBuffer(garaId, adjust) {
  // Nome gara: dal calendario (GitHub, affidabile su Render) o dall'id.
  // Il calendario usa l'id senza suffisso categoria/genere: stesso fallback
  // di /og/gara/:id, altrimenti titolo/data/luogo restano vuoti quando si
  // condivide dalla pagina di una gara già scrapata (id suffissato).
  // Prima i dati completi (con gli arrivi inseriti a mano e le correzioni). Se il database e' lento, una categoria di
  // ciclocross con ordine d'arrivo ufficiale resta condivisibile, ma la grafica si rifa dopo poco.
  const completi = (async () => {
    const [calendar, results] = await Promise.all([readDataJsonFromGH('calendar.json'), readDataJsonFromGH('results_raw.json')]);
    return _datiGara(garaId, calendar || [], results || []);
  })();
  completi.catch(() => {});
  let _dati = null;
  if (_localCxRace(garaId)) {
    let timer;
    _dati = await Promise.race([completi.catch(() => null), new Promise(resolve => { timer = setTimeout(() => resolve(null), 6000); })]);
    clearTimeout(timer);
    if (!_dati?.resultsRaw?.some(r => r.gara_id === garaId)) {
      const ufficiali = _officialCxPreviewRows(garaId);
      if (ufficiali) { _dati = ufficiali; _ogShortLived.add(`gara_${garaId}`); }
    }
  }
  if (!_dati) _dati = await completi;
  const calendar = _dati.calendar || [];
  const cal = _dati.cal;
  const title = cal?.nome || garaId.replace(/_\d{4}-\d{2}-\d{2}.*$/, '').replace(/_/g, ' ');

  // Risultati caricati una sola volta, riusati sia per il pannello podio
  // accanto alla foto (quando c'è) sia per la card "lista risultati" a
  // piena larghezza (quando non c'è) — prima venivano ricaricati solo nel
  // fallback senza foto, la foto e i risultati non comparivano mai insieme.
  // I risultati inseriti a mano (manual_results — es. gare Esordienti/Tipo
  // Pista da foto ordine d'arrivo o inserimento manuale) non finiscono mai
  // nel JSON statico results_raw.json prodotto dallo scraper FCI: senza
  // questo merge (già usato per il testo AI, vedi _buildGaraAiCaption) la
  // card condivisa su Facebook per una gara SOLO manuale non trovava mai
  // risultati e cadeva sempre sulla card generica "solo nome gara" invece
  // di mostrare il podio — segnalato dal vivo condividendo "La Gialla
  // Cycling Tipo Pista".
  let resultsRaw = _dati.resultsRaw || [];
  resultsRaw = await _mergeManualResultsIntoRaw(resultsRaw);
  // Stesso fallback usato per titolo/testo — vedi _resolveGaraResults: senza
  // il fallback PCS, una gara con risultati per ora solo importati da PCS
  // mostrava la foto ma MAI il pannello podio accanto (results.length gate
  // più sotto in _generateGaraPhotoBuffer) — segnalato dal vivo condividendo
  // il Giro FVG Terza Tappa: foto sì, "primi 3" no. Senza il terzo fallback
  // (gara_id nativo diverso da quello ricevuto), una gara dal titolo
  // "combinato" condivisa con l'id di calendario restava sempre senza foto
  // NÉ podio anche a risultati pubblicati — segnalato dal vivo (55° Coppa
  // San Martino).
  let results = await _resolveGaraResults(garaId, cal, resultsRaw, calendar);
  const first = results[0];
  const catCode = first ? _rankingCodeFromRow(first) : null;
  const catLabel = first ? ((catCode && _OG_CAT_MAP[catCode]) || first.categoria || '') : '';
  const raceDate = cal?.data || first?.data || garaId.match(/\d{4}-\d{2}-\d{2}/)?.[0];
  const date = raceDate ? new Date(raceDate).toLocaleDateString('it-IT', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  }) : '';
  const card = { title, catLabel, date, place: cal?.luogo || cal?.regione, results };

  const photoPending = _generateGaraPhotoBuffer(garaId, card, adjust, cal);
  let photoTimer;
  const photo = await Promise.race([
    photoPending,
    new Promise(resolve => { photoTimer = setTimeout(() => resolve(null), 8000); }),
  ]).finally(() => clearTimeout(photoTimer));
  if (photo) return photo;

  if (!adjust) {
    const key = 'gara_' + garaId;
    _ogShortLived.add(key);
    photoPending.then(async buf => {
      if (!buf) return;
      await _ogInFlight.get(key);
      _ogCache.set(key, { buf, ts: Date.now() });
    }).catch(() => {});
  }

  if (first) {
    let profileTimer;
    const profilePending = first.atleta_id
      ? getEntityPhoto('atleta', first.atleta_id).then(url => _garaFacebookPhoto(url, null, true)).catch(() => '')
      : Promise.resolve('');
    const profilePhoto = await Promise.race([
      profilePending,
      new Promise(resolve => { profileTimer = setTimeout(() => resolve(''), 1800); }),
    ]).finally(() => clearTimeout(profileTimer));
    const rendered = await renderOgPng(buildGaraFacebookSvg(card, { profilePhoto }));
    if (rendered) return rendered;
    // Scheda essenziale se il renderer non supporta il pannello illustrato.
    const simple = await renderOgPng(buildGaraResultsCardSvg({
      title, catLabel, date, mult: first.moltiplicatore || 1, km: first.km || '',
      media: first.media || '', winnerTime: _ogWinnerTime(first.km || '', first.media || ''), results,
    }));
    if (simple) return simple;
  }

  const subtitle = [date, card.place].filter(Boolean).join(' · ');
  const svg = buildGaraNameSvg(title, subtitle);
  return await renderOgPng(svg);
}

// Svuota la cache in-memory della grafica OG per una gara, cosi' la prossima
// richiesta rigenera da zero — utile quando il timeout di 3.5s (vedi
// _generateGaraOgBuffer) e' scattato su un caso limite e la card di solo
// testo e' rimasta in cache per i restanti 30 minuti anche se un secondo
// tentativo con piu' margine avrebbe trovato la foto in tempo.
app.post('/api/admin/og-cache-bust/gara/:id', requireAdmin, (req, res) => {
  const garaId = decodeURIComponent(req.params.id);
  const had = _ogCache.delete(`gara_${garaId}`);
  res.json({ ok: true, hadCache: had });
});

// Diagnostica invio email: sendEmail() cattura l'errore internamente e non lo
// espone mai al chiamante (per non rivelare dettagli su endpoint pubblici
// come forgot-password) — qui invece, solo per l'admin, chiamiamo il
// provider direttamente e restituiamo l'errore reale così si vede cosa
// blocca davvero l'invio. Prova prima Brevo (se configurato), altrimenti SMTP.
app.post('/api/admin/test-email', requireAdmin, async (req, res) => {
  const to = (req.body && req.body.to) || req.user.email;
  const subject = 'Test invio email — Italia Cycling Stats';
  const text = 'Email di test per verificare la configurazione email del sito. Se la leggi, funziona!';
  const html = '<p>Email di test per verificare la configurazione email del sito. Se la leggi, funziona!</p>';

  if (process.env.BREVO_API_KEY) {
    try {
      const info = await _sendViaBrevo({ to, subject, html, text });
      return res.json({ ok: true, provider: 'brevo', message: `Inviata a ${to} via Brevo. Controlla la casella (anche spam).`, messageId: info.messageId });
    } catch (e) {
      return res.json({ ok: false, provider: 'brevo', error: e.message, code: e.code, sender: process.env.BREVO_SENDER_EMAIL || process.env.SMTP_USER });
    }
  }

  if (!_transporter) {
    return res.json({ ok: false, error: 'Nessun provider email configurato: manca BREVO_API_KEY oppure SMTP_HOST/SMTP_USER/SMTP_PASS su Render.' });
  }
  try {
    const info = await _transporter.sendMail({
      from: process.env.SMTP_FROM || `"ItaliacritResultati" <${process.env.SMTP_USER}>`,
      to, subject, text, html,
    });
    res.json({ ok: true, provider: 'smtp', message: `Inviata a ${to}. Controlla la casella (anche spam).`, messageId: info.messageId, response: info.response });
  } catch (e) {
    res.json({ ok: false, provider: 'smtp', error: e.message, code: e.code, host: process.env.SMTP_HOST, port: process.env.SMTP_PORT || '587', user: process.env.SMTP_USER });
  }
});

// Regolazione manuale zoom/posizione della foto (?s=scala&ox=..&oy=..),
// impostata nella modale di condivisione — vedi _shareImgAdjust in app.js.
// null se assente/di default, così il ritaglio automatico esistente resta
// invariato per tutte le gare mai regolate a mano.
function _parseImgAdjust(q) {
  const s = parseFloat(q.s), ox = parseFloat(q.ox), oy = parseFloat(q.oy);
  const adjust = {
    scale: Number.isFinite(s) && s > 0 ? s : 1,
    offsetX: Number.isFinite(ox) ? ox : 0,
    offsetY: Number.isFinite(oy) ? oy : 0,
  };
  return _hasImgAdjust(adjust) ? adjust : null;
}

// ── Instagram: grafiche verticali (feed 4:5 e storia 9:16) ──────────────────────────────
// Stessa identita' della card di condivisione (foto della gara + podio), impaginata in verticale:
// foto in alto (con zoom/posizione regolabili come nella modale di condivisione), pannello podio sotto.
const IG_FORMATS = { feed: { W: 1080, H: 1350, photoH: 750 }, story: { W: 1080, H: 1920, photoH: 1100 } };
async function _findGaraPhotoSource(garaId, cal, allowVideo = true) {
  const uploadedIds = [garaId, ...(cal?.id && cal.id !== garaId ? [cal.id] : [])];
  for (const uid of uploadedIds) {
    const up = await queries.getApprovedRacePhotos(uid).catch(() => []);
    if (up && up.length) return { source: up[0].filename || up[0].photo_url, credit: up[0].photographer || null };
  }
  const aliases = [garaId, garaId.replace(/^\d+_/, ''), garaId.replace(/_[A-Z0-9]+_[MF]$/, ''), ...(cal?.id ? [cal.id] : [])];
  const [xpix, ic] = await Promise.all([readXpixPhotos(), readICPhotos()]);
  for (const [src, srcCredit] of [[xpix, 'xpix.it'], [ic, 'ciclismo.info']]) {
    for (const alias of aliases) {
      const e = src[alias];
      if (e && (e.url || e.filename)) return { source: e.url || e.filename, credit: srcCredit };
    }
  }
  if (!allowVideo) return null;
  const allVideos = await readVideos().catch(() => ({}));
  for (const alias of aliases) {
    const vids = allVideos[alias];
    const vid = vids && vids.length ? _extractYouTubeId(vids[0].url) : null;
    if (vid) return { source: `https://img.youtube.com/vi/${vid}/hqdefault.jpg`, credit: null, video: true };
  }
  return null;
}
const _garaFocusLimiter = rateLimit({ windowMs: 60 * 1000, max: 30 });
const _garaFocusCache = new Map();
app.get('/api/gara-photo-focus/:id', _garaFocusLimiter, async (req, res) => {
  const id = req.params.id;
  if (!/^[\p{L}\p{N}_.-]{1,250}$/u.test(id)) return res.status(400).end();
  try {
    let cached = _garaFocusCache.get(id);
    if (!cached || cached.expires <= Date.now()) {
      cached = { expires: Date.now() + 120000, pending: (async () => {
        const calendar = (await readDataJsonFromGH('calendar.json')) || [];
        const cal = _findCalEntryForNativeGaraId(calendar, id);
        const photo = await _findGaraPhotoSource(id, cal, false);
        const focus = photo ? await _trovaSoggettoGara(await _fetchRawImageBuffer(photo.source, { tries: 1, timeout: 4200 })) : null;
        return focus ? { source: photo.source, focus } : null;
      })().catch(() => null) };
      _garaFocusCache.set(id, cached);
      if (_garaFocusCache.size > 200) _garaFocusCache.delete(_garaFocusCache.keys().next().value);
    }
    const result = await cached.pending;
    if (!result) {
      if (_garaFocusCache.get(id) === cached) _garaFocusCache.delete(id);
      return res.status(204).end();
    }
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(result);
  } catch {
    res.status(204).end();
  }
});
async function _generateGaraIgBuffer(garaId, fmt, adjust) {
  const sharp = require('sharp');
  const { W, H, photoH } = IG_FORMATS[fmt];
  const calendar = (await readDataJsonFromGH('calendar.json')) || [];
  const cal = _findCalEntryForNativeGaraId(calendar, garaId);
  const title = cal?.nome || garaId.replace(/_\d{4}-\d{2}-\d{2}.*$/, '').replace(/_/g, ' ');
  let resultsRaw = (await readDataJsonFromGH('results_raw.json')) || [];
  resultsRaw = await _mergeManualResultsIntoRaw(resultsRaw);
  const results = await _resolveGaraResults(garaId, cal, resultsRaw, calendar);
  const first = results[0];
  const catCode = first ? _rankingCodeFromRow(first) : null;
  const catLabel = first ? ((catCode && _OG_CAT_MAP[catCode]) || first.categoria || '') : '';
  const dateShort = cal?.data ? new Date(cal.data).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const subtitle = [dateShort, cal?.luogo || cal?.regione || ''].filter(Boolean).join(' · ');
  const found = await _findGaraPhotoSource(garaId, cal);

  const SC = 1.5, panelH = H - photoH;
  const svg0 = buildGaraSplitPanelSvg({ catLabel, title, subtitle, results, credit: found && found.credit, panelW: W / SC, H: panelH / SC });
  const panelSvg = svg0.replace(/^<svg width="[\d.]+" height="[\d.]+"/, m => { const mm = m.match(/width="([\d.]+)" height="([\d.]+)"/); return `<svg width="${W}" height="${panelH}" viewBox="0 0 ${mm[1]} ${mm[2]}"`; });
  const panelBuf = await sharp(Buffer.from(panelSvg)).png().toBuffer();
  const layers = [{ input: panelBuf, left: 0, top: photoH }];
  const raw = found ? await _fetchRawImageBuffer(found.source) : null;
  if (raw) {
    const meta = await sharp(raw).metadata();
    const crop = found.video ? null : await _ritaglioAutomaticoGara(raw, meta, W, photoH, adjust, 0.46);
    const pipe = crop
      ? sharp(raw).rotate().extract(crop).resize(W, photoH, { fit: 'fill' })
      : _hasImgAdjust(adjust)
        ? sharp(raw).extract(_photoCoverRectServer(meta, W, photoH, adjust)).resize(W, photoH, { fit: 'fill' })
        : sharp(raw).resize(W, photoH, { fit: 'cover', position: _ogCropPosition(meta) });
    layers.unshift({ input: await pipe.jpeg({ quality: 95, mozjpeg: true }).toBuffer(), left: 0, top: 0 });
  }
  return await sharp({ create: { width: W, height: H, channels: 3, background: '#181c24' } }).composite(layers).jpeg({ quality: 93, mozjpeg: true }).toBuffer();
}
app.get('/api/og-image/gara-ig/:id', async (req, res) => {
  const garaId = decodeURIComponent(req.params.id);
  const fmt = req.query.f === 'story' ? 'story' : 'feed';
  const adjust = _parseImgAdjust(req.query);
  const cacheKey = `garaig_${fmt}_${garaId}` + (adjust ? `_${adjust.scale.toFixed(2)}_${Math.round(adjust.offsetX)}_${Math.round(adjust.offsetY)}` : '');
  try {
    const buf = await _ogGenerateDeduped(cacheKey, () => _generateGaraIgBuffer(garaId, fmt, adjust));
    if (!buf) return res.status(404).end();
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(buf);
  } catch (e) { console.error('[ig-image]', e.message); res.status(500).end(); }
});

// Testo Instagram = lo stesso testo generato per Facebook (racconto della gara), senza link nudi
// (su Instagram non sono cliccabili) + riga "link nel profilo", credit foto e hashtag fissi.
async function _igCaptionFor(garaId, settings) {
  const info = await _garaSocialInfo(garaId);
  const media = await _socialMediaFor(garaId);
  const queue = await readSocialQueue();
  const pending = queue.find(p => p.gara_id === garaId && p.caption);
  let caption = pending && pending.caption;
  if (!caption) {
    const stored = await queries.getGaraNarrative(garaId).catch(() => null);
    caption = (stored && stored.text) || await _generateAndStoreGaraNarrative(garaId, {}).catch(() => null);
  }
  if (!caption) caption = await generateSocialCaption({ nome_gara: info.gara_name, winner_label: info.winner, category: info.category, winner_team: info.winner_team, date: info.date, link: '' });
  let text = String(caption || '').split('\n').filter(l => !/https?:\/\/|italiacyclingstats\.com/i.test(l) && l.trim() !== '🔗').join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (settings.credit) text = _withCredit(text, media.credit);
  const tail = [settings.link_line, settings.hashtags].map(s => String(s || '').trim()).filter(Boolean);
  return [text, ...tail].join('\n\n').slice(0, 2200);
}
// Registro delle pubblicazioni Instagram (anti-doppioni): [{gara_id, kind, media_id, posted_at}]
const SOCIAL_IG_LOG_KEY = 'social_instagram_log';
async function readIgLog() {
  let v = null;
  if (supabase) {
    const { data } = await supabase.from('kv_store').select('value').eq('key', SOCIAL_IG_LOG_KEY).maybeSingle();
    v = data && data.value;
  } else {
    try { v = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/social-instagram-log.json'), 'utf8')); } catch { v = null; }
  }
  return Array.isArray(v) ? v : [];
}
async function writeIgLog(arr) {
  if (supabase) {
    const { error } = await supabase.from('kv_store').upsert({ key: SOCIAL_IG_LOG_KEY, value: arr, updated_at: new Date().toISOString() });
    if (error) throw new Error('Supabase write error: ' + error.message);
    return;
  }
  fs.writeFileSync(path.join(__dirname, '../data/social-instagram-log.json'), JSON.stringify(arr, null, 2));
}
// Pubblica un'immagine su Instagram (feed o storia): contenitore -> attesa elaborazione -> pubblicazione.
async function postToInstagram(kind, imageUrl, caption, accKey = 'ics') {
  const acc = _igAcc(accKey);
  if (!acc) throw new Error('Account Instagram non configurato su Render');
  let st = await instagramStatus(true, accKey);
  if (st.state !== 'linked') { await new Promise(r => setTimeout(r, 1500)); st = await instagramStatus(true, accKey); }
  // errore momentaneo di Facebook: se poco fa l'account risultava collegato si usa quello
  if (st.state !== 'linked' && _igLastLinked[accKey]) st = _igLastLinked[accKey];
  if (st.state !== 'linked') {
    const why = st.state === 'not_linked' ? 'alla Pagina Facebook non risulta collegato nessun account Instagram'
      : st.state === 'no_fb' ? 'FB_PAGE_ID o FB_PAGE_TOKEN mancanti su Render'
      : `Facebook risponde: ${st.message || 'errore sconosciuto'}${st.code ? ' (code ' + st.code + ')' : ''}`;
    throw new Error('Account Instagram non raggiungibile — ' + why);
  }
  const token = acc.token, base = `https://graph.facebook.com/v19.0`;
  const post = async (url, b) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b), signal: AbortSignal.timeout(45000) });
    const j = await r.json();
    if (j.error) throw new Error(`Instagram API: ${j.error.message} (code ${j.error.code})`);
    return j;
  };
  const waitReady = async (cid) => {
    for (let i = 0; i < 15; i++) {
      const r = await fetch(`${base}/${cid}?fields=status_code&access_token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(15000) });
      const j = await r.json();
      if (j.status_code === 'FINISHED') return;
      if (j.status_code === 'ERROR' || j.status_code === 'EXPIRED') throw new Error('Instagram non riesce a elaborare immagine (' + j.status_code + ')');
      await new Promise(res => setTimeout(res, 2000));
    }
  };
  const urls = Array.isArray(imageUrl) ? imageUrl : [imageUrl];
  let creation;
  if (kind === 'feed' && urls.length > 1) {
    // carosello: una "figlia" per immagine, poi il contenitore che le raggruppa (con il testo)
    const kids = [];
    for (const u of urls) {
      const k = await post(`${base}/${st.ig.id}/media`, { image_url: u, is_carousel_item: true, access_token: token });
      await waitReady(k.id);
      kids.push(k.id);
    }
    creation = await post(`${base}/${st.ig.id}/media`, { media_type: 'CAROUSEL', children: kids.join(','), caption, access_token: token });
  } else if (kind === 'story' && urls.length > 1) {
    // piu' storie di fila (es. Vincitore + Risultati): una per immagine, nell'ordine
    let last = null;
    for (const u of urls) {
      const c = await post(`${base}/${st.ig.id}/media`, { image_url: u, media_type: 'STORIES', access_token: token });
      await waitReady(c.id);
      last = await post(`${base}/${st.ig.id}/media_publish`, { creation_id: c.id, access_token: token });
    }
    return last;
  } else {
    const body = { image_url: urls[0], access_token: token };
    if (kind === 'story') body.media_type = 'STORIES'; else body.caption = caption;
    creation = await post(`${base}/${st.ig.id}/media`, body);
  }
  await waitReady(creation.id);
  return await post(`${base}/${st.ig.id}/media_publish`, { creation_id: creation.id, access_token: token });
}
app.post('/api/admin/social/instagram/publish', requireAdmin, async (req, res) => {
  try {
    if (!_fbConfigured()) return res.status(400).json({ error: 'Facebook/Instagram non configurato' });
    const b = req.body || {};
    const id = String(b.gara_id || '');
    const kind = b.kind === 'story' ? 'story' : 'feed';
    if (!id) return res.status(400).json({ error: 'Gara mancante' });
    const log = await readIgLog();
    if (log.some(l => l.gara_id === id && l.kind === kind) && !b.force) return res.status(409).json({ error: kind === 'story' ? 'La storia di questa gara è già stata pubblicata.' : 'Questo post è già stato pubblicato su Instagram.', already: true });
    const caption = String(b.caption || '').trim().slice(0, 2200);
    if (kind === 'feed' && !caption) return res.status(400).json({ error: 'Testo vuoto' });
    const s = parseFloat(b.s), ox = parseFloat(b.ox), oy = parseFloat(b.oy);
    const adj = (Number.isFinite(s) && s > 1 ? `&s=${s}` : '') + (Number.isFinite(ox) && ox ? `&ox=${Math.round(ox)}` : '') + (Number.isFinite(oy) && oy ? `&oy=${Math.round(oy)}` : '');
    const imageUrl = `${API_BASE_URL}/api/og-image/gara-ig/${encodeURIComponent(id)}?f=${kind}${adj}`;
    const out = await postToInstagram(kind, imageUrl, caption);
    log.push({ gara_id: id, kind, media_id: out.id || null, posted_at: new Date().toISOString() });
    await writeIgLog(log);
    _igStatusCache = {};
    res.json({ ok: true, media_id: out.id || null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// Pubblicazione dell'immagine generata nel browser (la stessa grafica della finestra di condivisione:
// foto + vincitore/risultati, credit foto, regola xpix). L'immagine viene tenuta in memoria pochi minuti
// a un indirizzo pubblico casuale, perche' Instagram la scarica da un URL.
const _igTmp = new Map();
app.get('/api/ig-tmp/:token', (req, res) => {
  const e = _igTmp.get(String(req.params.token).replace(/\.jpg$/, ''));
  if (!e || e.exp < Date.now()) return res.status(404).end();
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.send(e.buf);
});
// Ultime gare con risultati (una riga per gara/categoria) con lo stato di pubblicazione su Instagram.
app.get('/api/admin/social/instagram/recent', requireAdmin, async (req, res) => {
  try {
    const raw = (await readDataJsonFromGH('results_raw.json')) || [];
    const today = new Date().toISOString().slice(0, 10);
    const byId = new Map();
    for (const r of raw) {
      if (!r.gara_id || Number(r.posizione) !== 1) continue;
      const d = String(r.data || '').slice(0, 10);
      if (!d || d > today) continue;
      if (!byId.has(r.gara_id)) byId.set(r.gara_id, { gara_id: r.gara_id, name: r.nome_gara || r.gara_id, date: d, category: r.categoria || '', winner: `${r.cognome || ''} ${r.nome || ''}`.trim() });
    }
    const log = await readIgLog();
    const list = [...byId.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30)
      .map(g => ({ ...g, feed: log.some(l => l.gara_id === g.gara_id && l.kind === 'feed'), story: log.some(l => l.gara_id === g.gara_id && l.kind === 'story') }));
    res.json({ races: list });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// Sblocca una gara gia' pubblicata (es. dopo aver eliminato il post da Instagram) per poterla ripubblicare.
app.post('/api/admin/social/instagram/unlock', requireAdmin, async (req, res) => {
  try {
    const id = String((req.body && req.body.gara_id) || ''), kind = (req.body && req.body.kind) === 'story' ? 'story' : 'feed';
    const acc = String((req.body && req.body.acc) || 'ics');
    const log = await readIgLog();
    const next = log.filter(l => !(l.gara_id === id && l.kind === kind && (l.acc || 'ics') === acc));
    await writeIgLog(next);
    res.json({ ok: true, removed: log.length - next.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/admin/social/instagram/posted', requireAdmin, async (req, res) => {
  try {
    const id = String(req.query.gara || '');
    const log = await readIgLog();
    const has = (acc, kind) => log.some(l => l.gara_id === id && l.kind === kind && (l.acc || 'ics') === acc);
    // Toscana Crit consigliato se la gara e' in Toscana (regione dal calendario o dai risultati)
    let tosc = false;
    try {
      const calendar = (await readDataJsonFromGH('calendar.json')) || [];
      const cal = _findCalEntryForNativeGaraId(calendar, id);
      const raw = (await readDataJsonFromGH('results_raw.json')) || [];
      tosc = /toscana/i.test(String(cal && cal.regione || '')) || raw.some(r => r.gara_id === id && /toscana/i.test(String(r.regione || '')));
    } catch {}
    // classifica (id "CLASS_<categoria>__<regione>__<mese>_<data>"): Toscana Crit consigliato se la classifica e della Toscana
    if (id.startsWith('CLASS_')) tosc = /toscana/i.test(String(req.query.region || ''));
    const accounts = [];
    for (const a of _igAccounts()) {
      const st = await instagramStatus(false, a.key).catch(() => null);
      accounts.push({ key: a.key, label: a.label, logo: (st && st.ig && st.ig.profile_picture_url) || null, username: (st && st.ig && st.ig.username) || null, feed: has(a.key, 'feed'), story: has(a.key, 'story'), suggested: a.key === 'ics', toscana_race: a.key === 'toscana' && tosc });
    }
    res.json({ accounts, feed: has('ics', 'feed'), story: has('ics', 'story') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/social/instagram/publish-image', requireAdmin, async (req, res) => {
  let tokens = [];
  try {
    if (!_fbConfigured()) return res.status(400).json({ error: 'Facebook/Instagram non configurato' });
    const b = req.body || {};
    const id = String(b.gara_id || '');
    const kind = b.kind === 'story' ? 'story' : 'feed';
    if (!id) return res.status(400).json({ error: 'Gara mancante' });
    const rawImgs = (Array.isArray(b.images) && b.images.length ? b.images : [b.image]).slice(0, kind === 'feed' ? 10 : 4);
    const bufs = [];
    for (const im of rawImgs) {
      const m = /^data:image\/jpeg;base64,(.+)$/.exec(String(im || ''));
      if (!m) return res.status(400).json({ error: 'Immagine mancante o non valida' });
      const buf = Buffer.from(m[1], 'base64');
      if (buf.length < 5000 || buf.length > 8 * 1024 * 1024) return res.status(400).json({ error: 'Immagine non valida' });
      bufs.push(buf);
    }
    const log = await readIgLog();
    const wanted = (Array.isArray(b.accounts) && b.accounts.length ? b.accounts : ['ics']).map(String).filter(k => _igAcc(k));
    if (!wanted.length) return res.status(400).json({ error: 'Nessun account Instagram selezionato' });
    const todo = wanted.filter(k => !log.some(l => l.gara_id === id && l.kind === kind && (l.acc || 'ics') === k));
    if (!todo.length) return res.status(409).json({ error: kind === 'story' ? 'La storia di questa gara è già stata pubblicata su questo profilo.' : 'Questo post è già stato pubblicato su questo profilo.', already: true });
    const settings = await readSocialIg();
    let caption = '';
    if (kind === 'feed') {
      const body = String(b.caption || '').split('\n').filter(l => !/https?:\/\/|italiacyclingstats\.com/i.test(l) && l.trim() !== '🔗').join('\n').replace(/\n{3,}/g, '\n\n').trim();
      if (!body) return res.status(400).json({ error: 'Testo vuoto' });
      caption = [body, settings.link_line, settings.hashtags].map(s => String(s || '').trim()).filter(Boolean).join('\n\n').slice(0, 2200);
    }
    for (const [k, v] of _igTmp) if (v.exp < Date.now()) _igTmp.delete(k);
    const origin = process.env.RENDER_EXTERNAL_URL || 'https://italiacrit.onrender.com';
    const urls = bufs.map(buf => {
      const tk = require('crypto').randomBytes(16).toString('hex');
      _igTmp.set(tk, { buf, exp: Date.now() + 10 * 60 * 1000 });
      tokens.push(tk);
      return `${origin}/api/ig-tmp/${tk}.jpg`;
    });
    const results = [];
    for (const k of todo) {
      try {
        const out = await postToInstagram(kind, urls.length > 1 ? urls : urls[0], caption, k);
        log.push({ gara_id: id, kind, acc: k, slides: urls.length, media_id: out.id || null, posted_at: new Date().toISOString() });
        await writeIgLog(log);
        results.push({ acc: k, label: _igAcc(k).label, ok: true });
      } catch (e) { results.push({ acc: k, label: _igAcc(k).label, ok: false, error: e.message }); }
    }
    _igStatusCache = {};
    const failed = results.filter(r => !r.ok);
    if (failed.length === results.length) return res.status(500).json({ error: failed.map(f => `${f.label}: ${f.error}`).join(' | '), results });
    res.json({ ok: true, results, partial: failed.length > 0 });
  } catch (e) { res.status(500).json({ error: e.message }); }
  finally { if (tokens.length) setTimeout(() => tokens.forEach(tk => _igTmp.delete(tk)), 60 * 1000); }
});
// Anteprima (nessuna pubblicazione): grafiche feed/storia e testo per una gara, di default l'ultima con risultati.
app.get('/api/admin/social/instagram/preview', requireAdmin, async (req, res) => {
  try {
    let id = req.query.gara ? String(req.query.gara) : '';
    if (!id) {
      const raw = (await readDataJsonFromGH('results_raw.json')) || [];
      const today = new Date().toISOString().slice(0, 10);
      let best = null;
      for (const r of raw) {
        if (!r.gara_id || Number(r.posizione) !== 1) continue;
        const d = String(r.data || '').slice(0, 10);
        if (d && d <= today && (!best || d > best.d)) best = { id: r.gara_id, d };
      }
      if (!best) return res.status(404).json({ error: 'Nessuna gara con risultati trovata' });
      id = best.id;
    }
    if (req.query.only === 'latest') return res.json({ gara_id: id, ...(await _garaSocialInfo(id)) });
    const info = await _garaSocialInfo(id);
    const settings = await readSocialIg();
    const enc = encodeURIComponent(id), q = `&adj=${Date.now()}`;
    const log = await readIgLog();
    res.json({
      gara_id: id, ...info,
      posted: { feed: log.some(l => l.gara_id === id && l.kind === 'feed'), story: log.some(l => l.gara_id === id && l.kind === 'story') },
      img_base: `${API_BASE_URL}/api/og-image/gara-ig/${enc}`,
      feed: `${API_BASE_URL}/api/og-image/gara-ig/${enc}?f=feed${q}`,
      story: `${API_BASE_URL}/api/og-image/gara-ig/${enc}?f=story${q}`,
      caption: await _igCaptionFor(id, settings),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

function _cachedGaraOgImage(garaId, adjust = null) {
  // Una regolazione manuale rende la cache condivisa "gara_<id>" inadatta
  // (sovrascriverebbe/servirebbe l'inquadratura di un altro utente) — la
  // chiave include quindi i parametri quando presenti.
  const cacheKey = `gara_${garaId}` + (adjust ? `_${adjust.scale.toFixed(2)}_${Math.round(adjust.offsetX)}_${Math.round(adjust.offsetY)}` : '');
  return _ogGenerateDeduped(cacheKey, () => _generateGaraOgBuffer(garaId, adjust));
}

async function _warmGaraFacebookPreview(garaId) {
  let timer;
  try {
    return await Promise.race([
      _cachedGaraOgImage(garaId),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 20000); }),
    ]);
  } finally { clearTimeout(timer); }
}

app.get('/api/og-image/gara/:id', async (req, res) => {
  const garaId = decodeURIComponent(req.params.id);
  const adjust = _parseImgAdjust(req.query);
  try {
    const buf = await _cachedGaraOgImage(garaId, adjust);
    if (!buf) return res.redirect('/assets/og-default.png');
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=1800');
    res.send(buf);
  } catch (e) { res.redirect('/assets/og-default.png'); }
});

app.get('/api/og-image/team/:id', async (req, res) => {
  try {
    const teamId = decodeURIComponent(req.params.id);
    const cacheKey = `team_${teamId}`;
    const buf = await _ogGenerateDeduped(cacheKey, async () => {
      // Bug corretto: confrontava r.team (il NOME visualizzato, es. "Team
      // Hoppla'") con teamId (lo slug id, es. "TEAM_HOPPLA") — non
      // corrispondevano mai, quindi l'immagine falliva sempre e finiva sul logo
      // generico di default. Va confrontato team_id. Anche readDataJsonFromGH
      // invece di readDataJson (locale, non affidabile su Render), come il
      // resto delle route OG.
      const [results, teams] = await Promise.all([
        readDataJsonFromGH('results_raw.json'),
        readDataJsonFromGH('teams.json'),
      ]);
      const teamRows = (results || []).filter(r => (r.team_id || '') === teamId);
      if (!teamRows.length) return null;
      const teamName = (teams || {})[teamId]?.nome || teamId.replace(/_/g, ' ');
      const punti = (teams || {})[teamId]?.punti_totali || 0;
      const wins  = teamRows.filter(r => Number(r.posizione) === 1).length;
      const top3  = teamRows.filter(r => Number(r.posizione) <= 3).length;
      const races = new Set(teamRows.map(r => r.gara_id)).size;
      const riders = new Set(teamRows.map(r => r.atleta_id)).size;
      const teamCardData = { nome: teamName, punti, wins, top3, races, riders };
      try {
        const photo = await getEntityPhoto('team', teamId).catch(() => null);
        const foto = photo ? await _fetchRawImageBuffer(photo).catch(() => null) : null;
        const primi10 = teamRows.filter(r => Number(r.posizione) >= 1 && Number(r.posizione) <= 10).length;
        const conta = {}; for (const r of teamRows) if (r.categoria) conta[r.categoria] = (conta[r.categoria] || 0) + 1;
        const cat = String(Object.keys(conta).sort((x, y) => conta[y] - conta[x])[0] || '').replace(/_/g, ' ');
        const n = await _numeriStagione('team', teamId);
        const dati = { nome: teamName, badge: _OG_CAT_MAP[cat.replace(/ /g, '_')] || cat || 'TEAM', punti, vittorie: wins, podi: top3, primi10, gare: races, corridori: riders,
          ...(n ? { badge: _OG_CAT_MAP[n.codice] || n.codice, punti: n.punti, vittorie: n.p1, podi: n.p1 + n.p2 + n.p3, primi10: n.p1 + n.p2 + n.p3 + n.p4_10, gare: n.gare, corridori: n.corridori } : {}) };
        const nuova = await ogStileVideo.immagineTeam(dati, { logo: _ogLogoDataUri(), foto });
        if (nuova) return nuova;
      } catch (e) { console.warn('[og] team in stile video non riuscita:', e.message); }

      // Card di testo piena larghezza come base, con avatar circolare in alto
      // a destra sovrapposto se il team ha un logo/foto profilo (override
      // admin) — stessa impostazione dell'atleta.
      const svg = buildTeamCardSvg({ ...teamCardData, badge: 'TEAM' });
      let b;
      try {
        const photo = await getEntityPhoto('team', teamId);
        b = photo ? await _ogCardWithAvatar(svg, photo) : null;
      } catch { b = null; }
      if (!b) b = await renderOgPng(svg);
      return b;
    });
    if (!buf) return res.redirect('/assets/og-default.png');
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=1800');
    res.send(buf);
  } catch (e) { res.redirect('/assets/og-default.png'); }
});

app.get('/api/og-image/class/:id', async (req, res) => {
  try {
    const cacheKey = `class_${req.params.id}`;
    const buf = await _ogGenerateDeduped(cacheKey, async () => {
      const { cx, catLabelText, region, monthLabel, ranking } = await _computeClassRanking(req.params.id);
      if (!ranking.length) return null;
      // con la foto dell'ultima vittoria del primo (se esiste): foto a sinistra, classifica a destra
      try {
        const lead = ranking[0];
        if (lead && lead.atleta_id) {
          const items = await _fotoClassifica([lead.atleta_id], false, cx);
          const it = items.find(x => x.tipo === 'vittoria') || items[0];
          if (it) {
            const photoW = 440, panel = buildClassSplitPanelSvg({ catLabel: catLabelText, region, month: monthLabel, rows: ranking, panelW: 1200 - photoW, H: 630 });
            const b = await _photoSplitOgPng(it.url, panel, null, photoW, 630);
            if (b) return b;
          }
        }
      } catch (e) { console.warn('[og-image] classifica con foto:', e.message); }
      const svg = buildClassCardSvg({ catLabel: catLabelText, region, month: monthLabel, rows: ranking });
      return await renderOgPng(svg);
    });
    if (!buf) return res.redirect('/assets/og-default.png');
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=1800');
    res.send(buf);
  } catch (e) { res.redirect('/assets/og-default.png'); }
});

// ── Meta tag per-pagina iniettati DIRETTAMENTE nell'HTML reale della SPA ────
// (Fase 3 SEO — sostituisce il redirect verso /og/... per Googlebot e affini)
// Il redirect usato finora per i motori di ricerca (302 verso /og/gara/:id,
// la cui pagina dichiara poi canonical="torna all'URL originale") creava un
// ciclo redirect→canonical-di-ritorno che Google può interpretare come "non
// so quale sia la pagina vera" — coerente con le esclusioni osservate in
// Search Console ("pagina alternativa con canonical appropriato", "Google ha
// scelto una canonica diversa", pagine "rilevate ma non indicizzate"). La
// soluzione corretta (e quella che Google raccomanda oggi, niente più
// "dynamic rendering" via redirect) è servire la STESSA identica pagina SPA
// (stesso file, stesso app.js, nessuna perdita di interattività) ma con
// <title>/<meta description>/<link canonical>/<meta og:...> già corretti fin
// dalla PRIMA risposta HTTP, con status 200, per QUALSIASI visitatore — non
// solo i bot, non serve nemmeno più distinguerli per queste pagine.
let _indexHtmlTemplate = null, _indexHtmlTemplateTs = 0;
function _readIndexHtmlTemplate() {
  // Cache breve (60s): il file cambia solo ad ogni deploy, rileggerlo ad ogni
  // richiesta di /gara|atleta|team/:id sarebbe uno stat+read di troppo su un
  // file che in pratica non cambia mai durante l'uptime del processo.
  if (_indexHtmlTemplate && Date.now() - _indexHtmlTemplateTs < 60000) return _indexHtmlTemplate;
  _indexHtmlTemplate = fs.readFileSync(path.join(FRONTEND_DIR, 'index.html'), 'utf8');
  _indexHtmlTemplateTs = Date.now();
  return _indexHtmlTemplate;
}
function _visibleSummary(title, details, content) {
  return `<section id="page-summary" aria-labelledby="summary-title">
    <h1 id="summary-title">${_ogHtmlEsc(title)}</h1>
    <p>${_ogHtmlEsc(details)}</p>
    ${content}
  </section>`;
}
// Il testo e' per i motori di ricerca e per chi non ha JavaScript: agli altri, mentre la pagina si prepara, si vede solo il logo.
const _summaryStyle = `<style>
  #page-summary {max-width:72rem;margin:0 auto;padding:calc(var(--nav-h, 0px) + 1rem) 1rem 1rem}
  html:not(.ics-js) body:has(#page-summary) #app {padding-top:0}
  html.ics-js #page-summary {display:none}
</style>`;
const _summaryHandoff = `<script>
  (() => {
    const summary = document.getElementById('page-summary');
    const app = document.getElementById('app');
    const html = document.documentElement;
    const initialUrl = location.pathname + location.hash;
    let waited = html.classList.contains('n-cambio');
    function update() {
      const loading = html.classList.contains('n-cambio');
      waited ||= loading;
      const navigated = location.pathname + location.hash !== initialUrl;
      const ready = waited ? !loading : window.__icsReady && app.querySelector('main h1, main h2');
      if (!navigated && !ready) return;
      summary.remove();
      observer.disconnect();
      window.removeEventListener('icsReady', update);
    }
    const observer = new MutationObserver(update);
    observer.observe(html, {attributes:true, attributeFilter:['class']});
    observer.observe(app, {childList:true, subtree:true});
    window.addEventListener('icsReady', update);
    update();
  })();
</script>`;
function _injectHeadTags(html, { title, desc, canonical, ogImage, noscript, jsonld, visibleSummary }) {
  const t = _ogHtmlEsc(title), d = _ogHtmlEsc(desc), c = _ogHtmlEsc(canonical), img = _ogHtmlEsc(ogImage);
  if (noscript) html = html.replace(/<body([^>]*)>/i, (m) => `${m}<noscript>${noscript}</noscript>`);
  if (visibleSummary) {
    html = html.replace('</head>', () => `${_summaryStyle}</head>`);
    html = html.replace('<div id="app">', () => `${visibleSummary}<div id="app">`);
    // L'osservatore si installa dopo il markup ma prima del bootstrap della SPA.
    html = html.replace('<!-- Tooltip sparkline -->', () => `${_summaryHandoff}<!-- Tooltip sparkline -->`);
  } else {
    const seo = `<div id="seo-static" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap"><h1>${t.replace(/ \| ICS$/, '')}</h1><p>${d}</p>${noscript || ''}</div>`;
    html = html.replace(/<div id="app">/, () => `<div id="app">${seo}`);
  }
  if (jsonld && jsonld.length) html = html.replace('</head>', () => jsonld.map(o => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`).join('\n') + '\n</head>');
  return html
    .replace(/<title>[^<]*<\/title>/, `<title>${t}</title>`)
    .replace(/<meta name="description" content="[^"]*"\s*\/>/, `<meta name="description" content="${d}" />`)
    .replace(/<meta property="og:title" content="[^"]*"\s*\/>/, `<meta property="og:title" content="${t}" />`)
    .replace(/<meta property="og:description" content="[^"]*"\s*\/>/, `<meta property="og:description" content="${d}" />`)
    .replace(/<link rel="canonical" href="[^"]*"\s*\/>/, `<link rel="canonical" href="${c}" />`)
    .replace(/<meta property="og:url" content="[^"]*"\s*\/>/, `<meta property="og:url" content="${c}" />`)
    .replace(/<meta property="og:image" content="[^"]*"\s*\/>/, `<meta property="og:image" content="${img}" />`);
}

// ── Foto e video delle gare per i motori di ricerca ──────────────────────────────────────────────
// Foto caricate (race_photos, approvate) e video (kv 'videos'): nella pagina gara arrivano solo dopo il JavaScript, quindi Google non li
// vede. Qui diventano dati strutturati (VideoObject / ImageObject) nella prima risposta, e voci di sitemap immagini/video.
let _mediaIdx = { ts: 0, videos: null, photos: null };
async function _mediaIndex() {
  if (_mediaIdx.videos && Date.now() - _mediaIdx.ts < 10 * 60 * 1000) return _mediaIdx;
  const videos = await readVideos().catch(() => ({}));
  const photos = new Map();
  if (supabase) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from('race_photos').select('gara_id, filename, caption, photographer, display_name').eq('status', 'approved').order('id').range(from, from + 999);
      if (error || !data || !data.length) break;
      for (const r of data) (photos.get(r.gara_id) || photos.set(r.gara_id, []).get(r.gara_id)).push(r);
      if (data.length < 1000) break;
    }
  }
  const kv = async k => { try { const { data } = await supabase.from('kv_store').select('value').eq('key', k).maybeSingle(); let v = data && data.value; if (typeof v === 'string') v = JSON.parse(v); return v || {}; } catch (_) { return {}; } };
  const xpix = supabase ? await kv('xpix_photos') : {}, ic = supabase ? await kv('ic_photos') : {};
  _mediaIdx = { ts: Date.now(), videos, photos, xpix, ic };
  return _mediaIdx;
}
const _photoUrl = (pageUrl, filename) => `${pageUrl}/foto/${encodeURIComponent(filename)}`;
const _ytId = u => (String(u || '').match(/(?:v=|youtu\.be\/|\/embed\/|\/live\/|\/shorts\/)([\w-]{11})/) || [])[1] || null;
// ids: id della pagina + id di calendario della stessa gara (i media sono salvati con l'uno o con l'altro)
async function _mediaForIds(ids) {
  const ix = await _mediaIndex(), seenV = new Set(), videos = [], photos = [], ext = [], seenE = new Set();
  const addExt = e => { if (e.url && !seenE.has(e.url) && ext.length < 8) { seenE.add(e.url); ext.push(e); } };
  for (const id of ids.filter(Boolean)) {
    for (const v of (ix.videos[id] || [])) { const y = _ytId(v.url); if (y && !seenV.has(y)) { seenV.add(y); videos.push({ ...v, yt: y }); } }
    for (const p of (ix.photos.get(id) || [])) photos.push(p);
    // album di terzi (xpix.it, italiaciclismo.net): si dichiarano con il credit e il link all'album di origine, poche foto per gara
    const x = ix.xpix[id];
    if (x) for (const u of ((x.photos && x.photos.length ? x.photos : [x.url]).slice(0, 8))) addExt({ url: u, credit: 'xpix.it', page: x.album_page || 'https://www.xpix.it/', caption: x.album_name || '' });
    const c = ix.ic[id];
    if (c && c.url) addExt({ url: c.url, credit: 'italiaciclismo.net', page: c.gara_url || 'https://www.ciclismo.info/', caption: c.name || '' });
  }
  return { videos, photos, ext };
}
function _mediaLd(media, titleBase, pageUrl) {
  const ld = [];
  for (const v of media.videos.slice(0, 8)) {
    const name = String(v.title || titleBase).slice(0, 110);
    ld.push({ '@context': 'https://schema.org', '@type': 'VideoObject', name, description: String(v.description || `${name} — ${titleBase}`).slice(0, 300),
      thumbnailUrl: [`https://img.youtube.com/vi/${v.yt}/maxresdefault.jpg`, `https://img.youtube.com/vi/${v.yt}/hqdefault.jpg`],
      uploadDate: (d => (isNaN(d) ? new Date() : d).toISOString())(new Date(v.published_at || '')),   // ISO 8601 con fuso (Z)
      embedUrl: `https://www.youtube.com/embed/${v.yt}`, contentUrl: `https://www.youtube.com/watch?v=${v.yt}`, url: pageUrl });
  }
  for (const p of media.photos.slice(0, 20)) {
    const who = p.photographer || p.display_name || '';
    ld.push({ '@context': 'https://schema.org', '@type': 'ImageObject', contentUrl: _photoUrl(pageUrl, p.filename), url: pageUrl,
      name: String(p.caption || `${titleBase} — foto`).slice(0, 110), caption: String(p.caption || titleBase).slice(0, 200),
      ...(who ? { creditText: who, creator: { '@type': 'Person', name: who }, copyrightNotice: `Foto: ${who}` } : {}) });
  }
  for (const e of (media.ext || []).slice(0, 8)) {
    ld.push({ '@context': 'https://schema.org', '@type': 'ImageObject', contentUrl: e.url, url: pageUrl,
      name: String(e.caption ? `${e.caption} — foto` : `${titleBase} — foto`).slice(0, 110), caption: String(e.caption || titleBase).slice(0, 200),
      creditText: e.credit, creator: { '@type': 'Organization', name: e.credit }, copyrightNotice: `Foto: ${e.credit}`, acquireLicensePage: e.page });
  }
  return ld;
}
function _mediaNoscript(media, titleBase, pageUrl) {
  const e = _ogHtmlEsc;
  return media.photos.slice(0, 12).map(p => `<figure><img src="${_photoUrl(pageUrl, p.filename)}" alt="${e(p.caption || titleBase + ' — foto')}"/>${(p.photographer || p.display_name) ? `<figcaption>Foto: ${e(p.photographer || p.display_name)}</figcaption>` : ''}</figure>`).join('')
    + (media.ext || []).slice(0, 6).map(e => `<figure><img src="${_ogHtmlEsc(e.url)}" alt="${_ogHtmlEsc((e.caption || titleBase) + ' — foto ' + e.credit)}"/><figcaption>Foto: <a href="${_ogHtmlEsc(e.page)}">${_ogHtmlEsc(e.credit)}</a></figcaption></figure>`).join('')
    + media.videos.slice(0, 6).map(v => `<p>Video: <a href="/media/video/${v.yt}">${e(v.title || titleBase)}</a></p>`).join('');
}
// id calendario di una gara pro (i media sono salvati con quello): stesso giorno e nome simile
function _proCalIdForServer(cal, r) {
  const w = s => new Set(String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(x => x.length > 2 && !/^(giro|gran|premio|trofeo|del|della|stage|tappa)$/.test(x)));
  const mine = w(r.nome); let best = null, bs = 0;
  for (const c of (cal || [])) {
    if (c.tipo !== 'internazionale' || !c.data || c.data < String(r.data_start).slice(0, 10) || c.data > String(r.data_end || r.data_start).slice(0, 10)) continue;
    const sc = [...w(c.nome)].filter(x => mine.has(x)).length;
    if (sc > bs) { bs = sc; best = c.id; }
  }
  return bs >= 1 ? best : null;
}
// Calcola {title, desc, canonical, ogImage} per gara/atleta/team — stessa
// identica logica (stessi dati, stesse etichette) delle rispettive route
// /og/.../:id, qui riusata per iniettarli nella pagina VERA invece che in
// una pagina "di servizio" a parte. Ritorna null se l'id non esiste (in tal
// caso si serve la pagina normale, che mostrerà "non trovata" via JS).
// Indice delle squadre d'archivio dalle classifiche storiche (data/ciclismo-storico/<anno>/classifica_team.json): id squadra -> stagioni e piazzamenti.
// L'id e' il nome normalizzato (maiuscolo, ogni gruppo di simboli = "_"), lo stesso usato dalle pagine /team/.
const _CAT_TEAM_LABEL = { ESORDIENTI1: 'Esordienti 1° anno', ESORDIENTI2: 'Esordienti 2° anno', ALLIEVI: 'Allievi', JUNIORES: 'Juniores', ELITE_UNDER23: 'Elite/Under 23', DONNE_ESORDIENTI: 'Donne Esordienti', DONNE_ALLIEVE: 'Donne Allieve', DONNE_JUNIORES: 'Donne Juniores' };
let _teamArch = { ts: 0, idx: null, busy: null };
async function _teamArchiveIndex() {
  if (_teamArch.idx && Date.now() - _teamArch.ts < 12 * 3600e3) return _teamArch.idx;
  if (_teamArch.busy) return _teamArch.idx || _teamArch.busy;
  _teamArch.busy = (async () => {
    const idx = {};
    for (let y = 2007; y <= 2025; y++) {
      const d = await readDataJsonFromGH(`ciclismo-storico/${y}/classifica_team.json`).catch(() => null);
      for (const [cat, rows] of Object.entries((d && d.classifica) || {})) {
        for (const r of (rows || [])) {
          const id = String(r.team || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
          if (!id) continue;
          const t = idx[id] || (idx[id] = { nome: _titleWords(String(r.team).toLowerCase()), anni: {}, best: null });
          (t.anni[y] = t.anni[y] || []).push({ cat: _CAT_TEAM_LABEL[cat] || cat, pos: r.pos, punti: r.punti });
          if (!t.best || r.pos < t.best.pos) t.best = { pos: r.pos, cat: _CAT_TEAM_LABEL[cat] || cat, y };
        }
      }
    }
    _teamArch = { ts: Date.now(), idx, busy: null };
    return idx;
  })().catch(e => { _teamArch.busy = null; console.warn('[team-archivio] indice:', e.message); return {}; });
  return _teamArch.busy;
}
function _localCxRace(id) {
  const season = cxLib.seasonOfRace(id);
  if (!/^\d{4}-\d{2}$/.test(season)) return null;
  const cal = readDataJson(`ciclocross/${season}/calendar.json`) || [];
  return cal.find(g => cxLib.calendarId(g) === cxLib.raceBaseId(id)) || null;
}

async function _cxRacePageMeta(id, race) {
  const category = id.match(/_(ELI|JUN|AL|ES1|ES2)_([MF])$/);
  const group = category && { ELI: 'Elite - Under 23', JUN: 'Juniores', AL: 'Allievi', ES1: 'Esordienti 1° anno', ES2: 'Esordienti 2° anno' }[category[1]];
  const label = group ? `${group}${category[2] === 'F' ? ' Donne' : ''}` : '';
  const title = `${race.nome}${label ? ' - ' + label : ''} | Ciclocross | ICS`;
  const desc = [label, 'Ciclocross', race.data, race.luogo].filter(Boolean).join(' · ');
  const fallback = {
    title, desc, canonical: `${SITE_URL}/gara/${encodeURIComponent(id)}`, ogImage: _garaOgImageUrl(id),
    visibleSummary: _visibleSummary(race.nome, desc, ''),
  };
  const season = cxLib.seasonOfRace(id);
  const official = (readDataJson(`ciclocross/${season}/results.json`) || []).filter(r => r.gara === race.fci_id);
  const finish = (res) => {
    const rowsForRace = cxLib.buildCx([race], res).rows;
    const resultId = category ? id : rowsForRace[0]?.gara_id;
    const list = rowsForRace.filter(r => r.gara_id === resultId)
      .sort((a, b) => a.posizione - b.posizione).slice(0, 10);
    if (!list.length) return fallback;
    const rows = list.map(r => `<li value="${r.posizione}">${_ogHtmlEsc(`${r.cognome} ${r.nome}`.trim())}${r.tempo ? ' · ' + _ogHtmlEsc(r.tempo) : ''}</li>`).join('');
    return { ...fallback, visibleSummary: _visibleSummary(race.nome, desc, `<h2>Ordine d’arrivo</h2><ol style="padding-inline-start:2rem">${rows}</ol>`) };
  };
  let timer;
  const slow = new Promise(resolve => { timer = setTimeout(() => resolve(finish(official)), 3000); });
  try {
    return await Promise.race([_cxRigheManuali([race], official, { aggiornaFirma: false }).then(finish).catch(() => finish(official)), slow]);
  } finally {
    clearTimeout(timer);
  }
}

async function _getHeadMetaFor(type, id) {
  if (type === 'gara') {
    const raceCx = _localCxRace(id);
    if (raceCx) return _cxRacePageMeta(id, raceCx);
    const proM = id.match(/^PRO_(.+)_(\d{4})$/);
    if (proM && supabase) {
      const { data: r } = await supabase.from('pro_races').select('*').eq('pcs_race_slug', proM[1]).eq('season', parseInt(proM[2], 10)).maybeSingle();
      if (!r) return null;
      const q = await supabase.from('pcs_race_full_results').select('posizione, nome_completo, team').eq('pcs_race_slug', proM[1]).eq('season', parseInt(proM[2], 10)).lte('posizione', 10).limit(80);
      const top = _proDedupe(q.data || []).filter(x => x.posizione).slice(0, 10);
      const dLong = new Date(String(r.data_end || r.data_start).slice(0, 10) + 'T12:00:00Z').toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });
      const nome = r.nome, year = proM[2];
      const podio = top.slice(0, 3).map(x => `${x.posizione}° ${_titleWords(String(x.nome_completo || '').toLowerCase())}${x.team ? ' (' + x.team + ')' : ''}`).join(', ');
      const desc = `${dLong}${r.stage_route ? ' — ' + r.stage_route : ''}. ${podio ? podio + '. ' : ''}Ordine d'arrivo di ${nome} ${year} (${r.classe || 'gara professionistica'}).`.slice(0, 300);
      const calRaw = await readDataJsonFromGH('calendar.json').catch(() => null);
      const media = await _mediaForIds([id, _proCalIdForServer(calRaw, r)]);
      const canonical = `${SITE_URL}/gara/${encodeURIComponent(id)}`;
      const list = top.map(x => `<li value="${_ogHtmlEsc(x.posizione)}">${_ogHtmlEsc(x.nome_completo)}${x.team ? ' — ' + _ogHtmlEsc(x.team) : ''}</li>`).join('');
      return {
        title: `${nome} ${year} - Risultati | ICS`, desc, canonical, ogImage: DEFAULT_OG_IMG,
        visibleSummary: list ? _visibleSummary(nome, [dLong, r.classe || 'Gara professionistica', r.stage_route].filter(Boolean).join(' · '),
          `<h2>Ordine d’arrivo</h2><ol style="padding-inline-start:2rem">${list}</ol>`) : undefined,
        noscript: _mediaNoscript(media, `${nome} ${year}`, canonical),
        jsonld: _mediaLd(media, `${nome} ${year}`, canonical),
      };
    }
    const cicM = id.match(/^CIC_(\d+)$/) || (id === id.toLowerCase() ? id.match(_CIC_SLUG_RE) : null);
    if (cicM) {
      const race = await _cicRaceById(cicM[1]);
      if (!race) return null;
      const top = await _cicTop(race.id, 10);
      const year = String(race.data || race.stagione || '').slice(0, 4);
      const cat = _CIC_CAT_LABEL[race.categoria] || _titleWords(String(race.categoria || '').replace(/_/g, ' '));
      const nome = _titleWords(race.nome);
      const dLong = race.data ? new Date(race.data + 'T12:00:00Z').toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' }) : year;
      const luogo = _titleWords(String(race.luogo || '').replace(/\s+/g, ' ').trim()).replace(/\(([a-z]{2})\)/gi, (m, pr) => `(${pr.toUpperCase()})`);
      const podio = top.slice(0, 3).map((r, i) => `${i + 1}° ${_cicName(r.atleta_id)}${r.team ? ' (' + _titleWords(r.team) + ')' : ''}`).join(', ');
      const desc = `${dLong}${luogo ? ' — ' + luogo : ''}${race.regione ? ', ' + _titleWords(race.regione) : ''}. ${podio ? podio + '. ' : ''}Ordine d'arrivo e classifica ${cat} di ${nome} ${year}.`.slice(0, 300);
      const slug = _cicSlug(race);
      const list = top.map(r => {
        const name = _ogHtmlEsc(_cicName(r.atleta_id));
        const rider = r.atleta_id ? `<a href="/atleta/${encodeURIComponent(r.atleta_id)}">${name}</a>` : name;
        return `<li value="${_ogHtmlEsc(r.posizione)}">${rider}${r.team ? ' — ' + _ogHtmlEsc(_titleWords(r.team)) : ''}</li>`;
      }).join('');
      return {
        title: `${nome} ${year} - Risultati ${cat} | ICS`, desc,
        canonical: `${SITE_URL}/gara/${slug}`, ogImage: DEFAULT_OG_IMG,
        visibleSummary: _visibleSummary(nome, [dLong, cat, luogo].filter(Boolean).join(' · '),
          list ? `<h2>Ordine d’arrivo</h2><ol style="padding-inline-start:2rem">${list}</ol>` : ''),
      };
    }
    const [calRaw, resultsRaw] = await Promise.all([
      readDataJsonFromGH('calendar.json'), readDataJsonFromGH('results_raw.json'),
    ]);
    const cal = _findCalEntryForNativeGaraId(calRaw, id);
    const { results, title, desc, raceName, raceDate, luogo } = await _buildGaraNarrative(id, cal, resultsRaw, calRaw);
    if (!results.length && !cal) return _metaCxGara(id).catch(() => null);
    const canonical = `${SITE_URL}/gara/${encodeURIComponent(id)}`;
    const media = await _mediaForIds([id, cal && cal.id]).catch(() => ({ videos: [], photos: [], ext: [] }));
    const rows = results.slice(0, 10).map(r => {
      const name = _ogHtmlEsc([r.cognome, r.nome].filter(Boolean).join(' '));
      const rider = name && r.atleta_id ? `<a href="/atleta/${encodeURIComponent(r.atleta_id)}">${name}</a>` : name;
      return `<li value="${_ogHtmlEsc(r.posizione)}">${[rider, _ogHtmlEsc(r.team)].filter(Boolean).join(' — ')}</li>`;
    }).join('');
    return {
      title: `${title} | ICS`, desc, canonical,
      ogImage: `${_garaOgImageUrl(id)}&r=${_ogResultsTag(results, await _ogPhotoSig(id))}`,
      visibleSummary: _visibleSummary(raceName, [raceDate, results[0]?.categoria, luogo].filter(Boolean).join(' · '),
        rows ? `<h2>Ordine d’arrivo</h2><ol style="padding-inline-start:2rem">${rows}</ol>` : ''),
      noscript: (media.photos.length || media.videos.length || (media.ext || []).length) ? `<h1>${_ogHtmlEsc(title)}</h1>${_mediaNoscript(media, title, canonical)}` : undefined,
      jsonld: _mediaLd(media, title, canonical),
    };
  }
  if (type === 'atleta') {
    const athletes = await readDataJsonFromGH('athletes.json');
    let ath = (athletes || {})[id];
    if (!ath && supabase) {
      // profilo creato dagli import PCS (professionisti, stranieri, storici): ha comunque la sua pagina vera
      const { data: pr } = await supabase.from('entity_overrides').select('new_value').eq('entity_type', 'pcs_atleta').eq('entity_id', id).eq('field', 'profile').maybeSingle();
      if (pr && pr.new_value) { try { const j = JSON.parse(pr.new_value); ath = { cognome: j.cognome, nome: j.nome, team_attuale: j.team_nome, categoria: j.categoria }; } catch (_) {} }
    }
    // ultimi risultati dell'archivio (ciclismo.info): servono sia per riconoscere gli atleti storici sia come testo della pagina
    let recent = [];
    if (supabase) {
      const { data: rr } = await supabase.from('ciclismo_results').select('data, posizione, categoria, team, nome_gara, gara_ciclismo_url').eq('atleta_id', id).order('data', { ascending: false }).limit(12);
      recent = rr || [];
    }
    if (!ath && recent.length) {
      // atleta dell'archivio (anni passati): non e' in athletes.json ma ha la sua pagina vera
      const last = recent[0];
      ath = { cognome: '', nome: '', _nome: _cicName(id), team_attuale: _titleWords(last.team || ''), categoria: last.categoria };
    }
    if (!ath && supabase) {
      // atleta aggiunto a mano (roster team o auto-iscrizione)
      const man = await queries.getPublicManualAthlete(id).catch(() => null); // non quelli in attesa
      if (man) ath = { cognome: _titleWords(man.cognome), nome: _titleWords(man.nome), team_attuale: man.team || '', categoria: man.categoria };
    }
    if (!ath) {
      // corridore che ha risultati solo nel ciclocross
      const suoi = (await _cxTutte().catch(() => [])).filter(r => r.atleta_id === id).sort((a, b) => String(b.data).localeCompare(String(a.data)));
      if (suoi.length) {
        const u = suoi[0];
        ath = { cognome: _titleWords(String(u.cognome).toLowerCase()), nome: _titleWords(String(u.nome).toLowerCase()), team_attuale: u.team, categoria: `${u.categoria} · ciclocross` };
        recent = suoi.slice(0, 12).map(r => ({ data: r.data, posizione: r.posizione, nome_gara: r.nome_gara, team: r.team }));
      }
    }
    if (!ath) return null;
    const title = ath._nome || `${ath.cognome || ''} ${ath.nome || ''}`.trim() || id;
    const cat = _OG_CAT_MAP[ath.categoria] || ath.categoria || '';
    const parts = [cat, ath.team_attuale].filter(Boolean);
    if (ath.punti_totali) parts.push(`${ath.punti_totali} pt`);
    if (ath.vittorie) parts.push(`${ath.vittorie} vitt.`);
    if (recent.length) parts.push(`${recent.length >= 12 ? 'ultimi ' : ''}${recent.length} risultati in archivio`);
    const desc = (parts.join(' · ') || 'Ciclista') + ' — Italia Cycling Stats';
    const e = _ogHtmlEsc;
    const results = ath.risultati?.length
      ? [...ath.risultati].sort((a, b) => String(b.data || '').localeCompare(String(a.data || '')))
      : recent;
    const list = results.slice(0, 10).map(r => {
      const name = e(_titleWords(r.nome_gara || ''));
      const archiveId = ciclismoGaraId(r.gara_ciclismo_url);
      const raceId = r.gara_id || (archiveId && _cicSlug({ id: archiveId, nome: r.nome_gara, data: r.data, categoria: r.categoria }));
      const race = raceId ? `<a href="/gara/${encodeURIComponent(raceId)}">${name}</a>` : name;
      return `<li>${e(String(r.data || '').slice(0, 10))} — ${race}: ${r.posizione ? e(r.posizione) + '°' : 'n.d.'}${r.team ? ' (' + e(_titleWords(r.team)) + ')' : ''}</li>`;
    }).join('');
    return {
      title: `${title} | ICS`, desc,
      canonical: `${SITE_URL}/atleta/${encodeURIComponent(id)}`,
      ogImage: `${API_BASE_URL}/api/og-image/atleta/${encodeURIComponent(id)}?v=${OG_IMG_VERSION}`,
      visibleSummary: _visibleSummary(title, desc, list ? `<h2>Risultati recenti</h2><ul style="padding-inline-start:2rem">${list}</ul>` : ''),
    };
  }
  if (type === 'team') {
    const [teams, athletes] = await Promise.all([
      readDataJsonFromGH('teams.json'), readDataJsonFromGH('athletes.json'),
    ]);
    let team = (teams || {})[id];
    let arch = null;
    if (!team) {
      // squadra dell'archivio (anni passati): non e' in teams.json ma la sua pagina c'e'. Il testo viene dall'indice delle classifiche storiche.
      const ai = await _teamArchiveIndex();
      arch = ai[id] || ai[id.replace(/_[MF]$/, '')] || null;
      if (arch) team = { nome: arch.nome };
      else if (/^[A-Z0-9][A-Z0-9_]{2,90}$/.test(id)) team = { nome: _titleWords(id.replace(/_[MF]$/, '').replace(/_/g, ' ')), _archivio: true };
    }
    if (!team) return null;
    const title = team.nome || id.replace(/_/g, ' ');
    if (arch) {
      const e = _ogHtmlEsc, anni = Object.keys(arch.anni).sort();
      const righe = anni.map(y => { const c = arch.anni[y]; return `<li>${y} — ${c.map(x => `${e(x.cat)}: ${x.pos}° (${x.punti} pt)`).join('; ')}</li>`; }).join('');
      const best = arch.best ? ` Miglior piazzamento: ${arch.best.pos}° in ${arch.best.cat} (${arch.best.y}).` : '';
      const descA = `Squadra ciclistica, stagioni ${anni[0]}–${anni[anni.length - 1]} (${anni.length} in classifica).${best} Classifiche, corridori e storico — Italia Cycling Stats`.slice(0, 300);
      return {
        title: `${title} | ICS`, desc: descA,
        canonical: `${SITE_URL}/team/${encodeURIComponent(id)}`,
        ogImage: `${API_BASE_URL}/api/og-image/team/${encodeURIComponent(id)}?v=${OG_IMG_VERSION}`,
        visibleSummary: _visibleSummary(title, descA, `<h2>Storico in classifica</h2><ul style="padding-inline-start:2rem">${righe}</ul>`),
      };
    }
    const roster = Object.entries(athletes || {}).filter(([, a]) => a.team_id === id);
    const rosterCount = roster.length;
    const desc = rosterCount ? `${rosterCount} corridori — Italia Cycling Stats` : 'Squadra ciclistica: risultati, corridori e storico stagione per stagione — Italia Cycling Stats';
    const e = _ogHtmlEsc;
    const list = roster.filter(([, a]) => a.risultati?.length).slice(0, 12).map(([aid, a]) =>
      `<li><a href="/atleta/${e(encodeURIComponent(aid))}">${e(_titleWords([a.nome, a.cognome].filter(Boolean).join(' ')))}</a></li>`).join('');
    return {
      title: `${title} | ICS`, desc,
      canonical: `${SITE_URL}/team/${encodeURIComponent(id)}`,
      ogImage: `${API_BASE_URL}/api/og-image/team/${encodeURIComponent(id)}?v=${OG_IMG_VERSION}`,
      visibleSummary: list ? _visibleSummary(title, desc, `<h2>Corridori con risultati</h2><ul style="padding-inline-start:2rem">${list}</ul>`) : undefined,
    };
  }
  return null;
}

// Foto candidate per un articolo della redazione: foto caricate e approvate, album xpix.it / ciclismo.info, foto profilo (solo atleti indicati)
async function _redazioneFoto({ garaIds = [], atletaIds = [], vittorie = {}, perAtleta = 1 }) {
  const out = [], visti = new Set();
  const add = (url, credito, didascalia, fonte, gara_id, atleta_id) => { if (url && !visti.has(url) && out.length < 40) { visti.add(url); out.push({ url, credito: credito || '', didascalia: didascalia || '', fonte, gara_id: gara_id || '', atleta_id: atleta_id || '' }); } };
  const ids = [...new Set(garaIds.filter(Boolean))];
  for (const id of ids) {
    const up = await queries.getApprovedRacePhotos(id).catch(() => []);
    for (const f of (up || [])) add(f.photo_url && /^https?:/i.test(f.photo_url) ? f.photo_url : (f.filename ? `${SUPABASE_PUB}/photos/${encodeURIComponent(f.filename)}` : ''), f.photographer || f.display_name || '', f.caption || '', 'caricata', id);
  }
  const [xpix, ic] = await Promise.all([readXpixPhotos().catch(() => ({})), readICPhotos().catch(() => ({}))]);
  const alias = [...new Set(ids.flatMap(id => [id, id.replace(/^\d+_/, ''), id.replace(/_[A-Z0-9]+_[MF]$/, '')]))];
  for (const a of alias) {
    const x = xpix[a]; if (x) for (const u of (Array.isArray(x.photos) && x.photos.length ? x.photos : [x.url]).filter(Boolean).slice(0, 12)) add(u, 'xpix.it', x.album_name || '', 'xpix');
    const c = ic[a]; if (c && (c.url || c.filename)) add(c.url || c.filename, 'ciclismo.info', c.name || '', 'ic');
  }
  const ath = [...new Set(atletaIds.filter(Boolean))].slice(0, 16);
  for (const a of ath) add(await getEntityPhoto('atleta', a).catch(() => null), '', a.replace(/_/g, ' '), 'profilo', '', a);
  // foto in cui l'atleta e' taggato (le stesse del suo profilo): prima quelle di gare che ha vinto
  const tagged = {};
  const push = (a, o) => { (tagged[a] = tagged[a] || []).push(o); };
  const ha = (csv, a) => String(csv || '').split(',').map(x => x.trim()).includes(a);
  try {
    for (let from = 0; ; from += 1000) {
      const { data } = await supabase.from('race_photos').select('gara_id, filename, caption, photographer, display_name, atleta_ids, created_at').eq('status', 'approved').neq('atleta_ids', '').order('id').range(from, from + 999);
      for (const f of (data || [])) for (const a of ath) if (ha(f.atleta_ids, a)) push(a, { url: `${SUPABASE_PUB}/photos/${encodeURIComponent(f.filename)}`, credito: f.photographer || f.display_name || '', didascalia: f.caption || '', gara_id: f.gara_id });
      if (!data || data.length < 1000) break;
    }
  } catch (_) { /* nessuna foto taggata */ }
  for (const [src, nome] of [[xpix, 'xpix.it'], [ic, 'ciclismo.info']]) {
    for (const [gid, e] of Object.entries(src || {})) for (const [u, csv] of Object.entries((e && e.tags) || {})) for (const a of ath) if (ha(csv, a)) push(a, { url: u, credito: nome, didascalia: e.album_name || e.name || '', gara_id: gid });
  }
  for (const a of ath) {
    const w = new Set(vittorie[a] || []);
    const l = (tagged[a] || []).sort((x, y) => (w.has(y.gara_id) ? 1 : 0) - (w.has(x.gara_id) ? 1 : 0));
    l.slice(0, 3).forEach(o => add(o.url, o.credito, o.didascalia, 'tag', o.gara_id, a));
    if (l[0] && w.has(l[0].gara_id) && out.length) out.filter(f => f.fonte === 'tag' && f.atleta_id === a).forEach(f => { f.vittoria = w.has(f.gara_id); });
  }
  // la foto della vittoria piu recente di ogni atleta: tra le sue vittorie (dalla piu recente) la prima gara che ha una foto
  for (const a of ath) {
    const cognome = a.split('_')[0];
    let nTrovate = 0;
    for (const gid of [...new Set(vittorie[a] || [])].slice(0, 10)) {
      const nomi = [gid, gid.replace(/^\d+_/, '')];
      let trovata = null;
      for (const g2 of nomi) {
        const up = await queries.getApprovedRacePhotos(g2).catch(() => []);
        const l = (up || []).filter(f => f.filename);
        const f = l.find(x => ha(x.atleta_ids, a)) || l.find(x => String(x.caption || '').toUpperCase().includes(cognome)) || l[0];
        if (f) { trovata = { url: `${SUPABASE_PUB}/photos/${encodeURIComponent(f.filename)}`, credito: f.photographer || f.display_name || '', caption: f.caption || '' }; break; }
        for (const [src, nome] of [[xpix, 'xpix.it'], [ic, 'ciclismo.info']]) {
          const e = src[g2]; if (!e) continue;
          const tags = e.tags || {};
          const u = Object.keys(tags).find(k => ha(tags[k], a)) || (Array.isArray(e.photos) && e.photos[0]) || e.url || e.filename;
          if (u) { trovata = { url: u, credito: nome, caption: e.album_name || e.name || '' }; break; }
        }
        if (trovata) break;
      }
      if (trovata) { add(trovata.url, trovata.credito, trovata.caption, 'garavinta', gid, a); if (++nTrovate >= perAtleta) break; }
    }
  }
  return out;
}

// Foto per i post di classifica: per ciascun atleta (fino a 10) la migliore foto disponibile, in quest'ordine:
// 1) la foto della sua ultima vittoria, 2) una in cui e' taggato, 3) una di una gara dove e' arrivato sul podio o nei primi 10, 4) la foto profilo.
// cx (stagione di ciclocross, vedi _cxStagioneClassifica): solo foto di gare di ciclocross, mai della strada
async function _fotoClassifica(ids, uno = false, cx = null) {
  ids = ids.filter(Boolean).slice(0, uno ? 10 : 3);
  if (!ids.length) return [];
  const set = new Set(ids);
  const [raw, calendar, xpix, ic] = await Promise.all([
    cx ? cx.rows : readDataJsonFromGH('results_raw.json').catch(() => []), cx ? cx.calendar : readDataJsonFromGH('calendar.json').catch(() => []),
    readXpixPhotos().catch(() => ({})), readICPhotos().catch(() => ({})),
  ]);
  // piazzamenti nei primi 10 (scraper + inseriti a mano), dal piu recente
  const res = {};
  const addR = r => { if (!set.has(r.atleta_id)) return; const pos = Number(r.posizione); if (!(pos >= 1 && pos <= 10)) return; (res[r.atleta_id] = res[r.atleta_id] || []).push({ g: r.gara_id, d: String(r.data || '').slice(0, 10), n: r.nome_gara, pos }); };
  (raw || []).forEach(addR);
  if (!cx) try { ((await queries.getAllManualResults()) || []).forEach(addR); } catch (_) { /* solo scraper */ }
  Object.values(res).forEach(l => l.sort((x, y) => y.d.localeCompare(x.d)));
  // foto caricate e approvate: una sola lettura
  const up = new Map();
  try {
    for (let from = 0; ; from += 1000) {
      const { data } = await supabase.from('race_photos').select('gara_id, filename, caption, photographer, display_name, atleta_ids').eq('status', 'approved').order('id').range(from, from + 999);
      (data || []).forEach(f => { if (f.filename) (up.get(f.gara_id) || up.set(f.gara_id, []).get(f.gara_id)).push(f); });
      if (!data || data.length < 1000) break;
    }
  } catch (_) { /* solo album esterni */ }
  const ha = (csv, a) => String(csv || '').split(',').map(x => x.trim()).includes(a);
  const upUrl = f => `${SUPABASE_PUB}/photos/${encodeURIComponent(f.filename)}`;
  const gareCx = cx ? new Set(cx.calendar.map(g => g.id)) : null;
  const ammessa = g => !gareCx || gareCx.has(cxLib.raceBaseId(g));
  const calIdOf = g => { if (cx) return cxLib.raceBaseId(g); try { const c = _findCalEntryForNativeGaraId(calendar, g); return c && c.id; } catch (_) { return null; } };
  const dellaGara = (g, aid, strettoGara = false) => {                      // la foto di quella gara: prima quella col suo nome, poi (solo se ha vinto) la principale: in una gara persa e' quasi sempre il vincitore
    const cogn = aid.split('_')[0];
    for (const k of [...new Set([g, g.replace(/^\d+_/, ''), calIdOf(g)].filter(Boolean))]) {
      const stretto = strettoGara || (!!cx && k !== g);   // ciclocross: la foto della gara intera puo essere di un'altra categoria
      const l = up.get(k) || [];
      const f = l.find(x => ha(x.atleta_ids, aid)) || l.find(x => String(x.caption || '').toUpperCase().includes(cogn)) || (stretto ? null : l[0]);
      if (f) return { url: upUrl(f), credito: f.photographer || f.display_name || '' };
      for (const [src, nome] of [[xpix, 'xpix.it'], [ic, 'ciclismo.info']]) {
        const e = (src || {})[k]; if (!e) continue;
        const tags = e.tags || {};
        const u = Object.keys(tags).find(t => ha(tags[t], aid)) || (stretto ? null : ((Array.isArray(e.photos) && e.photos[0]) || e.url || e.filename));
        if (u) return { url: u, credito: nome };
      }
    }
    return null;
  };
  const taggata = aid => {
    for (const [gid, l] of up) { if (!ammessa(gid)) continue; const f = l.find(x => ha(x.atleta_ids, aid)); if (f) return { url: upUrl(f), credito: f.photographer || f.display_name || '', g: gid }; }
    for (const [src, nome] of [[xpix, 'xpix.it'], [ic, 'ciclismo.info']]) for (const [gid, e] of Object.entries(src || {})) { if (!ammessa(gid)) continue; const u = Object.keys((e && e.tags) || {}).find(t => ha(e.tags[t], aid)); if (u) return { url: u, credito: nome, g: gid }; }
    return null;
  };
  const taggateTutte = (aid, max) => {
    const o = [];
    for (const [gid, l] of up) if (ammessa(gid)) for (const f of l) if (ha(f.atleta_ids, aid)) o.push({ url: upUrl(f), credito: f.photographer || f.display_name || '', g: gid });
    for (const [src, nome] of [[xpix, 'xpix.it'], [ic, 'ciclismo.info']]) for (const [gid, e] of Object.entries(src || {})) if (ammessa(gid)) for (const t of Object.keys((e && e.tags) || {})) if (ha(e.tags[t], aid)) o.push({ url: t, credito: nome, g: gid });
    return o.slice(0, max);
  };
  const items = [];
  for (const aid of ids) {
    const l = res[aid] || [];
    const mk = (tipo, f, g) => ({ atleta_id: aid, tipo, url: f.url, credito: f.credito || '', gara_id: g || '', gara: String((l.find(x => x.g === g) || {}).n || '').slice(0, 80), data: (l.find(x => x.g === g) || {}).d || '' });
    let it = null;
    for (const r of l.filter(x => x.pos === 1).slice(0, 12)) { const f = dellaGara(r.g, aid); if (f) { it = mk('vittoria', f, r.g); break; } }
    if (!it) { const t = taggata(aid); if (t) it = mk('taggata', t, t.g); }
    if (!it) for (const r of l.filter(x => x.pos > 1).sort((x, y) => x.pos - y.pos || y.d.localeCompare(x.d)).slice(0, 15)) { const f = dellaGara(r.g, aid, true); if (f) { it = mk('gara', f, r.g); break; } }
    const pf = (!it || uno) ? await getEntityPhoto('atleta', aid).catch(() => null) : null;
    if (!it && pf) it = mk('profilo', { url: pf }, '');
    if (it && uno) {                                    // alternative tra cui scegliere nella scheda: altre vittorie, foto dove e' taggato, gare sul podio, e sempre la foto profilo
      const opz = [], visti = new Set();
      const push = o => { if (o && o.url && !visti.has(o.url)) { visti.add(o.url); opz.push(o); } };
      push({ ...it });
      for (const r of l.filter(x => x.pos === 1).slice(0, 12)) { if (opz.length >= 4) break; const f = dellaGara(r.g, aid); if (f) push(mk('vittoria', f, r.g)); }
      for (const t of taggateTutte(aid, 8)) { if (opz.length >= 6) break; push(mk('taggata', t, t.g)); }
      for (const r of l.filter(x => x.pos > 1).sort((x, y) => x.pos - y.pos || y.d.localeCompare(x.d)).slice(0, 15)) { if (opz.length >= 7) break; const f = dellaGara(r.g, aid, true); if (f) push(mk('gara', f, r.g)); }
      if (pf) push(mk('profilo', { url: pf }, ''));
      it.opzioni = opz;
    }
    if (it) items.push(it);
  }
  return items;
}
app.get('/api/admin/social/class-photos', requireAdmin, async (req, res) => {
  try {
    const ids = String(req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean);
    const { cxKey } = _classIdParti(req.query.id);
    const cx = cxKey ? await _cxStagioneClassifica(cxKey) : null;
    res.json({ items: cxKey && !cx ? [] : await _fotoClassifica(ids, req.query.uno === '1', cx) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Proposte di tag dalle descrizioni Xpix ("Nella foto: Nome Cognome (Societa)") con societa non coincidente: l'admin conferma o scarta dalla dashboard.
async function _leggiProposteTag() {
  const { data } = await supabase.from('kv_store').select('value').eq('key', 'foto_tag_proposte').maybeSingle();
  let v = data && data.value; if (typeof v === 'string') v = JSON.parse(v);
  return Array.isArray(v) ? v : [];
}
app.get('/api/admin/foto-tag-proposte', requireAdmin, async (req, res) => {
  try {
    const st = String(req.query.status || 'pending');
    const items = (await _leggiProposteTag()).filter(p => p.stato === st);
    if (st === 'pending' && items.length) {
      // Squadra effettiva (override impostato sul profilo) e segnale "possibile omonimo", per non confermare a occhi chiusi.
      const ids = [...new Set(items.map(p => p.atleta_id).filter(Boolean))];
      const base = id => String(id).replace(/_(19|20)d{2}(_d+)?$/, '');
      const teamOv = {};
      for (let i = 0; i < ids.length; i += 100) {
        const { data } = await supabase.from('entity_overrides').select('entity_id, new_value, created_at').eq('entity_type', 'atleta').eq('field', 'team').in('entity_id', ids.slice(i, i + 100)).order('created_at');
        (data || []).forEach(r => { teamOv[r.entity_id] = r.new_value; });
      }
      const bases = [...new Set(ids.map(base))];
      const grp = {};
      for (let i = 0; i < bases.length; i += 40) {
        const part = bases.slice(i, i + 40);
        const { data } = await supabase.from('ciclismo_athletes').select('atleta_id, ciclismo_id').or(part.map(b => 'atleta_id.eq.' + b + ',atleta_id.like.' + b + '_%').join(','));
        (data || []).forEach(r => {
          const b = base(r.atleta_id); if (!part.includes(b) || !(r.atleta_id === b || r.atleta_id.startsWith(b + '_'))) return;
          const g = (grp[b] = grp[b] || { ids: new Set(), sch: {} });
          g.ids.add(r.atleta_id); g.sch[r.atleta_id] = (g.sch[r.atleta_id] || 0) + 1;
        });
      }
      for (const p of items) {
        p.team_eff = teamOv[p.atleta_id] || p.team;
        const g = grp[base(p.atleta_id)];
        p.omonimo = !!(g && (g.ids.size > 1 || Object.values(g.sch).some(n => n > 1)));
      }
    }
    res.json({ items });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/foto-tag-proposte/:id/:azione', requireAdmin, async (req, res) => {
  try {
    const { id, azione } = req.params;
    if (!['confirm', 'reject', 'reset'].includes(azione)) return res.status(400).json({ error: 'Azione non valida' });
    const list = await _leggiProposteTag();
    const p = list.find(x => String(x.id) === String(id));
    if (!p) return res.status(404).json({ error: 'Proposta non trovata' });
    if (azione === 'confirm' && p.src === 'race') {
      const { data: ph } = await supabase.from('race_photos').select('atleta_ids').eq('id', p.photo_id).maybeSingle();
      if (!ph) return res.status(404).json({ error: 'Foto non trovata' });
      const cur = new Set(String(ph.atleta_ids || '').split(',').map(s => s.trim()).filter(Boolean));
      cur.add(p.atleta_id);
      await queries.setRacePhotoTags(p.photo_id, [...cur].join(','));
    } else if (azione === 'confirm') {
      const photos = await readXpixPhotos();
      const entry = photos[p.gara];
      if (!entry) return res.status(404).json({ error: 'Album non trovato' });
      entry.tags = entry.tags || {};
      const cur = new Set(String(entry.tags[p.url] || '').split(',').map(s => s.trim()).filter(Boolean));
      cur.add(p.atleta_id);
      entry.tags[p.url] = [...cur].join(',');
      await writeXpixPhotos(photos);
    }
    p.stato = azione === 'confirm' ? 'confirmed' : azione === 'reject' ? 'rejected' : 'pending';
    await supabase.from('kv_store').upsert({ key: 'foto_tag_proposte', value: list });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Redazione AI privata (solo admin): bozze di articoli. Vedi server/redazione.js
require('./redazione')(app, { requireAdmin, getSupabase: () => supabase, SITE_URL, fotoPer: _redazioneFoto });
require('./scraper-pc')(app, { requireAdmin, getSupabase: () => supabase });

// ── SPA fallback (Fase 2 SEO: URL puliti) ───────────────────────────────────
// DEVE essere l'ultima route (registrata dopo tutte le API e dopo
// express.static più sopra): se nessuna route/file statico precedente ha
// già risposto, il path non è un'API né un file reale — lo trattiamo come
// una pagina interna della SPA (es. /gara/xxx) e serviamo comunque
// index.html con status 200. L'app JS legge poi il vero path da
// location.pathname e renderizza la pagina corretta lato client. Senza
// questo, una navigazione diretta o un refresh su un URL pulito darebbe un
// 404 reale (quel path non esiste come file sul server).
// Bot di anteprima social (WhatsApp, Telegram, Facebook, Twitter/X, ecc.):
// non eseguono JavaScript e vogliono la card ricca (foto/podio) — per loro
// SOLO resta il redirect a /og/... (vedi SOCIAL_BOT_RE sopra). Per chiunque
// altro — motori di ricerca COMPRESI, e ogni utente umano — niente più
// redirect: le pagine gara/atleta/team ricevono i meta tag corretti già
// nella prima risposta (vedi _getHeadMetaFor/_injectHeadTags sopra).
app.get('*', async (req, res, next) => {
  const p = req.path;
  if (p.startsWith('/api/') || p.startsWith('/og/') || p.startsWith('/data/') ||
      p.startsWith('/uploads/') || p.startsWith('/photos/') ||
      p === '/sitemap.xml' || p === '/robots.txt') return next();
  // Un path con estensione (es. /assets/logo.png mancante) è una richiesta
  // di file reale: se express.static non l'ha già servito sopra, è
  // genuinamente mancante — meglio un 404 vero che un index.html silenzioso.
  if (/\.[a-zA-Z0-9]+$/.test(p)) return next();

  const ua = req.headers['user-agent'] || '';
  if (SOCIAL_BOT_RE.test(ua)) {
    let m = p.match(/^\/(gara|atleta|team)\/([^/]+)\/?$/);
    if (m) return res.redirect(302, `/og/${m[1]}/${encodeURIComponent(m[2])}`);
    m = p.match(/^\/classifica\/([^/]+)\/?$/);
    if (m) return res.redirect(302, `/og/class/${encodeURIComponent(m[1])}`);
    // Profilo Media (creator o fotografo) — il link "vero" è /media/:id (ID
    // numerico o slug leggibile, es. /media/dnf-podcast); /media/creator/:id
    // (Creator tab) porta allo stesso profilo, stessa immagine/testo di
    // condivisione. Esclude le schede fisse (video/dirette/ecc.), che non
    // sono un profilo e hanno già il loro instradamento sopra.
    const MEDIA_FIXED_TABS = 'video|dirette|presentazioni|programmi-tv|altro|creator';
    m = p.match(new RegExp(`^/media/(?!(?:${MEDIA_FIXED_TABS})$)([\\w-]+)/?$`))
      || p.match(/^\/media\/creator\/([\w-]+)\/?$/);
    if (m) return res.redirect(302, `/og/media/${encodeURIComponent(m[1])}`);
  }

  const mv = p.match(/^\/media\/(live|video)\/([\w-]{6,20})\/?$/);
  if (mv) {
    try { const meta = await _videoHeadMeta(mv[1], mv[2]); if (meta) return res.send(_injectHeadTags(_readIndexHtmlTemplate(), meta)); }
    catch (e) { console.warn('[video-meta] fallito per', p, ':', e.message); }
  }
  const ma = p.match(/^\/articolo\/([\w-]+)\/?$/);
  if (ma && app.locals.redazionePub) {
    try { const meta = await app.locals.redazionePub.articoloMeta(ma[1]); if (meta) return res.send(_injectHeadTags(_readIndexHtmlTemplate(), meta)); }
    catch (e) { console.warn('[articolo-meta] fallito per', p, ':', e.message); }
  }
  const m = p.match(/^\/(gara|atleta|team)\/([^/]+)\/?$/);
  if (m && m[1] === 'atleta') {
    // scheda doppia unita a quella vera (data/atleti_alias.json): 301 verso l'indirizzo giusto
    try {
      const aliases = readDataJson('atleti_alias.json') || {};
      const id = decodeURIComponent(m[2]);
      const real = Object.hasOwn(aliases, id) && aliases[id];
      if (real) return res.redirect(301, `/atleta/${encodeURIComponent(real)}`);
    } catch (_) { /* nessun alias */ }
  }
  if (m && m[1] === 'gara') {
    // gare dell'archivio: l'indirizzo vero e' quello con il nome (301 dal vecchio /gara/CIC_<id> o da uno slug diverso)
    try {
      const raw = decodeURIComponent(m[2]);
      // anche /gara/CIC_<id>-<nome> (vecchi link con il nome attaccato): stessa gara, 301 all'indirizzo vero
      const cic = raw.match(/^CIC_(\d+)(?:-.*)?$/) || (raw === raw.toLowerCase() ? raw.match(_CIC_SLUG_RE) : null);
      if (cic) {
        const race = await _cicRaceById(cic[1]);
        if (race) {
          const slug = _cicSlug(race);
          if (raw !== slug) return res.redirect(301, `/gara/${slug}${req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''}`);
        }
      }
    } catch (e) { console.warn('[cic-redirect] fallito per', p, ':', e.message); }
  }
  if (m) {
    try {
      const meta = await _getHeadMetaFor(m[1], decodeURIComponent(m[2]));
      if (meta) return res.send(_injectHeadTags(_readIndexHtmlTemplate(), meta));
      // Gara che non esiste (ne' risultati ne' calendario): vero 404 invece di un 200 con la pagina vuota (= soft 404 per Google)
      if (m[1] === 'gara') return res.status(404).send(_readIndexHtmlTemplate());
    } catch (e) { console.warn('[head-inject] fallito per', p, ':', e.message); }
  }

  res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});

init()
  .then(async () => {
    await ensureScraperMediaProfiles();
    _teamArchiveIndex().catch(() => {});   // riscalda l'indice delle squadre d'archivio
    // Prima sync dopo 2 minuti dal boot (Render si sveglia), poi ogni 30 minuti
    const SYNC_INTERVAL = 30 * 60 * 1000;
    setTimeout(() => {
      autoXpixSync();
      autoYoutubeSync();
      autoICSync();
      autoMediaChannelsSync();
      autoPodcastFeedsSync();
      // lettura risultati FCI ogni 30 min nella stagione, senza dipendere dal cron di GitHub (che nei fatti gira ogni 3-6 ore)
      setInterval(avviaScrapeDiStagione, 5 * 60 * 1000);
      setInterval(autoXpixSync, SYNC_INTERVAL);
      setInterval(rescrapeRecentFbPosts, SYNC_INTERVAL);
      setInterval(() => readVideos().then(v => publishNewVideosToFacebook(v)).catch(() => {}), SYNC_INTERVAL);
      // ogni minuto: se una diretta programmata e' a meno di 5 minuti dall'inizio la si pubblica subito
      setInterval(() => { if (_nextLiveDue && Date.now() >= _nextLiveDue) readVideos().then(v => publishNewVideosToFacebook(v)).catch(() => {}); }, 60 * 1000);
      setTimeout(() => readVideos().then(v => publishNewVideosToFacebook(v)).catch(() => {}), 60 * 1000);   // segna come "visti" i video gia' presenti
      setInterval(() => queueSocialPostsForToday().catch(() => {}), 10 * 60 * 1000);   // include i campionati inseriti a mano
      scheduleSocialQueue(20000);   // dopo ogni avvio: recupera subito eventuali gare inserite a mano mentre il server era fermo
      setInterval(autoYoutubeSync, SYNC_INTERVAL);
      setInterval(autoICSync, SYNC_INTERVAL);
      setInterval(autoMediaChannelsSync, SYNC_INTERVAL);
      setInterval(autoPodcastFeedsSync, SYNC_INTERVAL);
    }, 2 * 60 * 1000);
    app.listen(PORT, () => {
      console.log(`[server] ItaliacritAuth in ascolto su http://localhost:${PORT} (pool DB fresco)`);
      // Pre-riscalda le due cache più lente del caricamento iniziale, così il
      // primo visitatore dopo un riavvio non aspetta 4-8 s.
      setTimeout(() => {
        _buildPcsRosterMap().catch(e => console.warn('[warm] pcs-roster:', e.message));
        _manualAthletesMap().catch(e => console.warn('[warm] manual-athletes:', e.message));
      }, 3000);
    });
  })
  .catch(err => {
    console.error('[fatal] Impossibile connettersi al database:', err.message);
    process.exit(1);
  });
