// ── Dati del ciclocross sempre aggiornati anche su Render ──
// (27/12/2026) I dati nuovi del ciclocross li salva un workflow di GitHub, che non fa ripartire Render: la copia di Render
// restava quella dell'ultima pubblicazione e chi aveva il dominio lento (il sito allora legge i dati da qui) non vedeva i
// risultati nuovi. Qui il server confronta data/ciclocross/index.json con quello del dominio e, se il dominio e piu avanti,
// scarica i file della stagione in corso al posto dei suoi. Nessun riavvio. Mai indietro, mai file rotti.
// Le stagioni passate (28/12/2026) si riscaricano solo quando cambia "passate" in index.json: lo scrive cx_import.py quando le tocca.
const fs = require('fs');
const path = require('path');

const FILE = ['calendar.json', 'results.json', 'athletes.json', 'dettagli.json', 'partenti.json', 'review.json'];
const OBBLIGATORI = new Set(['calendar.json', 'results.json', 'athletes.json']);
const RICONTROLLO = 11 * 60e3;   // la copia intermedia di GitHub Pages puo restare vecchia fino a 10 minuti: si riscarica una volta

function creaCxDati({ dir, sito, fetchFn = fetch, dopo = () => {}, ora = () => Date.now() }) {
  let inCorso = null, ricontrolla = 0, passateDaRivedere = false;
  const leggiIndice = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')); } catch { return null; } };
  const scarica = async (nome, v) => {
    const r = await fetchFn(`${sito}/data/ciclocross/${nome}?v=${encodeURIComponent(v)}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(45e3) });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`${nome}: HTTP ${r.status}`);
    const testo = await r.text();
    return { testo, dati: JSON.parse(testo) };   // una pagina di errore non e JSON: si ferma qui
  };
  const scrivi = (nome, testo) => {
    const f = path.join(dir, nome);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f + '.nuovo', testo);
    fs.renameSync(f + '.nuovo', f);   // chi sta leggendo vede il file vecchio o quello nuovo, mai uno a meta
  };
  async function giro() {
    const qui = leggiIndice();
    const la = await scarica('index.json', Math.floor(ora() / 60e3));
    if (!la || !/^\d{4}-\d{2}$/.test(la.dati.current || '') || !la.dati.updated) return false;
    const avanti = !qui || String(la.dati.updated) > String(qui.updated || '');
    const secondo = !avanti && ricontrolla && ora() >= ricontrolla && la.dati.updated === qui.updated;
    if (!avanti && !secondo) return false;
    const nuovi = [], dafare = [la.dati.current];
    if (la.dati.passate && (secondo ? passateDaRivedere : la.dati.passate !== (qui && qui.passate))) {
      dafare.push(...(la.dati.seasons || []).filter(s => /^\d{4}-\d{2}$/.test(s) && s !== la.dati.current));
    }
    for (const k of dafare) for (const f of FILE) {   // uno alla volta, per non occupare memoria
      const x = await scarica(`${k}/${f}`, `${la.dati.updated}${secondo ? '-2' : ''}`);
      if (!x) { if (OBBLIGATORI.has(f)) throw new Error(`${k}/${f} manca`); continue; }
      if (OBBLIGATORI.has(f) && (!x.dati || typeof x.dati !== 'object')) throw new Error(`${k}/${f} non valido`);
      nuovi.push([`${k}/${f}`, x.testo]);
    }
    nuovi.push(['index.json', la.testo]);   // per ultimo: se qualcosa va storto si riprova al giro dopo
    for (const [nome, testo] of nuovi) scrivi(nome, testo);
    passateDaRivedere = !secondo && dafare.length > 1;
    ricontrolla = secondo ? 0 : ora() + RICONTROLLO;
    dopo(nuovi.map(([n]) => `ciclocross/${n}`));
    return true;
  }
  // un giro alla volta: chi arriva mentre e in corso aspetta quello
  return { aggiorna: () => inCorso || (inCorso = giro().finally(() => { inCorso = null; })) };
}
module.exports = { creaCxDati };
