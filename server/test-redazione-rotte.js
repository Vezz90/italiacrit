'use strict';
// Redazione: restano social, costi e Archivio; la vecchia redazione degli articoli non risponde piu e i suoi dati si eliminano solo con conferma.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');

const _si = global.setInterval; global.setInterval = (...a) => { const t = _si(...a); if (t && t.unref) t.unref(); return t; };
const origLoad = Module._load;
Module._load = function (r, ...resto) { return r === './db' ? { rawQuery: async () => ({ rows: [{ usd: 0, n: 0 }] }) } : origLoad.call(this, r, ...resto); };
const kv = new Map();
const sb = { from: () => ({
  select: () => ({ eq: (_c, k) => ({ maybeSingle: async () => ({ data: kv.has(k) ? { value: kv.get(k) } : null, error: null }) }), in: async (_c, l) => ({ data: l.filter(k => kv.has(k)).map(key => ({ key, value: kv.get(key) })), error: null }) }),
  upsert: async r => { kv.set(r.key, JSON.parse(JSON.stringify(r.value))); return { error: null }; },
  delete: () => ({ in: async (_c, l) => { l.forEach(k => kv.delete(k)); return { error: null }; } }) }) };
const rotte = [], app = { locals: {} };
['get', 'post', 'put', 'delete'].forEach(m => { app[m] = (p, ...g) => rotte.push({ m, p, g }); });
const requireAdmin = (_q, _s, next) => next();
require('./redazione')(app, { requireAdmin, getSupabase: () => sb, SITE_URL: 'http://sito.invalid', permessi: {}, pubblicaIg: async () => ({}) });
const chiama = (m, p, o = {}) => new Promise((ok, ko) => {
  const r = rotte.find(x => x.m === m && x.p === p); assert.ok(r, 'rotta mancante ' + p);
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { ok({ code: this.code, body: b }); } };
  Promise.resolve(r.g[r.g.length - 1]({ body: {}, query: {}, params: {}, ...o }, res)).catch(ko);
});

test('tutte le rotte sono riservate e quelle degli articoli non ci sono piu', () => {
  assert.ok(rotte.length > 10); rotte.forEach(r => { assert.ok(r.p.startsWith('/api/admin/redazione/'), r.p); assert.strictEqual(r.g[0], requireAdmin, 'senza accesso admin: ' + r.p); });
  assert.ok(!rotte.some(r => /bozze|genera|richiesta|radar|spunti|ordini|tech|articoli|pubblica\/:id|ritira/.test(r.p)));
});
test('impostazioni: le vecchie voci degli articoli si lasciano cadere, limiti e Archivio restano', async () => {
  kv.set('redazione_ai_config', { limite_mensile_usd: 7, archivio_auto: false, tech_attivo: true, auto_orari: [8] });
  const r = await chiama('put', '/api/admin/redazione/config', { body: { limite_mensile_usd: 9 } });
  assert.strictEqual(r.code, 200); const v = kv.get('redazione_ai_config');
  assert.deepStrictEqual([v.limite_mensile_usd, v.archivio_auto, v.tech_attivo, v.auto_orari], [9, false, undefined, undefined]);
  assert.strictEqual((await chiama('put', '/api/admin/redazione/config', { body: { limite_mensile_usd: -1 } })).code, 400);
});
test('dati della vecchia redazione: si contano, si scaricano, si eliminano solo con conferma e senza toccare il resto', async () => {
  const P = '/api/admin/redazione/vecchi-dati'; kv.set('redazione_articoli', [{ id: 'a' }, { id: 'b' }]); kv.set('redazione_radar', { items: [] }); kv.set('redazione_social', { proposte: [1] }); kv.set('foto_permessi_social', [1]);
  assert.deepStrictEqual((await chiama('get', P)).body, { presenti: 2, bozze: 2 });
  assert.strictEqual((await chiama('get', P, { query: { completo: '1' } })).body.righe.length, 2);
  assert.strictEqual((await chiama('delete', P)).code, 400); assert.ok(kv.has('redazione_articoli'));
  assert.strictEqual((await chiama('delete', P, { body: { conferma: 'ELIMINA' } })).code, 200);
  assert.deepStrictEqual([...kv.keys()].sort(), ['foto_permessi_social', 'redazione_ai_config', 'redazione_social']);
});
