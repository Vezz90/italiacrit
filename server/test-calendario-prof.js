// Le gare professionistiche maschili devono comparire nei filtri del calendario come quelle femminili.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
const pezzo = (da, a) => { const i = app.indexOf(da), j = app.indexOf(a, i); assert.ok(i >= 0 && j > i, da); return app.slice(i, j + a.length); };
const { genere, fasce, inFiltro } = new Function(`
  let calQCat = '';
  ${pezzo('const _PRO_CAL_RE', ';')}
  ${pezzo('function _calDeriveGender', '\n}')}
  ${pezzo('function _calBandsOf', '\n}')}
  const filtro = g => { ${pezzo('if (!calQCat) return true;', 'return cat.includes(calQCat);')} };
  return { genere: _calDeriveGender, fasce: _calBandsOf, inFiltro: (g, c) => { calQCat = c; return filtro(g); } };`)();

const UOMINI = ['un giorno World Tour', 'a tappe World Tour', 'UCI ProSeries', 'A tappe  UCI ProSeries', 'Classe 1 pro', 'A tappe Classe 1 pro'];
const DONNE = ["Donne Elite Women's World Tour", "Donne Elite Women's World Tour a tappe", 'DONNE ELITE 1.PRO'];

test('gare prof: settore giusto e solo nella categoria Elite', () => {
  for (const [lista, g] of [[UOMINI, 'M'], [DONNE, 'F']]) for (const categoria of lista) {
    assert.equal(genere({ nome: 'STRADE BIANCHE', categoria }), g, categoria);
    assert.ok(inFiltro({ categoria }, 'elite'), categoria);
    for (const c of ['junior', 'alliev', 'esordient']) assert.ok(!inFiltro({ categoria }, c), categoria + ' ' + c);
    assert.deepEqual([...fasce(categoria)], ['ELI'], categoria);
  }
});
test('le altre categorie non cambiano', () => {
  assert.equal(genere({ nome: 'X', categoria: 'Promiscua  All - Jun' }), '');
  assert.ok(!inFiltro({ categoria: 'Juniores' }, 'elite'));
  assert.deepEqual([...fasce('Juniores a tappe')], ['JUN']);
  assert.ok(inFiltro({ categoria: 'Under 23' }, 'elite'));
});
