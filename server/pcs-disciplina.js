'use strict';
// I risultati PCS di un corridore mescolano strada, ciclocross e mountain bike: la disciplina si riconosce dalla classe
// UCI scritta tra parentesi in fondo al nome della gara (es. "(C1)", "(XCO - 1)") e dal nome breve della gara.
// La carriera su strada usa solo le gare su strada.
const SUD = new Set(['au', 'nz', 'za', 'ar', 'cl', 'co', 'ec', 'uy', 'br', 'pe', 've', 'bo', 'py']);   // campionati nazionali su strada a gennaio

function disciplinaPcs(r) {
  const nome = String(r?.gara_name || '');
  const slug = String(r?.pcs_race_slug || r?.pcs_url || '').toLowerCase().replace(/^race\//, '');
  const classe = (nome.match(/\(([^()]*)\)\s*$/) || [])[1] || '';
  if (/^(E-)?XC/i.test(classe) || /(^|-)(e-)?xc[a-z]?\d*(-|$)/.test(slug)) return 'mtb';
  if (/^(CDM|C1|C2|CJ|CU|CS)$/.test(classe) || /cyclo-?cross/i.test(nome + ' ' + slug)) return 'ciclocross';
  // campionati (nazionali, continentali, mondiali) d'inverno: nel nostro emisfero sono di ciclocross
  const mese = parseInt(String(r?.data || '').slice(5, 7), 10);
  if (/^(NC|CC|WC)$/.test(classe) && [11, 12, 1, 2].includes(mese) && !/road race|itt|time trial/i.test(nome)
      && !SUD.has(String(r?.country || '').toLowerCase())) return 'ciclocross';
  return 'strada';
}
const soloStrada = rows => (rows || []).filter(r => disciplinaPcs(r) === 'strada');

module.exports = { disciplinaPcs, soloStrada };
