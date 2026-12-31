/* ICS - cio che e uguale in tutte le pagine nuove: testata, ricerca, caratteri e contenitore isolato (anteprima locale). */
(function () {
  'use strict';
  const e_ = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LENTE = '<svg class="i" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>';
  const VOCI = [['Home', ''], ['Risultati', 'risultati'], ['Classifiche', 'classifica'], ['Albo d’oro', 'albo'], ['Atleti', 'atleti'], ['Squadre', 'team'], ['Gare', 'gare'], ['Calendario', 'calendario'], ['Statistiche', 'statistiche'], ['Comparatore', 'comparatore'], ['Road to Pro', 'road-to-pro'], ['Media', 'media']];

  const STILE_CONTO = `
    .conto-admin{position:relative}
    .conto-admin summary{display:flex;align-items:center;gap:8px;cursor:pointer;list-style:none}
    .conto-admin summary::-webkit-details-marker{display:none}
    .conto-admin summary::after{content:'';width:6px;height:6px;border:solid currentColor;border-width:0 1px 1px 0;transform:rotate(45deg);margin-top:-3px}
    .conto-admin[open] summary::after{transform:rotate(225deg);margin-top:3px}
    .conto-admin-links{position:absolute;z-index:5;inset:calc(100% + 6px) 0 auto auto;min-width:174px;padding:4px;background:var(--navy);border:1px solid #53627a;border-radius:8px;box-shadow:0 6px 18px #0004}
    .conto-admin-links a{display:block;color:#fff;padding:8px 10px;border-radius:5px;white-space:nowrap;font-weight:600}
    .conto-admin-links a:hover,.conto-admin-links a:focus-visible{background:#304058}
    @media(max-width:760px){header.aperto #conto .conto-admin summary.entra{display:flex}}
  `;

  function collegamentoConto(u) {
    if (u.role === 'admin') {
      return `<details class="conto-admin"><summary class="entra">Amministratore</summary><div class="conto-admin-links"><a href="#/admin">Pannello admin</a><a href="#/profilo">Il mio profilo</a></div></details>`;
    }
    const nome = u.display_name?.split(' ')[0] || u.nome || u.name || 'Il mio profilo';
    return `<a class="entra" href="#/profilo">${e_(nome)}</a>`;
  }

  function testata(attiva) {
    const u = typeof authUser === 'function' ? authUser() : null;
    return `<header><div class="wrap"><div class="riga1">
      <a href="#/"><img src="/assets/logo-nav.png" alt="ICS Italia Cycling Stats"></a>
      <button class="cerca" data-sito="cerca">Cerca atleta, squadra, gara… ${LENTE}</button>
      <button class="ico primo" data-sito="cerca" aria-label="Cerca">${LENTE}</button>
      <select class="lingua" aria-label="Lingua" translate="no">${['it', 'en', 'es', 'fr', 'de', 'pt', 'nl'].map(l => `<option value="${l}" ${l === (window.ICSLingua?.() || 'it') ? 'selected' : ''}>${l.toUpperCase()}</option>`).join('')}</select>
      <div id="conto">${u ? `<button class="entra con-numero" data-sito="notifiche" aria-label="Notifiche">🔔<span class="nome-tasto">Notifiche</span><span class="non-letti" data-da="notif-badge" hidden></span></button><a class="entra con-numero" href="#/messaggi" aria-label="Messaggi">✉️<span class="nome-tasto">Messaggi</span><span class="non-letti" data-da="msg-badge" hidden></span></a>${collegamentoConto(u)}` : '<a class="entra" href="#/login">Accedi</a><a class="iscrivi" href="#/register">Registrati</a>'}</div>
      <button class="ico apri-menu" aria-label="Menu" aria-expanded="false"><svg class="i" viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button></div>
      <nav>${VOCI.map(([n, p]) => `<a href="#/${p}" class="${p === attiva ? 'on' : ''}">${n}</a>`).join('')}</nav>
    </div></header>`;
  }

  // clic sulla testata e sulla barra dei filtri; vero se gia gestito
  function clic(ev, radice) {
    const q = s => ev.target.closest ? ev.target.closest(s) : null;
    const conto = radice.querySelector('.conto-admin[open]');
    if (conto && (!q('.conto-admin') || q('.conto-admin-links a'))) conto.open = false;
    if (q('[data-sito="cerca"]')) {   // la ricerca e quella del sito; si apre dopo che questo clic e finito
      setTimeout(() => { document.body.classList.add('hv2-search'); const i = document.getElementById('m-search'); if (i) i.focus(); }, 30);
      return true;
    }
    if (q('[data-sito="notifiche"]')) {   // il pannello e quello del sito
      const aperto = document.getElementById('notif-panel');
      if (aperto) aperto.remove(); else setTimeout(() => window.toggleNotifPanel?.(), 30);
      return true;
    }
    if (q('.apri-menu')) { q('.apri-menu').setAttribute('aria-expanded', String(radice.querySelector('header').classList.toggle('aperto'))); return true; }
    if (q('.riassunto')) { q('.riassunto').setAttribute('aria-expanded', String(radice.getElementById('filtri').classList.toggle('aperti'))); return true; }
    // link interni: si cambia pagina come fa il sito, senza ricaricare tutto
    const a = q('a[href]'), href = a ? a.getAttribute('href') : '';
    if (href && !a.target && !a.hasAttribute('download') && !ev.defaultPrevented && !ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && !ev.button && /^(#\/|\/(?!\/))/.test(href)) {
      ev.preventDefault();
      const dove = href.replace(/^#/, '');
      if (location.pathname !== dove) history.pushState({}, '', dove);
      dispatchEvent(new PopStateEvent('popstate'));
      return true;
    }
    return false;
  }

  // i numeri dei messaggi e delle notifiche non lette sono quelli che il sito tiene nella sua barra
  const radici = new Set();
  function nonLetti() {
    for (const r of radici) {
      if (!r.host.isConnected) continue;
      for (const s of r.querySelectorAll('.non-letti')) {
        const b = document.getElementById(s.dataset.da), n = b && b.style.display !== 'none' ? b.textContent.trim() : '';
        const v = n && n !== '0' ? n : '';
        if (s.textContent !== v) s.textContent = v;
        s.hidden = !v;
      }
    }
  }
  setInterval(nonLetti, 1500);

  // il titolo delle pagine di elenco diventa la stessa fascia della classifica: titolo, sottotitolo e, se c'e un numero, il riquadro
  const FASCIA = `.titolo-pagina.titolo-pagina:not([hidden]){position:relative;overflow:hidden;margin:16px 0 0;border-radius:14px;color:#fff;padding:22px 24px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px 20px;
    background:linear-gradient(115deg,transparent 62%,rgba(224,19,92,.55) 62% 70%,transparent 70%),linear-gradient(120deg,#0e1b2d,#172a45)}
    .titolo-pagina.titolo-pagina .n-fascia{min-width:0}
    .titolo-pagina.titolo-pagina h1,.titolo-pagina.titolo-pagina h1 b{margin:0;color:#fff;font:800 clamp(24px,3.4vw,40px)/1.1 Montserrat,system-ui,sans-serif;text-transform:uppercase;text-wrap:balance}
    .titolo-pagina.titolo-pagina>.nota,.titolo-pagina.titolo-pagina .n-fascia .nota{display:none}
    .titolo-pagina.titolo-pagina .n-sotto{margin:6px 0 0;color:#d5deed;font-weight:600}
    .titolo-pagina.titolo-pagina .n-riquadro{background:rgba(5,12,24,.55);border-radius:12px;padding:10px 24px;text-align:center;min-width:128px}
    .titolo-pagina.titolo-pagina .n-riquadro small{display:block;text-transform:uppercase;letter-spacing:.04em;font-size:12px;font-weight:700}
    .titolo-pagina.titolo-pagina .n-riquadro strong{display:block;font:800 36px/1.15 Montserrat,system-ui,sans-serif}
    .titolo-pagina.titolo-pagina [hidden]{display:none}
    @media (max-width:760px){.titolo-pagina.titolo-pagina:not([hidden]){padding:16px}.titolo-pagina.titolo-pagina .n-riquadro{width:100%}}`;
  function fasce(radice) {
    for (const t of radice.querySelectorAll('.titolo-pagina')) {
      const h = t.querySelector('h1'), nota = t.querySelector('.nota');
      if (!h) continue;
      let dentro = t.querySelector('.n-fascia'), box = t.querySelector('.n-riquadro');
      if (!dentro) {
        dentro = document.createElement('div'); dentro.className = 'n-fascia';
        t.prepend(dentro); dentro.append(h);
        const sotto = document.createElement('p'); sotto.className = 'n-sotto'; dentro.append(sotto);
        box = document.createElement('div'); box.className = 'n-riquadro'; box.innerHTML = '<small></small><strong></strong>'; t.append(box);
      }
      const testo = nota ? nota.textContent.replace(/\s+/g, ' ').trim() : '';
      const stagione = radice.querySelector('.stagione select')?.selectedOptions[0]?.textContent.trim() || '';
      const anno = stagione ? (/stagione/i.test(stagione) ? stagione : 'Stagione ' + stagione) : '';
      const di = testo.match(/^(\d[\d.]*) di (\d[\d.]*) (.+)$/), uno = testo.match(/^(\d[\d.]*) (.+)$/);
      const numero = di ? di[2] : uno ? uno[1] : '', cosa = di ? di[3] : uno ? uno[2] : '';
      const corto = cosa.length <= 22;
      const sotto = [anno, di ? `${di[1]} mostrate` : '', !numero ? testo : !corto ? cosa : ''].filter(Boolean).join(' · ');
      const metti = (e, v) => { if (e.textContent !== v) e.textContent = v; if (e.hidden !== !v) e.hidden = !v; };
      metti(dentro.querySelector('.n-sotto'), sotto);
      metti(box.querySelector('small'), corto ? cosa : 'Totale');
      metti(box.querySelector('strong'), numero);
      if (box.hidden !== !numero) box.hidden = !numero;
    }
  }

  // la fascia di testata sta sopra, la barra Disciplina/Settore/Categoria/Stagione subito sotto
  const SOPRA = `.filtri[hidden],.filtri .gruppo[hidden]{display:none!important}.n-sopra{padding-top:0;padding-bottom:0}.n-sopra+.filtri{background:none;border:0;margin:12px auto 0;padding:0}
    .n-sopra+.filtri>.wrap{background:#fff;border:1px solid var(--line,#e3e8ef);border-radius:12px;margin:0 16px;padding-left:14px;padding-right:14px}
    @media (min-width:1441px){.n-sopra+.filtri>.wrap{max-width:1408px;margin:0 auto}}
    /* menu a tendina della barra (stagione, categoria): stesso carattere e stessa forma dei pulsanti */
    .filtri .gruppo select,.filtri select#f-stagione,.cerca-gare select{-webkit-appearance:none;appearance:none;font:600 15px/1.4 'Source Sans 3',system-ui,sans-serif;color:var(--ink,#101b2e);
      background:#fff url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27 fill=%27none%27 stroke=%27%23101b2e%27 stroke-width=%272.6%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27%3E%3Cpath d=%27m6 9 6 6 6-6%27/%3E%3C/svg%3E") no-repeat right 10px center/14px 14px;border:1px solid var(--line,#e3e8ef);border-radius:7px;padding:5px 34px 5px 14px;min-height:33px;cursor:pointer}
    .filtri .gruppo select:hover:not(:disabled),.cerca-gare select:hover{border-color:var(--acc,#e0135c)}
    .filtri .gruppo select:disabled{cursor:default;opacity:1}
    .filtri .gruppo select option,.cerca-gare select option{font:600 15px 'Source Sans 3',sans-serif}`;
  function sopra(radice) {
    const filtri = radice.getElementById('filtri'), corpo = radice.querySelector('main');
    if (!filtri || !corpo) return;
    const testa = corpo.querySelector(':scope > .hero, :scope > #apertura, :scope > .titolo-pagina:not([hidden])');
    if (!testa) return;
    let box = radice.querySelector('.n-sopra');
    if (!box) { box = document.createElement('div'); box.className = 'n-sopra wrap'; filtri.before(box); }
    box.replaceChildren(testa);
  }
  // nelle schede atleta, squadra e gara la barra ripeteva i riquadri Strada/Ciclocross e le stagioni: resta solo la scelta
  // della categoria, e solo dove ce n'e davvero piu di una (squadra con piu categorie, gara con piu classifiche)
  function snellisci(radice) {
    const pagina = (radice.host.id.match(/^n-(atleta|squadra|gara)/) || [])[1], filtri = radice.getElementById('filtri');
    if (!pagina || !filtri) return;
    let restano = 0;
    for (const g of filtri.querySelectorAll('.gruppo')) {
      const nome = g.querySelector('b')?.textContent.trim();
      const scelte = [...g.querySelectorAll('button')].filter(b => !b.disabled && !b.classList.contains('on')).length;
      const serve = pagina !== 'atleta' && (nome === 'Categoria' || (nome === 'Settore' && pagina === 'squadra')) && scelte > 0;
      if (g.hidden !== !serve) g.hidden = !serve;
      if (serve) restano++;
    }
    if (filtri.hidden !== !restano) filtri.hidden = !restano;
  }

  function crea(idOspite, fogli, attesa) {
    const ospite = document.createElement('div'); ospite.id = idOspite; ospite.dataset.nPer = chiave();
    const radice = ospite.attachShadow({ mode: 'open' });
    radice.innerHTML = '<style>[data-vai-a]{cursor:pointer}tr[data-vai-a]:hover>td,li[data-vai-a]:hover{background:#fde8f0}[data-vai-a]:hover td.nome,li[data-vai-a]:hover b,table td a[href*="/gara/"]:hover{color:#e0135c}.comandi-admin{display:flex;gap:8px;flex-wrap:wrap}.comandi-admin button{border:1px solid #e3e8ef;border-radius:8px;padding:6px 12px;background:#fff;font-weight:700;cursor:pointer}.comandi-admin button:hover{border-color:#e0135c;color:#e0135c}table.tutti tbody tr:has(a[href*="/gara/"]){cursor:pointer}table.tutti tbody tr:has(a[href*="/gara/"]):hover>td{background:#fde8f0}.radice{visibility:hidden}.con-numero{position:relative}.non-letti{position:absolute;top:-6px;right:-6px;min-width:18px;padding:0 5px;border-radius:9px;background:#e0135c;color:#fff;font:700 11px/18px "Source Sans 3",sans-serif;text-align:center}.non-letti[hidden]{display:none}header select.lingua{cursor:pointer}' + STILE_CONTO + '</style>' + ['/nuovo/modello.css', '/nuovo/squadra-pagina.css', ...fogli].map(f => `<link rel="stylesheet" href="${f}${window.ICS_NUOVO_V ? '?v=' + window.ICS_NUOVO_V : ''}">`).join('') + `<div class="radice"><div id="corpo"><p class="attesa">${e_(attesa)}</p></div></div>`;
    document.body.insertBefore(ospite, document.body.firstChild);
    radice.addEventListener('change', ev => { if (ev.target.matches?.('select.lingua')) window.setLang(ev.target.value); });
    radici.add(radice);
    const stile_ = document.createElement('style'); stile_.textContent = FASCIA + SOPRA;
    let inCoda = false;
    new MutationObserver(() => {
      if (inCoda) return; inCoda = true;
      // pagina chiusa (ospite tolto dal documento): niente da sistemare. Prima isConnected restava falso, lo stile veniva
      // riaggiunto a ogni giro e ogni aggiunta faceva ripartire l'osservatore: il sito si bloccava (es. da atleta al pannello admin)
      queueMicrotask(() => { inCoda = false; if (!ospite.isConnected || !radice.querySelector('.titolo-pagina, .filtri, .cerca-gare')) return; if (stile_.parentNode !== radice) radice.appendChild(stile_); fasce(radice); sopra(radice); snellisci(radice); });
    }).observe(radice, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
    window.ICSTraduci?.(radice);
    return { ospite, radice };
  }

  const pagine = ':is(html.n-pagina-squadra, html.n-pagina-calendario, html.n-pagina-gara, html.n-pagina-risultati, html.n-pagina-generica, html.n-pagina-atleta, html.n-pagina-home)';
  const stile = document.createElement('style');
  stile.textContent = `${pagine} body>#navbar,${pagine} body>nav,${pagine} body main{display:none!important}${pagine} body{padding-top:0!important;background:#f3f5f8!important}${pagine} body.hv2-search #mobile-search-bar{display:flex!important;position:fixed!important;top:64px!important;left:50%!important;right:auto!important;transform:translateX(-50%);width:min(560px,92vw);z-index:9000}`;
  document.head.appendChild(stile);
  const blocchi = document.createElement('style');
  const G = ':is(#n-gara-pagina, #n-risultati-pagina, #n-generica-pagina)';
  blocchi.textContent = `${G}{--accent:#e0135c;--red-hot:#e0135c;--red-deep:#b70f4b;--border-active:rgba(224,19,92,.35);--bg-primary:#f3f5f8;--bg-card:#fff;--bg-elevated:#f3f5f8;
    --text-primary:#101b2e;--text-secondary:#56657e;--text-muted:#61708a;--border-subtle:#e3e8ef;--font-display:'Montserrat',sans-serif;--font-heading:'Montserrat',sans-serif;--font-body:'Source Sans 3',sans-serif;
    --hx-navy:#0e1b2d;--hx-red:#e0135c;--hx-blue:#e0135c;color:#101b2e;font:15px/1.4 'Source Sans 3',system-ui,sans-serif}
    ${G} [slot="dirette"] .rs-stage{background:#0e1b2d;color:#fff;border-radius:12px}
    ${G} [slot="dirette"] .rs-stage :is(.it,.it b,.cap b,.rs-both button){color:#fff}
    ${G} [slot] *:not(svg *){font-family:'Source Sans 3',system-ui,sans-serif!important;letter-spacing:0}
    ${G} [slot] :is(h1,h2,h3,.section-title){font-family:'Montserrat',sans-serif!important;font-weight:700!important;font-style:normal!important;text-transform:none!important;font-size:16px!important;color:#101b2e!important}
    ${G} [slot]{margin:0!important;min-width:0}
    ${G} [slot]:is(.card),${G} [slot] > .card,${G} [slot] .comp-section{background:none!important;border:0!important;box-shadow:none!important;padding:0!important;margin:0!important}
    ${G} [slot="media"] :is(.section-title,.comp-section-title){display:none}
    ${G} [slot="media"] > div:first-child{justify-content:flex-end!important}
    /* sempre a meta: la foto a sinistra, il video a destra, anche quando ce n'e uno solo */
    ${G} [slot="media"] .gara-hero-media{display:grid!important;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;width:100%;align-items:start}
    ${G} [slot="media"] .gara-media-half{grid-row:1;grid-column:2;width:auto!important;max-width:none!important;height:auto!important;aspect-ratio:16/10;border-radius:10px;overflow:hidden}
    ${G} [slot="media"] .gara-media-half.gara-media-photo{grid-column:1}
    ${G} [slot="media"] .gara-media-photo > img{width:100%!important;height:100%!important;object-fit:cover;object-position:50% 25%;display:block}
    @media (max-width:760px){${G} [slot="media"] .gara-hero-media{grid-template-columns:minmax(0,1fr)}${G} [slot="media"] .gara-media-half{grid-row:auto;grid-column:1}}
    ${G} [slot="media"] .gara-media-half.n-vuoto{display:flex!important;flex-direction:column;align-items:center;justify-content:center;gap:10px;border:2px dashed #c8d0dc!important;background:#f8f9fb!important;color:#61708a;cursor:default}
    ${G} [slot="media"] .n-vuoto button{background:#e0135c;color:#fff;border:0;border-radius:9px;padding:8px 16px;font-weight:700;cursor:pointer}
    ${G} [slot="media"] .gara-hero-media.n-aggiunta{margin-top:10px}
    /* pagina gara, scheda Foto e video: la copertina piu grande del video, sotto tutte le altre foto in griglia */
    #n-gara-pagina [slot="media"]{border:0!important;padding:0!important;background:none!important;box-shadow:none!important}
    #n-gara-pagina [slot="media"] .gara-hero-media{height:auto!important;margin:0}
    @media (min-width:761px){#n-gara-pagina [slot="media"] .gara-hero-media:has(.gara-media-photo:not(.n-vuoto)){grid-template-columns:minmax(0,2fr) minmax(0,1fr)}}
    #n-gara-pagina [slot="media"] :is(.race-gallery,.profile-media-grid){display:grid!important;grid-template-columns:repeat(auto-fill,minmax(min(200px,46%),1fr))!important;gap:10px;overflow:visible!important;margin-top:12px!important;padding:0}
    #n-gara-pagina [slot="media"] :is(.race-gallery-item,.profile-media-card){width:auto!important;flex:none!important;aspect-ratio:3/2;border-radius:8px;overflow:hidden}
    @media (max-width:760px){#n-gara-pagina [slot="media"] .gara-media-half.n-vuoto{aspect-ratio:auto!important;flex-direction:row;flex-wrap:wrap;padding:12px;box-sizing:border-box}}
    #n-gara-pagina [slot="media"] .n-via{display:none!important}
    /* cronaca accorciata sopra l'ordine d'arrivo */
    #n-gara-pagina.cronaca-corta [slot="cronaca"] .card>div:last-child{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:5;overflow:hidden}
    ${G} [slot] .section-line{display:none}`;
  document.head.appendChild(blocchi);
  const vuoto = document.createElement('style');   // il contenitore del sito non deve lasciare spazio sopra la pagina nuova
  vuoto.textContent = 'html.n-pagina-gara div:has(> #n-gara-pagina),html.n-pagina-risultati div:has(> #n-risultati-pagina),html.n-pagina-generica div:has(> #n-generica-pagina){padding:0!important;margin:0!important;max-width:none!important;overflow:visible!important;height:auto!important}';
  document.head.appendChild(vuoto);
  // contenuti delle pagine di elenco: stessi colori, caratteri e riquadri della scheda atleta
  const elenchi = document.createElement('style');
  const P = '#n-generica-pagina .n-contenuto';
  elenchi.textContent = `${P}{--hx-bg:#f3f5f8;--hx-card:#fff;--hx-ink:#101b2e;--hx-mut:#61708a;--hx-line:#e3e8ef;--hx-border:#e3e8ef;--hx-blue:#e0135c;--hx-red:#e0135c;--hx-navy:#0e1b2d;--accent:#e0135c;--red-hot:#e0135c;
      padding:0!important;margin:0!important;max-width:none!important;width:100%;font-variant-numeric:tabular-nums}
    ${P} :is(.hx-panel,.al-card,.am-sec,.ranking-table-wrap,.gr-list,.comp-card,.comp-box){background:#fff!important;border:1px solid #e3e8ef!important;border-radius:12px!important;box-shadow:none!important}
    ${P} :is(.hx-panel,.am-sec){padding:16px 18px!important}
    ${P} :is(h1,h2,h3,.hx-ph h2,.rs-dayh h2,.section-title,.am-sec h2){font-family:'Montserrat',sans-serif!important;font-style:normal!important;text-transform:none!important;letter-spacing:0!important;color:#101b2e}
    ${P} :is(.hx-ph h2,.rs-dayh h2,.am-sec h2){font-size:17px!important;font-weight:700!important}
    ${P} .hx-ph h2::before,${P} .rs-dayh h2::before,${P} .am-sec h2::before{display:none!important}
    ${P} .hx-ph{border:0!important;padding:0!important;margin-bottom:12px}
    ${P} :is(a,span,b,strong,small,p,div,td,th,li,button,input,select,label,em){font-family:'Source Sans 3',system-ui,sans-serif!important}
    ${P} :is(b,strong,.rank-name a,.num){font-style:normal!important}
    ${P} table{border-collapse:collapse;width:100%}
    ${P} thead th{background:#fff!important;color:#61708a!important;font-size:12px!important;letter-spacing:.05em;text-transform:uppercase;border-bottom:1px solid #e3e8ef!important}
    ${P} tbody td{border-bottom:1px solid #e3e8ef!important}
    ${P} tbody tr{background:#fff!important}
    ${P} tbody tr:hover{background:#fde8f0!important}
    ${P} :is(.rank-num,.td-p){border-radius:6px!important;font-weight:700!important}
    ${P} :is(.rs-more,.hx-btn,.pm-showall){background:#fff!important;border:1px solid #e3e8ef!important;border-radius:10px!important;color:#e0135c!important;font-weight:700!important}
    ${P} :is(a:hover b,a:hover .nm):not(.el-pc *){color:#e0135c}
    ${P} :is(.el-who,.el-who>div){min-width:0}
    ${P} .el-who b{white-space:normal;overflow-wrap:anywhere;line-height:1.2}`;
  // i primi tre di atleti e squadre (e degli altri elenchi): riquadri chiari come il podio delle classifiche
  const T = P + ' .el-pod .el-pc';
  elenchi.textContent += `${T}{display:grid;grid-template-columns:auto minmax(0,1fr);grid-template-rows:auto auto auto;column-gap:12px;align-items:center;justify-content:normal;min-height:0;background:#fff;color:#101b2e;border:1px solid #e3e8ef;border-top:4px solid #f2c400;border-radius:12px;padding:14px 16px}
    ${T}:nth-child(2){border-top-color:#aeb8c8}${T}:nth-child(3){border-top-color:#d08a4a}
    ${T}:hover{border-color:#e0135c;box-shadow:0 8px 20px rgba(14,27,45,.10)}
    ${T} .rk{display:none}
    ${T} .av{grid-column:1;grid-row:1/3;width:56px;height:56px;margin:0;background:#dde3ec;color:#0e1b2d;border:3px solid #e0135c;font:800 18px Montserrat,sans-serif}
    ${T} .av img{object-position:50% 15%}
    ${T} b{grid-column:2;grid-row:1;align-self:end;min-width:0;font:800 16px/1.2 Montserrat,sans-serif!important;text-transform:none;overflow-wrap:anywhere}
    ${T} small{grid-column:2;grid-row:2;align-self:start;min-width:0;margin:2px 0 0;font-size:13px;color:#61708a;opacity:1}
    ${T} .pt{grid-column:1/-1;grid-row:3;margin-top:10px;font:800 28px/1.1 Montserrat,sans-serif!important}
    ${T} .pt span{margin-left:6px;font:600 13px 'Source Sans 3',sans-serif!important;color:#61708a;opacity:1}
    ${T} .pt span::after{content:' · 1°'}${T}:nth-child(2) .pt span::after{content:' · 2°'}${T}:nth-child(3) .pt span::after{content:' · 3°'}`;
  const C = P + ' .am-hall .am-champ';
  elenchi.textContent += `${C}{display:grid;grid-template-columns:auto minmax(0,1fr);grid-template-rows:auto auto auto 1fr;column-gap:12px;align-items:center;background:#fff;border:1px solid #e3e8ef;border-top:4px solid #c9d2de;border-radius:12px;padding:14px 16px;min-height:0;color:#101b2e}
    ${C}:nth-child(1){border-top-color:#f2c400}${C}:nth-child(2){border-top-color:#aeb8c8}${C}:nth-child(3){border-top-color:#d08a4a}
    ${C}:hover{color:#101b2e;border-color:#e0135c;transform:none;box-shadow:0 8px 20px rgba(14,27,45,.10)}
    ${C} .viso{grid-column:1;grid-row:1/3;width:56px;height:56px;border-radius:50%;background:#dde3ec;color:#0e1b2d;display:grid;place-items:center;font:800 18px Montserrat,sans-serif!important;border:3px solid #e0135c;overflow:hidden}
    ${C} .viso img{width:100%;height:100%;object-fit:cover;object-position:50% 15%}
    ${C} b{grid-column:2;grid-row:1;align-self:end;padding:0;font:800 16px Montserrat,sans-serif!important;overflow-wrap:anywhere}
    ${C} small{grid-column:2;grid-row:2;align-self:start;font-size:13px;color:#61708a;opacity:1}
    ${C} .am-n{grid-column:1/-1;grid-row:3;position:static;margin-top:10px;font:800 28px/1.1 Montserrat,sans-serif!important;color:#101b2e}
    ${C} .am-n::after{content:attr(data-unita);margin-left:6px;font:600 13px 'Source Sans 3',sans-serif;color:#61708a}
    ${C} .am-chips{grid-column:1/-1;grid-row:4;align-self:end;margin:0;padding-top:8px}
    ${C} .am-chips i{background:#f3f5f8;border:1px solid #e3e8ef;color:#56657e;font-size:12px}`;
  document.head.appendChild(elenchi);
  const font = document.createElement('link'); font.rel = 'stylesheet';
  font.href = 'https://fonts.googleapis.com/css2?family=Montserrat:wght@600;700;800&family=Source+Sans+3:wght@400;600;700&display=swap';
  document.head.appendChild(font);

  // un solo tasto «Segui» (la stella): con l'accesso si segue dall'account, con le notifiche; senza, si salva nel browser.
  // I preferiti gia salvati nel browser restano dove sono.
  const utente = () => (typeof authUser === 'function' ? authUser() : null);
  const insieme = tipo => (typeof _userFollows !== 'undefined' ? _userFollows[tipo === 'team' ? 'teams' : 'atleti'] : null);
  const segue = (tipo, id) => (typeof isWatched === 'function' && isWatched(id)) || !!(utente() && insieme(tipo)?.has(id));
  const caricaSeguiti = async () => { if (utente() && typeof _loadFollows === 'function') await _loadFollows(); };
  const inCorso = new Set();
  async function segui(tipo, id, cognome, nome) {
    if (inCorso.has(id)) return;
    inCorso.add(id);
    try {
      if (utente()) {
        const mostrato = segue(tipo, id), prima = typeof _userFollows !== 'undefined' ? _userFollows : null;
        await caricaSeguiti();
        if (typeof _userFollows !== 'undefined' && _userFollows === prima) throw new Error('Non riesco a leggere chi segui, riprova');
        // l'elenco appena letto dice altro da quello che si vedeva: si aggiorna il tasto senza invertire nulla
        if (segue(tipo, id) !== mostrato) { showToast(mostrato ? 'Non lo seguivi già più' : '★ Lo segui già', 'info'); return; }
      }
      let attivo = !segue(tipo, id);
      const nell = !!(utente() && insieme(tipo)?.has(id));
      if (utente() && attivo !== nell) {
        const r = await apiCall(`/follow/${tipo}/${encodeURIComponent(id)}`, { method: 'POST' });
        attivo = !!r.following;
        insieme(tipo)?.[attivo ? 'add' : 'delete'](id);
      }
      if (isWatched(id) !== attivo) { if (tipo === 'team') window.toggleWatchTeam(id); else window.toggleWatch(id, cognome, nome); }
      showToast(!attivo ? 'Non lo segui più' : utente() ? '★ Ora lo segui: riceverai le notifiche' : '★ Salvato in questo browser. Accedi per ricevere le notifiche', 'info');
    } catch (e) { showToast(e.message || 'Non riuscito, riprova', 'error'); }
    finally { inCorso.delete(id); }
  }

  // la pagina nascosta del sito non va tradotta: le pagine nuove ne leggono i testi (e vengono tradotte per conto loro)
  const nascosta = /\bn-pagina-(squadra|calendario|gara|risultati|generica|atleta|home)\b/;
  const proteggi = () => { if (!nascosta.test(document.documentElement.className)) return; for (const m of document.querySelectorAll('#app main:not(.notranslate)')) if (!m.closest('[id^="n-"]')) { m.classList.add('notranslate'); m.setAttribute('translate', 'no'); } };
  const app_ = document.getElementById('app');
  if (app_) new MutationObserver(proteggi).observe(app_, { childList: true });
  new MutationObserver(proteggi).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

  if (typeof window.getEntityOverrides === 'function') {
    const vera = window.getEntityOverrides, aperte = new Map();
    window.getEntityOverrides = (tipo, id) => {
      const k = tipo + ':' + id;
      if (!aperte.has(k)) aperte.set(k, Promise.resolve(vera(tipo, id)).finally(() => aperte.delete(k)));
      return aperte.get(k);
    };
  }

  // ---------- passaggio da una pagina all'altra ----------
  // Il sito disegna subito la sua pagina e quella nuova arriva un attimo dopo: nel frattempo la vecchia resta coperta.
  const MEZZE = /^\/(cerca|record|regolamento|privacy|login|reset-password|register|completa-profilo|profilo|messaggi|redazione|articoli|articolo|forma|road-to-pro)(\/|$)|^\/statistiche\/(stagione|(ELI|JUN|AL|ES1|ES2)_[MF])\/?$/;
  const dove = () => (location.hash.startsWith('#/') ? location.hash.slice(1).split('?')[0] : location.pathname);
  // pagine che condividono la stessa pagina nuova hanno la stessa chiave: li non si copre nulla
  function chiave() {
    const p = dove(), s = p.split('/').filter(Boolean);
    if (!s.length) return 'home';
    if (MEZZE.test(p)) return 'mezza/' + s.join('/');
    if (s[0] === 'atleta' || s[0] === 'gara' || s[0] === 'gara-storia') return s.slice(0, 2).join('/');
    if (s[0] === 'team' && s[1] && !/^(M|F)$/.test(s[1])) return 'squadra/' + s[1];
    return s[0];
  }
  const html = document.documentElement;
  const schermo = document.getElementById('attesa-pagina');
  const messaggio = schermo.querySelector('span');
  const riprova = schermo.querySelector('button');
  const principale = () => app_?.querySelector(':scope > main');
  const tutte = () => [...document.querySelectorAll('[id^="n-"][id$="-pagina"]')];
  let pagina_ = '', attesa_ = 0, ritardo_ = 0;
  function scopri() {
    clearInterval(attesa_);
    clearTimeout(ritardo_);
    html.classList.remove('n-cambio', 'ics-attesa-pagina');
  }
  function attesa(k) {
    const tipo = k.split('/')[0];
    return {
      home: 'home', risultati: 'risultati', calendario: 'calendario', squadra: 'squadra', mezza: 'sito',
      atleta: 'atleta', gara: 'gara', 'gara-storia': 'gara',
      classifica: 'generica', atleti: 'generica', team: 'generica', gare: 'generica',
      albo: 'generica', media: 'generica', statistiche: 'generica', comparatore: 'generica',
    }[tipo];
  }
  function copri(forza = false) {
    const k = chiave();
    if (k === pagina_ && forza !== true) return;
    const iniziale = !pagina_ && html.classList.contains('ics-attesa-pagina');
    const prima = forza === true ? null : principale();
    pagina_ = k;
    clearInterval(attesa_);
    clearTimeout(ritardo_);
    tutte().forEach(h => h.toggleAttribute('data-n-vecchio', h.dataset.nPer !== k && h.id !== 'n-sito-pagina'));
    html.classList.add('n-cambio');
    messaggio.textContent = 'Caricamento pagina…';
    riprova.hidden = true;
    if (!iniziale && !html.classList.contains('ics-attesa-pagina')) {
      ritardo_ = setTimeout(() => html.classList.add('ics-attesa-pagina'), 180);
    }
    const inizio = Date.now();
    attesa_ = setInterval(() => {
      const main = principale();
      const mainPronto = main && main !== prima;
      const tipo = attesa(pagina_);
      const pronta = tutte().some(h => {
        const sito = h.id === 'n-sito-pagina';
        if (sito ? !mainPronto : h.dataset.nPer !== pagina_ || h.id !== 'n-' + tipo + '-pagina') return false;
        const r = h.shadowRoot?.querySelector('.radice');
        return r && !r.querySelector('#corpo > .attesa') && h.getBoundingClientRect().height > 0 && getComputedStyle(r).visibility !== 'hidden';
      });
      if (pronta || (mainPronto && !tipo)) return scopri();
      if (Date.now() - inizio < 20000) return;
      if (mainPronto) return scopri();
      messaggio.textContent = 'La pagina sta impiegando più del previsto.';
      riprova.hidden = false;
    }, 40);
  }
  const vera = history.pushState;
  history.pushState = function (...a) { const r = vera.apply(this, a); copri(); return r; };
  const cambia = history.replaceState;   // cambi di indirizzo della stessa pagina (nomi leggibili, schede unite)
  history.replaceState = function (...a) {
    const r = cambia.apply(this, a), prima = pagina_;
    pagina_ = chiave();
    tutte().forEach(h => { if (h.dataset.nPer === prima) h.dataset.nPer = pagina_; });
    return r;
  };
  // in cattura: prima che il sito ridisegni, cosi la pagina nuova appena creata non viene presa per vecchia
  addEventListener('popstate', copri, true); addEventListener('hashchange', copri, true);
  // il sito ridisegna la stessa pagina (dati arrivati, indirizzo riscritto): se quella nuova per un attimo non c'e, si ricopre
  let cera = false;
  new MutationObserver(() => {
    const c_e = /\bn-pagina-/.test(document.documentElement.className);
    if (cera && !c_e && !html.classList.contains('n-cambio')) copri(true);
    cera = c_e;
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  copri(true);

  // pannello admin (29/11): il contenuto resta quello di sempre, ma con la testata nuova al posto della barra vecchia;
  // si entra e si esce senza ricaricare la pagina
  let testataAdmin = null;
  const stileAdmin = document.createElement('style');
  stileAdmin.textContent = 'html.n-admin-testata body>#navbar{display:none!important}html.n-admin-testata body,html.n-admin-testata #app{padding-top:0!important}#n-admin-testata{position:sticky;top:0;z-index:1000}#n-admin-testata[hidden]{display:none}';
  document.head.appendChild(stileAdmin);
  function admin() {
    const si = /^\/admin(\/|$)/.test(dove());
    document.documentElement.classList.toggle('n-admin-testata', si);
    if (si) {
      if (!testataAdmin) {
        const { ospite, radice } = crea('n-admin-testata', [], '');
        testataAdmin = ospite;
        radice.addEventListener('click', ev => clic(ev, radice));
        // solo la testata: niente altezza minima e sfondo delle pagine nuove
        const solo = document.createElement('style');
        solo.textContent = ':host{display:block}.radice,#corpo{min-height:0!important;height:auto!important;background:none!important;padding:0!important;margin:0!important}';
        radice.appendChild(solo);
      }
      const r = testataAdmin.shadowRoot;
      r.getElementById('corpo').innerHTML = testata('admin');
      r.querySelector('.radice').style.visibility = 'visible';
      nonLetti();
    }
    if (testataAdmin) testataAdmin.hidden = !si;
  }
  addEventListener('popstate', admin); addEventListener('hashchange', admin);
  const veraAdmin = history.pushState;
  history.pushState = function (...a) { const r = veraAdmin.apply(this, a); admin(); return r; };
  admin();

  // il titolo a cui si riferisce il tasto «rimuovi» del sito
  const nomeTitolo = x => { const c = x.closest('.ttl-chip') || x.previousElementSibling; return String(c?.title || c?.textContent || 'titolo').replace('✕', '').replace(/\s+/g, ' ').trim(); };

  const idTitolo = x => (String(x.getAttribute('onclick') || '').match(/adminDeleteRegionalTitle\((\d+)\)/) || [])[1] || '';

  // ciclocross: la stagione va da settembre a febbraio e si scrive 2026/27 (come nella testata della squadra)
  const annoCx = y => /^\d{4}$/.test(String(y)) ? `${y}/${String(+y + 1).slice(2)}` : String(y || '');
  window.ICSN = { annoCx, nomeTitolo, idTitolo, e_, testata, clic, crea, segue, segui, caricaSeguiti };
})();
