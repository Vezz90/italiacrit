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
  const riepilogo = document.createElement('style');
  riepilogo.textContent = 'html.n-pagina-atleta #app > section[aria-labelledby="summary-title"]{display:none!important}';
  document.head.appendChild(riepilogo);

  function chiudi() {
    if (!attuale) return;
    clearTimeout(attuale.attesa);
    clearTimeout(attuale.scadenza);
    document.documentElement.classList.remove('ics-attesa-profilo');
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
          return entra(!u ? 'Accedi per scrivere un messaggio' : 'Questo atleta non ha ancora un account a cui scrivere');
        }
        if (nome === 'modifica') return u?.role === 'admin' ? window.openAdminEdit('atleta', a.id) : window.navTo('/profilo');
        if (nome === 'foto') { const b = nelSito(a.id, '.photo-cam-btn'); return b ? b.click() : entra('Il caricamento della foto non è disponibile per questa scheda'); }
        if (nome === 'gestione:nuovo') return comandiTitoli(a.id)[0].fai();
        if (nome.startsWith('gestione:')) return window.adminDeleteRegionalTitle(+nome.split(':')[1]);
      },
      gestione: () => comandiTitoli(i).map(({ chiave, testo }) => ({ chiave, testo }))
    };
  }

  async function apri(i) {
    chiudi();
    const { ospite, radice } = window.ICSN.crea('n-atleta-pagina', [], 'Carico la scheda…');
    const mia = attuale = { id: i, ospite, radice, vista: null, attesa: 0 };
    ospite.style.display = 'none';
    radice.addEventListener('click', ev => window.ICSN.clic(ev, radice));
    mia.attesa = setTimeout(() => {
      if (attuale === mia) document.documentElement.classList.add('ics-attesa-profilo');
    }, 180);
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
      clearTimeout(mia.attesa);
      clearTimeout(mia.scadenza);
      ospite.style.display = '';
      document.documentElement.classList.remove('ics-attesa-profilo');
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
    if (!i) {
      document.documentElement.classList.remove('ics-attesa-profilo');
      return chiudi();
    }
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
