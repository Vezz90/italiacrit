/* ICS - la scheda atleta approvata dentro il sito (anteprima locale): dati da atleta-dati.js, disegno da atleta-vista.js.
   La pagina del sito resta nascosta sotto; i suoi comandi che richiedono l'accesso vengono usati da qui. Se qualcosa non va
   resta visibile la pagina attuale. */
(function () {
  'use strict';
  const GUSCIO = `<div class="filtri" id="filtri"><div class="wrap">
    <button class="riassunto" aria-expanded="false"><span id="riassunto"></span> <span>▾</span></button>
    <div class="gruppo"><b>Disciplina</b><div class="seg" id="f-disciplina"></div></div>
    <div class="gruppo"><b>Settore</b><div class="seg" id="f-settore"></div></div>
    <div class="gruppo"><b>Categoria</b><div class="seg" id="f-categoria"></div></div>
    <div class="gruppo stagione"><b>Stagione</b><select id="f-stagione" aria-label="Stagione"></select></div>
  </div></div>`;
  let attuale = null;   // { id, ospite, radice, vista }
  let fallita = '';   // scheda non costruita: resta quella del sito, e si riprova quando ci si torna
  const scheda = () => { const p = location.hash.startsWith('#/') ? location.hash.slice(1) : location.pathname; const m = p.match(/^\/atleta\/([^/?#]+)/); return m ? decodeURIComponent(m[1]) : ''; };

  const colori = document.createElement('style');   // la scheda Forma e quella del sito, con i colori di questa pagina
  colori.textContent = `#n-atleta-pagina #ath-forma{--bg-card:#fff;--bg-elevated:#f1f4f8;--border-subtle:#e3e8ef;--border-active:#e0135c;--text-primary:#101b2e;--text-secondary:#5b6a80;
    --text-muted:#8a97ab;--red-hot:#e0135c;--red-deep:#e0135c;--green:#12803c;--danger:#c0182f;--font-body:"Source Sans 3",sans-serif;--font-heading:"Source Sans 3",sans-serif;color:#101b2e;font-family:"Source Sans 3",sans-serif}`;
  document.head.appendChild(colori);

  function chiudi() {
    if (!attuale) return;
    clearTimeout(attuale.scadenza);
    attuale.vista?.smonta();
    attuale.ospite.remove();
    attuale = null;
    document.documentElement.classList.remove('n-pagina-atleta');
    document.body.style.overflow = '';
  }
  // la pagina nascosta del sito vale solo quando e gia quella di questo atleta
  const nelSito = (i, s) => (document.querySelector(`main [id="watch-btn-${CSS.escape(i)}"]`) ? document.querySelector('main ' + s) : null);
  const entra = testo => { if (typeof showToast === 'function') showToast(testo, 'info'); };

  // aggiungi o rimuovi i titoli regionali: si usano i comandi del sito
  function comandiTitoli(i) {
    const nuovo = nelSito(i, '[onclick*="adminAddRegionalTitle"]');
    const l = [{ chiave: 'nuovo', testo: '+ Titolo regionale', fai: () => (nuovo?.isConnected ? nuovo.click() : window.adminAddRegionalTitle(i, '')) }];
    if (nelSito(i, '.ttl-x')) for (const x of document.querySelectorAll('main .ttl-x')) if (window.ICSN.idTitolo(x)) l.push({ chiave: window.ICSN.idTitolo(x), testo: 'Rimuovi: ' + window.ICSN.nomeTitolo(x) });
    return l;
  }
  function comandi(i) {
    const u = typeof authUser === 'function' ? authUser() : null;
    return {
      registrato: !!u && (u.role === 'admin' || u.atleta_id === i), proprio: !!u && u.atleta_id === i, admin: u?.role === 'admin',
      api: p => apiCall('/' + p),
      vai: dove => window.navTo(dove),
      segue: k => window.ICSN.segue('atleta', k),
      azione(nome, a) {
        if (nome === 'segui') return window.ICSN.segui('atleta', a.id, a.cognome, a.nome);
        if (nome === 'confronta') return window.openComparatore(a.id, 'atleta');
        if (nome === 'messaggio') {
          const b = nelSito(a.id, '#atleta-msg-btn button');
          if (b) return b.click();
          const motivo = nelSito(a.id, '#atleta-msg-btn')?.dataset?.motivo;
          return entra(!u ? 'Accedi per scrivere un messaggio' : motivo || 'Questo atleta non ha ancora un account a cui scrivere');
        }
        if (nome === 'modifica') return u?.role === 'admin' ? window.openAdminEdit('atleta', a.id) : window.navTo('/profilo');
        if (nome === 'foto') { const b = nelSito(a.id, '.photo-cam-btn'); return b ? b.click() : entra('Il caricamento della foto non è disponibile per questa scheda'); }
        if (nome === 'gestione:nuovo') return comandiTitoli(a.id)[0].fai();
        if (nome === 'gestione:archivio') return importaScheda(a);
        if (nome.startsWith('gestione:')) return window.adminDeleteRegionalTitle(+nome.split(':')[1]);
      },
      gestione: () => [...comandiTitoli(i).map(({ chiave, testo }) => ({ chiave, testo })), { chiave: 'archivio', testo: '+ Importa scheda da un altro sito' }]
    };
  }

  // l'amministratore incolla il sorgente della scheda del corridore su un altro sito (es. cyclocross24):
  // prima l'anteprima di cosa si salva, poi il salvataggio; la scheda si rilegge da sola
  function importaScheda(a) {
    const D = document, el = (t, css, html) => { const x = D.createElement(t); if (css) x.style.cssText = css; if (html != null) x.innerHTML = html; return x; };
    const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const velo = el('div', 'position:fixed;inset:0;background:rgba(10,20,40,.55);z-index:100000;display:flex;align-items:center;justify-content:center;padding:16px');
    const box = el('div', 'background:#fff;color:#101b2e;border-radius:12px;max-width:640px;width:100%;max-height:90vh;overflow:auto;padding:20px;font:15px/1.45 "Source Sans 3",sans-serif;box-shadow:0 10px 40px rgba(0,0,0,.3)');
    box.innerHTML = `<h3 style="margin:0 0 8px;font-size:1.2rem">Importa scheda da un altro sito</h3>
      <p style="margin:0 0 10px;color:#5b6a80">Atleta: <b>${e(a.cognome)} ${e(a.nome)}</b>. Apri la scheda del corridore sul sito (per ora: cyclocross24.com), tasto destro → <b>Visualizza sorgente pagina</b>, seleziona tutto (Ctrl+A), copia e incolla qui.</p>
      <textarea style="width:100%;height:140px;box-sizing:border-box;font:12px monospace;border:1px solid #cfd6e0;border-radius:8px;padding:8px" placeholder="Incolla qui il sorgente della pagina…"></textarea>
      <div data-esito style="margin-top:10px"></div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px"><button data-chiudi style="padding:8px 14px;border-radius:8px;border:1px solid #cfd6e0;background:#fff;cursor:pointer">Chiudi</button><button data-vedi style="padding:8px 14px;border-radius:8px;border:0;background:#e0135c;color:#fff;cursor:pointer">Anteprima</button><button data-salva hidden style="padding:8px 14px;border-radius:8px;border:0;background:#12803c;color:#fff;cursor:pointer">Salva nella scheda</button></div>`;
    velo.appendChild(box); D.body.appendChild(velo);
    const area = box.querySelector('textarea'), esito = box.querySelector('[data-esito]'), vedi = box.querySelector('[data-vedi]'), salva = box.querySelector('[data-salva]');
    const chiudi = () => velo.remove();
    box.querySelector('[data-chiudi]').onclick = chiudi;
    velo.addEventListener('click', ev => { if (ev.target === velo) chiudi(); });
    area.addEventListener('input', () => { salva.hidden = true; });
    const invia = async definitivo => {
      const html = area.value.trim();
      if (!html) { esito.innerHTML = '<p style="color:#c0182f">Incolla prima il sorgente della pagina.</p>'; return; }
      vedi.disabled = salva.disabled = true; esito.innerHTML = '<p style="color:#5b6a80">Leggo la pagina…</p>';
      try {
        const r = await apiCall((definitivo ? '/admin/archivio/' : '/archivio-anteprima/') + encodeURIComponent(a.id), { method: 'POST', body: { html } });
        const d = r.dati, gare = d.stagioni.reduce((n, s) => n + s.gare.length, 0), nuovi = Object.entries(r.nuovi || {});
        const stesso = String(d.cognome || '').toUpperCase().split(/\s+/).some(w => w && String(a.cognome || '').toUpperCase().includes(w));
        esito.innerHTML = `${stesso ? '' : '<p style="color:#c0182f"><b>Attenzione:</b> il cognome della pagina non corrisponde a questo atleta.</p>'}
          <p><b>${e(d.nome)} ${e(d.cognome)}</b>${d.nascita ? ` · nato/a il ${e(d.nascita.split('-').reverse().join('/'))}` : ''}${d.nazionalita ? ' · ' + e(d.nazionalita) : ''}${d.categoria ? ' · ' + e(d.categoria) : ''}</p>
          <p>${d.stagioni.length} stagioni, ${gare} gare (${e(d.stagioni.at(-1)?.stagione || '')} → ${e(d.stagioni[0]?.stagione || '')})${d.medaglie?.length ? `, ${d.medaglie.length} medaglie ai campionati` : ''}${d.uci ? `, ranking UCI ${d.uci.pos}°` : ''}</p>
          <p>${nuovi.length ? 'Da aggiungere alla scheda (mancano): ' + nuovi.map(([k, v]) => `<b>${e(k === 'anno_nascita' ? 'anno di nascita' : k)}</b> ${e(v)}`).join(' · ') : 'Social e anno di nascita: già presenti nella scheda, non li cambio.'}</p>
          ${definitivo ? '<p style="color:#12803c"><b>Salvato.</b> La scheda si aggiorna tra pochi secondi (Carriera → Ciclocross).</p>' : ''}`;
        salva.hidden = definitivo;
        if (definitivo) setTimeout(chiudi, 2500);   // la scheda si rilegge da sola (ics:modificato)
      } catch (err) { esito.innerHTML = `<p style="color:#c0182f">${e(err.message || 'Errore')}</p>`; }
      finally { vedi.disabled = salva.disabled = false; }
    };
    vedi.onclick = () => invia(false);
    salva.onclick = () => invia(true);
    area.focus();
  }

  async function apri(i) {
    chiudi();
    const { ospite, radice } = window.ICSN.crea('n-atleta-pagina', [], 'Carico la scheda…');
    const mia = attuale = { id: i, ospite, radice, vista: null, scadenza: 0 };
    ospite.style.display = 'none';
    radice.addEventListener('click', ev => window.ICSN.clic(ev, radice));
    document.documentElement.classList.add('n-pagina-atleta');
    window.scrollTo(0, 0);
    try {
      // il sito in ciclocross scambia i suoi dati: la scheda parte dalla strada, la specialita si sceglie dentro
      if (globalData.meta?.disciplina === 'ciclocross' && window.cxSetMode) await window.cxSetMode('strada');
      window.ICSAtletaDati.dimentica();
      const r = await Promise.race([
        window.ICSAtletaDati.scheda(i),
        new Promise((_, reject) => { mia.scadenza = setTimeout(() => reject(new Error('Tempo di caricamento superato')), 20000); }),
      ]);
      if (attuale !== mia) return;
      if (!r) throw new Error('atleta non trovato');
      const io = Object.assign(comandi(r.dati.id), { radice, ospite });
      radice.getElementById('corpo').innerHTML = `${window.ICSN.testata('atleti')}${GUSCIO}<main class="wrap" id="pagina"></main>`;
      window.ICSN.caricaSeguiti().then(() => { if (attuale === mia) mia.vista?.ridisegna(); }).catch(() => {});
      mia.vista = window.ICSAtletaVista({ [r.dati.id]: r.dati }, r.dati.id, io);
      clearTimeout(mia.scadenza);
      ospite.style.display = '';
        // i titoli del sito arrivano dopo: l'amministratore li vede appena ci sono
      if (io.admin) setTimeout(() => { if (attuale === mia && !radice.activeElement) mia.vista.ridisegna(); }, 4000);
      r.completa?.(() => { if (attuale === mia) mia.vista.ridisegna(); }).catch(e => console.warn('[atleta] stagioni passate', e));
    } catch (e) {
      console.warn('[atleta] scheda nuova non costruita:', e);
      if (attuale !== mia) return;
      fallita = i;
      chiudi();
    }
  }

  function controlla() {
    const i = scheda();
    if (i !== fallita) fallita = '';
    if (!i) return chiudi();
    if (typeof globalData === 'undefined' || !globalData || !window.ICSAtletaVista || fallita === i) { if (attuale && attuale.id !== i) chiudi(); return; }
    const vero = (window._athAlias && !globalData.athletes[i] && window._athAlias[i]) || i;   // schede unite: il sito cambia indirizzo
    if (!attuale || (attuale.id !== i && attuale.id !== vero)) apri(vero);
  }
  addEventListener('popstate', controlla); addEventListener('hashchange', controlla);
  // modifica salvata dall'amministratore: la scheda si rilegge e resta sulla stessa sezione
  let rilettura = 0;
  addEventListener('ics:modificato', () => {
    clearTimeout(rilettura);
    rilettura = setTimeout(() => {
      if (!attuale) return;
      const sezione = attuale.ospite.shadowRoot?.querySelector('.tabs [aria-selected="true"]')?.dataset.s;
      window.ICSAtletaDati.dimentica(true); chiudi(); controlla();
      let n = 0;
      const torna = setInterval(() => { const b = sezione && attuale?.ospite.shadowRoot?.querySelector(`.tabs [data-s="${sezione}"]`); if (b || ++n > 60) { clearInterval(torna); b?.click(); } }, 200);
    }, 2500);
  });
  // foto appena caricata: la scheda aperta si rifa
  addEventListener('ics:foto', e => { if (attuale && e.detail?.tipo === 'atleta' && e.detail.id === attuale.id) { chiudi(); controlla(); } });
  setInterval(controlla, 500);
  controlla();
})();
