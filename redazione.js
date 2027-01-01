/* ============================================================
   ICS — Redazione social (privata, solo amministratori)
   In alto la redazione da guardare (stanza 3D in palazzo.js e l'elenco di chi fa cosa), sotto le proposte per Instagram
   (redazione-social.js), in fondo, chiusi, l'Archivista Squadre e i costi dell'AI. Nulla esce senza approvazione.
   Server: server/redazione.js e server/redazione-social.js. La redazione mostra solo fatti veri.
   ============================================================ */
'use strict';

(function () {
  const st = { costi: null, arcSq: null, vecchi: null, prima: null, p3: null, apro: false, aperta: 0 };
  const fmtData = iso => { try { return new Date(iso).toLocaleString('it-IT', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch (_) { return ''; } };
  const api = (p, o) => apiCall('/admin/redazione' + p, o);
  const toast = (m, t) => { if (typeof showToast === 'function') showToast(m, t); };

  function costiPanel() {
    const k = st.costi; if (!k) return '<div class="hx-panel rd-costi"><h3>Costi e impostazioni AI</h3><small class="rd-muted">Non disponibili: ricarica la pagina.</small></div>';
    const c = k.config, pct = c.limite_mensile_usd > 0 ? Math.min(100, Math.round(k.spesa_mese / c.limite_mensile_usd * 100)) : 100;
    const col = pct >= 100 ? '#dc2626' : pct >= 80 ? '#d97706' : '#16a34a';
    const usd = n => (Number(n) || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' $';
    return `<div class="hx-panel rd-costi"><h3>Costi e impostazioni AI <small class="rd-muted">modello ${esc(k.modello)} · stime in dollari</small></h3>
      ${k.chiave ? '' : '<div class="rd-err">Chiave ANTHROPIC_API_KEY non configurata sul server: nessuna chiamata possibile.</div>'}
      <div class="rd-btns" style="gap:14px;align-items:center;flex-wrap:wrap">
        <label class="rd-c"><input type="checkbox" id="cs-ai" ${c.ai_attiva ? 'checked' : ''}> AI attiva</label>
        <label class="rd-c">Limite mensile <input type="number" id="cs-lim" min="0" max="1000" step="1" value="${c.limite_mensile_usd}" style="width:70px"> $</label>
        <button type="button" class="admin-edit-btn" id="cs-salva">Salva</button></div>
      <div style="margin:10px 0 4px;font-size:.88rem"><b>${usd(k.spesa_mese)}</b> su ${usd(c.limite_mensile_usd)} questo mese · ${pct}% della soglia, restano ${usd(Math.max(0, c.limite_mensile_usd - k.spesa_mese))} (${k.richieste_mese} richieste${pct >= 100 ? ' · LIMITE RAGGIUNTO: le chiamate sono bloccate' : ''})</div>
      <div style="height:8px;background:var(--border-subtle,#ddd);border-radius:4px;overflow:hidden"><div style="width:${pct}%;height:100%;background:${col}"></div></div>
      <details class="rd-box"><summary>Ultime richieste e mesi precedenti</summary>
        <div style="overflow-x:auto"><table style="width:100%;font-size:.8rem;border-collapse:collapse">
          <tr><th align="left">Mese</th><th align="right">Richieste</th><th align="right">Token in</th><th align="right">Token out</th><th align="right">Costo</th></tr>
          ${k.mesi.map(m => `<tr><td>${esc(m.mese)}</td><td align="right">${m.richieste}</td><td align="right">${m.token_in}</td><td align="right">${m.token_out}</td><td align="right">${usd(m.costo_usd)}</td></tr>`).join('') || '<tr><td colspan="5" class="rd-muted">Ancora nessuna richiesta registrata.</td></tr>'}
        </table>
        <table style="width:100%;font-size:.78rem;border-collapse:collapse;margin-top:10px">
          <tr><th align="left">Quando</th><th align="left">Modello</th><th align="right">Token in/out</th><th align="right">Ricerche</th><th align="right">Costo</th><th align="left">Esito</th></tr>
          ${k.ultime.map(u => `<tr><td>${fmtData(u.ts)}</td><td>${esc(u.modello)}</td><td align="right">${u.token_in}/${u.token_out}</td><td align="right">${u.ricerche}</td><td align="right">${usd(u.costo_usd)}</td><td>${esc(u.esito)}</td></tr>`).join('')}
        </table></div>
        <small class="rd-muted">Prezzi usati per la stima ($ per milione di token): ${Object.entries(c.prezzi).map(([m, p]) => `${esc(m)} ${p.in} in / ${p.out} out`).join(' · ')} · ricerca web ${c.prezzo_ricerca_usd} $ l'una. Sono stime: verifica sul listino Anthropic e sul saldo della console.</small></details></div>`;
  }
  async function caricaCosti() { try { st.costi = await api('/costi'); } catch (e) { st.costi = null; } }

  /* ---------- Ufficio Archivio: l'Archivista Squadre (esame di prova, lotti, registro con annulla) ---------- */
  async function caricaArcSq() { try { st.arcSq = await api('/archivio/squadre'); } catch (e) { st.arcSq = null; } }
  function archivioPanel() { try { return archivioPanelDentro(); } catch (e) { return '<div class="hx-panel"><h3>Archivista Squadre</h3><small class="rd-muted">Pannello non disponibile.</small></div>'; } }
  function archivioPanelDentro() {
    const a = st.arcSq;
    if (!a) return `<div class="hx-panel"><h3>Archivista Squadre</h3><small class="rd-muted">Stato non disponibile.</small></div>`;
    const usd = n => (Number(n) || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' $';
    const ex = a.esame, lav = a.lavoro || {};
    const esame = ex
      ? `<p>Ultimo esame (${esc(fmtData(ex.ts))}): su ${ex.casi} casi già decisi da te ne ha chiusi da solo <b>${ex.decisi_da_soli}</b> con <b>${ex.errori} error${ex.errori === 1 ? 'e' : 'i'}</b>; ${ex.passati_all_admin} li ha passati a te. <b>${ex.ok ? 'Esame superato: può decidere da solo.' : 'Esame NON superato: per ora può solo proporre.'}</b><br><small class="rd-muted">Regola: ${esc(ex.soglia || '')}${ex.soglia_scelta ? ` · sicurezza minima scelta dall'esame: ${ex.soglia_scelta}` : ''}${(ex.tabella_soglie || []).length ? ` · prove: ${ex.tabella_soglie.map(t => `${t.soglia}→${t.decisi_da_soli} decisi/${t.errori} err.`).join(' · ')}` : ''}.</small></p>
         ${(ex.errori_dettaglio || []).length ? `<details><summary>Errori dell'esame (${ex.errori_dettaglio.length})</summary>${ex.errori_dettaglio.map(e => `<div class="rd-muted">${esc(e.da)} → ${esc(e.a)} (${esc((e.anni || []).join('→'))}): atteso «${esc(e.atteso)}», deciso «${esc(e.deciso)}»</div>`).join('')}</details>` : ''}`
      : '<p>Nessun esame fatto: prima di decidere da solo l\'Archivista deve superare un esame sui casi che hai già deciso tu.</p>';
    const lavoro = lav.attivo ? `<p><b>In corso:</b> ${esc(lav.tipo)} ${lav.fatti}/${lav.tot}${lav.errori ? ` · ${lav.errori} errori` : ''}${lav.ultimo ? ` · ultimo avviso: ${esc(lav.ultimo)}` : ''}</p>` : (lav.fine ? `<p class="rd-muted">Ultimo lavoro (${esc(lav.tipo)}) finito: ${lav.fatti}/${lav.tot}${lav.errori ? `, ${lav.errori} errori (${esc(lav.ultimo || '')})` : ''}.</p>` : '');
    const reg = (a.registro || []).map(r => `<div class="rd-arc-r"><span>${r.decisione === 'difficile' ? '⚠ difficile' : r.decisione === 'stessa' ? '✓ stessa società' : '✗ società diverse'}${r.annullata ? ' (annullata)' : ''} · <b>${esc(r.da)}</b> → <b>${esc(r.a)}</b> (${esc((r.anni || []).join('→'))})<br><small class="rd-muted">${esc(r.perche || '')}</small></span>${r.applicata && !r.annullata ? `<button type="button" class="admin-edit-btn" data-arc-annulla="${esc(String(r.id))}">Annulla</button>` : ''}</div>`).join('');
    return `<div class="hx-panel rd-arc"><h3>Archivista Squadre</h3>
      <p>In attesa di decisione: <b>${a.in_attesa}</b> · confermate ${a.confermate} · respinte ${a.respinte}. Budget del mese: <b>${usd(a.spesa_mese_usd)}</b> su ${usd(a.limite_mensile_usd)} (separato dai testi social). Ricerca web: ${a.perplexity ? 'Perplexity' : 'Claude'}.</p>
      <p><label class="rd-c"><input id="arc-auto" type="checkbox" ${a.auto ? 'checked' : ''}> Lavora da solo</label> — al massimo <input id="arc-max" type="number" min="1" max="300" value="${Number(a.max_giorno) || 40}" style="width:64px"> casi al giorno (oggi ${a.esaminati_oggi || 0}, in tutto ${a.esaminati_in_tutto || 0}). Fa un piccolo lotto ogni 20 minuti, solo dopo aver superato l'esame, e ti lascia solo i casi difficili.</p>
      ${esame}${lavoro}
      <div class="rd-btns"><button type="button" class="admin-edit-btn" id="arc-esame" ${lav.attivo ? 'disabled' : ''}>Esame di prova (circa 100 casi)</button>
        <button type="button" class="admin-edit-btn rd-go" id="arc-lotto" ${lav.attivo || !(ex && ex.ok) ? 'disabled' : ''}>Lavora 25 casi</button>
        <button type="button" class="admin-edit-btn" id="arc-agg">Aggiorna</button></div>
      <small class="rd-muted">Decide da solo solo quando ricerca web, dati del sito e due esaminatori indipendenti sono d'accordo; il resto resta a te nella pagina «Storico Team». Ogni decisione si può annullare.</small>
      ${reg ? `<details ${a.lavoro && a.lavoro.attivo ? 'open' : ''}><summary>Registro delle decisioni (${(a.registro || []).length})</summary>${reg}</details>` : ''}</div>`;
  }
  function legaArcSq() {
    const w = document.querySelector('.rd-wrap'); if (!w) return;
    const toast = (m, t) => { if (typeof showToast === 'function') showToast(m, t); };
    const ricarica = async () => { await caricaArcSq(); const h = w.querySelector('.rd-archivio'); if (h) { h.innerHTML = archivioPanel(); legaArcSq(); } };
    const agisci = async (id, fn, conferma) => { const b = w.querySelector(id); if (!b) return; b.onclick = async () => { if (conferma && !confirm(conferma)) return; try { await fn(); } catch (e) { toast((e && e.message) || 'Errore', 'error'); return; } await ricarica(); clearTimeout(st.arcT); st.arcT = setTimeout(function giro() { if (!document.querySelector('.rd-archivio')) return; ricarica().then(() => { if (st.arcSq && st.arcSq.lavoro && st.arcSq.lavoro.attivo) st.arcT = setTimeout(giro, 8000); }); }, 8000); }; };
    agisci('#arc-esame', async () => { const r = await api('/archivio/squadre/esame', { method: 'POST', body: { n: 80 } }); toast(`Esame avviato su ${r.casi} casi: dura circa 20-30 minuti`); }, 'Avviare l\'esame di prova? Non modifica nessun dato; usa ricerca web e AI (circa 8-12 $ del budget dell\'Archivio).');
    agisci('#arc-lotto', async () => { const r = await api('/archivio/squadre/lotto', { method: 'POST', body: { n: 25 } }); toast(`Lotto avviato: ${r.casi} casi`); }, 'Far lavorare l\'Archivista su 25 casi? Quelli chiari li decide da solo (annullabili), gli altri restano a te.');
    const salvaAuto = async () => { try { await api('/config', { method: 'PUT', body: { archivio_auto: w.querySelector('#arc-auto').checked, archivio_max_giorno: Number(w.querySelector('#arc-max').value) } }); toast('Impostazione salvata'); } catch (e) { toast((e && e.message) || 'Errore', 'error'); } await ricarica(); };
    const au = w.querySelector('#arc-auto'); if (au) au.onchange = salvaAuto; const mx = w.querySelector('#arc-max'); if (mx) mx.onchange = salvaAuto;
    const ag = w.querySelector('#arc-agg'); if (ag) ag.onclick = ricarica;
    w.querySelectorAll('[data-arc-annulla]').forEach(b => { b.onclick = async () => { if (!confirm('Annullare questa decisione? Il caso torna tra quelli da decidere.')) return; try { await api('/archivio/squadre/annulla/' + encodeURIComponent(b.dataset.arcAnnulla), { method: 'POST', body: {} }); toast('Decisione annullata'); } catch (e) { toast((e && e.message) || 'Errore', 'error'); } await ricarica(); }; });
  }

  /* ---------- La redazione: undici persone, sei per i post e una per categoria (uomini e donne insieme) ---------- */
  const UFF_CSS = `
.rd-ufficio{margin:0 0 20px}
.rd-uff-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 8px}
.rd-uff-head p{margin:0;font-weight:700}
.rd-uff-head button{flex:none;min-height:36px;padding:0 12px;border:1px solid rgba(128,128,128,.45);border-radius:8px;background:transparent;color:inherit;font:600 .84rem system-ui,sans-serif;cursor:pointer}
.rd-stanza{min-height:240px;display:grid;align-items:center}.rd-stanza>*{min-width:0}.rd-stanza>small{text-align:center}
.rd-chiedi{margin:14px 0 6px}.rd-chiedi label{display:block;font-weight:700;margin:0 0 6px}
.rd-chiedi form{display:flex;gap:8px}.rd-chiedi input{flex:1 1 auto;min-width:0;min-height:46px;box-sizing:border-box;padding:0 12px;border:1px solid rgba(128,128,128,.55);border-radius:10px;background:transparent;color:inherit;font:400 16px system-ui,sans-serif}
.rd-chiedi form button{flex:none;min-height:46px;padding:0 20px;border:0;border-radius:10px;background:#e0135c;color:#fff;font:700 .95rem system-ui,sans-serif;cursor:pointer}.rd-chiedi button:disabled{opacity:.55;cursor:default}
.rd-scelte{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 0}.rd-scelte button{min-height:40px;padding:4px 14px;border:1px solid rgba(128,128,128,.55);border-radius:10px;background:transparent;color:inherit;font:600 .88rem system-ui,sans-serif;text-align:left;cursor:pointer}
.rd-esempi[hidden]{display:none}.rd-risposta{margin:10px 0 0}.rd-risposta p{margin:0;line-height:1.45}
.rd-chi>summary,.rd-fondo>summary{cursor:pointer;font-weight:700;padding:10px 0}
.rd-chi h4{margin:8px 0 0;font-size:.84rem;font-weight:600;color:var(--text-muted)}
.rd-gente{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0 28px;margin:0 0 8px;padding:0;list-style:none}
.rd-gente li{display:grid;grid-template-columns:12px minmax(0,1fr);gap:10px;padding:10px 0;border-top:1px solid rgba(128,128,128,.25);font-size:.88rem;line-height:1.4}
.rd-gente i{width:12px;height:12px;margin-top:4px;border-radius:50%;background:var(--c)}
.rd-gente b,.rd-gente span{display:block}.rd-gente span{white-space:pre-line}.rd-gente .err{color:#dc2626;font-weight:600}.rd-gente .lav{color:#15915a;font-weight:600}
.rd-gente button{padding:6px 0;border:0;background:none;color:#e0135c;font:700 .86rem system-ui,sans-serif;cursor:pointer;text-decoration:underline;text-underline-offset:3px}
.rd-fondo{border-top:1px solid rgba(128,128,128,.3)}
.rd-arc-r{display:flex;gap:10px;justify-content:space-between;align-items:flex-start;padding:6px 0;border-top:1px solid rgba(128,128,128,.2);font-size:.82rem}
.rd-wrap :is(button,summary):focus-visible{outline:3px solid #e0135c;outline-offset:2px}
@media(max-width:1000px){.rd-gente{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:640px){.rd-gente{grid-template-columns:minmax(0,1fr)}}`;
  const STAFF = [['Inviato', '#0d9488', 'I vincitori e gli ordini d\'arrivo', 'weekend'], ['Analista', '#65a30d', 'Il numero della settimana', 'numero'], ['Programmazione', '#0ea5e9', 'Dove si corre', 'dove'],
    ['Grafico', '#ea580c', 'Immagini e permessi delle foto', null], ['Revisore', '#475569', 'Testi e controlli', null], ['Caporedattore', '#7c3aed', 'Porta le proposte a te', null]];
  const CATEGORIE = [['ELI', 'Elite e Under 23', '#2563eb'], ['JUN', 'Juniores', '#16a34a'], ['AL', 'Allievi', '#d97706'], ['ES2', 'Esordienti 2° anno', '#db2777'], ['ES1', 'Esordienti 1° anno', '#7c3aed']];
  const chiPrepara = tipo => STAFF.find(x => x[3] === (tipo === 'gara' ? 'weekend' : tipo))[0];
  const social = () => (window.ICSRedazioneSocial ? window.ICSRedazioneSocial.stato() : { proposte: null });
  const viva = p => ['da_approvare', 'approvata', 'in_pubblicazione'].includes(p.stato);
  const plur = (n, uno, piu) => `${n} ${n === 1 ? uno : piu}`;
  const eur = n => (Number(n) || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' $';
  const giornoBreve = iso => { try { return new Date(iso + 'T12:00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }); } catch (_) { return iso; } };
  const ETI_STATO = { da_approvare: 'da approvare', approvata: 'approvata, da pubblicare', in_pubblicazione: 'in pubblicazione', pubblicata: 'pubblicata', scartata: 'scartata' };
  const suoi = (tipo, p) => p.tipo === tipo || (tipo === 'weekend' && p.tipo === 'gara');      // l'Inviato segue anche gli ordini d'arrivo chiesti da te
  const ultima = (l, tipo) => (l || []).filter(p => suoi(tipo, p)).sort((a, b) => String(b.creato).localeCompare(String(a.creato)))[0];

  // che cosa fa ognuno adesso, solo da dati veri; attesa = ha una proposta che aspetta l'ok
  function agenti() {
    const s = social(), l = s.proposte, conta = x => (l || []).filter(p => p.stato === x).length, attende = conta('da_approvare');
    const bloccata = (l || []).find(p => viva(p) && (p.controlli || []).some(c => c.esito === 'blocca')), foto = s.permessi ? s.permessi.filter(a => a.permesso).length : 0;
    const diTipo = (tipo, niente) => { const p = ultima(l, tipo); return { testo: p ? `${p.titolo}: ${ETI_STATO[p.stato]}` : niente, attesa: !!p && p.stato === 'da_approvare' }; };
    const ora = {
      Inviato: diTipo('weekend', 'Aspetta i risultati del prossimo weekend'), Analista: diTipo('numero', 'Nessun numero da proporre'), Programmazione: diTipo('dove', 'Nessuna gara nei prossimi giorni'),
      Grafico: { testo: foto ? `Può usare le foto di ${plur(foto, 'autore', 'autori')}` : 'Grafiche senza foto: nessun permesso per Instagram' },
      Revisore: bloccata ? { stato: 'errore', testo: `Da correggere: ${bloccata.titolo}` } : { testo: 'Numeri, nomi, fonti e minorenni a posto' + (s.ai && s.ai.speso != null ? ` · testi AI: ${eur(s.ai.speso)} su ${eur(s.ai.limite)}` : '') },
      Caporedattore: { attesa: attende > 0, testo: attende ? `${plur(attende, 'proposta aspetta', 'proposte aspettano')} il tuo ok` : conta('approvata') ? `${plur(conta('approvata'), 'proposta approvata', 'proposte approvate')}, da pubblicare` : 'Nessuna proposta da approvare' }
    };
    if (!l) Object.keys(ora).forEach(k => { ora[k] = { testo: 'Legge i dati del sito' }; });
    if (s.chi && ora[s.chi]) { if (s.lavoro) ora[s.chi] = { stato: 'lavora', testo: s.lavoro }; else if (s.err) ora[s.chi] = { stato: 'errore', testo: s.err }; }   // chi sta facendo l'azione appena chiesta
    const w = (ultima((l || []).filter(p => p.tipo === 'weekend' && !p.richiesta), 'weekend') || {}).dati, prossime = s.prossime || {};
    return [...STAFF.map(([nome, col, ruolo]) => ({ nome, col, ruolo, stato: 'riposa', ...ora[nome] })), ...CATEGORIE.map(([cod, nome, col]) => {
      const v = w ? w.vincitori.filter(x => x.cod.startsWith(cod + '_')) : [], g = prossime[cod];
      const due = [v.find(x => x.cod.endsWith('_M')), v.find(x => x.cod.endsWith('_F'))].filter(Boolean);      // un uomo e una donna, se ci sono
      const vinto = v.length ? `${v.length === 1 ? 'Ha vinto' : 'Hanno vinto'} ${due.map(x => `${x.nome} (${x.luogo})`).join(', ')}${v.length > due.length ? ` e altri ${v.length - due.length}` : ''}` : w ? `Nessun vincitore nel weekend del ${giornoBreve(w.al)}` : 'Nessun weekend da raccontare';
      return { nome, col, ruolo: 'Uomini e donne', categoria: true, stato: 'riposa', testo: !l ? 'Legge i dati del sito' : `${vinto}\n${g ? `${g.n === 1 ? 'Prossima gara' : `${g.n} gare in 14 giorni, la prima`} il ${giornoBreve(g.data)}` : 'Nessuna gara nei prossimi 14 giorni'}` };
    })];
  }
  // la proposta di cui si occupa una persona
  function propostaDi(nome) {
    const l = (social().proposte || []).filter(viva), x = STAFF.find(y => y[0] === nome), cat = CATEGORIE.find(y => y[1] === nome);
    const p = cat ? l.find(y => y.tipo === 'weekend' && !y.richiesta && y.dati.vincitori.some(v => v.cod.startsWith(cat[0] + '_'))) : !x ? null : x[3] ? l.find(y => suoi(x[3], y) && y.stato === 'da_approvare') || l.find(y => suoi(x[3], y)) : nome === 'Grafico' ? null : l.find(y => y.stato === 'da_approvare') || l[0];
    return p ? { id: p.id, titolo: p.titolo } : null;
  }
  function apriProposta(id) { if (!window.ICSRedazioneSocial) return; window.ICSRedazioneSocial.apri(id); const b = document.querySelector('.rd-social'); if (b) b.scrollIntoView({ block: 'start' }); }
  // i fatti nuovi dall'ultima volta, da mettere in scena: [chi, con chi, frase, risposta]
  function novita() {
    const l = social().proposte, prima = st.prima, out = []; if (!l) return out;
    st.prima = new Map(l.map(p => [p.id, p.stato])); if (!prima) return out;
    for (const p of l) {
      const era = prima.get(p.id), chi = chiPrepara(p.tipo); if (era === p.stato) continue;
      if (era === undefined && p.richiesta) continue;                      // ci pensa il giro del Caporedattore
      if (era === undefined) out.push([chi, 'Caporedattore', `Nuova proposta: ${p.titolo}`, 'La facciamo vedere prima di pubblicare.']);
      else if (p.stato === 'approvata') out.push(['Revisore', 'Caporedattore', `Controlli superati: ${p.titolo}`, 'Approvata: si può pubblicare.']);
      else if (p.stato === 'pubblicata') out.push(['Caporedattore', chi, `Uscito su Instagram: ${p.titolo}`, 'Ottimo lavoro!']);
      else if (p.stato === 'scartata') out.push(['Caporedattore', chi, `Questa non esce: ${p.titolo}`, 'Va bene, la metto da parte.']);
      else if (p.stato === 'da_approvare' && era === 'approvata') out.push(['Revisore', 'Caporedattore', `Da approvare di nuovo: ${p.titolo}`, 'Aspetto il nuovo ok.']);
    }
    return out;
  }
  function aggiornaUfficio() {
    const el = document.querySelector('.rd-gente-box'); if (!el) return;
    const ag = agenti(), riga = a => { const p = propostaDi(a.nome), cls = a.stato === 'errore' ? 'err' : a.stato === 'lavora' ? 'lav' : ''; return `<li><i style="--c:${a.col}" aria-hidden="true"></i><div><b>${esc(a.nome)}</b><span class="${cls}">${esc(a.testo)}</span>${p && !a.categoria && a.nome !== 'Revisore' ? `<button type="button" data-prop="${esc(p.id)}">Vedi la proposta</button>` : ''}</div></li>`; };
    const h = `<ul class="rd-gente">${ag.filter(a => !a.categoria).map(riga).join('')}</ul><h4>Categorie, uomini e donne insieme</h4><ul class="rd-gente">${ag.filter(a => a.categoria).map(riga).join('')}</ul>`;
    if (el.dataset.h !== h) { el.dataset.h = h; el.innerHTML = h; }
    const nuove = novita(), inst = st.p3 && st.p3.inst; if (inst) { inst.aggiorna(); nuove.forEach(e => inst.evento(e)); }
  }

  /* ---------- le richieste al Caporedattore ---------- */
  const ESEMPI = ['Le donne dell\'ultimo weekend', 'I vincitori Juniores', 'Dove si corre il prossimo weekend'];
  const ch = { testo: '', occupato: false, risposta: null };
  // da chi passa il Caporedattore: solo chi serve davvero per quel post, con numeri presi dai dati
  function giroPer(p) {
    const d = p.dati, tappe = [], cod = [...new Set(((p.richiesta && p.richiesta.cats) || (d.cod ? [d.cod] : [])).map(c => c.replace(/_[MF]$/, '')))], err = (p.controlli || []).find(c => c.esito === 'blocca');
    const ha = { weekend: () => `Ho ${plur(d.totale, 'vincitore', 'vincitori')}`, gara: () => `Ho gli arrivi di ${plur(d.categorie.length, 'categoria', 'categorie')}`, numero: () => `Ha ${plur(d.numero, 'vittoria', 'vittorie')} in stagione`, dove: () => `In calendario c${d.totale === 1 ? '\'è una gara' : `i sono ${d.totale} gare`}` };
    tappe.push([chiPrepara(p.tipo), `Serve un post: ${p.titolo}`, ha[p.tipo]()]);
    if (cod.length <= 2) for (const c of CATEGORIE.filter(x => cod.includes(x[0]))) { const n = (d.vincitori || d.arrivi || []).filter(x => x.cod.startsWith(c[0] + '_')).length; tappe.push([c[1], 'Mi servono i tuoi dati', p.tipo === 'dove' ? 'Le gare sono quelle in calendario' : p.tipo === 'numero' ? `Ecco le gare vinte da ${d.nome}` : `Ecco ${plur(n, 'nome', 'nomi')}`]); }
    tappe.push(['Grafico', 'Mi prepari le immagini?', 'Fatto, senza foto'], ['Revisore', 'Controlli numeri, nomi e fonti?', err ? `Da correggere: ${err.testo}` : 'Tutto a posto']);
    return tappe;
  }
  function disegnaRisposta() {
    const b = document.querySelector('.rd-chiedi'); if (!b) return; const r = ch.risposta, el = b.querySelector('.rd-risposta');
    b.querySelectorAll('button').forEach(x => { x.disabled = ch.occupato; }); b.querySelector('form button').textContent = ch.occupato ? 'Cerco…' : 'Chiedi';
    b.querySelector('.rd-esempi').hidden = !!r;
    el.innerHTML = !r ? '' : `<p>${esc(r.messaggio)}</p>${r.id ? `<div class="rd-scelte"><button type="button" data-prop="${esc(r.id)}">Vedi la proposta</button></div>` : (r.scelte || []).length ? `<div class="rd-scelte">${r.scelte.map((s, i) => `<button type="button" data-scelta="${i}">${esc(s.testo)}</button>`).join('')}</div>` : ''}`;
  }
  async function chiedi(corpo) {
    if (ch.occupato) return; if (!window.ICSRedazioneSocial) { ch.risposta = { messaggio: 'Un momento: la redazione si sta ancora aprendo.' }; return disegnaRisposta(); }
    ch.occupato = true; ch.risposta = null; disegnaRisposta(); const r = await window.ICSRedazioneSocial.chiedi(corpo); ch.occupato = false;
    const p = r.id && (social().proposte || []).find(x => x.id === r.id);
    if (p) {
      ch.testo = ''; const i = document.querySelector('#rd-richiesta'); if (i) i.value = '';
      ch.risposta = { id: p.id, messaggio: r.nuova ? `Pronto: «${p.titolo}». Lo trovi qui sotto, da approvare.` : `«${p.titolo}» c'è già: ${ETI_STATO[p.stato]}.` };
      if (r.nuova && st.p3 && st.p3.inst) st.p3.inst.giro('Caporedattore', giroPer(p), 'Pronto: aspetta il tuo ok');
    } else ch.risposta = { messaggio: r.messaggio || 'Richiesta non riuscita', scelte: r.scelte };
    disegnaRisposta();
  }
  const chiediHtml = () => `<div class="rd-chiedi"><label for="rd-richiesta">Chiedi un post al Caporedattore</label>
      <form><input id="rd-richiesta" type="text" maxlength="200" autocomplete="off" enterkeyhint="send" placeholder="Una gara, un atleta, una categoria o una regione" value="${esc(ch.testo)}"><button type="submit">Chiedi</button></form>
      <div class="rd-scelte rd-esempi">${ESEMPI.map(t => `<button type="button" data-esempio="${esc(t)}">${esc(t)}</button>`).join('')}</div><div class="rd-risposta" role="status"></div></div>`;
  function vaiAChiedi() { const i = document.querySelector('#rd-richiesta'); if (i) { i.scrollIntoView({ block: 'center' }); i.focus(); } }

  /* ---------- la stanza 3D (palazzo.js) ---------- */
  const webgl3d = () => { try { const c = document.createElement('canvas'); return !!(window.WebGLRenderingContext && (c.getContext('webgl') || c.getContext('experimental-webgl'))); } catch (_) { return false; } };
  const carichi = {};
  function caricaPezzo(file) {                                          // si scarica solo quando un admin apre la Redazione
    if (!carichi[file]) carichi[file] = new Promise(res => {
      const me = document.querySelector('script[src*="redazione.js"]'), base = me ? me.src.replace(/redazione\.js.*$/, '') : '/', sc = document.createElement('script');
      sc.src = base + file; sc.onload = () => res(true); sc.onerror = () => { delete carichi[file]; res(false); }; document.head.appendChild(sc);
    });
    return carichi[file];
  }
  function montaSocial() {
    caricaPezzo('redazione-social.js?v=4').then(ok => { if (ok) window.ICSRedazioneSocial.monta(); else { const b = document.querySelector('.rd-social'); if (b) b.textContent = 'Proposte per Instagram non caricate: ricarica la pagina.'; } });
  }
  const nascosta = () => { try { return localStorage.getItem('rd-stanza') === 'no'; } catch (_) { return false; } };
  function mostraStanza(si) { try { localStorage.setItem('rd-stanza', si ? 'si' : 'no'); } catch (_) { /* senza memoria locale */ } montaStanza(); }
  const spegni = () => { if (st.p3 && st.p3.inst) st.p3.inst.distruggi(); st.p3 = null; };
  const ponte3d = { leggi: () => ({ agenti: agenti(), daApprovare: (social().proposte || []).filter(p => p.stato === 'da_approvare').length }), propostaDi, apri: apriProposta, chiedi: vaiAChiedi, nascondi: () => mostraStanza(false) };
  function montaStanza() {
    const host = document.querySelector('.rd-ufficio'); if (!host) return;
    spegni(); const puo = webgl3d(), si = puo && !nascosta(), aperto = host.querySelector('.rd-chi') ? host.querySelector('.rd-chi').open : !si || window.innerWidth > 760;
    host.innerHTML = `<div class="rd-uff-head"><p>Tocca una persona per vedere che cosa sta preparando</p>${puo ? `<button type="button" data-stanza="${si ? 'no' : 'si'}">${si ? 'Nascondi la stanza' : 'Mostra la stanza'}</button>` : ''}</div>
      ${si ? '<div class="rd-stanza"><small class="rd-muted">Apro la redazione…</small></div>' : ''}
      ${chiediHtml()}
      <details class="rd-chi" ${aperto ? 'open' : ''}><summary>Chi fa cosa adesso</summary><div class="rd-gente-box"></div></details>`;
    if (!si) host.querySelector('.rd-uff-head p').textContent = '';
    host.onclick = ev => { const b = ev.target.closest('[data-stanza]'), p = ev.target.closest('[data-prop]'); const s = ev.target.closest('[data-scelta]'), e = ev.target.closest('[data-esempio]');
      if (b) mostraStanza(b.dataset.stanza === 'si'); else if (p) apriProposta(p.dataset.prop); else if (s) { const x = ch.risposta.scelte[Number(s.dataset.scelta)]; chiedi({ testo: [ch.testo, x.testo].filter(Boolean).join(': '), richiesta: x.richiesta }); } else if (e) chiedi({ testo: e.dataset.esempio }); };
    host.querySelector('.rd-chiedi form').onsubmit = ev => { ev.preventDefault(); if (ch.testo.trim()) chiedi({ testo: ch.testo.trim() }); else vaiAChiedi(); };
    host.querySelector('#rd-richiesta').oninput = ev => { ch.testo = ev.target.value; }; disegnaRisposta();
    aggiornaUfficio(); if (!si) return;
    const slot = host.querySelector('.rd-stanza'), el = document.createElement('div'), p3 = st.p3 = { inst: null };
    caricaPezzo('palazzo.js?v=12').then(ok => (ok && window.PalazzoRedazione ? window.PalazzoRedazione.carica() : false)).then(ok => {
      if (st.p3 !== p3 || !slot.isConnected) return;
      slot.replaceChildren(el); try { p3.inst = ok ? window.PalazzoRedazione.monta(el, ponte3d) : null; } catch (e) { console.warn('redazione 3D', e); }
      if (!p3.inst) { slot.innerHTML = '<small class="rd-muted">La stanza 3D non si è aperta: sotto trovi comunque chi fa cosa.</small>'; return; }
      aggiornaUfficio();
    });
  }

  /* ---------- dati della vecchia redazione: prima si scarica la copia, poi si possono eliminare ---------- */
  async function caricaVecchi() { try { st.vecchi = await api('/vecchi-dati'); } catch (e) { st.vecchi = null; } }
  function vecchiPanel() {
    const v = st.vecchi; if (!v || !v.presenti) return '';
    return `<div class="hx-panel"><h3>Dati della vecchia redazione</h3><p class="rd-muted">Restano salvati ${plur(v.bozze, 'articolo mai pubblicato', 'articoli mai pubblicati')} con spunti, notizie e ordini. Scarica prima la copia, poi puoi eliminarli per sempre.</p>
      <div class="rd-btns"><button type="button" class="admin-edit-btn" id="rd-copia">Scarica la copia</button><button type="button" class="admin-edit-btn" id="rd-elimina" ${st.copiata ? '' : 'disabled'}>Elimina per sempre</button></div></div>`;
  }
  function legaVecchi() {
    const box = document.querySelector('.rd-vecchi'); if (!box) return; const c = box.querySelector('#rd-copia'), e = box.querySelector('#rd-elimina');
    const ridisegna = () => { box.innerHTML = vecchiPanel(); legaVecchi(); };
    if (c) c.onclick = async () => {
      c.disabled = true;
      try {
        const r = await api('/vecchi-dati?completo=1'), a = document.createElement('a'), u = URL.createObjectURL(new Blob([JSON.stringify(r.righe, null, 1)], { type: 'application/json' }));
        a.href = u; a.download = 'vecchia-redazione.json'; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10000); st.copiata = true;
      } catch (x) { toast(x.message || 'Errore', 'error'); }
      ridisegna();
    };
    if (e) e.onclick = async () => {
      if (!confirm('Eliminare per sempre i dati della vecchia redazione?\n\nSpariscono gli articoli mai pubblicati, gli spunti, le notizie e gli ordini. Resta solo la copia che hai scaricato.')) return;
      e.disabled = true; try { await api('/vecchi-dati', { method: 'DELETE', body: { conferma: 'ELIMINA' } }); toast('Dati della vecchia redazione eliminati'); } catch (x) { toast(x.message || 'Errore', 'error'); }
      await caricaVecchi(); ridisegna();
    };
  }

  function paint() {
    setPage(`<div class="hx-wrap rd-wrap">
      <div class="rs-head"><h1>Redazione social</h1><span class="rs-cnt">esce solo ciò che approvi</span></div>
      <div class="rd-ufficio"></div>
      <div class="rd-social"></div>
      <details class="rd-fondo"><summary>Archivista Squadre</summary><div class="rd-archivio">${archivioPanel()}</div></details>
      <details class="rd-fondo"><summary>Costi e impostazioni AI</summary><div class="rd-costiwrap">${costiPanel()}</div></details>
      <div class="rd-vecchi">${vecchiPanel()}</div></div>`);
    lega(); montaStanza(); montaSocial();
  }
  function lega() {
    const w = document.querySelector('.rd-wrap'); if (!w) return;
    try { legaArcSq(); } catch (_) { /* il pannello dell'Archivio non deve fermare la pagina */ }
    legaVecchi();
    const cs = w.querySelector('#cs-salva'); if (cs) cs.onclick = async () => {
      try {
        await api('/config', { method: 'PUT', body: { ai_attiva: w.querySelector('#cs-ai').checked, limite_mensile_usd: Number(w.querySelector('#cs-lim').value) } });
        await caricaCosti(); w.querySelector('.rd-costiwrap').innerHTML = costiPanel(); lega(); toast('Impostazioni AI salvate');
      } catch (e) { toast(e.message || 'Errore', 'error'); }
    };
  }
  async function render() {
    if (!globalData) { setPage('<div class="loading-bar"></div>'); return; }
    const u = authUser();
    if (!u || u.role !== 'admin') { setPage('<div class="hx-wrap"><div class="hx-none">Area riservata agli amministratori.</div></div>'); return; }
    setPageMeta('Redazione social (riservata)', 'Area riservata.');
    if (st.apro || (document.querySelector('.rd-wrap') && Date.now() - st.aperta < 60000)) return;      // l'app ridisegna la pagina quando arrivano altri dati: la stanza non va rimontata
    st.apro = true; spegni(); st.prima = null;
    await Promise.all([caricaCosti(), caricaArcSq(), caricaVecchi()]);
    st.apro = false; if (!/^\/redazione/.test(location.pathname)) return; st.aperta = Date.now();
    if (window.ICSRedazioneSocial) window.ICSRedazioneSocial.azzera();
    if (!document.getElementById('rd-uff-css')) { const s = document.createElement('style'); s.id = 'rd-uff-css'; s.textContent = UFF_CSS; document.head.appendChild(s); }
    paint();
  }
  document.addEventListener('rd-social', () => { aggiornaUfficio(); });
  window.renderRedazione = render;
})();
