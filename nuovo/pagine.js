/* ICS - elenchi e sezioni (classifiche, atleti, squadre, gare, albo d'oro, media, statistiche, comparatore) con la grafica
   della scheda atleta (anteprima locale). Testata, barra dei filtri, riquadro di ricerca e schede sono ridisegnati e
   comandano i controlli del sito; i contenuti restano i blocchi veri del sito, spostati qui e rivestiti con gli stessi stili. */
(function () {
  'use strict';
  const { e_ } = window.ICSN;
  const PAGINE = [
    [/^\/classifica(\/|$)/, 'cls-wrap', 'classifica'], [/^\/atleti(\/|$)/, 'el-wrap', 'atleti'], [/^\/team(\/(M|F)(\/.*)?)?\/?$/, 'el-wrap', 'team'],
    [/^\/gare\/?$/, 'gare-wrap', 'gare'], [/^\/albo(\/|$)/, 'al-wrap', 'albo'], [/^\/media(\/|$)/, 'media-wrap', 'media'],
    [/^\/statistiche(?!\/(stagione|(ELI|JUN|AL|ES1|ES2)_[MF]))(\/|$)/, 'am-wrap', 'statistiche'], [/^\/comparatore(\/|$)/, 'comp-wrap', 'comparatore']
  ];
  const ZONE = '.rs-head, .rs-bar, .cls-bar2, .cls-tabs, .hx-sel, .am-regrow, .am-filter';
  let ospite = null, radice = null, involucro = null, contenuto = null, quale = '', firma = '', comandi = [], zoneViste = [], digitato = null;
  const testo = n => n ? n.textContent.replace(/\s+/g, ' ').trim() : '';
  const aperta = () => { const p = location.hash.startsWith('#/') ? location.hash.slice(1) : location.pathname; return PAGINE.find(x => x[0].test(p)) || null; };

  // elenco gare: il sito ha solo la ricerca; la barra filtra per settore e categoria lo stesso elenco
  const gare = { tutte: null, viste: null, settore: '', categoria: '' };
  const NOMI_CAT = ['ES1', 'ES2', 'AL', 'JUN', 'ELI'];
  function filtraGare() {
    if (window._gareEvents !== gare.viste) gare.tutte = window._gareEvents || [];
    const resta = c => (!gare.settore || c.endsWith('_' + gare.settore)) && (!gare.categoria || c.startsWith(gare.categoria + '_'));
    gare.viste = window._gareEvents = !gare.settore && !gare.categoria ? gare.tutte
      : gare.tutte.map(e => ({ ...e, cats: Object.fromEntries(Object.entries(e.cats).filter(([c]) => resta(c))) })).filter(e => Object.keys(e.cats).length);
    const cerca = involucro.querySelector('input[type=search]');
    window.setGareSearch(cerca ? cerca.value : '');
  }
  function comandiGare() {
    if (window._gareEvents !== gare.viste && (gare.settore || gare.categoria)) filtraGare();   // il sito ha ridisegnato l'elenco
    const settore = [['', 'Tutti'], ['M', 'Uomini'], ['F', 'Donne']].map(([k, n]) => {
      const b = document.createElement('button'); b.textContent = n; b.setAttribute('aria-pressed', gare.settore === k);
      b.onclick = () => { gare.settore = k; filtraGare(); }; return b;
    });
    const menu = document.createElement('select'); menu.setAttribute('aria-label', 'Categoria');
    [['', 'Tutte le categorie'], ...NOMI_CAT.map(k => [k, ({ ES1: 'Esordienti 1° Anno', ES2: 'Esordienti 2° Anno', AL: 'Allievi', JUN: 'Juniores', ELI: 'Elite - U23' })[k]])].forEach(([k, n]) => menu.add(new Option(n, k, false, gare.categoria === k)));
    menu.onchange = () => { gare.categoria = menu.value; filtraGare(); };
    // la specialita e quella del sito: in ciclocross lo stesso elenco mostra le gare di ciclocross
    const cx = globalData.meta?.disciplina === 'ciclocross';
    const disciplina = !window.cxSetMode ? [] : [['strada', 'Strada'], ['ciclocross', 'Ciclocross']].map(([k, n]) => {
      const b = document.createElement('button'); b.textContent = n; b.setAttribute('aria-pressed', (k === 'ciclocross') === cx);
      b.onclick = () => { if ((k === 'ciclocross') !== cx) window.cxSetMode(k); }; return b;
    });
    return { disciplina, settore, categoriaMenu: menu };
  }

  // controlli della pagina del sito, divisi per dove mostrarli
  function controlli() {
    const zone = [...involucro.children].filter(n => n.matches(ZONE));
    const tutti = zone.flatMap(z => [...(z.matches('select,input,button') ? [z] : []), ...z.querySelectorAll('select,input,button')]);
    const g = { disciplina: [], settore: [], categoria: [], categoriaMenu: null, stagione: null, schede: [], altri: [] };
    for (const c of tutti) {
      const t = testo(c), azione = (c.getAttribute('onclick') || '') + (c.getAttribute('onchange') || '') + c.id;
      if (c.closest('.cx-seg')) g.disciplina.push(c);
      else if (c.closest('.cls-tabs')) g.schede.push(c);
      else if (c.tagName === 'SELECT' && /year|stagione|anno/i.test(azione + (c.getAttribute('aria-label') || ''))) g.stagione = c;
      else if (c.tagName === 'SELECT' && /cat/i.test(azione + (c.getAttribute('aria-label') || '') + testo(c.options[0]))) g.categoriaMenu = g.categoriaMenu || c;
      else if (c.tagName === 'BUTTON' && /^(Uomini|Donne)$/.test(t) || (c.tagName === 'BUTTON' && t === 'Tutti' && /gener/i.test(azione + (c.parentNode.getAttribute('aria-label') || '')))) g.settore.push(c);
      else if (c.tagName === 'BUTTON' && /^(Tutte( le categorie)?|Esord|Alliev|Junior|Elite|Donne (Esord|Alliev|Junior|Elite))/i.test(t)) g.categoria.push(c);
      else g.altri.push(c);
    }
    if (quale === 'gare') Object.assign(g, comandiGare());
    return g;
  }
  const premuto = b => b.getAttribute('aria-pressed') === 'true' || b.getAttribute('aria-selected') === 'true' || /(^|\s)(active|active-cat|on)(\s|$)/.test(b.className);

  function disegnaComandi() {
    const g = controlli();
    comandi = [];
    const n = c => comandi.push(c) - 1;
    const tasto = c => `<button class="${premuto(c) ? 'on' : ''}" data-c="${n(c)}" ${c.disabled ? 'disabled' : ''}>${e_(testo(c))}</button>`;
    const menu = (c, extra = '') => `<select data-c="${n(c)}" aria-label="${e_(c.getAttribute('aria-label') || testo(c.options[0]))}" ${extra}>${[...c.options].map((o, i) => `<option value="${e_(o.value)}" ${i === c.selectedIndex ? 'selected' : ''}>${e_(testo(o))}</option>`).join('')}</select>`;
    const gruppo = (nome, corpo, classe = '') => corpo ? `<div class="gruppo ${classe}"><b>${nome}</b>${corpo}</div>` : '';
    const categoria = g.categoria.length > 1 && !(g.stagione && g.categoriaMenu) ? `<div class="seg">${g.categoria.map(tasto).join('')}</div>` : g.categoriaMenu ? menu(g.categoriaMenu) : '';
    const attivi = [...g.disciplina, ...g.settore, ...g.categoria].filter(premuto).map(testo);
    const barra = [gruppo('Disciplina', g.disciplina.length ? `<div class="seg">${g.disciplina.map(tasto).join('')}</div>` : ''), gruppo('Settore', g.settore.length ? `<div class="seg">${g.settore.map(tasto).join('')}</div>` : ''),
      gruppo('Categoria', categoria), gruppo('Stagione', g.stagione ? menu(g.stagione) : '', 'stagione')].join('');
    const filtri = radice.getElementById('filtri');
    filtri.hidden = !barra;
    filtri.innerHTML = `<div class="wrap"><button class="riassunto" aria-expanded="${filtri.classList.contains('aperti')}"><span>${e_([...attivi, g.stagione ? testo(g.stagione.selectedOptions[0]) : ''].filter(Boolean).join(' · ') || 'Filtri')}</span> <span>▾</span></button>${barra}</div>`;
    // categoria sia a pulsanti sia a menu: il menu in piu va nel riquadro
    const destra = quale === 'classifica' ? g.altri.filter(c => c.tagName === 'BUTTON' && /Punti|Vittorie|Condividi/.test(testo(c))) : [];
    const altri = g.altri.filter(c => !destra.includes(c));
    const box = radice.getElementById('ricerca');
    if (!(radice.activeElement && box.contains(radice.activeElement))) {
      box.innerHTML = altri.map(c => c.tagName === 'SELECT' ? menu(c) : c.tagName === 'INPUT' ? `<input type="${e_(c.type)}" data-c="${n(c)}" placeholder="${e_(c.placeholder)}" value="${e_(c.value)}" aria-label="${e_(c.placeholder || 'Cerca')}" autocomplete="off">` : `<button data-c="${n(c)}" aria-pressed="${premuto(c)}" ${c.disabled ? 'disabled' : ''}>${e_(testo(c) || c.title || '•')}</button>`).join('');
      box.hidden = !altri.length;
    } else {   // si sta scrivendo: si aggiornano solo i riferimenti
      [...box.children].forEach((x, i) => { if (altri[i]) x.dataset.c = n(altri[i]); });
    }
    const barraSchede = radice.getElementById('schede');
    barraSchede.hidden = !g.schede.length;
    barraSchede.innerHTML = `<div class="tabs" role="tablist">${g.schede.map(c => `<button role="tab" aria-selected="${premuto(c)}" data-c="${n(c)}">${e_(testo(c))}</button>`).join('')}</div>${destra.length ? `<div class="ordina">${destra.map(c => `<button data-c="${n(c)}" aria-pressed="${premuto(c)}" class="${premuto(c) ? 'on' : ''}" ${c.disabled ? 'disabled' : ''}>${e_(testo(c))}</button>`).join('')}</div>` : ''}`;
    const testa = involucro.querySelector('.rs-head');
    radice.getElementById('titolo').textContent = testo(testa && testa.querySelector('h1'));
    radice.getElementById('conta').textContent = quale === 'gare' && (gare.settore || gare.categoria) ? `${(window._gareEvents || []).length} gare con risultati per il filtro scelto` : testo(testa && testa.querySelector('.rs-cnt')).replace(/^Caricamento(\.\.\.|…)$/, '');
  }

  // i contenuti del sito (tutto cio che non e un controllo) stanno in un contenitore con le stesse classi della sua pagina
  function sposta() {
    if (zoneViste.length && !zoneViste.some(z => z.parentNode === involucro)) contenuto.replaceChildren();
    zoneViste = [...involucro.children].filter(n => n.matches(ZONE));
    [...involucro.children].forEach(n => { if (!n.matches(ZONE) && n.tagName !== 'SCRIPT') contenuto.appendChild(n); });
  }
  const impronta = () => [...involucro.children].filter(n => n.matches(ZONE)).map(n => n.innerHTML.length + testo(n) + [...n.querySelectorAll('button')].map(b => premuto(b) + ':' + b.disabled).join('') + [...n.querySelectorAll('select')].map(s => s.selectedIndex + ':' + s.options.length).join('')).join('|');

  // sala dei campioni: tondo con la foto (o le iniziali) e numero dei titoli in grande, come il podio della classifica
  function campioni() {
    for (const a of contenuto.querySelectorAll('.am-champ:not([data-visto])')) {
      a.dataset.visto = '1';
      const nome = testo(a.querySelector('b')), n = a.querySelector('.am-n');
      if (n) n.dataset.unita = testo(n) === '1' ? 'titolo' : 'titoli';
      const viso = document.createElement('span'); viso.className = 'viso'; viso.setAttribute('translate', 'no');
      viso.textContent = nome.split(' ').slice(0, 2).map(w => w[0] || '').join('');
      a.prepend(viso);
      const id = decodeURIComponent((a.getAttribute('href') || '').split('/atleta/')[1] || '');
      if (id && window.getEntityOverrides) Promise.resolve(window.getEntityOverrides('atleta', id)).then(o => {
        if (!o?.photo_url) return;
        const i = new Image(); i.alt = ''; i.src = mediaUrl(o.photo_url); i.onload = () => viso.replaceChildren(i);
      }).catch(() => { /* restano le iniziali */ });
    }
  }

  function aggiorna(forza) {
    sposta();
    if (quale === 'statistiche') campioni();
    const ora = impronta();
    if (quale === 'classifica') setTimeout(() => { if (radice && quale === 'classifica') window.ICSClassifica?.disegna(radice, contenuto); }, 0);
    if (!forza && ora === firma && !(quale === 'gare' && gare.viste && window._gareEvents !== gare.viste)) return;
    firma = ora;
    disegnaComandi();
  }

  function clic(ev) {
    if (window.ICSN.clic(ev, radice)) return;
    const riga = ev.target.closest ? ev.target.closest('tr[data-vai]') : null;
    if (riga && riga.dataset.vai && !ev.target.closest('a,button')) { window.navTo(riga.dataset.vai.replace(/^#/, '')); return; }
    const b = ev.target.closest ? ev.target.closest('button[data-c]') : null;
    if (!b) return;
    const c = comandi[+b.dataset.c]; if (!c) return;
    c.click();
    setTimeout(() => controlla(true), 80);
  }
  function scrivi(ev) {
    const x = ev.target, c = x.dataset && comandi[+x.dataset.c];
    if (!c || (ev.type === 'input') !== (x.tagName === 'INPUT')) return;
    c.value = x.value;
    if (x.tagName === 'INPUT') digitato = { pagina: quale, nome: x.getAttribute('aria-label'), pos: x.selectionStart, quando: Date.now() };
    c.dispatchEvent(new Event(ev.type, { bubbles: true }));
    const forza = quale === 'gare' && x.tagName === 'SELECT';   // il filtro delle gare non sta nei controlli del sito
    setTimeout(() => controlla(forza), 120);
  }

  function chiudi() {
    window.ICSClassifica?.azzera();
    if (ospite) ospite.remove();
    ospite = radice = involucro = contenuto = null; quale = ''; firma = ''; comandi = []; zoneViste = [];
    if (gare.viste && window._gareEvents === gare.viste) window._gareEvents = gare.tutte;
    Object.assign(gare, { tutte: null, viste: null, settore: '', categoria: '' });
    document.documentElement.classList.remove('n-pagina-generica');
  }
  // si stava scrivendo: il cursore torna nel campo appena questo e di nuovo visibile
  function ridaiFuoco(tentativi = 30) {
    if (!radice || !digitato || digitato.pagina !== quale || Date.now() - digitato.quando > 3000) return;
    const i = radice.querySelector(`input[aria-label="${CSS.escape(digitato.nome)}"]`);
    if (!i || radice.activeElement === i) return;
    i.focus({ preventScroll: true });
    if (radice.activeElement === i) i.setSelectionRange?.(digitato.pos, digitato.pos);
    else if (tentativi) setTimeout(() => ridaiFuoco(tentativi - 1), 30);
  }

  function controlla(forza) {
    const p = aperta();
    if (!p) return chiudi();
    if (typeof globalData === 'undefined' || !globalData) return;
    const w = document.querySelector('main > .' + p[1]) || document.querySelector('main .' + p[1]);
    if (ospite && p[2] === quale && !ospite.isConnected && w && w.querySelector('.rs-head')) {
      // il sito ha ridisegnato la stessa pagina: si riaggancia quella nuova, senza rifarla da capo
      involucro = w; zoneViste = []; contenuto.replaceChildren(); contenuto.className = w.className + ' n-contenuto';
      w.closest('main').after(ospite);
      aggiorna(true);
      ridaiFuoco();
      return;
    }
    // altra pagina, oppure quella attesa non c'e ancora: intanto resta visibile quella del sito
    if (ospite && (!ospite.isConnected || p[2] !== quale || (w && w !== involucro))) chiudi();
    if (!ospite) {
      if (!w || !w.querySelector('.rs-head')) return;
      involucro = w; quale = p[2];
      ({ ospite, radice } = window.ICSN.crea('n-generica-pagina', ['/nuovo/calendario-pagina.css', '/nuovo/pagine.css'], 'Carico la pagina…'));
      w.closest('main').after(ospite);
      contenuto = document.createElement('div'); contenuto.className = w.className + ' n-contenuto'; contenuto.setAttribute('slot', 'contenuto'); contenuto.dataset.pagina = quale;
      ospite.appendChild(contenuto);
      radice.getElementById('corpo').innerHTML = `${window.ICSN.testata(quale)}<div class="filtri" id="filtri"></div><main class="wrap">${quale === 'classifica' ? '<div id="apertura"></div>' : ''}<div class="titolo-pagina" ${quale === 'classifica' ? 'hidden' : ''}><h1><b id="titolo"></b></h1><span class="nota" id="conta"></span></div>${quale === 'classifica' ? '<div class="barra" id="schede"></div><section class="card cerca-gare" id="ricerca"></section><div id="vista"></div>' : '<section class="card cerca-gare" id="ricerca"></section><div class="barra" id="schede"></div>'}<div class="contenuto"><slot name="contenuto"></slot></div></main>`;
      radice.addEventListener('click', clic);
      radice.addEventListener('change', scrivi); radice.addEventListener('input', scrivi);
      document.documentElement.classList.add('n-pagina-generica');
      window.scrollTo(0, 0);
      aggiorna(true);
      ridaiFuoco();
      document.title = testo(w.querySelector('.rs-head h1') || contenuto) .slice(0, 60) + ' · ICS';
    } else aggiorna(forza);
  }
  new MutationObserver(() => controlla()).observe(document.getElementById('app'), { childList: true });
  addEventListener('popstate', () => controlla()); addEventListener('hashchange', () => controlla());
  setInterval(controlla, 500);
  controlla();
})();
