// Elenchi iscritti / partenti che non vengono da SegreteriaGare (data/elenchi-fonti.json), ognuno con la sua fonte.
// { "<id della gara nel calendario>": { fonte: { nome, url, logo }, iscritti: [{ cat, gruppo, bib, nome, atleta_id, squadra, naz }], partenti: [...] } }
// "logo" e' facoltativo: senza, la pagina scrive il nome della fonte.
'use strict';
const TIPI = ['iscritti', 'partenti'];
const riga = (id, kind, r) => ({ gara_id: `${id}_${r.cat}`, kind, bib: r.bib, athlete_name: r.nome, athlete_id: r.atleta_id || null, team_name: r.squadra, team_id: null, nat: r.naz || 'ITA', cat_code: r.gruppo, source_event: null });

// Completa la risposta di /api/startlists/:gara_id solo dove manca l'elenco. garaId con o senza categoria.
function completaElenchi(out, dati, garaId) {
  const id = String(garaId).replace(/_(ELI|JUN|AL|ES1|ES2)_[MF]$/, ''), g = (dati || {})[id];
  if (!g) return out;
  const cat = String(garaId).slice(id.length + 1);
  for (const k of TIPI) {
    if ((out[k] || []).length) continue;
    const righe = (g[k] || []).filter(r => !cat || r.cat === cat).map(r => riga(id, k, r)).sort((a, b) => a.bib - b.bib);
    if (righe.length) { out[k] = righe; (out.fonti ||= {})[k] = g.fonte; }
  }
  return out;
}

// Le stesse gare nella scheda atleta, saltando quelle che ha gia' (righe: risposta di /api/startlists/atleta/:id)
function elenchiAtleta(righe, dati, atletaId) {
  const gia = new Set(righe.map(r => r.kind + '|' + r.gara_id)), extra = [];
  for (const [id, g] of Object.entries(dati || {})) for (const k of TIPI) for (const r of g[k] || []) {
    const gara_id = `${id}_${r.cat}`;
    if (r.atleta_id === atletaId && !gia.has(k + '|' + gara_id)) extra.push({ kind: k, gara_id, race_date: id.slice(-10), category: r.cat, team_name: r.squadra, team_id: null, source_event: null, fonte: g.fonte });
  }
  return extra.length ? [...righe, ...extra].sort((a, b) => String(b.race_date).localeCompare(String(a.race_date))) : righe;
}
module.exports = { completaElenchi, elenchiAtleta };
