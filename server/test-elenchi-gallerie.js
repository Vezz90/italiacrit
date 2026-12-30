const test = require('node:test');
const assert = require('node:assert');
const { analizza, controllaElenco, indirizzo } = require('./elenchi-lettura');
const { garaBase, applicaManuali, manualiPerAtleta, elenchiAtleta } = require('./elenchi-fonti');
const { leggiPagina, nuovaGalleria, creaAnteprime } = require('./gallerie');

test('lettura: categorie, doppioni, Master scartati, fine', () => {
  const r = analizza('```\n#AL_M\n1|ROSSI MARIO|G.S. PROVA|ITA|AL2\n1|Rossi  Mario|G.S. PROVA|ITA|AL2\n|BIANCHI LUCA||\n#M1_M\n5|VECCHI UGO|X|ITA|M1\n#ES_F\n7|VERDI ANNA|VENETO|SLO|ED\n!MASTER 2\n#FINE');
  assert.deepStrictEqual(r.categorie.map(c => [c.codice, c.righe.length]), [['AL_M', 2], ['ES_F', 1]]);
  assert.deepStrictEqual(r.categorie[0].righe[1], { bib: null, nome: 'BIANCHI LUCA', squadra: '', naz: '', gruppo: '' });
  assert.deepStrictEqual(r.scartate, ['M1_M', 'MASTER 2']);
  assert.strictEqual(r.completo, true);
  assert.strictEqual(analizza('#AL_M\n1|ROSSI MARIO|X').completo, false);
});
test('salvataggio: fonte obbligatoria, categorie decise, niente campi in piu', () => {
  const riga = { cat: 'AL_M', bib: 3, nome: 'rossi mario', atleta_id: 'ROSSI_MARIO', squadra: 'x', naz: 'ITA', licenza: 'A1' };
  assert.throws(() => controllaElenco({ righe: [riga] }), /fonte/);
  assert.throws(() => controllaElenco({ fonte: { nome: 'A', url: 'javascript:alert(1)' }, righe: [riga] }), /link/);
  assert.throws(() => controllaElenco({ fonte: { nome: 'A' }, righe: [{ ...riga, cat: 'ES_M' }] }), /categoria/);
  assert.throws(() => controllaElenco({ fonte: { nome: 'A' }, righe: [] }), /vuoto/);
  assert.deepStrictEqual(controllaElenco({ fonte: { nome: 'A', url: 'www.sito.it/x' }, righe: [riga] }), { fonte: { nome: 'A', url: 'https://www.sito.it/x' }, righe: [{ cat: 'AL_M', gruppo: '', bib: 3, nome: 'ROSSI MARIO', atleta_id: 'ROSSI_MARIO', squadra: 'X' }] });
});
test('indirizzi: solo https, niente credenziali', () => {
  assert.strictEqual(indirizzo('http://a.it/b'), 'https://a.it/b');
  for (const u of ['', 'ftp://a.it', 'https://u:p@a.it', 'data:text/html,x', 'https://localhost']) assert.strictEqual(indirizzo(u), '');
});
const R = (cat, bib, nome) => ({ cat, bib, nome, atleta_id: nome.replace(' ', '_'), squadra: 'S' });
const DATI = { 'GARA_2026-03-22': { iscritti: { fonte: { nome: 'Club' }, righe: [R('AL_F', 2, 'A A'), R('AL_M', 1, 'B B'), R('ES1_M', 9, 'C C'), R('ES2_M', 8, 'D D')] } } };
test('elenco a mano: gara, categoria dei risultati e del calendario', () => {
  const nomi = id => applicaManuali({ iscritti: [], partenti: [] }, DATI, id).iscritti.map(r => r.athlete_name).join();
  assert.strictEqual(garaBase('GARA_2026-03-22_DONNE_ALLIEVE'), 'GARA_2026-03-22');
  assert.strictEqual(garaBase('GARA'), '');
  assert.strictEqual(nomi('GARA_2026-03-22'), 'B B,A A,D D,C C');
  assert.strictEqual(nomi('GARA_2026-03-22_AL_M'), 'B B');
  assert.strictEqual(nomi('GARA_2026-03-22_DONNE_ALLIEVE'), 'A A');
  assert.strictEqual(nomi('GARA_2026-03-22_ALLIEVI'), 'B B');
  assert.strictEqual(nomi('GARA_2026-03-22_ESORDIENTI_1_ANNO'), 'C C');
  assert.strictEqual(nomi('GARA_2026-03-22_ESORDIENTI_2_ANNO'), 'D D');
  assert.strictEqual(nomi('GARA_2026-03-22_ESORDIENTI_1_2_ANNO'), 'D D,C C');
  assert.strictEqual(nomi('ALTRA_2026-03-22'), '');
});
test('elenco a mano sopra uno gia presente: cambia solo le sue categorie e tiene le due fonti', () => {
  const prima = { iscritti: [{ gara_id: 'GARA_2026-03-22_AL_M', bib: 1, athlete_name: 'VECCHIO' }, { gara_id: 'GARA_2026-03-22_JUN_M', bib: 5, athlete_name: 'JUNIOR' }], partenti: [] };
  const o = applicaManuali(prima, DATI, 'GARA_2026-03-22');
  assert.ok(!o.iscritti.some(r => r.athlete_name === 'VECCHIO') && o.iscritti.some(r => r.athlete_name === 'JUNIOR'));
  assert.deepStrictEqual(o.fonti.iscritti, { nome: 'Club', manuale: true, con: 'segreteriagare' });
});
test('elenco a mano nella scheda atleta', () => {
  let r = []; for (const d of manualiPerAtleta(DATI)) r = elenchiAtleta(r, d, 'A_A');
  assert.deepStrictEqual(r.map(x => [x.gara_id, x.kind, x.race_date, x.fonte.nome]), [['GARA_2026-03-22_AL_F', 'iscritti', '2026-03-22', 'Club']]);
});
test('galleria: autore e link obbligatori, titolo e immagine della pagina', () => {
  assert.throws(() => nuovaGalleria({ url: 'https://a.it' }, '1'), /foto/);
  assert.throws(() => nuovaGalleria({ url: 'x', autore: 'A' }, '1'), /link/);
  assert.throws(() => nuovaGalleria({ url: 'https://www.xpix.it/negozio/?pixy_album=x', autore: 'A' }, '1'), /xpix Auto-Sync/);
  assert.strictEqual(nuovaGalleria({ url: 'https://m.facebook.com/x', autore: 'Foto Rossi' }, '1').sito, 'Facebook');
  assert.deepStrictEqual(leggiPagina('<meta property="og:title" content="L&#039;album &amp; altro"><meta content="/f.jpg?a=1&amp;b=2" property="og:image">', 'https://a.it/p'), { titolo: "L'album & altro", immagine: 'https://a.it/f.jpg?a=1&b=2' });
  assert.strictEqual(leggiPagina('<meta property="og:image" content="javascript:1">', 'https://a.it').immagine, '');
});
test('anteprima: una sola lettura per volta, si rifa dopo un giorno, sparisce con la pagina', async () => {
  let ora = 0, letture = 0, c_e = true;
  const scarica = async u => { letture++; return u.endsWith('.jpg') ? { ok: true, dati: Buffer.from('img') } : { ok: c_e, url: u, text: '<meta property="og:image" content="https://a.it/f.jpg">' }; };
  const a = creaAnteprime({ scarica, riduci: async b => b, adesso: () => ora }), g = { url: 'https://a.it/p' };
  const [x, y] = await Promise.all([a(g), a(g)]);
  assert.ok(x.equals(y)); assert.strictEqual(letture, 2);
  c_e = false; assert.ok(await a(g));
  ora = 25 * 3600e3; assert.strictEqual(await a(g), null);
});
test('trevisomtb: dalla raccolta al primo album alla sua foto di apertura', async () => {
  const T = 'https://www.trevisomtb.it/', viste = [];
  const pagine = { 'GalleriaImmaginiRaggruppate.aspx?ID=1': '<a href="GalleriaImmagini.aspx?ID=2">', 'GalleriaImmagini.aspx?ID=2': '<span name="percorsoGalleria">flash/gallerie/x2026/A.XML</span><span name="percorsoGalleria">flash/gallerie/x2026/</span><span name="nomeFile">A_JuiceBox.XML</span>', 'flash/gallerie/x2026/A_JuiceBox.XML': '<image imageURL="immagini/03 Foto_1.jpg"' };
  const scarica = async u => { viste.push(u); const k = u.slice(T.length); return k.endsWith('.jpg') ? { ok: true, dati: Buffer.from('img') } : { ok: k in pagine, url: u, text: pagine[k] }; };
  const a = creaAnteprime({ scarica, riduci: async b => b });
  assert.ok(await a({ url: T + 'GalleriaImmaginiRaggruppate.aspx?ID=1' }));
  assert.strictEqual(viste.at(-1), T + 'flash/gallerie/x2026/immagini/03%20Foto_1.jpg');
  assert.strictEqual(await a({ url: T + 'altro.aspx' }), null);
});
