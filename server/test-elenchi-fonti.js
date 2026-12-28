const test = require('node:test');
const assert = require('node:assert');
const { completaElenchi, elenchiAtleta } = require('./elenchi-fonti');
const dati = { 'PROVA_2026-12-27': { fonte: { nome: 'Club' }, iscritti: [{ cat: 'AL_M', bib: 9, nome: 'A B', atleta_id: 'A_B', squadra: 'X' }, { cat: 'ELI_M', bib: 2, nome: 'C D', squadra: 'Y' }] } };
const vuoto = () => ({ iscritti: [], partenti: [] });

test('elenchi da altre fonti: gara intera, una categoria, altra gara', () => {
  const o = completaElenchi(vuoto(), dati, 'PROVA_2026-12-27');
  assert.deepStrictEqual(o.iscritti.map(r => [r.gara_id, r.bib, r.athlete_id]), [['PROVA_2026-12-27_ELI_M', 2, null], ['PROVA_2026-12-27_AL_M', 9, 'A_B']]);
  assert.deepStrictEqual(o.fonti, { iscritti: { nome: 'Club' } });
  assert.strictEqual(completaElenchi(vuoto(), dati, 'PROVA_2026-12-27_AL_M').iscritti.length, 1);
  assert.deepStrictEqual(completaElenchi(vuoto(), dati, 'PROVA_2026-12-27_ES1_F'), vuoto());
  assert.deepStrictEqual(completaElenchi(vuoto(), null, 'ALTRA_2026-12-27'), vuoto());
});
test('un elenco gia presente non viene toccato', () => {
  const o = completaElenchi({ iscritti: [{ bib: 1 }], partenti: [] }, dati, 'PROVA_2026-12-27');
  assert.deepStrictEqual(o, { iscritti: [{ bib: 1 }], partenti: [] });
});
test('scheda atleta: la gara si aggiunge una volta sola', () => {
  const r = elenchiAtleta([], dati, 'A_B');
  assert.deepStrictEqual(r.map(x => [x.gara_id, x.race_date, x.fonte.nome]), [['PROVA_2026-12-27_AL_M', '2026-12-27', 'Club']]);
  assert.strictEqual(elenchiAtleta(r, dati, 'A_B').length, 1);
  assert.strictEqual(elenchiAtleta([], dati, 'C_D').length, 0);
});
