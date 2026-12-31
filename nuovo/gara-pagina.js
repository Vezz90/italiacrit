/* ICS - pagina GARA con la grafica della scheda atleta (anteprima locale).
   La pagina del sito (renderGara) viene disegnata nascosta: testata, classifica e informazioni si leggono e si
   ridisegnano; foto, video, cronaca, percorso, albo d'oro, elenchi e commenti sono i blocchi veri del sito, spostati
   qui dentro con i loro comandi. */
(function () {
  'use strict';
  const { e_ } = window.ICSN;
  let ospite = null, radice = null, involucro = null, scheda = '', firma = '', cronacaIntera = false, tutteFoto = false, cerca = '', scelta = 0, ultimo = Date.now(), percorso = '', vista = 'gen';
  const testo = n => n ? n.textContent.replace(/\s+/g, ' ').trim() : '';
  const SIGLE = new Set(['GP', 'ASD', 'MTB', 'U23', 'UC', 'GS', 'SC', 'II', 'III', 'IV']);
  const bello = s => String(s || '').toLowerCase().replace(/(^|[\s'’(\-./"“])([a-zà-ÿ0-9]+)/g, (m, x, y) => x + (SIGLE.has(y.toUpperCase()) ? y.toUpperCase() : y.charAt(0).toUpperCase() + y.slice(1))).replace(/\b(Di|Del|Della|Dei|Delle|E|Da|De|Al)\b/g, (m, _, i) => i ? m.toLowerCase() : m);
  const aperta = () => {
    const m = (location.pathname + location.hash).match(/\/(gara-storia|gara)\/([^/?#]+)/);
    return m ? (m[1] === 'gara-storia' ? 'storia:' : '') + decodeURIComponent(m[2]) : '';
  };
  const q = s => involucro ? involucro.querySelector(s) : null;
  const suo = s => (ospite && ospite.querySelector(s)) || q(s);   // un blocco puo essere ancora nella pagina o gia spostato qui

  // ---------- blocchi del sito mostrati dentro la pagina nuova ----------
  const BLOCCHI = [
    ['media', '#gara-results-panel > .comp-section'], ['gallerie', '#gara-media-gallery'], ['gallerieweb', '#gara-gallerie-web'], ['cronaca', '#gara-narrative-box'], ['estere', '#gara-pcs-ext'],
    ['albo', '#race-albo-doro'], ['percorso', '#race-route-box'], ['commenti', '#gara-comments-section'], ['iscritti', '#sl-panel-iscritti'], ['partenti', '#sl-panel-partenti']
  ];
  function sposta() {
    // campioni regionali non in classifica: il sito li segnala sopra la tabella (possono essere piu d'uno)
    involucro.querySelectorAll('.rc-out-banner').forEach((n, i) => { n.setAttribute('slot', 'campione' + i); ospite.appendChild(n); });
    for (const [nome, sel] of BLOCCHI) {
      const n = q(sel);
      if (!n) continue;
      const vecchio = [...ospite.children].find(x => x.getAttribute('slot') === nome);
      if (vecchio) vecchio.remove();
      n.setAttribute('slot', nome); n.dataset.nBlocco = nome;
      ospite.appendChild(n);
    }
    completaMedia();
    [...ospite.children].forEach(n => {
      if (/^(albo|iscritti|partenti)$/.test(n.getAttribute('slot') || '') && n.style.display === 'none') n.style.display = 'block';
    });
    // gli altri video stanno in un secondo riquadro del sito
    const altri = q('#gara-results-panel > .comp-section');
    if (altri) { ospite.querySelectorAll(':scope > [slot="altrivideo"]').forEach(n => n.remove()); altri.setAttribute('slot', 'altrivideo'); altri.dataset.nBlocco = 'altrivideo'; ospite.appendChild(altri); }
    // elenchi iscritti/partenti con altri nomi
    involucro.querySelectorAll('[id^="sl-panel-"]').forEach(n => { n.setAttribute('slot', n.id.replace('sl-panel-', '')); n.style.display = 'block'; ospite.appendChild(n); });
    // gara in programma: i riquadri del sito per foto, video e risultati inseriti dagli iscritti
    if (!q('#gara-results-panel') && !ospite.querySelector('[slot^="attesa"]')) {
      [...involucro.querySelectorAll(':scope > .card')].filter(c => !/Informazioni e Dettagli/i.test(c.textContent)).forEach((c, i) => { c.setAttribute('slot', 'attesa' + i); ospite.appendChild(c); });
    }
  }

  // ---------- classifica a squadre (cronometro a squadre, staffette): una riga per squadra e sotto i corridori ----------
  function aSquadre(td) {
    const [testata, ...sotto] = [...td.children];
    if (!testata) return null;
    const posto_ = testata.querySelector('.td-pos'), link = testata.querySelector('a[href*="/team/"]'), nome = link || testata.querySelector('.sq-team');
    const destra = testata.lastElementChild, comandi = [...testata.querySelectorAll('button')];
    const corridori = sotto.map(d => {
      const a = d.querySelector('a[href*="/atleta/"]') || d.querySelector(':scope > span:not(.sq-cat):not(.sq-club)');
      if (!a) return null;
      const b = d.querySelector('button'), k = b ? comandi.push(b) - 1 : -1;
      return { nome: testo(a), href: a.getAttribute('href') || '', categoria: testo(d.querySelector('.sq-cat')), club: testo(d.querySelector('.sq-club')), k };
    }).filter(Boolean);
    const aggiungi = sotto.map(d => (d.querySelector('a, .sq-cat') ? null : d.querySelector('button'))).find(Boolean);
    return { gruppo: true, pos: testo(posto_) === 'DNF' ? 'DNF' : (parseInt(testo(posto_), 10) || '—'), squadra: testo(nome), hrefSquadra: link ? link.getAttribute('href') : '',
      tempo: testo(destra && destra.querySelector('span')), punti: testo(destra && destra.querySelector('strong')).replace(/\s*pt$/, ''),
      nome: corridori.map(x => x.nome).join(' '), corridori, comandi, aggiungi: aggiungi ? comandi.push(aggiungi) - 1 : -1 };
  }
  const tabellaSquadre = (l, completa) => `<table class="tutti arrivo squadre"><thead><tr><th>Pos</th><th>Squadra e corridori</th><th class="dx">Tempo</th><th class="dx">Punti</th></tr></thead>${l.map(({ r, i }) => {
    const tasto = (k, etichetta, titolo) => (completa && k > -1 ? `<button data-riga="${i}" data-k="${k}" title="${e_(titolo)}">${e_(etichetta)}</button>` : '');
    const nome = r.hrefSquadra ? `<a href="${e_(r.hrefSquadra)}"><b>${e_(bello(r.squadra))}</b></a>` : `<b>${e_(bello(r.squadra))}</b>`;
    return `<tbody><tr class="squadra_"><td><span class="p p${parseInt(r.pos, 10) || ''}">${e_(r.pos)}${typeof r.pos === 'number' ? '°' : ''}</span></td><td class="nome">${nome}<span class="ritocchi">${tasto(r.comandi.length && r.corridori.every(x => x.k !== 0) ? 0 : -1, '✎', 'Modifica posizione, squadra o distacco')}</span></td><td class="dx">${e_(r.tempo || '—')}</td><td class="dx"><b>${e_(r.punti || '—')}</b></td></tr>
      ${r.corridori.map(x => `<tr class="componente"><td></td><td colspan="3">${x.href ? `<a href="${e_(x.href)}">${e_(bello(x.nome))}</a>` : e_(bello(x.nome))}${x.categoria ? `<span class="cat_">${e_(x.categoria)}</span>` : ''}${x.club ? `<span class="cat_">${e_(bello(x.club))}</span>` : ''}<span class="ritocchi">${tasto(x.k, '✎', 'Modifica corridore')}</span></td></tr>`).join('')}
      ${completa && r.aggiungi > -1 ? `<tr class="componente"><td></td><td colspan="3"><span class="ritocchi">${tasto(r.aggiungi, '＋ ' + (r.corridori.length ? 'Aggiungi un altro corridore' : 'Aggiungi i corridori di questa squadra'), 'Aggiungi')}</span></td></tr>` : ''}</tbody>`;
  }).join('')}</table>`;

  // ---------- foto e video: le due meta ci sono sempre; quella vuota ha il tasto per inserire (anche per chi e iscritto) ----------
  const garaDelSito = () => window._currentGaraId || aperta();
  function inserisci(cosa) {
    if (typeof authUser !== 'function' || !authUser()) {
      if (typeof showToast === 'function') showToast('Accedi per inserire foto e video: bastano pochi secondi', 'info');
      return window.navTo('/login');
    }
    const tasti = [...document.querySelectorAll('.race-photo-upload-btn')];
    // per i video vale solo un tasto che porta anche la gara di calendario (serve per l'altra annata Esordienti)
    const t = tasti.find(b => { const o = b.getAttribute('onclick') || ''; return cosa === 'foto' ? o.includes('openRacePhotoUpload') : o.includes('openVideoSubmit') && !/,\s*''\s*\)/.test(o); });
    if (t) return t.click();
    const id = garaDelSito();
    if (cosa === 'foto') window.openRacePhotoUpload?.(id); else window.openVideoSubmit?.(id, (globalData.garaToCalId || {})[id] || id);
  }
  const VUOTO = { foto: ['Nessuna foto', 'Inserisci foto'], video: ['Nessun video', 'Inserisci video'] };
  function completaMedia() {
    const blocco = [...ospite.children].find(n => n.getAttribute('slot') === 'media');
    if (!blocco) return;
    let griglia = blocco.querySelector('.gara-hero-media');
    if (!griglia) { griglia = document.createElement('div'); griglia.className = 'gara-hero-media gara-hero-split n-aggiunta'; blocco.appendChild(griglia); }
    const veri = [...griglia.querySelectorAll(':scope > .gara-media-half:not(.n-vuoto)')];
    const mancano = [['foto', veri.some(x => x.matches('.gara-media-photo'))], ['video', veri.some(x => !x.matches('.gara-media-photo'))]].filter((x, i) => !x[1] && veri.length < 2).map(x => x[0]);
    griglia.querySelectorAll(':scope > .n-vuoto').forEach(n => { if (!mancano.includes(n.dataset.cosa)) n.remove(); });
    // senza foto ne video bastano i due tasti nei riquadri: quelli in alto del sito si nascondono (restano a comandare)
    blocco.querySelectorAll('.race-photo-upload-btn').forEach(b => { b.style.display = mancano.length === 2 ? 'none' : ''; });
    // le scritte «nessuna foto» del sito diventano inutili con i due riquadri
    if (mancano.length) blocco.querySelectorAll('p, span').forEach(n => { if (!n.childElementCount && /^(Nessuna foto ancora|Accedi per caricare)/.test(n.textContent.trim())) n.style.display = 'none'; });
    for (const cosa of mancano) {
      if (griglia.querySelector(`:scope > .n-vuoto[data-cosa="${cosa}"]`)) continue;
      const d = document.createElement('div'); d.className = 'gara-media-half n-vuoto' + (cosa === 'foto' ? ' gara-media-photo' : ''); d.dataset.cosa = cosa;
      d.innerHTML = `<span>${VUOTO[cosa][0]}</span><button type="button">＋ ${VUOTO[cosa][1]}</button>`;
      d.querySelector('button').onclick = ev => { ev.stopPropagation(); inserisci(cosa); };
      griglia.appendChild(d);
    }
  }
  // scheda "Foto e video": in testa la foto di copertina, poi le altre. La copertina non si ripete nella griglia e degli album
  // lunghi si mostrano le prime 24 foto, le altre col tasto.
  const PRIME = 24;
  const figlio = nome => [...ospite.children].find(n => n.getAttribute('slot') === nome);
  // fotografi con un accordo: in cima alla scheda il logo e il rimando al loro album. Il collegamento e' quello che il sito
  // mette sotto l'album: qui si nasconde per non ripeterlo (anche quello di ciclismo.info, che non va mostrato).
  const FOTOGRAFI = [{ nome: 'xpix.it', casa: /^https:\/\/(www\.)?xpix\.it\//, logo: '/assets/xpix-logo.png' }];
  function fotografi() {
    const blocco = figlio('media'), visti = new Set();
    if (!blocco) return '';
    return [...blocco.querySelectorAll('a[target="_blank"]')].filter(a => /Apri album completo/.test(a.textContent)).map(a => {
      a.parentElement.classList.add('n-via');
      const f = FOTOGRAFI.find(x => x.casa.test(a.href));
      if (!f || visti.has(a.href)) return '';
      visti.add(a.href);
      return `<a class="card tutta fotografo" href="${e_(a.href)}" target="_blank" rel="noopener"><img src="${f.logo}" alt="Logo ${e_(f.nome)}" width="56" height="56"><span class="chi-foto"><b>Foto di <span translate="no">${e_(f.nome)}</span></b><small>Album completo sul sito del fotografo</small></span><span class="vai-foto">Vai a <span translate="no">${e_(f.nome)}</span> ↗</span></a>`;
    }).join('');
  }
  function ordinaFoto() {
    const blocco = figlio('media'); let restano = 0;
    if (blocco) {
      const copertina = (blocco.querySelector('#gara-hero-img') || { getAttribute: () => '' }).getAttribute('src');
      let n = 0;
      blocco.querySelectorAll('.race-gallery-item, .profile-media-card').forEach(x => {
        const i = x.querySelector('img'), doppia = !!copertina && !!i && i.getAttribute('src') === copertina;
        const via = doppia || (!tutteFoto && ++n > PRIME);
        if (via && !doppia) restano++;
        x.classList.toggle('n-via', via);
      });
    }
    return restano;
  }
  function quante() {
    const foto = new Set(), blocchi = ['media', 'gallerie', 'altrivideo'].map(figlio).filter(Boolean);
    let video = 0;
    for (const b of blocchi) {
      b.querySelectorAll('.gara-media-photo:not(.n-vuoto) img, .race-gallery-item img, .profile-media-card img, .media-gallery-thumb img').forEach(i => foto.add(i.getAttribute('src')));
      video += b.querySelectorAll('.gara-media-video, .gara-video-card, .media-album-grid > *').length;
    }
    return foto.size + video;
  }
  // il sito non ha preparato il riquadro (gare d'archivio per chi non e entrato): si mettono qui le due meta
  const mediaVuoto = () => `<section class="card tutta"><div class="testa"><h2>Foto e video</h2></div><div class="media-vuoto">${Object.entries(VUOTO).map(([k, v]) => `<div><span>${v[0]}</span><button data-inserisci="${k}">＋ ${v[1]}</button></div>`).join('')}</div></section>`;

  // quando la cronaca scritta non c'e: i fatti, presi dalla classifica
  function inBreve(D) {
    const [a, b, c] = D.righe;
    if (!a) return '';
    const chi = r => r.gruppo ? bello(r.squadra) : `${bello(r.nome)}${r.squadra ? ` (${bello(r.squadra)})` : ''}`;
    // elenchi con i soli italiani (Coppa del Mondo): il primo della lista puo essere 5°, non e il vincitore
    const primi = [a, b, c].filter(Boolean);
    if (primi.every(r => r.pos > 0) && primi.some((r, i) => r.pos !== i + 1)) {
      const conPosto = r => `${chi(r)}, ${r.pos}° posto`;
      const altri = primi.slice(1);
      const righe = [a.pos === 1 ? `${chi(a)} vince ${bello(D.nome)}.` : `Il miglior piazzamento in questa classifica è di ${conPosto(a)}.`];
      if (altri.length) righe.push(`${altri.length > 1 ? 'Seguono' : 'Segue'} ${altri.map(conPosto).join(' e ')}.`);
      return `<section class="card tutta in-breve"><div class="testa"><h2>In breve</h2></div>${righe.map(f => `<p>${e_(f)}</p>`).join('')}</section>`;
    }
    const frasi = [a.gruppo ? `${chi(a)} vince ${bello(D.nome)}${a.corridori.length ? ` con ${a.corridori.map(x => bello(x.nome)).join(', ')}` : ''}.` : `${chi(a)} vince ${bello(D.nome)}.`];
    if (b) frasi.push(c ? `Sul podio anche ${chi(b)}, seconda posizione, e ${chi(c)}, terza.` : `Al secondo posto ${chi(b)}.`);
    const dati = D.meta.filter(x => /km|media|\b(19|20)\d\d\b/i.test(x));
    if (dati.length) frasi.push(dati.join(' · ') + '.');
    return `<section class="card tutta in-breve"><div class="testa"><h2>In breve</h2></div>${frasi.map(f => `<p>${e_(f)}</p>`).join('')}</section>`;
  }

  // ---------- lettura ----------
  function dati() {
    const w = involucro;
    const nome = testo(w.querySelector('.race-name-display'));
    const programma = !w.querySelector('#gara-results-panel') && !ospite.querySelector('[data-n-blocco="media"]');
    const occhiello = programma ? testo(w.querySelector('.race-header > div')).replace(/^[^\p{L}]+/u, '') : '';
    const meta = [...w.querySelectorAll('.race-meta-row > span:not(.race-meta-sep)')].map(testo).filter(Boolean);
    const gruppo = etichetta => [...w.querySelectorAll(`.tab-group[aria-label="${etichetta}"] button`)];
    const titoli = [...ospite.parentNode.querySelectorAll('.gara-wrap .results-table thead th')].map(th => testo(th).toUpperCase());
    const colonna = (c, nome) => { const k = titoli.findIndex(t => t.startsWith(nome)); return k > -1 ? testo(c[k]) : ''; };
    const righe = [...(w.querySelector('#main-results-tbody') ? w.querySelectorAll('#main-results-tbody tr') : [])].filter(tr => tr.querySelector('.td-pos')).map(tr => {
      const c = tr.children, a = tr.querySelector('a[href*="/atleta/"]'), squadra = tr.querySelector('td a[href*="/team/"]');
      if (c.length === 1 && c[0].colSpan > 1) return aSquadre(c[0]);
      const foto = tr.querySelector('.rk-av-wrap img');
      return {
        pos: parseInt(testo(c[0]), 10) || testo(c[0]), nome: a ? testo(a) : testo(c[1]), href: a ? a.getAttribute('href') : '', foto: foto ? foto.src : '',
        squadra: squadra ? testo(squadra) : testo(c[2]), hrefSquadra: squadra ? squadra.getAttribute('href') : '',
        tempo: testo(tr.querySelector('.td-time')) || colonna(c, 'TEMPO') || colonna(c, 'DISTACCO'), km: colonna(c, 'KM'), media: colonna(c, 'MEDIA'), categoria: colonna(c, 'CATEGORIA'),
        punti: ((tr.querySelector('.td-pts') || {}).firstChild || { textContent: '' }).textContent.trim(), classifica: testo(tr.querySelector('.ris-rank-pos')),
        comandi: [...tr.querySelectorAll('button')],
        // segni che il sito mette accanto al nome: categoria di chi corre in una gara mista, campione regionale
        segni: [...tr.querySelectorAll('.cat-intruder, .rc-row-badge')].map(n => ({ t: testo(n).replace(/\s*✕$/, ''), titolo: n.title || '' }))
      };
    });
    const perCategoria = [...w.querySelectorAll('#relay-categorie .rel-cat')].map(s => ({ nome: testo(s.querySelector('h3')), righe: [...s.querySelectorAll('tbody tr')].map(tr => {
      const c = tr.children, a = c[1].querySelector('a');
      return { pos: testo(c[0]) === 'DNF' ? 'DNF' : (parseInt(testo(c[0]), 10) || ''), nome: testo(c[1]), href: a ? a.getAttribute('href') : '', squadra: testo(c[2]) };
    }) }));
    const schedaInfo = [...w.querySelectorAll(':scope > .card')].find(c => /Informazioni e Dettagli/i.test(c.textContent));
    // in testata c'e sempre e solo la foto principale scelta per la gara (la stessa grande nel riquadro "Foto e video")
    const principale = ospite.querySelector('#gara-hero-img') || w.querySelector('#gara-hero-img');
    const foto = principale ? [principale.getAttribute('src')] : [...ospite.querySelectorAll('[slot="gallerie"] .race-gallery-item img')].slice(0, 1).map(x => x.getAttribute('src'));
    const condividi = w.querySelector('.gr-actions button.btn-share, :scope > div > button.btn-share');
    // tutti i tasti di gestione del sito, ovunque stiano (tranne quelli delle righe, mostrati accanto al nome)
    const gestione = [...w.querySelectorAll('.gr-actions button, button.admin-edit-btn')].filter(b => b !== condividi && !b.closest('table') && b.style.display !== 'none');
    const extra = [...w.querySelectorAll('.tab-group button[id^="sl-tab-"]')];
    const gruppoSchede = w.querySelector('#tab-albo');
    // il sito toglie la scheda (tutto il gruppo, o solo il suo tasto) quando non ci sono edizioni da mostrare
    const senzaAlbo = !gruppoSchede || gruppoSchede.style.display === 'none' || gruppoSchede.closest('.tab-group').style.display === 'none';
    const generale = w.querySelector(':scope > div > a.btn-share[href*="/gara/"]');
    const edizioni = [...w.querySelectorAll(':scope > div > .card')].filter(c => !c.querySelector('h3') && c.querySelector('a')).map(c => {
      const a = c.querySelector('a');
      return { titolo: testo(a), href: a.getAttribute('href'), podio: [...c.children[1].children].filter(r => r.children.length > 1).map((r, k) => {
        const m = testo(r.children[0]), n = r.children[1], link = n.getAttribute('href');
        return { pos: m === '🥇' ? 1 : m === '🥈' ? 2 : m === '🥉' ? 3 : parseInt(m, 10) || k + 1, nome: testo(n), href: link || '', squadra: testo(r.children[2]) };
      }) };
    });
    return { nome, programma, occhiello, meta, categorie: gruppo('Categorie della gara'), tappe: gruppo('Tappe del giro'), righe, perCategoria, schedaInfo, foto, condividi, gestione, extra, senzaAlbo, generale, edizioni,
      relayRegionale: w.querySelector('#gara-results-panel')?.dataset.relayRegionale === '1', relaySource: w.querySelector('#gara-results-panel')?.dataset.relaySource || '' };
  }

  // Scheda della gara della Federazione (testo della pagina "Dettaglio gara"): sezioni con le voci "Etichetta: valore".
  // Funziona sul testo salvato per la strada (con <br><b>) e su quello del ciclocross (una voce per riga).
  const ETICHETTE = ['Iscrizioni Dal - Al', 'Categorie Ammesse', 'Categoria Geografica', 'Specifica Gara', 'Tipo di Accesso', 'Tipo di Gara', 'Tipo di Percorso',
    'Tipo di Programma', 'Direttore di Corsa', 'Approvazione', 'Luogo Ritrovo', 'Indirizzo Ritrovo', 'Orario Ritrovo', 'Luogo Partenza', 'Orario Partenza',
    'Luogo Arrivo', 'Orario Arrivo', 'Luogo Verifica', 'Punto Incontro DS', 'Lunghezza KM', 'Numero di tappe', 'Copre le tappe dal', 'Descrizione', 'Categoria',
    'Località', 'Localita', 'Provincia', 'Indirizzo', 'Telefono', 'Servizi', 'Email', 'Città', 'Citta', 'Prova', 'Luogo', 'Nome', 'Note', 'Data', 'Sito', 'Tipo', 'CAP', 'al'];
  const SEZIONI = { 'INFORMAZIONI GENERALI': 'gara', ORGANIZZATORE: 'organizzatore', ISCRIZIONI: 'iscrizioni', RITROVO: 'ritrovo', GIURIA: 'giuria', PROVE: 'prove' };
  function schedaFci(grezzo) {
    let t = String(Array.isArray(grezzo) ? grezzo.join(' ') : grezzo || '');
    t = t.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;| /g, ' ').replace(/&amp;/g, '&');
    const fine = t.search(/\n?\s*(CLASSIFICHE|AGGIUNGI QUESTA GARA|ISCRITTI\b|Pos\.?\s+Cat\.?\s+Cod\.? FCI|at\. Cod\. FCI)/);
    if (fine > 0) t = t.slice(0, fine);
    const inizio = t.search(/INFORMAZIONI GENERALI/);
    if (inizio >= 0) t = t.slice(inizio); else if (!/(Descrizione|Luogo Partenza|Orario Partenza)\s*:/.test(t)) return null;
    const lab = ETICHETTE.map(e => e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    // un titolo di sezione e tale solo se subito dopo viene una voce, un'altra sezione o "1 - NOME" ("L'ORGANIZZATORE SI RISERVA..." no)
    const re = new RegExp(`(?:^|\\s)(INFORMAZIONI GENERALI|ORGANIZZATORE|ISCRIZIONI|RITROVO|GIURIA|PROVE)(?=\\s+(?:\\d+\\s*-|Dettagli Giuria|PROVE\\b|GIURIA\\b|(?:Vice\\s+)?(?:${lab})\\s*:))|((?:^|[\\s|])(?:Vice\\s+)?(?:${lab})\\s*:)`, 'g');
    const out = { gara: [], organizzatore: [], iscrizioni: [], giuria: [], prove: [] };
    let sez = inizio >= 0 ? 'gara' : 'prove', prova = inizio >= 0 ? null : { titolo: '', voci: [] }, m;
    if (prova) out.prove.push(prova);
    const pezzi = [];
    while ((m = re.exec(t))) pezzi.push({ i: m.index, fine: re.lastIndex, tok: (m[1] || m[2]).trim().replace(/\s*:$/, '').replace(/\s+/g, ' ') });
    const pulito = s => s.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
    pezzi.forEach((p, k) => {
      const valore = pulito(t.slice(p.fine, k + 1 < pezzi.length ? pezzi[k + 1].i : t.length));
      if (SEZIONI[p.tok]) {
        sez = SEZIONI[p.tok];
        if (sez === 'giuria') { const g = valore.replace(/^Dettagli Giuria\s*Ruolo\s*Nome Giudice\s*/i, ''); if (g) out.giuria.push(g); }
        if (sez === 'prove' || sez === 'ritrovo') { const titolo = valore.match(/^\d+\s*-\s*(.+)$/m); prova = { titolo: titolo ? titolo[1].trim() : '', voci: [] }; out.prove.push(prova); sez = 'prove'; }
        return;
      }
      if (sez === 'prove') {
        // una nuova prova (tappa) comincia con "Tipo" o "Prova" quando quella in corso ha gia il suo numero
        if ((p.tok === 'Tipo' || p.tok === 'Prova') && prova.voci.some(v => v[0] === 'Prova')) { prova = { titolo: prova.prossimo || '', voci: [] }; out.prove.push(prova); }
        // "2 - NOME DELLA TAPPA" della prova successiva resta in coda al valore precedente
        let v = valore; const segue = pezzi[k + 1], dopo = v.match(/\s*\b\d+\s*-\s*([^\n:]+)$/);
        if (dopo && segue && /^(Tipo|Prova)$/.test(segue.tok) && prova.voci.some(x => x[0] === 'Prova') || (dopo && segue && segue.tok === 'Prova' && p.tok !== 'Tipo')) { v = pulito(v.slice(0, dopo.index)); prova.prossimo = dopo[1].trim(); }
        prova.voci.push([p.tok, v]);
        return;
      }
      (out[sez] || out.gara).push([p.tok, valore]);
    });
    // nomi delle prove: il "1 - NOME" sta prima delle voci
    out.prove = out.prove.filter(p => p.voci.length).map(({ titolo, voci }) => ({ titolo, voci }));
    if (!out.gara.length && !out.prove.length) return null;
    return out;
  }

  // schede del ciclocross: data/ciclocross/<stagione>/dettagli.json (fci_id -> testo della scheda), lette solo quando servono
  const schedeCx = {};
  let conFci = false;   // l'ultima Info Gara disegnata ha la scheda della Federazione (il vecchio riquadro Informazioni la ripeterebbe)
  function schedaCx(cal) {
    if (!cal || !cal.fci_id || !/^\d{4}-\d\d/.test(cal.data || '')) return null;
    const y = +cal.data.slice(0, 4), inizio = +cal.data.slice(5, 7) >= 7 ? y : y - 1, k = `${inizio}-${String(inizio + 1).slice(2)}`;
    if (!(k in schedeCx)) {
      schedeCx[k] = null;
      (typeof _dataFetch === 'function' ? _dataFetch(`data/ciclocross/${k}/dettagli.json`) : fetch(`/data/ciclocross/${k}/dettagli.json`)).then(r => (r.ok ? r.json() : {})).catch(() => ({})).then(x => { schedeCx[k] = x || {}; if (ospite) aggiorna(true); });
    }
    return schedeCx[k] ? schedeCx[k][cal.fci_id] || null : null;
  }

  // ---------- Info Gara: tutto quello che c'e' nella scheda della Federazione ----------
  const NOMI = { Localita: 'Località', Citta: 'Città', 'Categorie Ammesse': 'Categorie ammesse', 'Categoria Geografica': 'Ambito', 'Specifica Gara': 'Specifica',
    'Tipo di Accesso': 'Accesso', 'Tipo di Gara': 'Tipo di gara', 'Tipo di Percorso': 'Tipo di percorso', 'Tipo di Programma': 'Programma', 'Direttore di Corsa': 'Direttore di corsa',
    'Vice Direttore di Corsa': 'Vice direttore di corsa', 'Iscrizioni Dal - Al': 'Periodo', Luogo: 'Dove', 'Luogo Ritrovo': 'Ritrovo', 'Indirizzo Ritrovo': 'Indirizzo del ritrovo',
    'Orario Ritrovo': 'Ora del ritrovo', 'Luogo Partenza': 'Partenza', 'Orario Partenza': 'Ora di partenza', 'Luogo Arrivo': 'Arrivo', 'Orario Arrivo': 'Ora di arrivo',
    'Luogo Verifica': 'Verifica tessere', 'Punto Incontro DS': 'Riunione direttori sportivi', 'Lunghezza KM': 'Lunghezza (km)', 'Numero di tappe': 'Tappe', 'Copre le tappe dal': 'Dalla tappa', al: 'Alla tappa' };
  const LUNGHI = new Set(['Descrizione', 'Note', 'Servizi', 'Categorie Ammesse', 'Luogo Verifica', 'Punto Incontro DS']);
  function valoreFci(k, v) {
    v = String(v || '').replace(/^[\s,|-]+$/, '').replace(/(,\s*)+$/, '').trim();
    if (!v) return '';
    if (k === 'Email' && /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(v)) return `<a href="mailto:${e_(v.toLowerCase())}">${e_(v.toLowerCase())}</a>`;
    if (k === 'Sito' && /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(v)) { const u = /^https?:/i.test(v) ? v : 'https://' + v; return `<a href="${e_(u)}" target="_blank" rel="noopener nofollow">${e_(v.replace(/^https?:\/\//i, ''))}</a>`; }
    if (k === 'Telefono') return v.split(/\s+-\s+|\s*\/\s*/).map(n => { const cifre = n.replace(/[^\d+]/g, ''); return cifre.length >= 6 && cifre.length <= 15 ? `<a href="tel:${e_(cifre)}">${e_(n.trim())}</a>` : e_(n.trim()); }).join(' · ');
    return e_(v);
  }
  const vociFci = (lista, salta = []) => lista.filter(([k, v]) => !salta.includes(k) && valoreFci(k, v))
    .map(([k, v]) => `<dt>${e_(NOMI[k] || k)}</dt><dd${LUNGHI.has(k) ? ' class="testo"' : ''}>${valoreFci(k, v)}</dd>`).join('');

  const linkFci = (cal, cx) => cal && cal.fci_id ? `https://www.federciclismo.it/ricerca-gare/dettaglio-gara/?raceid=${encodeURIComponent(String(cal.fci_id).replace(/R$/, ''))}&site=${cx ? 'ciclocross_it' : 'strada_it'}` : '';
  // la gara come sta nel calendario, con la scheda della Federazione: informazioni, programma e orari, organizzatore, iscrizioni, giuria
  function dalCalendario(D) {
    const id = aperta(), cid = (globalData.garaToCalId || {})[id] || id, base = typeof toCalId === 'function' ? toCalId(id) : id;
    const cal = (globalData.calendar || []).find(c => c.id === cid) || (globalData.calendar || []).find(c => c.id === base);
    const righe = [], voce = (k, v) => { if (v) righe.push(`<dt>${e_(k)}</dt><dd>${e_(v)}</dd>`); };
    let indicazioni = '', sf = null, fciUrl = '';
    conFci = false;
    if (cal) {
      const rd = globalData.raceDetails || {}, dettagli = rd[cal.id] || rd[id] || rd[base];
      const cx = !dettagli && schedaCx(cal);
      sf = schedaFci(dettagli ? dettagli.info : cx);
      fciUrl = dettagli && dettagli.fci_url || linkFci(cal, cx);
      const r = typeof _parseRitrovo === 'function' ? _parseRitrovo(dettagli) : {};
      const giorno = cal.data ? new Date(cal.data + 'T00:00:00').toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : '';
      const mult = cal.moltiplicatore || (typeof multFromType === 'function' ? multFromType(cal.tipo, cal.campionato_regionale, cal.campionato_italiano) : '');
      const fci = k => ((sf && sf.gara.find(x => x[0] === k)) || [])[1] || '';
      voce('Data', /-12-31$/.test(cal.data || '') ? 'Da confermare' : giorno.charAt(0).toUpperCase() + giorno.slice(1));
      if (!sf) voce('Categoria', cal.categoria ? (catLabel(cal.categoria) || cal.categoria) : '');
      const prov = fci('Provincia');
      const luogo = String(cal.luogo || fci('Località') || fci('Localita')).replace(new RegExp(`\\s+${prov || '#'}$`, 'i'), '');   // "BARI BA" -> Bari (BA)
      voce('Località', [bello(luogo), prov ? `(${prov})` : ''].filter(Boolean).join(' '));
      voce('Regione', cal.regione ? bello(cal.regione) : '');
      voce('Valore per la classifica', [cal.campionato_italiano ? 'Campionato italiano' : cal.campionato_regionale ? 'Campionato regionale' : cal.tipo ? bello(cal.tipo) : '', mult ? '×' + mult : ''].filter(Boolean).join(' · '));
      if (!sf) { voce('Ritrovo', r.luogo_ritrovo ? bello(r.luogo_ritrovo) : ''); voce('Indirizzo del ritrovo', r.indirizzo_ritrovo ? bello(r.indirizzo_ritrovo) : ''); }
      const prova = sf && sf.prove[0] ? Object.fromEntries(sf.prove[0].voci) : {};
      const dove = [prova['Indirizzo Ritrovo'] || r.indirizzo_ritrovo, prova['Luogo Ritrovo'] || r.luogo_ritrovo || cal.luogo].filter(Boolean);
      if (dove.length) indicazioni = 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent([...dove, cal.regione, 'Italia'].filter(Boolean).join(', '));
    } else D.meta.forEach((x, i) => voce(['Data', 'Categoria', 'Regione', 'Luogo'][i] || 'Dato', x.replace(/^📍\s*/, '')));
    const comandi = cal ? `<div class="comandi-gara calendario-azioni">${indicazioni ? `<a href="${e_(indicazioni)}" target="_blank" rel="noopener">Indicazioni</a>` : ''}<a href="/calendario/${e_(encodeURIComponent(cal.id))}">Vedi nel calendario</a>${fciUrl ? `<a href="${e_(fciUrl)}" target="_blank" rel="noopener">Scheda della Federazione</a>` : ''}</div>` : '';
    const card = (titolo, html, classe = '') => html ? `<section class="card tutta informazioni ${classe}"><div class="testa"><h2>${e_(titolo)}</h2></div>${html}</section>` : '';
    let html = card('La gara', (righe.length || sf ? `<dl class="voci">${righe.join('')}${sf ? vociFci(sf.gara, ['Località', 'Localita', 'Provincia']) : ''}</dl>` : '<p class="vuoto">Questa gara non è nel calendario.</p>') + comandi);
    if (!sf) return html;
    conFci = true;
    const prove = sf.prove.filter(p => p.voci.length);
    prove.forEach((p, i) => {
      const titolo = prove.length > 1 ? (p.titolo ? bello(p.titolo) : `Prova ${i + 1}`) : 'Programma e orari';
      html += card(titolo, `<dl class="voci">${vociFci(p.voci, ['Prova', ...(prove.length > 1 ? [] : ['Tipo'])])}</dl>`);
    });
    const org = Object.fromEntries(sf.organizzatore);
    const indirizzo = [org.Indirizzo, [org.CAP, org['Città'] || org.Citta].filter(Boolean).join(' '), org.Provincia ? `(${org.Provincia})` : ''].filter(Boolean).join(', ').replace(/, \(/, ' (');
    const orgVoci = [['Nome', org.Nome], ['Indirizzo', indirizzo], ['Telefono', org.Telefono], ['Email', org.Email], ['Sito', org.Sito]];
    html += card('Organizzatore', vociFci(orgVoci) ? `<dl class="voci">${vociFci(orgVoci)}</dl>` : '');
    html += card('Iscrizioni', vociFci(sf.iscrizioni) ? `<dl class="voci">${vociFci(sf.iscrizioni)}</dl>` : '');
    if (sf.giuria.length) html += card('Giuria', `<p class="testo">${e_(sf.giuria.join('\n').replace(/\s+(?=(PRESIDENTE DI GIURIA|COMPONENTE|GIUDICE DI ARRIVO|GIUDICE ALL'ARRIVO|SEGRETARIO|CRONOMETRISTA|MEDICO)\b)/g, '\n'))}</p>`);
    return html;
  }

  // informazioni tecniche: le righe "Voce: valore" della scheda federale, senza il testo grezzo iniziale
  function informazioni(c) {
    if (!c) return '';
    const copia = c.cloneNode(true);
    copia.querySelectorAll('#race-route-box, h3, a.btn-action, button').forEach(n => n.remove());
    copia.querySelectorAll('br').forEach(n => n.replaceWith('\n'));
    copia.querySelectorAll('div, p, h4, li').forEach(n => n.append('\n'));
    const blocchi = []; let elenco = null;
    copia.querySelectorAll('b, strong').forEach(n => n.before('\n'));
    for (const grezza of copia.textContent.replace(/(INFORMAZIONI(?: [A-ZÀ-Ù]{3,})+)/g, '\n$1\n').split('\n')) {
      const r = grezza.replace(/\s+/g, ' ').trim();
      if (!r || /ID Gara|^[|.]+$/.test(r)) continue;
      const m = r.match(/^([^:]{2,40}):\s*(.*)$/);
      if (r === r.toUpperCase() && /[A-Z]{4}/.test(r) && !m) { blocchi.push(`<h3>${e_(bello(r))}</h3>`); elenco = null; continue; }
      if (!elenco) { elenco = []; blocchi.push(elenco); }
      elenco.push(m ? `<dt>${e_(m[1])}</dt><dd>${e_(m[2] || '—')}</dd>` : `<dt></dt><dd>${e_(r)}</dd>`);
    }
    const link = c.querySelector('a.btn-action'), fci = link && /^https?:\/\//i.test(link.getAttribute('href') || '') ? link : null;
    return `<section class="card tutta informazioni"><div class="testa"><h2>Informazioni</h2>${fci ? `<a class="link" href="${e_(fci.getAttribute('href'))}" target="_blank" rel="noopener">Scheda FCI →</a>` : ''}</div>${blocchi.map(b => Array.isArray(b) ? `<dl class="voci">${b.join('')}</dl>` : b).join('') || '<p class="vuoto">Nessun dettaglio disponibile.</p>'}</section>`;
  }

  // ---------- disegno ----------
  const ini = n => String(n).split(/\s+/).slice(0, 2).map(x => x[0]).join('').toUpperCase();
  // tasti di gestione della riga (modifica, campione regionale): accanto ai punti sullo schermo largo, sotto il nome sul telefono
  // (21/12/2026: sul telefono, nella colonna dei punti, lasciavano al nome 0 pixel e il tempo finiva sopra il nome)
  const pulsanti = (r, i) => r.comandi.map((b, k) => `<button data-riga="${i}" data-k="${k}" title="${e_(b.title || testo(b))}">${e_(testo(b) || '✎')}</button>`).join('');
  const tabella = (l, completa) => l.length && l[0].r.gruppo ? tabellaSquadre(l, completa) : l.length ? `<table class="tutti arrivo"><thead><tr><th>Pos</th><th>Corridore</th>${completa ? '<th class="largo">Squadra</th>' : ''}<th>Tempo</th>${completa ? '<th class="dx largo">Km</th><th class="dx largo">Media</th>' : ''}<th class="dx">Punti</th></tr></thead><tbody>${l.map(({ r, i }) => `<tr><td><span class="p p${parseInt(r.pos, 10) || ''}">${e_(r.pos)}°</span></td><td class="nome"><div class="corridore"><span class="tondino">${r.foto ? `<img src="${e_(r.foto)}" alt="" loading="lazy">` : e_(ini(r.nome))}</span><span>${r.href ? `<a href="${e_(r.href)}"><b>${e_(bello(r.nome))}</b></a>` : `<b>${e_(bello(r.nome))}</b>`}<span class="sq ${completa ? 'solo-stretto' : ''}">${e_(bello(r.squadra))}</span>${completa && r.categoria ? `<span class="sq">${e_(bello(r.categoria.replace(/_/g, ' ')))}</span>` : ''}${(r.segni || []).map(s => `<span class="segno" title="${e_(s.titolo)}">${e_(s.t)}</span>`).join('')}${completa && r.comandi.length ? `<span class="ritocchi sotto-nome">${pulsanti(r, i)}</span>` : ''}</span></div></td>${completa ? `<td class="largo">${r.hrefSquadra ? `<a href="${e_(r.hrefSquadra)}">${e_(bello(r.squadra))}</a>` : e_(bello(r.squadra))}</td>` : ''}<td class="tempo${r.tempo && r.tempo !== '—' ? '' : ' senza'}">${e_(r.tempo || '—')}</td>${completa ? `<td class="dx largo">${e_(r.km || '—')}</td><td class="dx largo">${e_(r.media || '—')}</td>` : ''}<td class="dx"><b>${e_(r.punti || '0')}</b>${r.classifica ? `<span class="sq">${e_(r.classifica)}</span>` : ''}${completa && r.comandi.length ? `<span class="ritocchi nei-punti">${pulsanti(r, i)}</span>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="vuoto">Nessuna classifica disponibile.</p>';
  const tabellaCategorie = (l, regionale = false) => l.map(c => {
    const righe = c.righe.filter(r => !cerca || (r.nome + ' ' + r.squadra).toLowerCase().includes(cerca.toLowerCase()));
    return righe.length ? `<h3 class="cat-titolo">${e_(c.nome)}</h3><table class="tutti arrivo"><thead><tr><th>${regionale ? 'Pos. squadra' : 'Pos'}</th><th>Corridore</th><th class="largo">Squadra</th></tr></thead><tbody>${righe.map(r => `<tr><td><span class="p p${parseInt(r.pos, 10) || ''}">${r.pos === 'DNF' ? 'DNF' : (r.pos ? e_(r.pos) + '°' : '—')}</span></td><td class="nome">${r.href ? `<a href="${e_(r.href)}"><b>${e_(bello(r.nome))}</b></a>` : `<b>${e_(bello(r.nome))}</b>`}<span class="sq solo-stretto">${e_(bello(r.squadra))}</span></td><td class="largo">${e_(bello(r.squadra))}</td></tr>`).join('')}</tbody></table>` : '';
  }).join('') || '<p class="vuoto">Nessun corridore trovato.</p>';
  const riquadro = (nome, titolo, classe = '') => `<section class="card sito ${classe}">${titolo ? `<div class="testa"><h2>${titolo}</h2></div>` : ''}<slot name="${nome}"></slot></section>`;
  const c_e = nome => { const n = [...ospite.children].find(x => x.getAttribute('slot') === nome); return !!n && (n.children.length > 0 || testo(n).length > 0); };

  const comandiGestione = D => D.gestione.length ? `<section class="card gestione-alta"><div class="testa"><h2>${D.righe.length ? 'Gestione' : 'Aggiungi l’ordine d’arrivo'}</h2><span class="nota">amministratore e iscritti</span></div><div class="comandi-gara">${D.gestione.map((b, k) => `<button data-gestione="${k}">${e_(testo(b))}</button>`).join('')}</div></section>` : '';
  // ordine d'arrivo preso per intero da un altro sito: striscia sotto la classifica col logo e il link alla loro pagina della gara.
  // Se da li' vengono solo alcuni nomi niente logo (scelta del proprietario), tranne "sempre" (Treviso MTB e SegreteriaGare);
  // "cita": il sito chiede sempre fonte e link, basta una riga piccola
  const FONTI = {
    'cyclocross24.com': { nome: 'Cyclocross24.com', logo: '/assets/logo-cyclocross24.svg', url: 'https://cyclocross24.com/it/' },
    segreteriagare: { nome: 'SegreteriaGare.it', logo: '/assets/logo-segreteriagare-2x.png', sempre: true, url: 'https://www.segreteriagare.it/' },
    'trevisomtb.it': { nome: 'Treviso MTB', logo: '/assets/logo-trevisomtb.png', sempre: true, url: 'https://www.trevisomtb.it/' },
    'mtbonline.it': { nome: 'MTBonline.it', logo: '/assets/logo-mtbonline.png', cita: true, url: 'https://www.mtbonline.it/', pagine: [
      [/^47_?GRAN_PREMIO_GUERCIOTTI_2026-10-30/, 'Risultato/1759/0-47-gran-premio-mamma-e-papa-guerciotti-internazionale'],
      [/GUERCIOTTI_2026-10-31/, 'Risultato/1761/0-47-gran-premio-mamma-e-papa-guerciotti-nazionale'],
      [/CX_DEL_SUD_2026-10-18/, 'Risultato/1758/0-cx-del-sud']] },
  };
  // risultati letti dalla Federazione (non quelli inseriti a mano ne' quelli di altri siti): logo e link alla gara nel loro
  // calendario; se la gara non si trova, la loro pagina dei risultati
  function strisciaFci(id, righe) {
    if (!righe.some(r => !r.fonte && !r._manual)) return '';
    const cx = !!globalData.meta && globalData.meta.disciplina === 'ciclocross', base = typeof toCalId === 'function' ? toCalId(id) : id;
    const cid = (globalData.garaToCalId || {})[id], cal = (globalData.calendar || []).find(c => c.id === cid) || (globalData.calendar || []).find(c => c.id === base);
    const rd = globalData.raceDetails || {}, d = (cal && rd[cal.id]) || rd[id] || rd[base], gara = (d && d.fci_url) || linkFci(cal, cx);
    const url = gara || (cx ? 'https://www.federciclismo.it/ricerca-gare/?site=ciclocross_it' : 'https://risultati-strada.federciclismo.it/');
    return `<a class="card tutta fotografo" href="${e_(url)}" target="_blank" rel="noopener"><img src="/assets/logo-fci.svg" alt="Logo Federazione Ciclistica Italiana" class="logo-fonte" style="height:28px"><span class="chi-foto"><b>Fonte: <span translate="no">FCI</span></b><small>${gara ? 'Federazione Ciclistica Italiana, scheda della gara' : 'Federazione Ciclistica Italiana, sito dei risultati'}</small></span><span class="vai-foto">Vai<span class="solo-largo-f">${gara ? ' alla gara' : ' alla FCI'}</span> ↗</span></a>`;
  }
  // chi ha pubblicato gli elenchi: in Iscritti e Partenti la striscia sta gia' in alto; sotto i risultati si cita una volta sola, uguale agli altri
  function strisciaElenchi(gia) {
    const fonti = new Map();
    for (const [nome, cosa] of [['iscritti', 'Iscritti'], ['partenti', 'Partenti']]) {
      const b = figlio(nome);
      if (b) b.querySelectorAll('.sl-striscia').forEach(x => {
        const n = x.querySelector('[translate="no"]'), logo = x.querySelector('img'), chi = /trevisomtb\.it\//.test(x.getAttribute('href') || '') ? 'Treviso MTB' : n ? testo(n) : '';
        if (!chi) return;
        const f = fonti.get(chi) || { chi, url: x.getAttribute('href') || '', logo: logo ? logo.getAttribute('src') : '', cosa: [] };
        if (!f.cosa.includes(cosa)) f.cosa.push(cosa);
        fonti.set(chi, f);
      });
    }
    return [...fonti.values()].filter(f => !(f.logo && gia.includes(f.logo))).map(f => {
      const dentro = `${f.logo ? `<img src="${e_(f.logo)}" alt="Logo ${e_(f.chi)}" class="logo-fonte">` : ''}<span class="chi-foto"><b>Dati della gara da <span translate="no">${e_(f.chi)}</span></b><small>${e_(f.cosa.join(' e '))}</small></span>`;
      return /^https:\/\//.test(f.url) ? `<a class="card tutta fotografo" href="${e_(f.url)}" target="_blank" rel="noopener">${dentro}<span class="vai-foto">Vai<span class="solo-largo-f"> al sito</span> ↗</span></a>` : `<div class="card tutta fotografo">${dentro}</div>`;
    }).join('');
  }
  const strisciaFonte = () => { const s = strisciaRisultati(); return s + strisciaElenchi(s); };
  const strisciaRisultati = () => {
    const id = aperta(), righe = (globalData.resultsRaw || []).filter(r => r.gara_id === id);
    return strisciaFci(id, righe) + Object.keys(FONTI).map(k => {
      const n = righe.filter(r => r.fonte === k).length, f = FONTI[k];
      if (!n || (n < righe.length && !f.cita && !f.sempre)) return '';
      const pagina = ((f.pagine || []).find(x => x[0].test(id)) || [])[1] || '';
      if (n < righe.length && !f.sempre) return `<p class="tutta cita-fonte" style="margin:0;padding:0 4px;font-size:.8rem;color:#5b6a80">${n === 1 ? 'Un piazzamento' : n + ' piazzamenti'} da <a href="${e_(f.url + pagina)}" target="_blank" rel="noopener" translate="no" style="color:inherit;text-decoration:underline">${e_(f.nome)}</a></p>`;
      return `<a class="card tutta fotografo" href="${e_(f.url + pagina)}" target="_blank" rel="noopener">${f.logo ? `<img src="${f.logo}" alt="Logo ${e_(f.nome)}" class="logo-fonte">` : ''}<span class="chi-foto"><b>${n === righe.length ? 'Ordine d’arrivo da' : 'Ordine d’arrivo completato con'} <span translate="no">${e_(f.nome)}</span></b><small>${pagina ? 'Classifiche complete sulla loro pagina della gara' : 'Classifiche complete sul loro sito'}</small></span><span class="vai-foto">Vai<span class="solo-largo-f"> a <span translate="no">${e_(f.nome)}</span></span> ↗</span></a>`;
    }).join('');
  };
  function corpo(D) {
    const filtrate = D.righe.map((r, i) => ({ r, i })).filter(x => !cerca || (x.r.nome + ' ' + x.r.squadra).toLowerCase().includes(cerca.toLowerCase()));
    if (D.programma && (scheda === 'Iscritti' || scheda === 'Partenti')) return riquadro(scheda.toLowerCase(), scheda, 'tutta');
    if (D.programma) return dalCalendario(D) + (c_e('gallerieweb') ? riquadro('gallerieweb', '', 'tutta') : '') + `<div class="tutta pila">${[...ospite.children].filter(n => /^attesa/.test(n.getAttribute('slot'))).map(n => riquadro(n.getAttribute('slot'), '')).join('')}</div>${conFci ? '' : informazioni(D.schedaInfo)}${c_e('percorso') ? riquadro('percorso', 'Percorso', 'tutta') : ''}${c_e('commenti') ? riquadro('commenti', '', 'tutta') : ''}`;
    const campioni = [...ospite.children].filter(n => /^campione/.test(n.getAttribute('slot') || '')).map(n => riquadro(n.getAttribute('slot'), '', 'tutta')).join('');
    if (scheda === 'Risultati') return campioni + cronaca(D) + `<section class="card tutta"><div class="testa"><h2>Ordine d’arrivo</h2><input type="search" id="cerca-risultati" placeholder="Cerca atleta o squadra…" value="${e_(cerca)}" aria-label="Cerca nei risultati"></div>${D.perCategoria.length ? `<div class="viste" role="group" aria-label="Classifica">${[['gen', 'Generale'], ['cat', 'Per categoria']].map(([k, n]) => `<button class="${vista === k ? 'on' : ''}" aria-pressed="${vista === k}" data-vista="${k}">${n}</button>`).join('')}</div>` : ''}<div id="tabella">${D.perCategoria.length && vista === 'cat' ? tabellaCategorie(D.perCategoria, D.relayRegionale) : tabella(filtrate, true)}</div>${D.relayRegionale && /^https:\/\/www\.trevisomtb\.it\//.test(D.relaySource) ? `<p class="fonte-sg" style="text-align:right;margin:14px 0 0;font-size:.8rem">Fonte: <a href="${e_(D.relaySource)}" target="_blank" rel="noopener">ordine d’arrivo TrevisoMTB (PDF)</a></p>` : ''}</section>${strisciaFonte()}${c_e('estere') ? riquadro('estere', '', 'tutta') : ''}${c_e('commenti') ? riquadro('commenti', '', 'tutta') : ''}`;
    if (scheda === 'Info Gara') return dalCalendario(D) + (conFci ? '' : informazioni(D.schedaInfo)) + (c_e('percorso') ? riquadro('percorso', 'Percorso', 'tutta') : '');
    if (scheda === 'Albo d’oro') return riquadro('albo', '', 'tutta');
    if (scheda === 'Iscritti' || scheda === 'Partenti') return riquadro(scheda.toLowerCase(), scheda, 'tutta');
    // foto e video. Il posto delle gallerie dei fotografi c'e' sempre: il sito le scarica solo quando quel punto si vede
    const restano = ordinaFoto();
    return `${fotografi()}${c_e('media') ? riquadro('media', '', 'tutta') : mediaVuoto()}
      ${restano ? `<div class="tutta altre-foto"><button data-tutte-foto>Mostra tutte le foto (altre ${restano})</button></div>` : ''}
      ${c_e('altrivideo') ? riquadro('altrivideo', '', 'tutta') : ''}
      ${c_e('gallerie') ? riquadro('gallerie', '', 'tutta') : '<div class="tutta"><slot name="gallerie"></slot></div>'}
      ${c_e('gallerieweb') ? riquadro('gallerieweb', '', 'tutta') : ''}`;
  }

  // la cronaca sta sopra l'ordine d'arrivo, accorciata: intera spingerebbe la classifica fuori dallo schermo
  function cronaca(D) {
    if (!c_e('cronaca')) return inBreve(D);
    const lunga = testo(figlio('cronaca')).length > 420;
    ospite.classList.toggle('cronaca-corta', lunga && !cronacaIntera);
    return `<section class="card sito tutta"><div class="testa"><h2>Cronaca</h2></div><slot name="cronaca"></slot>${lunga ? `<button class="leggi" data-cronaca aria-expanded="${cronacaIntera}">${cronacaIntera ? 'Mostra meno' : 'Continua a leggere'}</button>` : ''}</section>`;
  }

  const FASCE = [['ES', 'Esordienti'], ['AL', 'Allievi'], ['JUN', 'Juniores'], ['ELI', 'Elite-U23']];
  function barra(D, id) {
    const m = id.match(/_(ELI|JUN|AL|ES1|ES2)_([MF])$/), scritta = D.meta[1] || '';
    const fascia = m ? m[1].replace(/\d/, '') : /esord/i.test(scritta) ? 'ES' : /alliev/i.test(scritta) ? 'AL' : /junior/i.test(scritta) ? 'JUN' : /elite|under/i.test(scritta) ? 'ELI' : '';
    const genere = m ? m[2] : fascia ? (/donn|femm/i.test(scritta) ? 'F' : 'M') : '';
    const cx = /^\d{4,}_/.test(id) || document.body.classList.contains('disc-cx');
    const annoGara = (id.match(/(\d{4})-\d{2}-\d{2}/) || [])[1] || ((D.meta.join(' ').match(/\b(19|20)\d{2}\b/) || [])[0]) || '';
    // ciclocross: la stagione parte a settembre e si scrive 2026/27
    const meseGara = +((id.match(/\d{4}-(\d{2})-\d{2}/) || [])[1] || 9);
    const anno = cx && annoGara ? window.ICSN.annoCx(meseGara >= 9 ? annoGara : String(+annoGara - 1)) : annoGara;
    const bott = (t, on) => `<button class="${on ? 'on' : ''}" disabled>${t}</button>`;
    const categorie = D.categorie.length ? D.categorie.map((b, k) => `<button class="${b.classList.contains('active-cat') ? 'on' : ''}" data-categoria="${k}">${e_(testo(b))}</button>`).join('') : FASCE.map(([k, n]) => bott(n, k === fascia)).join('');
    // sul telefono le categorie stanno in un menu a tendina: la fila di pulsanti usciva dallo schermo (09/12/2026)
    const tendina = D.categorie.length > 1 ? `<select class="tendina-cat" aria-label="Categoria">${D.categorie.map((b, k) => `<option value="${k}"${b.classList.contains('active-cat') ? ' selected' : ''}>${e_(testo(b))}</option>`).join('')}</select>` : '';
    return `<div class="filtri" id="filtri"><div class="wrap">
      <button class="riassunto" aria-expanded="false"><span>${[cx ? 'Ciclocross' : 'Strada', genere === 'F' ? 'Donne' : genere ? 'Uomini' : '', (FASCE.find(x => x[0] === fascia) || [])[1], anno].filter(Boolean).join(' · ')}</span> <span>▾</span></button>
      <div class="gruppo"><b>Disciplina</b><div class="seg">${bott('Strada', !cx)}${bott('Ciclocross', cx)}</div></div>
      <div class="gruppo"><b>Settore</b><div class="seg">${bott('Uomini', genere === 'M')}${bott('Donne', genere === 'F')}</div></div>
      <div class="gruppo"><b>Categoria</b><div class="seg">${categorie}</div>${tendina}</div>
      <div class="gruppo stagione"><b>Stagione</b><select disabled aria-label="Stagione"><option>${e_(anno || 'Tutte')}</option></select></div></div></div>`;
  }

  function disegnaStoria(D) {
    const nome = bello(D.nome), l = D.edizioni;
    radice.getElementById('corpo').innerHTML = `${window.ICSN.testata('gare')}${barra(D, '')}
      <main class="wrap">
        <section class="hero gara-testa"><div class="sfondo" aria-hidden="true">Storia</div><figure class="azione vuota" aria-hidden="true"></figure>
          <div class="chi"><div class="maglie"><div class="tricolore" role="img" aria-label="Italia"></div></div><h1><b>${e_(nome)}</b></h1><div class="etichette"><span class="pill">Storia della corsa</span></div></div>
          <div class="rank vincitore"><div class="tit">Edizioni</div><div class="num">${l.length}</div>${l.length ? `<div class="pt">${e_((l.at(-1).titolo.match(/^\d{4}/) || [''])[0])} – ${e_((l[0].titolo.match(/^\d{4}/) || [''])[0])}</div>` : ''}</div></section>
        <div class="griglia">${l.map(e => `<section class="card"><div class="testa"><h2>${e_((e.titolo.match(/^\d{4}/) || ['Edizione'])[0])}</h2><a class="link" href="${e_(e.href)}">Classifica →</a></div><p class="nota">${e_(bello(e.titolo.replace(/^\d{4}\s*—\s*/, '')))}</p>${e.podio.length ? `<table class="podio">${e.podio.map(r => `<tr><td><span class="p p${parseInt(r.pos, 10) || ''}">${e_(r.pos)}°</span></td><td>${r.href ? `<a href="${e_(r.href)}"><b>${e_(bello(r.nome))}</b></a>` : `<b>${e_(bello(r.nome))}</b>`}<span class="sq">${e_(bello(r.squadra))}</span></td></tr>`).join('')}</table>` : '<p class="vuoto">Podio non disponibile.</p>'}</section>`).join('')}</div>
      </main>`;
    document.title = `${nome} · Storia · ICS`;
  }
  function disegna(D) {
    if (aperta().startsWith('storia:')) return disegnaStoria(D);
    const id = aperta(), nome = bello(D.nome), primo = D.righe[0];
    const foto = D.foto; if (scelta >= foto.length) scelta = 0;
    const etichette = D.programma ? [...involucro.querySelectorAll('.race-meta-chip')].map(testo) : D.meta;
    const categoria = D.programma ? '' : D.meta[1] || '';
    const resto = D.programma ? etichette : D.meta.filter((x, i) => i !== 1).map(x => x === x.toLowerCase() ? bello(x) : x);
    const iscritti = D.extra.map(b => testo(b).replace(/[^\p{L} ]/gu, '').trim());
    const schede = D.programma ? (iscritti.length ? ['Panoramica', ...iscritti] : []) : ['Risultati', 'Foto e video', 'Info Gara', ...iscritti, ...(D.senzaAlbo ? [] : ['Albo d’oro'])];
    if (!schede.includes(scheda)) scheda = schede[0] || '';
    const nMedia = schede.includes('Foto e video') ? quante() : 0;
    radice.getElementById('corpo').innerHTML = `${window.ICSN.testata('gare')}${barra(D, id)}
      <main class="wrap">
        <section class="hero gara-testa${foto.length ? ' conazione' : ''}"><div class="sfondo" aria-hidden="true">${e_(categoria)}</div>
          ${foto.length ? `<figure class="azione">${foto.map((f, i) => `<img data-i="${i}" ${i === scelta ? 'src' : 'data-src'}="${e_(f)}" class="${i === scelta ? 'vista' : ''}" alt="${e_(nome)}">`).join('')}</figure>` : '<figure class="azione vuota" aria-hidden="true"></figure>'}
          <div class="chi"><div class="maglie"><div class="tricolore" role="img" aria-label="Italia"></div>${D.occhiello ? `<span class="titolo">${e_(D.occhiello)}</span>` : ''}</div>
            <h1><b>${e_(nome)}</b></h1>
            <div class="etichette">${categoria ? `<span class="pill">${e_(categoria)}</span>` : ''}${resto.map(x => `<span>${e_(x)}</span>`).join('')}</div></div>
          ${primo ? '' : `<div class="rank storico"><div class="tit">${D.programma ? 'In programma' : 'Risultati'}</div><div class="num">—</div><div class="pt">${D.programma ? e_(D.occhiello.split('·').pop().trim()) : 'non disponibili'}</div></div>`}
          ${foto.length > 1 ? `<div class="comandi"><div class="punti">${foto.map((_, i) => `<button data-f="${i}" aria-label="Foto ${i + 1} di ${foto.length}"></button>`).join('')}</div></div>` : ''}</section>
        ${comandiGestione(D)}
        ${D.generale ? `<div class="anni"><a class="generale" href="${e_(D.generale.getAttribute('href'))}">← Classifica generale</a></div>` : ''}
        ${D.tappe.length ? `<div class="anni"><b>Tappe</b>${D.tappe.map((b, k) => `<button data-tappa="${k}" aria-pressed="${b.classList.contains('active-cat')}">${e_(testo(b))}</button>`).join('')}</div>` : ''}
        ${schede.length || D.condividi ? `<div class="barra"><div class="tabs" role="tablist">${schede.map(t => `<button role="tab" aria-selected="${t === scheda}" data-s="${e_(t)}">${e_(t)}${t === 'Foto e video' && nMedia ? ` (${nMedia})` : ''}</button>`).join('')}</div><div class="azioni">${D.condividi ? '<button data-condividi><svg class="i" viewBox="0 0 24 24"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 10.5 6.8-4M8.6 13.5l6.8 4"/></svg><span>Condividi</span></button>' : ''}</div></div>` : ''}
        <div class="griglia">${corpo(D)}</div>
      </main>`;
    mostra(scelta);
    document.title = `${nome} · ICS`;
  }
  let D = null;
  function mostra(i) {
    const l = D ? D.foto : []; if (!l[i]) return; scelta = i;
    radice.querySelectorAll('.azione img').forEach(x => { const k = +x.dataset.i; if ((k === i || k === (i + 1) % l.length) && x.dataset.src) { x.src = x.dataset.src; delete x.dataset.src; } x.classList.toggle('vista', k === i); });
    radice.querySelectorAll('.punti button').forEach(x => x.setAttribute('aria-current', String(+x.dataset.f === i)));
  }

  function aggiorna(forza) {
    sposta();
    const nuovo = dati();
    const ora = JSON.stringify([nuovo.edizioni.length, nuovo.senzaAlbo, nuovo.nome, nuovo.meta, nuovo.righe.map(r => [r.nome, r.punti, r.foto]), nuovo.perCategoria.length, nuovo.foto, nuovo.extra.length, nuovo.gestione.map(testo), nuovo.tappe.length, nuovo.categorie.length, !!nuovo.schedaInfo, nuovo.programma ? 0 : quante(), c_e('altrivideo'), testo(figlio('cronaca')).length, BLOCCHI.map(([n]) => c_e(n))]);
    D = nuovo;
    if (!forza && ora === firma) return;
    firma = ora;
    const attivo = radice.activeElement && radice.activeElement.id === 'cerca-risultati';
    disegna(D);
    if (attivo) { const x = radice.getElementById('cerca-risultati'); if (x) { x.focus(); x.setSelectionRange(x.value.length, x.value.length); } }
  }

  function clic(ev) {
    if (window.ICSN.clic(ev, radice)) return;
    const c = s => ev.target.closest ? ev.target.closest(s) : null;
    const s = c('[data-s]'); if (s) { scheda = s.dataset.s; const t = D.extra.find(b => testo(b).includes(scheda)); if (t) t.click(); if (scheda === 'Albo d’oro') { const b = q('#tab-albo'); if (b) b.click(); } return aggiorna(true); }
    if (c('[data-condividi]')) return D.condividi.click();
    const ins = c('[data-inserisci]'); if (ins) return inserisci(ins.dataset.inserisci);
    const v = c('[data-vista]'); if (v) { vista = v.dataset.vista; return aggiorna(true); }
    const g = c('[data-gestione]'); if (g) return D.gestione[+g.dataset.gestione].click();
    const r = c('[data-riga]'); if (r) return D.righe[+r.dataset.riga].comandi[+r.dataset.k].click();
    const k = c('[data-categoria]'); if (k) return D.categorie[+k.dataset.categoria].click();
    const t = c('[data-tappa]'); if (t) return D.tappe[+t.dataset.tappa].click();
    const f = c('[data-f]'); if (f) { ultimo = Date.now(); return mostra(+f.dataset.f); }
    if (c('[data-cronaca]')) { cronacaIntera = !cronacaIntera; return aggiorna(true); }
    if (c('[data-tutte-foto]')) { tutteFoto = true; return aggiorna(true); }
    if (c('.hero') && !c('a,button,.rank') && D.foto[scelta]) {
      // la copertina porta alla scheda con tutte le foto; nelle gare in programma quella scheda non c'e' e si apre la foto
      const f = radice.querySelector('[data-s="Foto e video"]');
      if (!f) return openPhotoLightbox(D.foto[scelta]);
      scheda = 'Foto e video'; aggiorna(true); radice.querySelector('.barra').scrollIntoView({ behavior: calma.matches ? 'auto' : 'smooth', block: 'start' });
    }
  }

  function chiudi() {
    if (ospite) ospite.remove();
    ospite = radice = involucro = D = null; firma = ''; percorso = '';
    document.documentElement.classList.remove('n-pagina-gara');
  }
  function controlla() {
    const id = aperta();
    if (!id) return chiudi();
    if (typeof globalData === 'undefined' || !globalData) return;
    const w = document.querySelector('main .gara-wrap');
    // pagina nuova o ridisegnata dal sito (altra gara, dopo una modifica): si riparte dai blocchi nuovi
    if (ospite && (percorso !== id || (w && w !== involucro))) { if (percorso !== id) { scheda = ''; cronacaIntera = tutteFoto = false; cerca = ''; scelta = 0; vista = 'gen'; } chiudi(); }
    if (!ospite) {
      if (!w || !w.querySelector('.race-name-display')) return;
      involucro = w; percorso = id;
      ({ ospite, radice } = window.ICSN.crea('n-gara-pagina', ['/nuovo/gara-pagina.css'], 'Carico la gara…'));
      w.closest('main').after(ospite);   // dopo la pagina del sito: i suoi comandi trovano prima i blocchi appena ridisegnati
      radice.addEventListener('click', clic);
      radice.addEventListener('change', ev => { if (ev.target.classList.contains('tendina-cat') && D) { const b = D.categorie[+ev.target.value]; if (b) b.click(); } });
      radice.addEventListener('input', ev => { if (ev.target.id === 'cerca-risultati') { cerca = ev.target.value; aggiorna(true); } });
      document.documentElement.classList.add('n-pagina-gara');
      window.scrollTo(0, 0);
      aggiorna(true);
    } else aggiorna(false);
  }
  addEventListener('popstate', controlla); addEventListener('hashchange', controlla);
  const calma = matchMedia('(prefers-reduced-motion: reduce)');
  setInterval(() => {
    controlla();
    if (!D || !radice || D.foto.length < 2 || calma.matches || document.hidden || document.getElementById('photo-lightbox') || radice.querySelector('.hero:hover') || Date.now() - ultimo < 5000) return;
    ultimo = Date.now(); mostra((scelta + 1) % D.foto.length);
  }, 500);
})();
