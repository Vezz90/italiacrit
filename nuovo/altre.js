/* ICS - pagine con moduli e testi (accesso, iscrizione, profilo, messaggi, record, regolamento, privacy, articoli, cerca...):
   testata della scheda atleta e contenuto del sito, lasciato al suo posto perche moduli e accessi restino quelli veri,
   rivestito con gli stessi colori, caratteri e riquadri (anteprima locale). */
(function () {
  'use strict';
  const PAGINE = /^\/(cerca|record|regolamento|privacy|condizioni|login|reset-password|register|completa-profilo|profilo|messaggi|redazione|articoli|articolo|forma|road-to-pro)(\/|$)|^\/statistiche\/(stagione|(ELI|JUN|AL|ES1|ES2)_[MF])\/?$/;
  const NOMI = { cerca: 'Cerca', record: 'Record', regolamento: 'Regolamento', privacy: 'Privacy', condizioni: 'Condizioni d’uso', login: 'Accedi', register: 'Registrati', profilo: 'Il mio profilo', messaggi: 'Messaggi', articoli: 'Articoli', 'road-to-pro': 'Road to Pro', redazione: 'Redazione', statistiche: 'Statistiche', forma: 'Forma', 'reset-password': 'Reimposta password', 'completa-profilo': 'Completa il profilo' };
  let ospite = null, radice = null, quale = '', chiaro = false;
  const percorso = () => location.hash.startsWith('#/') ? location.hash.slice(1) : location.pathname;

  const stile = document.createElement('style');
  const P = 'html.n-pagina-sito main', F = 'html.n-pagina-sito[data-n=forma]';
  const FASCIA = 'linear-gradient(115deg,transparent 62%,rgba(224,19,92,.55) 62% 70%,transparent 70%),linear-gradient(120deg,#0e1b2d,#172a45)';
  stile.textContent = `html.n-pagina-sito body>#navbar,html.n-pagina-sito body>nav{display:none!important}
    html.n-pagina-sito body{padding-top:0!important;background:#f3f5f8!important}
    html.n-pagina-sito body.hv2-search #mobile-search-bar{display:flex!important;position:fixed!important;top:64px!important;left:50%!important;right:auto!important;transform:translateX(-50%);width:min(560px,92vw);z-index:9000}
    ${P}{--accent:#e0135c;--red-hot:#e0135c;--red-deep:#b70f4b;--border-active:rgba(224,19,92,.35);--bg-primary:#f3f5f8;--bg-card:#fff;--bg-elevated:#f3f5f8;
      --text-primary:#101b2e;--text-secondary:#56657e;--text-muted:#61708a;--border-subtle:#e3e8ef;--font-display:'Montserrat',sans-serif;--font-heading:'Montserrat',sans-serif;--font-body:'Source Sans 3',sans-serif;
      --hx-bg:#f3f5f8;--hx-card:#fff;--hx-ink:#101b2e;--hx-mut:#61708a;--hx-line:#e3e8ef;--hx-border:#e3e8ef;--hx-blue:#e0135c;--hx-red:#e0135c;--hx-navy:#0e1b2d;
      display:block;box-sizing:border-box;width:100%;max-width:1440px;margin:0 auto!important;padding:18px 16px 36px!important;color:#101b2e;font-size:15px;line-height:1.45}
    ${P} :is(a,span,b,strong,small,p,div,td,th,li,button,input,select,textarea,label,em){font-family:'Source Sans 3',system-ui,sans-serif!important}
    ${P} :is(h1,h2,h3,.pg-title,.section-title){font-family:'Montserrat',sans-serif!important;font-style:normal!important;letter-spacing:0!important;color:#101b2e!important}
    ${P} :is(h1,.pg-title){font-size:30px!important;font-weight:800!important;text-transform:uppercase}
    ${P} :is(h2,.section-title){font-size:17px!important;font-weight:700!important;text-transform:none!important}
    ${P} :is(.section-line,.pg-eyebrow){display:none!important}
    ${P} :is(.hx-panel,.results-table-wrap,.ranking-table-wrap,.si-story-card){background:#fff!important;border:1px solid #e3e8ef!important;border-radius:12px!important;box-shadow:none!important}
    ${P} .auth-wrap{display:grid!important;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:14px;align-items:stretch!important;justify-content:stretch!important;min-height:0!important;padding:0!important;margin:0!important;max-width:none!important;background:none!important}
    ${P} .auth-wrap::before,${P} .auth-wrap::after{display:none!important}
    ${P} .auth-wrap>div:not(.n-vantaggi){max-width:none!important;width:100%!important;margin:0!important;display:flex;flex-direction:column}
    ${P} .auth-card{flex:1;max-width:none!important;padding:28px 32px!important;margin:0!important}
    ${P} .auth-card :is(form,.auth-error,.auth-divider,.auth-btn,.auth-btn-secondary){max-width:560px}
    ${P} .auth-card>*{margin-left:auto!important;margin-right:auto!important;width:100%;max-width:560px}
    ${P} .n-vantaggi{background:linear-gradient(115deg,transparent 66%,rgba(224,19,92,.55) 66% 74%,transparent 74%),linear-gradient(120deg,#0e1b2d,#172a45);border-radius:12px;padding:32px;color:#fff}
    ${P} .n-vantaggi h2{color:#fff!important;font-size:24px!important;margin:0 0 18px}
    ${P} .n-vantaggi ul{list-style:none;margin:0;padding:0}
    ${P} .n-vantaggi li{padding:14px 0;border-top:1px solid rgba(255,255,255,.16);color:#d5deed;font-size:16px}
    ${P} .n-vantaggi li b{display:block;color:#fff;font-size:17px}
    @media (max-width:900px){${P} .auth-wrap{grid-template-columns:minmax(0,1fr)}${P} .auth-card{padding:20px 16px!important}}

    /* profilo: testata scura, riquadri bianchi su tutta la larghezza */
    ${P} .dash-wrap{max-width:none!important;padding:0!important;margin:0!important}
    ${P} .dash-hero{background:linear-gradient(115deg,transparent 62%,rgba(224,19,92,.55) 62% 70%,transparent 70%),linear-gradient(120deg,#0e1b2d,#172a45)!important;border:0!important;border-radius:14px!important;padding:24px!important;margin:0 0 14px!important;color:#fff}
    ${P} .dash-hero :is(.dash-hero-name,.dash-hero-email,a,button){color:#fff!important}
    ${P} .dash-hero-name{font-family:Montserrat,sans-serif!important;font-weight:800!important;font-size:30px!important;font-style:normal!important;text-transform:uppercase}
    ${P} .dash-hero-avatar{background:#fff!important;color:#0e1b2d!important;border:3px solid #e0135c!important}
    ${P} .dash-btn--primary{background:#e0135c!important;border-color:#e0135c!important;color:#fff!important;border-radius:9px!important}
    ${P} .dash-btn--outline{border:1px solid #cfd7e2!important;border-radius:9px!important;color:#101b2e;background:#fff!important}
    ${P} .dash-hero .dash-btn--outline{background:transparent!important;border-color:rgba(255,255,255,.45)!important}
    ${P} :is(.dash-card,.dash-stat,.dash-quick-btn){background:#fff!important;border:1px solid #e3e8ef!important;border-radius:12px!important;box-shadow:none!important;color:#101b2e!important}
    ${P} :is(.dash-grid,.dash-actions-grid,.dash-stats-row){gap:14px!important}
    ${P} .dash-card-title{font-family:Montserrat,sans-serif!important;font-weight:700!important;font-style:normal!important;text-transform:none!important;font-size:17px!important;color:#101b2e!important;border:0!important}
    ${P} .dash-card-title::before{display:none!important}
    ${P} .dash-grid{align-items:start}
    ${P} #mrec-cards{max-height:420px;overflow:auto}
    ${P} .dash-stat-val{font-family:Montserrat,sans-serif!important;font-weight:800!important;color:#101b2e!important}

    /* messaggi */
    ${P} .comp-section:has(.msg-layout){max-width:none!important;margin:0!important;padding:0!important}
    ${P} .msg-layout{grid-template-columns:360px minmax(0,1fr)!important;height:min(72vh,720px)!important;background:#fff!important;border:1px solid #e3e8ef!important;border-radius:12px!important;overflow:hidden}
    ${P} :is(.msg-inbox-panel,.msg-thread-panel,.msg-inbox-head,.msg-thread-head){background:#fff!important;border-color:#e3e8ef!important}
    ${P} .msg-inbox-head{font-family:Montserrat,sans-serif!important;font-weight:700!important}
    ${P} .msg-conv-avatar{background:#dde3ec!important;color:#0e1b2d!important}
    ${P} :is(.msg-conv-item.active,.msg-conv-item:hover){background:#fde8f0!important}
    ${P} .msg-conv-badge{background:#e0135c!important;color:#fff!important}
    ${P} .msg-thread-body{background:#f3f5f8!important}
    ${P} .msg-bubble-wrap.received .msg-bubble{background:#fff!important;color:#101b2e!important;border:1px solid #e3e8ef!important}
    ${P} .msg-bubble-wrap.sent .msg-bubble{background:#e0135c!important;color:#fff!important}
    @media (max-width:700px){${P} .msg-layout{grid-template-columns:minmax(0,1fr)!important}}

    /* articoli: elenco a tre colonne, il primo in evidenza */
    ${P} .hx-wrap:has(.ar-list),${P} .hx-wrap:has(.ar-art){max-width:none!important;padding:0!important;margin:0!important}
    ${P} .hx-wrap .rs-head:has(+ .ar-list),${P} .hx-wrap .rs-head:has(+ .hx-none){display:none!important}
    ${P} .ar-list{display:grid!important;grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:14px!important}
    ${P} .ar-card{display:flex!important;flex-direction:column!important;align-items:stretch!important;background:#fff!important;border:1px solid #e3e8ef!important;border-radius:12px!important;overflow:hidden;padding:0!important;color:#101b2e!important}
    ${P} .ar-card:hover{border-color:#e0135c!important}
    ${P} .ar-card :is(img,.ar-ph){width:100%!important;height:auto!important;aspect-ratio:16/9;object-fit:cover;background:#dde3ec;border-radius:0!important}
    ${P} .ar-card .ar-t{padding:12px 16px 16px;display:flex;flex-direction:column;gap:6px}
    ${P} .ar-card b{font-family:Montserrat,sans-serif!important;font-size:17px!important;line-height:1.3}
    ${P} .ar-card:first-child{grid-column:span 2;grid-row:span 2}
    ${P} .ar-card:first-child b{font-size:26px!important}
    ${P} .ar-art{max-width:none!important;background:#fff!important;border:1px solid #e3e8ef!important;border-radius:12px!important;padding:28px max(16px,calc((100% - 820px)/2))!important}
    ${P} .ar-art :is(h1){font-size:34px!important;text-transform:none}
    ${P} .ar-art :is(p,figcaption){font-size:17px;line-height:1.6;color:#101b2e}
    ${P} .ar-art img{width:100%;border-radius:10px}
    @media (max-width:900px){${P} .ar-list{grid-template-columns:minmax(0,1fr)!important}${P} .ar-card:first-child{grid-column:auto;grid-row:auto}}
    ${P} .n-vantaggi :is(p,b,li,h2,span){font-style:normal}
    html.n-pagina-sito #app{padding-top:0!important;margin-top:0!important}
    html.n-pagina-sito.n-con-apertura main{padding-top:14px!important}
    html.n-pagina-sito.n-con-apertura main>*{margin-top:0!important;padding-top:0!important}
    html.n-pagina-sito.n-con-apertura main>.auth-wrap>*{margin-top:0!important}
    ${P} .auth-brand{display:none!important}
    ${P} .auth-card{background:#fff!important;border:1px solid #e3e8ef!important;border-radius:12px!important;box-shadow:none!important;color:#101b2e!important}
    ${P} .auth-card :is(h1,h2,h3,.auth-title,label,strong,b){color:#101b2e!important}
    ${P} .auth-card :is(p,small,.auth-sub,.auth-divider span){color:#61708a!important}
    ${P} .auth-card button:not(.auth-btn){background:#fff!important;color:#101b2e!important;border-color:#d5dce6!important}
    ${P} .auth-card button:not(.auth-btn) :is(b,strong,span,div){color:#101b2e!important}
    ${P} :is(input,select,textarea):not([type=checkbox]):not([type=radio]){background:#fff!important;color:#101b2e!important;border:1px solid #d5dce6!important;border-radius:8px!important}
    ${P} :is(.btn-primary,.auth-btn,button[type=submit]){background:#e0135c!important;border-color:#e0135c!important;color:#fff!important;border-radius:9px!important;font-weight:700!important}
    ${P} .auth-btn.auth-btn-secondary{background:#fff!important;color:#e0135c!important;border:1px solid #e0135c!important}
    ${P} thead th{background:#fff!important;color:#61708a!important;font-size:12px!important;letter-spacing:.05em;text-transform:uppercase}

    /* testate di pagina: la stessa fascia scura delle altre pagine */
    ${P} .pg-header,html.n-pagina-sito[data-n=cerca] main .cerca-page>h1{box-sizing:border-box;margin:0 0 14px!important;padding:22px 24px!important;border:0!important;border-radius:14px;
      background:${FASCIA}!important}
    ${P} .pg-header :is(h1,.pg-title){color:#fff!important;margin:0!important;font-size:clamp(24px,3.4vw,40px)!important;line-height:1.1!important}
    ${P} .pg-header .pg-title span{color:#fff!important;-webkit-text-fill-color:#fff}
    ${P} .pg-header+div:not([class]){color:#101b2e!important;font:700 17px Montserrat,sans-serif!important;margin:0 0 12px!important}
    ${P} .section-header{display:flex;align-items:center;gap:10px;margin:22px 0 10px!important;border:0!important}
    ${P} .section-header .section-title::before{display:none!important}
    ${P} .si-story-card::before{background:#e0135c!important}
    ${P} .si-story-value,${P} .si-story-value *{font-family:Montserrat,sans-serif!important;font-weight:800!important;font-style:normal!important}
    ${P} .stats-intel-section{background:none!important;border:0!important;padding:0!important}
    ${P} .stats-intel-lead{background:#fff!important;border:1px solid #e3e8ef!important;border-radius:12px!important;max-width:none!important}

    /* forma */
    ${F} main>div:first-child:has(a){padding:0!important;background:none!important;margin-bottom:8px!important}
    ${F} main .section-header{margin:0 0 6px!important;padding:22px 24px!important;border-radius:14px;background:${FASCIA}!important}
    ${F} main .section-header .section-title{color:#fff!important;font-size:clamp(22px,3vw,34px)!important;font-weight:800!important;text-transform:uppercase!important}
    ${F} main .section-header .badge-cat{background:#e0135c!important;border-color:#e0135c!important;color:#fff!important}
    ${F} main .section-header .section-line{display:none!important}
    ${F} main .results-table-wrap{overflow-x:auto}

    /* cerca */
    html.n-pagina-sito[data-n=cerca] main .cerca-page{max-width:none!important;padding:0!important;margin:0!important}
    html.n-pagina-sito[data-n=cerca] main .cerca-page>h1{color:#fff!important}
    html.n-pagina-sito[data-n=cerca] main .cerca-page>form{background:#fff;border:1px solid #e3e8ef;border-radius:12px;padding:14px;margin:0 0 14px!important}

    /* regolamento e privacy: testo su tutta la larghezza */
    html.n-pagina-sito:is([data-n=privacy],[data-n=regolamento]) main>.pg-header~div{max-width:none!important;margin-left:0!important;margin-right:0!important}
    html.n-pagina-sito[data-n=privacy] main>.pg-header+div{background:#fff!important;border:1px solid #e3e8ef!important;border-radius:12px!important;padding:22px max(18px,calc((100% - 900px)/2))!important;color:#101b2e!important;font:16px/1.6 'Source Sans 3',sans-serif!important}
    html.n-pagina-sito[data-n=privacy] main :is(p,li,span){color:#101b2e}

    /* redazione: avviso per chi non e amministratore */
    html.n-pagina-sito[data-n=redazione] main .hx-wrap:has(>.hx-none:only-child){max-width:none!important;padding:0!important}
    html.n-pagina-sito[data-n=redazione] main .hx-none:only-child{background:#fff;border:1px solid #e3e8ef;border-radius:12px;padding:40px 20px;text-align:center;font-size:17px}

    /* statistiche della stagione: da pagina scura ai riquadri chiari, con la fascia in testa */
    ${P} .hd-wrap{--bg-primary:#f3f5f8;--bg-secondary:#f3f5f8;--bg-card:#fff;--bg-elevated:#f3f5f8;--text-primary:#101b2e;--text-secondary:#56657e;--text-muted:#61708a;--border-subtle:#e3e8ef;
      --hd-blue:#e0135c!important;--hd-blue-dim:#b70f4b!important;--hd-blue-rgb:224,19,92!important;padding:0!important;margin:0!important;max-width:none!important;background:none!important}
    ${P} .hd-inner{max-width:none!important;padding:0!important}
    ${P} .hd-hero{border-radius:14px;margin:0 0 14px;padding:22px 24px!important;border:0}
    ${P} .hd-hero-overlay{background:linear-gradient(100deg,rgba(14,27,45,.96) 0%,rgba(14,27,45,.82) 55%,rgba(224,19,92,.45) 100%)!important}
    ${P} .hd-hero-title,${P} .hd-hero-title span{color:#fff!important;-webkit-text-fill-color:#fff;text-transform:uppercase;font-size:clamp(24px,3.4vw,40px)!important}
    ${P} .hd-hero-title span{color:#ff6ea6!important;-webkit-text-fill-color:#ff6ea6}
    ${P} .hd-hero-eyebrow{color:#ff6ea6!important}
    ${P} .hd-hero :is(.hd-hero-sub,.hd-stat-lbl,.hd-stat-sub){color:#d5deed!important}
    ${P} .hd-hero .hd-stat-val{color:#fff!important}
    ${P} :is(.hd-card,.hd-live,.hd-quicklink,.hd-arch-card){background:#fff!important;border:1px solid #e3e8ef!important;border-radius:12px!important;box-shadow:none!important}
    ${P} .hd-card-title,${P} .hd-section-title{font-family:Montserrat,sans-serif!important;font-weight:700!important;font-size:14px!important;color:#101b2e!important}
    ${P} :is(.hd-gender-toggle,.hd-cat-toggle){background:#fff!important;border:1px solid #e3e8ef;flex-wrap:wrap}
    ${P} :is(.hd-gtbtn,.hd-ctbtn).active{color:#fff!important}`;
  document.head.appendChild(stile);

  // testata di pagina e, accanto ai moduli di accesso, a cosa serve l'account (solo funzioni che il sito ha davvero)
  const APERTURE = { login: ['Accedi', 'Il tuo account Italia Cycling Stats'], register: ['Registrati', 'Un account gratuito per seguire il ciclismo giovanile e dilettantistico'],
    'reset-password': ['Reimposta password', 'Scegli una nuova password'], 'completa-profilo': ['Completa il profilo', 'Ancora pochi dati'],
    redazione: ['Redazione', 'Area riservata'], messaggi: ['Messaggi', 'Le tue conversazioni con atleti, squadre e fotografi'], articoli: ['Articoli', 'Campionati, stagioni e protagonisti del ciclismo giovanile e dilettantistico'] };
  const admin = () => typeof authUser === 'function' && authUser()?.role === 'admin';   // l'amministrazione resta com'e
  const aperta = nome => (nome === 'redazione' && admin() ? null : APERTURE[nome]);
  const apertura = nome => { const a = aperta(nome); return a ? `<style>.apertura{margin:16px auto 0;max-width:1408px;width:calc(100% - 32px);box-sizing:border-box;border-radius:14px;color:#fff;padding:22px 24px;
    background:linear-gradient(115deg,transparent 62%,rgba(224,19,92,.55) 62% 70%,transparent 70%),linear-gradient(120deg,#0e1b2d,#172a45)}.apertura h1{margin:0;font:800 clamp(24px,3.4vw,40px)/1.1 Montserrat,system-ui,sans-serif;text-transform:uppercase}.apertura p{margin:6px 0 0;color:#d5deed;font-weight:600}</style><section class="apertura"><h1>${a[0]}</h1><p>${a[1]}</p></section>` : ''; };
  const VANTAGGI = `<h2>Con un account puoi</h2><ul><li><b>Seguire atleti e squadre</b>Ricevi un avviso quando ci sono nuovi risultati.</li><li><b>Collegare la tua scheda</b>Atleti, genitori e squadre aggiornano foto e profili social.</li>
    <li><b>Aggiungere foto e video</b>Le immagini delle gare compaiono nelle schede dei corridori.</li><li><b>Scrivere messaggi</b>Contatta atleti, squadre e fotografi iscritti.</li></ul>`;
  function vantaggi() {
    const w = document.querySelector('main .auth-wrap');
    if (!w || w.querySelector('.n-vantaggi')) return;
    const d = document.createElement('div'); d.className = 'n-vantaggi'; d.innerHTML = VANTAGGI; w.appendChild(d);
  }

  function chiudi() {
    if (!ospite) return;
    ospite.remove(); ospite = radice = null; quale = '';
    document.documentElement.classList.remove('n-pagina-sito', 'n-con-apertura');
    delete document.documentElement.dataset.n;
    if (!chiaro) document.body.classList.remove('light-mode');
  }
  function controlla() {
    const p = percorso();
    const persa = !!document.querySelector('main .not-found');
    if (!PAGINE.test(p) && !persa) return chiudi();
    if (typeof globalData === 'undefined' || !globalData || !document.querySelector('main')) return;
    const nome = persa ? 'non-trovata' : p.split('/')[1];
    if (!ospite) {
      chiaro = document.body.classList.contains('light-mode');
      ({ ospite, radice } = window.ICSN.crea('n-sito-pagina', [], 'Carico…'));
      radice.addEventListener('click', ev => window.ICSN.clic(ev, radice));
      document.documentElement.classList.add('n-pagina-sito');
      window.scrollTo(0, 0);
    }
    if (!document.body.classList.contains('light-mode')) document.body.classList.add('light-mode');   // tema chiaro del sito
    document.documentElement.dataset.n = nome;
    if (quale !== nome) {
      quale = nome;
      radice.getElementById('corpo').innerHTML = `<style>.radice{min-height:0!important}</style>${window.ICSN.testata(nome === 'record' ? 'statistiche' : nome)}${apertura(nome)}`;
      if (NOMI[nome]) document.title = NOMI[nome] + ' · ICS';
    }
    document.documentElement.classList.toggle('n-con-apertura', !!aperta(nome) || nome === 'profilo');
    if (/^(login|register|reset-password|completa-profilo)$/.test(nome)) vantaggi();
  }
  const app_ = document.getElementById('app');
  if (app_) new MutationObserver(() => controlla()).observe(app_, { childList: true });
  addEventListener('popstate', controlla); addEventListener('hashchange', controlla);
  setInterval(controlla, 500);
  controlla();
})();
