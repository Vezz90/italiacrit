const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { creaCxDati } = require('./cx-dati');

function prova(remoto, locale) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxdati-'));
  const scrivi = (n, d) => { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), JSON.stringify(d)); };
  for (const [n, d] of Object.entries(locale)) scrivi(n, d);
  const st = { t: 1e12, chieste: [], dopo: 0 };
  const cx = creaCxDati({
    dir, sito: 'https://x', ora: () => st.t, dopo: () => { st.dopo++; },
    fetchFn: async u => {
      const n = u.replace('https://x/data/ciclocross/', '').split('?')[0]; st.chieste.push(n);
      const d = remoto[n];
      if (d === undefined) return new Response('no', { status: 404 });
      return new Response(typeof d === 'string' ? d : JSON.stringify(d));
    },
  });
  const leggi = n => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
  return { cx, st, leggi, dir, fine: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const idx = u => ({ current: '2026-27', seasons: ['2026-27'], updated: u });
const stagione = r => ({ '2026-27/calendar.json': [], '2026-27/results.json': r, '2026-27/athletes.json': {} });

test('dominio piu avanti: scarica i file e una sola volta', async () => {
  const p = prova({ 'index.json': idx('2026-12-27T16:55:26'), ...stagione([{ gara: '183114' }]) }, { 'index.json': idx('2026-12-27T11:22:03'), ...stagione([]) });
  assert.equal(await p.cx.aggiorna(), true);
  assert.equal(p.leggi('2026-27/results.json').length, 1);
  assert.equal(p.leggi('index.json').updated, '2026-12-27T16:55:26');
  const n = p.st.chieste.length;
  assert.equal(await p.cx.aggiorna(), false);
  assert.equal(p.st.chieste.length, n + 1);   // solo l'indice
  assert.equal(p.st.dopo, 1);
  assert.ok(!fs.readdirSync(path.join(p.dir, '2026-27')).some(f => /nuovo/.test(f)));
  p.fine();
});
test('mai indietro: se qui i dati sono piu nuovi non si tocca niente', async () => {
  const p = prova({ 'index.json': idx('2026-12-27T11:00:00'), ...stagione([]) }, { 'index.json': idx('2026-12-27T16:00:00'), ...stagione([1, 2]) });
  assert.equal(await p.cx.aggiorna(), false);
  assert.equal(p.leggi('2026-27/results.json').length, 2);
  p.fine();
});
test('file rotto o mancante: resta tutto com era e si riprova', async () => {
  const remoto = { 'index.json': idx('2026-12-27T17:00:00'), ...stagione('<html>errore</html>') };
  const p = prova(remoto, { 'index.json': idx('2026-12-27T16:00:00'), ...stagione([1]) });
  await assert.rejects(p.cx.aggiorna());
  assert.equal(p.leggi('2026-27/results.json').length, 1);
  assert.equal(p.leggi('index.json').updated, '2026-12-27T16:00:00');
  delete remoto['2026-27/results.json'];
  await assert.rejects(p.cx.aggiorna());
  remoto['2026-27/results.json'] = [1, 2];
  assert.equal(await p.cx.aggiorna(), true);
  assert.equal(p.leggi('2026-27/results.json').length, 2);
  p.fine();
});
test('ricontrollo dopo 11 minuti, una volta sola', async () => {
  const remoto = { 'index.json': idx('2026-12-27T17:00:00'), ...stagione([1]) };
  const p = prova(remoto, { 'index.json': idx('2026-12-27T16:00:00'), ...stagione([1]) });
  await p.cx.aggiorna();
  remoto['2026-27/results.json'] = [1, 2, 3];   // la copia intermedia era rimasta vecchia
  assert.equal(await p.cx.aggiorna(), false);
  p.st.t += 12 * 60e3;
  assert.equal(await p.cx.aggiorna(), true);
  assert.equal(p.leggi('2026-27/results.json').length, 3);
  assert.equal(await p.cx.aggiorna(), false);
  p.fine();
});
test('due richieste insieme fanno un giro solo', async () => {
  const p = prova({ 'index.json': idx('2026-12-27T17:00:00'), ...stagione([]) }, { 'index.json': idx('2026-12-27T16:00:00') });
  await Promise.all([p.cx.aggiorna(), p.cx.aggiorna()]);
  assert.equal(p.st.chieste.filter(x => x === 'index.json').length, 1);
  p.fine();
});
test('stagioni passate: solo quando cambia "passate", e una volta', async () => {
  const seasons = ['2025-26', '2026-27'], vecchia = r => ({ '2025-26/calendar.json': [], '2025-26/results.json': r, '2025-26/athletes.json': {} });
  const remoto = { 'index.json': { ...idx('2026-12-28T10:00:00'), seasons }, ...stagione([1]), ...vecchia([1, 2]) };
  const p = prova(remoto, { 'index.json': { ...idx('2026-12-28T09:00:00'), seasons }, ...stagione([]), ...vecchia([1]) });
  await p.cx.aggiorna();
  assert.equal(p.leggi('2025-26/results.json').length, 1);   // niente "passate": non si scaricano
  remoto['index.json'] = { ...idx('2026-12-28T11:00:00'), seasons, passate: '2026-12-28T11:00:00' };
  assert.equal(await p.cx.aggiorna(), true);
  assert.equal(p.leggi('2025-26/results.json').length, 2);
  remoto['2025-26/results.json'] = [1, 2, 3];   // copia intermedia vecchia: il ricontrollo la riprende
  p.st.t += 12 * 60e3;
  assert.equal(await p.cx.aggiorna(), true);
  assert.equal(p.leggi('2025-26/results.json').length, 3);
  p.st.chieste.length = 0;
  remoto['index.json'] = { ...idx('2026-12-28T12:00:00'), seasons, passate: '2026-12-28T11:00:00' };
  assert.equal(await p.cx.aggiorna(), true);
  assert.ok(!p.st.chieste.some(x => x.startsWith('2025-26')));
  p.fine();
});
