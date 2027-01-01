'use strict';
// Dati della Redazione: righe di risultato uniformi, scraper + inserite a mano, senza doppioni. Si provano da sole (test-redazione-dati.js).
// Niente rete e niente database qui dentro: si provano da sole (vedi test-redazione-dati.js).

// ---------- numeri e righe di risultato ----------
const numero = v => { const n = typeof v === 'number' ? v : parseFloat(String(v == null ? '' : v).trim().replace(',', '.')); return Number.isFinite(n) ? n : 0; };
// una riga con numeri sicuri: posizione, punti e moltiplicatore sono sempre numeri (mai stringhe da concatenare), la data e sempre AAAA-MM-GG
function normalizzaRiga(r) {
  return { ...r, data: String(r.data == null ? '' : r.data).slice(0, 10), posizione: numero(r.posizione), punti_effettivi: numero(r.punti_effettivi), punti_base: numero(r.punti_base), moltiplicatore: numero(r.moltiplicatore) };
}
const compatta = s => String(s == null ? '' : s).toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z0-9]+/g, '');
// scraper + risultati inseriti a mano: la riga dello scraper vince. Stessa riga = stessa gara e stessa posizione, oppure stesso atleta nella stessa gara (stesso giorno e nome)
function uniscRisultati(scraper, manuali) {
  const out = [], primarie = new Set(), secondarie = new Set();
  const chiavi = r => [r.gara_id + '|' + r.posizione, r.atleta_id ? r.data + '|' + r.atleta_id + '|' + compatta(r.nome_gara) : null];
  const aggiungi = (r, origine) => {
    const n = normalizzaRiga(r), [p, s] = chiavi(n);
    if (primarie.has(p) || (s && secondarie.has(s))) return;
    primarie.add(p); if (s) secondarie.add(s);
    out.push(origine ? { ...n, _origine: origine } : n);
  };
  (scraper || []).forEach(r => aggiungi(r, null));
  (manuali || []).forEach(r => aggiungi(r, 'manuale'));
  return out;
}

module.exports = { numero, normalizzaRiga, uniscRisultati };
