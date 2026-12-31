'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { senzaSuperate } = require('./manuali-superati');
const r = (id, gara, posizione, atleta_id) => ({ id, gara_id: gara, posizione, atleta_id });
test("elenco diviso per anno dopo il primo inserimento: resta solo la riga nuova", () => {
  const l = senzaSuperate([r(894, 'FESTA_2026-08-14_ES1_M', 1, 'MOSNA'), r(898, 'FESTA_2026-08-14_ES1_M', 5, 'BASSO'),
    r(1583, 'FESTA_2026-08-14_ES2_M', 1, 'MOSNA'), r(1588, 'FESTA_2026-08-14_ES1_M', 1, 'BASSO')]);
  assert.deepStrictEqual(l.map(x => x.id), [1583, 1588]);
});
test('gare diverse, righe senza corridore e prove a squadre non si toccano', () => {
  const l = [r(1, 'A_2026-05-01_AL_F', 1, 'X'), r(2, 'B_2026-05-01_AL_F', 2, 'X'), r(3, 'A_2026-05-01_AL_F', 3, ''), r(4, 'A_2026-05-01_AL_F', 3, ''),
    r(5, 'CRONO_A_SQUADRE_2026-08-01_AL_F', 4, 'Y'), r(6, 'CRONO_A_SQUADRE_2026-08-01_AL_F', 8, 'Y')];
  assert.deepStrictEqual(senzaSuperate(l), l);
  assert.deepStrictEqual(senzaSuperate([]), []);
});
