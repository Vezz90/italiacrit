'use strict';
// Permessi degli autori per le foto sui social (Instagram). Regola: senza un permesso scritto qui, la foto NON esce.
// Il permesso per mostrarle sul sito non vale per Instagram. Archivio: kv_store 'foto_permessi_social'.
const KEY = 'foto_permessi_social';
const INIZIALI = [
  { autore: 'xpix', permesso: false, nota: 'Ha dato l\'ok per le gallerie del sito, non per Instagram' },
  { autore: 'Treviso MTB', permesso: false, nota: 'Non ha ancora risposto' },
  { autore: 'ciclismo.info', permesso: false, nota: 'Permesso non ancora ricevuto' },
];
const norm = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

// un "no" vince sempre ("Xpix (Mario Rossi)" resta vietato anche se Mario Rossi ha detto si)
function consentita(credito, elenco) {
  const c = norm(credito); if (!c) return false;
  const trovati = (elenco || []).filter(x => { const a = norm(x.autore); return a.length >= 3 && c.includes(a); });
  return trovati.length > 0 && trovati.every(x => x.permesso === true);
}
function pulisci(elenco) {
  const visti = new Set(), out = [];
  for (const x of Array.isArray(elenco) ? elenco.slice(0, 300) : []) {
    const autore = String((x && x.autore) || '').trim().slice(0, 80), k = norm(autore);
    if (k.length < 3 || visti.has(k)) continue;
    visti.add(k); out.push({ autore, permesso: x.permesso === true, nota: String(x.nota || '').trim().slice(0, 200) });
  }
  return out;
}
function creaPermessi(getSupabase) {
  const sb = () => { const s = getSupabase(); if (!s) throw new Error('database non disponibile'); return s; };
  return {
    async leggi() {
      const { data, error } = await sb().from('kv_store').select('value').eq('key', KEY).maybeSingle();
      if (error) throw new Error('lettura permessi foto: ' + error.message);
      return Array.isArray(data && data.value) ? data.value : INIZIALI.map(x => ({ ...x }));
    },
    async scrivi(elenco) {
      const v = pulisci(elenco);
      const { error } = await sb().from('kv_store').upsert({ key: KEY, value: v, updated_at: new Date().toISOString() });
      if (error) throw new Error('scrittura permessi foto: ' + error.message);
      return v;
    },
  };
}
module.exports = { consentita, pulisci, creaPermessi, INIZIALI, KEY };
