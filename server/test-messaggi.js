// Regole dei messaggi (09/12/2026): blocco, segnalazione, tutela dei minori, limiti.
// Si estraggono le funzioni dal server vero, come in test-fase0.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const srv = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
const grab = (src, re) => { const m = src.match(re); assert.ok(m, 'non trovato: ' + re); return m[0]; };
const fn = (src, nome) => grab(src, new RegExp(`function ${nome}\\([^)]*\\) \\{[\\s\\S]*?\\r?\\n\\}\\r?\\n`));
const rotta = (verbo, url) => {
  const i = srv.indexOf(`app.${verbo}('${url}'`);
  assert.ok(i >= 0, 'rotta non trovata: ' + url);
  const j = srv.slice(i + 10).search(/\napp\.(get|post|patch|put|delete)\(/);
  return srv.slice(i, j < 0 ? undefined : i + 10 + j);
};

const ctx = {};
vm.createContext(ctx);
vm.runInContext([grab(srv, /const MSG_MAX_CARATTERI[^\n]*\n/), fn(srv, '_eMinore'), fn(srv, '_regoleMessaggio')].join('\n') + '\nthis.r = _regoleMessaggio; this.m = _eMinore;', ctx);

const base = { dest_esiste: true, mitt_role: 'appassionato', mitt_vietati: false, mitt_verificata: true, blocco_da_mitt: false, blocco_da_dest: false, dest_minore: false, dest_ha_scritto: false, msg_ultima_ora: 0, conv_nuove_oggi: 0 };
const esito = (cambi, nuova = true, len = 10) => { const r = ctx.r({ ...base, ...cambi }, nuova, len); return r && r.codice; };

test('minore: dagli anni di nascita, e chi ha una scheda atleta senza anno', () => {
  assert.strictEqual(ctx.m({ anni: [2012], atleta: true }, 2026), true);
  assert.strictEqual(ctx.m({ anni: [2008] }, 2026), false, '18 anni compiuti nell\'anno');
  assert.strictEqual(ctx.m({ anni: [2009] }, 2026), true);
  assert.strictEqual(ctx.m({ anni: [1990, 2011] }, 2026), true, 'in dubbio vale il minore');
  assert.strictEqual(ctx.m({ anni: [], atleta: true }, 2026), true, 'atleta senza anno: minore');
  assert.strictEqual(ctx.m({ anni: [], atleta: false }, 2026), false);
  assert.strictEqual(ctx.m({ anni: [0, 3000], atleta: false }, 2026), false, 'anni assurdi ignorati');
});

test('si scrive solo se nessuna regola lo vieta', () => {
  assert.strictEqual(esito({}), null);
  assert.strictEqual(esito({ dest_esiste: false }), 'utente');
  assert.strictEqual(esito({ mitt_vietati: true }), 'vietato');
  assert.strictEqual(esito({ mitt_verificata: false }), 'email');
  assert.strictEqual(esito({ blocco_da_mitt: true }), 'bloccato-da-te');
  assert.strictEqual(esito({ blocco_da_dest: true }), 'bloccato');
  assert.strictEqual(esito({}, true, 2001), 'lungo');
  assert.strictEqual(esito({ msg_ultima_ora: 30 }), 'troppi');
  assert.strictEqual(esito({ conv_nuove_oggi: 10 }, true), 'troppe-conv');
  assert.strictEqual(esito({ conv_nuove_oggi: 10 }, false), null, 'il limite vale solo per le conversazioni nuove');
});

test('minori: nessuno scrive per primo, si può rispondere', () => {
  assert.strictEqual(esito({ dest_minore: true }), 'minore');
  assert.strictEqual(esito({ dest_minore: true, dest_ha_scritto: true }, false), null);
  assert.strictEqual(esito({ dest_minore: true, mitt_role: 'team' }), 'minore', 'anche le squadre');
  assert.strictEqual(esito({ dest_minore: true, mitt_role: 'admin' }), null, 'l\'admin sì');
});

test('admin: niente limiti, ma il proprio blocco vale', () => {
  assert.strictEqual(esito({ mitt_role: 'admin', msg_ultima_ora: 99, conv_nuove_oggi: 99, mitt_verificata: false, blocco_da_dest: true }), null);
  assert.strictEqual(esito({ mitt_role: 'admin', blocco_da_mitt: true }), 'bloccato-da-te');
});

test('le regole si controllano prima di creare conversazioni e inviare', () => {
  for (const r of [rotta('post', '/api/messages/conversations'), rotta('post', '/api/messages/conversations/:id/send')]) {
    const i = r.indexOf('_controllaScrittura(');
    assert.ok(i > 0, 'manca il controllo delle regole');
    for (const dopo of ['sendMessage(', 'getOrCreateConversation(', 'sendNotification(']) {
      const k = r.indexOf(dopo);
      assert.ok(k < 0 || k > i, `${dopo} prima del controllo`);
    }
  }
});

test('segnalazione: solo chi è nella conversazione, messaggio dell\'altro', () => {
  const r = rotta('post', '/api/messages/segnala');
  assert.match(r, /conv\.user_a !== req\.user\.id && conv\.user_b !== req\.user\.id/);
  assert.match(r, /sender_id=\$3/);
  assert.match(r, /_authHitOk\(/);
});

test('pannello: segnalazioni e interruttore solo per l\'admin', () => {
  for (const [v, u] of [['get', '/api/admin/messaggi/stato'], ['post', '/api/admin/messaggi/stato'], ['get', '/api/admin/messaggi/segnalazioni'], ['post', '/api/admin/messaggi/segnalazioni/:id'], ['post', '/api/admin/messaggi/vietati/:userId']]) {
    assert.match(rotta(v, u), new RegExp(`app\\.${v}\\('${u.replace(/[/:]/g, m => '\\' + m)}', requireAdmin`));
  }
});
