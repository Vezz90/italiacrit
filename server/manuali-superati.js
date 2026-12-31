'use strict';
// Ordine d'arrivo inserito a mano, poi corretto e reinserito: le righe vecchie restano nel database (altra posizione o altra
// categoria) e il corridore compariva due volte nella stessa gara, per esempio primo tra gli Esordienti 1° anno e tra i 2° anno.
// Per ogni corridore e gara vale l'ultima riga inserita. Escluse le prove a squadre, dove le posizioni si ripetono.
// Uguale a senza_righe_superate in scraper/fci_complete_scraper.py (classifiche): cambiarle insieme.
function chiave(r) {
  const gara = String(r.gara_id || '');
  if (!r.atleta_id || r.id == null || gara.includes('SQUADRE')) return '';
  return gara.replace(/_(ELI|JUN|AL|ES1|ES2)_[MF]$/, '') + '|' + r.atleta_id;
}
function senzaSuperate(righe) {
  if (!Array.isArray(righe)) return righe;
  const ultima = new Map();
  for (const r of righe) { const k = chiave(r); if (k && Number(r.id) > (ultima.get(k) || 0)) ultima.set(k, Number(r.id)); }
  return righe.filter(r => { const k = chiave(r); return !k || Number(r.id) === ultima.get(k); });
}
module.exports = { senzaSuperate };
