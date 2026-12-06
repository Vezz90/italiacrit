// Scheda di un corridore di cyclocross24.com incollata dall'amministratore (sorgente della pagina /rider/<nome>/).
// Si leggono solo i fatti: nome, data di nascita, nazionalita, categoria, ranking UCI, link social, risultati
// stagione per stagione, classifiche e medaglie ai campionati. Le immagini non si leggono.
const cheerio = require('cheerio');

const testo = s => String(s || '').replace(/\s+/g, ' ').trim();
const dataIso = s => { const m = String(s || '').match(/(\d{2})-(\d{2})-(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
const posizione = s => { const t = testo(s); return /^\d+$/.test(t) ? +t : (t || null); };
const SOCIAL = [['instagram', /instagram\.com/i], ['facebook', /facebook\.com/i], ['strava', /strava\.com/i], ['twitter', /(?:twitter|x)\.com/i], ['website', /./]];

function leggiCx24(html) {
  const $ = cheerio.load(String(html || ''));
  const canon = $('link[rel="canonical"]').attr('href') || $('meta[property="og:url"]').attr('content') || '';
  const m = canon.match(/cyclocross24\.com\/(?:[a-z]{2}\/)?rider\/([a-z0-9-]+)\/?/i);
  if (!m) throw new Error('Non è la scheda di un corridore di cyclocross24.com: incolla il sorgente della pagina /rider/…');
  const out = { slug: m[1].toLowerCase(), nome: '', cognome: '', nascita: '', nazionalita: '', categoria: '', uci: null, social: {}, stagioni: [], classifiche: [], medaglie: [] };

  // dati strutturati della pagina (schema.org)
  $('script[type="application/ld+json"]').each((_, el) => {
    let j; try { j = JSON.parse($(el).contents().text()); } catch { return; }
    const p = j && (j.mainEntity || j);
    if (!p || p['@type'] !== 'Person') return;
    out.nome = testo(p.givenName); out.cognome = testo(p.familyName);
    if (/^\d{4}-\d{2}-\d{2}$/.test(p.birthDate || '')) out.nascita = p.birthDate;
    out.nazionalita = testo(p.nationality && p.nationality.name);
    for (const u of [].concat(p.sameAs || [])) aggiungiSocial(out.social, u);
  });
  $('.social_svg a[href]').each((_, a) => aggiungiSocial(out.social, $(a).attr('href')));

  $('.riderinfo-table tr').each((_, tr) => {
    const k = testo($(tr).find('th').text()).replace(/:$/, '').toLowerCase(), v = testo($(tr).find('td').text());
    if (k === 'nome' && !out.nome) out.nome = v;
    else if (k === 'cognome' && !out.cognome) out.cognome = v;
    else if (k === 'nazionalità' && !out.nazionalita) out.nazionalita = v;
    else if (k === 'categoria') out.categoria = v;
    else if (k === 'uci ranking' && /^\d+$/.test(v)) {
      const s = ($(tr).find('a').attr('href') || '').match(/uciranking\/(\d{4}-\d{4})/);
      out.uci = { pos: +v, stagione: s ? s[1] : '' };
    }
  });

  // risultati: una tabella per stagione (div#dr2025-2026), la categoria dell'anno sta nel menu delle stagioni
  const catAnno = {};
  $('a.season-results[data-tg]').each((_, a) => { catAnno[$(a).attr('data-tg')] = testo($(a).find('.catyear').text()); });
  $('div.results-block[id^="dr"]').each((_, box) => {
    const stagione = ($(box).attr('id') || '').slice(2);
    if (!/^\d{4}-\d{4}$/.test(stagione)) return;
    const gare = [];
    $(box).find('tr.rider_result_row').each((_, tr) => {
      const $t = $(tr), a = $t.find('td.rider_result_race a.race-name').first();
      const data = dataIso($t.find('td.rider_result_date').text());
      const gara = testo(a.text());
      if (!data || !gara) return;
      const id = ((a.attr('href') || '').match(/\/race\/(\d+)\//) || [])[1] || '';
      gare.push({ data, gara, paese: testo($t.find('td.rider_result_race img.flag').attr('title')), cat: testo($t.find('td.rider_result_cat').text()),
        classe: testo($t.find('td.rider_result_class').text()), pos: posizione($t.find('td.rider_result_position').text()), id });
    });
    if (gare.length) out.stagioni.push({ stagione, categoria: catAnno[stagione] || '', gare: gare.sort((x, y) => y.data.localeCompare(x.data)) });
  });
  out.stagioni.sort((x, y) => y.stagione.localeCompare(x.stagione));

  $('div.results-block[id^="kr"]').each((_, box) => {
    const stagione = ($(box).attr('id') || '').slice(2);
    $(box).find('tr.rider_result_row').each((_, tr) => {
      const $t = $(tr), nome = testo($t.find('td.rider_result_race a').text());
      if (nome) out.classifiche.push({ stagione, nome, paese: testo($t.find('td.rider_result_race img.flag').attr('title')), cat: testo($t.find('td.rider_result_cat').text()),
        classe: testo($t.find('td.rider_result_class').text()), pos: posizione($t.find('td.rider_result_position').text()) });
    });
  });

  // medaglie ai campionati: "2° CN Fae' di Oderzo 2025, U23"
  $('.trophy-cabinet a[title]').each((_, a) => {
    const t = testo($(a).attr('title')).match(/^(\d+)°\s+(\S+)\s+(.+?)\s+(\d{4}),\s*(.+)$/);
    if (t) out.medaglie.push({ pos: +t[1], tipo: t[2], luogo: t[3], anno: +t[4], cat: t[5] });
  });

  if (!out.cognome && !out.stagioni.length) throw new Error('Nella pagina incollata non trovo né il corridore né i risultati: copia tutto il sorgente della pagina.');
  return out;
}

function aggiungiSocial(social, u) {
  const url = String(u || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\//i.test(url) || /cyclocross24\.com/i.test(url)) return;
  const k = SOCIAL.find(([, re]) => re.test(url))[0];
  if (!social[k]) social[k] = url;
}

module.exports = { leggiCx24 };
