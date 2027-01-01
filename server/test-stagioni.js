// Passaggio da una stagione all'altra (31/12/2026): i due anni non si mescolano e quello passato resta consultabile.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const stradaLib = require('./strada');

const leggi = f => fs.readFileSync(path.join(__dirname, f), 'utf8').replace(/\r/g, '');
const taglia = (testo, da, a) => { const i = testo.indexOf(da), j = testo.indexOf(a, i); assert.ok(i >= 0 && j > i, da); return testo.slice(i, j); };
const riga = (o) => ({ posizione: 1, punti_base: 15, punti_effettivi: 15, moltiplicatore: 1, genere: 'M', regione: 'TOSCANA', team: 'CLUB', team_id: 'CLUB', cognome: 'ROSSI', nome: 'MARIO',
  atleta_id: 'ROSSI_MARIO', categoria: 'AL_M', data: '2026-10-04', gara_id: 'ULTIMA_2026-10-04_AL_M', ...o });

test('classifica: i risultati a mano di un altro anno non entrano in quella in vista', () => {
  const nuova = riga({ data: '2027-03-07', gara_id: 'PRIMA_2027-03-07_AL_M' });
  const punti = dati => { const s = stradaLib.risultatiStrada(dati); return stradaLib.classifica(s.rows, { codice: 'AL_M', squadre: s.squadre }).map(x => x.punti); };
  assert.deepStrictEqual(punti({ results: [riga()], manuali: [nuova] }), [15]);
  assert.deepStrictEqual(punti({ results: [nuova], manuali: [riga()] }), [15]);
  assert.deepStrictEqual(punti({ results: [riga()], manuali: [riga({ data: '2026-05-17', gara_id: 'A_MANO_2026-05-17_AL_M' })] }), [30]);
  assert.strictEqual(stradaLib.annoInVista([]), '');
});

test('pagina: le righe a mano si dividono per anno e quelle gia pubblicate dalla FCI non si ripetono', () => {
  const app = leggi('../app.js');
  const p = vm.runInNewContext(`${taglia(app, 'let _manualiTutte = [];', '\nlet _rankings').split('\n// ')[0]}
    ${taglia(app, 'const _annoDiGara =', '\n')}
    ${taglia(app, 'function _manualiDi(', '\n}\n')}\n}
    ;({ metti: r => { _manualiTutte = r; }, _manualiDi, _annoDiGara })`);
  p.metti([riga(), riga({ data: '2027-03-07', gara_id: 'PRIMA_2027-03-07_AL_M' })]);
  assert.deepStrictEqual([...p._manualiDi(2026, [])].map(r => r.data), ['2026-10-04']);
  assert.deepStrictEqual([...p._manualiDi('2027', [])].map(r => r.data), ['2027-03-07']);
  assert.strictEqual(p._manualiDi(2026, [riga()]).length, 0);
  assert.deepStrictEqual(['PRIMA_2027-03-07_AL_M', 'PRIMA_2027-03-07', 'CIC_123', ''].map(p._annoDiGara), ['2027', '2027', '', '']);
});

test('server: una gara, un atleta o una squadra del 2026 si trovano anche dopo il cambio', async () => {
  const codice = taglia(leggi('server.js'), 'async function _datiAnno(', 'async function _datiGara(');
  const file = {
    'calendar.json': [{ id: 'C27' }], 'results_raw.json': [riga({ data: '2027-03-07' })], 'seasons/index.json': { current: 2027, seasons: [2026, 2027] },
    'seasons/2026/calendar.json': [{ id: 'C26' }], 'seasons/2026/results_raw.json': [riga()], 'seasons/2026/athletes.json': { ROSSI_MARIO: { cognome: 'ROSSI' } },
  };
  const s = vm.runInNewContext(`${codice}\n;({ _datiStagioneGara, _stagioniPassate, _schedaPassata })`, { stradaLib, readDataJsonFromGH: async f => file[f] ?? null });
  const cal = async id => (await s._datiStagioneGara(id))[0][0].id;
  assert.strictEqual(await cal('ULTIMA_2026-10-04_AL_M'), 'C26');
  assert.strictEqual(await cal('PRIMA_2027-03-07_AL_M'), 'C27');
  assert.strictEqual(await cal('VECCHIA_2025-05-01_AL_M'), 'C27', 'anno senza archivio proprio: come prima');
  assert.strictEqual((await s._schedaPassata('athletes', 'ROSSI_MARIO')).anno, '2026');
  assert.strictEqual(await s._schedaPassata('athletes', 'NESSUNO'), null);
  // prima del cambio: tutto dalla stagione in vista
  Object.assign(file, { 'results_raw.json': [riga()], 'seasons/index.json': { current: 2026, seasons: [2026] } });
  assert.strictEqual(await cal('PRIMA_2027-03-07_AL_M'), 'C27');
  assert.strictEqual((await s._stagioniPassate()).length, 0);
});

test('squadra scelta a mano nel 2026: vale nel 2027 solo se il club non e cambiato', async () => {
  const srv = leggi('server.js');
  const codice = taglia(srv, 'async function _stagioniPassate(', '// Scheda di un atleta') + taglia(srv, 'async function _segnaSquadrePassate(', '\n}\n') + '\n}';
  const at = team_id => ({ team_id, risultati: [{}] });
  const file = {
    'results_raw.json': [riga({ data: '2027-03-07' })], 'seasons/index.json': { seasons: ['2026', '2027'] },
    'athletes.json': { CAMBIA: at('NUOVA'), RESTA: at('VECCHIA') }, 'seasons/2026/athletes.json': { CAMBIA: at('VECCHIA'), RESTA: at('VECCHIA') },
  };
  const s = vm.runInNewContext(`${codice}\n;({ _segnaSquadrePassate })`, { stradaLib, readDataJsonFromGH: async f => file[f] ?? null });
  const m = await s._segnaSquadrePassate({ CAMBIA: { team_id: 'X', anno: 2026 }, RESTA: { team_id: 'X', anno: 2026 }, FERMO: { team_id: 'X', anno: 2026 } });
  assert.deepStrictEqual([m.CAMBIA.passata, m.RESTA.passata, m.FERMO.passata], [true, undefined, undefined]);
  const squadra = ov => stradaLib.risultatiStrada({ results: [riga()], athletes: { ROSSI_MARIO: { cognome: 'ROSSI', nome: 'MARIO', team_attuale: 'CLUB', team_id: 'CLUB' } }, squadreAtleti: { ROSSI_MARIO: ov } }).squadre.ROSSI_MARIO.team_id;
  assert.deepStrictEqual([squadra({ team_id: 'X' }), squadra({ team_id: 'X', passata: true })], ['X', 'CLUB']);
});

test('categoria di casa: chi cambia categoria nel 2027 resta nella sua del 2026 nelle gare del 2026', () => {
  const app = leggi('../app.js');
  const fn = nome => taglia(app, `\nfunction ${nome}(`, '\n}\n') + '\n}';
  const p = vm.runInNewContext(`let globalData = null, _athleteHomeCat = {}; const ATHLETE_GENDER_FIXES = {}, _anniHome = new WeakMap(), _homePerAnno = {};
    ${['_catBand', '_buildAthleteHomeCats', '_homeCatDi', 'getRankingFileCode'].map(fn).join('\n')}
    ;({ prepara: _buildAthleteHomeCats, archivia: y => { _homePerAnno[y] = _athleteHomeCat; }, getRankingFileCode })`);
  const ju = riga({ data: '2027-03-07', gara_id: 'PRIMA_2027-03-07_JUN_M' });
  p.prepara([ju]);
  assert.strictEqual(p.getRankingFileCode(riga()), 'AL_M', 'archivio non ancora preparato: vale la categoria della gara');
  p.prepara([riga(), riga({ data: '2026-05-01', gara_id: 'X_2026-05-01_AL_M' }), riga({ data: '2026-06-01', gara_id: 'PROMISCUA_2026-06-01_JUN_M' })]);
  p.archivia('2026'); p.prepara([ju]);
  assert.deepStrictEqual(['ULTIMA_2026-10-04_AL_M', 'PROMISCUA_2026-06-01_JUN_M', 'PRIMA_2027-03-07_JUN_M'].map(gara_id => p.getRankingFileCode(riga({ gara_id }))), ['AL_M', 'AL_M', 'JUN_M']);
});

test('classifica 2026 in archivio: stessi punti di quando era in corso, coi risultati a mano contati una volta sola', () => {
  const app = leggi('../app.js');
  const fn = nome => taglia(app, `\nfunction ${nome}(`, '\n}\n') + '\n}';
  const p = vm.runInNewContext(`let _manualRankDelta = new Map(), _rankingsIncludedManualIds = new Set(), globalData = null;
    const getRankingFileCode = r => r.categoria, fixCompoundSurname = (cognome, nome) => ({ cognome, nome });
    ${['_addManualRankDelta', '_classificaConTipoGara', '_correggiClassifica'].map(fn).join('\n')}
    ;({ _addManualRankDelta, _correggiClassifica })`);
  const a = punti => ({ atleta_id: 'ROSSI_MARIO', cognome: 'ROSSI', nome: 'MARIO', punti, gare: 1, vittorie: 0 });
  const mano = (id, atleta_id = 'ROSSI_MARIO') => riga({ _manualId: id, atleta_id });
  const delta = new Map(), contate = new Set([1]);
  for (const r of [mano(1), mano(2), mano(3, 'BIANCHI_UGO')]) p._addManualRankDelta(r, delta, contate);
  const file = [a(40)], tolti = new Map([['ROSSI_MARIO', { punti: 5, gare: 0, vittorie: 0, p1: 0, p2: 0, p3: 0, pout: 0 }]]);
  const gd = { athletes: {}, _femaleIds: new Set(), _deltaTipoGara: new Map([['AL_M', { atleta_id: new Map([['BIANCHI_UGO', 100]]) }]]) };
  for (let volta = 0; volta < 2; volta++) {   // aperta due volte non somma e non toglie due volte
    assert.deepStrictEqual([...p._correggiClassifica(file, 'AL_M', gd, tolti, delta.get('AL_M'))].map(x => [x.pos, x.atleta_id, x.punti]), [[1, 'BIANCHI_UGO', 115], [2, 'ROSSI_MARIO', 50]]);
  }
});

test('strada: il server avvia lo scraper ogni 30 minuti in stagione e una volta al giorno d\'inverno', () => {
  const codice = taglia(leggi('server.js'), 'function avviaScrapeDiStagione(', '\n}\n') + '\n}';
  const avvii = giorno => {
    const s = { ora: 0, n: 0 };
    s.Date = class extends Date { constructor(x) { super(x === undefined ? s.ora : x); } static now() { return s.ora; } };
    s.triggerScrapeWorkflow = f => { if (!f) s.n++; };
    vm.runInNewContext(`let _lastScrapeTrigger = 0, _lastCxTrigger = 0; ${codice}\n;this.giro = avviaScrapeDiStagione;`, s);
    for (let m = 0; m < 2 * 24 * 60; m += 5) { s.ora = Date.parse(giorno + 'T00:02:00Z') + m * 60000; s.giro(); }
    return s.n;   // in due giorni, col server che controlla ogni 5 minuti
  };
  assert.deepStrictEqual(['2027-01-10', '2026-11-10', '2026-12-10', '2027-02-10', '2027-10-10'].map(avvii), [2, 2, 2, 96, 96]);
});
