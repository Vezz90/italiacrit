'use strict';
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const cors = require('cors');
const { antiCopia, opzioniCors, chiave, indirizzo } = require('./anti-copia');

const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
async function sito(t, opz = {}) {
  const app = express();
  app.use(cors(opzioniCors));
  app.options('*', cors(opzioniCors));
  app.use(antiCopia({ saltaInterne: false, utente: r => r.headers.authorization === 'Bearer buono', ...opz }));
  app.use((req, res) => res.json({ ok: true }));
  const s = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  t.after(() => s.close());
  return (via, h = {}, method = 'GET') => fetch(`http://127.0.0.1:${s.address().port}${via}`, { method, headers: { 'user-agent': BROWSER, 'cf-connecting-ip': '1.2.3.4', ...h } });
}

test('i browser leggono, i programmi e i robot AI no', async t => {
  const g = await sito(t);
  assert.equal((await g('/api/data/manual-results')).status, 200);
  for (const ua of ['python-requests/2.32', 'Python-urllib/3.12', 'curl/8.9', 'node', 'Scrapy/2.11', 'Mozilla/5.0 (compatible; GPTBot/1.2)', 'Mozilla/5.0 (compatible; Bytespider)']) {
    const r = await g('/data/athletes.json', { 'user-agent': ua });
    assert.equal(r.status, 402, ua);
    assert.match((await r.json()).condizioni, /\/condizioni$/);
  }
});

test('motori, anteprime social, app e automazioni passano', async t => {
  const g = await sito(t);
  for (const ua of ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Mozilla/5.0 (compatible; PetalBot)', 'Mozilla/5.0 (compatible; OAI-SearchBot/1.3)', 'Mozilla/5.0 (compatible; ChatGPT-User/1.0)', 'Mozilla/5.0 (compatible; Applebot/0.1)', 'Mozilla/5.0 (compatible; Amzn-SearchBot/0.1)', 'Mozilla/5.0 (compatible; PerplexityBot/1.0)', 'facebookexternalhit/1.1', 'WhatsApp/2.23', 'Mozilla/5.0', 'ics-anteprima', 'pannello-locale', 'okhttp/4.12.0'])
    assert.equal((await g('/api/data/pro-races', { 'user-agent': ua })).status, 200, ua);
  for (const via of ['/api/cron/tick', '/api/health', '/api/data/manual-athletes', '/api/data/pcs-extra-roster', '/atleta/ROSSI_MARIO', '/app.js', '/robots.txt'])
    assert.equal((await g(via, { 'user-agent': 'curl/8.9' })).status, 200, via);
  assert.equal((await g('/api/internal/notify-results', { 'user-agent': 'curl/8.9' }, 'POST')).status, 200);
  assert.equal((await g('/api/vc/giri', { 'user-agent': 'curl/8.9', authorization: 'Bearer buono' })).status, 200);
  assert.equal((await g('/api/vc/giri', { 'user-agent': 'curl/8.9', authorization: 'Bearer falso' })).status, 402);
});

test('limite per indirizzo, piu\' alto per gli iscritti, e poi riparte', async t => {
  let ora = 1e12;
  const g = await sito(t, { limiti: [[60e3, 3]], adesso: () => ora });
  for (let i = 0; i < 3; i++) assert.equal((await g('/api/x')).status, 200);
  const r = await g('/api/x');
  assert.equal(r.status, 429); assert.equal(r.headers.get('retry-after'), '60');
  assert.equal((await g('/api/x', { 'x-forwarded-for': '9.9.9.9' })).status, 429, 'X-Forwarded-For falso non aiuta');
  assert.equal((await g('/api/x', { 'cf-connecting-ip': '5.6.7.8' })).status, 200);
  assert.equal((await g('/app.js')).status, 200);
  for (let i = 0; i < 12; i++) assert.equal((await g('/api/x', { 'cf-connecting-ip': '7.7.7.7', authorization: 'Bearer buono' })).status, 200);
  assert.equal((await g('/api/x', { 'cf-connecting-ip': '7.7.7.7', authorization: 'Bearer buono' })).status, 429);
  ora += 61e3;
  assert.equal((await g('/api/x')).status, 200);
});

test('oltre il limite passa solo il motore di ricerca vero', async t => {
  const g = await sito(t, { limiti: [[60e3, 1]], verificaMotore: async ip => ip === '66.249.66.1' });
  const ua = { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' };
  for (let i = 0; i < 4; i++) assert.equal((await g('/api/x', { ...ua, 'cf-connecting-ip': '66.249.66.1' })).status, 200);
  assert.equal((await g('/api/x', { ...ua, 'cf-connecting-ip': '4.4.4.4' })).status, 200);
  assert.equal((await g('/api/x', { ...ua, 'cf-connecting-ip': '4.4.4.4' })).status, 429);
});

test('altri siti non leggono i dati dal browser, il nostro si\'', async t => {
  const g = await sito(t);
  const chi = async (via, origin) => (await g(via, { origin })).headers.get('access-control-allow-origin');
  assert.equal(await chi('/api/x', 'https://italiacyclingstats.com'), 'https://italiacyclingstats.com');
  assert.equal(await chi('/api/x', 'http://localhost:8010'), 'http://localhost:8010');
  assert.equal(await chi('/api/x', 'https://altro-sito.it'), null);
  assert.equal(await chi('/api/x', 'https://italiacyclingstats.com.finto.it'), null);
  assert.equal(await chi('/app.js', 'https://altro-sito.it'), '*');
  const p = await g('/api/auth/login', { origin: 'https://italiacyclingstats.com', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' }, 'OPTIONS');
  assert.equal(p.status, 204); assert.equal(p.headers.get('access-control-allow-headers'), 'authorization,content-type');
});

test('indirizzi: IPv6 contati per linea, mai l\'intermediario', () => {
  assert.equal(chiave('2001:db8:1:2:3:4:5:6'), chiave('2001:0db8:1:2::9'));
  assert.notEqual(chiave('2001:db8:1:2::1'), chiave('2001:db8:1:3::1'));
  assert.equal(chiave('2001:db8::1'), '2001:db8:0:0');
  assert.equal(chiave('1.2.3.4'), '1.2.3.4');
  assert.equal(indirizzo({ headers: { 'x-forwarded-for': '1.2.3.4, 10.0.0.1' } }), '1.2.3.4');
});
