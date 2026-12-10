// Video da "Condividi" per corridori e team (bozza, 10/12/2026).
// Usa gli stessi dati della grafica di Condividi (window._shareAtletaData / window._shareTeamData):
//   atleta: { cognome, nome, cat, team, punti, pos, p1, p2, p3, p4_10, gare, photo_url }
//   team:   { nome, cat, punti, pos, p1, p2, p3, p4_10, atleti:[{cognome, nome, puntiTot}] }
//   in piu', facoltativo: vittorie:[{src, gara, data, atleta}] tutte le foto delle vittorie della stagione:
//   se ci sono, dopo la scheda passano a tutto schermo (2,6 s l'una, meno se sono tante) e il video si allunga.
// Il video e' verticale 9:16 (1080x1920), 12 secondi (fino a circa 30 con le foto), fatto nel browser di chi condivide:
// nessun costo sul server. Ogni fotogramma dipende solo dal tempo t (disegna(ctx, t, ...)),
// cosi' anteprima e registrazione sono identiche.
(function () {
  'use strict';
  const W = 1080, H = 1920, DURATA = 11;
  const C = { bg: '#0e1b2d', bg2: '#172a45', line: '#2a4269', ink: '#f3f5f8', mut: '#9aa6b8', acc: '#e0135c', oro: '#f5c400', arg: '#cfd6df', bro: '#d08a4a' };
  const F = { d: "'ICSDisplay', 'Montserrat', 'Inter Tight', sans-serif", u: "'ICSUi', 'Source Sans 3', 'Inter Tight', sans-serif" };
  const SAFE = { x: 72, top: 250, bottom: 1490 };   // fuori dai pulsanti di Instagram/Facebook/TikTok

  // ---------- tempo e movimento
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const prog = (t, a, b) => clamp((t - a) / (b - a));
  const outCubic = x => 1 - Math.pow(1 - x, 3);
  const outBack = (x, s = 1.6) => 1 + (s + 1) * Math.pow(x - 1, 3) + s * Math.pow(x - 1, 2);
  const inCubic = x => x * x * x;
  const molla = (t, t0, dur = 0.55) => { const x = prog(t, t0, t0 + dur); return x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.exp(-6 * x) * Math.cos(9 * x); };
  const conta = (t, t0, dur, n) => Math.round(outCubic(prog(t, t0, t0 + dur)) * n);
  const USCITA = 9.0;                               // da qui la scheda se ne va (poi le foto, poi il finale)
  // tutte le foto delle vittorie: 2,6 secondi l'una, piu' veloci se sono tante (al massimo 18 secondi di foto)
  const nFoto = R => (R && R.vittorie ? R.vittorie.length : 0);
  const passo = R => Math.max(1.0, Math.min(2.6, 18 / Math.max(1, nFoto(R))));   // almeno 1 secondo a foto
  const tempoFoto = R => nFoto(R) * passo(R);
  const APRE = 0.9;                                  // il logo ICS che si rompe: la scheda parte dopo
  const GRAF = 4.2;                                  // secondi del grafico "profilo di tappa"
  const tGraf = R => (R && R.andamento && R.andamento.length >= 3 ? GRAF : 0);
  const durata = R => APRE + DURATA + tGraf(R) + tempoFoto(R);
  const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  const giorno = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ''); return m ? `${+m[3]} ${MESI[+m[2] - 1]} ${m[1]}` : ''; };
  const PICCOLE = new Set(['di', 'del', 'della', 'dei', 'delle', 'dal', 'da', 'il', 'la', 'le', 'lo', 'e', 'a', 'al', 'in', 'con', 'per', 'sul']);
  const bello = s => String(s || '').toLowerCase().replace(/(^|[\s'’(-])(\p{L})/gu, (x, a, b) => a + b.toUpperCase())
    .split(' ').map((w, i) => i && PICCOLE.has(w.toLowerCase()) ? w.toLowerCase() : w).join(' ');
  const via = t => inCubic(prog(t, USCITA, USCITA + 0.4));

  // ---------- disegno
  function font(ctx, peso, px, fam) { ctx.font = `${peso} ${px}px ${fam}`; }
  function adatta(ctx, testo, maxW, px, peso, fam, min = 40) {
    for (let s = px; s >= min; s -= 2) { font(ctx, peso, s, fam); if (ctx.measureText(testo).width <= maxW) return s; }
    return min;
  }
  function rrect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }
  function testo(ctx, s, x, y, colore, align = 'left', alpha = 1) {
    ctx.save(); ctx.globalAlpha *= alpha; ctx.fillStyle = colore; ctx.textAlign = align; ctx.textBaseline = 'alphabetic'; ctx.fillText(s, x, y); ctx.restore();
  }
  // parola che entra lettera per lettera dal basso, dentro una maschera
  function lettere(ctx, s, x, y, colore, t, t0, px, align = 'left') {
    const tot = ctx.measureText(s).width;
    let cx = align === 'center' ? x - tot / 2 : x;
    ctx.save(); ctx.beginPath(); ctx.rect(0, y - px * 1.05, W, px * 1.3); ctx.clip();
    for (let i = 0; i < s.length; i++) {
      const k = molla(t, t0 + i * 0.028, 0.6);
      const w = ctx.measureText(s[i]).width;
      if (k > 0) testo(ctx, s[i], cx, y + (1 - k) * px * 1.1, colore, 'left');
      cx += w;
    }
    ctx.restore();
  }
  function sfondo(ctx, t) {
    const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, C.bg2); g.addColorStop(1, C.bg);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    // bagliore che si sposta piano
    const gx = W * (0.25 + 0.5 * Math.sin(t * 0.35)), gy = H * (0.35 + 0.1 * Math.cos(t * 0.27));
    const r = ctx.createRadialGradient(gx, gy, 0, gx, gy, 900);
    r.addColorStop(0, 'rgba(224,19,92,0.20)'); r.addColorStop(1, 'rgba(224,19,92,0)');
    ctx.fillStyle = r; ctx.fillRect(0, 0, W, H);
    // strisce diagonali (come una strada che scorre)
    ctx.save(); ctx.globalAlpha = 0.05; ctx.strokeStyle = C.ink; ctx.lineWidth = 2;
    const off = (t * 90) % 120;
    for (let x = -H; x < W + H; x += 120) { ctx.beginPath(); ctx.moveTo(x + off, 0); ctx.lineTo(x + off - H * 0.6, H); ctx.stroke(); }
    ctx.restore();
  }
  function testata(ctx, t, d, R) {
    const k = molla(t, 0.1, 0.7), a = 1 - via(t);
    ctx.save(); ctx.globalAlpha = a;
    if (R.logo) {
      const h = 92, w = R.logo.naturalWidth * h / R.logo.naturalHeight;
      ctx.drawImage(R.logo, SAFE.x - (1 - k) * 60, SAFE.top + 8, w, h);
    }
    // categoria e stagione a destra
    const cat = String(d.cat || '').toUpperCase(), stag = 'STAGIONE ' + (d.stagione || new Date().getFullYear());
    font(ctx, 800, 34, F.u); const wc = ctx.measureText(cat).width + 44;
    const x = W - SAFE.x - wc + (1 - molla(t, 0.3)) * 80;
    if (cat) { rrect(ctx, x, SAFE.top + 14, wc, 56, 28); ctx.fillStyle = C.acc; ctx.fill(); testo(ctx, cat, x + wc / 2, SAFE.top + 54, '#fff', 'center'); }
    font(ctx, 700, 28, F.u); testo(ctx, stag, W - SAFE.x, SAFE.top + 112, C.mut, 'right', molla(t, 0.45));
    ctx.restore();
  }
  function riquadro(ctx, x, y, w, h, k, bordo) {
    ctx.save(); ctx.globalAlpha *= k;
    rrect(ctx, x, y + (1 - k) * 60, w, h, 26); ctx.fillStyle = 'rgba(255,255,255,0.06)'; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = bordo || C.line; ctx.stroke(); ctx.restore();
  }
  function numeroGrande(ctx, t, x, y, w, h, t0, valore, etichetta, colore, suffisso = '') {
    const k = molla(t, t0, 0.6);
    riquadro(ctx, x, y, w, h, k, colore);
    if (k <= 0) return;
    const v = typeof valore === 'number' ? conta(t, t0 + 0.1, 1.3, valore).toLocaleString('it-IT') + suffisso : valore;
    font(ctx, 900, 150, F.d); adatta(ctx, v, w - 50, 150, 900, F.d, 70);
    testo(ctx, v, x + w / 2, y + h * 0.66 + (1 - k) * 60, colore, 'center', k);
    font(ctx, 800, 30, F.u); testo(ctx, etichetta, x + w / 2, y + h - 34 + (1 - k) * 60, C.mut, 'center', k);
  }
  function celle(ctx, t, y, h, voci, t0) {
    const gap = 22, w = (W - 2 * SAFE.x - gap * 3) / 4, max = Math.max(1, ...voci.map(v => v[1]));
    voci.forEach(([etichetta, n, colore], i) => {
      const x = SAFE.x + i * (w + gap), k = molla(t, t0 + i * 0.12, 0.55);
      riquadro(ctx, x, y, w, h, k);
      if (k <= 0) return;
      // barra che cresce in proporzione
      const bw = (w - 40) * (n / max) * outCubic(prog(t, t0 + 0.2 + i * 0.12, t0 + 1.4 + i * 0.12));
      ctx.save(); ctx.globalAlpha = k;
      rrect(ctx, x + 20, y + h - 30, w - 40, 10, 5); ctx.fillStyle = 'rgba(255,255,255,0.10)'; ctx.fill();
      if (bw > 1) { rrect(ctx, x + 20, y + h - 30, Math.max(10, bw), 10, 5); ctx.fillStyle = colore; ctx.fill(); }
      ctx.restore();
      font(ctx, 900, 96, F.d); testo(ctx, String(conta(t, t0 + 0.2 + i * 0.12, 1.1, n)), x + w / 2, y + 112 + (1 - k) * 60, colore, 'center', k);
      font(ctx, 800, 26, F.u); testo(ctx, etichetta, x + w / 2, y + h - 52, C.ink, 'center', k);
    });
  }
  function fotoTonda(ctx, t, R, d, cx, cy, r) {
    const k = molla(t, 0.55, 0.8);
    if (k <= 0) return;
    ctx.save(); ctx.translate(cx, cy); ctx.scale(k, k);
    ctx.beginPath(); ctx.arc(0, 0, r + 10, 0, Math.PI * 2); ctx.fillStyle = C.acc; ctx.fill();
    ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.clip();
    if (R.foto) {
      const im = R.foto, s = Math.max(2 * r / im.naturalWidth, 2 * r / im.naturalHeight) * (1.12 - 0.08 * prog(t, 0.5, USCITA)); // leggero zoom lento
      ctx.drawImage(im, -im.naturalWidth * s / 2, -r, im.naturalWidth * s, im.naturalHeight * s);   // viso in alto
    } else {
      ctx.fillStyle = C.bg2; ctx.fillRect(-r, -r, 2 * r, 2 * r);
      const ini = (String(d.nome || '')[0] || '') + (String(d.cognome || '')[0] || '');
      font(ctx, 900, r * 0.9, F.d); testo(ctx, ini.toUpperCase(), 0, r * 0.32, C.ink, 'center');
    }
    ctx.restore();
  }
  function finale(ctx, t, R, d, tipo) {
    const k = molla(t, USCITA + 0.42, 0.8);
    if (k <= 0) return;
    ctx.save(); ctx.globalAlpha = clamp(k);
    if (R.logo) {
      const w = 760 * (0.85 + 0.15 * k), h = R.logo.naturalHeight * w / R.logo.naturalWidth;
      ctx.drawImage(R.logo, (W - w) / 2, 640 - h / 2, w, h);
    }
    const nome = tipo === 'team' ? String(d.nome || '') : `${d.nome || ''} ${d.cognome || ''}`.trim();
    font(ctx, 800, 44, F.u); adatta(ctx, nome.toUpperCase(), W - 2 * SAFE.x, 44, 800, F.u, 28);
    testo(ctx, nome.toUpperCase(), W / 2, 930, C.ink, 'center', prog(t, USCITA + 0.6, USCITA + 1));
    font(ctx, 700, 34, F.u); testo(ctx, 'Tutti i risultati e le classifiche su', W / 2, 1060, C.mut, 'center', prog(t, USCITA + 0.8, USCITA + 1.2));
    font(ctx, 900, 58, F.d); testo(ctx, 'italiacyclingstats.com', W / 2, 1140, C.acc, 'center', prog(t, USCITA + 0.9, USCITA + 1.3));
    ctx.restore();
  }
  // "profilo di tappa": le gare della stagione sono i chilometri, il piazzamento e' l'altitudine (1° = in cima)
  function grafico(ctx, t, R, tipo) {
    const n = tGraf(R); if (!n) return;
    const s0 = USCITA, s1 = USCITA + GRAF;
    if (t < s0 - 0.1 || t > s1 + 0.5) return;
    const A = R.andamento, a = clamp((t - s0) / 0.35) * (1 - prog(t, s1, s1 + 0.4));
    if (a <= 0) return;
    ctx.save(); ctx.globalAlpha = a;
    const x0 = SAFE.x + 70, x1 = W - SAFE.x - 10, yTop = 640, yBase = 1250, MAXP = 10;
    const giorni = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5;
    const m0 = A[0][0].slice(0, 7) + '-01', ultimo = A[A.length - 1][0];
    const fineMese = new Date(Date.UTC(+ultimo.slice(0, 4), +ultimo.slice(5, 7), 1)).toISOString().slice(0, 10);
    const g0 = giorni(m0), g1 = giorni(fineMese);
    const X = s => x0 + (giorni(s) - g0) / (g1 - g0) * (x1 - x0);
    const Y = p => yTop + (Math.min(p, MAXP) - 1) / (MAXP - 1) * (yBase - 80 - yTop);
    // titolo
    const kt = molla(t, s0 + 0.05, 0.6);
    font(ctx, 800, 30, F.u); testo(ctx, 'LA STAGIONE GARA PER GARA', SAFE.x, SAFE.top + 180 + (1 - kt) * 40, C.acc, 'left', kt);
    font(ctx, 900, 72, F.d); testo(ctx, tipo === 'team' ? 'Il profilo del team' : 'Il profilo della stagione', SAFE.x, SAFE.top + 260 + (1 - kt) * 40, C.ink, 'left', kt);
    font(ctx, 700, 30, F.u); testo(ctx, `${A.length} piazzamenti nei primi 10${tipo === 'team' ? ' (il migliore del team in ogni gara)' : ''}`, SAFE.x, SAFE.top + 310, C.mut, 'left', kt);
    // righe di riferimento come i GPM: 1°, 3°, 10°
    [[1, '1°', C.oro], [3, '3°', C.arg], [10, '10°', C.mut]].forEach(([p, l, c]) => {
      ctx.save(); ctx.setLineDash([10, 12]); ctx.strokeStyle = c; ctx.globalAlpha *= 0.45; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x0, Y(p)); ctx.lineTo(x1, Y(p)); ctx.stroke(); ctx.restore();
      font(ctx, 900, 30, F.d); testo(ctx, l, x0 - 16, Y(p) + 10, c, 'right');
    });
    // mesi come i chilometri sotto l'altimetria
    const MESIB = ['GEN', 'FEB', 'MAR', 'APR', 'MAG', 'GIU', 'LUG', 'AGO', 'SET', 'OTT', 'NOV', 'DIC'];
    for (let g = g0, k = 0; g < g1 && k < 14; k++) {
      const d = new Date((g0 + 0) * 864e5); d.setUTCMonth(d.getUTCMonth() + k);
      const s = d.toISOString().slice(0, 10); if (giorni(s) >= g1) break;
      const x = X(s);
      ctx.fillStyle = 'rgba(255,255,255,0.18)'; ctx.fillRect(x, yBase, 2, 18);
      font(ctx, 800, 26, F.u); testo(ctx, MESIB[d.getUTCMonth()], x + 6, yBase + 52, C.mut);
    }
    ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(x0, yBase, x1 - x0, 3);
    // il profilo si disegna da sinistra a destra, con il "corridore" in testa
    const P = A.map(([s, p]) => [X(s), Y(p), p, s]);
    const avanza = outCubic(prog(t, s0 + 0.4, s0 + 2.9)), xs = P[0][0] + (P[P.length - 1][0] - P[0][0]) * avanza;
    const curva = (sposta = true) => {
      if (sposta) ctx.moveTo(P[0][0], P[0][1]);
      for (let i = 1; i < P.length; i++) { const [xa, ya] = P[i - 1], [xb, yb] = P[i], xm = (xa + xb) / 2; ctx.bezierCurveTo(xm, ya, xm, yb, xb, yb); }
    };
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, xs + 1, H); ctx.clip();
    const g = ctx.createLinearGradient(0, yTop, 0, yBase);
    g.addColorStop(0, 'rgba(224,19,92,0.75)'); g.addColorStop(1, 'rgba(224,19,92,0.06)');
    ctx.beginPath(); ctx.moveTo(P[0][0], yBase); ctx.lineTo(P[0][0], P[0][1]); curva(false); ctx.lineTo(P[P.length - 1][0], yBase); ctx.closePath();
    ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); curva(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 5; ctx.lineJoin = 'round'; ctx.stroke();
    // vittorie: bandierina gialla sulle cime
    P.forEach(([x, y, p]) => {
      if (x > xs) return;
      if (p === 1) {
        ctx.strokeStyle = C.oro; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - 54); ctx.stroke();
        ctx.fillStyle = C.oro; ctx.beginPath(); ctx.moveTo(x, y - 54); ctx.lineTo(x + 30, y - 45); ctx.lineTo(x, y - 36); ctx.closePath(); ctx.fill();
      }
      ctx.beginPath(); ctx.arc(x, y, p === 1 ? 9 : 6, 0, Math.PI * 2); ctx.fillStyle = p === 1 ? C.oro : p <= 3 ? C.arg : '#fff'; ctx.fill();
    });
    ctx.restore();
    // il pallino che corre sul profilo
    if (avanza > 0 && avanza < 1) {
      let yy = P[P.length - 1][1];
      for (let i = 1; i < P.length; i++) if (P[i][0] >= xs && P[i][0] > P[i - 1][0]) { const [xa, ya] = P[i - 1], [xb, yb] = P[i], u = (xs - xa) / Math.max(1, xb - xa), e = u * u * (3 - 2 * u); yy = ya + (yb - ya) * e; break; }
      ctx.beginPath(); ctx.arc(xs, yy, 16, 0, Math.PI * 2); ctx.fillStyle = C.acc; ctx.fill(); ctx.lineWidth = 4; ctx.strokeStyle = '#fff'; ctx.stroke();
    }
    // in fondo i conti, quando il profilo e' finito
    const v = A.filter(x => x[1] === 1).length, pod = A.filter(x => x[1] <= 3).length, kf = molla(t, s0 + 2.8, 0.6);
    const box = [[v, 'VITTORIE', C.oro], [pod, 'PODI', C.arg], [A.length, 'NEI PRIMI 10', C.ink]], bw = (W - 2 * SAFE.x - 40) / 3;
    box.forEach(([n, l, c], i) => {
      const bx = SAFE.x + i * (bw + 20), by = 1330;
      riquadro(ctx, bx, by, bw, 150, kf, c === C.ink ? null : c);
      if (kf <= 0) return;
      font(ctx, 900, 72, F.d); testo(ctx, String(n), bx + bw / 2, by + 84 + (1 - kf) * 60, c, 'center', kf);
      font(ctx, 800, 24, F.u); testo(ctx, l, bx + bw / 2, by + 124 + (1 - kf) * 60, C.mut, 'center', kf);
    });
    ctx.restore();
  }
  // foto delle vittorie a tutto schermo, una dopo l'altra, con zoom lento
  function righeTesto(ctx, s, maxW) {
    const parole = s.split(' '), out = []; let r = '';
    for (const p of parole) { const q = r ? r + ' ' + p : p; if (ctx.measureText(q).width > maxW && r) { out.push(r); r = p; } else r = q; }
    if (r) out.push(r); return out;
  }
  function vittorie(ctx, t, R, tipo) {
    const n = nFoto(R); if (!n) return;
    const FOTO = passo(R), INIZIO = USCITA + tGraf(R), fine = INIZIO + n * FOTO;
    if (t < INIZIO || t > fine + 0.5) return;
    for (let i = 0; i < n; i++) {
      const s0 = INIZIO + i * FOTO, x = (t - s0) / FOTO;
      if (x < 0 || x > 1.25) continue;
      const v = R.vittorie[i], im = v.img;
      let a = clamp((t - s0) / 0.35);
      if (i === n - 1) a *= 1 - prog(t, fine, fine + 0.45);
      if (a <= 0) continue;
      ctx.save(); ctx.globalAlpha = a;
      // copre tutto lo schermo; zoom lento e piccolo spostamento alternato
      const z = 1.12 - 0.1 * clamp(x), sc = Math.max(W / im.naturalWidth, H / im.naturalHeight) * z;
      const w = im.naturalWidth * sc, h = im.naturalHeight * sc, dx = (i % 2 ? 1 : -1) * 40 * (clamp(x) - 0.5);
      ctx.drawImage(im, (W - w) / 2 + dx, (H - h) / 2.6, w, h);
      // velatura per leggere il testo
      const g = ctx.createLinearGradient(0, H * 0.45, 0, H); g.addColorStop(0, 'rgba(14,27,45,0)'); g.addColorStop(0.55, 'rgba(14,27,45,0.82)'); g.addColorStop(1, 'rgba(14,27,45,0.95)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      const gt = ctx.createLinearGradient(0, 0, 0, 420); gt.addColorStop(0, 'rgba(14,27,45,0.75)'); gt.addColorStop(1, 'rgba(14,27,45,0)');
      ctx.fillStyle = gt; ctx.fillRect(0, 0, W, 420);
      if (R.logo) { const lh = 70, lw = R.logo.naturalWidth * lh / R.logo.naturalHeight; ctx.drawImage(R.logo, SAFE.x, SAFE.top + 8, lw, lh); }
      font(ctx, 800, 28, F.u); testo(ctx, `${i + 1} / ${n}`, W - SAFE.x, SAFE.top + 56, C.ink, 'right', 0.8);
      // testo dal basso: VITTORIA, gara, data (e chi ha vinto, per i team)
      const k = molla(t, s0 + 0.15, 0.6), ky = (1 - k) * 80;
      font(ctx, 900, 60, F.d); const r = righeTesto(ctx, bello(v.gara), W - 2 * SAFE.x).slice(0, 3);
      let y = SAFE.bottom - 40 - (r.length - 1) * 70 - (v.atleta ? 60 : 0);
      ctx.save(); ctx.globalAlpha *= k;
      rrect(ctx, SAFE.x, y - 150 + ky, 250, 60, 30); ctx.fillStyle = C.oro; ctx.fill();
      font(ctx, 900, 32, F.u); testo(ctx, '🏆 VITTORIA', SAFE.x + 125, y - 109 + ky, C.bg, 'center');
      font(ctx, 900, 60, F.d); r.forEach((l, j) => testo(ctx, l, SAFE.x, y + j * 70 + ky, C.ink));
      y += (r.length - 1) * 70;
      if (v.atleta) { font(ctx, 800, 42, F.u); testo(ctx, bello(v.atleta), SAFE.x, y + 62 + ky, C.acc); y += 60; }
      font(ctx, 700, 34, F.u); testo(ctx, giorno(v.data), SAFE.x, y + 58 + ky, C.mut);
      ctx.restore();
      ctx.restore();
    }
  }
  // la scheda sale e sparisce prima del finale
  function conUscita(ctx, t, fn) {
    const v = via(t); if (v >= 1) return;
    ctx.save(); ctx.globalAlpha = 1 - v; ctx.translate(0, -v * 220); fn(); ctx.restore();
  }

  // ---------- le due storie
  function atleta(ctx, t, d, R) {
    conUscita(ctx, t, () => {
      fotoTonda(ctx, t, R, d, W / 2, 560, 150);
      const maxW = W - 2 * SAFE.x;
      const cog = String(d.cognome || '').toUpperCase();
      const px = adatta(ctx, cog, maxW, 132, 900, F.d, 64);
      lettere(ctx, cog, W / 2, 860, C.ink, t, 1.0, px, 'center');
      font(ctx, 800, 54, F.u); adatta(ctx, String(d.nome || '').toUpperCase(), maxW, 54, 800, F.u, 30);
      lettere(ctx, String(d.nome || '').toUpperCase(), W / 2, 932, C.acc, t, 1.35, 54, 'center');
      if (d.team) { font(ctx, 700, 36, F.u); adatta(ctx, String(d.team), maxW, 36, 700, F.u, 24); testo(ctx, String(d.team), W / 2, 988, C.mut, 'center', prog(t, 1.7, 2.2)); }
      const gap = 24, bw = (W - 2 * SAFE.x - gap) / 2, pos = Number(d.pos);
      numeroGrande(ctx, t, SAFE.x, 1040, bw, 200, 3.4, Number(d.punti) || 0, 'PUNTI IN STAGIONE', C.ink);
      numeroGrande(ctx, t, SAFE.x + bw + gap, 1040, bw, 200, 3.8, pos > 0 ? pos + '°' : '—', 'IN CLASSIFICA', pos === 1 ? C.oro : C.ink);
      if (pos === 1) { const k = molla(t, 5.2, 0.5); if (k > 0) { ctx.save(); ctx.translate(W - SAFE.x - 20, 1040); ctx.rotate(0.08); ctx.scale(k, k); rrect(ctx, -150, -22, 170, 44, 22); ctx.fillStyle = C.oro; ctx.fill(); font(ctx, 900, 24, F.u); testo(ctx, 'IN TESTA', -65, 9, C.bg, 'center'); ctx.restore(); } }
      celle(ctx, t, 1262, 228, [['VITTORIE', +d.p1 || 0, C.oro], ['2° POSTI', +d.p2 || 0, C.arg], ['3° POSTI', +d.p3 || 0, C.bro], ['4°-10°', +d.p4_10 || 0, C.ink]], 5.6);
    });
  }
  function team(ctx, t, d, R) {
    conUscita(ctx, t, () => {
      const maxW = (W - 2 * SAFE.x) * 0.96, nome = String(d.nome || '').toUpperCase();
      // logo del team (se c'e'): riquadro bianco a destra del nome, che si stringe
      const lato = 200, Y = 400, maxN = R.foto ? maxW - lato - 40 : maxW;
      if (R.foto) {
        const k = molla(t, 0.55, 0.8), cx = W - SAFE.x - lato / 2, cy = Y + lato / 2 - 10;
        if (k > 0) {
          ctx.save(); ctx.translate(cx, cy); ctx.scale(k, k);
          rrect(ctx, -lato / 2 - 7, -lato / 2 - 7, lato + 14, lato + 14, 36); ctx.fillStyle = C.acc; ctx.fill();
          rrect(ctx, -lato / 2, -lato / 2, lato, lato, 30); ctx.fillStyle = '#fff'; ctx.fill();
          const im = R.foto, m = lato * 0.8, sc = Math.min(m / im.naturalWidth, m / im.naturalHeight);
          ctx.drawImage(im, -im.naturalWidth * sc / 2, -im.naturalHeight * sc / 2, im.naturalWidth * sc, im.naturalHeight * sc);
          ctx.restore();
        }
      }
      // nome su una o due righe
      let righe = [nome], px = adatta(ctx, nome, maxN, 120, 900, F.d, 40);
      if (px < 96 && nome.includes(' ')) {
        // due righe il piu' possibile uguali
        const p = nome.split(' ');
        let meglio = null;
        for (let m = 1; m < p.length; m++) {
          const rr = [p.slice(0, m).join(' '), p.slice(m).join(' ')];
          const q = Math.min(...rr.map(r => adatta(ctx, r, maxN, 120, 900, F.d, 40)));
          if (!meglio || q > meglio[1]) meglio = [rr, q];
        }
        if (meglio[1] > px) [righe, px] = meglio;
      }
      font(ctx, 900, px, F.d);
      righe.forEach((r, i) => lettere(ctx, r, SAFE.x, Y + px + i * px * 1.08, C.ink, t, 0.7 + i * 0.25, px));
      const y0 = Math.max(Y + px + (righe.length - 1) * px * 1.08, R.foto ? Y + lato - 40 : 0);
      ctx.save(); ctx.globalAlpha = prog(t, 1.4, 1.9); ctx.fillStyle = C.acc; ctx.fillRect(SAFE.x, y0 + 34, 160 * outCubic(prog(t, 1.4, 2.1)), 10); ctx.restore();
      const gap = 24, bw = (W - 2 * SAFE.x - gap) / 2, pos = Number(d.pos), yb = y0 + 80;
      numeroGrande(ctx, t, SAFE.x, yb, bw, 190, 2.2, Number(d.punti) || 0, 'PUNTI DI SQUADRA', C.ink);
      numeroGrande(ctx, t, SAFE.x + bw + gap, yb, bw, 190, 2.6, pos > 0 ? pos + '°' : '—', 'TRA I TEAM', pos === 1 ? C.oro : C.ink);
      const podi = (+d.p1 || 0) + (+d.p2 || 0) + (+d.p3 || 0);
      font(ctx, 800, 38, F.u);
      testo(ctx, `${conta(t, 3.6, 1, +d.p1 || 0)} vittorie  ·  ${conta(t, 3.6, 1, podi)} podi`, W / 2, yb + 250, C.ink, 'center', prog(t, 3.5, 3.9));
      // i migliori corridori
      const atl = (d.atleti || []).slice(0, 5), yl = yb + 310, rh = Math.min(112, (SAFE.bottom - yl - 30) / Math.max(1, atl.length));
      font(ctx, 800, 28, F.u); testo(ctx, 'I PIÙ FORTI DEL TEAM', SAFE.x, yl, C.mut, 'left', prog(t, 4.6, 5));
      const max = Math.max(1, ...atl.map(a => +a.puntiTot || 0));
      atl.forEach((a, i) => {
        const t0 = 5 + i * 0.35, k = molla(t, t0, 0.55), y = yl + 24 + i * rh;
        if (k <= 0) return;
        ctx.save(); ctx.globalAlpha = k; ctx.translate((1 - k) * -120, 0);
        rrect(ctx, SAFE.x, y, maxW, rh - 14, 18); ctx.fillStyle = 'rgba(255,255,255,0.05)'; ctx.fill();
        ctx.fillStyle = i === 0 ? 'rgba(245,196,0,0.22)' : 'rgba(224,19,92,0.22)';
        rrect(ctx, SAFE.x, y, maxW * ((+a.puntiTot || 0) / max) * outCubic(prog(t, t0 + 0.1, t0 + 1)), rh - 14, 18); ctx.fill();
        font(ctx, 900, 44, F.d); testo(ctx, String(i + 1), SAFE.x + 30, y + rh / 2 + 6, i === 0 ? C.oro : C.acc);
        const n = `${String(a.cognome || '').toUpperCase()} ${a.nome ? String(a.nome).split(' ')[0] : ''}`.trim();
        font(ctx, 800, 42, F.u); adatta(ctx, n, maxW - 280, 42, 800, F.u, 24); testo(ctx, n, SAFE.x + 80, y + rh / 2 + 6, C.ink);
        font(ctx, 900, 42, F.d); testo(ctx, `${conta(t, t0 + 0.1, 0.9, +a.puntiTot || 0)} pt`, W - SAFE.x - 26, y + rh / 2 + 6, C.ink, 'right');
        ctx.restore();
      });
    });
  }

  // apertura: il logo ICS grande si crepa ed esplode in schegge, dietro compare la scheda
  const hash = (i, k) => { const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };
  let schegge = null;
  function preparaSchegge() {
    const cols = 7, rows = 4, pt = [];
    for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) {
      const bordo = r === 0 || r === rows || c === 0 || c === cols;
      pt.push([c / cols + (bordo ? 0 : (hash(r * 9 + c, 1) - 0.5) * 0.09), r / rows + (bordo ? 0 : (hash(r * 9 + c, 2) - 0.5) * 0.16)]);
    }
    const P = (c, r) => pt[r * (cols + 1) + c], out = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const a = P(c, r), b = P(c + 1, r), q = P(c + 1, r + 1), e = P(c, r + 1);
      const tri = hash(r, c) > 0.5 ? [[a, b, q], [a, q, e]] : [[a, b, e], [b, q, e]];
      for (const t of tri) out.push({ p: t, cx: (t[0][0] + t[1][0] + t[2][0]) / 3, cy: (t[0][1] + t[1][1] + t[2][1]) / 3, h: hash(out.length, 7) });
    }
    return out;
  }
  function apertura(ctx, t, R) {
    if (t > 1.9 || !R.logo) return;
    schegge = schegge || preparaSchegge();
    const lw = 860, lh = R.logo.naturalHeight * lw / R.logo.naturalWidth, x0 = (W - lw) / 2, y0 = H * 0.42 - lh / 2;
    const ROMPE = 0.75;
    // prima: fondo pieno e logo che si avvicina con un leggero tremolio
    if (t < ROMPE + 0.25) { ctx.save(); ctx.globalAlpha = 1 - prog(t, ROMPE, ROMPE + 0.25); ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H); ctx.restore(); }
    if (t < ROMPE) {
      const s = 0.9 + 0.1 * outCubic(prog(t, 0, ROMPE)), tr = prog(t, 0.45, ROMPE) * 8;
      ctx.save(); ctx.translate(W / 2 + Math.sin(t * 90) * tr, H * 0.42 + Math.cos(t * 70) * tr); ctx.scale(s, s);
      ctx.globalAlpha = prog(t, 0, 0.2);
      ctx.drawImage(R.logo, -lw / 2, -lh / 2, lw, lh);
      // crepe che partono dal centro
      const c = prog(t, 0.45, ROMPE);
      if (c > 0) {
        ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 4;
        for (let i = 0; i < 9; i++) {
          const ang = i / 9 * Math.PI * 2 + hash(i, 3), len = (200 + 260 * hash(i, 4)) * c;
          ctx.beginPath(); ctx.moveTo(0, 0);
          ctx.lineTo(Math.cos(ang) * len * 0.5 + (hash(i, 5) - 0.5) * 40, Math.sin(ang) * len * 0.5 * 0.6);
          ctx.lineTo(Math.cos(ang) * len, Math.sin(ang) * len * 0.6); ctx.stroke();
        }
      }
      ctx.restore();
      return;
    }
    // lampo bianco nel momento della rottura
    const fl = 1 - prog(t, ROMPE, ROMPE + 0.18);
    // schegge che volano via ruotando, con un po' di gravita'
    const k = t - ROMPE;
    for (const sc of schegge) {
      const dx = sc.cx - 0.5, dy = (sc.cy - 0.5) * 0.6, v = 900 + 900 * sc.h;
      const ox = dx * v * k * 1.6, oy = dy * v * k * 1.6 + 900 * k * k, rot = (sc.h - 0.5) * 7 * k;
      const a = 1 - prog(k, 0.35 + sc.h * 0.4, 0.9 + sc.h * 0.3);
      if (a <= 0) continue;
      const px = x0 + sc.cx * lw, py = y0 + sc.cy * lh;
      ctx.save(); ctx.globalAlpha = a;
      ctx.translate(px + ox, py + oy); ctx.rotate(rot); ctx.translate(-px, -py);
      ctx.beginPath(); sc.p.forEach(([u, w], j) => (j ? ctx.lineTo : ctx.moveTo).call(ctx, x0 + u * lw, y0 + w * lh)); ctx.closePath();
      ctx.save(); ctx.clip(); ctx.drawImage(R.logo, x0, y0, lw, lh); ctx.restore();
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 2; ctx.stroke();
      ctx.restore();
    }
    if (fl > 0) { ctx.fillStyle = `rgba(255,255,255,${0.75 * fl})`; ctx.fillRect(0, 0, W, H); }
  }

  function disegna(ctx, tv, tipo, d, R) {
    const t = Math.max(0, tv - APRE);                  // tempo della scheda
    disegnaScheda(ctx, t, tipo, d, R);
    apertura(ctx, tv, R);
  }
  function disegnaScheda(ctx, t, tipo, d, R) {
    const tf = t - tGraf(R) - tempoFoto(R);                  // il finale arriva dopo le foto
    sfondo(ctx, t);
    testata(ctx, t, d, R);
    (tipo === 'team' ? team : atleta)(ctx, t, d, R);
    grafico(ctx, t, R, tipo);
    vittorie(ctx, t, R, tipo);
    finale(ctx, tf, R, d, tipo);
    // lampo di apertura
    const f = 1 - prog(t, 0, 0.35); if (f > 0) { ctx.fillStyle = `rgba(14,27,45,${f})`; ctx.fillRect(0, 0, W, H); }
  }

  // ---------- musica: video-musica.js (ICSMusica), 5 brani, uno a caso a ogni video

  // ---------- caricamento e registrazione
  let caratteri = null;
  async function carattere(nome, url) {   // fino a 4 tentativi: se manca, il video usa un carattere di riserva
    for (let i = 0; i < 4; i++) {
      try { const f = await new FontFace(nome, `url(${url}${i ? '?r=' + i : ''})`, { weight: '100 900' }).load(); document.fonts.add(f); return f; }
      catch { await new Promise(r => setTimeout(r, 300 * (i + 1))); }
    }
    return null;
  }
  function caricaCaratteri(base) {
    if (!caratteri) caratteri = Promise.all([['ICSDisplay', 'font/display.ttf'], ['ICSUi', 'font/ui.ttf']].map(([n, u]) =>
      carattere(n, `${base}${u}`)));
    return caratteri;
  }
  function immagine(src, prove = 2) {   // un secondo tentativo se la rete perde la richiesta
    return new Promise(ok => { if (!src) return ok(null); const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => ok(im); im.onerror = () => ok(prove > 1 ? immagine(src, prove - 1) : null); im.src = src; });
  }
  async function risorse(d, base = '') {
    await caricaCaratteri(base);
    const [logo, foto, ...vinte] = await Promise.all([immagine(base + 'logo.png'), immagine(d.photo_url), ...(d.vittorie || []).map(v => immagine(v.src))]);
    // solo le foto che si sono caricate davvero
    // andamento: [[data 'AAAA-MM-GG', posizione], ...] solo i primi 10 (per i team: il miglior piazzamento in ogni gara)
    const andamento = (d.andamento || []).filter(x => /^\d{4}-\d{2}-\d{2}/.test(x[0]) && +x[1] >= 1).map(x => [x[0], +x[1]]).sort((a, b) => a[0] < b[0] ? -1 : 1);
    const vittorie = (d.vittorie || []).map((v, i) => ({ ...v, img: vinte[i] })).filter(v => v.img);
    return { logo, foto, vittorie, andamento };
  }
  function formato() {
    const tipi = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
    return tipi.find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
  }
  // Registra il video in tempo reale (12 s) e restituisce un File pronto da scaricare o condividere.
  async function registra(tipo, d, { base = '', audio = true, avanzamento, musica: quale } = {}) {
    // musica: indice 0-4, oppure a caso (ogni video ne ha una diversa)
    const nomi = window.ICSMusica ? ICSMusica.STILI : [''];
    const stile = Number.isInteger(quale) ? quale % nomi.length : Math.floor(Math.random() * nomi.length);
    const R = await risorse(d, base);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    disegna(ctx, 0, tipo, d, R);
    const stream = cv.captureStream(30);
    let actx = null;
    if (audio) {
      actx = new (window.AudioContext || window.webkitAudioContext)();
      const dest = actx.createMediaStreamDestination();
      const a0 = actx.currentTime + 0.05;
      if (window.ICSMusica) ICSMusica.suona(actx, dest, { inizio: a0 + APRE, rottura: a0 + 0.75, drop: a0 + APRE + USCITA, fine: a0 + APRE + USCITA + tGraf(R) + tempoFoto(R) + 0.42 }, stile);
      dest.stream.getAudioTracks().forEach(tr => stream.addTrack(tr));
    }
    const mime = formato();
    const rec = new MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond: 8e6 });
    const pezzi = []; rec.ondataavailable = e => e.data.size && pezzi.push(e.data);
    const fine = new Promise(ok => { rec.onstop = ok; });
    rec.start(250);
    const t0 = performance.now(), T = durata(R);
    await new Promise(ok => {
      // setInterval e non requestAnimationFrame: continua anche se la scheda non e' in primo piano
      const id = setInterval(() => {
        const t = (performance.now() - t0) / 1000;
        disegna(ctx, Math.min(t, T), tipo, d, R);
        if (avanzamento) avanzamento(Math.min(1, t / T));
        if (t >= T) { clearInterval(id); ok(); }
      }, 1000 / 30);
    });
    rec.stop(); await fine;
    if (actx) actx.close();
    const tipoFile = (mime || 'video/webm').split(';')[0], est = tipoFile.includes('mp4') ? 'mp4' : 'webm';
    const nome = (tipo === 'team' ? d.nome : `${d.cognome}-${d.nome}`) || 'ics';
    const pulito = String(nome).toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const file = new File(pezzi, `ics-${pulito}.${est}`, { type: tipoFile });
    file.musica = audio ? nomi[stile] : '';
    return file;
  }

  // profilo della stagione disegnato fermo (per la grafica della storia): 1° in alto, 10° in basso
  function profiloFisso(ctx, A, x, y, w, h) {
    const vin = A.filter(a => a[1] === 1).length, pod = A.filter(a => a[1] <= 3).length;
    font(ctx, 800, 26, F.u); testo(ctx, 'LA STAGIONE GARA PER GARA', x, y, C.acc);
    font(ctx, 800, 30, F.u); testo(ctx, `${vin} ${vin === 1 ? 'vittoria' : 'vittorie'}  ·  ${pod} ${pod === 1 ? 'podio' : 'podi'}  ·  ${A.length} nei primi 10`, x + w, y, C.ink, 'right');
    const t0 = Date.parse(A[0][0]), t1 = Date.parse(A[A.length - 1][0]) || t0 + 1, yT = y + 60, yB = y + h - 60;
    const X = d => x + 70 + (w - 90) * ((Date.parse(d) - t0) / Math.max(1, t1 - t0)), Y = p => yT + (yB - yT) * (p - 1) / 9;
    ctx.save();
    for (const [p, et] of [[1, '1°'], [3, '3°'], [10, '10°']]) {
      ctx.setLineDash([8, 10]); ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x + 60, Y(p)); ctx.lineTo(x + w, Y(p)); ctx.stroke();
      ctx.setLineDash([]); font(ctx, 800, 22, F.u); testo(ctx, et, x, Y(p) + 8, C.mut);
    }
    const P = A.map(([d, p]) => [X(d), Y(p), p]);
    const curva = (sposta = true) => { if (sposta) ctx.moveTo(P[0][0], P[0][1]); for (let i = 1; i < P.length; i++) { const [a, b] = [P[i - 1], P[i]], m = (a[0] + b[0]) / 2; ctx.bezierCurveTo(m, a[1], m, b[1], b[0], b[1]); } };
    const g = ctx.createLinearGradient(0, yT, 0, yB + 40); g.addColorStop(0, 'rgba(224,19,92,0.75)'); g.addColorStop(1, 'rgba(224,19,92,0.08)');
    ctx.beginPath(); ctx.moveTo(P[0][0], yB + 40); ctx.lineTo(P[0][0], P[0][1]); curva(false); ctx.lineTo(P[P.length - 1][0], yB + 40); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); curva(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 4; ctx.stroke();
    for (const [px, py, p] of P) if (p === 1) {
      ctx.strokeStyle = C.oro; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px, py - 34); ctx.stroke();
      ctx.fillStyle = C.oro; ctx.beginPath(); ctx.moveTo(px, py - 34); ctx.lineTo(px + 22, py - 27); ctx.lineTo(px, py - 20); ctx.fill();
      ctx.beginPath(); ctx.arc(px, py, 7, 0, Math.PI * 2); ctx.fill();
    }
    const MB = ['GEN', 'FEB', 'MAR', 'APR', 'MAG', 'GIU', 'LUG', 'AGO', 'SET', 'OTT', 'NOV', 'DIC'], d0 = new Date(t0), d1 = new Date(t1);
    font(ctx, 800, 22, F.u);
    for (let m = new Date(d0.getFullYear(), d0.getMonth() + 1, 1); m <= d1; m = new Date(m.getFullYear(), m.getMonth() + 1, 1))
      testo(ctx, MB[m.getMonth()], X(m.toISOString().slice(0, 10)), yB + 48, C.mut, 'center');
    ctx.restore();
  }

  // Grafica fissa per i social, nello stesso stile del video: la scheda come appare nel video, adattata al formato.
  //   verticale 9:16 = il fotogramma intero; 4:5 e 1:1 = la parte centrale; orizzontale = scheda a sinistra, logo a destra.
  function grafica(tipo, d, R, w, h) {
    const Rf = { ...R, vittorie: [], andamento: [] }, T = 8;
    const piena = document.createElement('canvas'); piena.width = W; piena.height = H;
    const pc = piena.getContext('2d');
    disegnaScheda(pc, T, tipo, d, Rf);
    font(pc, 800, 34, F.u); testo(pc, 'italiacyclingstats.com', W / 2, SAFE.bottom + 62, C.acc, 'center');
    const out = document.createElement('canvas'); out.width = w; out.height = h;
    const ctx = out.getContext('2d');
    if (w === W && h === H) {
      // storia: riempie tutta la pagina. Scheda in alto, sotto il profilo della stagione, in fondo il sito
      sfondo(ctx, T);
      const A = (R.andamento || []).filter(x => x[1] >= 1 && x[1] <= 10);
      if (A.length < 3) { ctx.drawImage(piena, 0, 215, W, 1365, 0, (H - 1365) / 2, W, 1365); return out; }
      ctx.drawImage(piena, 0, 215, W, 1290, 0, 70, W, 1290);
      profiloFisso(ctx, A, SAFE.x, 1400, W - 2 * SAFE.x, 400);
      font(ctx, 800, 34, F.u); testo(ctx, 'italiacyclingstats.com', W / 2, H - 50, C.acc, 'center');
      return out;
    }
    // sfondo dello stesso video, steso sul formato
    ctx.save(); ctx.scale(w / W, h / H); sfondo(ctx, T); ctx.restore();
    const y0 = 215, ch = 1365;                               // dalla testata al sito
    if (w / h >= 1.4) {
      const s = h / ch * 0.94, cw = W * s, x = Math.round(w * 0.05);
      ctx.drawImage(piena, 0, y0, W, ch, x, (h - ch * s) / 2, cw, ch * s);
      const cx = x + cw + (w - x - cw) / 2;
      if (R.logo) { const lw = Math.min(w - x - cw - 120, 520), lh = R.logo.naturalHeight * lw / R.logo.naturalWidth; ctx.drawImage(R.logo, cx - lw / 2, h * 0.36 - lh / 2, lw, lh); }
      font(ctx, 600, Math.round(h * 0.04), F.u); testo(ctx, 'Tutti i risultati e le classifiche su', cx, h * 0.62, C.mut, 'center');
      font(ctx, 900, Math.round(h * 0.06), F.d); testo(ctx, 'italiacyclingstats.com', cx, h * 0.72, C.acc, 'center');
      return out;
    }
    const s = Math.min(w / W, h / ch);
    ctx.drawImage(piena, 0, y0, W, ch, (w - W * s) / 2, (h - ch * s) / 2, W * s, ch * s);
    return out;
  }

  window.ICSVideo = { W, H, DURATA, durata, disegna, risorse, registra, formato, grafica, get MUSICHE() { return window.ICSMusica ? ICSMusica.STILI : []; } };
})();
