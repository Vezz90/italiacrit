/* ICS - pagina RISULTATI con la grafica della scheda atleta (anteprima locale).
   Dati, filtri, archivio, dirette e azioni sono del sito (renderRisultati e risultati.js): la sua pagina viene disegnata
   nascosta, qui si leggono le gare e si ridisegnano; i comandi chiamano le sue funzioni. */
(function () {
  'use strict';
  const { e_ } = window.ICSN;
  let ospite = null, radice = null, involucro = null, firma = '', attesa = 0;
  const testo = n => n ? n.textContent.replace(/\s+/g, ' ').trim() : '';
  const aperta = () => /^\/risultati(\/|$)/.test(location.pathname) || /^#\/risultati/.test(location.hash);
  const dentro = s => (ospite && ospite.querySelector(s)) || (involucro && involucro.querySelector(s));
  const daConfermare = (g, m) => g === '31' && /^dic/i.test(m);

  // ---------- lettura ----------
  function gara(c) {
    const testa = c.querySelector('.hx-rk-h');
    const etichette = testa ? [...testa.querySelectorAll('.rs-bd')].map(n => ({ testo: testo(n), classe: n.className })) : [];
    const dati = testa ? [...testa.children].filter(n => !n.matches('.rs-bd, .rs-sh, button')).map(testo).filter(x => x && x !== '·') : [];
    const nome = c.querySelector('h3 a, h3');
    const riquadri = [...c.querySelectorAll('.hx-rk-m .t')];
    if (!riquadri.length) { const m = c.querySelector('.hx-rk-m'); if (m && m.querySelector(':scope > img')) riquadri.push(m); }   // card d'archivio
    const media = riquadri.map(t => {
      const img = t.querySelector('img'), chips = [...t.querySelectorAll('.hx-chips span')].map(testo).filter(x => x !== '📷');
      return { img: img ? img.getAttribute('src') : '', video: !!t.querySelector('.hx-play'), chips };
    }).filter(m => m.img || m.video);
    const podi = [...c.querySelectorAll('ol.hx-top3')].map(ol => {
      const sopra = ol.previousElementSibling;
      return { nome: sopra && sopra.matches('.rs-catl') ? testo(sopra) : '', righe: [...ol.querySelectorAll('li')].map(li => {
        const n = li.querySelector('.nm');
        return { pos: parseInt(testo(li.querySelector('.hx-med')), 10), nome: testo(n), href: n && n.getAttribute('href'), extra: testo(li.querySelector('.g')), chi: testo(li.querySelector('small')) };
      }) };
    });
    const corpo = c.querySelector('.hx-rk-b') || c;
    return { inAttesa: !!c.dataset.pend, href: c.dataset.href, etichette, dati, nome: testo(nome), dove: testo(c.querySelector('.hx-loc')), media, podi,
      attesa: testo(c.querySelector('.rs-wait')), condividi: c.querySelector('.rs-sh'), azioni: [...corpo.querySelectorAll('button:not(.rs-sh), a.rs-btn, .rs-pend-actions a')] };
  }
  function giorni() {
    const l = document.querySelector('main #ris-cards'); if (!l) return null;
    return [...l.querySelectorAll(':scope > section')].map(s => ({
      titolo: testo(s.querySelector('.rs-dayh h2')), quante: testo(s.querySelector('.rs-dayh small')),
      gare: [...s.querySelectorAll('.hx-rlist > .hx-rk')].map(gara),
      tabella: s.querySelector('.rs-tbl table')
    }));
  }

  // ---------- disegno ----------
  const classeEti = e => /\bci\b/.test(e.classe) ? ' ita' : /\bcr\b/.test(e.classe) ? ' reg' : /\bm3\b/.test(e.classe) ? ' int' : /\bm2\b/.test(e.classe) ? ' naz' : '';
  const piede = (g, i, k) => `${g.azioni.length ? `<div class="comandi-gara">${g.azioni.map((b, n) => `<button data-azione="${i}.${k}.${n}">${e_(testo(b))}</button>`).join('')}</div>` : ''}`;
  const disegnaGara = (g, i, k) => `<article class="gara risultato" data-apri="${e_(g.href)}" ${g.inAttesa ? 'data-pend="1"' : ''}>
    ${g.media.length ? `<div class="meta-media">${g.media.map(m => `<figure class="${m.video ? 'video-g' : 'foto-g'}">${m.img ? `<img src="${e_(m.img)}" alt="" loading="lazy" onerror="this.remove()">` : ''}${m.video ? '<i aria-hidden="true"></i>' : ''}${m.chips.length ? `<figcaption>${m.chips.map(x => `<span class="${/DIRETTA/i.test(x) ? 'diretta' : ''}">${e_(x)}</span>`).join('')}</figcaption>` : ''}</figure>`).join('')}</div>` : ''}
    <div class="capo"><p class="etichette-gara">${g.etichette.map(e => `<span class="eti${classeEti(e)}">${e_(e.testo)}</span>`).join('')}${g.dati.map((d, n) => `<span class="eti${d.length > 34 ? ' lunga' : n ? '' : ' cat'}">${e_(d)}</span>`).join('')}</p>${g.condividi ? `<button class="condividi-g" data-condividi="${i}.${k}" aria-label="Condividi risultati" title="Condividi risultati"><svg class="i" viewBox="0 0 24 24"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 10.5 6.8-4M8.6 13.5l6.8 4"/></svg></button>` : ''}</div>
    <h3><a href="${e_(g.href)}">${e_(g.nome)}</a></h3>${g.dove ? `<p class="dove">${e_(g.dove)}</p>` : ''}
    ${g.podi.map(p => `${g.podi.length > 1 && p.nome ? `<h4>${e_(p.nome)}</h4>` : ''}<table class="podio">${p.righe.map(r => `<tr><td><span class="p p${r.pos}">${r.pos}°</span></td><td>${r.href ? `<a href="${e_(r.href)}"><b>${e_(r.nome)}</b></a>` : `<b>${e_(r.nome)}</b>`}${r.chi ? `<span class="sq">${e_(r.chi)}</span>` : ''}</td><td class="dx">${e_(r.extra)}</td></tr>`).join('')}</table>`).join('')}
    ${g.attesa ? `<p class="nota">${e_(g.attesa)}</p>` : ''}${piede(g, i, k)}</article>`;
  const tabellaGiorno = t => `<div class="scorri"><table class="tutti elenco">${[...t.querySelectorAll('tr')].map(tr => {
    const dati = [...tr.children].map(td => {
      if (td.tagName === 'TH') return `<th>${e_(testo(td))}</th>`;
      const a = td.querySelector('a'), vinc = td.querySelector('.rs-w'), sotto = td.querySelector('small');
      const unite = td.colSpan > 1 ? ` colspan="${td.colSpan}"` : '';
      if (vinc) { const pos = testo(vinc.querySelector('.hx-med')), nome = testo(vinc).slice(pos.length).trim(), l = td.querySelector('a'); return `<td${unite}><span class="p p${e_(pos)}">${e_(pos)}°</span> ${l ? `<a href="${e_(l.getAttribute('href'))}">${e_(nome)}</a>` : e_(nome)}</td>`; }
      const modifica = td.querySelector('[data-tipo-gara]');
      if (a) return `<td class="gara-nome"><a href="${e_(a.getAttribute('href'))}"><b>${e_(testo(a))}</b></a>${sotto ? `<span class="sq">${e_(testo(sotto))}</span>` : ''}${modifica ? ` <button type="button" data-tipo-gara="${e_(modifica.dataset.tipoGara)}">${e_(testo(modifica))}</button>` : ''}</td>`;
      return `<td${unite}>${e_(testo(td))}</td>`;
    }).join('');
    return `<tr ${tr.dataset.href ? `data-apri="${e_(tr.dataset.href)}"` : ''}>${dati}</tr>`;
  }).join('')}</table></div>`;

  let G = [];
  function lista() {
    G = giorni() || [];
    const sito = document.querySelector('main #ris-cards'), altre = involucro.querySelector('.rs-more') || document.querySelector('main .rs-more');
    if (!G.length) return `<section class="card vuoto">${e_(testo(sito) || 'Carico le gare…')}</section>`;
    return G.map((d, i) => `<section class="card giorno"><div class="testa"><h2>${e_(d.titolo.charAt(0).toUpperCase() + d.titolo.slice(1).toLowerCase())}</h2><span class="nota">${e_(d.quante)}</span></div>${d.tabella ? tabellaGiorno(d.tabella) : `<div class="gare">${d.gare.map((g, k) => disegnaGara(g, i, k)).join('')}</div>`}</section>`).join('') +
      (altre ? `<button class="ancora" data-altre>${e_(testo(altre))}</button>` : '');
  }
  function lato() {
    return [...document.querySelectorAll('main #ris-side .hx-panel')].map(p => {
      const titolo = testo(p.querySelector('h2')), link = p.querySelector('.hx-ph a');
      const kv = p.querySelector('.rs-kv'), gare = [...p.querySelectorAll('.hx-calr')];
      let corpo = '';
      if (kv) { const c = [...kv.children]; corpo = `<dl>${c.filter((_, i) => i % 2 === 0).map((x, i) => `<dt>${e_(testo(x))}</dt><dd>${e_(testo(c[i * 2 + 1]))}</dd>`).join('')}</dl>`; }
      else if (gare.length) corpo = `<ul class="prossime">${gare.map(a => {
        const d = a.querySelector('.d'), m = testo(d.querySelector('small')), g = testo(d).replace(m, '').trim(), t = a.querySelector('.t'), luogo = testo(t.querySelector('small'));
        return `<li><a href="${e_(a.getAttribute('href'))}">${daConfermare(g, m) ? '<time class="forse">Data da confermare</time>' : `<time><b>${e_(g)}</b>${e_(m)}</time>`}<div><b>${e_(testo(t).slice(0, testo(t).length - luogo.length).trim())}</b><small>${e_(luogo)}</small><span class="eti">${e_(testo(a.querySelector('.hx-pill')))}</span></div></a></li>`;
      }).join('')}</ul>`;
      else corpo = `<p class="vuoto">${e_(testo(p.querySelector('.hx-none')) || 'Nessun dato.')}</p>`;
      return `<section class="card"><div class="testa"><h2>${e_(titolo)}</h2>${link ? `<a class="link" href="${e_(link.getAttribute('href'))}">${e_(testo(link))}</a>` : ''}</div>${corpo}</section>`;
    }).join('');
  }

  // ---------- barra dei filtri ----------
  const sel = id => document.querySelector('main #' + id);
  const FASCE = [['', 'Tutte'], ['ES', 'Esordienti'], ['AL', 'Allievi'], ['JUN', 'Juniores'], ['ELI', 'Elite-U23']];
  const genereOra = () => { const b = document.querySelector('main #ris-seg-genere button[aria-pressed="true"]'); return b ? b.dataset.g : ''; };
  const categorie = () => sel('ris-sel-cat') ? [...sel('ris-sel-cat').options].map(o => o.value) : [];
  const anno = () => sel('ris-year-sel') ? sel('ris-year-sel').value : '';
  const inCx = () => document.body.classList.contains('disc-cx');
  const annoVisto = v => inCx() ? window.ICSN.annoCx(v) : v;
  function barra() {
    const disc = [...document.querySelectorAll('main .cx-seg button[data-m]')], genere = genereOra(), cat = sel('ris-sel-cat') ? sel('ris-sel-cat').value : '';
    const fasciaDi = v => !v ? '' : /ESORD|^ES(?:[12]_|$)/.test(v) ? 'ES' : /ALLIEV|^AL_/.test(v) ? 'AL' : /JUNIOR|^JUN_/.test(v) ? 'JUN' : /ELITE|^ELI_/.test(v) ? 'ELI' : '';
    const donna = v => /DONNE|_F$/.test(v);
    const fascia = fasciaDi(cat), presenti = categorie();
    const di = f => f === 'ES' && presenti.includes('ES') ? 'ES' : presenti.find(v => fasciaDi(v) === f && donna(v) === (genere === 'F')) || '';
    const nomeDisc = disc.filter(b => b.getAttribute('aria-pressed') === 'true').map(testo)[0] || 'Strada';
    const generi = [['', 'Tutti'], ['M', 'Uomini'], ['F', 'Donne']];
    return `<div class="wrap">
      <button class="riassunto" aria-expanded="false"><span>${[nomeDisc, generi.find(x => x[0] === genere)?.[1], FASCE.find(x => x[0] === fascia)?.[1], annoVisto(anno())].filter(Boolean).join(' · ')}</span> <span>▾</span></button>
      <div class="gruppo"><b>Disciplina</b><div class="seg">${(disc.length ? disc.map(b => [b.dataset.m, testo(b), b.getAttribute('aria-pressed') === 'true']) : [['strada', 'Strada', true]]).map(([k, n, on]) => `<button class="${on ? 'on' : ''}" data-disc="${e_(k)}">${e_(n)}</button>`).join('')}</div></div>
      <div class="gruppo"><b>Settore</b><div class="seg">${generi.map(([k, n]) => `<button class="${k === genere ? 'on' : ''}" data-genere="${k}">${n}</button>`).join('')}</div></div>
      <div class="gruppo"><b>Categoria</b><div class="seg">${FASCE.map(([k, n]) => `<button class="${k === fascia ? 'on' : ''}" ${k && !di(k) ? 'disabled' : `data-categoria="${e_(k ? di(k) : '')}"`}>${n}</button>`).join('')}</div></div>
      <div class="gruppo stagione"><b>Stagione</b><select data-scelta="ris-year-sel" aria-label="Stagione">${sel('ris-year-sel') ? [...sel('ris-year-sel').options].map(o => `<option value="${e_(o.value)}" ${o.value === anno() ? 'selected' : ''}>${e_(annoVisto(o.value))}</option>`).join('') : ''}</select></div></div>`;
  }
  const SCELTE = [['ris-sel-month', 'risSetMonth'], ['ris-sel-cat', 'risSetCat'], ['ris-sel-region', 'risSetRegion'], ['ris-sel-tipo', 'risSetTipo']];

  function struttura() {
    radice.getElementById('corpo').innerHTML = `${window.ICSN.testata('risultati')}
      <div class="filtri" id="filtri"></div>
      <main class="wrap">
        <div class="titolo-pagina"><h1><b>Risultati</b></h1><span class="nota" id="conta"></span></div>
        <section class="card cerca-gare"><input type="search" id="q" placeholder="Cerca gara o regione…" aria-label="Cerca" autocomplete="off">
          ${SCELTE.map(([id]) => `<select data-scelta="${id}"></select>`).join('')}<button data-senza aria-pressed="false">Gare senza risultati</button></section>
        <div class="barra"><div class="tabs" role="tablist">${[['card', 'Card'], ['list', 'Lista']].map(([k, n]) => `<button role="tab" data-vista="${k}" aria-selected="false">${n}</button>`).join('')}</div></div>
        <div class="dirette"><slot name="dirette"></slot><slot name="attesa"></slot></div>
        <div class="cal-corpo"><div class="colonna"><div id="lista"></div></div><aside class="pila" id="lato"></aside></div>
      </main>`;
    const q = radice.getElementById('q'), s = sel('ris-search-input'); if (s) q.value = s.value;
  }

  // lettore delle dirette e gare in attesa sono i riquadri veri del sito
  function sposta() {
    for (const [nome, id] of [['dirette', 'ris-live'], ['attesa', 'ris-pend']]) {
      const n = involucro.querySelector('#' + id);
      if (n) { n.setAttribute('slot', nome); ospite.appendChild(n); }
    }
  }
  function aggiorna(forza) {
    if (!radice) return;
    sposta();
    const l = document.querySelector('main #ris-cards'); if (!l) return;
    const ora = [l.innerHTML.length, testo(l).slice(0, 500), l.querySelectorAll('img').length, testo(document.querySelector('main #ris-side')), testo(document.querySelector('main #ris-count')), anno(), genereOra(), sel('ris-sel-cat') && sel('ris-sel-cat').options.length, sel('ris-sel-cat')?.value,
      [...document.querySelectorAll('main .cx-seg button')].map(b => b.getAttribute('aria-pressed')).join(''), document.querySelector('main #ris-v-list')?.getAttribute('aria-pressed')].join('|');
    if (!forza && ora === firma) return;
    firma = ora;
    if (!radice.getElementById('lista')) struttura();
    radice.getElementById('filtri').innerHTML = barra();
    radice.getElementById('conta').textContent = testo(document.querySelector('main #ris-count'));
    SCELTE.forEach(([id]) => { const x = radice.querySelector(`.cerca-gare [data-scelta="${id}"]`), s = sel(id); if (x && s) { x.innerHTML = s.innerHTML; x.value = s.value; x.setAttribute('aria-label', s.getAttribute('aria-label') || ''); } });
    const senza = radice.querySelector('[data-senza]'), storico = !!sel('ris-year-sel') && sel('ris-year-sel').selectedIndex > 0;
    senza.setAttribute('aria-pressed', String(sel('ris-missing-toggle')?.getAttribute('aria-pressed') === 'true'));
    senza.disabled = storico; senza.title = storico ? 'Solo per la stagione in corso' : '';
    const inLista = !!l.querySelector('.rs-tbl');
    radice.querySelectorAll('[data-vista]').forEach(b => b.setAttribute('aria-selected', String((b.dataset.vista === 'list') === inLista)));
    radice.getElementById('lista').innerHTML = lista();
    const colonnaDestra = lato();
    radice.getElementById('lato').innerHTML = colonnaDestra;
    radice.querySelector('.cal-corpo').classList.toggle('solo', !colonnaDestra);
    document.title = 'Risultati gare · ICS';
  }

  // ---------- comandi: le funzioni del sito ----------
  function sito(fn) { fn(); setTimeout(() => aggiorna(true), 120); }
  function scegli(id, valore) {
    const s = sel(id); if (s) s.value = valore;
    const nome = id === 'ris-year-sel' ? 'risSetYear' : (SCELTE.find(x => x[0] === id) || [])[1];
    if (nome && typeof window[nome] === 'function') sito(() => window[nome](valore));
  }
  function datiCondivisione(id) {
    if (window._risShareCache && window._risShareCache[id]) return;
    const l = (globalData.resultsRaw || []).filter(r => r.gara_id === id).sort((a, b) => a.posizione - b.posizione);
    if (!l.length) return;
    const r = l[0], cal = (globalData.calendar || []).find(c => c.id === ((globalData.garaToCalId || {})[id] || id));
    (window._risShareCache = window._risShareCache || {})[id] = {
      _id: id, name: r.nome_gara, date: fmtDate(r.data), cat: catLabel(getRankingFileCode(r) || r.categoria), mult: r.moltiplicatore || 1, tipo: r.tipo || '',
      disciplina: globalData.meta?.disciplina || 'strada',
      region: normalizeRegion((cal && cal.regione) || r.regione || ''), luogo: (cal && cal.luogo) || '', km: r.km || '', media: r.media || '',
      winnerTime: (r.posizione === 1 && r.tempo) || _calcWinnerTime(r.km, r.media),
      results: l.slice(0, 10).map(x => ({ cognome: x.cognome, nome: x.nome, team: x.team, atleta_id: x.atleta_id, posizione: x.posizione, punti_effettivi: x.punti_effettivi, tempo: x.posizione === 1 ? '' : (x.tempo || '') }))
    };
  }
  function clic(ev) {
    const q = s => ev.target.closest ? ev.target.closest(s) : null;
    const gg = k => { const [i, j, n] = k.split('.').map(Number); return { g: G[i] && G[i].gare[j], n }; };
    const c = q('[data-condividi]'); if (c) { const x = gg(c.dataset.condividi).g; if (!x) return; datiCondivisione(((x.condividi.getAttribute('onclick') || '').match(/quickShareGara\('([^']+)'/) || [])[1]); return x.condividi.click(); }
    const tipo = q('[data-tipo-gara]'); if (tipo) return window.openAdminEdit('gara', tipo.dataset.tipoGara);
    const a = q('[data-azione]'); if (a) { const x = gg(a.dataset.azione); return x.g && x.g.azioni[x.n].click(); }
    if (window.ICSN.clic(ev, radice)) return;
    const d = q('[data-disc]'); if (d) { const b = document.querySelector(`main .cx-seg button[data-m="${d.dataset.disc}"]`); return b ? sito(() => b.click()) : null; }
    const g = q('[data-genere]'); if (g) return sito(() => window.risSetGenere(g.dataset.genere));
    const k = q('[data-categoria]'); if (k) return scegli('ris-sel-cat', k.dataset.categoria);
    const v = q('[data-vista]'); if (v) return sito(() => window.RisV2.setView(v.dataset.vista));
    if (q('[data-senza]')) return sito(() => window.risToggleMissing());
    if (q('[data-altre]')) return sito(() => window.risLoadMore());
    const apri = q('[data-apri]'); if (apri && !q('a,button')) { history.pushState({}, '', apri.dataset.apri); dispatchEvent(new PopStateEvent('popstate')); }
  }

  function chiudi() {
    if (ospite) ospite.remove();
    ospite = radice = involucro = null; firma = '';
    document.documentElement.classList.remove('n-pagina-risultati');
  }
  function controlla() {
    if (!aperta()) return chiudi();
    if (typeof globalData === 'undefined' || !globalData) return;
    const w = document.querySelector('main .rs-wrap');
    if (ospite && w && w !== involucro) { involucro = w; [...ospite.children].forEach(n => { if (w.querySelector('#' + n.id)) n.remove(); }); return aggiorna(true); }
    if (!ospite) {
      if (!w || !w.querySelector('#ris-cards')) return;
      involucro = w;
      ({ ospite, radice } = window.ICSN.crea('n-risultati-pagina', ['/nuovo/calendario-pagina.css', '/nuovo/risultati-pagina.css'], 'Carico i risultati…'));
      w.closest('main').after(ospite);
      radice.addEventListener('click', clic);
      ospite.addEventListener('click', ev => { if (ev.target.closest && ev.target.closest('[slot="attesa"] a')) setTimeout(() => radice.querySelector('.gara[data-pend]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0); });
      radice.addEventListener('change', ev => { const id = ev.target.dataset && ev.target.dataset.scelta; if (id) scegli(id, ev.target.value); });
      radice.addEventListener('input', ev => { if (ev.target.id === 'q') { const s = sel('ris-search-input'); if (s) s.value = ev.target.value; window.risSetSearch(ev.target.value); clearTimeout(attesa); attesa = setTimeout(() => aggiorna(true), 700); } });
      document.documentElement.classList.add('n-pagina-risultati');
      window.scrollTo(0, 0);
      aggiorna(true);
    } else aggiorna(false);
  }
  addEventListener('popstate', controlla); addEventListener('hashchange', controlla);
  setInterval(controlla, 500);
  controlla();
})();
