'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { albumDaCompletare, leggiAlbumMancanti, unisciAlbum } = require('./xpix-scraper');
const ORA = Date.parse('2026-12-31T12:00:00Z');
const foto = () => ({
  A: { album_slug: 'a', url: 'cop', tags: { cop: 'ROSSI' } },
  B: { album_slug: 'b', photos: ['1', '2'] },
  C: { album_slug: 'c', photos: ['1'], foto_viste: '2026-12-30T12:00:00Z' },
  D: { url: 'x' },
});
test('si completano solo gli album con una foto, non ricontrollati da poco', () => {
  assert.deepStrictEqual(albumDaCompletare(foto(), ORA), [{ gara: 'A', slug: 'a' }]);
  assert.strictEqual(albumDaCompletare(foto(), ORA + 4 * 864e5).length, 2);
});
test('una lettura a meta\' non viene salvata, un errore non ferma gli altri', async () => {
  const leggi = { album: async s => { if (s === 'rotto') throw new Error('giu'); return { count: 100 }; }, foto: async () => ['1', '2'] };
  assert.deepStrictEqual(await leggiAlbumMancanti([{ gara: 'A', slug: 'a' }, { gara: 'R', slug: 'rotto' }], leggi), [{ gara: 'A', slug: 'a', foto: [] }]);
  const grande = { album: async () => ({ count: 800 }), foto: async () => Array(500).fill('x') };   // se ne leggono al massimo 500
  assert.strictEqual((await leggiAlbumMancanti([{ gara: 'G', slug: 'g' }], grande))[0].foto.length, 500);
});
test('copertina e corridori restano; le voci cambiate nel frattempo non si toccano', () => {
  const prima = foto();
  const { nuove, fatte } = unisciAlbum(prima, [{ gara: 'A', slug: 'a', foto: ['cop', '2'] }, { gara: 'B', slug: 'b', foto: ['9', '8', '7'] }, { gara: 'C', slug: 'altro', foto: ['1', '2'] }], 'ora');
  assert.strictEqual(fatte, 1);
  assert.deepStrictEqual(nuove.A, { album_slug: 'a', url: 'cop', tags: { cop: 'ROSSI' }, photos: ['cop', '2'], foto_viste: 'ora' });
  assert.deepStrictEqual(nuove.B, prima.B); assert.deepStrictEqual(nuove.C, prima.C);
  assert.strictEqual(prima.A.photos, undefined);
});
