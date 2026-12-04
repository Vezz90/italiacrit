// Fase 0 di sicurezza (29/11/2026): collegamenti in attesa, messaggi sospesi,
// email verificata e sessioni revocabili. Si estraggono le funzioni dai file
// reali (come test-sicurezza.js), quindi il test guarda il codice vero.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const srv = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
const db = fs.readFileSync(path.join(__dirname, 'db.js'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const grab = (src, re) => { const m = src.match(re); assert.ok(m, 'non trovato: ' + re); return m[0]; };
const fn = (src, nome) => grab(src, new RegExp(`function ${nome}\\([^)]*\\) \\{[\\s\\S]*?\\r?\\n\\}\\r?\\n`));
// corpo di una rotta: dalla dichiarazione fino alla prossima app.<verbo>(
const rotta = (verbo, url) => {
  const i = srv.indexOf(`app.${verbo}('${url}'`);
  assert.ok(i >= 0, 'rotta non trovata: ' + url);
  const j = srv.slice(i + 10).search(/\napp\.(get|post|patch|put|delete)\(/);
  return srv.slice(i, j < 0 ? undefined : i + 10 + j);
};

const ctx = {};
vm.createContext(ctx);
vm.runInContext([fn(srv, '_sessioneValida'), fn(srv, '_sceltaAggancioGoogle'), fn(srv, '_escHtml'), fn(srv, '_emailMessaggio')].join('\n'), ctx);

test('sessione: vale solo con la versione attuale, ruolo preso dal database', () => {
  const ok = ctx._sessioneValida({ id: 7, role: 'admin', sv: 2 }, { id: 7, role: 'appassionato', sessione_ver: 2 });
  assert.strictEqual(ok.role, 'appassionato', 'il ruolo nel token non deve contare');
  assert.strictEqual(ctx._sessioneValida({ id: 7, sv: 1 }, { sessione_ver: 2 }), null, 'token emesso prima della revoca');
  assert.strictEqual(ctx._sessioneValida({ id: 7, sv: 0 }, null), null, 'account cancellato');
  // token emessi prima della fase 0 (senza sv) restano validi finché nessuno alza la versione
  assert.ok(ctx._sessioneValida({ id: 7, role: 'atleta' }, { role: 'atleta', sessione_ver: 0 }));
  assert.strictEqual(ctx._sessioneValida({ id: 7 }, { sessione_ver: 1 }), null);
});

test('Google: niente aggancio implicito pericoloso', () => {
  const s = ctx._sceltaAggancioGoogle;
  const conPwd = { password: 'hash', google_id: null, email_verificata_il: null };
  assert.strictEqual(s(conPwd, 'g1', false), 'rifiuta-email', 'Google non garantisce l\'email');
  assert.strictEqual(s({ ...conPwd, google_id: 'g2' }, 'g1', true), 'rifiuta-altro', 'mai sostituire un altro Google');
  assert.strictEqual(s({ ...conPwd, email_verificata_il: new Date() }, 'g1', true), 'aggancia');
  assert.strictEqual(s({ password: null, google_id: null, email_verificata_il: null }, 'g1', true), 'aggancia');
  assert.strictEqual(s(conPwd, 'g1', true), 'recupera', 'email mai verificata con password: il vero proprietario si riprende l\'account');
});

test('Google: il recupero toglie la password, alza la versione e non sostituisce un altro Google', () => {
  const q = grab(db, /recoverAccountWithGoogle:[\s\S]*?RETURNING id`/);
  assert.match(q, /password = NULL/);
  assert.match(q, /sessione_ver = sessione_ver \+ 1/);
  assert.match(q, /google_id IS NULL OR google_id = \$2/);
  assert.match(grab(db, /linkGoogleId:[\s\S]*?RETURNING id`/), /google_id IS NULL OR google_id = \$2/);
  assert.match(srv, /emailVerified: payload\.email_verified === true/);
  const reg = rotta('post', '/api/auth/google/register');
  assert.match(reg, /if \(!emailVerified\) return res\.status\(401\)/);
  assert.match(reg, /email_verificata: true/);
});

test('requireAuth e push leggono lo stato dell\'account, non solo il token', () => {
  const ra = fn(srv, 'requireAuth');
  assert.match(ra, /_utenteDaToken\(/);
  assert.doesNotMatch(ra, /jwt\.verify/);
  assert.strictEqual((srv.match(/jwt\.verify\(/g) || []).length, 1, 'jwt.verify solo dentro _utenteDaToken');
  assert.match(rotta('post', '/api/push/subscribe'), /_utenteDaToken\(/);
  assert.match(fn(srv, 'makeToken'), /sv: Number\(user\.sessione_ver\) \|\| 0/);
  assert.match(srv, /_adminSetUserRole[\s\S]*?_authDimentica\(userId\)/, 'cambio di ruolo subito valido');
});

test('reset password: token consumato in un colpo solo, sessioni chiuse', () => {
  const r = rotta('post', '/api/auth/reset-password');
  assert.match(r, /_consumaToken\(/);
  assert.doesNotMatch(r, /\.select\('value'\)\.eq\('key', key\)\.single\(\)/, 'niente più lettura e cancellazione separate');
  assert.match(fn(srv, '_consumaToken'), /\.delete\(\)\.eq\('key', key\)\.select\('value'\)/);
  assert.match(grab(db, /updatePassword:[\s\S]*?RETURNING id`/), /sessione_ver = sessione_ver \+ 1/);
});

test('verifica email: si consuma con il POST, legata all\'indirizzo dell\'account', () => {
  assert.match(rotta('post', '/api/auth/verify-email'), /_consumaToken\(`emailverify_/);
  assert.match(grab(db, /markEmailVerified:[\s\S]*?RETURNING id`/), /LOWER\(email\) = LOWER\(\$2\)/);
  assert.match(rotta('post', '/api/auth/register'), /email_verificata: false[\s\S]*_inviaVerificaEmail\(user\)/);
  assert.match(rotta('post', '/api/auth/resend-verification'), /_authHitOk\(`reinvio\|utente\|\$\{req\.user\.id\}`, 3, _ORA\)/);
  assert.match(app, /onclick="window\._verificaEmail\(/, 'nella pagina il codice si usa solo col pulsante');
});

test('collegamenti: atleta, squadra, familiare e media nascono in attesa', () => {
  const atl = rotta('post', '/api/profile/link-athlete');
  assert.doesNotMatch(atl, /'active'/);
  assert.match(atl, /createAthleteRequest\(/);
  assert.match(grab(db, /createAthleteRequest:[\s\S]*?return row;/), /'pending'\) RETURNING \*/);
  assert.match(grab(db, /createAthleteRequest:[\s\S]*?return row;/), /'self', TRUE\)/, 'atleta creato a mano nascosto');
  const team = rotta('post', '/api/profile/link-team');
  assert.doesNotMatch(team, /status: 'active'|\? 'active'/);
  assert.match(team, /status: 'pending'/);
  const fam = rotta('post', '/api/profile/link-family');
  assert.doesNotMatch(fam, /status: 'active'/);
  assert.match(fam, /status: 'pending'/);
  const claim = rotta('post', '/api/media/profile/:id/claim');
  assert.doesNotMatch(claim, /claimMediaProfile\(/, 'la proprietà non passa alla richiesta');
  assert.match(claim, /createMediaClaim\(/);
});

test('approvazioni: solo da «in attesa», atleta manuale pubblicato con l\'approvazione', () => {
  for (const q of ['approveAthleteProfile', 'rejectAthleteProfile', 'approveTeamProfile', 'rejectTeamProfile', 'approveFamilyLink', 'rejectFamilyLink', 'approveMediaClaim', 'rejectMediaClaim']) {
    assert.match(grab(db, new RegExp(`${q}:[\\s\\S]*?\\),\\r?\\n`)), /status = 'pending'/, q);
  }
  assert.match(grab(db, /approveAthleteProfile:[\s\S]*?\}\),/), /in_attesa = FALSE/);
  assert.match(grab(db, /approveMediaClaim:[\s\S]*?\}\),/), /user_id IS NULL/);
  const ap = rotta('post', '/api/admin/approve');
  assert.match(ap, /media_claim/);
  assert.match(ap, /if \(!fatto\) return res\.status\(404\)/);
  assert.match(ap, /_manualAthletesCache = null/);
});

test('atleti in attesa fuori da roster pubblico e anteprime', () => {
  assert.match(grab(db, /getAllManualAthletes:[\s\S]*?`\)/), /WHERE NOT in_attesa/);
  assert.match(grab(db, /getPublicManualAthlete:[\s\S]*?\]\)/), /NOT in_attesa/);
  assert.doesNotMatch(srv, /const man = await queries\.getManualAthlete\(/, 'le anteprime usano getPublicManualAthlete');
});

test('messaggi sospesi: i due invii e la ricerca utenti si fermano', () => {
  assert.match(srv, /const MESSAGGI_ATTIVI = process\.env\.MESSAGGI_ATTIVI === '1';/);
  for (const r of [rotta('post', '/api/messages/conversations'), rotta('post', '/api/messages/conversations/:id/send'), rotta('get', '/api/users/search')]) {
    const i = r.indexOf('_messaggiSospesi(res)');
    assert.ok(i > 0, 'manca la sospensione');
    for (const dopo of ['sendMessage(', 'getOrCreateConversation(', 'sendNotification(', 'rawQuery(']) {
      const k = r.indexOf(dopo);
      assert.ok(k < 0 || k > i, `${dopo} prima del controllo`);
    }
  }
});

test('email dei messaggi: testo e mittente filtrati', () => {
  const html = ctx._emailMessaggio('<b>Mario</b>', 'ciao <img src=x onerror=alert(1)>\n"seconda"');
  assert.doesNotMatch(html, /<img|<b>Mario/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;<br\/>&quot;seconda&quot;/);
  const grezzi = srv.split('\n').filter(r => /\$\{body[^}]*\.replace\(/.test(r) && !/_escHtml\(body/.test(r));
  assert.deepStrictEqual(grezzi, [], 'niente più testo grezzo nelle email');
});

test('migrazioni: solo aggiunte, nuova tabella con RLS', () => {
  assert.match(db, /ADD COLUMN IF NOT EXISTS email_verificata_il/);
  assert.match(db, /ADD COLUMN IF NOT EXISTS sessione_ver INTEGER NOT NULL DEFAULT 0/);
  assert.match(db, /ADD COLUMN IF NOT EXISTS in_attesa BOOLEAN NOT NULL DEFAULT FALSE/);
  assert.match(db, /ALTER TABLE media_claims ENABLE ROW LEVEL SECURITY/);
  const fase0 = grab(db, /── Fase 0 sicurezza[\s\S]*?\];/);
  assert.doesNotMatch(fase0, /DROP |`DELETE |TRUNCATE /);
});
