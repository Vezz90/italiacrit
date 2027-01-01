'use strict';
// Redazione social: dati, controlli, approvazione e permessi foto. Nessuna rete e nessun database: tutto finto.
const test = require('node:test');
const assert = require('node:assert');
const S = require('./redazione-social'), F = require('./foto-permessi');

const riga = o => ({ _cx: true, posizione: 1, genere: 'M', regione: 'VENETO', team: 'ASD CLUB', tipo: 'regionale', ...o });
const gara = (base, data, cat, cognome, nome, o = {}) => riga({ gara_id: `${base}_${data}_${cat}`, nome_gara: base.replace(/_/g, ' '), data, cognome, nome, atleta_id: `${cognome}_${nome}`.replace(/ /g, '_'), ...o });
const fonti = () => ({ atleti: {}, stagioneCx: '2026/27',
  righe: [gara('CX_SAN_FIOR', '2026-12-20', 'ELI_M', 'CAFUERI', 'TOMMASO'), gara('CX_SAN_FIOR', '2026-12-27', 'ELI_M', 'CAFUERI', 'TOMMASO'), gara('CX_SAN_FIOR', '2026-12-27', 'ELI_F', 'DI', 'MEO SARA'),
    gara('CX_SAN_FIOR', '2026-12-27', 'AL_M', 'FERRO', 'LUCA'), gara('CX_SAN_FIOR', '2026-12-20', 'AL_M', 'FERRO', 'LUCA'), gara('CX_SAN_FIOR', '2026-12-13', 'AL_M', 'FERRO', 'LUCA'),
    gara('CX_SAN_FIOR', '2026-12-27', 'ES1_F', 'ROSSI', 'ANNA', { fonte: 'mtbonline.it' }), gara('TEAM_RELAY_SAN_FIOR', '2026-12-27', 'AL_M', 'BIANCHI', 'UGO'), gara('CX_SAN_FIOR', '2026-12-27', 'JUN_M', 'VERDI', 'LEO', { posizione: 2 })],
  calendario: [{ _cx: true, id: 'CX_SAN_FIOR_2026-12-27', nome: 'CX SAN FIOR', data: '2026-12-27', luogo: 'SAN FIOR TV', regione: 'VENETO' },
    { _cx: true, id: 'A', nome: '3° TROFEO PROVA', data: '2027-01-03', luogo: 'CAMPO SPORTIVO - CORATO (BA)', regione: 'PUGLIA', categoria: 'ESORDIENTI M/F', tipo: 'regionale' },
    { _cx: true, id: 'B', nome: '**POSTICIPATA** GARA', data: '2027-01-03', luogo: 'ROMA', categoria: 'ALLIEVI' }, { _cx: true, id: 'C', nome: 'GP MASTER', data: '2027-01-03', luogo: 'ROMA', categoria: 'MASTER M/F' }] });
const base = { ...fonti(), oggi: '2027-01-01', esclusi: [] };
const esiti = (p, o) => S.controlla(p, { oggi: '2027-01-01', nomiNoti: ['Leo Verdi', 'Luca Ferro', 'Tommaso Cafueri', 'Tommaso Fontana'], ...o }).filter(x => x.esito === 'blocca').map(x => x.testo);

test('nomi: cognomi doppi ricomposti, nei casi dubbi resta l\'ordine dei risultati', () => {
  assert.strictEqual(S.nomeAtleta(riga({ cognome: 'DI', nome: 'MEO SARA' })), 'Sara Di Meo');
  assert.strictEqual(S.nomeAtleta(riga({ cognome: 'ZUCCARELLO', nome: 'FLAVIA MARIA' })), 'Zuccarello Flavia Maria');
  assert.strictEqual(S.nomeAtleta(riga({ cognome: 'DE', nome: 'CASSAN DAVIDE', atleta_id: 'X' }), { X: { cognome: 'DE', nome: 'CASSAN DAVIDE' } }), 'Davide De Cassan');
  assert.strictEqual(S.luogoBreve('CAMPO SPORTIVO - CORATO (BA)'), 'Corato'); assert.strictEqual(S.luogoBreve('FRAZ. STAFFOLI'), 'Staffoli'); assert.strictEqual(S.luogoBreve('PRATONI DEL VIVARO RM'), 'Pratoni del Vivaro');
});
test('weekend: solo vincitori individuali, staffette ed esclusi fuori, fonti giuste', () => {
  const d = S.datiWeekend(base);
  assert.deepStrictEqual(d.vincitori.map(v => v.nome), ['Tommaso Cafueri', 'Sara Di Meo', 'Luca Ferro', 'Anna Rossi']);
  assert.deepStrictEqual(d.fonti, ['FCI', 'MTB Online']); assert.strictEqual(d.vincitori[3].team, '');
  assert.strictEqual(S.datiWeekend({ ...base, esclusi: ['Luca Ferro'] }).totale, 3);
  assert.strictEqual(S.datiWeekend({ ...base, oggi: '2027-02-01' }), null, 'niente risultati vecchi');
});
test('numero: mai Esordienti o Allievi, anche se hanno piu vittorie', () => {
  const d = S.datiNumero(base); assert.strictEqual(d.nome, 'Tommaso Cafueri'); assert.strictEqual(d.numero, 2);
  assert.ok(!JSON.stringify(d).includes('Ferro'));
});
test('dove si corre: niente gare rinviate o solo Master, nessun nome', () => {
  const d = S.datiDove(base); assert.deepStrictEqual(d.gare.map(g => g.luogo), ['Corato']); assert.strictEqual(d.totale, 1);
  assert.match(esiti({ tipo: 'dove', dati: d, testo: '' }, { oggi: '2027-01-04' }).join(), /già passate/);
});
test('prossime gare per categoria: codici giusti, niente gare rinviate', () => {
  const c = (x, cx) => S.codiciCalendario(x, cx).sort().join();
  assert.strictEqual(c('Esordienti 1°/2° anno'), 'ES1_M,ES2_M'); assert.strictEqual(c('Esordienti 2° Anno'), 'ES2_M'); assert.strictEqual(c('Donne Allieve'), 'AL_F'); assert.strictEqual(c('Elite e Under 23'), 'ELI_M');
  assert.strictEqual(c('ESORDIENTI, ALLIEVI, UNDER 23', true), 'AL_F,AL_M,ELI_F,ELI_M,ES1_F,ES1_M,ES2_F,ES2_M'); assert.strictEqual(c('MASTER M/F'), ''); assert.strictEqual(c(null), '');
  const g = S.prossimeGare(base); assert.deepStrictEqual(Object.keys(g).sort(), ['ES1', 'ES2']); assert.deepStrictEqual([g.ES1.n, g.ES1.data], [1, '2027-01-03']);
});
test('controlli: il testo preparato passa, errori e minorenni vengono bloccati', () => {
  for (const [tipo, dati] of [['weekend', S.datiWeekend(base)], ['numero', S.datiNumero(base)]]) assert.deepStrictEqual(esiti({ tipo, dati, testo: S.testoBase(tipo, dati) }), [], tipo);
  const dati = S.datiWeekend(base), buono = S.testoBase('weekend', dati), con = t => esiti({ tipo: 'weekend', dati, testo: buono + '\n' + t }).join(' | ');
  assert.match(con('Ben 99 gare'), /Numeri.*99/); assert.match(con('Bravo Leo Verdi'), /Leo Verdi/); assert.match(con('Bravo Ferro Luca'), /Esordienti e Allievi/);
  assert.match(con('Ha 15 anni'), /età/); assert.match(con('@qualcuno'), /@/); assert.match(con('#a '.repeat(31)), /hashtag/);
  assert.match(esiti({ tipo: 'weekend', dati, testo: 'Vincitori' }).join(), /Manca la fonte/);
  assert.match(esiti({ tipo: 'weekend', dati, testo: buono }, { esclusi: ['Cafueri Tommaso'] }).join(), /esclusi/);
});
test('permessi foto: senza un si scritto la foto non esce, e un no vince sempre', () => {
  const l = [{ autore: 'xpix', permesso: false }, { autore: 'Mario Rossi', permesso: true }];
  for (const c of ['', null, 'xpix.it', 'Xpix (Mario Rossi)', 'Sconosciuto']) assert.strictEqual(F.consentita(c, l), false, String(c));
  assert.strictEqual(F.consentita('Foto Mario Rossi', l), true); assert.strictEqual(F.consentita('Mario Rossi', F.INIZIALI), false);
  assert.ok(F.INIZIALI.every(x => x.permesso === false)); assert.strictEqual(F.pulisci([{ autore: 'Anna', permesso: 'si' }])[0].permesso, false);
});

function banco() {
  const kv = new Map(), rotte = [], stato = { f: fonti(), ora: new Date('2027-01-01T10:00:00Z'), uscite: [], esito: { codice: 200, corpo: { ok: true } }, ai: 'Testo', speso: 0, chiamate: [] };
  const sb = () => ({ from: () => ({ select: () => ({ eq: (_c, k) => ({ maybeSingle: async () => ({ data: kv.has(k) ? { value: JSON.parse(JSON.stringify(kv.get(k))) } : null, error: stato.rotto ? { message: 'giu' } : null }) }) }), upsert: async r => { kv.set(r.key, JSON.parse(JSON.stringify(r.value))); return { error: null }; } }) });
  const app = {}; ['get', 'post', 'put'].forEach(m => { app[m] = (p, ...g) => rotte.push({ m, p, g }); });
  const admin = (req, res, next) => next();
  S.registra(app, { requireAdmin: admin, sb, fonti: async () => JSON.parse(JSON.stringify(stato.f)), callClaude: async (...a) => { stato.chiamate.push(a); return { text: stato.ai }; }, spesaSocial: async () => stato.speso,
    pubblicaIg: async (b, o) => { stato.uscite.push([b, o]); return stato.esito; }, permessi: F.creaPermessi(sb), ora: () => stato.ora });
  assert.ok(rotte.every(r => r.g[0] === admin), 'tutte le rotte solo per amministratori');
  const chiama = async (m, url, body = {}) => {
    const r = rotte.find(x => x.m === m && new RegExp('^' + x.p.replace(/:id/, '([^/]+)') + '$').test('/api/admin/redazione/social' + url)), id = (url.match(/^\/([^/]+)/) || [])[1];
    return new Promise(ok => { const res = { c: 200, status(c) { this.c = c; return this; }, json(b) { ok({ codice: this.c, corpo: b }); } }; r.g[r.g.length - 1]({ params: { id }, body, user: { id: 1 } }, res); });
  };
  return { stato, chiama, kv };
}
const W = '/WEEKEND_2026-12-27';
const presa = async b => (await b.chiama('get', '')).corpo.proposte.find(p => p.id === W.slice(1));
const approva = async b => b.chiama('put', W, { stato: 'approvata', firma: (await presa(b)).firma });

test('si pubblica solo cio che e approvato, una volta sola e con il testo approvato', async () => {
  const b = banco(), r = await b.chiama('post', '/prepara'); assert.strictEqual(r.corpo.nuove, 3); assert.strictEqual((await b.chiama('post', '/prepara')).corpo.nuove, 0);
  const p = await presa(b); assert.strictEqual((await b.chiama('post', W + '/pubblica', { firma: p.firma })).codice, 409); assert.strictEqual(b.stato.uscite.length, 0);
  assert.strictEqual((await approva(b)).corpo.proposta.stato, 'approvata');
  const due = await Promise.all([1, 2].map(() => b.chiama('post', W + '/pubblica', { firma: p.firma, images: ['x'] })));
  assert.deepStrictEqual(due.map(x => x.codice).sort(), [200, 409]); assert.strictEqual(b.stato.uscite.length, 1);
  const [u, o] = b.stato.uscite[0]; assert.strictEqual(u.caption, p.testo); assert.deepStrictEqual([u.gara_id, u.kind, u.foto, o.testoFinale], [W.slice(1), 'feed', [], true]);
  assert.strictEqual((await presa(b)).stato, 'pubblicata'); assert.strictEqual((await b.chiama('put', W, { testo: 'altro' })).codice, 409);
});
test('se i dati cambiano dopo l\'ok l\'approvazione decade e non esce nulla', async () => {
  const b = banco(); await b.chiama('post', '/prepara'); await approva(b); const p = await presa(b);
  b.stato.f.righe = b.stato.f.righe.filter(r => r.cognome !== 'ROSSI');
  const r = await b.chiama('post', W + '/pubblica', { firma: p.firma }); assert.strictEqual(r.codice, 409); assert.strictEqual(b.stato.uscite.length, 0);
  const q = await presa(b); assert.strictEqual(q.stato, 'da_approvare'); assert.strictEqual(q.dati.totale, 3); assert.match(q.nota, /cambiati/);
  assert.strictEqual((await b.chiama('put', W, { stato: 'approvata', firma: p.firma })).corpo.cambiata, true, 'non si approva una versione vecchia');
});
test('cambiare il testo toglie l\'approvazione; un testo sbagliato non si approva', async () => {
  const b = banco(); await b.chiama('post', '/prepara'); await approva(b); const p = await presa(b);
  assert.strictEqual((await b.chiama('put', W, { testo: p.testo + ' ok' })).corpo.proposta.stato, 'da_approvare');
  const r = await b.chiama('put', W, { testo: p.testo + ' 77', stato: 'approvata', firma: p.firma }); assert.strictEqual(r.codice, 422); assert.notStrictEqual((await presa(b)).stato, 'approvata');
});
test('un atleta escluso sparisce subito dalle proposte', async () => {
  const b = banco(); await b.chiama('post', '/prepara'); await approva(b); await b.chiama('put', '/esclusi', { esclusi: ['Tommaso Cafueri', 'solo'] });
  const l = (await b.chiama('get', '')).corpo; assert.deepStrictEqual(l.esclusi, ['Tommaso Cafueri']); const p = await presa(b);
  assert.ok(!JSON.stringify(p.dati).includes('Cafueri') && !p.testo.includes('Cafueri')); assert.strictEqual(p.stato, 'da_approvare'); assert.ok(l.proposte.find(x => x.tipo === 'numero').vuota);
});
test('AI: niente nomi di Allievi ed Esordienti nella richiesta, testo sbagliato rifiutato, limite di spesa', async () => {
  const b = banco(); await b.chiama('post', '/prepara'); const p = await presa(b);
  b.stato.ai = 'Domenica di gare, vince Tommaso Cafueri. Scorri le immagini.'; const r = await b.chiama('post', W + '/testo'); assert.strictEqual(r.codice, 200); assert.match(r.corpo.proposta.testo, /^Domenica[\s\S]*Dati: FCI, MTB Online/);
  const [prompt, web, uso] = b.stato.chiamate[0]; assert.ok(!/Ferro|Anna Rossi/.test(prompt)); assert.deepStrictEqual([web, uso], [false, 'social']);
  b.stato.ai = 'Ha vinto 50 volte'; assert.strictEqual((await b.chiama('post', W + '/testo')).codice, 422); assert.match((await presa(b)).testo, /^Domenica/);
  b.stato.speso = 3; assert.strictEqual((await b.chiama('post', W + '/testo')).codice, 429); assert.strictEqual(b.stato.chiamate.length, 2); assert.ok(p);
});
test('pubblicazione non riuscita: resta approvata con l\'avviso; lettura fallita non cancella le proposte', async () => {
  const b = banco(); await b.chiama('post', '/prepara'); await approva(b); b.stato.esito = { codice: 500, corpo: { error: 'Meta giu' } };
  assert.strictEqual((await b.chiama('post', W + '/pubblica', { firma: (await presa(b)).firma })).codice, 500); const p = await presa(b); assert.strictEqual(p.stato, 'approvata'); assert.match(p.nota, /Controlla su Instagram/);
  const prima = JSON.stringify(b.kv.get(S.KEY)); b.stato.rotto = true; assert.strictEqual((await b.chiama('post', '/prepara')).codice, 500); assert.strictEqual(JSON.stringify(b.kv.get(S.KEY)), prima);
});
test('server: una sola versione delle API di Meta e controllo foto prima di pubblicare', () => {
  const s = require('fs').readFileSync(require('path').join(__dirname, 'server.js'), 'utf8');
  assert.match(s, /const META_API = 'v\d+\.0'/); assert.ok(!/graph\.facebook\.com\/v\d/.test(s)); assert.match(s, /b\.foto\.filter\(x => !_fotoPermessi\.consentita/);
});
test('richieste al Caporedattore: gara, atleta, filtri, scelte e perche no', async () => {
  const b = banco(), chiedi = async (testo, richiesta) => (await b.chiama('post', '/chiedi', { testo, richiesta })).corpo, di = r => r.proposte.find(p => p.id === r.id);
  let r = await chiedi('Vorrei un post su Cafueri'); assert.strictEqual(di(r).dati.nome, 'Tommaso Cafueri'); assert.strictEqual(di(r).dati.numero, 2, 'le vittorie si contano anche se chiesto per nome'); assert.strictEqual(di(r).stato, 'da_approvare');
  assert.strictEqual((await chiedi('un post su Cafueri')).nuova, false, 'la stessa richiesta non si ripete');
  r = await chiedi('la gara di San Fior'); assert.match(r.messaggio, /Quale gara/); assert.ok(r.scelte.length >= 2); r = await chiedi('', r.scelte[0].richiesta); assert.strictEqual(di(r).tipo, 'gara');
  r = await chiedi('la gara di San Fior del 27 dicembre'); const g = di(r); assert.strictEqual(g.dati.data, '2026-12-27'); assert.ok(!g.dati.arrivi.some(a => a.nome === 'Ugo Bianchi'), 'niente staffette');
  assert.ok(!g.testo.includes('Ferro')); assert.ok(g.dati.arrivi.filter(a => /^(AL|ES)/.test(a.cod)).every(a => a.team === ''));
  assert.match((await chiedi('post su Luca Ferro')).messaggio, /Allievi ed Esordienti/); assert.match((await chiedi('i vincitori degli allievi')).messaggio, /almeno 3/);
  r = await chiedi('dove si corre in Puglia'); assert.deepStrictEqual(di(r).dati.gare.map(x => x.luogo), ['Corato']); assert.strictEqual(di(r).kind, 'story');
  for (const t of ['Pogacar', 'auguri', 'la classifica degli allievi', '']) { r = await chiedi(t); assert.ok(r.messaggio && !r.id, t); }
  assert.ok(!(await chiedi('', { tipo: 'altro' })).id); assert.strictEqual(b.stato.uscite.length, 0); assert.strictEqual(b.stato.chiamate.length, 0, 'niente AI');
});
test('le proposte a richiesta restano giuste dopo un aggiornamento e non fermano quelle della settimana', async () => {
  const b = banco(), r = (await b.chiama('post', '/chiedi', { testo: 'vincitori elite uomini' })).corpo; assert.match(r.proposte[0].titolo, /Elite/);
  const l = (await b.chiama('post', '/prepara')).corpo; assert.strictEqual(l.nuove, 3); const p = l.proposte.find(x => x.id === r.id); assert.deepStrictEqual(p.dati, r.proposte[0].dati);
  const url = '/' + p.id, ok = await b.chiama('put', url, { stato: 'approvata', firma: p.firma }); assert.strictEqual(ok.corpo.proposta.stato, 'approvata');
});
test('richieste: date e categorie', () => {
  const R = require('./richieste-social'); assert.deepStrictEqual(R.categorie('ESORDIENTI SECONDO ANNO DONNE'), ['ES2_F']); assert.deepStrictEqual(R.categorie('ALLIEVE'), ['AL_F']);
  assert.deepStrictEqual(R.periodo('GARA DEL 27 DICEMBRE', '2027-01-01'), { dal: '2026-12-27', al: '2026-12-27' }); assert.deepStrictEqual(R.periodo('WEEKEND DEL 20 DICEMBRE', '2027-01-01'), { dal: '2026-12-19', al: '2026-12-20' }); assert.deepStrictEqual(R.periodo('PROSSIMO WEEKEND', '2027-01-01'), { dal: '2027-01-02', al: '2027-01-03' });
});
