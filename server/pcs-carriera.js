'use strict';
// Squadre e stagioni di un corridore lette dalla sua pagina ProCyclingStats. Un solo posto per tutti gli scraper (prima era copiato in due
// file e sbagliava in entrambi). `leggiCarriera` gira DENTRO la pagina (page.evaluate): non puo' usare niente di esterno alla funzione.
function leggiCarriera() {
  const squadre = [];
  for (const a of document.querySelectorAll('a[href]')) {
    // classList e non className: la classe puo' essere combinata ("name selected")
    if (!a.parentElement || !a.parentElement.classList.contains('name')) continue;
    const slug = (a.getAttribute('href') || '').replace(/^\/+/, '');
    if (!/^team\/[a-z0-9-]+$/.test(slug)) continue;
    // L'anno e' quello scritto accanto alla squadra. L'indirizzo di solito finisce con l'anno, ma non sempre: "team/milram-20082" e' il
    // 2008 (Barla: 2008 e 2009 persi, squadra e gare). Serve solo se l'anno scritto non c'e'.
    const riga = a.closest('li');
    const scritto = ((riga && riga.querySelector('.season') || {}).textContent || '').trim().match(/^((?:19|20)\d{2})$/);
    const daSlug = slug.match(/-((?:19|20)\d{2})\d?$/);
    const anno = scritto || daSlug;
    if (!anno) continue;
    const livello = a.parentElement.textContent.match(/\(([A-Z]{2,5})\)/);   // WT, PRT, CT, CLUB...
    squadre.push({ season: parseInt(anno[1], 10), name: a.textContent.trim(), slug, tier: livello ? livello[1] : null });
  }
  // Menu delle stagioni: elenca anche gli anni con gare ma senza squadra.
  const stagioni = new Set();
  for (const a of document.querySelectorAll('a[href*="date1="]')) {
    const m = (a.getAttribute('href') || '').match(/date1=((?:19|20)\d{2})-01-01&date2=((?:19|20)\d{2})-12-31/);
    if (m && m[1] === m[2] && a.textContent.trim() === m[1]) stagioni.add(parseInt(m[1], 10));
  }
  return { squadre, stagioni: [...stagioni].sort((x, y) => x - y) };
}

// Anni da chiedere a PCS: quelli della pagina (squadre e menu) che non abbiamo gia'.
function anniDaChiedere({ squadre, stagioni }, annoMassimo, saltare) {
  return [...new Set([...squadre.map(s => s.season), ...stagioni])]
    .filter(y => y <= annoMassimo && !saltare(y)).sort((x, y) => x - y);
}

// Anni vuoti in mezzo alla carriera: ne' squadra ne' risultati PCS, tra il primo e l'ultimo anno noti.
function anniSaltati(anniSquadra, anniRisultati) {
  const noti = new Set([...anniSquadra, ...anniRisultati]);
  if (!noti.size) return [];
  const out = [];
  for (let y = Math.min(...noti) + 1; y < Math.max(...noti); y++) if (!noti.has(y)) out.push(y);
  return out;
}

module.exports = { leggiCarriera, anniDaChiedere, anniSaltati };
