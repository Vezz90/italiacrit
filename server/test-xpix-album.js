'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { albumIndietro, leggiAlbum, unisciAlbum } = require('./xpix-scraper');
const foto = () => ({
  A: { album_slug: 'a', url: 'cop', tags: { cop: 'ROSSI' } },
  A2: { album_slug: 'a', url: 'altra', photos: ['altra'] },
  B: { album_slug: 'b', photos: ['1', '2'] },
  C: { album_slug: 'c', photos: ['1'], foto_xpix: 3 },
});
const xpix = [{ slug: 'a', count: 2 }, { slug: 'b', count: 2 }, { slug: 'c', count: 3 }];
test('si rileggono solo gli album rimasti indietro', () => {
  assert.deepStrictEqual(albumIndietro(foto(), xpix).map(a => a.slug), ['a']);                                   // b e' completo, c gia' riletto
  assert.deepStrictEqual(albumIndietro(foto(), [{ slug: 'c', count: 9 }]).map(a => a.slug), ['c']);              // xpix ne ha aggiunte
  assert.strictEqual(albumIndietro({ G: { album_slug: 'g', photos: Array(500) } }, [{ slug: 'g', count: 800 }]).length, 0);
});
test("una lettura a meta' non viene salvata, un errore non ferma gli altri", async () => {
  const leggi = async a => { if (a.slug === 'rotto') throw new Error('giu'); return Array(a.slug === 'monco' ? 100 : Math.min(a.count, 500)).fill('x'); };
  const l = await leggiAlbum([{ slug: 'monco', count: 200 }, { slug: 'rotto', count: 5 }, { slug: 'grande', count: 800 }], leggi);
  assert.deepStrictEqual(l.map(x => [x.slug, x.foto.length]), [['grande', 500]]);
});
test('si completano tutte le gare dello stesso album; copertina e corridori restano e nessuno perde foto', () => {
  const prima = foto();
  const { nuove, fatte } = unisciAlbum(prima, [{ slug: 'a', count: 2, foto: ['cop', '2'] }, { slug: 'b', count: 2, foto: ['9'] }]);
  assert.strictEqual(fatte, 2);
  assert.deepStrictEqual(nuove.A, { album_slug: 'a', url: 'cop', tags: { cop: 'ROSSI' }, photos: ['cop', '2'], foto_xpix: 2 });
  assert.strictEqual(nuove.A2.url, 'altra');
  assert.deepStrictEqual(nuove.B.photos, ['1', '2']); assert.deepStrictEqual(nuove.C, prima.C);
  assert.strictEqual(prima.A.photos, undefined);
});
