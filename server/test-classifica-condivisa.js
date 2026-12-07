// Classifiche condivise sui social: il link deve portare anche la disciplina (07/12/2026, il ciclocross mostrava la grafica della strada).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { buildCx, trovaSquadra } = require('./cx');

const srv = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8').replace(/\r/g, '');
const parti = vm.runInNewContext(srv.match(/function _classIdParti\(id\) \{[\s\S]*?\n\}/)[0] + ';_classIdParti');
const p = id => ({ ...parti(id) });

test('id della classifica: strada e ciclocross', () => {
  assert.deepStrictEqual(p('AL_M____'), { catCode: 'AL_M', regionSlug: '', month: '', cxKey: '' });
  assert.deepStrictEqual(p(['AL_M', 'EMILIA_ROMAGNA', '11', 'cx2026-27'].join('__')), { catCode: 'AL_M', regionSlug: 'EMILIA_ROMAGNA', month: '11', cxKey: '2026-27' });
  assert.deepStrictEqual(p(['AL_M', '', '', 'cx2026-27'].join('__')), { catCode: 'AL_M', regionSlug: '', month: '', cxKey: '2026-27' });
  assert.strictEqual(p('AL_M______cx../../x').cxKey, '');
});

test('ciclocross: titolo regionale assegnato = punti doppi, squadra del sito', () => {
  const cal = [{ fci_id: '1', nome: 'Trofeo Prova', data: '2026-11-01', geo: 'Regionale', regione: 'Toscana' }];
  const res = [{ gara: '1', cat: 'AL_M', gruppo: 'AL', pos: '1', nome: 'ROSSI MARIO', atleta_id: 'ROSSI_MARIO', club: 'A.S.D. Prova Bike' }];
  const squadra = trovaSquadra({ PROVA: { id: 'PROVA', nome: 'PROVA BIKE' } }, {});
  const r = buildCx(cal, res, {}, { regionali: new Set(['TROFEO_PROVA_2026-11-01']), squadra }).rows[0];
  assert.strictEqual(r.punti_effettivi, 30);
  assert.strictEqual(r.team_id, 'PROVA');
  assert.strictEqual(buildCx(cal, res).rows[0].punti_effettivi, 15);
});
