'use strict';
// Prove delle funzioni pure della Redazione (righe di risultato).
// Si lanciano con:  node --test server/test-redazione-dati.js
const test = require('node:test');
const assert = require('node:assert');
const D = require('./redazione-dati');

test('numeri: punti numerici, stringa, null e non validi non si concatenano', () => {
  assert.strictEqual(D.numero('12,5'), 12.5); assert.strictEqual(D.numero(null), 0); assert.strictEqual(D.numero('abc'), 0); assert.strictEqual(D.numero(undefined), 0); assert.strictEqual(D.numero(' 7 '), 7);
  const rows = [{ punti_effettivi: '10' }, { punti_effettivi: 5 }, { punti_effettivi: null }, { punti_effettivi: 'x' }, { punti_effettivi: '2,5' }].map(D.normalizzaRiga);
  assert.strictEqual(rows.reduce((s, r) => s + r.punti_effettivi, 0), 17.5);
  assert.strictEqual(D.normalizzaRiga({ posizione: '3', data: '2026-05-04T10:00:00Z' }).posizione, 3);
  assert.strictEqual(D.normalizzaRiga({ data: '2026-05-04T10:00:00Z' }).data, '2026-05-04');
});

test('unione risultati: automatici + manuali, senza duplicati, lo scraper vince', () => {
  const scraper = [{ gara_id: 'g1_AL_M', posizione: 1, atleta_id: 'a1', data: '2026-05-01', nome_gara: 'Trofeo Rossi', punti_effettivi: '10' }, { gara_id: 'g1_AL_M', posizione: 2, atleta_id: 'a2', data: '2026-05-01', nome_gara: 'Trofeo Rossi', punti_effettivi: 8 }];
  const manuali = [
    { gara_id: 'g1_AL_M', posizione: 1, atleta_id: 'a1', data: '2026-05-01', nome_gara: 'Trofeo Rossi', punti_effettivi: 99 },          // stessa gara e posizione: duplicato
    { gara_id: 'altro_id', posizione: 5, atleta_id: 'a2', data: '2026-05-01', nome_gara: 'TROFEO  ROSSI', punti_effettivi: 3 },       // stesso atleta, stessa gara con id diverso: duplicato
    { gara_id: 'g2_AL_M', posizione: 1, atleta_id: 'a3', data: '2026-05-08', nome_gara: 'Coppa Verdi', punti_effettivi: '12' },       // nuova
    { gara_id: 'g2_AL_M', posizione: 1, atleta_id: 'a3', data: '2026-05-08', nome_gara: 'Coppa Verdi', punti_effettivi: '12' }];      // doppia riga manuale
  const u = D.uniscRisultati(scraper, manuali);
  assert.strictEqual(u.length, 3);
  assert.strictEqual(u.find(r => r.atleta_id === 'a1').punti_effettivi, 10, 'vince lo scraper');
  assert.strictEqual(u.find(r => r.atleta_id === 'a3')._origine, 'manuale');
  assert.strictEqual(typeof u.find(r => r.atleta_id === 'a3').punti_effettivi, 'number');
  assert.strictEqual(D.uniscRisultati([], []).length, 0); assert.strictEqual(D.uniscRisultati(null, null).length, 0);
});
