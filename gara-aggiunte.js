/* Pagina gara, aggiunte dell'amministratore: iscritti/partenti da PDF o foto e gallerie fotografiche di altri siti.
   Le gallerie si vedono da tutti: nome dell'autore, link alla sua pagina e sotto l'anteprima che quella pagina dichiara per i link condivisi. */
(function () {
  'use strict';
  const admin = () => authUser()?.role === 'admin';
  const base = id => (String(id || '').match(/^.+?_\d{4}-\d{2}-\d{2}(?=_|$)/) || [''])[0];
  const CATEGORIE = ['ES1_M', 'ES2_M', 'AL_M', 'JUN_M', 'ELI_M', 'ES1_F', 'ES2_F', 'AL_F', 'JUN_F', 'ELI_F'];
  const FASCIA = { ES1: 0, ES: 0, ES2: 1, AL: 2, JUN: 3, ELI: 4 };

  function stile() {
    if (document.getElementById('ga-stile')) return;
    const s = document.createElement('style'); s.id = 'ga-stile';
    s.textContent = `
.ga-velo{position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:9999;display:flex;align-items:center;justify-content:center;padding:12px}
.ga-fin{background:var(--bg-card);color:var(--text-primary);border-radius:var(--r-lg);width:100%;max-width:480px;max-height:92vh;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,.25)}
.ga-fin.larga{max-width:860px}.ga-capo{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:16px 18px 8px}.ga-capo h3{margin:0;font-size:1.05rem}
.ga-capo button,.ga-x{background:none;border:none;color:var(--text-muted);font-size:1.15rem;cursor:pointer;min-width:36px;min-height:36px}
.ga-corpo{padding:4px 18px 14px;overflow:auto}.ga-corpo p{margin:0 0 10px;font-size:.84rem;color:var(--text-muted);line-height:1.45}
.ga-corpo label{display:block;font-size:.8rem;font-weight:600;margin:0 0 12px}.ga-corpo label small{font-weight:400;color:var(--text-muted)}
.ga-fin input:not([type=checkbox]):not([type=radio]),.ga-fin select{width:100%;box-sizing:border-box;padding:9px 10px;margin-top:4px;border:1px solid var(--border-subtle);border-radius:var(--r-sm);background:var(--bg-primary);color:var(--text-primary);font-size:.88rem}
.ga-tipo{display:flex;gap:18px;margin:0 0 12px}.ga-corpo .ga-tipo label{display:flex;gap:6px;align-items:center;margin:0;font-size:.9rem}
.ga-piede{display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:12px 18px 16px;border-top:1px solid var(--border-subtle)}
.ga-ok,.ga-no{padding:10px 18px;border-radius:var(--r-sm);font-weight:600;cursor:pointer;font-size:.88rem}.ga-ok{border:none;background:var(--red-hot);color:#fff}.ga-ok:disabled{opacity:.55;cursor:default}
.ga-no{border:1px solid var(--border-subtle);background:none;color:var(--text-primary)}.ga-err{color:#dc2626;font-size:.82rem;font-weight:600;flex-basis:100%}.ga-err:empty{display:none}
.ga-cat{display:flex;gap:10px;align-items:center;margin:16px 0 4px;padding-top:12px;border-top:1px solid var(--border-subtle)}.ga-cat select{width:auto!important;margin:0!important;font-weight:700}.ga-cat span{font-size:.8rem;color:var(--text-muted)}
.ga-riga{display:grid;grid-template-columns:58px minmax(0,1.2fr) minmax(0,1fr) 36px;gap:6px;align-items:center;padding:3px 0}.ga-riga input{margin:0!important;padding:6px 8px!important;font-size:.82rem!important}
.ga-stato{grid-column:2/5;font-size:.76rem;color:#b45309;padding:0 0 4px}.ga-stato button{background:none;border:none;color:inherit;text-decoration:underline;cursor:pointer;font-size:inherit;padding:4px}
.ga-riga.dubbio input[data-c=nome]{border-color:#f59e0b}
.ga-gallerie{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(280px,100%),1fr));gap:16px}
.ga-gal{border:1px solid var(--border-subtle);border-radius:var(--r-md,10px);overflow:hidden;background:var(--bg-card);display:flex;flex-direction:column;min-width:0;max-width:640px}
.ga-gal header{display:flex;justify-content:space-between;gap:10px;align-items:flex-start;padding:12px 14px}.ga-gal b{display:block;font-size:.95rem;color:var(--text-primary);overflow-wrap:anywhere}.ga-gal small{display:block;color:var(--text-muted);font-size:.78rem;margin-top:2px;overflow-wrap:anywhere}
.ga-gal a.ga-vai{display:inline-block;margin:0 14px 12px;padding:8px 14px;align-self:flex-start;border-radius:var(--r-sm);background:var(--red-hot);color:#fff;font-weight:600;font-size:.82rem;text-decoration:none}
.ga-gal a.ga-foto{display:block;position:relative;aspect-ratio:3/2;background:var(--bg-elevated)}.ga-gal a.ga-foto img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.ga-titolo{font-size:1.05rem;font-weight:700;margin:0 0 12px;color:var(--text-primary)}
@media(max-width:560px){.ga-riga{grid-template-columns:50px minmax(0,1fr) 36px}.ga-riga input[data-c=squadra]{grid-column:2}.ga-riga .ga-x{grid-column:3;grid-row:1}.ga-stato{grid-column:2/4}}`;
    document.head.appendChild(s);
  }

  // finestra: titolo, corpo e piede in html gia' sicuro; restituisce l'elemento
  function finestra(titolo, corpo, piede, larga) {
    stile();
    document.getElementById('modal-overlay')?.remove();
    const v = document.createElement('div');
    v.id = 'modal-overlay'; v.className = 'ga-velo';
    v.innerHTML = `<div class="ga-fin${larga ? ' larga' : ''}" role="dialog" aria-modal="true" aria-label="${esc(titolo)}"><div class="ga-capo"><h3>${esc(titolo)}</h3><button type="button" data-chiudi aria-label="Chiudi">✕</button></div><div class="ga-corpo">${corpo}</div><div class="ga-piede"><span class="ga-err" role="alert"></span>${piede}</div></div>`;
    v.querySelector('[data-chiudi]').onclick = () => v.remove();
    document.body.appendChild(v);
    return v;
  }
  const errore = (v, t) => { v.querySelector('.ga-err').textContent = t || ''; };
  const aspetta = ms => new Promise(r => setTimeout(r, ms));

  // ---------- iscritti e partenti ----------
  function inBase64(file) {
    if (file.type.startsWith('image/')) return _resizeImageForOcr(file).then(x => ({ tipo: x.mediaType, dati: x.base64 }));
    return new Promise((ok, ko) => {
      const fr = new FileReader();
      fr.onload = () => ok({ tipo: 'application/pdf', dati: String(fr.result).split(',')[1] }); fr.onerror = () => ko(new Error('File non leggibile')); fr.readAsDataURL(file);
    });
  }

  // aggancio dei nomi alle schede: stesse parole in qualsiasi ordine; a parita' decide la categoria. Tutto cio' che non e' sicuro si segnala.
  function indiceAtleti() {
    const m = new Map();
    for (const [id, a] of Object.entries(globalData?.athletes || {})) {
      const k = _mrWordList(`${a.cognome || ''} ${a.nome || ''}`).sort().join(' ');
      if (k) m.has(k) ? m.get(k).push(id) : m.set(k, [id]);
    }
    return m;
  }
  function aggancia(r, codice, indice) {
    const [fascia, sesso] = codice.split('_'), atleti = globalData?.athletes || {};
    const lontano = a => { const f = String(getRankingFileCode({ categoria: a.categoria, genere: a.genere }) || a.categoria || '').split('_')[0]; return f in FASCIA && Math.abs(FASCIA[f] - FASCIA[fascia]) > 1; };
    const dello = l => l.filter(id => !atleti[id].genere || atleti[id].genere === sesso);
    r.atleta_id = null; r.dubbio = ''; r.simile = '';
    const uguali = dello(indice.get(_mrWordList(r.nome).sort().join(' ')) || []);
    if (uguali.length) {
      const vicini = uguali.filter(id => !lontano(atleti[id]));
      r.atleta_id = vicini[0] || uguali[0];
      if (vicini.length > 1) r.dubbio = 'ci sono più atleti con questo nome';
      else if (!vicini.length) r.dubbio = 'la scheda è di un’altra categoria';
      return;
    }
    const parole = r.nome.split(' '), s = _mrAutoMatchAthlete(parole[0], parole.slice(1).join(' '), r.squadra, { categoria: codice, genere: sesso });
    if (s && dello([s.id]).length && !lontano(atleti[s.id])) { r.atleta_id = s.id; r.dubbio = 'nome un po’ diverso'; }
    else r.dubbio = 'nessuna scheda: comparirà senza collegamento';
  }

  window.openElencoUpload = async garaId => {
    let id = base(garaId);
    if (!admin() || !id) return;
    const v = finestra('Iscritti da PDF o foto', `
      <div class="ga-tipo"><label><input type="radio" name="ga-tipo" value="iscritti" checked> Iscritti</label><label><input type="radio" name="ga-tipo" value="partenti"> Partenti</label></div>
      <label>File <small>· un PDF o più foto dello stesso elenco</small><input type="file" id="ga-file" multiple accept="application/pdf,.pdf,image/jpeg,image/png,image/webp"></label>
      <label>Fonte <small>· chi ha pubblicato l’elenco</small><input type="text" id="ga-fonte" maxlength="80" placeholder="es. TVmtb"></label>
      <label>Link della fonte <small>· facoltativo</small><input type="url" id="ga-url" placeholder="https://…"></label>
      <p>I Master e gli amatori vengono tolti da soli. Prima di salvare vedi l’elenco e puoi correggerlo.</p><div id="ga-gia"></div>`,
      '<button type="button" class="ga-ok">Leggi l’elenco</button>');
    v.querySelector('.ga-ok').onclick = async ev => {
      const b = ev.target, files = [...v.querySelector('#ga-file').files], fonte = { nome: v.querySelector('#ga-fonte').value.trim(), url: v.querySelector('#ga-url').value.trim() };
      const tipo = v.querySelector('[name=ga-tipo]:checked').value;
      errore(v, '');
      if (!files.length) return errore(v, 'Scegli il file');
      if (files.length > 8) return errore(v, 'Al massimo 8 file alla volta');
      if (!fonte.nome) return errore(v, 'Scrivi il nome della fonte');
      b.disabled = true; b.textContent = 'Leggo l’elenco…';
      try {
        const file = await Promise.all(files.map(inBase64));
        if (file.reduce((n, f) => n + f.dati.length, 0) > 9.5 * 1024 * 1024) throw new Error('I file sono troppo grandi: al massimo 7 MB in tutto');
        const { lavoro } = await apiCall('/admin/elenchi/leggi', { method: 'POST', body: { file } });
        let r = null, inciampi = 0;
        for (const inizio = Date.now(); Date.now() - inizio < 6 * 60e3 && v.isConnected;) {
          await aspetta(2500);
          b.textContent = `Leggo l’elenco… ${Math.round((Date.now() - inizio) / 1000)} s`;
          try { r = await apiCall('/admin/elenchi/lavoro/' + lavoro); inciampi = 0; } catch (e) { if (/interrotta|Sessione/.test(e.message) || ++inciampi > 4) throw e; continue; }   // un attimo senza rete non ferma tutto
          if (r.stato !== 'in corso') break;
        }
        if (!v.isConnected) return;
        if (!r || r.stato === 'in corso') throw new Error('La lettura sta impiegando troppo: riprova');
        if (r.stato === 'errore') throw new Error(r.error);
        if (!r.categorie.length) throw new Error('Non ho trovato corridori di categorie agonistiche' + (r.scartate.length ? ` (scartate: ${r.scartate.join(', ')})` : ''));
        controllo({ id, garaId, tipo, fonte, ...r });
      } catch (e) { errore(v, e.message); b.disabled = false; b.textContent = 'Leggi l’elenco'; }
    };
    // elenco gia' messo a mano: si puo' togliere da qui
    const leggi = x => fetch(`${API_BASE}/startlists/${encodeURIComponent(x)}?t=${Date.now()}`).then(r => r.json()).catch(() => ({}));
    const pieno = x => (x.iscritti || []).length + (x.partenti || []).length > 0;
    let d = await leggi(id);
    // elenco messo prima della gara, sotto il nome che la gara ha nel calendario: si continua a lavorare su quello
    const cal = base((globalData?.garaToCalId || {})[window._currentGaraId]);
    if (!pieno(d) && cal && cal !== id) { const x = await leggi(cal); if (pieno(x)) { d = x; id = cal; } }
    const posto = v.querySelector('#ga-gia');
    if (!posto) return;
    posto.innerHTML = ['iscritti', 'partenti'].filter(k => (d[k] || []).length).map(k => {
      const f = (d.fonti || {})[k];
      return `<p>${k === 'iscritti' ? 'Iscritti' : 'Partenti'} già presenti: ${d[k].length} (fonte ${esc(f ? f.nome : 'SegreteriaGare')}). ${f && f.manuale ? `<button type="button" class="ga-no" data-togli="${k}">Cancella quelli inseriti a mano</button>` : 'Le categorie che carichi prendono il loro posto.'}</p>`;
    }).join('');
    posto.onclick = async ev => {
      const b = ev.target.closest('[data-togli]');
      if (!b) return;
      if (!b.dataset.sicuro) { b.dataset.sicuro = '1'; b.textContent = 'Premi ancora per cancellare'; return; }
      b.disabled = true;
      try { await apiCall(`/admin/gara/${encodeURIComponent(id)}/elenco/${b.dataset.togli}`, { method: 'DELETE' }); v.remove(); showToast('Elenco cancellato', 'success'); ridisegna(); }
      catch (e) { errore(v, e.message); b.disabled = false; }
    };
  };

  function controllo(P) {
    const indice = indiceAtleti();
    P.categorie.forEach(c => c.righe.forEach(r => aggancia(r, c.codice, indice)));
    let solo = false;
    const v = finestra('Controlla l’elenco', '', '<button type="button" class="ga-ok">Salva e pubblica</button><button type="button" class="ga-no" data-chiudi2>Annulla</button>', true), corpo = v.querySelector('.ga-corpo');
    v.querySelector('[data-chiudi2]').onclick = () => v.remove();
    const nomeCat = c => (typeof catLabel === 'function' && catLabel(c)) || c;
    const riga = (c, i, r, k) => {
      const a = r.atleta_id && globalData.athletes[r.atleta_id];
      const stato = r.dubbio ? `<div class="ga-stato">${a ? `Scheda trovata: ${esc(`${a.cognome || ''} ${a.nome || ''}`)}${a.team_attuale ? `, ${esc(a.team_attuale)}` : ''} · ${esc(r.dubbio)} <button type="button" data-va>Va bene</button><button type="button" data-stacca>Non è lui o lei</button>` : esc(r.dubbio[0].toUpperCase() + r.dubbio.slice(1))}</div>` : '';
      return `<div class="ga-riga${r.dubbio ? ' dubbio' : ''}" data-i="${i}" data-k="${k}"><input data-c="bib" inputmode="numeric" value="${esc(r.bib ?? '')}" aria-label="Numero"><input data-c="nome" value="${esc(r.nome)}" aria-label="Cognome e nome"><input data-c="squadra" value="${esc(r.squadra)}" aria-label="Squadra" placeholder="Squadra"><button type="button" class="ga-x" data-via aria-label="Togli ${esc(r.nome)}">✕</button>${stato}</div>`;
    };
    function disegna() {
      const tutti = P.categorie.reduce((n, c) => n + c.righe.length, 0), dubbi = P.categorie.reduce((n, c) => n + c.righe.filter(r => r.dubbio).length, 0), su = corpo.scrollTop;
      corpo.innerHTML = `<p><b>${tutti}</b> ${P.tipo} · fonte <b>${esc(P.fonte.nome)}</b> · ${dubbi ? `<b>${dubbi}</b> da controllare` : 'tutti collegati alla loro scheda'}</p>
        ${P.completo ? '' : '<p style="color:#b45309;font-weight:600">La lettura potrebbe essersi fermata prima della fine: controlla che ci siano tutti.</p>'}
        ${P.scartate.length ? `<p>Categorie non inserite: ${esc(P.scartate.join(', '))}</p>` : ''}
        ${dubbi ? `<label style="display:flex;gap:8px;align-items:center;font-size:.86rem"><input type="checkbox" id="ga-solo"${solo ? ' checked' : ''}> Mostra solo quelli da controllare</label>` : ''}
        ${P.categorie.map((c, i) => {
          const l = c.righe.map((r, k) => [r, k]).filter(([r]) => !solo || r.dubbio), decisa = CATEGORIE.includes(c.codice);
          return l.length || !decisa ? `<div class="ga-cat"><select data-cat="${i}" aria-label="Categoria">${decisa ? '' : `<option value="">Esordienti ${c.codice.endsWith('_F') ? 'donne' : 'uomini'}: scegli l’anno</option>`}${CATEGORIE.map(x => `<option value="${x}"${x === c.codice ? ' selected' : ''}>${esc(nomeCat(x))}</option>`).join('')}</select><span>${c.righe.length} corridori</span></div>${l.map(([r, k]) => riga(c, i, r, k)).join('')}` : '';
        }).join('')}`;
      corpo.scrollTop = su;
    }
    const di = el => { const n = el.closest('.ga-riga'); return n && { c: P.categorie[n.dataset.i], k: +n.dataset.k, r: P.categorie[n.dataset.i].righe[n.dataset.k] }; };
    corpo.addEventListener('change', ev => {
      const t = ev.target;
      if (t.id === 'ga-solo') { solo = t.checked; return disegna(); }
      if (t.dataset.cat) { if (!t.value) return; const c = P.categorie[t.dataset.cat]; c.codice = t.value; c.righe.forEach(r => aggancia(r, c.codice, indice)); return disegna(); }
      const x = di(t); if (!x) return;
      if (t.dataset.c === 'bib') x.r.bib = /^\d{1,4}$/.test(t.value.trim()) ? +t.value : null;
      else x.r[t.dataset.c] = t.value.trim().toUpperCase();
      if (t.dataset.c === 'nome') { aggancia(x.r, x.c.codice, indice); setTimeout(disegna); }   // dopo il clic che ha fatto uscire dal campo
    });
    corpo.addEventListener('click', ev => {
      const x = di(ev.target); if (!x) return;
      if (ev.target.closest('[data-via]')) { x.c.righe.splice(x.k, 1); if (!x.c.righe.length) P.categorie.splice(P.categorie.indexOf(x.c), 1); }
      else if (ev.target.closest('[data-va]')) x.r.dubbio = '';
      else if (ev.target.closest('[data-stacca]')) { x.r.atleta_id = null; x.r.dubbio = ''; }
      else return;
      disegna();
    });
    v.querySelector('.ga-ok').onclick = async ev => {
      const b = ev.target;
      errore(v, '');
      if (P.categorie.some(c => !CATEGORIE.includes(c.codice))) return errore(v, 'Scegli l’anno degli Esordienti');
      const righe = P.categorie.flatMap(c => c.righe.map(r => ({ cat: c.codice, gruppo: r.gruppo, bib: r.bib, nome: r.nome, atleta_id: r.atleta_id, squadra: r.squadra, naz: r.naz })));
      b.disabled = true; b.textContent = 'Salvo…';
      try {
        const o = await apiCall(`/admin/gara/${encodeURIComponent(P.id)}/elenco/${P.tipo}`, { method: 'PUT', body: { fonte: P.fonte, righe } });
        v.remove(); showToast(`${o.salvati} ${P.tipo} pubblicati`, 'success'); ridisegna();
      } catch (e) { errore(v, e.message); b.disabled = false; b.textContent = 'Salva e pubblica'; }
    };
    disegna();
  }
  function ridisegna() { window.ICSElenchi?.svuota(); if (typeof _rerenderCurrentGaraPage === 'function') _rerenderCurrentGaraPage(); }

  // ---------- gallerie di altri siti ----------
  window.openGalleriaWeb = garaId => {
    const id = base(garaId);
    if (!admin() || !id) return;
    const v = finestra('Aggiungi una galleria', `
      <label>Link della galleria <input type="url" id="ga-url" placeholder="https://www.facebook.com/…"></label>
      <label>Chi ha fatto le foto <input type="text" id="ga-autore" maxlength="80" placeholder="es. Foto Rossi"></label>
      <label>Titolo <small>· facoltativo</small><input type="text" id="ga-titolo" maxlength="120" placeholder="es. Le partenze degli Allievi"></label>
      <p>Nella pagina compare un riquadro con il nome dell’autore, il link alla sua pagina e l’anteprima. Le foto restano sul suo sito. Con Facebook il post deve essere pubblico. Gli album xpix invece si aggiungono come sempre dal pannello, in “xpix Auto-Sync”.</p>`,
      '<button type="button" class="ga-ok">Aggiungi</button>');
    v.querySelector('.ga-ok').onclick = async ev => {
      const b = ev.target, val = k => v.querySelector('#ga-' + k).value.trim();
      errore(v, ''); b.disabled = true; b.textContent = 'Cerco l’anteprima…';
      try {
        const r = await apiCall(`/admin/gara/${encodeURIComponent(id)}/gallerie`, { method: 'POST', body: { url: val('url'), autore: val('autore'), titolo: val('titolo') } });
        v.remove(); showToast(r.anteprima ? 'Galleria aggiunta' : 'Galleria aggiunta: quel sito non dà un’anteprima, si vede solo il link', r.anteprima ? 'success' : 'info');
        mostraGallerie(true);
      } catch (e) { errore(v, e.message); b.disabled = false; b.textContent = 'Aggiungi'; }
    };
  };

  const lette = new Map();   // base della gara -> promessa delle gallerie
  function leggiGallerie(id, fresca) {
    if (fresca || !lette.has(id)) lette.set(id, fetch(`${API_BASE}/gallerie/${encodeURIComponent(id)}${fresca ? '?t=' + Date.now() : ''}`).then(r => (r.ok ? r.json() : {})).then(d => (d.gallerie || []).map(g => ({ ...g, gara: id }))).catch(() => { lette.delete(id); return []; }));
    return lette.get(id);
  }
  async function mostraGallerie(fresca) {
    const posto = document.getElementById('gara-gallerie-web');
    if (!posto || (posto.dataset.fatto && !fresca)) return;
    posto.dataset.fatto = '1';
    // la gara puo' chiamarsi in un modo nel calendario e in un altro nei risultati: si guardano tutti e due
    const id = posto.dataset.gara, ids = [...new Set([base(id), base((globalData?.garaToCalId || {})[id])])].filter(Boolean);
    const l = (await Promise.all(ids.map(x => leggiGallerie(x, fresca)))).flat();
    if (!posto.isConnected) return;
    if (!l.length) { posto.innerHTML = ''; return; }
    stile();
    posto.innerHTML = `<h2 class="ga-titolo">Gallerie fotografiche</h2><div class="ga-gallerie">${l.map(g => {
      const url = /^https:\/\//.test(g.url) ? esc(g.url) : '#', autore = esc(g.autore);
      return `<article class="ga-gal"><header><div><b translate="no">Foto di ${autore}</b><small>${g.titolo ? esc(g.titolo) + ' · ' : ''}${esc(g.sito)}</small></div>${admin() ? `<button type="button" class="ga-x" data-gara="${esc(g.gara)}" data-togli="${esc(g.id)}" aria-label="Togli la galleria di ${autore}">✕</button>` : ''}</header>
        <a class="ga-vai" href="${url}" target="_blank" rel="noopener">Vedi tutte le foto su ${esc(g.sito)} ↗</a>
        <a class="ga-foto" href="${url}" target="_blank" rel="noopener" aria-label="Apri la galleria di ${autore}"><img src="${API_BASE}/gallerie/${encodeURIComponent(g.gara)}/${encodeURIComponent(g.id)}/anteprima" loading="lazy" alt="Anteprima della galleria di ${autore}"></a></article>`;
    }).join('')}</div>`;
    posto.querySelectorAll('.ga-foto img').forEach(i => { i.onerror = () => i.closest('.ga-foto').remove(); });
    posto.querySelectorAll('[data-togli]').forEach(b => { b.onclick = async () => {
      if (!b.dataset.sicuro) { b.dataset.sicuro = '1'; b.textContent = 'Togli?'; return; }
      try { await apiCall(`/admin/gara/${encodeURIComponent(b.dataset.gara)}/gallerie/${b.dataset.togli}`, { method: 'DELETE' }); showToast('Galleria tolta', 'success'); mostraGallerie(true); } catch (e) { showToast(e.message, 'error'); }
    }; });
  }
  let attesa = 0;
  new MutationObserver(() => { clearTimeout(attesa); attesa = setTimeout(mostraGallerie, 80); }).observe(document.body, { childList: true, subtree: true });
  mostraGallerie();
})();
