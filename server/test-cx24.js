// Lettura della scheda corridore di cyclocross24 (pagina di prova inventata, con la stessa struttura)
const test = require('node:test');
const assert = require('node:assert');
const { leggiCx24 } = require('./cx24');

const riga = (data, gara, paese, cat, classe, pos, id) => `<tr class='row rider_result_row'><td class='rider_result_date'>${data}</td><td class='rider_result_race'><div class='rider_result_land'><img class='flag' title='${paese}' src='/x.png'></div><a class='d-inline race-name' href='/it/race/${id}/'>${gara}</a></td><td class='rider_result_cat'>${cat}</td><td class='rider_result_class'>${classe}</td><td class='rider_result_position'>${pos}</td></tr>`;
const PAGINA = `<html><head><link rel='canonical' href='https://cyclocross24.com/it/rider/mario-rossi/'>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"ProfilePage","mainEntity":{"@type":"Person","name":"Mario Rossi","familyName":"Rossi","givenName":"Mario","birthDate":"2005-03-09","nationality":{"@type":"Country","name":"Italia"},"sameAs":["https://instagram.com/mario.rossi/","https://strava.com/athletes/123"],"image":{"url":"https://cyclocross24.com/images/rider/mario-rossi.png"}}}</script></head><body>
<div class='col-12 social_svg'><a href='https://facebook.com/mario.rossi.1'>f</a></div>
<table class='riderinfo-table'><tr><th>Categoria:</th> <td>Uomini U23</td></tr><tr><th>UCI Ranking:</th> <td><a href='/it/uciranking/2026-2027/MU/'><span>88</span></a></td></tr></table>
<div class='trophy-cabinet'><a class='no-deco' title='1° CN Brugherio 2026, U23' href='/it/race/1/'>x</a><a title='3° CN Roma 2023, U19' href='/it/race/2/'>x</a></div>
<a class='year season-results' data-tg='2026-2027' href='#'>26-27<div class='catyear'>U23</div></a><a class='year season-results' data-tg='2025-2026' href='#'>25-26<div class='catyear'>U23</div></a>
<div class='results-block d-block' id='dr2026-2027'><table><tbody>${riga('01-11-2026', 'Trofeo Citta&#039; Di Firenze', 'Italia', 'U23', 'C2', '4', 18449)}${riga('18-10-2026', 'Radcross Illnau', 'Svizzera', 'Elite', 'C2', 'DNF', 18333)}</tbody></table></div>
<div class='results-block d-none' id='dr2025-2026'><table><tbody>${riga('11-01-2026', 'Campionato Italiano Brugherio', 'Italia', 'U23', 'CN', '1', 18024)}</tbody></table></div>
<div class='results-block d-none' id='kr2025-2026'><table><tbody>${riga('2025 - 2026', 'Swiss Cyclocross Cup', 'Svizzera', 'U23', 'SCC', '12', 0)}</tbody></table></div>
<img src='/images/rider/mario-rossi.png'></body></html>`;

test('cyclocross24: dati del corridore, risultati, classifiche e medaglie', () => {
  const r = leggiCx24(PAGINA);
  assert.strictEqual(r.slug, 'mario-rossi');
  assert.deepStrictEqual([r.nome, r.cognome, r.nascita, r.nazionalita, r.categoria], ['Mario', 'Rossi', '2005-03-09', 'Italia', 'Uomini U23']);
  assert.deepStrictEqual(r.uci, { pos: 88, stagione: '2026-2027' });
  assert.deepStrictEqual(r.social, { instagram: 'https://instagram.com/mario.rossi', strava: 'https://strava.com/athletes/123', facebook: 'https://facebook.com/mario.rossi.1' });
  assert.deepStrictEqual(r.stagioni.map(s => [s.stagione, s.categoria, s.gare.length]), [['2026-2027', 'U23', 2], ['2025-2026', 'U23', 1]]);
  assert.deepStrictEqual(r.stagioni[0].gare[0], { data: '2026-11-01', gara: "Trofeo Citta' Di Firenze", paese: 'Italia', cat: 'U23', classe: 'C2', pos: 4, id: '18449' });
  assert.strictEqual(r.stagioni[0].gare[1].pos, 'DNF');
  assert.deepStrictEqual(r.classifiche, [{ stagione: '2025-2026', nome: 'Swiss Cyclocross Cup', paese: 'Svizzera', cat: 'U23', classe: 'SCC', pos: 12 }]);
  assert.deepStrictEqual(r.medaglie, [{ pos: 1, tipo: 'CN', luogo: 'Brugherio', anno: 2026, cat: 'U23' }, { pos: 3, tipo: 'CN', luogo: 'Roma', anno: 2023, cat: 'U19' }]);
  assert.ok(!JSON.stringify(r).includes('images/rider'), 'nessuna immagine nei dati');
});

test('cyclocross24: una pagina diversa viene rifiutata', () => {
  assert.throws(() => leggiCx24('<html><link rel="canonical" href="https://example.com/"></html>'), /cyclocross24/);
  assert.throws(() => leggiCx24("<link rel='canonical' href='https://cyclocross24.com/it/rider/x/'>"), /non trovo/);
});
