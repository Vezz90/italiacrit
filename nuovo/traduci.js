/* ICS - lingua: Google Traduci (quello del sito) non vede dentro i riquadri isolati delle pagine nuove. I loro testi vengono
   copiati in un elenco che Google puo tradurre e la traduzione torna al suo posto. In italiano non fa nulla (anteprima locale). */
(function () {
  'use strict';
  let lingua = 'it';
  try { lingua = localStorage.getItem('ics-lang') || 'it'; } catch (_) { /* senza memoria si resta in italiano */ }
  window.ICSLingua = () => lingua;
  const scelta = window.setLang;
  if (typeof scelta === 'function') window.setLang = l => {
    const prima = lingua; lingua = l || 'it'; scelta(l);   // verso l'italiano il sito ricarica gia da se
    if (lingua === 'it') return;
    if (prima !== 'it' && prima !== lingua) location.reload(); else avvia();   // da una lingua all'altra si riparte dai testi italiani
  };

  const tradotte = new Map();   // testo italiano -> testo tradotto
  // parole del ciclismo che il traduttore sbaglia: restano fisse
  const fisse = { Media: 'Media', Esordienti: 'Esordienti', Allievi: 'Allievi', Allieve: 'Allieve' };
  if (lingua === 'en') Object.assign(fisse, { Strada: 'Road' });
  for (const k in fisse) tradotte.set(k, fisse[k]);
  const copie = new Map();      // testo italiano -> riga nell'elenco
  const note = new WeakMap();   // nodo -> { it, messa }
  const radici = new Set();
  let elenco = null, avviata = false, giro = 0;
  const salta = n => { const p = n.parentElement; return !p || p.closest('style,script,textarea,[translate="no"],.notranslate'); };

  // nomi di atleti e squadre: non si traducono («Gamba» non deve diventare «Leg»)
  const chiaveNome = t => String(t).toUpperCase().replace(/\s+/g, ' ').trim();
  let nomi = new Set(), cognomi = new Set(), contati = 0;
  function raccogliNomi() {
    if (typeof globalData === 'undefined' || !globalData) return;
    const atleti = Object.values(globalData.athletes || {}), squadre = Object.values(globalData.teams || {});
    if (atleti.length + squadre.length === contati) return;
    contati = atleti.length + squadre.length;
    for (const a of atleti) {
      if (!a || !a.cognome) continue;
      cognomi.add(chiaveNome(a.cognome));
      if (a.nome) { nomi.add(chiaveNome(`${a.cognome} ${a.nome}`)); nomi.add(chiaveNome(`${a.nome} ${a.cognome}`)); }
      if (a.team_attuale) nomi.add(chiaveNome(a.team_attuale));
    }
    for (const t of squadre) if (t && t.nome) nomi.add(chiaveNome(t.nome));
  }
  const unNome = t => { const k = chiaveNome(t), m = k.match(/^\p{L}\. (.+)$/u); return nomi.has(k) || !!(m && cognomi.has(m[1])); };
  // anche gli elenchi di soli nomi («Rossi Marco, Verdi Luca»)
  const soloNomi = t => !!t && t.length < 200 && t.split(/ [·|] |, /).every(x => unNome(x));
  // collegamenti a schede e squadre, e i riquadri che per mestiere contengono un nome
  const POSTI = 'a[href*="/atleta/"], a[href*="/team/"], [data-vai-a^="/atleta/"] b, .el-pc b, .el-who b, .rank-name, .comp-ac-item';
  // il contenuto del sito lo traduce Google da solo: i nomi vanno segnati prima
  function segna(dove) {
    if (!dove.querySelectorAll) return;
    raccogliNomi();
    for (const e of [dove, ...dove.querySelectorAll('a,b,strong,span,td,small,h1,h2,h3,div,li,option')]) {
      if (e.nodeType !== 1 || e.getAttribute('translate') === 'no' || e.childElementCount > 1) continue;
      if (e.childElementCount === 0 && soloNomi(e.textContent.trim())) { e.setAttribute('translate', 'no'); e.classList.add('notranslate'); }
    }
  }
  new MutationObserver(l => { for (const m of l) for (const n of m.addedNodes) if (n.nodeType === 1 && n.id !== 'ics-da-tradurre' && !n.closest('#ics-da-tradurre')) segna(n); })
    .observe(document.body, { childList: true, subtree: true });

  function applica(nodo) {
    let m = note.get(nodo);
    if (!m || nodo.nodeValue !== m.messa) { m = { it: nodo.nodeValue, messa: nodo.nodeValue }; note.set(nodo, m); }   // nuovo, o riscritto dalla pagina
    const chiave = m.it.trim();
    if (chiave.length < 2 || !/\p{L}{2}/u.test(chiave)) return;
    if (soloNomi(chiave) || (nodo.parentElement.closest(POSTI) && nodo.parentElement.matches('b,strong,.rank-name'))) return;
    const t = tradotte.get(chiave);
    if (t !== undefined) {
      const v = m.it.replace(chiave, () => t);
      if (nodo.nodeValue !== v) { m.messa = v; nodo.nodeValue = v; }
    } else if (!copie.has(chiave)) {
      const riga = document.createElement('span'); riga.textContent = chiave;
      riga.style.display = 'inline-block'; riga.style.marginRight = '2px';
      copie.set(chiave, riga); elenco.appendChild(riga);
    }
  }
  function visita(radice) {
    const w = document.createTreeWalker(radice, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) if (!salta(n)) applica(n);
  }
  function passa() {
    giro = 0;
    if (lingua === 'it') return;
    raccogliNomi();
    for (const r of radici) { if (!r.host.isConnected) radici.delete(r); else visita(r); }
  }
  const presto = () => { if (!giro) giro = setTimeout(passa, 120); };

  // Google riscrive le righe dell'elenco: la traduzione si legge da li
  function raccogli() {
    let nuove = false;
    for (const [it, riga] of copie) {
      const t = riga.textContent.trim();
      if (t && t !== it) { tradotte.set(it, t); copie.delete(it); riga.setAttribute('translate', 'no'); riga.remove(); nuove = true; }
    }
    if (nuove) presto();
  }
  const osserva = r => { new MutationObserver(presto).observe(r, { childList: true, subtree: true, characterData: true }); };
  function avvia() {
    if (!avviata) {
      avviata = true;
      elenco = document.createElement('div'); elenco.id = 'ics-da-tradurre'; elenco.setAttribute('aria-hidden', 'true');
      // dentro la finestra ma invisibile: Google traduce solo cio che si vede
      elenco.style.cssText = 'position:fixed;left:0;top:0;width:100vw;max-height:100vh;overflow:hidden;opacity:0.01;pointer-events:none;z-index:-1;font-size:2px;line-height:3px';
      document.body.appendChild(elenco);
      new MutationObserver(raccogli).observe(elenco, { childList: true, subtree: true, characterData: true });
      setInterval(() => { raccogli(); presto(); }, 900);
    }
    presto();
  }
  // le pagine nuove si presentano qui
  window.ICSTraduci = radice => { radici.add(radice); osserva(radice); if (lingua !== 'it') avvia(); };
})();
