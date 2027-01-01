/* ============================================================
   ICS — Redazione social (privata, solo amministratori)
   Proposte per Instagram: si guardano, si corregge il testo, si approva e poi si pubblica. Niente parte da solo.
   Si scarica solo quando un admin apre la Redazione. Server: server/redazione-social.js
   ============================================================ */
'use strict';
(function () {
  const S = { dati: null, sel: null, n: 0, imgs: {}, lavoro: '', err: '', permessi: null, giro: 0, bozze: {}, letto: 0, chi: '' };   // bozze: testi scritti e non ancora salvati
  const api = (p, o) => apiCall('/admin/redazione/social' + p, o);
  const toast = (t, k) => { if (typeof showToast === 'function') showToast(t, k); };
  const STATI = { da_approvare: 'Da approvare', approvata: 'Approvata', in_pubblicazione: 'In pubblicazione', pubblicata: 'Pubblicata', scartata: 'Scartata' };
  const TIPI = { weekend: 'Carosello', numero: 'Post', dove: 'Storia', gara: 'Post' };
  const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  const GG = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
  const gg = iso => Number(iso.slice(8)), mese = iso => MESI[Number(iso.slice(5, 7)) - 1];
  const periodo = (a, b) => (a === b ? `${gg(a)} ${mese(a)}` : mese(a) === mese(b) ? `${gg(a)}-${gg(b)} ${mese(b)}` : `${gg(a)} ${mese(a)} - ${gg(b)} ${mese(b)}`);
  const CAT = { ELI_M: 'Elite-Under 23', ELI_F: 'Donne Elite-Under 23', JUN_M: 'Juniores', JUN_F: 'Donne Juniores', AL_M: 'Allievi', AL_F: 'Allieve', ES2_M: '2° anno', ES2_F: 'Donne 2° anno', ES1_M: '1° anno', ES1_F: 'Donne 1° anno' };
  const COMPLETA = { ES2_M: 'Esordienti 2° anno', ES2_F: 'Donne Esordienti 2° anno', ES1_M: 'Esordienti 1° anno', ES1_F: 'Donne Esordienti 1° anno' };
  const GRUPPI = [['ELI', 'Elite e Under 23'], ['JUN', 'Juniores'], ['AL', 'Allievi'], ['ES', 'Esordienti']];

  /* ---------- grafiche (1080 x 1350 per i post, 1080 x 1920 per le storie) ---------- */
  const W = 1080, M = 76, BIANCO = '#f3f5f8', GRIGIO = '#aab6c8', ROSA = '#ff5c93', FUCSIA = '#e0135c', ORO = '#f5c400';
  let caratteri = null;
  function caricaCaratteri() {
    if (!caratteri) caratteri = Promise.all([['ICSDisplay', 'display.ttf'], ['ICSUi', 'ui.ttf']].map(async ([n, u]) => { const f = await new FontFace(n, `url(/video/font/${u})`, { weight: '100 900' }).load(); document.fonts.add(f); }))
      .catch(e => { caratteri = null; throw new Error('caratteri della grafica non caricati: ' + e.message); });
    return caratteri;
  }
  const font = (c, peso, px, disp) => { c.font = `${peso} ${px}px ${disp ? 'ICSDisplay' : 'ICSUi'}, 'Inter Tight', Arial, sans-serif`; };
  // scrive su una riga: rimpicciolisce fino al 70% e poi accorcia con i puntini
  function riga(c, t, x, y, max, px, { peso = 700, disp = false, col = BIANCO, al = 'left', min = 0.7 } = {}) {
    let s = String(t || ''), k = px; c.fillStyle = col; c.textAlign = al; c.textBaseline = 'alphabetic'; font(c, peso, k, disp);
    while (c.measureText(s).width > max && k > px * min) { k -= 1; font(c, peso, k, disp); }
    if (c.measureText(s).width > max) { while (s.length > 1 && c.measureText(s + '…').width > max) s = s.slice(0, -1).trimEnd(); s += '…'; }
    c.fillText(s, x, y); c.textAlign = 'left'; return c.measureText(s).width;
  }
  function righe(c, t, max, px, n, disp) {                                  // a capo su parole intere, al massimo n righe
    font(c, 900, px, disp); const out = ['']; for (const p of String(t).split(' ')) { const u = out.length - 1, prova = (out[u] + ' ' + p).trim(); if (!out[u] || c.measureText(prova).width <= max) out[u] = prova; else out.push(p); }
    return out.length > n ? [...out.slice(0, n - 1), out.slice(n - 1).join(' ')] : out;
  }
  const scatola = (c, x, y, w, h, r, col) => { c.fillStyle = col; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); };
  async function tela(H, etichetta, fonti, alto = 0, basso = 0) {
    await caricaCaratteri();
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const c = cv.getContext('2d');
    let g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#172a45'); g.addColorStop(1, '#0e1b2d'); c.fillStyle = g; c.fillRect(0, 0, W, H);
    g = c.createRadialGradient(W * .35, H * .35, 0, W * .35, H * .35, W * .9); g.addColorStop(0, 'rgba(224,19,92,.25)'); g.addColorStop(1, 'rgba(224,19,92,0)'); c.fillStyle = g; c.fillRect(0, 0, W, H);
    c.strokeStyle = 'rgba(243,245,248,.05)'; c.lineWidth = 2; for (let x = -H; x < W + H; x += 118) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x + H * .58, H); c.stroke(); }
    const logo = await _getLogo(); if (logo) { const h = 92; c.drawImage(logo, M, alto + 66, h * logo.naturalWidth / logo.naturalHeight, h); }
    font(c, 800, 32); const t = etichetta.toUpperCase(), w = c.measureText(t).width + 64; scatola(c, W - M - w, alto + 80, w, 62, 31, FUCSIA); riga(c, t, W - M - 32, alto + 122, w, 32, { peso: 800, al: 'right' });
    riga(c, 'Dati: ' + fonti.join(', '), W / 2, H - basso - 88, W - 2 * M, 28, { peso: 600, col: GRIGIO, al: 'center' });
    riga(c, 'italiacyclingstats.com', W / 2, H - basso - 48, W - 2 * M, 34, { peso: 800, col: ROSA, al: 'center' });
    return { cv, c };
  }
  const disciplina = d => (d.length > 1 ? 'Strada e CX' : d[0] === 'cx' ? 'Ciclocross' : 'Strada');
  async function graficheWeekend(d) {
    const quando = periodo(d.dal, d.al), out = [], v = d.vincitori.slice(0, d.mostrati);
    { const { cv, c } = await tela(1350, disciplina(d.discipline), d.fonti);
      if (d.filtro) { riga(c, 'I VINCITORI', M, 540, W - 2 * M, 150, { peso: 900, disp: true }); riga(c, d.filtro, M, 640, W - 2 * M, 66, { peso: 800, col: ORO, min: .5 }); }
      else { riga(c, 'TUTTI I', M, 510, W - 2 * M, 150, { peso: 900, disp: true }); riga(c, 'VINCITORI', M, 650, W - 2 * M, 150, { peso: 900, disp: true }); }
      riga(c, quando.toUpperCase(), M, 738, W - 2 * M, 58, { peso: 800, col: ROSA });
      const luoghi = [...new Map(d.luoghi.map(l => [l.luogo, l])).values()];
      if (luoghi.length <= 6) { const col = Math.min(3, luoghi.length), w = (W - 2 * M - (col - 1) * 30) / col; luoghi.forEach((l, i) => { const x = M + (i % col) * (w + 30), y = 830 + Math.floor(i / col) * 170; c.fillStyle = ORO; c.fillRect(x, y, w, 6); const r = righe(c, l.luogo, w, 40, 2); r.forEach((t, k) => riga(c, t, x, y + 56 + k * 44, w, 40, { peso: 800 })); riga(c, l.regione, x, y + 56 + r.length * 42, w, 32, { peso: 500, col: GRIGIO }); }); }
      else { c.fillStyle = ORO; c.fillRect(M, 830, W - 2 * M, 6); riga(c, `${d.totale} vincitori`, M, 912, W - 2 * M, 60, { peso: 800 }); riga(c, `${luoghi.length} località`, M, 978, W - 2 * M, 44, { peso: 500, col: GRIGIO }); }
      out.push(cv); }
    let pagine = GRUPPI.flatMap(([g, nome]) => { const l = v.filter(x => x.cod.startsWith(g)), n = Math.ceil(l.length / 11), per = Math.ceil(l.length / (n || 1)); return Array.from({ length: n }, (_, i) => [nome, l.slice(i * per, (i + 1) * per)]); });
    if (pagine.length > 9 || d.filtro) { pagine = []; for (let i = 0; i < v.length; i += 9) { const l = v.slice(i, i + 9); pagine.push([d.filtro || [...new Set(l.map(x => GRUPPI.find(([g]) => x.cod.startsWith(g))[1]))].join(' · '), l]); } }
    for (const [nome, l] of pagine) {
      const { cv, c } = await tela(1350, quando, d.fonti); riga(c, nome.toUpperCase(), M, 272, W - 2 * M, 84, { peso: 900, disp: true });
      const h = Math.min(150, Math.floor(900 / l.length)), sp = h > 100 ? 14 : 8;
      l.forEach((x, i) => {
        const y = 318 + i * h, hh = h - sp; scatola(c, M, y, W - 2 * M, hh, 18, 'rgba(255,255,255,.075)');
        const px = Math.min(44, hh * .46), sotto = [CAT[x.cod], x.team].filter(Boolean).join(' · '), cy = y + hh / 2;
        riga(c, x.nome, M + 30, cy + px * .02, 560, px, { peso: 800 }); riga(c, sotto, M + 30, cy + px * .78, 860, Math.min(28, hh * .35), { peso: 500, col: GRIGIO });
        riga(c, x.luogo, W - M - 30, cy, 290, Math.min(32, hh * .36), { peso: 800, col: ORO, al: 'right' });
      });
      out.push(cv);
    }
    return out;
  }
  async function graficheNumero(d) {
    const { cv, c } = await tela(1350, 'Il numero', d.fonti), n = String(d.numero);
    font(c, 900, 330, true); const w = Math.min(430, c.measureText(n).width); riga(c, n, M, 480, 430, 330, { peso: 900, disp: true, col: ORO });
    riga(c, 'VITTORIE', M + w + 44, 350, W - 2 * M - w - 44, 82, { peso: 900, disp: true });
    riga(c, d.disc === 'cx' ? 'nel ciclocross' : 'su strada', M + w + 44, 412, W - 2 * M - w - 44, 46, { peso: 700 }); riga(c, `stagione ${d.stagione}`, M + w + 44, 468, W - 2 * M - w - 44, 46, { peso: 700 });
    const r = righe(c, d.nome.toUpperCase(), W - 2 * M, 112, 2, true); r.forEach((t, i) => riga(c, t, M, 620 + i * 108, W - 2 * M, 112, { peso: 900, disp: true, min: .5 }));
    const y0 = 620 + (r.length - 1) * 108; riga(c, [d.categoria, d.team].filter(Boolean).join(' · '), M, y0 + 62, W - 2 * M, 38, { peso: 800, col: ROSA });
    const l = d.vittorie.slice(-4), piu = d.vittorie.length > 4, alto = y0 + (piu ? 138 : 104), h = Math.min(104, Math.floor((1222 - alto) / l.length));
    if (piu) riga(c, 'Le ultime 4', M, alto - 18, 400, 32, { peso: 700, col: GRIGIO });
    l.forEach((x, i) => { const y = alto + i * h, hh = h - 12; scatola(c, M, y, W - 2 * M, hh, 18, 'rgba(255,255,255,.075)'); riga(c, x.luogo, M + 30, y + hh / 2 + 13, 640, 38, { peso: 800 }); riga(c, `${gg(x.data)} ${mese(x.data).slice(0, 3)}`, W - M - 30, y + hh / 2 + 12, 200, 34, { peso: 800, col: ORO, al: 'right' }); });
    return [cv];
  }
  async function graficheDove(d) {                                          // le fasce in alto e in basso restano libere: le coprono i pulsanti di Instagram
    const { cv, c } = await tela(1920, disciplina(d.discipline), d.fonti, 200, 330);
    riga(c, 'DOVE SI CORRE', M, 480, W - 2 * M, 118, { peso: 900, disp: true }); riga(c, periodo(d.dal, d.al).toUpperCase() + (d.filtro ? ' · ' + d.filtro : ''), M, 548, W - 2 * M, 48, { peso: 800, col: ROSA, min: .5 });
    if (d.gare.length === 1) {                                              // una gara sola: tutto in grande
      const g = d.gare[0], l = righe(c, g.luogo || g.nome, W - 2 * M, 130, 3, true); c.fillStyle = ORO; c.fillRect(M, 640, W - 2 * M, 6);
      l.forEach((t, i) => riga(c, t, M, 800 + i * 130, W - 2 * M, 130, { peso: 900, disp: true, min: .5 })); let y = 800 + (l.length - 1) * 130 + 90;
      if (g.luogo) righe(c, g.nome, W - 2 * M, 46, 3).forEach(t => { riga(c, t, M, y, W - 2 * M, 46, { peso: 700 }); y += 58; });
      riga(c, [g.tipo, g.regione].filter(Boolean).join(' · '), M, y + 8, W - 2 * M, 40, { peso: 500, col: GRIGIO }); return [cv];
    }
    const altre = d.totale - d.gare.length, h = Math.min(190, Math.floor((altre ? 800 : 860) / d.gare.length));
    d.gare.forEach((g, i) => {
      const y = 590 + i * h, hh = h - 14, cy = y + hh / 2; scatola(c, M, y, W - 2 * M, hh, 24, 'rgba(255,255,255,.085)');
      riga(c, String(gg(g.data)), M + 88, cy + 14, 110, 66, { peso: 900, disp: true, col: ORO, al: 'center' }); riga(c, `${GG[new Date(g.data + 'T12:00:00').getDay()]} ${mese(g.data).slice(0, 3)}`, M + 88, cy + 46, 130, 26, { peso: 700, col: GRIGIO, al: 'center' });
      riga(c, g.luogo || g.nome, M + 180, cy - 8, W - 2 * M - 210, 44, { peso: 800 }); riga(c, [g.tipo, g.luogo ? g.nome : '', g.regione].filter(Boolean).join(' · '), M + 180, cy + 34, W - 2 * M - 210, 30, { peso: 500, col: GRIGIO, min: .8 });
    });
    if (altre > 0) riga(c, `e ${altre === 1 ? 'un\'altra gara' : `altre ${altre} gare`} nel calendario del sito`, W / 2, 1432, W - 2 * M, 36, { peso: 700, al: 'center' });
    return [cv];
  }
  async function graficheGara(d) {                                          // una categoria: i primi 10; piu categorie: i podi, tre per immagine dopo la copertina
    const gruppi = d.categorie.map(cod => [cod, d.arrivi.filter(x => x.cod === cod)]), pagine = [], out = [], quando = periodo(d.data, d.data), eti = disciplina(d.discipline), larga = W - 2 * M;
    for (let i = 0, n = Math.ceil(gruppi.length / 3); n > 0; n--) { const k = Math.ceil((gruppi.length - i) / n); pagine.push(gruppi.slice(i, i + k)); i += k; }   // divisi in parti uguali: nessuna pagina quasi vuota
    if (pagine.length > 1) {
      const { cv, c } = await tela(1350, eti, d.fonti), r = righe(c, d.luogo.toUpperCase(), larga, 140, 3, true);
      riga(c, 'I PODI', M, 470, larga, 66, { peso: 800, col: ORO }); r.forEach((t, i) => riga(c, t, M, 610 + i * 136, larga, 140, { peso: 900, disp: true, min: .5 }));
      const y = 610 + (r.length - 1) * 136; riga(c, quando.toUpperCase(), M, y + 84, larga, 58, { peso: 800, col: ROSA }); c.fillStyle = ORO; c.fillRect(M, y + 130, larga, 6);
      if (d.nome) righe(c, d.nome, larga, 40, 2).forEach((t, i) => riga(c, t, M, y + 196 + i * 50, larga, 40, { peso: 700 }));
      const y2 = y + (d.nome ? 310 : 200), passo = Math.min(52, Math.floor((1210 - y2) / Math.ceil(gruppi.length / 2))); gruppi.forEach(([cod], i) => riga(c, COMPLETA[cod] || CAT[cod], M + (i % 2) * (larga / 2), y2 + Math.floor(i / 2) * passo, larga / 2 - 20, 36, { peso: 600, col: GRIGIO })); out.push(cv);
    }
    for (const pag of pagine) {
      const { cv, c } = await tela(1350, eti, d.fonti), sola = gruppi.length === 1, n = pag.reduce((t, g) => t + g[1].length, 0);
      riga(c, d.luogo.toUpperCase(), M, 272, larga, 84, { peso: 900, disp: true, min: .5 }); riga(c, [quando, pagine.length > 1 ? '' : d.nome].filter(Boolean).join(' · '), M, 322, larga, 34, { peso: 700, col: ROSA });
      const h = Math.min(sola ? 104 : n <= 6 ? 122 : 88, Math.floor((870 - pag.length * 66) / n)); let y = 350;
      for (const [cod, l] of pag) {
        riga(c, COMPLETA[cod] || CAT[cod], M, y + 42, larga, 38, { peso: 800, col: ORO }); y += 60;
        for (const x of l) {
          const hh = h - 10, cy = y + hh / 2, px = Math.min(n <= 6 ? 46 : 40, hh * .5); scatola(c, M, y, larga, hh, 16, 'rgba(255,255,255,.075)');
          riga(c, String(x.pos), M + 50, cy + px * .36, 70, px, { peso: 900, disp: true, col: x.pos === 1 ? ORO : BIANCO, al: 'center' });
          riga(c, x.nome, M + 100, cy + px * .36, x.team ? 430 : 800, px, { peso: 800 }); if (x.team) riga(c, x.team, W - M - 26, cy + px * .3, 350, Math.min(26, hh * .36), { peso: 500, col: GRIGIO, al: 'right' });
          y += h;
        }
        y += 6;
      }
      out.push(cv);
    }
    return out;
  }
  const GRAFICHE = { weekend: graficheWeekend, numero: graficheNumero, dove: graficheDove, gara: graficheGara };
  async function immagini(p) {                                              // disegnate una volta per ogni versione dei dati
    const k = p.id + '|' + p.firma; if (!S.imgs[k]) S.imgs[k] = GRAFICHE[p.tipo](p.dati).then(l => l.map(cv => cv.toDataURL('image/jpeg', 0.9))).catch(e => { delete S.imgs[k]; throw e; });
    return S.imgs[k];
  }

  /* ---------- pagina ---------- */
  const scelta = () => ((S.dati && S.dati.proposte) || []).find(p => p.id === S.sel) || null;
  const box = () => document.querySelector('.rd-social');
  const aperta = p => ['da_approvare', 'approvata', 'in_pubblicazione'].includes(p.stato);
  const testoDi = p => (S.bozze[p.id] != null ? S.bozze[p.id] : p.testo);
  const segno = { ok: '✓', avviso: '!', blocca: '✕' };
  function conta(t) { const h = (t.match(/#[\p{L}\d_]+/gu) || []).length; return `${t.length} di 2.200 caratteri · ${h} di 30 hashtag`; }
  function scheda(p) {
    const ctl = p.controlli || [], blocco = ctl.some(c => c.esito === 'blocca'), chiuso = !aperta(p), occ = S.lavoro ? 'disabled' : '';
    return `<article class="sx-scheda"><div class="sx-ante ${p.tipo === 'dove' ? 'st' : ''}"><div class="sx-img" aria-live="polite"><small class="rd-muted">Preparo le immagini…</small></div>
        <div class="sx-giu" hidden><button type="button" data-sx="prima" aria-label="Immagine precedente">‹</button><span></span><button type="button" data-sx="dopo" aria-label="Immagine successiva">›</button></div></div>
      <div><h3>${esc(p.titolo)}</h3><p class="rd-muted sx-sub">${TIPI[p.tipo]} · <b class="sx-st s-${p.stato}">${STATI[p.stato]}</b></p>
        ${p.nota ? `<p class="sx-nota">${esc(p.nota)}</p>` : ''}
        ${p.tipo === 'numero' && !chiuso && (p.dati.altri || []).length > 1 ? `<label class="sx-l">Atleta<select id="sx-altro" ${occ}>${p.dati.altri.map(a => `<option value="${esc(a.id)}" ${a.id === p.dati.scelto ? 'selected' : ''}>${esc(a.nome)} (${a.numero} vittorie)</option>`).join('')}</select></label>` : ''}
        ${p.tipo === 'dove' ? '<p class="rd-muted">Le storie non hanno un testo sotto: tutto è nell\'immagine.</p>' : `<label class="sx-l">Testo del post<textarea id="sx-testo" rows="13" ${chiuso || S.lavoro ? 'readonly' : ''}>${esc(testoDi(p))}</textarea></label><p class="rd-muted sx-conta">${conta(testoDi(p))}${testoDi(p) !== p.testo ? ' · da salvare' : ''}</p>`}
        ${ctl.length ? `<h4>Controlli</h4><ul class="sx-ctl">${ctl.map(c => `<li class="c-${c.esito}"><i aria-hidden="true">${segno[c.esito]}</i><span>${c.esito === 'blocca' ? '<b>Da correggere:</b> ' : ''}${esc(c.testo)}</span></li>`).join('')}</ul>` : ''}
        <div class="sx-az">${p.stato === 'da_approvare' ? `<button type="button" class="si" data-sx="approva" ${occ || (p.vuota ? 'disabled' : '')}>Approva</button>` : ''}
          ${p.stato === 'approvata' || p.stato === 'in_pubblicazione' ? `<button type="button" class="si" data-sx="pubblica" ${occ || (blocco ? 'disabled' : '')}>Pubblica su Instagram</button>` : ''}
          ${!chiuso && p.tipo !== 'dove' ? `<button type="button" data-sx="salva" ${occ}>Salva il testo</button><button type="button" data-sx="riscrivi" ${occ}>Altra versione (AI)</button>` : ''}
          <button type="button" data-sx="scarica" ${occ}>Scarica le immagini</button>
          ${!chiuso ? `<button type="button" data-sx="scarta" ${occ}>Scarta</button>` : p.stato === 'scartata' ? `<button type="button" data-sx="riprendi" ${occ}>Riprendi</button>` : ''}</div>
        <p class="sx-esito" role="status">${esc(S.lavoro || S.err)}</p></div></article>`;
  }
  function impostazioni() {
    const e = (S.dati && S.dati.esclusi) || [], ai = (S.dati && S.dati.ai) || {};
    return `<details class="rd-box sx-imp"><summary>Permessi foto, atleti esclusi e spesa</summary>
      <h4>Permessi delle foto per Instagram</h4><p class="rd-muted">Vale anche per il pulsante Instagram della finestra Condividi. Senza la spunta la grafica esce senza foto. Per i minorenni serve anche il consenso dei genitori.</p>
      <div class="sx-perm">${S.permessi ? S.permessi.map((a, i) => `<div><label><input type="checkbox" data-perm="${i}" ${a.permesso ? 'checked' : ''}> <b>${esc(a.autore)}</b></label><small class="rd-muted">${esc(a.nota)}</small></div>`).join('') : '<small class="rd-muted">Elenco non disponibile.</small>'}</div>
      ${S.permessi ? '<div class="sx-agg"><input id="sx-autore" type="text" maxlength="80" placeholder="Nome dell\'autore" aria-label="Nome dell\'autore"><button type="button" class="admin-edit-btn" data-sx="autore">Aggiungi autore con permesso</button></div>' : ''}
      <h4>Atleti da non usare mai</h4><label class="sx-l">Un nome per riga (nome e cognome)<textarea id="sx-esclusi" rows="3">${esc(e.join('\n'))}</textarea></label><button type="button" class="admin-edit-btn" data-sx="esclusi">Salva elenco</button>
      <p class="rd-muted">Testi riscritti dall'AI questo mese: ${ai.speso == null ? 'spesa non disponibile' : Number(ai.speso).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' $'} su ${ai.limite || 3} $. Immagini e controlli non costano nulla.</p></details>`;
  }
  const avvisa = () => document.dispatchEvent(new CustomEvent('rd-social'));   // l'ufficio si aggiorna da qui
  function disegna() {
    avvisa(); const b = box(); if (!b) return;
    const imp = b.querySelector('.sx-imp'), impAperto = !!(imp && imp.open), arch = b.querySelector('.sx-arch'), archAperto = !!(arch && arch.open);
    if (!S.dati) { b.innerHTML = `<div class="hx-panel"><h3>Instagram</h3><p class="rd-muted">${esc(S.err || 'Carico le proposte…')}</p></div>`; return; }
    const l = S.dati.proposte, vive = l.filter(aperta), vecchie = l.filter(p => !aperta(p)), p = scelta(), n = l.filter(x => x.stato === 'da_approvare').length;
    const voce = x => `<button type="button" class="sx-voce" data-id="${esc(x.id)}" aria-pressed="${x.id === S.sel}"><b>${esc(x.titolo)}</b><span>${TIPI[x.tipo]}${x.richiesta ? ' chiesto da te' : ''} · <i class="sx-st s-${x.stato}">${STATI[x.stato]}</i></span></button>`;
    b.innerHTML = `<div class="hx-panel"><div class="sx-testa"><div><h3>Proposte per Instagram</h3><p class="rd-muted">${n ? `${n} da approvare. Senza il tuo ok non esce nulla.` : 'Nessuna proposta da approvare.'}</p></div><button type="button" class="admin-edit-btn" data-sx="aggiorna" ${S.lavoro ? 'disabled' : ''}>Aggiorna le proposte</button></div>
      <div class="sx-area"><div class="sx-lista">${vive.map(voce).join('') || '<p class="rd-muted">Nessuna gara con risultati negli ultimi giorni.</p>'}
        ${vecchie.length ? `<details class="sx-arch" ${archAperto || (p && !aperta(p)) ? 'open' : ''}><summary>Pubblicate e scartate (${vecchie.length})</summary>${vecchie.map(voce).join('')}</details>` : ''}</div>${p ? scheda(p) : ''}</div>
      ${impostazioni()}</div>`;
    b.querySelector('.sx-imp').open = impAperto;
    if (p) mostraImmagini(p);
  }
  async function mostraImmagini(p) {
    const giro = ++S.giro; let l; const el = () => box() && box().querySelector('.sx-img');
    try { l = await immagini(p); } catch (e) { if (giro === S.giro && el()) el().innerHTML = `<small class="rd-err">${esc(e.message)}</small>`; return; }
    if (giro !== S.giro || !el()) return;
    S.n = Math.max(0, Math.min(S.n, l.length - 1)); el().innerHTML = `<img src="${l[S.n]}" alt="Immagine ${S.n + 1} di ${l.length}: ${esc(p.titolo)}">`;
    const g = box().querySelector('.sx-giu'); g.hidden = l.length < 2; g.querySelector('span').textContent = `${S.n + 1} di ${l.length}`; g.querySelector('[data-sx="prima"]').disabled = S.n === 0; g.querySelector('[data-sx="dopo"]').disabled = S.n === l.length - 1;
  }
  const metti = p => { delete S.bozze[p.id]; const i = S.dati.proposte.findIndex(x => x.id === p.id); if (i >= 0) S.dati.proposte[i] = p; };
  const testoOra = () => { const t = box().querySelector('#sx-testo'); return t ? t.value : undefined; };
  async function fai(testo, fn, chi) {                                     // chi: l'addetto dell'ufficio che si vede al lavoro
    if (S.lavoro) return; S.chi = chi || 'Revisore'; const p = scelta(), t = testoOra(); if (p && t !== undefined && aperta(p) && t !== p.testo) S.bozze[p.id] = t;   // il testo scritto non si perde se qualcosa va storto
    S.lavoro = testo; S.err = ''; disegna();
    try { await fn(p, t); } catch (e) { S.err = e.message || 'Errore'; toast(S.err, 'error'); }
    S.lavoro = ''; disegna();
  }
  const salvaSeCambiato = async (p, t) => { if (t === undefined) return p; const r = await api('/' + encodeURIComponent(p.id), { method: 'PUT', body: { testo: t } }); metti(r.proposta); return r.proposta; };
  const cambiaStato = (testo, stato) => fai(testo, async (p, t) => {
    const r = await api('/' + encodeURIComponent(p.id), { method: 'PUT', body: { ...(t === undefined ? {} : { testo: t }), stato, firma: p.firma } }); metti(r.proposta);
    if (r.cambiata) throw new Error('I dati sono appena cambiati: guarda la nuova versione e approva di nuovo');
  });
  async function rileggi(prepara) { S.dati = prepara ? await api('/prepara', { method: 'POST', body: {} }) : await api(''); S.letto = Date.now(); if (!scelta()) { const p = S.dati.proposte.find(aperta); S.sel = p ? p.id : null; S.n = 0; } }
  const AZIONI = {
    prima: () => { S.n--; mostraImmagini(scelta()); }, dopo: () => { S.n++; mostraImmagini(scelta()); },
    aggiorna: () => fai('Rileggo risultati e calendario…', async (p, t) => { if (p && aperta(p)) await salvaSeCambiato(p, t); await rileggi(true); }, 'Programmazione'),
    approva: () => cambiaStato('Controllo i dati…', 'approvata'), scarta: () => cambiaStato('Scarto…', 'scartata'), riprendi: () => cambiaStato('Riprendo…', 'da_approvare'),
    salva: () => fai('Salvo e ricontrollo…', salvaSeCambiato),
    riscrivi: () => fai('Scrivo un\'altra versione…', async (p, t) => { await salvaSeCambiato(p, t); metti((await api(`/${encodeURIComponent(p.id)}/testo`, { method: 'POST', body: {} })).proposta); }, 'Revisore'),
    scarica: () => fai('Preparo i file…', async p => { (await immagini(p)).forEach((u, i) => { const a = document.createElement('a'); a.href = u; a.download = `${p.id.toLowerCase()}-${i + 1}.jpg`; a.click(); }); }, 'Grafico'),
    pubblica: () => fai('Pubblico su Instagram…', async (p, t) => {
      const q = await salvaSeCambiato(p, t); if (q.stato !== 'approvata' && q.stato !== 'in_pubblicazione') throw new Error('Hai cambiato il testo: approvalo di nuovo prima di pubblicare');
      const l = await immagini(q); if (!confirm(`Pubblicare ora ${q.kind === 'story' ? 'la storia' : 'il post'} sul profilo Instagram ICS?\n\n${q.titolo}\n${l.length} ${l.length === 1 ? 'immagine' : 'immagini'}`)) return;
      try { await api(`/${encodeURIComponent(q.id)}/pubblica`, { method: 'POST', body: { images: l, firma: q.firma } }); toast('Pubblicato su Instagram'); } finally { await rileggi(false).catch(() => {}); }
    }, 'Caporedattore'),
    autore: () => { const v = box().querySelector('#sx-autore').value.trim(); if (v.length < 3) return toast('Scrivi il nome dell\'autore', 'error'); return salvaPermessi([...S.permessi.filter(a => a.autore.toLowerCase() !== v.toLowerCase()), { autore: v, permesso: true, nota: 'Permesso segnato a mano' }]); },
    esclusi: () => { const nomi = box().querySelector('#sx-esclusi').value.split('\n').map(s => s.trim()).filter(Boolean); if (nomi.some(x => x.split(/\s+/).length < 2)) return toast('Scrivi nome e cognome, uno per riga', 'error'); return fai('Salvo l\'elenco…', async (p, t) => { if (p && aperta(p)) await salvaSeCambiato(p, t); S.dati = await api('/esclusi', { method: 'PUT', body: { esclusi: nomi } }); }); },
  };
  const salvaPermessi = autori => fai('Salvo i permessi…', async () => { S.permessi = (await api('/foto-permessi', { method: 'PUT', body: { autori } })).autori; }, 'Grafico');
  async function cambiaVoce(id) {                                           // il testo non salvato si salva prima di cambiare proposta
    const p = scelta(), t = testoOra(); if (p && aperta(p) && t !== undefined && t !== p.testo) await fai('Salvo il testo…', salvaSeCambiato);
    if (S.err) return; S.sel = id; S.n = 0; disegna();
    const s = box().querySelector('.sx-scheda'); if (s && window.innerWidth < 900) s.scrollIntoView({ block: 'start' });
  }
  // un post chiesto al Caporedattore: la risposta e una proposta nuova, una domanda con le scelte o un perche no
  async function chiedi(corpo) {
    if (!S.dati) return { messaggio: S.err || 'Un momento: sto ancora leggendo i dati del sito.' };
    if (S.lavoro) return { messaggio: 'Un momento: la redazione sta finendo un altro lavoro.' };
    let r = null;
    await fai('Cerca i dati per la tua richiesta…', async (p, t) => {
      if (p && aperta(p)) await salvaSeCambiato(p, t); r = await api('/chiedi', { method: 'POST', body: corpo });
      if (r.id) { S.dati = { proposte: r.proposte, esclusi: r.esclusi, prossime: r.prossime, ai: r.ai }; S.letto = Date.now(); S.sel = r.id; S.n = 0; }
    }, 'Caporedattore');
    if (!r) { const m = S.err || 'Richiesta non riuscita'; S.err = ''; disegna(); return { messaggio: m }; }
    return r;
  }
  function lega(b) {
    b.onclick = ev => { const v = ev.target.closest('.sx-voce'); if (v) { if (!S.lavoro) cambiaVoce(v.dataset.id); return; } const a = ev.target.closest('[data-sx]'); if (a && AZIONI[a.dataset.sx]) AZIONI[a.dataset.sx](); };
    b.oninput = ev => { if (ev.target.id === 'sx-testo') S.bozze[S.sel] = ev.target.value; if (ev.target.id === 'sx-testo') b.querySelector('.sx-conta').textContent = conta(ev.target.value) + ' · da salvare'; };
    b.onchange = ev => {
      if (ev.target.id === 'sx-altro') { const id = ev.target.value; fai('Cambio atleta…', async p => metti((await api('/' + encodeURIComponent(p.id), { method: 'PUT', body: { scelta: id } })).proposta), 'Analista'); }
      if (ev.target.dataset.perm) { const i = Number(ev.target.dataset.perm), si = ev.target.checked; if (si && !confirm(`Hai il permesso di ${S.permessi[i].autore} per usare le sue foto su Instagram?`)) { ev.target.checked = false; return; } salvaPermessi(S.permessi.map((a, k) => (k === i ? { ...a, permesso: si, nota: si ? 'Permesso segnato a mano' : 'Permesso tolto' } : a))); }
    };
  }
  const CSS = `.rd-social{margin:0 0 16px}.sx-testa{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;flex-wrap:wrap}.sx-testa{margin:0 0 12px}.sx-testa p{margin:2px 0 0}
.sx-area{display:grid;grid-template-columns:270px minmax(0,1fr);gap:18px;align-items:start}.sx-lista{display:grid;gap:8px}
.sx-voce{display:block;width:100%;text-align:left;padding:10px 12px;min-height:56px;border:2px solid rgba(128,128,128,.28);border-radius:10px;background:transparent;color:inherit;font:inherit;cursor:pointer;margin:0 0 6px}.sx-voce[aria-pressed=true]{border-color:#e0135c}.sx-voce b,.sx-voce span{display:block}.sx-voce span{font-size:.84rem;opacity:.85}
.sx-st{font-style:normal;font-weight:700}.sx-st.s-approvata,.sx-st.s-pubblicata{color:#15915a}.sx-arch summary{cursor:pointer;padding:8px 0}
.sx-scheda{display:grid;grid-template-columns:minmax(0,340px) minmax(0,1fr);gap:20px}.sx-scheda h3{margin:0}.sx-scheda h4,.sx-imp h4{margin:14px 0 6px}.sx-sub{margin:2px 0 12px}
.sx-img{aspect-ratio:4/5;border-radius:8px;overflow:hidden;background:rgba(128,128,128,.14);display:grid;place-items:center}.sx-ante.st .sx-img{aspect-ratio:9/16}.sx-img img{width:100%;height:100%;display:block}
.sx-giu{display:flex;justify-content:space-between;align-items:center;margin-top:8px}.sx-giu[hidden]{display:none}.sx-giu button{width:44px;height:44px;border-radius:50%;border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit;font-size:20px;cursor:pointer}.sx-giu button:disabled{opacity:.35}
.sx-l{display:block;font-weight:700;margin:0 0 4px}.sx-l textarea,.sx-l select,.sx-agg input{display:block;width:100%;box-sizing:border-box;margin:6px 0 0;padding:10px;font:inherit;font-weight:400;line-height:1.45;color:inherit;background:transparent;border:1px solid rgba(128,128,128,.5);border-radius:8px}.sx-l select option{color:#111;background:#fff}.sx-conta{margin:0 0 8px;font-size:.84rem}
.sx-nota{padding:8px 10px;border-radius:8px;background:rgba(245,196,0,.2)}.sx-ctl{list-style:none;padding:0;margin:0 0 14px}.sx-ctl li{display:grid;grid-template-columns:22px 1fr;gap:6px;padding:6px 0;border-top:1px solid rgba(128,128,128,.22);font-size:.92rem}.sx-ctl i{font-style:normal;font-weight:800;color:#15915a}.sx-ctl .c-avviso i{color:#b26a00}.sx-ctl .c-blocca i,.sx-ctl .c-blocca b{color:#dc2626}
.sx-az{display:flex;flex-wrap:wrap;gap:8px}.sx-az button{min-height:44px;padding:0 14px;border-radius:10px;border:1px solid rgba(128,128,128,.5);background:transparent;color:inherit;font:inherit;font-weight:700;cursor:pointer}.sx-az .si{background:#e0135c;border-color:#e0135c;color:#fff;flex:1 1 180px}.sx-az button:disabled{opacity:.5;cursor:default}.sx-esito{min-height:1.4em;font-weight:700;margin:10px 0 0}
.sx-perm>div{padding:6px 0;border-top:1px solid rgba(128,128,128,.22)}.sx-perm label{display:flex;gap:8px;align-items:center;min-height:32px}.sx-agg{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.sx-agg input{flex:1 1 200px;width:auto;margin:0}
.rd-social :focus-visible{outline:3px solid #e0135c;outline-offset:2px}
@media(max-width:1100px){.sx-area{grid-template-columns:minmax(0,1fr)}}@media(max-width:760px){.sx-scheda{grid-template-columns:minmax(0,1fr)}.sx-ante{max-width:360px;width:100%;margin:0 auto}}`;
  async function monta() {
    const b = box(); if (!b) return;
    if (!document.getElementById('sx-css')) { const s = document.createElement('style'); s.id = 'sx-css'; s.textContent = CSS; document.head.appendChild(s); }
    lega(b); disegna(); if (S.dati || S.carico) return;
    S.carico = true; S.err = '';
    try { const [, per] = await Promise.all([rileggi(true), api('/foto-permessi').catch(() => null)]); S.permessi = per && per.autori; } catch (e) { S.err = 'Proposte non disponibili: ' + (e.message || 'errore'); }
    S.carico = false; disegna();
  }
  window.ICSRedazioneSocial = { monta, chiedi, apri: id => { if (!S.lavoro && S.dati && S.dati.proposte.some(p => p.id === id)) cambiaVoce(id); },
    stato: () => ({ proposte: S.dati && S.dati.proposte, prossime: S.dati && S.dati.prossime, ai: S.dati && S.dati.ai, permessi: S.permessi, lavoro: S.lavoro, err: S.err, chi: S.chi }),
    azzera: () => { if (!S.carico && !S.lavoro && Date.now() - S.letto > 5 * 60000) { S.dati = null; S.err = ''; } } };
})();
