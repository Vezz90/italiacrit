/* ============================================================
   ICS — Redazione social (privata, solo amministratori)
   In alto le proposte per Instagram (redazione-social.js), sotto l'ufficio da guardare (stanza 2D qui, palazzo 3D in palazzo.js),
   poi l'Archivio e i costi dell'AI. Nulla esce senza approvazione. Server: server/redazione.js e server/redazione-social.js
   L'ufficio mostra solo fatti veri: proposte, vincitori dell'ultimo weekend, prossime gare, spesa, code dell'Archivio.
   ============================================================ */
'use strict';

(function () {
  const st = { costi: null, arcSq: null, archivio: null, classifiche: null, vecchi: null, prima: null };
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

  /* ---------- L'ufficio ---------- */
  const UFF_CSS = `
.rd-ufficio{margin:0 0 16px}
.rd-arc-r{display:flex;gap:10px;justify-content:space-between;align-items:flex-start;padding:6px 0;border-top:1px solid rgba(128,128,128,.2);font-size:.82rem}
.rd-uff-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin:0 0 8px}
.rd-uff-head h3{margin:0;font-size:1rem}
.rd-uff-head small{opacity:.7}
.st-tabs{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 8px}
.st-tab{border:1px solid rgba(128,128,128,.35);background:rgba(128,128,128,.08);border-radius:99px;padding:4px 12px;font:600 .8rem system-ui,sans-serif;cursor:pointer;color:inherit}
.st-tab.on{background:#4f46e5;border-color:#4f46e5;color:#fff}
.st-tab small{opacity:.8;font-weight:500}
.st-modo{margin-left:auto;display:flex;gap:6px}
.p3-slot{margin:0 0 10px}
.p3-attesa{display:block;padding:20px;text-align:center}
.st-scroll{overflow-x:auto;border-radius:16px}
.st-room{position:relative;container-type:inline-size;width:min(100%,calc((100vh - 170px) * 1.78));min-width:720px;aspect-ratio:var(--ar,660/370);border-radius:16px;overflow:hidden;background:#e8ecf1;box-shadow:0 10px 30px rgba(15,23,42,.16),0 0 0 1px rgba(15,23,42,.06)}
.st-world{--u:calc(var(--tz,1) * 1cqw);position:absolute;top:0;left:var(--wl,0%);width:var(--ww,100%);aspect-ratio:660/370}
.st-cv{position:absolute;inset:0;width:100%;height:100%}
.st-ov{position:absolute;inset:0;pointer-events:none}
.st-ag{position:absolute;display:flex;flex-direction:column;align-items:center;gap:calc(var(--u) * .4);transform:translate(-50%,-100%);z-index:2}
.st-ag.parla{z-index:6}
.st-nome{display:flex;align-items:center;font:600 max(7px,calc(var(--u) * 1.12))/1.2 system-ui,-apple-system,sans-serif;padding:calc(var(--u) * .2) calc(var(--u) * .8) calc(var(--u) * .2) calc(var(--u) * .55);border-radius:99px;background:rgba(255,255,255,.93);color:#0f172a;white-space:nowrap;box-shadow:0 1px 4px rgba(15,23,42,.18)}
.st-nome::before{content:"";width:calc(var(--u) * .75);height:calc(var(--u) * .75);border-radius:50%;background:var(--c,#64748b);margin-right:calc(var(--u) * .5);flex:none}
.st-bub{position:relative;font:500 max(8px,calc(var(--u) * 1.35))/1.3 system-ui,-apple-system,sans-serif;max-width:calc(1cqw * 21 * min(var(--tz,1), 1.3));padding:calc(var(--u) * .7) calc(var(--u) * 1.1);margin-bottom:calc(var(--u) * .9);border-radius:calc(var(--u) * 1.3);background:#fff;color:#0f172a;text-align:left;overflow-wrap:anywhere;box-shadow:0 6px 18px rgba(15,23,42,.2),0 0 0 1px rgba(15,23,42,.06)}
.st-bub[hidden]{display:none}
.st-bub::after{content:"";position:absolute;left:50%;bottom:-calc(var(--u) * .5);width:calc(var(--u) * 1);height:calc(var(--u) * 1);background:inherit;transform:translateX(-50%) rotate(45deg);border-radius:calc(var(--u) * .2);box-shadow:2px 2px 4px rgba(15,23,42,.08)}
.st-bub.lavoro{background:#f0fdf4;color:#14532d;box-shadow:0 6px 18px rgba(22,163,74,.2),0 0 0 1px rgba(22,163,74,.35)}
.st-bub.errore{background:#fef2f2;color:#7f1d1d;box-shadow:0 6px 18px rgba(220,38,38,.2),0 0 0 1px rgba(220,38,38,.4)}
.st-bub.chiac{background:rgba(255,255,255,.82);color:#475569;font-style:italic;box-shadow:0 4px 12px rgba(15,23,42,.12),0 0 0 1px rgba(100,116,139,.35)}
.st-lavagna{position:absolute;left:44.17%;top:2.16%;width:11.06%;height:3.24%;display:flex;align-items:center;justify-content:center;font:600 max(7px,calc(var(--u) * 1.05))/1.15 system-ui,-apple-system,sans-serif;color:#e2e8f0;white-space:nowrap;pointer-events:none;letter-spacing:.02em}
.st-zona{position:absolute;bottom:1.3%;transform:translateX(-50%);font:700 max(7px,calc(var(--u) * .95))/1 system-ui,-apple-system,sans-serif;letter-spacing:.08em;color:rgba(30,41,59,.55);white-space:nowrap;cursor:pointer}
.st-zona:hover{color:#4f46e5}
.st-elenco summary{cursor:pointer;margin:6px 0 2px;font-weight:600}
.st-sotto{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;margin-top:10px}
.st-elenco,.st-log{font-size:.8rem;border:1px solid rgba(128,128,128,.28);border-radius:10px;background:rgba(128,128,128,.07);padding:8px 10px}
.st-elenco>div{display:flex;gap:7px;align-items:baseline;padding:2px 0}
.st-pt{width:9px;height:9px;border-radius:50%;flex:none;background:#9ca3af}
.st-pt.lavora{background:#16a34a;animation:st-pulsa 1s infinite alternate}
.st-pt.errore{background:#dc2626}
@keyframes st-pulsa{to{opacity:.35}}
.st-log ol{margin:4px 0 0;padding:0;list-style:none;max-height:190px;overflow:auto}
.st-log li{padding:3px 0;border-top:1px solid rgba(128,128,128,.18)}
.st-log time{opacity:.6;margin-right:6px}
@media (prefers-reduced-motion:reduce){.st-pt.lavora{animation:none}}`;

  /* ---------- Gli addetti: la direzione (7) e un reparto per categoria e sesso (40: responsabile, atleti, team, calendario) ---------- */
  const CATEGORIE = [['ELI', 'Elite/U23'], ['JUN', 'Juniores'], ['AL', 'Allievi'], ['ES2', 'Esord. 2°'], ['ES1', 'Esord. 1°']];
  const STAFF = [
    ['Caporedattore', 0, 8, { camicia: '#7c3aed', capelli: '#4b5563', pelle: '#f1c9a5', stile: 'corto', extra: 'cravatta' }, 'Tiene le proposte pronte per te'],
    ['Revisore', 0, 9, { camicia: '#475569', capelli: '#9ca3af', pelle: '#e0ac82', stile: 'corto', extra: 'cravatta' }, 'Controlla numeri, nomi, fonti e minorenni'],
    ['Autore testi', 1, 8, { camicia: '#16a34a', capelli: '#78350f', pelle: '#e8b98e', stile: 'corto' }, 'Testi dei post'],
    ['Programmazione', 1, 9, { camicia: '#0ea5e9', capelli: '#1f2937', pelle: '#f1c9a5', stile: 'lungo', extra: 'occhiali' }, 'Le storie «Dove si corre»'],
    ['Analista', 2, 8, { camicia: '#65a30d', capelli: '#422006', pelle: '#d8a06f', stile: 'riccio', extra: 'occhiali' }, 'Il numero della settimana'],
    ['Inviato weekend', 2, 9, { camicia: '#0d9488', capelli: '#374151', pelle: '#c68642', stile: 'corto' }, 'I vincitori del weekend'],
    ['Cassiere', 3, 8, { camicia: '#d97706', capelli: '#7c2d12', pelle: '#e0ac82', stile: 'corto', extra: 'visiera' }, 'Costi e limite'],
    ['Grafico post', 3, 9, { camicia: '#ea580c', capelli: '#1f2937', pelle: '#d8a06f', stile: 'corto', extra: 'occhiali' }, 'Caroselli e post'],
    ['Grafico storie', 4, 8, { camicia: '#0891b2', capelli: '#422006', pelle: '#f1c9a5', stile: 'lungo', extra: 'occhiali' }, 'Immagini per le storie']
  ];
  const PELLI = ['#f1c9a5', '#e8b98e', '#8d5a3b', '#f5d0b0', '#c68642', '#d8a06f', '#e0ac82', '#a9714b'];
  const CAPELLI = ['#4b5563', '#78350f', '#111827', '#92400e', '#374151', '#1f2937', '#422006', '#7c2d12'];
  const CAMICIA_AT = { ELI: '#2563eb', JUN: '#16a34a', AL: '#d97706', ES2: '#db2777', ES1: '#7c3aed' };
  const CAMICIA_TM = { ELI: '#1e3a8a', JUN: '#14532d', AL: '#92400e', ES2: '#9d174d', ES1: '#5b21b6' };
  const ETI_RUOLO = { resp: 'Responsabile', atleti: 'Atleti', team: 'Team', cal: 'Calendario' };
  const REPARTI = (() => {
    const out = [];
    CATEGORIE.forEach(([c, nome], riga) => [['M', 0], ['F', 4]].forEach(([sx, c0]) => ['resp', 'atleti', 'team', 'cal'].forEach((ruolo, i) => {
      const n = out.length, pelle = PELLI[(n * 5 + 2) % PELLI.length];
      out.push({ nome: `${ETI_RUOLO[ruolo]} ${nome} ${sx}`, ruolo, cod: `${c}_${sx}`, riga, col: c0 + i,
        look: ruolo === 'resp'
          ? { camicia: '#334155', capelli: '#9ca3af', pelle, stile: sx === 'F' ? 'lungo' : 'corto', extra: 'occhiali' }
          : ruolo === 'cal'
            ? { camicia: '#0369a1', capelli: CAPELLI[(n * 3 + 1) % CAPELLI.length], pelle, stile: sx === 'F' ? 'lungo' : 'corto', extra: 'occhiali' }
            : { camicia: (ruolo === 'atleti' ? CAMICIA_AT : CAMICIA_TM)[c], capelli: CAPELLI[(n * 3 + 1) % CAPELLI.length], pelle,
              stile: sx === 'F' ? ['lungo', 'riccio'][n % 2] : ['corto', 'riccio', 'corto'][n % 3], extra: ruolo === 'team' ? 'cravatta' : (n % 3 === 0 ? 'occhiali' : '') } });
    })));
    return out;
  })();
  const nomeRep = (ruolo, cod) => { const r = REPARTI.find(x => x.ruolo === ruolo && x.cod === cod); return r ? r.nome : null; };
  const AG_TIPO = { weekend: 'Inviato weekend', numero: 'Analista', dove: 'Programmazione' };          // chi prepara ciascun tipo di proposta
  const grafico = p => (p.tipo === 'dove' ? 'Grafico storie' : 'Grafico post');
  const social = () => (window.ICSRedazioneSocial ? window.ICSRedazioneSocial.stato() : { proposte: null });
  const APERTE = ['da_approvare', 'approvata', 'in_pubblicazione'], viva = p => APERTE.includes(p.stato);
  const plur = (n, uno, piu) => `${n} ${n === 1 ? uno : piu}`;
  const giornoBreve = iso => { try { return new Date(iso + 'T12:00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }); } catch (_) { return iso; } };
  const ETI_STATO = { da_approvare: 'da approvare', approvata: 'approvata, da pubblicare', in_pubblicazione: 'in pubblicazione', pubblicata: 'pubblicata', scartata: 'scartata' };

  // stato di ogni addetto, calcolato solo da dati veri
  function agenti() {
    const s = social(), l = s.proposte, k = st.costi, cfg = k && k.config, riposa = testo => ({ stato: 'riposa', testo });
    const ultima = tipo => (l || []).filter(p => p.tipo === tipo).sort((a, b) => String(b.creato).localeCompare(String(a.creato)))[0];
    const diTipo = (tipo, niente) => { if (!l) return riposa('Proposte non ancora lette'); const p = ultima(tipo); return riposa(p ? `${p.titolo}: ${ETI_STATO[p.stato]}` : niente); };
    const conta = x => (l || []).filter(p => p.stato === x).length, bloccate = (l || []).filter(p => viva(p) && (p.controlli || []).some(c => c.esito === 'blocca'));
    const foto = s.permessi ? s.permessi.filter(a => a.permesso).length : null, carosello = ultima('weekend'), storia = ultima('dove');
    const stato = {
      'Caporedattore': riposa(!l ? 'Proposte non ancora lette' : conta('da_approvare') ? `${plur(conta('da_approvare'), 'proposta aspetta', 'proposte aspettano')} il tuo ok` : conta('approvata') ? `${plur(conta('approvata'), 'proposta approvata', 'proposte approvate')}, da pubblicare` : 'Nessuna proposta da approvare'),
      'Revisore': !l ? riposa('Proposte non ancora lette') : bloccate.length ? { stato: 'errore', testo: `Da correggere: ${bloccate[0].titolo}` } : riposa('Controlli a posto: numeri, nomi, fonti e minorenni'),
      'Autore testi': riposa(s.ai && s.ai.speso != null ? `Testi dell'AI questo mese: ${eur(s.ai.speso)} su ${eur(s.ai.limite)}` : 'Scrive un\'altra versione quando la chiedi'),
      'Programmazione': diTipo('dove', 'Nessuna gara in calendario nei prossimi giorni'),
      'Analista': diTipo('numero', 'Nessun numero da proporre'),
      'Inviato weekend': diTipo('weekend', 'Aspetta i risultati del prossimo weekend'),
      'Grafico post': riposa((carosello ? `${plur(carosello.dati.totale, 'vincitore', 'vincitori')} nel carosello` : 'Nessun carosello in lavorazione') + (foto == null ? '' : foto ? ` · foto: ${plur(foto, 'autore', 'autori')} con permesso` : ' · foto: nessun permesso per Instagram')),
      'Grafico storie': riposa(storia ? `Storia con ${plur(storia.dati.gare.length, 'gara', 'gare')}` : 'Nessuna storia in lavorazione'),
      'Cassiere': (() => {
        if (!k) return riposa('Costi non disponibili');
        const lim = Number(cfg.limite_mensile_usd) || 0, pct = lim > 0 ? Math.round(k.spesa_mese / lim * 100) : 100;
        return pct >= 100 ? { stato: 'errore', testo: `Limite raggiunto: ${eur(k.spesa_mese)} su ${eur(lim)}. AI ferma.` } : riposa(`${eur(k.spesa_mese)} su ${eur(lim)} (${pct}%)`);
      })()
    };
    if (s.chi && stato[s.chi]) { if (s.lavoro) stato[s.chi] = { stato: 'lavora', testo: s.lavoro }; else if (s.err) stato[s.chi] = { stato: 'errore', testo: s.err }; }   // chi sta facendo l'azione che hai appena chiesto
    const direzione = STAFF.map(([nome, , , , ruolo]) => ({ nome, ruolo, reparto: false, ...stato[nome] }));
    // i reparti: vincitori dell'ultimo weekend di gare e prossime gare della loro categoria
    const w = carosello && carosello.dati, prossime = s.prossime || {};
    const reparti = REPARTI.map(r => {
      const v = w ? w.vincitori.filter(x => x.cod === r.cod) : [], piccoli = /^(AL|ES)/.test(r.cod), g = prossime[r.cod];
      const nessuno = w ? `Nessun vincitore nel weekend del ${giornoBreve(w.al)}` : 'Nessun weekend di gare da raccontare';
      const testo = !l ? 'Dati non ancora letti'
        : r.ruolo === 'resp' ? (v.length ? `${plur(v.length, 'vincitore', 'vincitori')} nel weekend del ${giornoBreve(w.al)}` : nessuno)
          : r.ruolo === 'atleti' ? (v.length ? `Ha vinto ${v[0].nome} (${v[0].luogo})${v.length > 1 ? ` e ${v.length - 1 === 1 ? 'un altro' : `altri ${v.length - 1}`}` : ''}` : nessuno)
            : r.ruolo === 'team' ? (piccoli ? 'Per Allievi ed Esordienti la squadra non si mostra' : v.length ? ([...new Set(v.map(x => x.team).filter(Boolean))].slice(0, 2).join(', ') || 'Squadre non indicate nei risultati') : nessuno)
              : g ? `${plur(g.n, 'gara', 'gare')} in 14 giorni, la prima il ${giornoBreve(g.data)}: ${g.nome}` : 'Nessuna gara nei prossimi 14 giorni';
      return { nome: r.nome, ruolo: ETI_RUOLO[r.ruolo], reparto: true, stato: 'riposa', testo };
    });
    const ar = st.archivio, n = v => (v == null ? 'non disponibile' : Number(v).toLocaleString('it-IT'));
    const archivio = [['Archivista Squadre', 'squadre', 'collegamenti tra squadre da verificare'], ['Archivista Corse', 'corse', 'coppie di corse dell’albo da abbinare'], ['Archivista Omonimi', 'omonimi', 'profili con schede doppie']]
      .map(([nome, q, cosa]) => ({ nome, ruolo: 'Archivio', reparto: false, ...riposa(ar ? `In coda: ${n(ar[q])} ${cosa}` : 'Code non ancora lette') }));
    return [...direzione, ...reparti, ...archivio];
  }
  // la proposta di cui si occupa un addetto (per il pulsante nella sua scheda)
  function propostaDi(nome) {
    const l = (social().proposte || []).filter(viva), di = (...t) => l.find(p => t.includes(p.tipo));
    const p = nome === 'Programmazione' || nome === 'Grafico storie' ? di('dove') : nome === 'Analista' ? di('numero') : nome === 'Inviato weekend' || nome === 'Grafico post' || REPARTI.some(r => r.nome === nome && r.ruolo !== 'cal') ? di('weekend')
      : nome === 'Caporedattore' || nome === 'Revisore' || nome === 'Autore testi' ? l.find(x => x.stato === 'da_approvare') || l[0] : null;
    return p ? { id: p.id, titolo: p.titolo } : null;
  }
  function apriProposta(id) { if (!window.ICSRedazioneSocial) return; window.ICSRedazioneSocial.apri(id); const b = document.querySelector('.rd-social'); if (b) b.scrollIntoView({ block: 'start' }); }
  // i fatti nuovi dall'ultima volta: [chi, con chi, frase, risposta]. La stessa lista muove la stanza 2D e il palazzo 3D.
  function novita() {
    const l = social().proposte, k = st.costi, out = []; if (!l) return out;
    const ora = { p: new Map(l.map(p => [p.id, p.stato])), spesa: k ? k.spesa_mese : null }, prima = st.prima; st.prima = ora;
    if (!prima) return out;
    for (const p of l) {
      const era = prima.p.get(p.id); if (era === p.stato) continue;
      if (era === undefined) out.push([AG_TIPO[p.tipo], 'Caporedattore', `Nuova proposta: ${p.titolo}`, 'La guardiamo insieme prima di pubblicare.']);
      else if (p.stato === 'approvata') out.push(['Revisore', 'Caporedattore', `Controlli superati: ${p.titolo}`, 'Approvata: si può pubblicare.']);
      else if (p.stato === 'pubblicata') out.push(['Caporedattore', grafico(p), `Uscito su Instagram: ${p.titolo}`, 'Ottimo lavoro!']);
      else if (p.stato === 'scartata') out.push(['Caporedattore', AG_TIPO[p.tipo], `Questa non esce: ${p.titolo}`, 'Va bene, la metto da parte.']);
      else if (p.stato === 'da_approvare' && era === 'approvata') out.push(['Revisore', 'Caporedattore', `Da approvare di nuovo: ${p.titolo}`, 'Aspetto il nuovo ok.']);
    }
    if (prima.spesa != null && ora.spesa > prima.spesa) out.push(['Cassiere', 'Caporedattore', `Spesa registrata: ${eur(ora.spesa - prima.spesa)}`, `Siamo a ${eur(ora.spesa)} su ${eur(k.config.limite_mensile_usd)}.`]);
    return out;
  }
  async function caricaArchivio() { try { st.archivio = await api('/archivio/stato'); } catch (e) { st.archivio = null; } }

  const SW = 660, SH = 370, SCALA = 3;
  const COL_X = [38, 102, 166, 230, 294, 358, 422, 486, 550, 614], ROW_Y = [92, 148, 204, 260, 316], LANE = ROW_Y.map(y => y + 30);
  const sullaCorsia = y => LANE.some(l => Math.abs(l - y) < 0.7);
  const laneVicina = y => LANE.reduce((m, v) => (Math.abs(v - y) < Math.abs(m - y) ? v : m), LANE[0]);
  const ORDINE = [...STAFF.map(([nome, riga, col, look]) => ({ nome, riga, col, look })), ...REPARTI];
  const SPOTS = [
    { id: 'caffe', x: COL_X[9] - 24, y: LANE[3], frasi: ['Un caffè e si riparte.', 'Il terzo caffè della mattina.'] },
    { id: 'acqua', x: COL_X[8] - 24, y: LANE[4], frasi: ['Una pausa e torno.', 'Acqua fresca, idee fresche.'] },
    { id: 'lavagna', x: COL_X[4] + 24, y: 82, frasi: ['Controllo i totali sullo schermo.', 'Segno le gare da seguire.'] }
  ];
  const CHIACCHIERE = [
    ['Hai visto che volata, domenica?', 'Eh, in rettilineo non lo riprendevi più.'],
    ['Quanti chilometri avrà fatto oggi il gruppo?', 'Abbastanza da meritarsi una birra.'],
    ['Dicono vento contrario in Toscana.', 'Allora oggi fughe vietate!'],
    ['Pausa pranzo?', 'Prima finiamo il carosello.'],
    ['Pronostico per il campionato italiano?', 'Mai fare pronostici, lo dice il Capo.'],
    ['Io salgo in bici solo in discesa.', 'Si vede dalle tue storie sulle salite.']
  ];
  const stanza = { ag: null, gen: 0, coda: [], log: [], ora: null, oraTs: 0, rm: false, canvas: null, ctx: null, bg: null, repAperti: false, vista: 'tutto' };
  const FMT_ORA = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hour12: false });
  const rnd = n => Math.floor(Math.random() * n);
  const eur = n => (Number(n) || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' $';
  const hhmm = ts => { try { return new Date(ts).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }); } catch (_) { return ''; } };
  const trova = nome => stanza.ag.find(a => a.nome === nome);
  const durata = t => Math.min(7000, 1900 + String(t || '').length * 55);

  function inizStanza() {
    if (stanza.ag) return;
    const now = performance.now();
    stanza.ag = ORDINE.map(({ nome, riga, col, look }) => {
      const cx = COL_X[col], D = ROW_Y[riga], sx = cx - 5, sy = D + 3;
      return { nome, riga, col, look, cx, D, sx, sy, x: sx, y: sy, dir: 1, stato: 'seduto', path: [], parla: null, parlaChiac: false, fase: 'riposa', lavoro: '', scena: null, giro: null, prossimo: now + 4000 + rnd(14000), el: null, bub: null, _k: '' };
    });
  }

  // ---- movimento: si cammina solo nelle corsie sotto ogni fila e nei corridoi verticali tra le scrivanie
  function vai(a, tx, ty) {
    const p = [];
    let x = a.x, y = a.y;
    if (Math.abs(a.x - a.sx) < 1 && Math.abs(a.y - a.sy) < 1) { p.push([a.cx - 20, a.sy], [a.cx - 20, LANE[a.riga]]); x = a.cx - 20; y = LANE[a.riga]; }
    else if (!sullaCorsia(y)) { const l = laneVicina(y); p.push([x, l]); y = l; }
    if (Math.abs(x - tx) > 0.5) p.push([tx, y]);
    if (Math.abs(y - ty) > 0.5) p.push([tx, ty]);
    a.path = p;
    if (stanza.rm) { a.path = []; a.x = tx; a.y = ty; }
  }
  function tornaAlPosto(a) {
    const p = []; let y = a.y;
    if (!sullaCorsia(y)) { y = laneVicina(y); p.push([a.x, y]); }
    p.push([a.cx - 20, y], [a.cx - 20, a.sy], [a.sx, a.sy]);
    a.path = p;
    if (stanza.rm) { a.path = []; a.x = a.sx; a.y = a.sy; }
  }
  function muovi(a, dt) {
    if (a.path.length) {
      const [tx, ty] = a.path[0], dx = tx - a.x, dy = ty - a.y, d = Math.hypot(dx, dy), passo = 36 * dt;
      if (d <= passo) { a.x = tx; a.y = ty; a.path.shift(); } else { a.x += dx / d * passo; a.y += dy / d * passo; }
      if (Math.abs(dx) > 0.5) a.dir = dx > 0 ? 1 : -1;
    }
    const alPosto = Math.abs(a.x - a.sx) < 0.6 && Math.abs(a.y - a.sy) < 0.6;
    a.stato = a.path.length ? 'cammina' : (alPosto ? 'seduto' : 'fermo');
  }

  // ---- conversazioni
  function scena(da, a, t1, t2, opz) {
    inizStanza();
    const chiac = !!(opz && opz.chiac);
    if (!da || !a || stanza.coda.some(x => x.da === da && x.a === a && x.t1 === t1)) return;
    stanza.coda.push({ da, a, t1, t2: t2 || '', chiac, fase: 'attesa', fino: 0, scad: 0 });
    if (stanza.coda.length > 16) {                                             // si scartano solo scene non ancora iniziate (mai quelle in corso: gli agenti resterebbero bloccati)
      let i = stanza.coda.findIndex(x => x.chiac && x.fase === 'attesa'); if (i < 0) i = stanza.coda.findIndex(x => x.fase === 'attesa');
      if (i >= 0) stanza.coda.splice(i, 1);
    }
    if (!chiac) { stanza.log.unshift({ ts: Date.now(), da, a, t1, t2: t2 || '' }); stanza.log.length = Math.min(stanza.log.length, 40); }
  }
  function rilascia(sc, A, B) { if (A) { A.parla = null; A.scena = null; } if (B) { B.parla = null; B.scena = null; } sc.fase = 'fine'; }
  function giraScene(now) {
    const urgenti = stanza.coda.some(x => !x.chiac && x.fase === 'attesa');
    for (const sc of stanza.coda) {
      if (sc.fase !== 'attesa' || (sc.chiac && urgenti)) continue;
      const A = trova(sc.da), B = trova(sc.a);
      if (!A || !B) { sc.fase = 'fine'; continue; }
      if (A.scena || B.scena || A.giro || B.giro) continue;
      sc.fase = 'vai'; sc.scad = now + 90000; A.scena = B.scena = sc;
      vai(A, B.col === 9 ? B.cx - 24 : B.cx + 24, LANE[B.riga]);
    }
    for (const sc of stanza.coda) {
      if (sc.fase === 'attesa' || sc.fase === 'fine') continue;
      const A = trova(sc.da), B = trova(sc.a);
      if (now > sc.scad) { rilascia(sc, A, B); tornaAlPosto(A); continue; }              // sicurezza: nessuna scena resta bloccata
      if (sc.fase === 'vai' && !A.path.length) { sc.fase = 'p1'; sc.fino = now + durata(sc.t1); A.parla = sc.t1; A.parlaChiac = sc.chiac; A.dir = B.sx > A.x ? 1 : -1; }
      else if (sc.fase === 'p1' && now >= sc.fino) {
        A.parla = null;
        if (sc.t2) { sc.fase = 'p2'; sc.fino = now + durata(sc.t2); B.parla = sc.t2; B.parlaChiac = sc.chiac; }
        else { sc.fase = 'torna'; tornaAlPosto(A); }
      } else if (sc.fase === 'p2' && now >= sc.fino) { B.parla = null; sc.fase = 'torna'; tornaAlPosto(A); }
      else if (sc.fase === 'torna' && !A.path.length && A.stato === 'seduto') rilascia(sc, A, B);
    }
    stanza.coda = stanza.coda.filter(x => x.fase !== 'fine');
  }
  // ---- pause e chiacchiere: solo per chi non sta lavorando, e mai troppi insieme in giro
  function giraGiretti(now) {
    for (const a of stanza.ag) {
      if (a.giro) {
        const g = a.giro;
        if (g.fase === 'vai' && !a.path.length) { g.fase = 'sosta'; g.fino = now + 4200 + rnd(2500); a.parla = g.sp.frasi[rnd(g.sp.frasi.length)]; a.parlaChiac = true; a.dir = 1; }
        else if (g.fase === 'sosta' && now >= g.fino) { a.parla = null; g.fase = 'torna'; tornaAlPosto(a); }
        else if (g.fase === 'torna' && !a.path.length && a.stato === 'seduto') { a.giro = null; a.prossimo = now + 9000 + rnd(14000); }
        continue;
      }
      if (a.scena || a.stato !== 'seduto' || now < a.prossimo) continue;
      if (a.fase === 'lavora') { a.prossimo = now + 20000; continue; }
      if (stanza.coda.some(x => !x.chiac) || stanza.ag.filter(x => x.giro || x.scena).length >= 6) { a.prossimo = now + 4000 + rnd(3000); continue; }
      if (Math.random() < 0.5) {
        const altri = stanza.ag.filter(b => b !== a && !b.scena && !b.giro && b.stato === 'seduto' && b.fase !== 'lavora');
        const vicini = altri.filter(b => b.riga === a.riga), pool = vicini.length && Math.random() < 0.7 ? vicini : altri;
        if (pool.length) { const b = pool[rnd(pool.length)], c = CHIACCHIERE[rnd(CHIACCHIERE.length)]; scena(a.nome, b.nome, c[0], c[1], { chiac: true }); a.prossimo = now + 14000 + rnd(12000); continue; }
      }
      const sp = SPOTS[rnd(SPOTS.length)]; a.giro = { fase: 'vai', sp, fino: 0 }; vai(a, sp.x, sp.y);
    }
  }

  function aggiornaStanza() {
    inizStanza();
    const nuove = novita();
    if (st.p3) { aggiornaPannelli(); if (st.p3.inst) { st.p3.inst.aggiorna(); nuove.forEach(e => st.p3.inst.evento(e)); } return; }   // vista 3D: le scene le gestisce il palazzo
    for (const d of agenti()) { const a = trova(d.nome); if (a) { a.fase = d.stato; a.lavoro = d.testo; } }
    nuove.forEach(e => scena(...e));
    aggiornaPannelli();
  }

  // ---- disegno: stile moderno, forme morbide e ombre leggere (coordinate logiche, canvas ad alta risoluzione)
  const rr = (c, x, y, w, h, r, fill) => { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); if (fill) { c.fillStyle = fill; c.fill(); } };
  const cerchio = (c, x, y, r, fill) => { c.beginPath(); c.arc(x, y, r, 0, 6.2832); if (fill) { c.fillStyle = fill; c.fill(); } };
  const ombra = (c, x, y, rx, ry, a) => { c.save(); c.translate(x, y); c.scale(1, ry / rx); cerchio(c, 0, 0, rx, `rgba(15,23,42,${a})`); c.restore(); };
  const grad = (c, x0, y0, x1, y1, stops) => { const g = c.createLinearGradient(x0, y0, x1, y1); stops.forEach(([o, col]) => g.addColorStop(o, col)); return g; };
  function oraRoma(ms) {
    if (!stanza.ora || ms - stanza.oraTs > 5000) { const p = Object.fromEntries(FMT_ORA.formatToParts(new Date()).map(x => [x.type, x.value])); stanza.ora = { h: Number(p.hour) % 24, m: Number(p.minute) }; stanza.oraTs = ms; }
    return stanza.ora;
  }
  function pianta(c, x, y) {                                                  // x,y = base del vaso
    ombra(c, x, y + 0.6, 5.5, 1.5, 0.16);
    [[-3.4, -8.5, -0.75, '#16a34a'], [3.4, -8.5, 0.75, '#22c55e'], [0, -11, 0, '#15803d'], [-1.7, -7.5, -0.35, '#4ade80'], [1.7, -7.5, 0.35, '#16a34a']].forEach(([dx, dy, rot, col]) => { c.save(); c.translate(x + dx, y + dy); c.rotate(rot); c.beginPath(); c.ellipse(0, 0, 1.9, 4.3, 0, 0, 6.2832); c.fillStyle = col; c.fill(); c.restore(); });
    rr(c, x - 3.3, y - 5, 6.6, 5.4, 1.5, '#f8fafc'); rr(c, x - 3.3, y - 5, 6.6, 1.3, 0.65, '#e2e8f0');
  }
  const ZONE = [[6, 262, '96,165,250'], [266, 518, '244,114,182'], [522, 654, '139,92,246']];
  const VISTE = { tutto: [0, SW], uomini: [0, 264], donne: [264, 520], direzione: [500, SW] };      // uomini, donne, direzione
  function costruisciSfondo() {
    const cv = document.createElement('canvas'); cv.width = SW * SCALA; cv.height = SH * SCALA;
    const c = cv.getContext('2d'); c.setTransform(SCALA, 0, 0, SCALA, 0, 0);
    c.fillStyle = grad(c, 0, 0, 0, 74, [[0, '#f4f7fb'], [1, '#dde5ef']]); c.fillRect(0, 0, SW, 75);              // parete
    c.fillStyle = '#c3cedd'; c.fillRect(0, 73, SW, 2);
    c.fillStyle = grad(c, 0, 75, 0, SH, [[0, '#eef1f5'], [1, '#d9e0e8']]); c.fillRect(0, 75, SW, SH - 75);       // pavimento
    c.strokeStyle = 'rgba(100,116,139,.10)'; c.lineWidth = 0.3; c.beginPath();
    for (let x = 0; x <= SW; x += 40) { c.moveTo(x, 75); c.lineTo(x, SH); }
    for (let y = 75; y <= SH; y += 30) { c.moveTo(0, y); c.lineTo(SW, y); }
    c.stroke();
    ZONE.forEach(([x0, x1, rgb]) => { rr(c, x0, 81, x1 - x0, SH - 90, 8, `rgba(${rgb},.12)`); c.strokeStyle = `rgba(${rgb},.34)`; c.lineWidth = 0.5; c.stroke(); });   // tre zone colorate
    for (const a of ORDINE) { const cx = COL_X[a.col], D = ROW_Y[a.riga]; const g = c.createRadialGradient(cx, D + 6, 2, cx, D + 6, 30); g.addColorStop(0, 'rgba(255,255,255,.5)'); g.addColorStop(1, 'rgba(255,255,255,0)'); c.fillStyle = g; c.fillRect(cx - 32, D - 24, 64, 60); }   // luce sulle scrivanie
    rr(c, 15, 5, 64, 34, 3, '#ffffff');                                                                         // cornice finestra (il cielo è dinamico)
    rr(c, 290, 6, 76, 30, 3.5, '#0f172a'); rr(c, 291.5, 7.5, 73, 27, 2.6, grad(c, 0, 7, 0, 35, [[0, '#1e293b'], [1, '#0f172a']]));   // schermo a parete
    [[4, '#818cf8'], [7, '#38bdf8'], [5, '#34d399'], [9, '#fbbf24'], [6, '#f472b6'], [11, '#818cf8']].forEach(([h, col], i) => rr(c, 298 + i * 6, 32 - h, 3.4, h, 1.1, col));
    c.strokeStyle = 'rgba(148,163,184,.5)'; c.lineWidth = 0.5; c.beginPath(); c.moveTo(296, 32.5); c.lineTo(336, 32.5); c.stroke();
    rr(c, 600, 8, 31, 27, 2, '#ffffff'); c.strokeStyle = '#e2e8f0'; c.lineWidth = 0.6; c.stroke();                  // quadro con la bici
    c.strokeStyle = '#6366f1'; c.lineWidth = 0.9; c.lineCap = 'round'; c.lineJoin = 'round';
    [609, 623].forEach(x => { c.beginPath(); c.arc(x, 27, 4.2, 0, 6.2832); c.stroke(); });
    c.beginPath(); c.moveTo(609, 27); c.lineTo(615, 19.5); c.lineTo(623, 27); c.moveTo(615, 19.5); c.lineTo(620.5, 19.5); c.moveTo(609, 27); c.lineTo(616.5, 27); c.stroke();
    const mx = COL_X[9] - 8, my = ROW_Y[3] - 14;                                                                 // macchina del caffè
    ombra(c, mx + 8, my + 28.5, 11, 2, 0.16); rr(c, mx, my, 16, 27, 3.2, '#334155'); rr(c, mx + 2, my + 2.5, 12, 7, 1.8, '#94a3b8');
    cerchio(c, mx + 4.5, my + 14, 0.9, '#22c55e'); cerchio(c, mx + 8, my + 14, 0.9, '#f59e0b'); rr(c, mx + 5.5, my + 18, 5.5, 5.2, 1.2, '#f8fafc'); rr(c, mx + 6.4, my + 19, 3.7, 1.6, 0.6, '#92400e'); rr(c, mx, my + 25.5, 16, 2, 1, '#1e293b');
    const dx0 = COL_X[8] - 5, dy0 = ROW_Y[4] - 12;                                                               // distributore dell'acqua
    ombra(c, dx0 + 5, dy0 + 31.5, 8, 1.8, 0.16); rr(c, dx0 + 0.5, dy0, 9, 13, 3.2, 'rgba(125,211,252,.75)'); rr(c, dx0, dy0 + 12, 10, 18, 2, '#f8fafc');
    c.strokeStyle = '#cbd5e1'; c.lineWidth = 0.4; c.stroke(); rr(c, dx0 + 3, dy0 + 16, 4, 2, 0.8, '#60a5fa');
    pianta(c, COL_X[9], ROW_Y[4] + 12); pianta(c, COL_X[4], SH - 14); pianta(c, 20, SH - 14); pianta(c, SW - 14, SH - 14);
    return cv;
  }
  function scrivania(c, a, t) {
    const cx = a.cx, D = a.D;
    ombra(c, cx, D + 12, 15.5, 2.2, 0.16);
    rr(c, cx - 13.5, D + 3.5, 27, 8, 1.6, '#f8fafc'); c.strokeStyle = '#d5dde8'; c.lineWidth = 0.35; c.stroke();     // fianco bianco
    rr(c, cx - 5, D + 6, 10, 2, 1, a.look.camicia);                                                            // targhetta col colore del reparto
    rr(c, cx - 15, D - 0.6, 30, 5, 2.2, '#e9d6b8'); rr(c, cx - 15, D - 0.6, 30, 1.4, 0.7, 'rgba(255,255,255,.5)');   // piano in legno chiaro
    rr(c, cx - 12, D + 0.2, 11, 2.2, 0.9, '#cbd5e1');                                                         // tastiera
    cerchio(c, cx - 13, D + 1.3, 1.4, '#ffffff'); cerchio(c, cx - 13, D + 1.3, 0.8, '#92400e');                // tazza
    rr(c, cx + 6.5, D - 0.6, 6, 1, 0.5, '#94a3b8'); rr(c, cx + 8.1, D - 2, 2.8, 1.6, 0.5, '#94a3b8');         // base e piede del monitor
    rr(c, cx + 2.6, D - 11.2, 12.8, 9.4, 1.6, '#0f172a');
    const f = a.fase;
    c.fillStyle = f === 'lavora' ? grad(c, cx + 3, D - 10.5, cx + 15, D - 3, [[0, '#38bdf8'], [1, '#6366f1']]) : f === 'errore' ? grad(c, cx + 3, D - 10.5, cx + 15, D - 3, [[0, '#fca5a5'], [1, '#ef4444']]) : grad(c, cx + 3, D - 10.5, cx + 15, D - 3, [[0, '#1e293b'], [1, '#334155']]);
    rr(c, cx + 3.4, D - 10.4, 11.2, 7.7, 1.1, c.fillStyle);
    if (f === 'lavora') { c.fillStyle = 'rgba(255,255,255,.8)'; const k = Math.floor(t * 3); rr(c, cx + 4.6, D - 9.2, 3 + (k % 5), 0.9, 0.45, c.fillStyle); rr(c, cx + 4.6, D - 7.3, 7 - (k % 3), 0.9, 0.45, c.fillStyle); rr(c, cx + 4.6, D - 5.4, 4.2, 0.9, 0.45, c.fillStyle); }
  }
  function sprite(c, a, seduto, t) {
    const L = a.look, x = a.x, y = a.y, cam = L.camicia;
    const cammina = !seduto && a.stato === 'cammina', w = Math.sin(t * 9), yy = y - (cammina ? Math.abs(w) * 0.7 : 0), hy = yy - 13.6;
    if (!seduto) ombra(c, x, y + 0.4, 5.2, 1.5, 0.2);
    c.lineCap = 'round'; c.lineJoin = 'round';
    if (!seduto) { const s = cammina ? w * 1.8 : 0; c.lineWidth = 2.3; c.strokeStyle = '#334155'; c.beginPath(); c.moveTo(x - 1.6, yy - 5); c.lineTo(x - 1.6 + s, y - 0.6); c.moveTo(x + 1.6, yy - 5); c.lineTo(x + 1.6 - s, y - 0.6); c.stroke(); }
    if (L.stile === 'lungo') rr(c, x - 4.4, hy - 3.9, 8.8, 9.6, 3.9, L.capelli);                                 // capelli dietro
    rr(c, x - 4, yy - 11.3, 8, 8.4, 3.3, cam); rr(c, x - 4, yy - 11.3, 8, 3.2, 1.6, 'rgba(255,255,255,.2)');     // busto
    c.lineWidth = 2; c.strokeStyle = cam; c.beginPath();
    if (seduto) { const k = a.fase === 'lavora' ? Math.sin(t * 14) * 0.9 : 0; c.moveTo(x - 3.6, yy - 9.5); c.lineTo(x - 2.6 + k, a.D + 0.8); c.moveTo(x + 3.6, yy - 9.5); c.lineTo(x + 2.6 - k, a.D + 0.8); }
    else { const s = cammina ? w * 1.6 : 0; c.moveTo(x - 3.8, yy - 9.5); c.lineTo(x - 4.6, yy - 5.2 + s); c.moveTo(x + 3.8, yy - 9.5); c.lineTo(x + 4.6, yy - 5.2 - s); }
    c.stroke();
    if (L.extra === 'cravatta') { c.beginPath(); c.moveTo(x, yy - 10.7); c.lineTo(x - 0.9, yy - 9); c.lineTo(x, yy - 6.3); c.lineTo(x + 0.9, yy - 9); c.closePath(); c.fillStyle = '#ef4444'; c.fill(); }
    rr(c, x - 1.2, yy - 11.6, 2.4, 2, 1, L.pelle);                                                             // collo
    cerchio(c, x, hy, 3.75, L.pelle);                                                                          // testa
    if (L.stile === 'riccio') [[-3, -2.4], [-1, -3.7], [1.2, -3.7], [3, -2.4]].forEach(([dx, dy]) => cerchio(c, x + dx, hy + dy, 1.95, L.capelli));
    else { c.beginPath(); c.arc(x, hy, 3.95, Math.PI * 1.04, Math.PI * 1.96); c.quadraticCurveTo(x + 1, hy - 2.3, x - 3.85, hy - 1.1); c.closePath(); c.fillStyle = L.capelli; c.fill(); }
    const ex = seduto ? 0 : a.dir * 0.5;
    cerchio(c, x - 1.35 + ex, hy + 0.2, 0.55, '#0f172a'); cerchio(c, x + 1.35 + ex, hy + 0.2, 0.55, '#0f172a');
    if (a.parla && Math.floor(t * 6) % 2) { c.beginPath(); c.ellipse(x + ex, hy + 1.6, 0.8, 0.6, 0, 0, 6.2832); c.fillStyle = '#9f1239'; c.fill(); }
    else { c.strokeStyle = '#9a3412'; c.lineWidth = 0.35; c.beginPath(); c.arc(x + ex, hy + 1, 0.9, Math.PI * 0.15, Math.PI * 0.85); c.stroke(); }
    if (L.extra === 'occhiali') { c.strokeStyle = '#0f172a'; c.lineWidth = 0.35; [-1.35, 1.35].forEach(d => { c.beginPath(); c.arc(x + d + ex, hy + 0.2, 1.15, 0, 6.2832); c.stroke(); }); c.beginPath(); c.moveTo(x - 0.2 + ex, hy + 0.2); c.lineTo(x + 0.2 + ex, hy + 0.2); c.stroke(); }
    if (L.extra === 'visiera') { rr(c, x - 4.1, hy - 3.9, 8.2, 1.6, 0.8, '#16a34a'); rr(c, x + (a.dir > 0 ? 1.6 : -5.6), hy - 2.7, 4, 0.9, 0.45, '#15803d'); }
  }
  function disegna(t, ms) {
    const c = stanza.ctx;
    c.drawImage(stanza.bg, 0, 0, SW, SH);
    const o = oraRoma(ms), giorno = o.h >= 7 && o.h < 18, sera = (o.h >= 18 && o.h < 21) || (o.h >= 5 && o.h < 7);
    c.save(); rr(c, 17, 7, 60, 30, 2); c.clip();                                                                  // cielo nella finestra
    c.fillStyle = giorno ? grad(c, 0, 7, 0, 37, [[0, '#9bd3ff'], [1, '#e6f4ff']]) : sera ? grad(c, 0, 7, 0, 37, [[0, '#fb923c'], [1, '#fecdd3']]) : grad(c, 0, 7, 0, 37, [[0, '#0b1220'], [1, '#1e3a8a']]);
    c.fillRect(17, 7, 60, 30);
    if (giorno) { c.fillStyle = 'rgba(255,255,255,.9)'; [[20 + ((t * 1.4) % 50), 14, 6, 2.2], [42 + ((t * 0.9) % 38), 22, 5, 1.8]].forEach(([x, y, rx, ry]) => { c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, 6.2832); c.fill(); }); }
    else if (!sera) { c.fillStyle = 'rgba(226,232,240,.9)'; [[24, 13], [36, 21], [30, 28], [58, 14], [68, 24], [62, 30]].forEach(([x, y]) => cerchio(c, x, y, 0.45)); c.fill(); }
    c.fillStyle = giorno ? 'rgba(100,116,139,.35)' : 'rgba(15,23,42,.55)';
    [[18, 28, 6, 9], [25, 24, 5, 13], [31, 29, 7, 8], [39, 26, 5, 11], [52, 27, 6, 10], [60, 23, 5, 14], [67, 28, 8, 9]].forEach(([x, y, w, h]) => c.fillRect(x, y, w, h));
    c.restore();
    c.fillStyle = '#ffffff'; c.fillRect(46, 7, 2, 30);
    cerchio(c, 440, 20, 9.4, '#ffffff'); c.strokeStyle = '#cbd5e1'; c.lineWidth = 0.8; c.stroke();                // orologio
    const am = o.m * 6 * Math.PI / 180, ah = ((o.h % 12) + o.m / 60) * 30 * Math.PI / 180;
    c.strokeStyle = '#0f172a'; c.lineCap = 'round'; c.lineWidth = 1; c.beginPath(); c.moveTo(440, 20); c.lineTo(440 + Math.sin(am) * 6.6, 20 - Math.cos(am) * 6.6); c.stroke();
    c.lineWidth = 1.4; c.beginPath(); c.moveTo(440, 20); c.lineTo(440 + Math.sin(ah) * 4.2, 20 - Math.cos(ah) * 4.2); c.stroke();
    for (const a of stanza.ag) rr(c, a.sx - 5.8, a.D - 9.5, 11.6, 10, 3.6, '#64748b');                               // schienali
    stanza.ag.filter(a => a.stato === 'seduto').forEach(a => sprite(c, a, true, t));
    stanza.ag.forEach(a => scrivania(c, a, t));
    stanza.ag.filter(a => a.stato !== 'seduto').sort((p, q) => p.y - q.y).forEach(a => sprite(c, a, false, t));
  }
  function aggiornaOverlay() {
    for (const a of stanza.ag) {
      if (!a.el) continue;
      a.el.style.left = (a.x / SW * 100).toFixed(2) + '%'; a.el.style.top = ((a.y - 19) / SH * 100).toFixed(2) + '%';
      let testo = '', cls = '';
      if (a.parla) { testo = a.parla; cls = a.parlaChiac ? 'chiac' : ''; }
      else if (a.stato === 'seduto' && a.fase === 'lavora') { testo = a.lavoro; cls = 'lavoro'; }
      else if (a.stato === 'seduto' && a.fase === 'errore') { testo = a.lavoro; cls = 'errore'; }
      const k = cls + '|' + testo;
      if (k !== a._k) { a._k = k; a.bub.textContent = testo; a.bub.hidden = !testo; a.bub.className = 'st-bub ' + cls; a.el.classList.toggle('parla', !!a.parla); }
    }
  }
  function aggiornaPannelli() {
    const host = document.querySelector('.rd-ufficio'); if (!host) return;
    const ag = agenti(), n = ag.filter(a => a.stato === 'lavora').length;
    const per = { uomini: 0, donne: 0, direzione: 0 };
    stanza.ag.forEach(a => { if (a.fase === 'lavora') per[a.col < 4 ? 'uomini' : a.col < 8 ? 'donne' : 'direzione']++; });
    host.querySelectorAll('[data-bd]').forEach(el => { const n = per[el.dataset.bd]; el.textContent = n ? ' · ' + n + ' al lavoro' : ''; });
    const conto = host.querySelector('.st-conto'); if (conto) conto.textContent = n ? `${n} al lavoro adesso` : 'nessun lavoro in corso';
    const lav = host.querySelector('.st-lavagna');
    if (lav) { const l = social().proposte; lav.textContent = l ? `Da approvare ${l.filter(p => p.stato === 'da_approvare').length}` : 'Leggo le proposte…'; }
    const riga = d => `<div><span class="st-pt ${d.stato}"></span><span><b>${esc(d.nome)}</b>: ${esc(d.testo)}</span></div>`;
    const el = host.querySelector('.st-elenco'), dir = ag.filter(d => !d.reparto), rep = ag.filter(d => d.reparto), nl = rep.filter(d => d.stato === 'lavora').length;
    const h1 = dir.map(riga).join('') + `<details ${stanza.repAperti ? 'open' : ''}><summary>Reparti per categoria (${rep.length}${nl ? ', ' + nl + ' al lavoro' : ''})</summary>${rep.map(riga).join('')}</details>`;
    if (el && el.dataset.h !== h1) { el.dataset.h = h1; el.innerHTML = '<b>Chi fa cosa adesso</b>' + h1; const d = el.querySelector('details'); if (d) d.ontoggle = () => { stanza.repAperti = d.open; }; }
    const lg = host.querySelector('.st-log'), h2 = stanza.log.map(l => `<li><time>${esc(hhmm(l.ts))}</time><b>${esc(l.da)}</b> a <b>${esc(l.a)}</b>: ${esc(l.t1)}${l.t2 ? ' «' + esc(l.t2) + '»' : ''}</li>`).join('');
    if (lg && lg.dataset.h !== h2) { lg.dataset.h = h2; lg.innerHTML = '<b>Cosa si sono detti</b>' + (h2 ? `<ol>${h2}</ol>` : '<div class="rd-muted">Ancora niente: si parlano quando arriva, approvi o pubblichi una proposta.</div>'); }
  }
  function applicaVista() {
    const room = document.querySelector('.st-room'); if (!room) return;
    const [x0, x1] = VISTE[stanza.vista] || VISTE.tutto, w = x1 - x0, tutto = stanza.vista === 'tutto';
    room.style.setProperty('--ar', w + '/' + SH); room.style.setProperty('--ww', (SW / w * 100) + '%'); room.style.setProperty('--wl', (-x0 / w * 100) + '%');
    room.style.width = 'min(100%, calc((100vh - 170px) * ' + (w / SH).toFixed(3) + '))';   // a tutta larghezza, ma mai piu alta dello schermo room.style.minWidth = tutto ? '720px' : '0';
    const px = room.clientWidth || 900;                                          // nello zoom il testo e un po piu grande, ma sempre proporzionato alla finestra
    room.style.setProperty('--tz', tutto ? '1' : String(+(11.5 * 100 / (1.12 * px)).toFixed(3)));
    if (!stanza.rz) { stanza.rz = true; window.addEventListener('resize', () => { if (document.querySelector('.st-room')) applicaVista(); }); }
    document.querySelectorAll('.st-tab[data-vista]').forEach(b => b.classList.toggle('on', b.dataset.vista === stanza.vista));
  }
  /* ---------- vista 3D (palazzo.js): scelta, ponte con la pagina, compito diretto ---------- */
  const webgl3d = () => { try { const c = document.createElement('canvas'); return !!(window.WebGLRenderingContext && (c.getContext('webgl') || c.getContext('experimental-webgl'))); } catch (_) { return false; } };
  let palazzoP = null;
  function caricaPalazzo() {                                            // palazzo.js si scarica solo quando un admin apre la Redazione
    if (window.PalazzoRedazione) return Promise.resolve(true);
    if (palazzoP) return palazzoP;
    palazzoP = new Promise(res => {
      const me = document.querySelector('script[src*="redazione.js"]'), base = me ? me.src.replace(/redazione\.js.*$/, '') : '';
      const sc = document.createElement('script'); sc.src = base + 'palazzo.js?v=10'; sc.onload = () => res(!!window.PalazzoRedazione); sc.onerror = () => { palazzoP = null; res(false); };
      document.head.appendChild(sc);
    });
    return palazzoP;
  }
  let socialP = null;
  function montaSocial() {                                              // redazione-social.js si scarica solo quando un admin apre la Redazione
    if (!socialP) socialP = new Promise(res => {
      const me = document.querySelector('script[src*="redazione.js"]'), base = me ? me.src.replace(/redazione\.js.*$/, '') : '/';
      const sc = document.createElement('script'); sc.src = base + 'redazione-social.js?v=2'; sc.onload = () => res(true); sc.onerror = () => { socialP = null; res(false); };
      document.head.appendChild(sc);
    });
    socialP.then(ok => { if (ok) window.ICSRedazioneSocial.monta(); else { const b = document.querySelector('.rd-social'); if (b) b.textContent = 'Proposte per Instagram non caricate: ricarica la pagina.'; } });
  }
  const vuole3d = () => {
    if (st.forza2d || !webgl3d()) return false;
    try { const v = localStorage.getItem('rd-vista'); if (v === '2d') return false; if (v === '3d') return true; } catch (_) { /* senza memoria locale */ }
    return window.innerWidth >= 700;                                    // sui telefoni parte la stanza 2D, il 3D si sceglie a mano
  };
  const spegni3d = () => { if (st.p3 && st.p3.inst) st.p3.inst.distruggi(); st.p3 = null; };
  const ponte3d = {
    leggi: () => { const l = social().proposte || []; return { agenti: agenti(), daApprovare: l.filter(p => p.stato === 'da_approvare').length, costi: st.costi, classifiche: st.classifiche, archivio: st.archivio }; },
    propostaDi, apri: apriProposta,
    passa2D: () => { try { localStorage.setItem('rd-vista', '2d'); } catch (_) { /* ok */ } spegni3d(); montaStanza(); }
  };
  function montaStanza() {
    const host = document.querySelector('.rd-ufficio'); if (!host) return;
    inizStanza();
    if (vuole3d()) { monta3d(host); return; }
    if (st.p3) spegni3d();
    stanza.rm = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const modoBtn = webgl3d() ? '<span class="st-modo"><button type="button" class="st-tab on" data-modo="2d">Stanza 2D</button><button type="button" class="st-tab" data-modo="3d">Redazione 3D</button></span>' : '';
    host.innerHTML = `<div class="rd-uff-head"><h3>L'ufficio</h3><small class="st-conto"></small><small>fumetto pieno = fatto vero · tratteggiato = chiacchiere</small>${modoBtn}</div>
      
      <div class="st-tabs"><button type="button" class="st-tab" data-vista="tutto">Tutto l'ufficio</button><button type="button" class="st-tab" data-vista="uomini">Uomini<small data-bd="uomini"></small></button><button type="button" class="st-tab" data-vista="donne">Donne<small data-bd="donne"></small></button><button type="button" class="st-tab" data-vista="direzione">Direzione<small data-bd="direzione"></small></button></div>
      <div class="st-scroll"><div class="st-room"><div class="st-world"><canvas class="st-cv" width="${SW * SCALA}" height="${SH * SCALA}"></canvas><div class="st-lavagna"></div>
        <div class="st-zona" data-vista="uomini" style="left:${(ZONE[0][0] + ZONE[0][1]) / 2 / SW * 100}%">UOMINI · reparti</div><div class="st-zona" data-vista="donne" style="left:${(ZONE[1][0] + ZONE[1][1]) / 2 / SW * 100}%">DONNE · reparti</div><div class="st-zona" data-vista="direzione" style="left:${(ZONE[2][0] + ZONE[2][1]) / 2 / SW * 100}%">DIREZIONE</div>
        <div class="st-ov"></div></div></div></div>
      <div class="st-sotto"><div class="st-elenco"></div><div class="st-log"></div></div>`;
    applicaVista();
    host.onclick = ev => {
      const vv = ev.target.closest('[data-vista]'); if (vv) { stanza.vista = vv.dataset.vista; applicaVista(); return; }
      const mm = ev.target.closest('[data-modo]'); if (mm) { cambiaModo(mm.dataset.modo); return; }
    };
    const canvas = host.querySelector('.st-cv'), ov = host.querySelector('.st-ov');
    stanza.canvas = canvas; stanza.ctx = canvas.getContext('2d'); stanza.ctx.setTransform(SCALA, 0, 0, SCALA, 0, 0); stanza.bg = costruisciSfondo();
    for (const a of stanza.ag) {
      a.el = document.createElement('div'); a.el.className = 'st-ag'; a._k = '';
      a.bub = document.createElement('div'); a.bub.className = 'st-bub'; a.bub.hidden = true;
      const nome = document.createElement('div'); nome.className = 'st-nome'; nome.textContent = a.nome.replace('Responsabile', 'Resp.').replace(/^Calendario /, 'Cal. '); nome.style.setProperty('--c', a.look.camicia);
      a.el.appendChild(a.bub); a.el.appendChild(nome); ov.appendChild(a.el);
    }
    aggiornaStanza(); aggiornaOverlay();
    const gen = ++stanza.gen; let ultimo = 0;
    const ciclo = ts => {
      if (gen !== stanza.gen || !document.body.contains(canvas)) return;
      if (!document.hidden) {
        const dt = ultimo ? Math.min(0.25, (ts - ultimo) / 1000) : 0; ultimo = ts;
        stanza.ag.forEach(a => muovi(a, dt)); giraScene(ts); giraGiretti(ts);
        disegna(ts / 1000, ts); aggiornaOverlay();
      } else ultimo = 0;
      requestAnimationFrame(ciclo);
    };
    requestAnimationFrame(ciclo);
  }

  function cambiaModo(m) {
    try { localStorage.setItem('rd-vista', m); } catch (_) { /* ok */ }
    st.forza2d = false; if (m === '2d') spegni3d(); montaStanza();
  }
  async function caricaClassifiche() {                                  // le classifiche Elite/U23 vere del sito, per il muro delle classifiche nella redazione 3D
    try {
      if (typeof loadRanking !== 'function') return;
      const [m, f] = await Promise.all([loadRanking('ELI_M'), loadRanking('ELI_F')]);
      const top = l => (Array.isArray(l) ? l : []).slice().sort((a, b) => (a.pos || 999) - (b.pos || 999)).slice(0, 5).map(a => ({ nome: `${a.cognome || ''} ${a.nome || ''}`.trim(), punti: Math.round((Number(a.punti) || 0) * 100) / 100 }));
      st.classifiche = { M: top(m), F: top(f) };
    } catch (_) { /* senza classifiche resta la schermata neutra */ }
  }
  function monta3d(host) {
    caricaClassifiche().then(() => { if (st.p3 && st.p3.inst) st.p3.inst.aggiorna(); });
    caricaArchivio().then(() => { if (st.p3 && st.p3.inst) st.p3.inst.aggiorna(); });
    stanza.gen++;                                                          // ferma l'eventuale ciclo della stanza 2D
    host.innerHTML = `<div class="rd-uff-head"><h3>L'ufficio in 3D</h3><small class="st-conto"></small><span class="st-modo"><button type="button" class="st-tab" data-modo="2d">Stanza 2D</button><button type="button" class="st-tab on" data-modo="3d">Redazione 3D</button></span></div>
      <div class="p3-slot"></div>
      <div class="st-sotto"><div class="st-elenco"></div></div>`;
    host.onclick = ev => {
      const mm = ev.target.closest('[data-modo]'); if (mm) { cambiaModo(mm.dataset.modo); return; }
    };
    const slot = host.querySelector('.p3-slot');
    const indietro2d = () => { spegni3d(); st.forza2d = true; montaStanza(); };
    if (st.p3 && st.p3.inst) { slot.appendChild(st.p3.el); aggiornaStanza(); return; }   // il palazzo resta vivo quando la pagina si ridisegna
    const el = document.createElement('div'); st.p3 = { el, inst: null }; slot.appendChild(el);
    slot.insertAdjacentHTML('afterbegin', '<small class="rd-muted p3-attesa">Sto montando la redazione…</small>');
    caricaPalazzo().then(ok => ok ? window.PalazzoRedazione.carica() : false).then(ok => {
      const p = st.p3; if (!p || p.el !== el) return;
      const att = slot.querySelector('.p3-attesa'); if (att) att.remove();
      if (!ok) { indietro2d(); return; }
      try { p.inst = window.PalazzoRedazione.monta(el, ponte3d); } catch (e) { p.inst = null; }
      if (!p.inst) { indietro2d(); return; }
      aggiornaStanza();
    });
    aggiornaPannelli();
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

  function tickUfficio() {                                               // ogni minuto: spesa e code; le proposte avvisano da sole quando cambiano
    clearTimeout(st.tu); if (!document.querySelector('.rd-wrap')) return;
    st.tu = setTimeout(async () => { if (document.querySelector('.rd-wrap') && !document.hidden) { await Promise.all([caricaCosti(), caricaArchivio()]); aggiornaStanza(); } tickUfficio(); }, 60000);
  }
  function paint() {
    setPage(`<div class="hx-wrap rd-wrap">
      <div class="rs-head"><h1>Redazione social</h1><span class="rs-cnt">esce solo ciò che approvi</span></div>
      <div class="rd-social"></div>
      <div class="rd-ufficio"></div>
      <div class="rd-archivio">${archivioPanel()}</div>
      <div class="rd-costiwrap">${costiPanel()}</div>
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
        await caricaCosti(); w.querySelector('.rd-costiwrap').innerHTML = costiPanel(); lega(); aggiornaStanza(); toast('Impostazioni AI salvate');
      } catch (e) { toast(e.message || 'Errore', 'error'); }
    };
  }
  async function render() {
    if (!globalData) { setPage('<div class="loading-bar"></div>'); return; }
    const u = authUser();
    if (!u || u.role !== 'admin') { setPage('<div class="hx-wrap"><div class="hx-none">Area riservata agli amministratori.</div></div>'); return; }
    setPageMeta('Redazione social (riservata)', 'Area riservata.');
    st.p3 = null; st.forza2d = false; st.prima = null;
    await Promise.all([caricaCosti(), caricaArcSq(), caricaArchivio(), caricaVecchi()]);
    if (window.ICSRedazioneSocial) window.ICSRedazioneSocial.azzera();
    if (!document.getElementById('rd-uff-css')) { const s = document.createElement('style'); s.id = 'rd-uff-css'; s.textContent = UFF_CSS; document.head.appendChild(s); }
    paint(); tickUfficio();
  }
  document.addEventListener('rd-social', () => { if (document.querySelector('.rd-ufficio')) aggiornaStanza(); });
  window.renderRedazione = render;
})();
