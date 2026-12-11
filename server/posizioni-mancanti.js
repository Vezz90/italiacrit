// Posti vuoti negli ordini d'arrivo (es. c'e' il 5° e il 7° ma non il 6°): elenco per il pannello admin, strada e ciclocross.
'use strict';
const { calendarId } = require('./cx');

const intervallo = (max, presenti) => { const v = []; for (let p = 1; p <= max; p++) if (!presenti.has(p)) v.push(p); return v; };

// Ciclocross: un gruppo e' una classifica (gara + categoria + gruppo FCI). Un posto non manca se lo occupa un altro gruppo della
// stessa gara che fa classifica unica con questo (nessun posto in comune: 1° e 2° anno insieme, uomini e donne partiti insieme).
function mancantiCx(cal, res) {
  const gare = new Map((cal || []).map(g => [g.fci_id, g])), gruppi = new Map();
  for (const r of res || []) {
    const pos = parseInt(r.pos, 10);
    if (r.staffetta || !(pos >= 1)) continue;
    const k = [r.gara, r.cat, r.gruppo || ''].join('|');
    if (!gruppi.has(k)) gruppi.set(k, { gara: r.gara, cat: r.cat, gruppo: r.gruppo || '', posti: new Map() });
    const g = gruppi.get(k); g.posti.set(pos, (g.posti.get(pos) || 0) + 1);
  }
  const perGara = new Map();
  for (const g of gruppi.values()) { if (!perGara.has(g.gara)) perGara.set(g.gara, []); perGara.get(g.gara).push(g); }
  const out = new Map();
  for (const [id, lista] of perGara) {
    const gara = gare.get(id);
    if (!gara || !gara.data) continue;
    for (const g of lista) {
      let vuoti = intervallo(Math.max(...g.posti.keys()), g.posti);
      if (!vuoti.length) continue;
      for (const a of lista) {
        if (a === g || (a.posti.has(1) && a.posti.size < 3) || [...a.posti.keys()].some(p => g.posti.has(p))) continue;
        vuoti = vuoti.filter(p => !a.posti.has(p));
      }
      if (!vuoti.length) continue;
      const gara_id = `${calendarId(gara)}_${g.cat}`, piu = lista.filter(x => x.cat === g.cat).length > 1;
      const chiave = `cx|${id}|${g.cat}|${g.gruppo}`;
      // due corridori allo stesso posto e subito dopo un vuoto: di solito nel ciclocross e' un errore della fonte, non un pari merito
      const doppi = vuoti.filter(p => (g.posti.get(p - 1) || 0) > 1).map(p => p - 1);
      out.set(chiave, { chiave, disciplina: 'ciclocross', gara_id, nome: gara.nome, data: gara.data, cat: g.cat, gruppo: piu ? g.gruppo : '',
        mancanti: vuoti, doppi, ultimo: Math.max(...g.posti.keys()), a_mano: !piu && !/^ES/.test(g.cat) });
    }
  }
  return [...out.values()];
}

// Strada: i vuoti li trova lo scraper leggendo le posizioni della FCI (data/posizioni_mancanti.json); qui si tolgono quelli gia' riempiti a mano
function mancantiStrada(file, manuali) {
  const messi = new Map();
  for (const m of manuali || []) { if (!messi.has(m.gara_id)) messi.set(m.gara_id, new Set()); messi.get(m.gara_id).add(Number(m.posizione)); }
  return (Array.isArray(file) ? file : []).map(x => ({ ...x, chiave: `strada|${x.gara_id}`, disciplina: 'strada', doppi: [], a_mano: false,
    mancanti: (x.mancanti || []).filter(p => !(messi.get(x.gara_id) || new Set()).has(p)) })).filter(x => x.mancanti.length);
}

// "Non manca nessuno": vale solo per i posti visti in quel momento, se ne compaiono altri la gara torna in elenco
const firma = (x) => x.mancanti.join(',');
function dividi(lista, viste) {
  const v = viste || {}, ord = (a, b) => String(b.data).localeCompare(String(a.data)) || a.chiave.localeCompare(b.chiave);
  const vista = (x) => { const s = new Set(String(v[x.chiave] || '').split(',')); return x.mancanti.every(p => s.has(String(p))); };
  return { aperte: lista.filter(x => !vista(x)).sort(ord), viste: lista.filter(vista).sort(ord) };
}

module.exports = { mancantiCx, mancantiStrada, dividi, firma };
