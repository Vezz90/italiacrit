const test = require('node:test');
const assert = require('node:assert');
const { mancantiCx, mancantiStrada, dividi } = require('./posizioni-mancanti');

const cal = [{ fci_id: '1', nome: 'CX di prova', data: '2026-11-08' }];
const g = (cat, gruppo, ...posti) => posti.map(p => ({ gara: '1', cat, gruppo, pos: String(p) }));
const trova = (...righe) => mancantiCx(cal, righe.flat()).map(x => [x.cat, x.gruppo, x.mancanti]);

test('ciclocross: posto vuoto in una classifica', () => {
  assert.deepStrictEqual(trova(g('ELI_M', 'OPEN', 1, 2, 4)), [['ELI_M', '', [3]]]);
  assert.deepStrictEqual(trova(g('ELI_M', 'OPEN', 1, 2, 3), [{ gara: '1', cat: 'ELI_M', gruppo: 'OPEN', pos: 'RIT' }]), []);
});
test('ciclocross: due anni con classifiche separate si guardano uno per uno', () => {
  assert.deepStrictEqual(trova(g('AL_M', 'AL1', 1, 2, 3, 4), g('AL_M', 'AL2', 1, 2, 4)), [['AL_M', 'AL2', [3]]]);
});
test('ciclocross: classifica unica per due anni o per uomini e donne, niente falso allarme', () => {
  assert.deepStrictEqual(trova(g('ES2_M', 'ES', 1, 3, 5), g('ES1_M', 'ES', 2, 4)), []);
  assert.deepStrictEqual(trova(g('JUN_M', 'JU', 1, 2, 4), g('JUN_F', 'DJ', 3, 5)), []);
});
test('ciclocross: manca il primo e in un altro gruppo c\'e\' un solo corridore', () => {
  assert.deepStrictEqual(trova(g('JUN_F', 'DJ', 2, 3), g('ELI_F', 'OF', 1)), [['JUN_F', '', [1]]]);
});
test('ciclocross: due corridori allo stesso posto', () => {
  assert.deepStrictEqual(mancantiCx(cal, g('ELI_F', 'OF', 1, 2, 2, 4)).map(x => [x.mancanti, x.doppi]), [[[3], [2]]]);
});
test('strada: i posti riempiti a mano non mancano piu\'', () => {
  const f = [{ gara_id: 'A', nome: 'A', data: '2026-04-01', cat: 'ELI_M', mancanti: [3, 5], ultimo: 10 }];
  assert.deepStrictEqual(mancantiStrada(f, [{ gara_id: 'A', posizione: 3 }]).map(x => x.mancanti), [[5]]);
  assert.deepStrictEqual(mancantiStrada(null, []), []);
});
test('"Non manca nessuno" vale solo per i posti visti', () => {
  const l = mancantiCx(cal, g('ELI_M', 'OPEN', 1, 3, 5)), k = l[0].chiave;
  assert.strictEqual(dividi(l, { [k]: '2,4' }).aperte.length, 0);
  assert.strictEqual(dividi(l, { [k]: '2' }).aperte.length, 1);
});
