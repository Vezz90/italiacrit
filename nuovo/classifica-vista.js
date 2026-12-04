/* ICS - Classifiche sul disegno approvato nella prova della base grafica (testata di pagina, podio chiaro, classifica con i
   riquadri a fianco). I dati sono quelli della classifica del sito, disegnata nascosta: filtri, ordini e stagioni restano suoi.
   Le schede «Storia» e «Albo d'oro» mostrano i blocchi del sito (anteprima locale). */
(function () {
  'use strict';
  const { e_ } = window.ICSN;
  const testo = n => (n ? n.textContent.replace(/\s+/g, ' ').trim() : '');
  const bello = s => String(s || '').toLowerCase().replace(/(^|[\s.'’(-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
  const num = n => Number(n || 0).toLocaleString('it-IT');
  const NOMI_CAT = { ES1: 'Esordienti 1° anno', ES2: 'Esordienti 2° anno', AL: 'Allievi', JUN: 'Juniores', ELI: 'Elite-U23' };
  const media = new Map();

  const indirizzo = () => (location.hash.startsWith('#/') ? location.hash.slice(1) : location.pathname);
  function categoria(radice) {
    const m = radice.querySelector('#filtri select[aria-label="Categoria"]'), b = [...radice.querySelectorAll('#filtri .gruppo .on')].map(x => x.textContent.trim());
    const codice = (indirizzo().match(/(ELI|JUN|AL|ES1|ES2)_([MF])/) || [])[0] || '';
    const nome = m ? testo(m.selectedOptions[0]) : b.find(t => /Esord|Alliev|Junior|Elite/i.test(t)) || (codice ? NOMI_CAT[codice.split('_')[0]] + (codice.endsWith('_F') ? ' Donne' : '') : '');
    return { codice, nome };
  }
  function stagione(radice) {
    const s = radice.querySelector('#filtri .stagione select');
    return s ? testo(s.selectedOptions[0]).replace(/^Stagione\s+|\s*\(.*\)$/gi, '') : String(typeof _loadedSeasonYear === 'function' ? _loadedSeasonYear() : '');
  }

  // righe della tabella del sito
  function leggi(tabella) {
    const squadre = !!tabella.querySelector('.rk-athlete-name-row .rk-tl-wrap');
    const righe = [...tabella.querySelectorAll('tbody tr')].map(tr => {
      if (!tr.querySelector('.rank-num, .rank-pts')) return { nota: testo(tr) };
      const cella = tr.querySelector('.rk-athlete-cell') || tr.querySelector('.rank-name')?.closest('td') || tr.cells[2];
      const nome = cella.querySelector('.rank-name a') || cella.querySelector('.rk-athlete-name-row a, a') || cella.querySelector('.rank-name');
      // negli anni passati la squadra e solo scritta, senza collegamento
      const squadra = squadre ? null : tr.querySelector('.rk-team-cell a, .td-team-mobile a') || tr.querySelector('.rk-team-cell');
      const fila = cella.querySelector('.rk-athlete-name-row');
      const segni = fila ? [...fila.children].filter(x => !x.matches('.rk-av-wrap, .rk-tl-wrap, .rank-name, a')).map(x => x.outerHTML).join('') : '';
      const p = k => parseInt(testo(tr.querySelector('.td-p.' + k)), 10) || 0;
      const andamento = tr.querySelector('.trend-indicator');
      return { pos: parseInt(testo(tr.querySelector('.rank-num')), 10) || 0, andamento: andamento ? { t: testo(andamento), su: /trend-up/.test(andamento.className), giu: /trend-down/.test(andamento.className) } : null,
        nome: testo(nome), href: nome ? nome.getAttribute('href') : '', segni, squadra: testo(squadra), hrefSquadra: squadra ? squadra.getAttribute('href') : '',
        immagine: cella.querySelector('.rk-av-wrap img, .rk-tl-wrap img')?.getAttribute('src'),
        stemmaSquadra: tr.querySelector('.rk-team-cell .rk-tl-wrap img')?.getAttribute('src'),
        punti: parseInt(testo(tr.querySelector('.rank-pts')).replace(/\D/g, ''), 10) || 0, nota_: testo(tr.querySelector('.rk-gap-label, .rk-leader-tag')),
        v: p('p1'), s: p('p2'), t: p('p3'), altri: p('pout'), atleti: squadre ? parseInt(testo(tr.cells[tr.cells.length - 1]), 10) || 0 : 0 };
    });
    return { squadre, righe };
  }

  const collega = (href, corpo, extra = '') => (href ? `<a href="${e_(href)}" translate="no" ${extra}>${corpo}</a>` : `<span translate="no" ${extra}>${corpo}</span>`);
  function ritratto(nome, src, classi, subito = false) {
    const iniziali = nome.split(' ').slice(0, 2).map(w => w[0] || '').join('');
    return `<span class="${classi}" aria-hidden="true">${e_(iniziali)}${src ? `<img src="${e_(src)}" alt=""${subito ? '' : ' loading="lazy" decoding="async"'}>` : ''}</span>`;
  }
  function podio(contenuto) {
    return [...contenuto.querySelectorAll('.el-pc')].slice(0, 3).map((a, i) => {
      const img = a.querySelector('.av img'), nome = testo(a.querySelector('b'));
      const sotto = a.querySelector('small'), punti = a.querySelector('.pt'), unita = testo(punti && punti.querySelector('span'));
      const href = a.getAttribute('href');
      const logo = a.querySelector('.av[data-tid]') || /\/team\//.test(href || '');
      return `<a class="primo p${i + 1}" href="${e_(href || '#')}">${ritratto(nome, img?.getAttribute('src'), 'viso ritratto' + (logo ? ' logo' : ''), true)}
        <span class="chi_"><b translate="no">${e_(bello(nome))}</b><small>${e_(testo(sotto))}</small></span><span class="tanti">${e_(testo(punti).replace(unita, '').trim())}<small>${e_(unita || 'punti')} · ${i + 1}°</small></span></a>`;
    }).join('');
  }
  function tabella(D) {
    if (!D.righe.length) return '<p class="vuoto">Nessun risultato con questi filtri.</p>';
    const colonne = D.archivio ? '' : `${D.squadre ? '<th class="n">Atleti</th>' : ''}<th class="n">1°</th><th class="n">2°</th><th class="n">3°</th><th class="n">4°–10°</th>`;
    return `<table class="classifica${D.archivio ? ' archivio' : ''}"><thead><tr><th>Pos.</th><th>${D.squadre ? 'Squadra' : 'Atleta'}</th>${colonne}<th class="dx">${/\/vittorie/.test(indirizzo()) ? 'Vittorie' : 'Punti'}</th></tr></thead><tbody>${D.righe.map(r => {
      if (r.nota !== undefined) return `<tr class="stacco"><td colspan="${D.archivio ? 3 : D.squadre ? 8 : 7}">${e_(r.nota)}</td></tr>`;
      const andamento = r.andamento && (r.andamento.su || r.andamento.giu) ? `<i class="${r.andamento.su ? 'su' : 'giu'}">${e_(r.andamento.t)}</i>` : '';
      // un numero per colonna; sul telefono l'intestazione sta sopra ogni numero
      const dati = (D.archivio ? [] : [...(D.squadre ? [['Atleti', r.atleti, 'atl']] : []), ['1°', r.v, 'c1'], ['2°', r.s, 'c2'], ['3°', r.t, 'c3'], ['4°–10°', r.altri, 'c4']])
        .map(([et, n, c]) => `<td class="n ${c}${n ? '' : ' zero'}" data-et="${et}">${n}</td>`).join('');
      return `<tr data-vai="${e_(r.href)}"><td class="pos"><span class="p p${r.pos}">${r.pos}°</span></td><td class="nome"><div class="n-riga"><span class="mossa">${andamento}</span>${ritratto(r.nome, r.immagine, `ritratto riga-ritratto${D.squadre ? ' logo' : ''}`)}<div class="n-chi">${collega(r.href, `<b>${e_(bello(r.nome))}</b>`)}<span class="segni">${r.segni}</span>${r.squadra ? `<span class="sq">${collega(r.hrefSquadra, (r.stemmaSquadra ? `<img class="stemma-squadra" src="${e_(r.stemmaSquadra)}" alt="" loading="lazy" decoding="async">` : '') + e_(r.squadra))}</span>` : ''}</div></div></td>${dati}<td class="dx punti_"><b>${num(r.punti)}</b>${r.nota_ ? `<small>${e_(r.nota_)}</small>` : ''}</td></tr>`;
    }).join('')}</tbody></table>`;
  }
  function inNumeri(D) {
    const l = D.righe.filter(r => r.nota === undefined);
    if (!l.length) return '';
    const voci = [[l.length, D.squadre ? 'squadre' : 'atleti'], D.squadre ? [l.reduce((s, r) => s + r.atleti, 0), 'atleti'] : [new Set(l.map(r => r.hrefSquadra).filter(Boolean)).size, 'squadre'], [l.filter(r => r.v > 0).length, D.squadre ? 'vincenti' : 'vincitori'], [Math.max(0, ...l.map(r => r.v)), 'più vittorie']];
    if (D.archivio) {   // negli anni passati non ci sono i piazzamenti
      voci.splice(1);
      if (!D.squadre) voci.push([new Set(l.map(r => r.squadra).filter(Boolean)).size, 'squadre']);
    }
    return `<section class="card"><div class="testa"><h2>In numeri</h2></div><div class="quattro">${voci.map(([n, t]) => `<div><b>${num(n)}</b><span>${t}</span></div>`).join('')}</div></section>`;
  }
  const pannelli = contenuto => [...contenuto.querySelectorAll('aside .hx-panel')].map(p => {
    const t = p.querySelector('.hx-ph h2, h2'), corpo = [...p.children].filter(x => !x.matches('.hx-ph'));
    return corpo.length && testo(p) !== testo(t) ? `<section class="card"><div class="testa"><h2>${e_(testo(t))}</h2></div><div class="del-sito">${corpo.map(x => x.outerHTML).join('')}</div></section>` : '';
  }).filter(Boolean);

  // foto e video delle gare della categoria, scelti dalla funzione dei Media del sito
  function fotoVideo(codice, ridisegna) {
    if (!codice || !globalData || globalData.meta?.disciplina === 'ciclocross' || typeof buildProfileMedia !== 'function') return '';
    if (!media.has(codice)) {
      media.set(codice, '');
      loadRisPhotos().then(mappa => {
        const righe = globalData.resultsRaw.filter(r => r.data && r.posizione === 1 && r.gara_id && r.gara_id.endsWith('_' + codice));
        const t = document.createElement('template');
        t.innerHTML = buildProfileMedia(righe, mappa, globalData.videos, { grouped: true, showAthleteName: true, catCode: codice, atletaIds: [...new Set(righe.map(r => r.atleta_id))] });
        const foto = [...t.content.querySelectorAll('.pm-race')].map(n => ({ img: n.querySelector('.pm-thumb img')?.getAttribute('src'), nome: testo(n.querySelector('.pm-race-name')) })).filter(x => x.img).slice(0, 4);
        if (!foto.length) return;
        media.set(codice, `<section class="card"><div class="testa"><h2>Foto e video</h2><a class="link" href="#/media">Tutti →</a></div><div class="ultime">${foto.map(f => {
          const r = righe.find(r => String(r.nome_gara || '').toUpperCase().includes(f.nome.toUpperCase().slice(0, 18)));
          return `<a href="${r ? '#/gara/' + e_(encodeURIComponent(r.gara_id)) : '#/media'}" title="${e_(bello(f.nome))}"><img src="${e_(f.img)}" alt="${e_(bello(f.nome))}" loading="lazy"></a>`;
        }).join('')}</div></section>`);
        ridisegna();
      }).catch(e => console.warn('[classifica] foto', e));
    }
    return media.get(codice);
  }

  // ---------- lotta per il primato: i primi tre, gara dopo gara ----------
  let misura = 'punti', ultimi = null;
  const COLORI = ['#e0135c', '#1f5fbf', '#d18b00'];
  const giorno = d => new Date(d + 'T00:00:00Z').toLocaleDateString('it-IT', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  function andamento(D, radice, anno) {
    if (D.archivio) return '';   // negli anni passati i punti sono di un altro sistema: niente grafico
    // regione e mese sono quelli scelti nella classifica: il grafico usa le stesse gare
    let mese = '', regione = '';
    for (const x of radice.querySelectorAll('.cerca-gare select')) {
      if (x.selectedIndex < 1) continue;
      if ([...x.options].some(o => /gennaio/i.test(o.text))) mese = { n: String(x.value).padStart(2, '0').slice(-2), nome: testo(x.selectedOptions[0]) };
      else regione = { v: x.value, nome: testo(x.selectedOptions[0]) };
    }
    const piana = t => String(t || '').toUpperCase().replace(/[^A-Z]+/g, ' ').trim();
    const nellaRegione = r => !regione || [r.regione, typeof normalizeRegion === 'function' ? normalizeRegion(r.regione || '') : ''].some(v => piana(v) === piana(regione.v) || piana(v) === piana(regione.nome));
    const primi = D.righe.filter(r => r.nota === undefined && r.href).slice(0, 3)
      .map(r => ({ id: decodeURIComponent(r.href.split(D.squadre ? '/team/' : '/atleta/')[1] || '').split(/[/?#]/)[0], nome: bello(r.nome), totale: r.punti })).filter(x => x.id);
    // solo classifica intera della stagione che il sito ha in memoria (non per regione, mese o anni d'archivio)
    const stagioneOra = String(globalData?.meta?.stagione || '').replace('/', '-');
    if (primi.length < 2 || (stagioneOra && !stagioneOra.startsWith(String(anno).slice(0, 4)))) return '';
    const chiave = D.squadre ? 'team_id' : 'atleta_id';
    const conta = new Map();
    for (const r of globalData.resultsRaw) if (r[chiave] === primi[0].id) { const c = getRankingFileCode(r); if (c) conta.set(c, (conta.get(c) || 0) + 1); }
    const codice = (indirizzo().match(/(ELI|JUN|AL|ES1|ES2)_([MF])/) || [])[0] || [...conta].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!codice) return '';
    const righe = globalData.resultsRaw.filter(r => r[chiave] && r.data && getRankingFileCode(r) === codice && (!mese || r.data.slice(5, 7) === mese.n) && nellaRegione(r)).sort((a, b) => a.data.localeCompare(b.data));
    const totali = new Map(), punti = [];
    for (let i = 0; i < righe.length; i++) {
      const r = righe[i];
      totali.set(r[chiave], (totali.get(r[chiave]) || 0) + (+r.punti_effettivi || 0));
      if (righe[i + 1]?.data === r.data) continue;   // fine giornata di gare
      const ordine = [...totali.values()].sort((a, b) => b - a);
      punti.push({ d: r.data, v: primi.map(p => { const t = totali.get(p.id) || 0; return { punti: t, posto: t ? ordine.indexOf(t) + 1 : null }; }) });
    }
    if (!punti.length) return '';
    // in un mese o in una regione si parte da zero, dal giorno prima della prima gara
    if (mese || regione) punti.unshift({ d: new Date(Date.parse(punti[0].d) - 864e5).toISOString().slice(0, 10), v: primi.map(() => ({ punti: 0, posto: null })) });
    if (punti.length < 2) return '';
    const W = 360, H = 210, sx = 30, dx = 8, su = 10, giu = 22;
    const t0 = Date.parse(punti[0].d), t1 = Date.parse(punti.at(-1).d) || t0 + 1;
    const X = d => sx + (W - sx - dx) * (Date.parse(d) - t0) / (t1 - t0 || 1);
    // posizioni: oltre il 15° posto la linea resta sul bordo basso, per non schiacciare la lotta in cima
    const posti = misura === 'posto';
    const tetto = posti ? Math.min(15, Math.max(5, ...punti.flatMap(p => p.v.map(v => v.posto || 0)))) : Math.max(1, ...punti.flatMap(p => p.v.map(v => v.punti)));
    const Y = n => (posti ? su + (H - su - giu) * (Math.min(n, tetto) - 1) / (tetto - 1 || 1) : H - giu - (H - su - giu) * n / tetto);
    const righeY = posti ? [...new Set([1, 3, 5, 10, tetto])].filter(n => n <= tetto) : [0, .25, .5, .75, 1].map(f => Math.round(tetto * f));
    let svg = righeY.map(n => `<line x1="${sx}" x2="${W - dx}" y1="${Y(n)}" y2="${Y(n)}" stroke="#e3e8ef"/><text x="${sx - 5}" y="${Y(n) + 3}" text-anchor="end">${n}${posti ? '°' : ''}</text>`).join('');
    const corto = t1 - t0 < 70 * 864e5;
    if (corto) [0, .33, .66, 1].forEach(f => { const d = new Date(t0 + (t1 - t0) * f).toISOString().slice(0, 10); svg += `<text x="${X(d)}" y="${H - 6}" text-anchor="${f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}">${giorno(d)}</text>`; });
    const m = new Date(t0); m.setUTCDate(1); m.setUTCMonth(m.getUTCMonth() + 1);
    for (; !corto && m.getTime() <= t1; m.setUTCMonth(m.getUTCMonth() + 1)) svg += `<text x="${X(m.toISOString().slice(0, 10))}" y="${H - 6}" text-anchor="middle">${m.toLocaleDateString('it-IT', { month: 'short', timeZone: 'UTC' })}</text>`;
    primi.forEach((p, k) => {
      let percorso = '', iniziata = false;
      for (const q of punti) {
        const n = posti ? q.v[k].posto : q.v[k].punti;
        if (n == null) continue;
        const x = X(q.d).toFixed(1), y = Y(n).toFixed(1);
        percorso += iniziata ? `H${x}V${y}` : `M${x} ${y}`;   // a gradini: il valore cambia il giorno della gara
        iniziata = true;
      }
      svg += `<path d="${percorso}" fill="none" stroke="${COLORI[k]}" stroke-width="${k ? 2 : 2.8}" stroke-linejoin="round"/>`;
      const fine = posti ? punti.at(-1).v[k].posto : punti.at(-1).v[k].punti;
      if (fine != null) svg += `<circle cx="${X(punti.at(-1).d)}" cy="${Y(fine)}" r="4" fill="${COLORI[k]}"/>`;
    });
    // una fascia per ogni giornata: al passaggio o al tocco si leggono i valori di quel giorno
    punti.forEach((q, i) => {
      const a = i ? (X(punti[i - 1].d) + X(q.d)) / 2 : sx, b = i < punti.length - 1 ? (X(q.d) + X(punti[i + 1].d)) / 2 : W - dx;
      const testo_ = `${giorno(q.d)} — ${primi.map((p, k) => `${p.nome}: ${q.v[k].punti} pt${q.v[k].posto ? ` (${q.v[k].posto}°)` : ''}`).join(' · ')}`;
      svg += `<rect class="giornata" x="${a}" y="${su}" width="${Math.max(1, b - a)}" height="${H - su - giu}" data-giorno="${e_(testo_)}"><title>${e_(testo_)}</title></rect>`;
    });
    const diverso = primi.some((p, k) => punti.at(-1).v[k].punti !== p.totale);
    return `<section class="card lotta"><div class="testa"><h2>Lotta per il primato</h2>${mese || regione ? `<span class="nota">${e_([regione?.nome, mese?.nome].filter(Boolean).join(' · '))}</span>` : ''}</div>
      <div class="lotta-scelte" role="group" aria-label="Cosa mostrare">${[['punti', 'Punti'], ['posto', 'Posizione']].map(([k, n]) => `<button data-andamento="${k}" aria-pressed="${misura === k}">${n}</button>`).join('')}</div>
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Andamento dei primi tre in classifica, gara dopo gara">${svg}</svg>
      <ul class="lotta-nomi">${primi.map((p, k) => `<li><i style="background:${COLORI[k]}"></i><span translate="no">${e_(p.nome)}</span><b>${p.totale} pt</b></li>`).join('')}</ul>
      <p class="lotta-giorno">Fino al ${e_(giorno(punti.at(-1).d))}. Tocca il grafico per leggere una giornata.${diverso ? ' Il totale in classifica può comprendere punti non legati a una gara.' : ''}</p></section>`;
  }

  let impronta = '';
  function disegna(radice, contenuto) {
    ultimi = [radice, contenuto];
    if (!radice.n_lotta) {
      radice.n_lotta = true;
      const leggiGiorno = ev => { const r = ev.target.closest?.('[data-giorno]'); if (r) { const p = radice.querySelector('.lotta-giorno'); if (p) p.textContent = r.getAttribute('data-giorno'); } };
      radice.addEventListener('mouseover', leggiGiorno);
      radice.addEventListener('error', ev => {
        if (ev.target.matches?.('.ritratto img, img.stemma-squadra')) ev.target.remove();
      }, true);
      radice.addEventListener('click', ev => {
        leggiGiorno(ev);
        const b = ev.target.closest?.('[data-andamento]'); if (!b) return;
        misura = b.dataset.andamento; impronta = ''; disegna(...ultimi);
      });
    }
    const testa = radice.getElementById('apertura'), vista = radice.getElementById('vista'), blocco = radice.querySelector('.contenuto');
    if (!testa || !vista) return;
    const tab = contenuto.querySelector('#rank-table-container table, table.ranking-table');
    // le classifiche delle stagioni passate hanno solo posizione, nome, squadra e punti: stesso disegno, meno colonne
    const archivio = !contenuto.querySelector('#rank-table-container') && !!contenuto.querySelector('#class-storico-body, :scope > .ranking-table-wrap > table.rk-table-narrative');
    const sito = !tab || (!contenuto.querySelector('#rank-table-container') && !archivio);   // Storia e Albo d'oro restano i blocchi del sito
    const c = categoria(radice), anno = stagione(radice);
    const quanti = (testo(radice.getElementById('conta')).match(/^[\d.]+/) || [])[0] || '';
    const foto = sito ? '' : fotoVideo(c.codice, () => { impronta = ''; disegna(radice, contenuto); });
    const scelti = [...radice.querySelectorAll('.cerca-gare select')].map(x => x.value).join(',');
    const ora = [scelti, c.nome, anno, quanti, sito, sito ? '' : contenuto.innerHTML.length + testo(tab).slice(0, 400), foto.length].join('|') + (vista.dataset.fatta || '');
    if (ora === impronta && vista.dataset.fatta) return;
    testa.innerHTML = `<section class="apertura"><div><h1>Classifica ${e_(c.nome)}</h1><p>Stagione ${e_(anno)}</p></div>${quanti ? `<div class="riquadro"><small>In classifica</small><strong>${e_(quanti)}</strong></div>` : ''}</section>`;
    blocco.hidden = !sito;
    // la tabella del sito, quando non si vede, resta in italiano: la pagina nuova viene tradotta per conto suo
    contenuto.classList.toggle('notranslate', !sito);
    contenuto.setAttribute('translate', sito ? 'yes' : 'no');
    if (sito) vista.innerHTML = '';
    else {
      const D = leggi(tab);
      D.archivio = archivio;
      if (archivio) D.squadre = !/atleta|corridore/i.test(testo(tab.querySelector('thead')));
      const accanto = pannelli(contenuto);
      let lotta = ''; try { lotta = andamento(D, radice, anno); } catch (e) { console.warn('[classifica] andamento', e); }
      accanto.splice(1, 0, lotta);   // tra «Situazione in classifica» e «Ultime 4 settimane»
      vista.innerHTML = `<div class="primi">${podio(contenuto)}</div><div class="due"><section class="card principale"><div class="testa"><h2>${D.squadre ? 'Classifica squadre' : 'Classifica generale'}</h2></div>${tabella(D)}</section><div class="fianco">${inNumeri(D)}${accanto.join('')}${foto}</div></div>`;
    }
    vista.dataset.fatta = '1';
    impronta = [scelti, c.nome, anno, quanti, sito, sito ? '' : contenuto.innerHTML.length + testo(tab).slice(0, 400), foto.length].join('|') + '1';
  }
  window.ICSClassifica = { disegna, azzera: () => { impronta = ''; } };
})();
