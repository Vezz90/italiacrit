/* ICS - HOME sul mockup G approvato (stile di impatto + vecchia pagina Statistiche): apertura con foto vera,
   selettore specialita/sesso/categoria agganciato in alto e tutti i riquadri che cambiano con lui (anteprima locale).
   I dati arrivano da home-dati.js; testata, ricerca e navigazione sono quelle comuni. */
(function () {
  'use strict';
  const { e_ } = window.ICSN;
  const fmt = new Intl.NumberFormat('it-IT');
  const num = v => (typeof v === 'number' ? fmt.format(v) : '—');
  const MESI = 'Gen Feb Mar Apr Mag Giu Lug Ago Set Ott Nov Dic'.split(' ');
  const CATEGORIE = [['ES1', 'Esordienti 1° anno'], ['ES2', 'Esordienti 2° anno'], ['AL', 'Allievi'], ['JUN', 'Juniores'], ['ELI', 'Elite-U23']];
  const data = d => (d ? new Intl.DateTimeFormat('it-IT', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z')) : '');
  let ospite = null, radice = null, dentro = null, S = null, H = null;
  let genere = 'tutte', categoria = '', ordine = { atleti: 'punti', squadre: 'punti' }, quantiGrandi = 8, giro = 0, chiave = '', preparata = '', identita = null, fotoDi = null, inVista = null;
  const aperta = () => {
    const h = location.hash;
    if (h.startsWith('#/')) return h === '#/';
    return location.pathname === '/' || location.pathname === '/index.html';
  };
  const cx = () => typeof globalData !== 'undefined' && globalData?.meta?.disciplina === 'ciclocross';


  // ---------- pezzi ----------
  const iniziali = n => String(n || '').trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('');
  const media = (url, nome, tipo = '', credito = '', attr = '') => `<div class="media ${tipo}" ${attr}><span class="initials" aria-hidden="true">${e_(iniziali(nome))}</span>${url ? `<img src="${e_(url)}" alt="" ${tipo === 'hero-media' ? '' : 'loading="lazy"'}>${credito ? `<small class="credit">Foto · ${e_(credito)}</small>` : ''}` : ''}</div>`;
  const nome = n => `<span translate="no">${e_(n)}</span>`;
  const titolo = (t, etichetta, href) => `<div class="heading"><h2>${t}</h2>${href ? `<a href="${e_(href)}">${etichetta} <span aria-hidden="true">↗</span></a>` : ''}</div>`;
  const vuoto = (t = 'Dati non disponibili per questa selezione.') => `<p class="empty">${t}</p>`;
  const scheda = (tipo, id) => (tipo === 'atleta' ? '/atleta/' : '/team/') + encodeURIComponent(id);
  const interruttore = () => [['tutte', 'Tutti'], ['M', 'Uomini'], ['F', 'Donne']].map(([k, n]) => `<button type="button" data-genere="${k}" aria-pressed="${genere === k}">${n}</button>`).join('');
  const hrefClassifica = (tipo = '') => (S && S.codici.length === 1 ? `/classifica/${S.codici[0]}${tipo}` : '/classifica');

  // l'apertura presenta il sito: testi e numeri non cambiano coi filtri, le foto seguono la specialita
  function apertura() {
    const I = identita;
    return `<div class="media hero-media" aria-hidden="true"></div>
      <div class="wrap hero-copy">
        <span class="tricolore" aria-hidden="true"></span>
        <h1 translate="no"><span>Italia Cycling</span> <span>Stats</span></h1>
        <p class="hero-meta"><span>Il ciclismo italiano scrive la storia.</span> <span>Noi la custodiamo.</span></p>
        ${I ? `<dl class="archivio">${[[I.gare, `gare ${I.dal}–${I.al}`], [I.atleti, 'atleti in archivio'], [I.squadre, 'nomi di squadra'], [I.stagioni, 'stagioni di strada']].map(([v, t]) => `<div><dt>${t}</dt><dd>${num(v)}</dd></div>`).join('')}</dl>` : ''}
      </div>`;
  }
  const stagione = () => `<div class="season"><div><p class="eyebrow">${S.cx ? 'Ciclocross' : 'Strada'}</p><h2>${e_(S.etichetta)}</h2><small>Le gare sono contate per categoria.</small></div>
    ${[[S.numeri.gare, 'Gare'], [S.numeri.atleti, 'Atleti'], [S.numeri.squadre, 'Squadre'], [S.numeri.vincitori, 'Vincitori'], ...(S.numeri.chilometri ? [[S.numeri.chilometri, 'Chilometri']] : [])].map(([v, t]) => `<div class="metric"><strong>${num(v)}</strong><span>${t}</span></div>`).join('')}</div>`;

  function riquadroPrimi(tipo) {
    const squadre = tipo === 'squadre', o = ordine[tipo];
    const l = o === 'vittorie' ? (squadre ? S.piuVittorieSq : S.piuVittorie) : (squadre ? S.squadre : S.atleti);
    const metrica = o === 'vittorie' ? 'vittorie' : 'punti', unita = o === 'vittorie' ? 'vitt.' : 'pt', che = squadre ? 'team' : 'atleta';
    return `<article class="panel">${titolo(squadre ? 'Squadre' : 'Atleti', 'Vedi tutto', squadre ? hrefClassifica('/team') : hrefClassifica())}
      <div class="seg rank-tabs" role="group">${[['punti', 'Per punti'], ['vittorie', 'Più vittorie']].map(([k, n]) => `<button type="button" data-ordine="${tipo}:${k}" aria-pressed="${o === k}">${n}</button>`).join('')}</div>
      ${l.length ? `<div class="podium ${squadre ? 'loghi' : ''}">${l.slice(0, 3).map((a, i) => `<a href="${scheda(che, a.id)}">${media('', a.nome, '', '', `data-foto="${che}:${e_(a.id)}"`)}<span class="medal medal-${i}">${i + 1}</span>
        <span class="podium-copy"><strong translate="no">${e_(a.nome)}</strong><small>${e_(squadre ? a.categoria || '' : a.categoria)}</small><b>${num(a[metrica])} ${unita}</b></span></a>`).join('')}</div>
        ${l.length > 3 ? `<ol class="rows">${l.slice(3).map((a, i) => `<li><span class="place">${i + 4}</span><a href="${scheda(che, a.id)}"><strong translate="no">${e_(a.nome)}</strong><small>${e_(squadre ? a.categoria || '' : a.squadra)}</small></a><span class="score"><b>${num(a[metrica])}</b><small>${unita}</small></span></li>`).join('')}</ol>` : ''}` : vuoto()}</article>`;
  }
  function riquadroMosse(su) {
    const lista = (l, che) => (l.length ? `<ol class="rows">${l.map(x => `<li><span class="salto ${su ? 'su' : 'giu'}">${su ? '▲' : '▼'}${Math.abs(x.salto)}</span><a href="${scheda(che, x.id)}"><strong translate="no">${e_(x.nome || x.id)}</strong><small>${e_(x.categoria)}</small></a><span class="score"><b>${x.a}°</b><small>era ${x.da}°</small></span></li>`).join('')}</ol>` : vuoto(su ? 'Nessuna salita nel periodo.' : 'Nessuna discesa nel periodo.'));
    const a = su ? S.mosseAtleti.su : S.mosseAtleti.giu, t = su ? S.mosseSquadre.su : S.mosseSquadre.giu;
    return `<article class="panel mosse ${su ? 'su' : 'giu'}">${titolo(su ? 'In crescita' : 'In calo')}<p class="sub">Posizioni ${su ? 'guadagnate' : 'perse'} in classifica negli ultimi 14 giorni di gare${S.finoAl ? ', fino al ' + e_(data(S.finoAl)) : ''}</p>
      <div class="due"><div><h3>Atleti</h3>${lista(a, 'atleta')}</div><div><h3>Squadre</h3>${lista(t, 'team')}</div></div></article>`;
  }
  function riquadroLeader(squadre) {
    const ORD = ['ELI_M', 'JUN_M', 'AL_M', 'ES2_M', 'ES1_M', 'ELI_F', 'JUN_F', 'AL_F', 'ES2_F', 'ES1_F'];
    const l = [...(squadre ? S.leaderSq : S.leader)].sort((a, b) => ORD.indexOf(a.codice) - ORD.indexOf(b.codice));
    const che = squadre ? 'team' : 'atleta';
    const lista = righe => `<ol class="rows">${righe.map(a => `<li>${categoria ? `<span class="place">${a.posizione}</span>` : media('', a.nome, 'mini', '', `data-foto="${che}:${e_(a.id)}"`)}<a href="${scheda(che, a.id)}"><strong translate="no">${e_(a.nome)}</strong><small>${e_(a.categoria)}${!squadre && a.squadra ? ' · ' + e_(a.squadra) : ''}</small></a><span class="score"><b>${num(a.punti)}</b><small>pt</small></span></li>`).join('')}</ol>`;
    const nome = categoria ? (squadre ? 'Prime 10 squadre' : 'Primi 10 atleti') : (squadre ? 'Squadre leader per categoria' : 'Leader per categoria');
    const entrambi = categoria && S.codici.length > 1;
    const contenuto = entrambi ? [['M', 'Uomini'], ['F', 'Donne']].map(([g, label]) => {
      const perSesso = l.filter(a => a.codice.endsWith('_' + g));
      return perSesso.length ? `<h3>${label}</h3>${lista(perSesso)}` : '';
    }).join('') : lista(l);
    return `<article class="panel leader">${titolo(nome, 'Classifiche', hrefClassifica(squadre ? '/team' : ''))}
      ${l.length ? contenuto : vuoto()}</article>`;
  }
  const classifiche = () => `${titolo('Classifiche della stagione')}<div class="ranking-grid">${riquadroPrimi('atleti')}${riquadroPrimi('squadre')}${riquadroLeader(false)}${riquadroLeader(true)}${riquadroMosse(true)}${riquadroMosse(false)}</div>`;

  function primoPiano() {
    const a = S.atleti[0], t = S.squadre[0];
    return `<div class="spot-grid">${[['Atleta in primo piano', a, 'atleta', 'Scheda atleta'], ['Squadra in primo piano', t, 'team', 'Scheda squadra']].filter(x => x[1]).map(([eti, x, che, link]) => `<article class="spot ${che}">
      ${media('', x.nome, '', '', `data-foto="${che}:${e_(x.id)}"`)}<div class="spot-copy"><p class="eyebrow">${eti}</p><h2 translate="no">${e_(x.nome)}</h2><p>${nome(che === 'team' ? x.categoria : x.squadra)}</p>
      <p class="spot-stats"><b>${num(x.punti)}</b> punti <span>·</span> <b>${num(x.vittorie)}</b> vittorie</p><a href="${scheda(che, x.id)}">${link} →</a></div></article>`).join('')}</div>`;
  }
  const cifre = () => {
    const ordineMesi = S.cx ? [8, 9, 10, 11, 0, 1] : [...Array(12).keys()];
    const max = Math.max(1, ...S.mesi), maxR = Math.max(1, ...S.regioni.map(r => r[1]));
    const barre = l => `<ul class="bars">${l.map(([r, n]) => `<li><span>${e_(r)}</span><span class="track" aria-hidden="true"><i style="--bar:${100 * n / maxR}%"></i></span><b>${num(n)}</b></li>`).join('')}</ul>`;
    return `${titolo('Le gare in cifre')}<div class="stats-grid"><article class="panel">${titolo('Gare per mese')}<ol class="columns" aria-label="Gare per mese">${ordineMesi.map(i => `<li title="${MESI[i]}: ${S.mesi[i]} gare"><span class="col-value">${S.mesi[i]}</span><span class="column" aria-hidden="true"><i style="--bar:${100 * S.mesi[i] / max}%"></i></span><small>${MESI[i]}</small></li>`).join('')}</ol></article>
      <article class="panel">${titolo('Gare per regione')}${S.regioni.length ? barre(S.regioni.slice(0, 7)) + (S.regioni.length > 7 ? `<details><summary>Altre regioni</summary>${barre(S.regioni.slice(7))}</details>` : '') : vuoto()}</article></div>`;
  };
  function storia() {
    if (H === null) return `<div class="history"><p class="eyebrow">Archivio</p>${titolo('La storia')}<p class="scope">Raccolgo gli anni passati…</p></div>`;
    if (!H) return '';
    const max = Math.max(1, ...H.perAnno.map(x => x[1] || 0));
    const corto = y => (String(y).includes('-') ? String(y).slice(2) : "'" + String(y).slice(2));
    const volte = H.albo.piuVolte, altri = H.albo.altri;
    const albo = volte.length || altri.length ? `<div class="scorre">${volte.length ? `<h4>Chi l’ha vinta più volte</h4><ul class="archive-list">${volte.map(v => `<li><b class="volte">${v.anni.length}×</b><a href="${scheda('atleta', v.id)}"><strong translate="no">${e_(v.nome)}</strong><small>${e_(v.anni.slice().sort().join(' · '))}</small></a></li>`).join('')}</ul>` : ''}
      ${altri.length ? `<h4>${volte.length ? 'Gli altri campioni' : 'I campioni'}</h4><ul class="archive-list">${altri.map(([y, id, n, sq]) => `<li><b>${e_(y)}</b><a href="${scheda('atleta', id)}"><strong translate="no">${e_(n)}</strong><small translate="no">${e_(sq)}</small></a></li>`).join('')}</ul>` : ''}</div>` : vuoto();
    return `<div class="history"><p class="eyebrow">Italia Cycling Stats · Archivio</p>${titolo('La storia' + (H.dal ? ' dal ' + e_(H.dal) : ''), 'Vedi albo completo', '/albo')}<p class="scope">${e_(S.etichetta)} · ${e_(H.nota || '')}</p>
      <div class="history-grid"><article class="anni-gare"><h3>Gare per anno</h3><ol class="columns fitte" aria-label="Gare per anno">${H.perAnno.map(([y, n]) => `<li title="${e_(y)}: ${n == null ? 'dato non disponibile' : n + ' gare'}"><span class="col-value">${n == null ? '' : n}</span><span class="column ${n == null ? 'nd' : ''}" aria-hidden="true"><i style="--bar:${100 * (n || 0) / max}%"></i></span><small>${e_(corto(y))}</small></li>`).join('')}</ol>${H.perAnno.some(x => x[1] == null) ? '<p class="sub">Colonne tratteggiate: anni senza dati in archivio.</p>' : ''}</article>
        <article><h3>Albo dei campioni</h3>${albo}</article>
        <article><h3>Più vittorie in gara</h3>${H.plurivittoriosi.length ? `<ol class="rows scorre">${H.plurivittoriosi.map((p, i) => `<li><span class="place">${i + 1}</span><a href="${scheda('atleta', p.id)}"><strong translate="no">${e_(p.nome)}</strong></a><span class="score"><b>${num(p.vittorie)}</b><small>vitt.</small></span></li>`).join('')}</ol>` : vuoto()}</article></div></div>`;
  }
  function grandi() {
    const l = S.grandi;
    return `<div class="feature-heading"><p class="eyebrow">${genere === 'tutte' && !categoria ? 'Da ×3 per Juniores ed Elite-U23, da ×2 per Esordienti e Allievi' : /^(JUN|ELI)$/.test(categoria) ? 'Gare a punteggio ×3' : categoria ? 'Gare a punteggio ×2 e ×3' : 'Le gare che valgono di più'}</p>${titolo('I grandi appuntamenti')}</div>
      ${l.length ? `<div class="champ-grid">${l.slice(0, quantiGrandi).map(c => `<a class="champ" href="${e_(c.href)}">${media(c.foto?.url, c.vincitore, '', c.foto?.credito)}<span class="molt">×${c.molt}</span>
        <span class="champ-copy"><span class="tricolore" aria-hidden="true"></span><small>${e_(c.categoria)} · ${e_(data(c.data))}</small><h3 translate="no">${e_(c.vincitore)}</h3><p translate="no">${e_(c.gara)}</p></span></a>`).join('')}</div>
        ${l.length > quantiGrandi ? `<button type="button" class="ancora" data-altri>Mostra altre gare (${l.length - quantiGrandi})</button>` : ''}` : vuoto('Nessuna gara di questo valore con i risultati.')}`;
  }
  function fondo() {
    const p = S.prossime.slice(0, 4);
    return `<section>${titolo('Prossime gare', 'Calendario completo', '/calendario')}<div class="calendar-grid">${p.length ? p.map(r => `<article><small>${String(r.data).endsWith('-12-31') ? 'Data da confermare' : e_(data(r.data))}</small><strong translate="no">${e_(r.nome)}</strong><span translate="no">${e_([r.luogo, r.categoria].filter(Boolean).join(' · '))}</span></article>`).join('') : vuoto('Nessuna gara in programma per questa selezione.')}</div></section>
      <section>${titolo('Video', 'Tutti i video', '/media/video')}<div class="video-grid">${S.video.length ? S.video.map(v => `<button type="button" class="video" data-guarda="${e_(v.id)}"><span class="coper"><img loading="lazy" src="https://i.ytimg.com/vi/${e_(v.id)}/hqdefault.jpg" alt=""><i aria-hidden="true">▶</i></span><strong translate="no">${e_(v.titolo)}</strong><small>${v.diretta ? 'Diretta · ' : ''}${e_([data(v.quando), v.canale].filter(Boolean).join(' · '))}</small></button>`).join('') : vuoto('Nessun video per questa categoria.')}</div></section>
      <aside class="join"><div><h2>Entra nella community ICS</h2><p>Segui atleti e squadre, aggiungi foto e video delle tue gare.</p></div><a class="cta" href="${typeof authUser === 'function' && authUser() ? '/profilo' : '/register'}">${typeof authUser === 'function' && authUser() ? 'Il tuo profilo' : 'Iscriviti'} →</a></aside>`;
  }
  const selettore = () => {
    const disc = window.cxSetMode ? `<div class="seg" role="group" aria-label="Disciplina">${[['strada', 'Strada'], ['ciclocross', 'Ciclocross']].map(([k, n]) => `<button type="button" data-disc="${k}" aria-pressed="${(k === 'ciclocross') === cx()}">${n}</button>`).join('')}</div>` : '';
    const opzioni = g => CATEGORIE.map(([k, n]) => `<option value="${k}_${g}" ${categoria === k && genere === g ? 'selected' : ''}>${k === 'AL' && g === 'F' ? 'Allieve' : n}${genere === 'tutte' && g === 'F' ? ' Donne' : ''}</option>`).join('');
    return `<div class="wrap filter-inner">${disc}<div class="seg" role="group" aria-label="Sesso">${interruttore()}</div>
      <label class="category">Categoria <select data-categoria><option value="">Tutte le categorie</option>${genere === 'tutte' ? `<optgroup label="Uomini">${opzioni('M')}</optgroup><optgroup label="Donne">${opzioni('F')}</optgroup>` : opzioni(genere)}</select></label></div>`;
  };

  // ---------- disegno ----------
  const q = id => dentro.getElementById(id);
  function foto() {
    dentro.querySelectorAll('[data-foto]').forEach(async el => {
      const [tipo, id] = [el.dataset.foto.slice(0, el.dataset.foto.indexOf(':')), el.dataset.foto.slice(el.dataset.foto.indexOf(':') + 1)];
      try {
        const o = await getEntityOverrides(tipo, id), u = tipo === 'team' ? o.logo_url || o.photo_url : o.photo_url;
        if (!u || !el.isConnected || el.querySelector('img')) return;
        const i = new Image(); i.alt = ''; i.src = mediaUrl(u); i.onerror = () => i.remove(); el.appendChild(i);
      } catch (e) { /* restano le iniziali */ }
    });
  }
  function disegna() {
    if (!q('hero').childElementCount) q('hero').innerHTML = apertura();
    q('filtro').innerHTML = selettore(); q('season').innerHTML = stagione();
    q('classifiche').innerHTML = classifiche(); q('primo').innerHTML = primoPiano(); q('cifre').innerHTML = cifre(); q('storia').innerHTML = storia(); q('grandi').innerHTML = grandi(); q('fondo').innerHTML = fondo();
    dentro.querySelectorAll('img').forEach(i => i.addEventListener('error', () => { i.parentElement?.querySelector('.credit')?.remove(); i.remove(); }, { once: true }));
    foto();
  }
  function fotoApertura() {
    const mio = ospite, disciplina = cx();
    if (fotoDi === disciplina) return;
    fotoDi = disciplina;
    window.ICSHomeDati.identita().then(i => {
      if (ospite !== mio || cx() !== disciplina) return;
      identita = i; inVista = null; q('hero').innerHTML = apertura();
      prossimaFoto();
    }).catch(e => { fotoDi = null; console.warn('[home] apertura', e); });
  }
  // ---------- il giro delle foto ----------
  // Una della stagione in corso, una di un anno passato, e cosi via: gli anni a turno, poi si ricomincia con altre foto.
  // Il browser ricorda dove si e arrivati, quindi a ogni visita si parte da una foto nuova.
  const sparsa = l => l.map(x => { let h = 0; for (const c of x.url) h = (h * 31 + c.charCodeAt(0)) | 0; return [h, x]; }).sort((a, b) => a[0] - b[0]).map(x => x[1]);
  function posto(disciplina) {
    const nome = 'ics-apertura-' + disciplina;
    let n = NaN;
    try { n = parseInt(localStorage.getItem(nome), 10); } catch (e) { /* senza memoria si parte a caso */ }
    if (!(n >= 0)) n = Math.floor(Math.random() * 100000);
    try { localStorage.setItem(nome, n + 1); } catch (e) { /* pazienza */ }
    return n;
  }
  function scelta(n) {
    const ora = identita.ordinate || (identita.ordinate = sparsa(identita.foto || [])), anni = identita.archivio || [];
    if (!anni.length) return ora[n % ora.length];
    const m = Math.floor(n / 2);
    if (n % 2 === 0 && ora.length) return ora[m % ora.length];
    const l = anni[m % anni.length];
    return l[Math.floor(m / anni.length) % l.length];
  }
  function prossimaFoto(salti = 0) {
    const box = dentro?.querySelector('#hero .hero-media');
    if (!box || !identita || salti > 5 || !((identita.foto || []).length + (identita.archivio || []).length)) return;
    const disciplina = fotoDi ? 'ciclocross' : 'strada', f = scelta(posto(disciplina)), img = new Image();
    inVista = img; img.alt = '';
    img.onload = () => {
      if (inVista !== img || !box.isConnected) return;
      const vecchie = [...box.children];
      box.appendChild(img);
      const nota = f.nota ? Object.assign(document.createElement('span'), { className: 'credit', textContent: f.nota }) : null;
      if (nota) box.appendChild(nota);
      requestAnimationFrame(() => requestAnimationFrame(() => { img.classList.add('ora'); vecchie.forEach(v => v.classList.remove('ora')); }));
      vecchie.filter(v => v.tagName !== 'IMG').forEach(v => v.remove());
      setTimeout(() => vecchie.forEach(v => v.remove()), 1300);
    };
    img.onerror = () => prossimaFoto(salti + 1);
    img.src = f.url;
  }
  async function carica() {
    if (!ospite) return;
    fotoApertura();
    const mio = ++giro, k = [cx(), genere, categoria, globalData.resultsRaw.length].join('|');
    chiave = k; preparata = '';
    dentro.querySelector('.corpo').classList.add('attesa-dati');
    try {
      const nuovo = await window.ICSHomeDati.sezione(genere, categoria);
      if (mio !== giro || !ospite) return;
      S = nuovo; H = null; preparata = k;
      disegna();
      dentro.querySelector('.corpo').classList.remove('attesa-dati');
      const s = await window.ICSHomeDati.storia(genere, categoria).catch(err => { console.warn('[home] storia', err); return false; });
      if (mio !== giro || !ospite) return;
      H = s || false; q('storia').innerHTML = storia();
      salvaIstantanea(mio);
    } catch (err) {
      console.error('[home]', err);
      if (mio !== giro || !ospite) return;
      dentro.querySelector('.corpo').classList.remove('attesa-dati');
      q('season').innerHTML = '<p class="empty" role="alert">Non sono riuscito a preparare i dati. <button type="button" data-riprova>Riprova</button></p>';
    }
  }

  // Copia della home (05/12/2026): all'apertura successiva index.html la mostra subito, mentre il sito prepara quella
  // aggiornata (su telefono il calcolo dei dati richiede molti secondi). Solo la home di partenza: strada, tutti, tutte.
  function salvaIstantanea(mio) {
    if (cx() || genere !== 'tutte' || categoria) return;
    setTimeout(() => {
      if (mio !== giro || !ospite || !dentro) return;
      try {
        const testo = x => x.innerHTML.replace(/<dialog[\s\S]*?<\/dialog>/g, '');
        const u = typeof authUser === 'function' ? authUser() : null;
        const copia = { v: window.ICS_NUOVO_V, chi: u ? `${u.id}|${u.role}` : '', quando: Date.now(), a: testo(radice), b: testo(dentro) };
        const json = JSON.stringify(copia);
        if (json.length < 1.5e6) localStorage.setItem('ics-home-copia', json); else localStorage.removeItem('ics-home-copia');
      } catch (e) { /* memoria piena o bloccata: niente copia */ }
    }, 3000);
  }

  function clic(ev) {
    const c = s => (ev.target.closest ? ev.target.closest(s) : null);
    if (c('[data-chiudi]')) return q('player').close();
    const v = c('[data-guarda]');
    if (v) { const p = q('player'); p.querySelector('div').innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.dataset.guarda)}?autoplay=1&rel=0" title="Video" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`; return p.showModal(); }
    const d = c('[data-disc]'); if (d) { if ((d.dataset.disc === 'ciclocross') !== cx()) { dentro.querySelector('.corpo').classList.add('attesa-dati'); window.cxSetMode(d.dataset.disc); } return; }
    const g = c('[data-genere]'); if (g) { genere = g.dataset.genere; if (genere === 'tutte') categoria = ''; quantiGrandi = 8; return carica(); }
    const o = c('[data-ordine]'); if (o) { const [t, k] = o.dataset.ordine.split(':'); ordine[t] = k; q('classifiche').innerHTML = classifiche(); return foto(); }
    if (c('[data-altri]')) { quantiGrandi += 8; q('grandi').innerHTML = grandi(); return; }
    if (c('[data-riprova]')) { window.ICSHomeDati.dimentica(); return carica(); }
    window.ICSN.clic(ev, dentro);
  }

  function crea() {
    ({ ospite, radice } = window.ICSN.crea('n-home-pagina', [], 'Carico la home…'));
    const main = document.querySelector('main');
    (main || document.body).after(ospite);
    radice.getElementById('corpo').innerHTML = `<style>.radice{min-height:0!important;visibility:visible!important}</style>${window.ICSN.testata('')}<div id="g-host"></div>`;
    radice.addEventListener('click', ev => window.ICSN.clic(ev, radice));
    dentro = radice.getElementById('g-host').attachShadow({ mode: 'open' });
    dentro.innerHTML = `<link rel="stylesheet" href="/nuovo/home-pagina.css${window.ICS_NUOVO_V ? '?v=' + window.ICS_NUOVO_V : ''}"><div class="corpo attesa-dati"><section id="hero" class="hero" aria-label="In evidenza"></section><div class="filter" id="filtro"></div>
      <div class="wrap content"><div id="season"><p class="empty">Preparo i dati della stagione…</p></div><section id="classifiche"></section><section id="primo"></section><section id="cifre"></section><section id="storia"></section><section id="grandi"></section><div id="fondo" class="content fondo"></div></div></div>
      <dialog id="player"><button type="button" data-chiudi>Chiudi ✕</button><div></div></dialog>`;
    dentro.addEventListener('click', clic);
    dentro.addEventListener('change', ev => {
      if (!ev.target.matches?.('select[data-categoria]')) return;
      const [k, g] = ev.target.value.split('_'); categoria = k; if (g) genere = g; quantiGrandi = 8; carica();
    });
    dentro.getElementById('player').addEventListener('close', () => { dentro.querySelector('#player div').innerHTML = ''; });
    window.ICSTraduci?.(dentro);
    document.documentElement.classList.add('n-pagina-home');
    window.scrollTo(0, 0);
    document.title = 'ICS — Italia Cycling Stats';
  }
  function chiudi() {
    if (ospite) ospite.remove();
    ospite = radice = dentro = null; chiave = ''; fotoDi = null; S = H = null; giro++;
    document.documentElement.classList.remove('n-pagina-home');
  }
  const stile = document.createElement('style');   // la home del sito resta nascosta; il contenitore non deve lasciare spazio
  stile.textContent = 'html.n-pagina-home #app{padding-top:0!important;margin-top:0!important}';
  document.head.appendChild(stile);
  function controlla() {
    if (!aperta()) return chiudi();
    if (typeof globalData === 'undefined' || !globalData || !window.ICSHomeDati) return;
    // si prende in carico solo la home vera, non la finestra d'ingresso
    const w = document.querySelector('main .hx-wrap');
    if (!ospite) { if (!w) return; crea(); }
    if (!ospite.isConnected) document.querySelector('main')?.after(ospite);
    const k = [cx(), genere, categoria, globalData.resultsRaw.length].join('|');
    if (k !== chiave) carica();
  }
  setInterval(() => {
    if (!dentro || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    prossimaFoto();
  }, 6000);
  addEventListener('popstate', () => controlla()); addEventListener('hashchange', () => controlla());
  setInterval(controlla, 700);
  controlla();
})();
