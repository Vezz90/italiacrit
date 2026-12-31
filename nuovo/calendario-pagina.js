/* ICS - CALENDARIO con la grafica della scheda atleta (anteprima locale).
   Filtri, abbinamento con i risultati, mappa e azioni restano quelli del sito (renderCalendario): la pagina del sito
   viene disegnata nascosta, qui si leggono le sue gare e si ridisegnano; i comandi chiamano le sue funzioni. */
(function () {
  'use strict';
  const { e_ } = window.ICSN;
  let ospite = null, radice = null, firma = '', evidenzia = '', attesa = 0, mappa = null, casaMappa = null;
  const $ = s => document.querySelector('main ' + s);
  const bello = s => String(s || '').toLowerCase().replace(/(^|[\s'’(\-./])([a-zà-ÿ])/g, (m, x, y) => x + y.toUpperCase()).replace(/\b(Di|Del|Della|Dei|Delle|E|Da|De|Al)\b/g, (m, _, i) => i ? m.toLowerCase() : m);
  const testo = n => n ? n.textContent.replace(/\s+/g, ' ').trim() : '';
  const aperta = () => /^\/calendario(\/|$)/.test(location.pathname) || /^#\/calendario/.test(location.hash);
  const fasciaDi = c => /esord/i.test(c) ? 'ES' : /alliev/i.test(c) ? 'AL' : /junior/i.test(c) ? 'JU' : /elite|under/i.test(c) ? 'EL' : '';
  const settoreDi = c => /donn|femm|alliev[e]\b/i.test(c) ? 'F' : 'M';
  // data usata dal calendario quando il giorno non e ancora deciso
  const daConfermare = titolo => /\b31 dicembre\b/i.test(titolo);

  // ---------- lettura delle gare disegnate dal sito ----------
  function podio(card, categoria) {
    const fascia = fasciaDi(categoria), settore = settoreDi(categoria);
    return [...card.querySelectorAll('ol.hx-top3')].map(ol => {
      const sopra = ol.previousElementSibling, nome = sopra && sopra.classList.contains('rs-catl') ? testo(sopra) : '';
      // solo il podio della categoria di questa gara (il sito unisce tutte quelle dello stesso evento)
      if (nome && fascia && fasciaDi(nome) !== fascia) return null;
      const righe = [...ol.querySelectorAll('li')].map(li => {
        const a = li.querySelector('a.nm'), aid = a ? decodeURIComponent((a.getAttribute('href').match(/atleta\/([^/?#]+)/) || [])[1] || '') : '';
        const g = ((globalData.athletes || {})[aid] || {}).genere;
        if (settore && g && g !== settore) return null;
        return { pos: parseInt(testo(li.querySelector('.hx-med')), 10), nome: testo(a), href: a ? a.getAttribute('href') : '', squadra: testo(li.querySelector('.g')) };
      }).filter(Boolean);
      return righe.length ? { nome, righe } : null;
    }).filter(Boolean);
  }
  function gara(card) {
    const etichette = [...card.querySelectorAll('.tags .rs-bd')].map(testo).filter(Boolean);
    const categoria = etichette[0] || '', a = card.querySelector('h3 a');
    return {
      id: card.id.replace(/^cal-/, ''), nome: testo(a), href: a ? a.getAttribute('href') : '', dove: testo(card.querySelector('.m')).replace(/^📍\s*/, ''),
      etichette, categoria, conclusa: card.classList.contains('cal-item-past'), podio: podio(card, categoria),
      azioni: [...card.querySelectorAll('.go a')].map(x => ({ testo: testo(x).replace(/^[^\p{L}]+/u, ''), href: x.getAttribute('href'), fuori: x.target === '_blank' })),
      stella: card.querySelector('.go .cal-follow-btn')
    };
  }
  function giorni() {
    const l = $('#cal-list'); if (!l) return null;
    const out = []; let concluse = null;
    for (const n of l.children) {
      if (n.matches('section')) {
        const titolo = testo(n.querySelector('.rs-dayh h2'));
        out.push({ titolo, oggi: !!n.querySelector('.cal-today-tag'), gare: [...n.querySelectorAll('.cr')].map(gara), concluse: !!concluse });
      } else if (n.matches('.rs-dayh')) concluse = testo(n.querySelector('small'));
    }
    return { out, concluse, altre: l.querySelector('.rs-more'), vuoto: !out.length };
  }

  // ---------- disegno ----------
  const classeEtichetta = t => /ITALIANO/i.test(t) ? ' ita' : /REGIONALE$|CAMP\. REG/i.test(t) && /CAMP/i.test(t) ? ' reg' : /Internazionale/i.test(t) ? ' int' : /Nazionale/i.test(t) ? ' naz' : /risultati/i.test(t) ? ' ris' : '';
  const disegnaGara = g => `<article class="gara${g.conclusa ? ' conclusa' : ''}${g.id === evidenzia ? ' evidenza' : ''}" data-gara="${e_(g.id)}">
    <div class="capo"><h3><a href="${e_(g.href)}">${e_(bello(g.nome).replace(/\bGp\b/g, 'GP').replace(/\bÈ\b/g, 'è'))}</a></h3>${g.stella ? `<button class="stella" data-stella="${e_(g.id)}" aria-pressed="${g.stella.classList.contains('active')}" title="Aggiungi al mio calendario">★</button>` : ''}</div>
    ${g.dove ? `<p class="dove">${e_(g.dove)}</p>` : ''}
    <p class="etichette-gara">${g.etichette.map((t, i) => `<span class="eti${i ? classeEtichetta(t) : t.length > 34 ? ' lunga' : ' cat'}">${e_(i === 1 ? bello(t) : t)}</span>`).join('')}</p>
    ${g.podio.map(p => `${g.podio.length > 1 && p.nome ? `<h4>${e_(p.nome)}</h4>` : ''}<table class="podio">${p.righe.map(r => `<tr><td><span class="p p${r.pos}">${r.pos}°</span></td><td class="gara-nome"><a href="${e_(r.href)}"><b>${e_(r.nome)}</b></a><span class="sq">${e_(r.squadra)}</span></td></tr>`).join('')}</table>`).join('')}
    <div class="comandi-gara">${g.azioni.map(a => `<a href="${e_(a.href)}" ${a.fuori ? 'target="_blank" rel="noopener"' : ''}>${e_(a.testo)}</a>`).join('')}</div></article>`;
  const disegnaGiorno = (d, titolo) => `<section class="card giorno"><div class="testa"><h2>${e_(titolo || d.titolo.charAt(0).toUpperCase() + d.titolo.slice(1).toLowerCase())}${d.oggi ? ' <span class="pill">Oggi</span>' : ''}</h2><span class="nota">${d.gare.length} ${d.gare.length === 1 ? 'gara' : 'gare'}</span></div><div class="gare">${d.gare.map(disegnaGara).join('')}</div></section>`;

  function lista() {
    const G = giorni(); if (!G) return '<section class="card vuoto">Carico le gare…</section>';
    if (G.vuoto) return '<section class="card vuoto">Nessuna gara trovata con questi filtri.</section>';
    const certe = G.out.filter(d => !d.concluse && !daConfermare(d.titolo)), incerte = G.out.filter(d => !d.concluse && daConfermare(d.titolo)), passate = G.out.filter(d => d.concluse);
    return certe.map(d => disegnaGiorno(d)).join('') +
      incerte.map(d => disegnaGiorno(d, 'Data da confermare')).join('') +
      (passate.length ? `<div class="separa"><b>Gare concluse</b><span>${e_(G.concluse)}</span></div>` + passate.map(d => disegnaGiorno(d)).join('') : '') +
      (G.altre ? `<button class="ancora" data-altre>${e_(testo(G.altre))}</button>` : '');
  }
  function lato() {
    return [...document.querySelectorAll('main #cal-side .hx-panel')].map(p => {
      const righe = [];
      const kv = p.querySelector('.rs-kv');
      if (kv) { const c = [...kv.children]; for (let i = 0; i + 1 < c.length; i += 2) righe.push([testo(c[i]), testo(c[i + 1])]); }
      p.querySelectorAll('.cal-reg').forEach(r => { const b = r.querySelector('b'); righe.push([testo(b), testo(r).slice(testo(b).length).trim()]); });
      const corpo = righe.length ? `<dl>${righe.map(([k, v]) => `<dt>${e_(k)}</dt><dd>${e_(/più ricco/i.test(k) && daConfermare(v) ? '—' : v)}</dd>`).join('')}</dl>` : `<p class="vuoto">${e_(testo(p.querySelector('.hx-none')) || 'Nessuna gara.')}</p>`;
      return `<section class="card"><div class="testa"><h2>${e_(testo(p.querySelector('h2')))}</h2></div>${corpo}</section>`;
    }).join('');
  }

  const CATEGORIE = [['', 'Tutte'], ['esordient', 'Esordienti'], ['alliev', 'Allievi'], ['junior', 'Juniores'], ['elite', 'Elite-U23']];
  const SETTORI = [['', 'Tutti'], ['M', 'Uomini'], ['F', 'Donne']];
  // ciclocross: la sua stagione (2026/27); strada: l'anno caricato (non la vecchia scritta fissa «2025-2026»)
  // strada: quando in calendario ci sono piu anni (da novembre anche il prossimo) comanda il menu del sito, qui ripetuto
  const menuAnni = () => { const m = document.body.classList.contains('disc-cx') ? null : $('#cal-anno'); return m && m.options.length > 1 ? m : null; };
  const stagione = () => (menuAnni() ? testo(menuAnni().selectedOptions[0]) : document.body.classList.contains('disc-cx') && window.CX && window.CX.label() ? String(window.CX.label()).replace('-', '/')
    : typeof _loadedSeasonYear === 'function' ? String(_loadedSeasonYear()) : testo($('.hx-pill')).replace(/^Stagione\s*/i, '')) || '';
  function barra() {
    const disc = [...document.querySelectorAll('main .cx-seg button[data-m]')];
    const bott = (l, ora, attr) => l.map(([k, n]) => `<button class="${k === ora ? 'on' : ''}" ${attr}="${k}">${n}</button>`).join('');
    const nomeDisc = disc.filter(b => b.getAttribute('aria-pressed') === 'true').map(testo)[0] || 'Strada';
    return `<div class="wrap">
      <button class="riassunto" aria-expanded="false"><span>${[nomeDisc, SETTORI.find(x => x[0] === calQGenere)?.[1], CATEGORIE.find(x => x[0] === calQCat)?.[1], stagione()].filter(Boolean).join(' · ')}</span> <span>▾</span></button>
      <div class="gruppo"><b>Disciplina</b><div class="seg">${(disc.length ? disc.map(b => [b.dataset.m, testo(b), b.getAttribute('aria-pressed') === 'true']) : [['strada', 'Strada', true]]).map(([k, n, on]) => `<button class="${on ? 'on' : ''}" data-disc="${k}">${n}</button>`).join('')}</div></div>
      <div class="gruppo"><b>Settore</b><div class="seg">${bott(SETTORI, calQGenere, 'data-genere')}</div></div>
      <div class="gruppo"><b>Categoria</b><div class="seg">${bott(CATEGORIE, calQCat, 'data-categoria')}</div></div>
      <div class="gruppo stagione"><b>Stagione</b>${sceltaStagione()}</div></div>`;
  }
  // strada: le stagioni del sito (cambia i dati come il selettore del sito); ciclocross: la sua stagione, fissa
  function sceltaStagione() {
    const anni = !document.body.classList.contains('disc-cx') && typeof _availableSeasonYears === 'function' ? _availableSeasonYears() : [];
    const menu = menuAnni();
    if (menu) return `<select aria-label="Stagione" data-anno>${menu.innerHTML}</select> <a class="anni-passati" href="#/gare">Anni passati →</a>`;
    // una sola stagione di calendario: niente menu finto, l'anno e il collegamento alle gare degli anni passati (archivio in Gare)
    if (document.body.classList.contains('disc-cx')) return `<span class="anno-fisso">${e_(stagione())}</span>`;
    if (anni.length < 2 || typeof _loadedSeasonYear !== 'function') return `<span class="anno-fisso">${e_(anni[0] || stagione())}</span> <a class="anni-passati" href="#/gare">Anni passati →</a>`;
    const ora = String(_loadedSeasonYear()), corrente = anni[0];
    return `<select aria-label="Stagione" data-stagione>${anni.map(a => `<option value="${e_(a)}"${a === ora ? ' selected' : ''}>${e_(a)}${a === corrente ? ' (in corso)' : ''}</option>`).join('')}</select>`;
  }
  const sceltaDi = nome => document.querySelector(`main select[onchange*="${nome}"], main #${nome === 'calSetMonth' ? 'cal-month' : nome === 'calSetRegione' ? 'cal-regione' : 'cal-tipo'}`);

  function struttura() {
    radice.getElementById('corpo').innerHTML = `${window.ICSN.testata('calendario')}
      <div class="filtri" id="filtri"></div>
      <main class="wrap">
        <div class="titolo-pagina"><h1><b>Calendario</b></h1><span class="nota" id="conta"></span></div>
        <section class="card cerca-gare">
          <input type="search" id="q" placeholder="Cerca gara…" aria-label="Cerca gara" autocomplete="off" value="${e_(typeof calQSearch === 'string' ? calQSearch : '')}">
          <select data-scelta="calSetMonth" aria-label="Mese"></select><select data-scelta="calSetRegione" aria-label="Regione"></select><select data-scelta="calSetTipo" aria-label="Tipo"></select>
          <button data-future aria-pressed="false">Solo da correre</button></section>
        <div class="barra"><div class="tabs" role="tablist">${[['lista', 'Lista'], ['mappa', 'Mappa']].map(([k, n]) => `<button role="tab" data-vista="${k}" aria-selected="false">${n}</button>`).join('')}</div></div>
        <div class="cal-corpo"><div class="colonna"><div id="lista"></div><section class="card mappa" id="mappa" hidden><slot name="mappa"></slot></section></div><aside class="pila" id="lato"></aside></div>
      </main>`;
  }

  // la mappa e quella del sito: resta nel documento (con i suoi stili) e viene mostrata dentro il riquadro
  function restituisciMappa() { if (mappa && casaMappa && mappa.parentNode === ospite) { mappa.removeAttribute('slot'); casaMappa.appendChild(mappa); } }
  function prendiMappa() {
    const m = document.querySelector('main #cal-map');
    if (!m) return;
    mappa = m; casaMappa = m.parentNode; m.setAttribute('slot', 'mappa'); m.style.display = 'block'; ospite.appendChild(m);
    setTimeout(() => dispatchEvent(new Event('resize')), 200);
  }

  function aggiorna(forza) {
    if (!radice || !document.querySelector('main .cal-wrap, main #cal-list') && !(mappa && mappa.parentNode === ospite)) return;
    const inMappa = typeof calView === 'string' && calView === 'mappa';
    const l = $('#cal-list'), s = $('#cal-side');
    if (!l) return;
    const ora = [l.innerHTML.length, testo(l).slice(0, 400), testo(s), testo($('#cal-count')), inMappa, calQGenere, calQCat, calOnlyFuture, typeof _loadedSeasonYear === 'function' ? _loadedSeasonYear() : '', menuAnni() ? stagione() : '', [...document.querySelectorAll('main .cx-seg button')].map(b => b.getAttribute('aria-pressed')).join(''), l.querySelectorAll('.cal-follow-btn.active').length].join('|');
    if (!forza && ora === firma) { if (inMappa && (!mappa || mappa.parentNode !== ospite)) prendiMappa(); return; }
    firma = ora;
    if (!radice.getElementById('lista')) struttura();
    radice.getElementById('filtri').innerHTML = barra();
    radice.getElementById('conta').textContent = testo($('#cal-count'));
    const anno = radice.querySelector('[data-anno]'); if (anno) anno.value = menuAnni().value;
    radice.querySelectorAll('[data-scelta]').forEach(x => { const src = sceltaDi(x.dataset.scelta); if (src) x.innerHTML = src.innerHTML; x.value = { calSetMonth: calQMonth, calSetRegione: calQRegione, calSetTipo: calQTipo }[x.dataset.scelta] || ''; });
    radice.querySelector('[data-future]').setAttribute('aria-pressed', String(!!calOnlyFuture));
    radice.querySelectorAll('[data-vista]').forEach(b => b.setAttribute('aria-selected', String((b.dataset.vista === 'mappa') === inMappa)));
    radice.getElementById('lista').hidden = inMappa;
    radice.getElementById('mappa').hidden = !inMappa;
    if (!inMappa) { restituisciMappa(); radice.getElementById('lista').innerHTML = lista(); }
    else if (!mappa || mappa.parentNode !== ospite) prendiMappa();
    radice.getElementById('lato').innerHTML = lato();
    document.title = 'Calendario gare · ICS';
    if (evidenzia) { const x = [...radice.querySelectorAll('[data-gara]')].find(n => n.dataset.gara === evidenzia); if (x && !x.dataset.visto) { x.dataset.visto = '1'; x.scrollIntoView({ block: 'center' }); setTimeout(() => { evidenzia = ''; x.classList.remove('evidenza'); }, 3500); } }
  }

  // ---------- comandi: le funzioni del sito ----------
  function sito(fn) { restituisciMappa(); fn(); setTimeout(() => aggiorna(true), 60); }
  function clic(ev) {
    if (window.ICSN.clic(ev, radice)) return;
    const q = s => ev.target.closest ? ev.target.closest(s) : null;
    const d = q('[data-disc]'); if (d) { const b = document.querySelector(`main .cx-seg button[data-m="${d.dataset.disc}"]`); return b ? sito(() => b.click()) : null; }
    const g = q('[data-genere]'); if (g) return sito(() => window.calSetGenere(g.dataset.genere));
    const c = q('[data-categoria]'); if (c) return sito(() => window.calSetCat(c.dataset.categoria));
    const v = q('[data-vista]'); if (v) return sito(() => window.calSetView(v.dataset.vista));
    if (q('[data-future]')) return sito(() => window.calToggleFuture());
    if (q('[data-altre]')) return sito(() => window.calMorePast());
    const s = q('[data-stella]'); if (s) { const b = document.getElementById('myrace-btn-' + s.dataset.stella); if (b) { b.click(); setTimeout(() => aggiorna(true), 400); } }
  }

  function controlla() {
    if (!aperta()) {
      if (ospite) { restituisciMappa(); ospite.remove(); ospite = radice = mappa = casaMappa = null; firma = ''; document.documentElement.classList.remove('n-pagina-calendario'); }
      return;
    }
    if (typeof globalData === 'undefined' || !globalData) return;
    if (!ospite) {
      if (!document.querySelector('main #cal-list')) return;
      ({ ospite, radice } = window.ICSN.crea('n-calendario-pagina', ['/nuovo/calendario-pagina.css'], 'Carico il calendario…'));
      radice.addEventListener('click', clic);
      radice.addEventListener('change', ev => { if (ev.target.matches && ev.target.matches('[data-anno]')) { const v = ev.target.value; return sito(() => { if (menuAnni()) menuAnni().value = v; window.calSetAnno(v); }); } if (ev.target.matches && ev.target.matches('[data-stagione]')) { const a = ev.target.value, corrente = _availableSeasonYears()[0]; restituisciMappa(); window.setSeason(a === corrente ? 'current' : a).then(() => aggiorna(true)); return; } const f = ev.target.dataset && ev.target.dataset.scelta; if (f) sito(() => window[f](ev.target.value)); });
      radice.addEventListener('input', ev => { if (ev.target.id === 'q') { restituisciMappa(); window.calSetSearch(ev.target.value); clearTimeout(attesa); attesa = setTimeout(() => aggiorna(true), 900); } });
      evidenzia = decodeURIComponent((location.pathname.match(/^\/calendario\/(?!cat\/)([^/]+)/) || [])[1] || '');
      document.documentElement.classList.add('n-pagina-calendario');
      window.scrollTo(0, 0);
      aggiorna(true);
    } else aggiorna(false);
  }
  addEventListener('popstate', controlla); addEventListener('hashchange', controlla);
  setInterval(controlla, 400);
  controlla();
})();
