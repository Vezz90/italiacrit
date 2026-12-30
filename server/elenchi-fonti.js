// Elenchi iscritti / partenti che non vengono da SegreteriaGare (data/elenchi-fonti.json), ognuno con la sua fonte.
// { "<id della gara nel calendario>": { fonte: { nome, url, logo }, iscritti: [{ cat, gruppo, bib, nome, atleta_id, squadra, naz }], partenti: [...] } }
// "logo" e' facoltativo: senza, la pagina scrive il nome della fonte.
'use strict';
const TIPI = ['iscritti', 'partenti'];
const riga = (id, kind, r) => ({ gara_id: `${id}_${r.cat}`, kind, bib: r.bib, athlete_name: r.nome, athlete_id: r.atleta_id || null, team_name: r.squadra, team_id: null, nat: r.naz || 'ITA', cat_code: r.gruppo, source_event: null });

// Gli elenchi a mano stanno sotto nome e data della gara: quello che segue la data e' la categoria, scritta come nei risultati
// (GARA_2026-03-22_AL_F) o come nel calendario su strada (GARA_2026-03-22_DONNE_ALLIEVE).
const garaBase = id => (String(id).match(/^.+?_\d{4}-\d{2}-\d{2}(?=_|$)/) || [''])[0];
function categorieDi(coda) {   // coda dopo la data -> funzione che dice se una categoria (es. 'ES1_M') c'entra
  if (/^(ELI|JUN|AL|ES1|ES2)_[MF]$/.test(coda)) return c => c === coda;
  const fasce = [[/ESORD.*(1.*2|PRIMO.*SECONDO)|ESORDIENTI$/, /^ES/], [/ESORD.*(1|PRIMO)/, /^ES1/], [/ESORD.*(2|SECONDO)/, /^ES2/], [/ESORD/, /^ES/], [/ALLIEV/, /^AL/], [/JUNIOR/, /^JUN/], [/ELITE|UNDER|OPEN/, /^ELI/]];
  const f = fasce.find(([r]) => r.test(coda));
  if (!f) return () => true;
  const donne = /DONN|FEMM|ALLIEVE/.test(coda);
  return c => f[1].test(c) && c.endsWith(donne ? '_F' : '_M');
}

// Elenchi messi a mano dall'amministratore (kv_store, stesso formato): valgono piu' di quello che c'e' gia', per le categorie che contengono.
// Le altre categorie restano com'erano: la fonte allora porta anche il nome di quella precedente ("con").
function applicaManuali(out, dati, garaId) {
  const id = garaBase(garaId), g = (dati || {})[id];
  if (!g) return out;
  const vale = categorieDi(String(garaId).slice(id.length + 1));
  for (const k of TIPI) {
    if (!g[k] || !(g[k].righe || []).length) continue;
    const mie = g[k].righe.filter(r => vale(r.cat)).map(r => riga(id, k, r));
    if (!mie.length) continue;
    const nuove = new Set(mie.map(r => r.gara_id)), restano = (out[k] || []).filter(r => !nuove.has(r.gara_id));
    const prima = (out.fonti || {})[k];
    out[k] = [...mie, ...restano].sort((a, b) => (a.bib ?? 9999) - (b.bib ?? 9999));
    (out.fonti ||= {})[k] = { ...g[k].fonte, manuale: true, ...(restano.length ? { con: prima || 'segreteriagare' } : {}) };
  }
  return out;
}
// { gara: { iscritti: {fonte, righe}, partenti: {...} } } -> formato di elenchi-fonti.json, uno per tipo (servono alla scheda atleta)
function manualiPerAtleta(dati) {
  return TIPI.map(k => Object.fromEntries(Object.entries(dati || {}).filter(([, g]) => g && g[k]).map(([id, g]) => [id, { fonte: g[k].fonte, [k]: g[k].righe }])));
}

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
module.exports = { TIPI, garaBase, completaElenchi, elenchiAtleta, applicaManuali, manualiPerAtleta };
