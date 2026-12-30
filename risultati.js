/* ============================================================
   ICS — pagina RISULTATI (v2), stessa famiglia della nuova Home:
   gare raggruppate per giorno, card compatte (foto/video a
   sinistra se ci sono, sempre i primi 3), vista Lista a tabella,
   lettore con le dirette YouTube davvero in onda in cima.
   La logica dati e i filtri restano in app.js (renderRisultati /
   renderRisultatiStorico): qui solo markup e il lettore live.
   ============================================================ */
'use strict';

(function () {
  const MESIL = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  const MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
  const GG = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
  const BAND_COLOR = { ELI: ['#2459E6', '#0B1B3A'], JUN: ['#0E8F7E', '#042B26'], AL: ['#C2670C', '#3B1D04'], ES: ['#7C3AED', '#1F0B47'] };
  const F_COLOR = ['#D6336C', '#3B0A1E'];
  const $ = id => document.getElementById(id);
  let seq = 0;

  const tc = s => String(s || '').toLowerCase().replace(/(^|[\s'’(-])([a-zà-ÿ])/g, (m, a, b) => a + b.toUpperCase());
  function raceTitle(n) {
    let s = String(n || '').replace(/\s+/g, ' ').trim();
    s = s.replace(/^(\d+)\s*[°^º]?\s+/, '$1° ');
    // Se prima di "2° Trofeo ..." resta solo un'indicazione generica (es. "GARA NAZIONALE -"), il nome vero è proprio la parte dopo: non tagliarla
    // Nel ciclocross il nome si mostra sempre intero; su strada si toglie il secondo trofeo (con il trattino che resterebbe appeso)
    const cx = typeof globalData !== 'undefined' && !!(globalData && globalData.meta && globalData.meta.disciplina === 'ciclocross');
    const _cut = cx ? s : s.replace(/\s+\d+\s*[°^º]?\s+(TROFEO|MEMORIAL|GRAN PREMIO|GP|COPPA)\b.*$/i, '').replace(/\s*[-–\/,:]+\s*$/, '');
    s = (/^(gara|prova)?\s*(nazionale|regionale|internazionale|open)?\s*(ciclocross)?$/i.test(_cut) ? s : _cut).replace(/(\d)\^/g, '$1°');
    s = tc(s).replace(/\b(Di|Del|Della|Delle|Dei|Degli|Da|De|E|In)\b/g, m => m.toLowerCase()).replace(/\bGp\b/g, 'GP').replace(/\bCx\b/g, 'CX');
    return s.replace(/^(\d+)° /, '$1° ');
  }
  const bandOf = code => String(code || 'ELI_M').replace(/_[MF]$/, '').replace(/^ES\d$/, 'ES');
  const colOf = code => String(code).endsWith('_F') ? F_COLOR : (BAND_COLOR[bandOf(code)] || BAND_COLOR.ELI);
  function cover(code) {
    const c = colOf(code), id = 'rsg' + (++seq);
    return `<svg viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c[0]}"/><stop offset="1" stop-color="${c[1]}"/></linearGradient></defs><rect width="400" height="240" fill="url(#${id})"/><path d="M-20 240 L150 118 Q205 78 330 92 L420 98 L420 240 Z" fill="rgba(0,0,0,.28)"/><path d="M40 240 L180 128 Q215 100 300 108" stroke="rgba(255,255,255,.55)" stroke-width="3" fill="none" stroke-dasharray="14 12"/></svg>`;
  }
  function dayLong(iso) { const d = new Date(iso + 'T00:00:00'); return `${GG[d.getDay()]} ${d.getDate()} ${MESIL[d.getMonth()]} ${d.getFullYear()}`; }
  function dayShort(iso) { const p = String(iso).split('-'); return `${+p[2]} ${MESI[+p[1] - 1]}`; }
  const getView = () => { try { return localStorage.getItem('ris-view') === 'list' ? 'list' : 'card'; } catch { return 'card'; } };
  function setView(v) { try { localStorage.setItem('ris-view', v); } catch {} }

  /* ---------- dati di una categoria: primi 3 con distacco ---------- */
  function podium(rows) {
    const sorted = rows.slice().sort((a, b) => a.posizione - b.posizione).slice(0, 3);
    const f = sorted[0] || {};
    const km = parseFloat(f.km), md = parseFloat(f.media);
    let time = String(f.tempo || '').trim();
    if (km > 0 && md > 0) { const s = Math.round(km / md * 3600); time = `${Math.floor(s / 3600)}h ${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}′ ${String(s % 60).padStart(2, '0')}″`; }
    return sorted.map(r => {
      const gap = r.posizione === 1 ? time : (r.tempo ? (/^\d+:\d\d:\d\d/.test(r.tempo) ? '' : '+') + String(r.tempo).trim().replace(/^(?:a|\+)\s*/, '').replace(/'/g, '′').replace(/"/g, '″') : r.senza_tempo ? '' : 's.t.');
      const cr = (typeof _regionalChampionByGara !== 'undefined' ? (_regionalChampionByGara[r.gara_id] || []) : []).filter(t => t.atleta_id === r.atleta_id).map(t => regionalJerseyHtml(t)).join('');
      return { pos: r.posizione, nome: tc(`${r.cognome} ${r.nome}`), id: r.atleta_id, gap, cr };
    });
  }
  const top3Html = list => `<ol class="hx-top3">${list.map(t => `<li><i class="hx-med p${t.pos}">${t.pos}</i>${t.id ? (t.cr ? `<span class="hx-nm"><a class="nm" href="/atleta/${esc(t.id)}">${esc(t.nome)}</a>${t.cr}</span>` : `<a class="nm" href="/atleta/${esc(t.id)}">${esc(t.nome)}</a>`) : `<span class="nm">${esc(t.nome)}</span>`}<span class="g">${esc(t.gap)}</span></li>`).join('')}</ol>`;

  // Staffetta (Team Relay): gara unica, i primi tre sono le squadre con sotto i loro componenti
  const squadreStaffetta = cats => {
    const righe = cats.flatMap(([, cd]) => cd.results || []);
    if (!righe.length || !righe.every(r => r.staffetta)) return null;
    const m = new Map();
    for (const r of righe) { const k = `${r.gruppo || ''}|${r.posizione}`; if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
    const classifiche = new Map();
    for (const g of m.values()) {
      const club = [...new Set(g.map(r => r.team).filter(Boolean))], rappresentativa = g[0].relay_team || '', una = !rappresentativa && club.length === 1, nome = g[0].gruppo || '';
      if (!classifiche.has(nome)) classifiche.set(nome, []);
      classifiche.get(nome).push({ pos: g[0].posizione, nome: rappresentativa || (una ? club[0] : 'Squadra mista'), href: una && g[0].team_id ? `/team/${g[0].team_id}` : '',
        chi: g.map(r => tc(r.cognome || r.nome || '')).join(' · ') });
    }
    return [...classifiche].map(([nome, l]) => ({ nome, squadre: l.sort((a, b) => a.pos - b.pos).slice(0, 3) }));
  };
  const top3Squadre = list => `<ol class="hx-top3">${list.map(t => `<li><i class="hx-med p${t.pos}">${t.pos}</i><span style="min-width:0">${t.href ? `<a class="nm" href="${esc(t.href)}" style="display:block">${esc(t.nome)}</a>` : `<span class="nm" style="display:block">${esc(t.nome)}</span>`}<small style="display:block;font-size:11px;color:var(--text-secondary)">${esc(t.chi)}</small></span><span class="g"></span></li>`).join('')}</ol>`;

  const shareBtn = id => id ? `<button class="rs-sh" type="button" title="Condividi risultati" aria-label="Condividi risultati" onclick="event.stopPropagation();window.quickShareGara('${esc(id)}')"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg></button>` : '';

  function tierBadges(race) {
    const out = [];
    // gara a tappe / a prove: etichetta con la tappa (es. "2ª Tappa") per ritrovare la serie
    try { if (typeof _stageBaseName === 'function' && _stageBaseName(race.nome)) out.push(`<span class="rs-bd" style="background:rgba(61,123,255,.14);color:#3D7BFF">${esc(_stageSuffixLabel(race.nome))}</span>`); } catch {}
    if (race._pro) out.push(`<span class="rs-bd" style="background:var(--text-primary);color:var(--bg-elevated)">PRO · ${esc(window.ProRaces ? window.ProRaces.label(race._proClasse) : '')}</span>`);
    if (race.campionato_italiano) out.push('<span class="rs-bd ci">CAMP. ITALIANO</span>');
    else if (race.campionato_regionale) out.push('<span class="rs-bd cr">CAMP. REGIONALE</span>');
    else if ((race.mult || 1) >= 2) out.push(`<span class="rs-bd m${race.mult >= 3 ? 3 : 2}">×${race.mult}</span>`);
    return out.join('');
  }

  /* ---------- media di una gara (foto in cache, video da globalData) ---------- */
  /* credit della foto (come nelle vecchie card): fotografo, oppure xpix.it / italiaciclismo.net */
  function photoCredit(p, src) {
    const x = String(src || (p && (p.url || p.filename)) || '');
    if (p && p.photographer) return p.photographer;
    if (p && p.display_name) return p.display_name;
    if ((p && (p.album_slug || p.source === 'xpix')) || /xpix/i.test(x)) return 'xpix.it';
    if ((p && p.source === 'italiaciclismo') || /italiaciclismo/i.test(x)) return 'italiaciclismo.net';
    return '';
  }
  // il credito della foto si vede solo aprendo la gara, non nelle card dei Risultati
  const creditChip = () => '';
  function mediaOf(race, ctx) {
    const cats = Object.values(race.byCategory || {});
    const gmap = globalData.garaToCalId || {};
    const calId = gmap[race.id] || toCalId(race.id);
    // staffetta: foto e video si caricano sulla sua pagina unica (id REL_<numero FCI>)
    const rel = cats.flatMap(c => c.results || []).map(r => r.relay).find(Boolean) || '';
    const vids = (globalData.videos || {})[calId] || (globalData.videos || {})[race.id] || (globalData.videos || {})[rel] || [];
    const _catDi = id => ((String(id || '').match(/_([A-Z0-9]+_[MF])$/) || [])[1] || '').replace(/^ES[12]_/, 'ES_');
    // la foto trovata tramite l'id senza categoria puo' essere di un'altra categoria della stessa gara: si scarta
    const _ok = (x, gid) => x && (!_catDi(x.gara_id) || !_catDi(gid) || _catDi(x.gara_id) === _catDi(gid)) ? x : null;
    const photo = cats.map(c => ctx.photosMap[c.gara_id] || _ok(ctx.photosMap[gmap[c.gara_id]], c.gara_id) || _ok(ctx.photosMap[toCalId(c.gara_id)], c.gara_id)).find(Boolean) || ctx.photosMap[race.id] || ctx.photosMap[rel] || null;
    const src = photo ? (photo.url ? icProxy(photo.url) : (photo.filename ? `${PHOTOS_BASE}/photos/${photo.filename}` : '')) : '';
    const v0 = vids[0] || null, kind = v0 ? videoKind(v0.url) : null;
    const ytThumb = kind === 'yt' ? `https://img.youtube.com/vi/${ytId(v0.url)}/hqdefault.jpg` : '';
    return { src: src || ytThumb, photo: src, credit: photoCredit(photo, src), vthumb: ytThumb, hasPhoto: !!src, vids: vids.length, live: !!(v0 && v0.is_live), has: !!(src || vids.length) };
  }

  function mediaBlock(code, m) {
    // foto e video affiancati (in verticale) quando ci sono entrambi, cosi' c'e' spazio per vederli
    const tile = (img, play, chips, cr) => `<div class="t">${cover(code)}${img ? `<img src="${esc(img)}" alt="" loading="lazy" onerror="this.remove()">` : ''}${cr ? creditChip(cr) : ''}${play ? '<span class="hx-play">▶</span>' : ''}${chips || ''}</div>`;
    const vChip = `<div class="hx-chips">${m.vids ? `<span>▶ ${m.vids}</span>` : ''}${m.live ? '<span style="background:#E3182D">DIRETTA</span>' : ''}</div>`;
    const tiles = [];
    if (m.photo) tiles.push(tile(m.photo, false, m.vids ? '' : `<div class="hx-chips"><span>📷</span>${m.live ? '<span style="background:#E3182D">DIRETTA</span>' : ''}</div>`, m.credit));
    if (m.vids) tiles.push(tile(m.vthumb, true, vChip));
    return `<div class="hx-rk-m rs-mm n${tiles.length}">${tiles.join('')}</div>`;
  }

  const modificaTipo = race => !race._pro && authUser()?.role === 'admin'
    ? '<button type="button" class="rs-btn" data-tipo-gara="' + esc(race.id) + '" onclick="event.stopPropagation();window.openAdminEdit(\'gara\',this.dataset.tipoGara)">Modifica tipo</button>'
    : '';
  /* ---------- card gara ---------- */
  function cardHtml(race, ctx) {
    const cal = ctx.calById[(globalData.garaToCalId || {})[race.id] || toCalId(race.id)] || ctx.calById[race.id] || null;
    const luogo = cal ? (cal.luogo || cal.regione || '') : (race.regione || '');
    const href = `/gara/${esc(race.id)}`;
    if (race._pending) {
      const m = mediaOf(race, ctx), code = race._categoriaLabel || '';
      const isToday = race.data === ctx.today;
      const spine = `<div class="hx-spine" style="--sp:#94A3B8"></div>`;
      const pcs = race._pcsResults ? (() => {
        const t3 = race._pcsResults.slice().sort((a, b) => a.posizione - b.posizione).slice(0, 3).map(r => {
          const parts = (r.rider_name || '').trim().split(/\s+/);
          const nome = parts.length > 1 ? parts.pop() : '';
          return { pos: r.posizione, nome: tc(`${parts.join(' ') || r.rider_name || ''} ${nome}`), id: r.atleta_id, gap: '' };
        });
        return top3Html(t3);
      })() : `<div class="rs-wait">${isToday ? 'Risultati non ancora disponibili. Sei in gara o hai una foto dell’ordine d’arrivo?' : 'Nessun risultato trovato per questa gara.'}</div>`;
      return `<div class="hx-rk ${m.has ? '' : 'nomedia'} rs-pend-card" data-href="${href}"${isToday ? ' data-pend="1"' : ''}>${m.has ? mediaBlock('ELI_M', m) : spine}<div class="hx-rk-b"><div class="hx-rk-h"><span class="hx-bd ${isToday ? 'hot' : ''}">${isToday ? 'OGGI' : dayShort(race.data).toUpperCase()}</span>${code ? `<span>${esc(tc(code))}</span>` : ''}${tierBadges(race)}</div><h3><a href="${href}">${esc(raceTitle(race.nome))}</a></h3><div class="hx-loc">${esc(tc(luogo))}</div>${modificaTipo(race)}${pcs}</div></div>`;
    }
    const cats = Object.entries(race.byCategory || {});
    const firstCode = cats[0] ? cats[0][0] : 'ELI_M';
    const m = mediaOf(race, ctx);
    const first = cats[0] && cats[0][1].results && cats[0][1].results[0] || {};
    const km = parseFloat(first.km) > 0 ? Math.round(parseFloat(first.km)) : '';
    const multi = cats.length > 1;
    const staffetta = squadreStaffetta(cats);
    const body = staffetta ? staffetta.map(c => `${staffetta.length > 1 ? `<div class="rs-catl">${esc(c.nome)}</div>` : ''}${top3Squadre(c.squadre)}`).join('')
      : cats.map(([code, cd]) => `${multi ? `<div class="rs-catl">${esc(catLabel(code) || code)}</div>` : ''}${top3Html(podium(cd.results || []))}`).join('');
    const col = colOf(firstCode)[0];
    window._risShareCache = window._risShareCache || {};
    return `<div class="hx-rk ${m.has ? '' : 'nomedia'}" data-href="${href}">${m.has ? mediaBlock(firstCode, m) : `<div class="hx-spine" style="--sp:${col}"></div>`}<div class="hx-rk-b"><div class="hx-rk-h">${tierBadges(race)}<span>${esc(staffetta ? 'Team Relay' : multi ? cats.map(c => catLabel(c[0]) || c[0]).join(' · ') : (catLabel(firstCode) || firstCode))}</span>${km ? `<span>·</span><span class="num">${km} km</span>` : ''}${staffetta ? '' : shareBtn(cats[0] && cats[0][1].gara_id)}</div><h3><a href="${href}">${esc(raceTitle(race.nome))}</a></h3><div class="hx-loc">${esc(tc(luogo))}</div>${body}${modificaTipo(race)}</div></div>`;
  }

  /* ---------- riga lista ---------- */
  function rowsHtml(race, ctx) {
    const href = `/gara/${esc(race.id)}`;
    const cal = ctx.calById[(globalData.garaToCalId || {})[race.id] || toCalId(race.id)] || ctx.calById[race.id] || null;
    const luogo = tc(cal ? (cal.luogo || cal.regione || '') : (race.regione || ''));
    const name = `<a href="${href}">${esc(raceTitle(race.nome))}</a><br><small>${esc(luogo)}</small>${modificaTipo(race)}`;
    if (race._pending) return `<tr data-href="${href}"><td>${name}</td><td>${esc(tc(race._categoriaLabel || ''))}</td><td>${tierBadges(race)}</td><td colspan="3" class="rs-wait">${race.data === ctx.today ? 'In attesa dei risultati' : 'Nessun risultato'}</td><td></td></tr>`;
    const m = mediaOf(race, ctx);
    const staffetta = squadreStaffetta(Object.entries(race.byCategory || {}));
    if (staffetta) return staffetta.map(c => {
      const cell = i => { const t = c.squadre[i]; return t ? `<span class="rs-w"><i class="hx-med p${t.pos}">${t.pos}</i>${t.href ? `<a href="${esc(t.href)}">${esc(t.nome)}</a>` : esc(t.nome)}</span>` : '—'; };
      return `<tr data-href="${href}"><td>${name}</td><td>Team Relay${staffetta.length > 1 ? ' · ' + esc(c.nome) : ''}</td><td>${tierBadges(race)}</td><td>${cell(0)}</td><td>${cell(1)}</td><td>${cell(2)}</td><td>${m.hasPhoto ? '📷 ' : ''}${m.vids ? '▶ ' + m.vids : ''}</td></tr>`;
    }).join('');
    return Object.entries(race.byCategory || {}).map(([code, cd]) => {
      const p = podium(cd.results || []);
      const cell = i => p[i] ? `<span class="rs-w"><i class="hx-med p${p[i].pos}">${p[i].pos}</i>${p[i].id ? `<a href="/atleta/${esc(p[i].id)}">${esc(p[i].nome)}</a>` : esc(p[i].nome)}</span>` : '—';
      return `<tr data-href="${href}"><td>${name}</td><td>${esc(catLabel(code) || code)}</td><td>${tierBadges(race)}</td><td>${cell(0)}</td><td>${cell(1)}</td><td>${cell(2)}</td><td>${m.hasPhoto ? '📷 ' : ''}${m.vids ? '▶ ' + m.vids : ''}</td></tr>`;
    }).join('');
  }
  const tableHead = '<thead><tr><th>Gara</th><th>Categoria</th><th>Valore</th><th>1°</th><th>2°</th><th>3°</th><th>Media</th></tr></thead>';

  /* ---------- elenco raggruppato per giorno ---------- */
  function listHtml(visible, all, ctx, renderOne, renderRow) {
    const counts = {};
    all.forEach(r => { counts[r.data] = (counts[r.data] || 0) + 1; });
    const list = getView() === 'list';
    let html = '', day = null, buf = [];
    const flush = () => {
      if (day === null) return;
      const n = counts[day] || buf.length;
      html += `<section><div class="rs-dayh"><h2>${esc(dayLong(day))}</h2><small>${n} gar${n === 1 ? 'a' : 'e'}</small><span class="line"></span></div>` +
        (list ? `<div class="rs-tbl"><table>${tableHead}<tbody>${buf.map(renderRow).join('')}</tbody></table></div>` : `<div class="hx-rlist">${buf.map(renderOne).join('')}</div>`) + '</section>';
      buf = [];
    };
    for (const r of visible) { if (r.data !== day) { flush(); day = r.data; } buf.push(r); }
    flush();
    return html;
  }

  /* ---------- gara storica (ciclismo.info) ---------- */
  function histCard(ev) {
    const href = `/gara/CIC_${esc(ev.id)}`;
    const cats = Object.entries(ev.categorie || {}).filter(([, t]) => t.length);
    const multi = cats.length > 1;
    const first = cats[0] ? cats[0][0] : '';
    const body = cats.map(([c, t]) => `${multi ? `<div class="rs-catl">${esc(String(c).replace(/_/g, ' '))}</div>` : ''}${top3Html(t.slice(0, 3).map(r => ({ pos: r.posizione, nome: tc(r.nome_completo || ''), id: r.atleta_id, gap: '' })))}`).join('');
    const photo = ev.photo_url ? mediaUrl(ev.photo_url) : '';
    const code = /DONNE|DONNA/i.test(first) ? 'ELI_F' : 'ELI_M';
    return `<div class="hx-rk ${photo ? '' : 'nomedia'}" data-href="${href}">${photo ? `<div class="hx-rk-m">${cover(code)}<img src="${esc(photo)}" alt="" loading="lazy" onerror="this.remove()">${creditChip(photoCredit(null, photo))}<div class="hx-chips"><span>📷</span></div></div>` : '<div class="hx-spine" style="--sp:#64748B"></div>'}<div class="hx-rk-b"><div class="hx-rk-h"><span>${esc(multi ? cats.map(c => String(c[0]).replace(/_/g, ' ')).join(' · ') : String(first).replace(/_/g, ' '))}</span></div><h3><a href="${href}">${esc(raceTitle(ev.nome))}</a></h3><div class="hx-loc">${esc(tc(ev.regione || ''))}</div>${body}</div></div>`;
  }
  function histRows(ev) {
    const href = `/gara/CIC_${esc(ev.id)}`;
    return Object.entries(ev.categorie || {}).filter(([, t]) => t.length).map(([c, t]) => {
      const cell = i => t[i] ? `<span class="rs-w"><i class="hx-med p${t[i].posizione}">${t[i].posizione}</i>${esc(tc(t[i].nome_completo || ''))}</span>` : '—';
      return `<tr data-href="${href}"><td><a href="${href}">${esc(raceTitle(ev.nome))}</a><br><small>${esc(tc(ev.regione || ''))}</small></td><td>${esc(String(c).replace(/_/g, ' '))}</td><td></td><td>${cell(0)}</td><td>${cell(1)}</td><td>${cell(2)}</td><td>${ev.photo_url ? '📷' : ''}</td></tr>`;
    }).join('');
  }

  /* ---------- guscio della pagina ---------- */
  function shellHtml(o) {
    const opt = (v, l, cur) => `<option value="${v}"${v === cur ? ' selected' : ''}>${l}</option>`;
    const sel = (id, fn, label, inner) => `<label class="hx-sel"><span class="sr">${label}</span><select id="${id}" onchange="window.${fn}(this.value)" aria-label="${label}"><option value="">${label}</option>${inner}</select></label>`;
    const years = []; for (let y = o.curYear; y >= 2007; y--) years.push(y);
    const seg = (v, l) => `<button type="button" data-g="${v}" onclick="window.risSetGenere('${v}')" aria-pressed="${o.genere === v}">${l}</button>`;
    return `<div class="hx-wrap rs-wrap">
      <div class="rs-head"><h1>Risultati</h1><span class="rs-cnt" id="ris-count"></span>
        <div class="rs-right">${window.seasonSelectHtml ? window.seasonSelectHtml('ris-year-sel', o.curYear, 'risSetYear') : ''}<div class="hx-seg" role="group" aria-label="Vista"><button type="button" id="ris-v-card" onclick="window.RisV2.setView('card')" aria-pressed="${getView() === 'card'}">Card</button><button type="button" id="ris-v-list" onclick="window.RisV2.setView('list')" aria-pressed="${getView() === 'list'}">Lista</button></div></div></div>
      <div id="ris-live"></div>
      <div class="rs-bar" role="search">
        <div class="hx-seg" id="ris-seg-genere" role="group" aria-label="Genere">${seg('', 'Tutti')}${seg('M', 'Uomini')}${seg('F', 'Donne')}</div>
        <input type="search" id="ris-search-input" class="rs-search" placeholder="Cerca gara o regione…" aria-label="Cerca" oninput="window.risSetSearch(this.value)" autocomplete="off">
        ${sel('ris-sel-month', 'risSetMonth', 'Tutti i mesi', ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'].map((m, i) => `<option value="${m}">${MESIL[i][0].toUpperCase() + MESIL[i].slice(1)}</option>`).join(''))}
        ${sel('ris-sel-cat', 'risSetCat', 'Tutte le categorie', '')}
        ${sel('ris-sel-region', 'risSetRegion', 'Tutte le regioni', o.regions.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join(''))}
        ${sel('ris-sel-tipo', 'risSetTipo', 'Tutti i tipi', '<option value="regionale">Regionali ×1</option><option value="nazionale">Nazionali ×2</option><option value="internazionale">Internazionali ×3</option><option value="campionato_regionale">Campionati Regionali</option><option value="campionato_italiano">Campionati Italiani</option><option value="tipo_pista">Tipo Pista</option>')}
        <button class="rs-miss" id="ris-missing-toggle" type="button" onclick="window.risToggleMissing()" aria-pressed="${o.missing}">⚠ Gare senza risultati</button>
      </div>
      <div id="ris-pend"></div>
      <div class="hx-layout"><div class="hx-col" id="ris-cards"></div><aside class="hx-col" id="ris-side"></aside></div>
    </div>`;
  }

  /* ---------- colonna destra ---------- */
  function sideHtml(o) {
    const cal = o.upcoming.map(g => { const p = String(g.data).split('-'); return `<a class="hx-calr" href="/calendario"><div class="d num">${p[2]}<small>${MESI[+p[1] - 1]}</small></div><div class="t">${esc(raceTitle(g.nome))}<small>${esc(tc(g.luogo || g.regione || ''))}</small></div><span class="hx-pill">${esc(tc(g.categoria || '').replace(/ E /g, ' · '))}</span></a>`; }).join('');
    return `<section class="hx-panel"><div class="hx-ph"><h2>Ultimo weekend</h2></div><div class="rs-kv"><span>Gare con risultati</span><b>${o.weekend}</b><span>Gare di oggi in attesa</span><b>${o.pending}</b></div></section>
      <section class="hx-panel"><div class="hx-ph"><h2>Prossime gare</h2><a href="/calendario">Calendario →</a></div>${cal || '<div class="hx-none">Nessuna gara in programma</div>'}</section>`;
  }

  /* ---------- lettore dirette ---------- */
  let liveSig = '|', liveItems = [], liveCur = 0, livePlaying = false, liveTimer = null, liveFetched = 0, livePoll = null;
  let liveYt = [];
  // Dirette fuori da YouTube (lettore enetres, Facebook): non si puo' sapere se sono in onda in questo momento,
  // quindi restano nel lettore per tutto il giorno della gara con la scritta "DIRETTA DI OGGI".
  function liveEmbed(url) {
    if (/^https:\/\/players\.cdn\.enetres\.net\/live\/[\w-]+/i.test(url)) return url;
    if (videoKind(url) === 'fb') return `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(fbEmbedUrl(url))}&show_text=false&autoplay=true`;
    return '';
  }
  function liveEsterne() {
    const oggi = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' }), perUrl = new Map();
    const tutti = (typeof globalData !== 'undefined' && globalData && globalData.videos) || {};
    for (const [gid, arr] of Object.entries(tutti)) {
      const i = gid.lastIndexOf('::');   // tappa caricata in anticipo: "gara::data della tappa"
      if ((i !== -1 ? gid.slice(i + 2) : (gid.match(/_(\d{4}-\d{2}-\d{2})/) || [])[1]) !== oggi) continue;
      for (const v of (Array.isArray(arr) ? arr : [])) {
        const embed = v && v.is_live && v.url ? liveEmbed(v.url) : '';
        // la stessa diretta messa su piu' gare si mostra una volta sola, con il collegamento a tutte
        if (!embed) continue;
        const title = String(v.title || '').replace(/Â(?=[°º])/g, '');
        if (perUrl.has(v.url)) perUrl.get(v.url).altre.push({ gara_id: gid, title });
        else perUrl.set(v.url, { video_id: v.url, gara_id: gid, title, altre: [], channel: v.channel === 'Amministratore' ? '' : (v.channel || ''), embed });
      }
    }
    return [...perUrl.values()];
  }
  const liveSrc = (c, muto) => c.embed || `https://www.youtube.com/embed/${encodeURIComponent(c.video_id)}?autoplay=1${muto ? '&mute=1' : ''}&rel=0`;
  const liveGara = c => `/gara/${esc(String(c.gara_id).split('::')[0])}`;
  const liveSotto = c => `${c.channel || !c.embed ? esc(c.channel || 'YouTube') + ' · ' : ''}<a href="${liveGara(c)}">Vai alla gara →</a>${(c.altre || []).map(g => ` · anche <a href="${liveGara(g)}">${esc(raceTitle(g.title) || 'altra gara')} →</a>`).join('')}`;
  function liveStop() { clearTimeout(liveTimer); liveTimer = null; }
  function liveTick() {
    liveStop();
    if (liveItems.length < 2 || livePlaying) return;
    liveTimer = setTimeout(() => { if (!$('ris-live')) return; liveCur = (liveCur + 1) % liveItems.length; liveDraw(); }, 8000);
  }
  function liveDraw() {
    const el = $('ris-live'); if (!el) { liveStop(); return; }
    if (!liveItems.length) { el.innerHTML = ''; return; }
    const c = liveItems[liveCur] || liveItems[0], many = liveItems.length > 1;
    el.innerHTML = `<div class="rs-stage${many ? '' : ' one'}${livePlaying ? ' paused' : ''}" id="rs-stg"><div class="vid" id="rs-vid">
        ${c.embed ? '' : `<img src="https://img.youtube.com/vi/${esc(c.video_id)}/hqdefault.jpg" alt="">`}
        <span class="bdg"><i></i>${c.embed ? 'DIRETTA DI OGGI' : 'IN DIRETTA'}</span><button class="pl" type="button" aria-label="Guarda la diretta" onclick="window.RisV2.play()">▶</button>
        <div class="cap"><b>${esc(c.title || '')}</b><small>${liveSotto(c)}</small></div></div>
      ${many ? `<div class="lst">${liveItems.map((l, i) => `<button class="it" type="button" onclick="window.RisV2.pick(${i})" aria-current="${i === liveCur}"><b>${esc(l.title || '')}</b><small>${esc(l.channel || '')}</small><span class="pg"></span></button>`).join('')}${liveItems.length === 2 ? '<button class="both" type="button" onclick="window.RisV2.both()">▦ Guarda entrambe insieme</button>' : ''}</div>` : ''}</div>`;
    liveTick();
  }
  async function liveRefresh(force) {
    if (!$('ris-live')) return;
    liveApplica();
    if (!force && Date.now() - liveFetched < 45000) return;
    liveFetched = Date.now();
    let d; try { const r = await fetch(`${API_BASE}/live-now`); if (!r.ok) return; d = await r.json(); } catch { return; }
    liveYt = [d.live, d.liveSecond].filter(x => x && x.video_id);
    liveApplica();
  }
  function liveApplica() {
    if (!$('ris-live')) return;
    const items = [...liveYt, ...liveEsterne()];
    const sig = items.map(i => i.video_id).join(',');
    if (sig === liveSig) { if (!$('ris-live').firstChild && items.length) { livePlaying = false; liveDraw(); } return; }
    const ora = livePlaying ? items.findIndex(i => i.video_id === (liveItems[liveCur] || {}).video_id) : -1;
    liveSig = sig; liveItems = items;
    if (ora !== -1 && $('ris-live').firstChild) { liveCur = ora; return; }   // non interrompe la diretta che si sta guardando
    liveCur = 0; livePlaying = false;
    liveDraw();
  }
  function liveStart() {
    liveRefresh(false);
    if (!livePoll) livePoll = setInterval(() => { if (!$('ris-live')) { clearInterval(livePoll); livePoll = null; liveStop(); liveSig = '|'; return; } liveRefresh(true); }, 60000);
  }

  window.RisV2 = {
    cardHtml, rowsHtml, listHtml, histCard, histRows, shellHtml, sideHtml, liveStart, getView, dayShort,
    setView(v) {
      setView(v);
      const a = $('ris-v-card'), b = $('ris-v-list');
      if (a) a.setAttribute('aria-pressed', String(v === 'card'));
      if (b) b.setAttribute('aria-pressed', String(v === 'list'));
      _risHistoricalYear ? renderRisultatiStorico(_risHistoricalYear) : renderRisultati();
    },
    play() {
      const c = liveItems[liveCur]; const v = $('rs-vid'); if (!c || !v) return;
      livePlaying = true; liveStop();
      const s = $('rs-stg'); if (s) s.classList.add('paused');
      v.innerHTML = `<iframe src="${esc(liveSrc(c))}" title="${esc(c.title || 'Diretta')}" frameborder="0" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`;
    },
    syncShell(o) {
      document.querySelectorAll('#ris-seg-genere button').forEach(b => b.setAttribute('aria-pressed', String((b.dataset.g || '') === (o.genere || ''))));
      const m = $('ris-missing-toggle'); if (m) m.setAttribute('aria-pressed', String(!!o.missing));
      const _ys = $('ris-year-sel'); if (_ys && o.year && !_ys.dataset.cx) _ys.value = String(Number(o.year));
    },
    loadMoreHtml(n) { return n > 0 ? `<button class="rs-more" type="button" onclick="window.risLoadMore()">Carica altre gare (${n})</button>` : ''; },
    both() {
      const el = $('ris-live'); if (!el || liveItems.length < 2) return;
      livePlaying = true; liveStop();
      el.innerHTML = `<div class="rs-stage one paused"><div class="rs-both">${liveItems.slice(0, 2).map(c => `<div class="bx"><div class="fr"><iframe src="${esc(liveSrc(c, true))}" title="${esc(c.title || 'Diretta')}" frameborder="0" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe></div><div class="tt"><b>${esc(c.title || '')}</b><small>${liveSotto(c)}</small></div></div>`).join('')}</div><div class="bar2"><button type="button" onclick="window.RisV2.single()">← Torna al lettore singolo</button><span>Audio spento: tocca un video per attivarlo.</span></div></div>`;
    },
    single() { livePlaying = false; liveDraw(); },
    pick(i) { liveCur = i; livePlaying = false; liveStop(); liveDraw(); liveStop(); const s = $('rs-stg'); if (s) s.classList.add('paused'); },
  };

  // click sull'intera card/riga = apre la gara (i link e i pulsanti interni vanno per conto loro)
  document.addEventListener('click', e => {
    const h = e.target.closest && e.target.closest('#ris-cards [data-href]');
    if (!h || e.target.closest('a, button')) return;
    navTo(h.getAttribute('data-href'));
  });
})();
