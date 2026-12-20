'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { disciplinaPcs } = require('./pcs-disciplina');
const d = (gara_name, data, extra = {}) => disciplinaPcs({ gara_name, data, country: 'it', ...extra });

test('ciclocross: classi UCI del ciclocross e campionati invernali', () => {
  assert.equal(d('National Championships Italy (NC)', '2026-01-11', { pcs_race_slug: 'nc-italy-mu' }), 'ciclocross');
  assert.equal(d('UCI World Cup Hoogerheide (CDM)', '2026-01-25', { country: 'nl' }), 'ciclocross');
  assert.equal(d('Waaslandcross (C2)', '2026-02-14', { country: 'be' }), 'ciclocross');
  assert.equal(d('UCI World Championship (WC)', '2026-01-31', { country: 'nl' }), 'ciclocross');
});
test('mountain bike', () => {
  assert.equal(d('MTB Caneva Trophy (XCO - 1)', '2026-04-25'), 'mtb');
  assert.equal(d('National Championships Italy (E-XCO - NC)', '2026-07-18'), 'mtb');
  assert.equal(d('1 - Courmayeur', '2025-07-01', { pcs_race_slug: 'courmayeur-mtb-event-xco' }), 'mtb');
});
test('strada: anche campionati estivi, gare d inverno e campionati dell emisfero sud', () => {
  assert.equal(d('National Championships Italy MU - Road Race (NC)', '2024-06-23', { pcs_race_slug: 'nc-italy-u23' }), 'strada');
  assert.equal(d('Trofeo Laigueglia (1.Pro)', '2024-02-28'), 'strada');
  assert.equal(d('Omloop Het Nieuwsblad WE (1.WWT)', '2026-02-28', { country: 'be' }), 'strada');
  assert.equal(d('National Championships Australia (NC)', '2026-01-11', { country: 'au' }), 'strada');
  assert.equal(d('European Continental Championships MU - Road Race (CC)', '2025-10-04', { country: 'fr' }), 'strada');
  assert.equal(d('Memorial Paolo Salvatico (NAT)', '2026-08-08'), 'strada');
});
