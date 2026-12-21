// ICS Virtual Cycling (21/12/2026): controllo dei giri inviati dall'app. Si estrae la funzione dal server vero.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const srv = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
const grab = (src, re) => { const m = src.match(re); assert.ok(m, 'non trovato: ' + re); return m[0]; };
const ctx = {};
vm.createContext(ctx);
vm.runInContext([grab(srv, /const VC_MAX[^\n]*\n/), grab(srv, /function _vcGiroValido\(b\) \{[\s\S]*?\r?\n\}\r?\n/)].join('\n') + '\nthis.v = _vcGiroValido;', ctx);

const buono = { titolo: 'Giro veloce', km: 42.5, secondi: 5400, disl: 610, watt_medi: 215, watt_max: 640, fc_media: 141, kj: 1161,
  pianta: [[0, 0, 120], [50, 10, 121]], profilo: [[0, 120], [42.5, 300]], serie: [[0, 200, 130, 88, 30.1]], fatto_il: '2026-12-21T10:00:00Z' };

test('un giro normale passa e i numeri vengono arrotondati', () => {
  const r = ctx.v(buono);
  assert.ok(r.giro, r.errore);
  assert.strictEqual(r.giro.km, 42.5);
  assert.strictEqual(r.giro.secondi, 5400);
  assert.strictEqual(r.giro.pianta.length, 2);
  assert.strictEqual(r.giro.fatto_il, '2026-12-21T10:00:00.000Z');
});

test('km e durata obbligatori e sensati', () => {
  assert.ok(ctx.v({ ...buono, km: -1 }).errore);
  assert.ok(ctx.v({ ...buono, secondi: 0 }).errore);
  assert.ok(ctx.v({ ...buono, km: 'tanti' }).errore);
  assert.ok(ctx.v(null).errore);
});

test('liste troppo lunghe o con valori strani rifiutate', () => {
  assert.ok(ctx.v({ ...buono, pianta: Array.from({ length: 4001 }, () => [0, 0, 0]) }).errore);
  assert.ok(ctx.v({ ...buono, serie: [[1, 'x']] }).errore);
  assert.ok(ctx.v({ ...buono, profilo: [[1, 2, 3, 4]] }).errore);
  assert.ok(ctx.v({ ...buono, pianta: 'no' }).errore);
});

test('testi tagliati, valori fuori scala tolti, data assurda sostituita', () => {
  const r = ctx.v({ ...buono, titolo: 'x'.repeat(500), watt_medi: 99999, fatto_il: '1990-01-01' });
  assert.strictEqual(r.giro.titolo.length, 160);
  assert.strictEqual(r.giro.watt_medi, null);
  assert.ok(new Date(r.giro.fatto_il) > new Date('2020-01-01'));
  assert.strictEqual(ctx.v({ ...buono, titolo: '' }).giro.titolo, 'Giro sui rulli');
});
