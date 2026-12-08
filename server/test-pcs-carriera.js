'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), vm = require('vm');
const { leggiCarriera, anniDaChiedere, anniSaltati } = require('./pcs-carriera');

// Pagina finta: solo cio' che leggiCarriera usa.
function pagina(squadre, menu) {
  const link = squadre.map(s => ({
    getAttribute: () => s.href, textContent: s.nome,
    parentElement: { classList: { contains: c => c === 'name' }, textContent: `${s.nome} (${s.livello})` },
    closest: () => ({ querySelector: () => (s.anno == null ? null : { textContent: s.anno }) }),
  }));
  const anni = menu.map(([testo, a, b]) => ({ textContent: testo, getAttribute: () => `?x=1&id=1&date1=${a}-01-01&date2=${b}-12-31&sportid=1` }));
  return { querySelectorAll: q => (q === 'a[href]' ? link : anni) };
}
// Si esegue il testo della funzione da solo, come fa page.evaluate.
const leggi = document => JSON.parse(JSON.stringify(vm.runInNewContext(`(${leggiCarriera})()`, { document })));

test('anno della squadra: quello scritto, anche se l\'indirizzo ha una cifra in piu\' (Barla, Milram 2008-2009)', () => {
  const c = leggi(pagina([
    { href: 'team/team-nippo-2010', nome: 'Team Nippo', livello: 'CT', anno: '2010' },
    { href: 'team/milram-20092', nome: 'Milram', livello: 'WT', anno: '2009' },
    { href: '/team/milram-20082', nome: 'Milram', livello: 'PT', anno: null },
    { href: 'team/senza-anno', nome: 'X', livello: 'CT', anno: null },
  ], [['2010', 2010, 2010], ['2006', 2006, 2006], ['tutto', 2004, 2012]]));
  assert.deepStrictEqual(c.squadre.map(s => [s.season, s.slug, s.tier]), [[2010, 'team/team-nippo-2010', 'CT'], [2009, 'team/milram-20092', 'WT'], [2008, 'team/milram-20082', 'PT']]);
  assert.deepStrictEqual(c.stagioni, [2006, 2010]);
  assert.deepStrictEqual(anniDaChiedere(c, 2009, y => y === 2008), [2006, 2009]);
});

test('anni saltati: solo quelli vuoti in mezzo alla carriera', () => {
  assert.deepStrictEqual(anniSaltati([2007, 2010, 2011], new Set([2012])), [2008, 2009]);
  assert.deepStrictEqual(anniSaltati([2007], new Set([2008])), []);
  assert.deepStrictEqual(anniSaltati([], new Set()), []);
});

test('gli scraper usano tutti la lettura comune', () => {
  for (const f of ['pcs-athlete-import.js', 'pcs-athlete-import-storico.js', 'pcs-storico-fill-gaps.js']) {
    const testo = fs.readFileSync(path.join(__dirname, f), 'utf8');
    assert.match(testo, /evaluate\(leggiCarriera\)/, f);
    assert.match(testo, /^const \{ leggiCarriera.*require\('\.\/pcs-carriera'\)/m, f + ': require in cima al file, fuori dalle funzioni');
  }
});

test('"General classification" scritto da solo e\' una classifica, non il nome di una gara', () => {
  for (const f of ['pcs-athlete-import.js', 'pcs-athlete-import-storico.js', 'pcs-storico-fill-gaps.js']) {
    const m = fs.readFileSync(path.join(__dirname, f), 'utf8').match(/isClassificationRow = .*\|\| (\/.*?\/i)\.test\(rawRaceText\)/);
    assert.ok(m, f);
    const re = vm.runInNewContext(m[1]);
    for (const si of ['General classification', 'Youth classification']) assert.ok(re.test(si), si);
    for (const no of ['Tour de Romandie (2.PT)', 'Volta NXT Classic (1.1)', 'Eneco Tour (2.UWT)']) assert.ok(!re.test(no), no);
  }
});
