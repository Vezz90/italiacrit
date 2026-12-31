// Classifica della strada condivisa sui social = pagina Classifica (07/12/2026: Facebook mostrava altri punti e un altro primo).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { risultatiStrada, classifica, _interni } = require('./strada');

const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8').replace(/\r/g, '');
const riga = (o) => ({ posizione: 1, punti_base: 15, punti_effettivi: 15, moltiplicatore: 1, genere: 'M', regione: 'TOSCANA', team: 'CLUB', team_id: 'CLUB', cognome: 'ROSSI', nome: 'MARIO', atleta_id: 'ROSSI_MARIO', data: '2026-05-03', gara_id: 'GARA_PROVA_2026-05-03_AL_M', ...o });
const top = (dati, opz = {}) => { const s = risultatiStrada(dati); return classifica(s.rows, { codice: 'AL_M', squadre: s.squadre, ...opz }); };

test('le regole copiate sono uguali a quelle di app.js', () => {
  const cost = (nome) => { const i = app.search(new RegExp(`^ *const ${nome} = `, 'm')); assert.ok(i >= 0, nome); return app.slice(i, app.indexOf(';\n', i) + 1); };
  const fn = (nome) => { const i = app.indexOf(`\nfunction ${nome}(`); assert.ok(i >= 0, nome); return app.slice(i, app.indexOf('\n}\n', i) + 3); };
  const nomi = ['BASEPTS', 'NATION_ISO', 'ITALIAN_REGIONS', 'REGION_ALIASES', 'ATHLETE_GENDER_FIXES', 'SURNAME_PARTICLES', '_FEMALE_GIVEN_NAMES', 'POSTI_GARE_MISTE', 'TIPI_GARA'];
  const pagina = vm.runInNewContext(`let globalData = null, _athleteHomeCat = {}; const _anniHome = new WeakMap(), _homePerAnno = {};${nomi.map(cost).join('\n')}${['multFromType', '_catBand', '_buildAthleteHomeCats', '_homeCatDi', 'getRankingFileCode'].map(fn).join('')}
    ;({ ${nomi.join(', ')}, multFromType, codici: rows => { _buildAthleteHomeCats(rows); return rows.map(r => getRankingFileCode(r)); } })`);
  const piatto = (x) => JSON.stringify(Object.prototype.toString.call(x) === '[object Set]' ? [...x] : x);
  for (const n of nomi.slice(0, -1)) assert.strictEqual(piatto(_interni[n]), piatto(pagina[n]), n);
  assert.deepStrictEqual(Object.entries(_interni.TIPI_GARA), [...pagina.TIPI_GARA].map(t => [t, pagina.multFromType(t)]));
  const rows = [riga(), riga({ data: '2026-05-10', gara_id: 'ALTRA_2026-05-10_AL_M' }), riga({ data: '2026-06-01', gara_id: 'PROMISCUA_2026-06-01_JUN_M' }),
    riga({ atleta_id: 'DELOGU_GIULIA', gara_id: 'X_2026-05-03_ES2_M' }), riga({ atleta_id: 'VERDI_ANNA', genere: 'F', gara_id: 'X_2026-05-03_ES1_F' }), riga({ atleta_id: 'SENZA', genere: '', gara_id: 'Y_2026-05-03', categoria: 'ELI_M' })];
  const casa = _interni.categorieAtleti(rows);
  assert.deepStrictEqual(rows.map(r => _interni.codiceClassifica(r, casa)), [...pagina.codici(rows)]);
});

test('gara mista: le ragazze arrivate dagli uomini si uniscono a quelle gia divise, una sola prima', () => {
  const m = '72_COPPA_MONTORO_GARA_UNICA_2026-05-31_ES1_M', f = m.replace(/M$/, 'F'), x = (atleta_id, posizione, gara_id, genere) => riga({ atleta_id, posizione, gara_id, genere, cognome: atleta_id.split('_')[0], nome: atleta_id.split('_')[1] });
  const { rows } = risultatiStrada({ results: [x('CINQUEGRANI_FEDERICA', 1, f, 'F'), x('PITEO_FRANCESCO', 4, m, 'M'), x('SFERRAGATTA_EMANUELA', 5, m, 'M'), x('MANCUSO_ALESSIO', 6, m, 'M')] });
  assert.deepStrictEqual(rows.map(r => [r.atleta_id, r.gara_id.slice(-1), r.posizione, r.punti_effettivi]),
    [['CINQUEGRANI_FEDERICA', 'F', 1, 15], ['PITEO_FRANCESCO', 'M', 1, 15], ['SFERRAGATTA_EMANUELA', 'F', 2, 12], ['MANCUSO_ALESSIO', 'M', 2, 12]]);
  const gia = [{ id: 'a', posizione: 1 }, { id: 'b', posizione: 2 }], linda = { id: 'l', atleta_id: 'SOLLA_LINDA', gara_id: '10_COPPA_CITTA_DI_SILIQUA_GARA_UNICA_2026-09-20_ES1_F' };
  _interni.unisciGaraFemminile(gia, [linda]);
  assert.deepStrictEqual([linda, ...gia].map(r => r.posizione), [1, 2, 3]);
  const pagina = app.slice(app.indexOf('function unisciGaraFemminile('));
  assert.strictEqual(pagina.slice(0, pagina.indexOf('\n}\n') + 2), _interni.unisciGaraFemminile.toString().replace(/\r/g, ''), 'uguale a app.js');
});

test('risultati a mano, gare escluse e doppioni', () => {
  const results = [riga(), riga({ gara_id: 'ESTERA_2026-05-10_AL_M', data: '2026-05-10' })];
  const manuali = [
    riga({ data: '2026-05-17', gara_id: 'A_MANO_2026-05-17_AL_M', genere: '' }),
    riga({ gara_id: 'GARA_PROVA_2026-05-03' }),                                        // gia pubblicato dalla FCI: non si somma
    riga({ data: '2026-05-20', gara_id: 'VELODROMO_2026-05-20_AL_M', tipo: 'pista' }),  // la pista ha la sua classifica
  ];
  const originale = JSON.stringify(results);
  const [x, ...altri] = top({ results, manuali, escluse: ['ESTERA_2026-05-10_AL_M'] });
  assert.strictEqual(altri.length, 0);
  assert.deepStrictEqual([x.punti, x.wins, x.score], [30, 2, 30]);
  assert.strictEqual(JSON.stringify(results), originale, 'i dati letti non si modificano');
});

test('squadra attuale, regione dal calendario, tipo di gara scelto a mano', () => {
  const dati = {
    results: [riga({ team: 'LOMBARDIA', team_id: 'LOMBARDIA', regione: '', gara_id: 'TROFEO_PRO_LOCO_2026-05-03_AL_M' })],
    calendar: [{ id: '33_TROFEO_PROLOCO_2026-05-03', data: '2026-05-03', regione: 'Val d Aosta' }],
    athletes: { ROSSI_MARIO: { cognome: 'ROSSI', nome: 'MARIO', team_attuale: 'LOMBARDIA', team_id: 'LOMBARDIA', risultati: [{ team: 'VERO CLUB' }] } },
    correzioni: { '33_TROFEO_PROLOCO_2026-05-03': { tipo_manifestazione: 'campionato_regionale' } },
  };
  const [x] = top(dati, { regione: 'VALLE D AOSTA' });
  assert.deepStrictEqual([x.team, x.punti], ['VERO CLUB', 30]);
  assert.strictEqual(top(dati, { regione: 'TOSCANA' }).length, 0);
  assert.strictEqual(top(dati, { view: 'team' }).length, 0, 'le selezioni non entrano nella classifica a squadre');
  const spostato = top({ ...dati, squadreAtleti: { ROSSI_MARIO: { team_id: 'NUOVA', team: 'NUOVA SQUADRA' } } }, { view: 'team' });
  assert.deepStrictEqual(spostato.map(t => [t.team, t.punti]), [['NUOVA SQUADRA', 30]]);
});

test('a parita di vittorie e davanti chi ha vinto piu di recente', () => {
  const results = [riga(), riga({ posizione: 2, punti_effettivi: 12, data: '2026-05-04', gara_id: 'B_2026-05-04_AL_M' }), riga({ atleta_id: 'BIANCHI_UGO', cognome: 'BIANCHI', nome: 'UGO', data: '2026-06-07', gara_id: 'C_2026-06-07_AL_M' })];
  assert.deepStrictEqual(top({ results }).map(x => [x.cognome, x.score]), [['ROSSI', 27], ['BIANCHI', 15]]);
  assert.deepStrictEqual(top({ results }, { sort: 'vittorie' }).map(x => [x.cognome, x.score]), [['BIANCHI', 1], ['ROSSI', 1]]);
});

test('numeri di stagione per le anteprime dei link: come la classifica, cronosquadre una volta nei piazzamenti', () => {
  const { numeriStagione } = require('./strada');
  const crono = { gara_id: 'CRONO_2026-06-01_AL_M', data: '2026-06-01' };
  const s = risultatiStrada({ results: [riga(), riga(crono), riga({ ...crono, atleta_id: 'BIANCHI_UGO', cognome: 'BIANCHI', nome: 'UGO' })],
    manuali: [riga({ posizione: 5, punti_effettivi: 6, gara_id: 'ESTERA_2026-07-01_AL_M', data: '2026-07-01' })] });
  const a = numeriStagione(s, 'atleta', 'ROSSI_MARIO'), t = numeriStagione(s, 'team', 'CLUB');
  assert.deepStrictEqual([a.codice, a.punti, a.pos, a.p1, a.p4_10], ['AL_M', 36, 1, 2, 1]);
  assert.deepStrictEqual([t.pos, t.p1, t.gare, t.corridori], [1, 2, 3, 2]);
  assert.strictEqual(t.punti, classifica(s.rows, { codice: 'AL_M', view: 'team', squadre: s.squadre })[0].punti);
  assert.strictEqual(numeriStagione(s, 'atleta', 'NESSUNO'), null);
});
