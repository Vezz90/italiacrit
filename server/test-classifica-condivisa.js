// Classifiche condivise sui social: il link deve portare anche la disciplina (07/12/2026, il ciclocross mostrava la grafica della strada).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { partentiLive, buildCx, trovaSquadra, completaConManuali } = require('./cx');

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

test('ciclocross: le righe a mano riempiono i posti che la FCI lascia vuoti (stranieri), uguale sul sito e sul server', () => {
  const cal = [{ fci_id: '1', nome: 'Cross Internazionale', data: '2026-12-08', geo: 'Internazionale' }];
  const riga = (pos, chi, cat = 'ELI_M', gruppo = 'OPM') => ({ gara: '1', data: '2026-12-08', cat, gruppo, pos: String(pos), atleta_id: chi, nome: chi.replace('_', ' '), club: 'X' });
  const mano = (posizione, cognome, cat = 'ELI_M') => ({ gara_id: `CROSS_INTERNAZIONALE_2026-12-08_${cat}`, posizione, cognome, nome: 'A', atleta_id: `${cognome}_A`, team: 'Y' });
  const res = [riga(1, 'UNO_A'), riga(3, 'TRE_A'), riga(1, 'ES_A', 'ES1_M', 'ES1'), riga(3, 'ESTRE_A', 'ES1_M', 'ES1')];
  const manuali = [mano(2, 'STRANIERO'), mano(3, 'ALTRO'), mano(4, 'TRE'), mano(2, 'NO', 'ES1_M'), mano(1, 'SOLA', 'JUN_F')];
  const attesi = ['ELI_M|2|STRANIERO_A|OPM', 'JUN_F|1|SOLA_A|'];
  const aggiunte = l => l.filter(r => r.manuale).map(r => `${r.cat}|${r.pos}|${r.atleta_id}|${r.gruppo}`);
  const unite = completaConManuali(cal, res, manuali);
  assert.deepStrictEqual(aggiunte(unite), attesi);
  assert.strictEqual(buildCx(cal, unite).rows.find(r => r.atleta_id === 'TRE_A').posizione, 3);
  const sito = fs.readFileSync(path.join(__dirname, '..', 'ciclocross.js'), 'utf8').replace(/\r/g, '');
  const unisci = vm.runInNewContext(`${sito.match(/  function unisciManuali\([\s\S]*?\n  \}/)[0]};unisciManuali`, { slug: require('./cx').slug });
  const dati = { cal, res: res.map(r => ({ ...r })) };
  unisci(dati, manuali); unisci(dati, manuali);   // due volte: niente doppioni
  assert.deepStrictEqual([...aggiunte(dati.res)], attesi);
});

test('Allievi 1° e 2° anno partiti insieme: vale l\'ordine d\'arrivo vero, se c\'e per tutti', () => {
  const cal = [{ fci_id: '1', nome: 'Prova', data: '2026-12-27', regione: 'TOSCANA' }];
  const r = (chi, gruppo, pos, arrivo) => ({ gara: '1', data: '2026-12-27', cat: 'AL_M', gruppo, pos: String(pos), atleta_id: chi, nome: chi.replace('_', ' '), club: 'X', ...(arrivo ? { arrivo } : {}) });
  const ordine = l => buildCx(cal, l).rows.sort((a, b) => a.posizione - b.posizione).map(x => x.atleta_id).join();
  assert.strictEqual(ordine([r('F_E', 'AL1', 1, 1), r('M_L', 'AL1', 2, 6), r('F_M', 'AL2', 1, 2), r('G_F', 'AL2', 2, 3)]), 'F_E,F_M,G_F,M_L');
  assert.strictEqual(ordine([r('F_E', 'AL1', 1, 1), r('M_L', 'AL1', 2), r('F_M', 'AL2', 1, 2), r('G_F', 'AL2', 2, 3)]), 'F_M,F_E,G_F,M_L');
});

test('partenti dal Live timing: per categoria o tutti, con nazione e squadra degli iscritti', () => {
  const cal = [{ fci_id: '1', nome: 'Prova', data: '2026-12-27' }];
  const p = [{ gara: '1', cat: 'AL_M', gruppo: 'AL1', bib: 9, atleta_id: 'A_B', nome: 'A B', club: 'X' }, { gara: '1', cat: 'ELI_M', gruppo: 'OPEN-M', bib: 2, atleta_id: 'C_D', nome: 'C D', club: 'Y' }, { gara: '2', cat: 'ELI_M', bib: 1, atleta_id: 'E_F', nome: 'E F' }];
  const isc = [{ athlete_id: 'C_D', nat: 'CHN', team_id: 'T1' }];
  assert.deepStrictEqual(partentiLive(cal, p, 'PROVA_2026-12-27', isc).map(r => [r.gara_id, r.bib, r.nat, r.team_id]), [['PROVA_2026-12-27_ELI_M', 2, 'CHN', 'T1'], ['PROVA_2026-12-27_AL_M', 9, null, null]]);
  assert.strictEqual(partentiLive(cal, p, 'PROVA_2026-12-27_AL_M').length, 1);
  assert.strictEqual(partentiLive(cal, p, 'ALTRA_2026-12-27').length, 0);
});
