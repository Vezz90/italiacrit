'use strict';
// Immagini di anteprima dei link (Facebook, WhatsApp, Twitter/X) per atleti e team,
// nello stesso stile del video della stagione e delle grafiche di Condividi (video/condividi.js):
// blu notte, bagliore rosa, caratteri Montserrat e Source Sans 3 (in video/font, licenza OFL).
// I caratteri si danno a fontconfig con un fonts.conf scritto all'avvio: va fatto PRIMA del
// primo uso di sharp (vedi preparaCaratteri). Se non riesce si usa il carattere di sistema.
const fs = require('fs');
const os = require('os');
const path = require('path');

const W = 1200, H = 630;
const C = { bg: '#0e1b2d', bg2: '#172a45', line: '#2a4269', ink: '#f3f5f8', mut: '#9aa6b8', acc: '#e0135c', oro: '#f5c400', arg: '#cfd6df', bro: '#d08a4a' };
const FD = "Montserrat, 'Arial Black', Arial, sans-serif";
const FU = "'Source Sans 3', Arial, sans-serif";

function preparaCaratteri(cartellaFont) {
  try {
    if (process.env.FONTCONFIG_FILE || !fs.existsSync(cartellaFont)) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ics-fc-'));
    const conf = path.join(dir, 'fonts.conf');
    fs.writeFileSync(conf, `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig>\n` +
      `  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>\n  <dir>${cartellaFont.replace(/&/g, '&amp;')}</dir>\n` +
      `  <cachedir>${path.join(dir, 'cache').replace(/&/g, '&amp;')}</cachedir>\n</fontconfig>\n`);
    process.env.FONTCONFIG_FILE = conf;
  } catch (e) { console.warn('[og] caratteri del video non disponibili:', e.message); }
}

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = n => (Number(n) || 0).toLocaleString('it-IT');
// larghezza stimata del testo (maiuscole larghe del Montserrat nero)
const misura = (s, px, k = 0.74) => String(s).length * px * k;
const adatta = (s, max, px, min, k) => { while (px > min && misura(s, px, k) > max) px -= 2; return px; };
const bello = s => String(s || '').toLowerCase().replace(/(^|[\s'’.\-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

function cornice(corpo, { logo, cat }) {
  const strisce = [];
  for (let x = -H; x < W + H; x += 64) strisce.push(`<line x1="${x}" y1="${H}" x2="${x + H * 0.6}" y2="0" stroke="rgba(255,255,255,0.025)" stroke-width="18"/>`);
  const catU = String(cat || '').toUpperCase(), pw = Math.max(110, misura(catU, 20, 0.66) + 36);
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.bg2}"/><stop offset="1" stop-color="${C.bg}"/></linearGradient>
    <radialGradient id="glow" cx="0.3" cy="0.4" r="0.7"><stop offset="0" stop-color="${C.acc}" stop-opacity="0.22"/><stop offset="1" stop-color="${C.acc}" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <rect width="${W}" height="${H}" fill="url(#glow)"/>
  ${strisce.join('')}
  ${logo ? `<image href="${logo}" x="56" y="34" width="190" height="62" preserveAspectRatio="xMinYMid meet"/>` : `<text x="56" y="80" font-family="${FD}" font-weight="900" font-size="44" fill="${C.ink}">ICS</text>`}
  ${catU ? `<rect x="${W - 56 - pw}" y="36" width="${pw}" height="38" rx="19" fill="${C.acc}"/>
  <text x="${W - 56 - pw / 2}" y="62" font-family="${FU}" font-weight="800" font-size="20" fill="#fff" text-anchor="middle">${esc(catU)}</text>` : ''}
  <text x="${W - 56}" y="100" font-family="${FU}" font-weight="700" font-size="17" fill="${C.mut}" text-anchor="end" letter-spacing="1">STAGIONE ${new Date().getFullYear()}</text>
  ${corpo}
  <text x="${W - 56}" y="${H - 26}" font-family="${FD}" font-weight="800" font-size="22" fill="${C.acc}" text-anchor="end">italiacyclingstats.com</text>
</svg>`;
}

// riquadro con un numero grande e l'etichetta sotto
function cella(x, y, w, h, valore, etichetta, colore = C.ink, bordo = 'rgba(255,255,255,0.10)', px = 64) {
  const v = String(valore);
  px = adatta(v, w - 24, px, 30, 0.7);
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="20" fill="rgba(255,255,255,0.05)" stroke="${bordo}" stroke-width="3"/>
  <text x="${x + w / 2}" y="${y + h * 0.58}" font-family="${FD}" font-weight="900" font-size="${px}" fill="${colore}" text-anchor="middle">${esc(v)}</text>
  <text x="${x + w / 2}" y="${y + h - 20}" font-family="${FU}" font-weight="800" font-size="17" fill="${C.mut}" text-anchor="middle" letter-spacing="0.5">${esc(etichetta)}</text>`;
}

function atletaSvg(d, { logo, conFoto }) {
  const cog = String(d.cognome || '').toUpperCase(), nome = String(d.nome || '').toUpperCase();
  const x0 = 360, maxW = W - 56 - x0;
  const pc = adatta(cog, maxW, 92, 44, 0.74);
  const ini = ((d.nome || '')[0] || '') + ((d.cognome || '')[0] || '');
  const pos = Number(d.pos);
  const y = 410, h = 150, g = 14;
  const larg = [236, 176, 150, 150, 150, 150], xs = []; let xx = 56; for (const w of larg) { xs.push(xx); xx += w + g; }
  const corpo = `
  <circle cx="190" cy="262" r="124" fill="${C.acc}"/>
  ${conFoto ? '' : `<circle cx="190" cy="262" r="114" fill="${C.bg2}"/><text x="190" y="296" font-family="${FD}" font-weight="900" font-size="96" fill="${C.ink}" text-anchor="middle">${esc(ini.toUpperCase())}</text>`}
  <text x="${x0}" y="${150 + pc * 0.95}" font-family="${FD}" font-weight="900" font-size="${pc}" fill="${C.ink}">${esc(cog)}</text>
  <text x="${x0}" y="${150 + pc * 0.95 + 48}" font-family="${FU}" font-weight="800" font-size="36" fill="${C.acc}">${esc(nome)}</text>
  ${d.team ? `<text x="${x0}" y="${150 + pc * 0.95 + 90}" font-family="${FU}" font-weight="700" font-size="26" fill="${C.mut}">${esc(String(d.team).toUpperCase())}</text>` : ''}
  ${cella(xs[0], y, larg[0], h, num(d.punti), 'PUNTI IN STAGIONE', C.ink, 'rgba(255,255,255,0.5)', 70)}
  ${cella(xs[1], y, larg[1], h, pos > 0 ? pos + '°' : '—', 'IN CLASSIFICA', pos === 1 ? C.oro : C.ink, pos === 1 ? C.oro : 'rgba(255,255,255,0.5)', 70)}
  ${cella(xs[2], y, larg[2], h, d.p1 || 0, 'VITTORIE', C.oro)}
  ${cella(xs[3], y, larg[3], h, d.p2 || 0, '2° POSTI', C.arg)}
  ${cella(xs[4], y, larg[4], h, d.p3 || 0, '3° POSTI', C.bro)}
  ${cella(xs[5], y, larg[5], h, d.p4_10 || 0, '4°-10°', C.ink)}`;
  return cornice(corpo, { logo, cat: d.badge });
}

function teamSvg(d, { logo, conLogo }) {
  const nome = String(d.nome || '').toUpperCase(), x0 = 360, maxW = W - 56 - x0;
  let righe = [nome], px = adatta(nome, maxW, 80, 30, 0.74);
  if (px < 66 && nome.includes(' ')) {
    const p = nome.split(' '); let meglio = null;
    for (let m = 1; m < p.length; m++) {
      const rr = [p.slice(0, m).join(' '), p.slice(m).join(' ')], q = Math.min(...rr.map(r => adatta(r, maxW, 80, 30, 0.74)));
      if (!meglio || q > meglio[1]) meglio = [rr, q];
    }
    if (meglio && meglio[1] > px) [righe, px] = meglio;
  }
  const ini = nome.split(/\s+/).filter(Boolean).slice(0, 3).map(s => s[0]).join('');
  const yN = 150 + px * 0.95, y = 410, h = 150, g = 14;
  const larg = [270, 200, 200, 200, 200], xs = []; let xx = 56; for (const w of larg) { xs.push(xx); xx += w + g; }
  const corpo = `
  <rect x="72" y="146" width="236" height="236" rx="40" fill="${C.acc}"/>
  <rect x="80" y="154" width="220" height="220" rx="34" fill="#ffffff"/>
  ${conLogo ? '' : `<text x="190" y="298" font-family="${FD}" font-weight="900" font-size="78" fill="${C.bg}" text-anchor="middle">${esc(ini)}</text>`}
  ${righe.map((r, i) => `<text x="${x0}" y="${yN + i * px * 1.08}" font-family="${FD}" font-weight="900" font-size="${px}" fill="${C.ink}">${esc(r)}</text>`).join('')}
  <rect x="${x0}" y="${yN + (righe.length - 1) * px * 1.08 + 26}" width="120" height="8" fill="${C.acc}"/>
  ${d.corridori ? `<text x="${x0}" y="${yN + (righe.length - 1) * px * 1.08 + 80}" font-family="${FU}" font-weight="700" font-size="26" fill="${C.mut}">${num(d.corridori)} CORRIDORI · ${num(d.gare)} GARE</text>` : ''}
  ${cella(xs[0], y, larg[0], h, num(d.punti), 'PUNTI DI SQUADRA', C.ink, 'rgba(255,255,255,0.5)', 70)}
  ${cella(xs[1], y, larg[1], h, d.vittorie || 0, 'VITTORIE', C.oro, C.oro)}
  ${cella(xs[2], y, larg[2], h, d.podi || 0, 'PODI', C.ink)}
  ${cella(xs[3], y, larg[3], h, d.primi10 || 0, 'NEI PRIMI 10', C.ink)}
  ${cella(xs[4], y, larg[4], h, d.gare || 0, 'GARE', C.ink)}`;
  return cornice(corpo, { logo, cat: d.badge });
}

// foto tonda (atleta) o logo dentro il riquadro bianco (team), sopra la grafica
async function componi(sharp, svg, immagine, tipo) {
  const base = await sharp(Buffer.from(svg)).png().toBuffer();
  const strati = [];
  if (immagine) {
    try {
      if (tipo === 'atleta') {
        const D = 228, r = await sharp(immagine).resize(D, D, { fit: 'cover', position: 'top' }).toBuffer();
        const maschera = Buffer.from(`<svg width="${D}" height="${D}"><circle cx="${D / 2}" cy="${D / 2}" r="${D / 2}" fill="#fff"/></svg>`);
        strati.push({ input: await sharp(r).composite([{ input: maschera, blend: 'dest-in' }]).png().toBuffer(), left: 190 - D / 2, top: 262 - D / 2 });
      } else {
        const L = 176, r = await sharp(immagine).flatten({ background: '#ffffff' }).resize(L, L, { fit: 'contain', background: '#ffffff' }).png().toBuffer();
        strati.push({ input: r, left: 190 - L / 2, top: 264 - L / 2 });
      }
    } catch { /* immagine illeggibile: resta la grafica senza */ }
  }
  return sharp(base).composite(strati).flatten({ background: C.bg }).jpeg({ quality: 86, mozjpeg: true }).toBuffer();
}

async function immagineAtleta(d, { logo, foto } = {}) {
  const sharp = require('sharp');
  return componi(sharp, atletaSvg(d, { logo, conFoto: !!foto }), foto, 'atleta');
}
async function immagineTeam(d, { logo, foto } = {}) {
  const sharp = require('sharp');
  return componi(sharp, teamSvg(d, { logo, conLogo: !!foto }), foto, 'team');
}

module.exports = { preparaCaratteri, immagineAtleta, immagineTeam, atletaSvg, teamSvg, bello };
