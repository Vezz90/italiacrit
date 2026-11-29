/* ICS - finestre che si aprono sopra le pagine (condividi, carica foto/video/ordine d'arrivo, visualizzatori,
   notifiche, cookie, «Entra nel gruppo», pagina non trovata): stessi colori, caratteri e riquadri della scheda atleta.
   Cambia solo l'aspetto: finestre e comandi restano quelli del sito. L'amministrazione resta com'e (anteprima locale). */
(function () {
  'use strict';
  const H = 'html:not(.n-admin)';
  const FINESTRE = `${H} :is(#modal-overlay,#share-overlay,#notif-panel,.video-modal-overlay,#live-player,#ics-cookie-banner,#ics-join-popup)`;
  const TIT = "Montserrat,system-ui,sans-serif", TESTO = "'Source Sans 3',system-ui,sans-serif";
  const stile = document.createElement('style');
  stile.id = 'n-finestre';
  stile.textContent = `
  ${FINESTRE},${H} main .not-found{--accent:#e0135c;--red-hot:#e0135c;--red-deep:#b70f4b;--border-active:rgba(224,19,92,.35);--bg-primary:#fff;--bg-card:#fff;--bg-elevated:#f3f5f8;
    --text-primary:#101b2e;--text-secondary:#56657e;--text-muted:#61708a;--border-subtle:#e3e8ef;--yellow-race:#e0135c;--r-sm:8px;--r-md:10px;--r-lg:12px;
    --font-display:${TIT};--font-heading:${TIT};--font-body:${TESTO}}
  ${FINESTRE},${FINESTRE} :is(div,span,p,a,b,strong,small,button,input,select,textarea,label,li){font-family:${TESTO}!important;letter-spacing:0}
  ${H} :is(#modal-overlay,#share-overlay,.video-modal-overlay){background:rgba(14,27,45,.72)!important;color:#101b2e}

  /* caricamenti e moduli: riquadro bianco con il titolo come nelle pagine */
  ${H} #modal-overlay>div{border-radius:14px!important;box-shadow:0 24px 70px rgba(5,12,24,.45)!important;border:0;color:#101b2e}
  ${H} #modal-overlay>div:not([style*="background:#000"]){background:#fff!important}
  ${H} #modal-overlay :is(h2,h3,strong:first-child){font-family:${TIT}!important;font-style:normal!important;color:#101b2e}
  ${H} #modal-overlay :is(input:not([type=checkbox]):not([type=radio]):not([type=range]),select,textarea){background:#fff!important;color:#101b2e!important;border:1px solid #d5dce6!important;border-radius:8px!important}
  ${H} #modal-overlay :is(input,select,textarea):focus,${H} #share-overlay textarea:focus{outline:2px solid rgba(224,19,92,.45);outline-offset:0;border-color:#e0135c!important}
  ${H} #modal-overlay input[type=range],${H} #share-overlay input[type=range],${H} #modal-overlay :is(input[type=checkbox],input[type=radio]){accent-color:#e0135c}

  /* condividi */
  ${H} .share-modal{background:#fff!important;border:0!important;border-radius:14px!important;box-shadow:0 24px 70px rgba(5,12,24,.45)!important;color:#101b2e}
  ${H} .share-modal-header{background:linear-gradient(115deg,transparent 70%,rgba(224,19,92,.55) 70% 80%,transparent 80%),linear-gradient(120deg,#0e1b2d,#172a45);border:0!important;border-radius:14px 14px 0 0}
  ${H} .share-modal-title{font-family:${TIT}!important;font-weight:800!important;color:#fff!important}
  ${H} .share-modal-close{color:#fff!important;border-color:rgba(255,255,255,.4)!important}
  ${H} .share-platforms{border-color:#e3e8ef!important}
  ${H} :is(.share-plat-btn,.share-format-btn){background:#fff!important;border:1px solid #e3e8ef!important;border-radius:10px!important;color:#56657e!important}
  ${H} :is(.share-plat-btn,.share-format-btn):is(.active,:hover){background:#fde8f0!important;border-color:#e0135c!important;color:#e0135c!important}
  ${H} .share-modal :is(.share-plat-label,.share-size-label){color:inherit}
  ${H} .share-size-label{color:#61708a!important}
  ${H} .share-preview-wrap{background:#f3f5f8!important;border-color:#e3e8ef!important}
  ${H} .share-action-btn{background:#fff;border:1px solid #d5dce6!important;border-radius:9px!important;color:#101b2e;font-weight:700!important;text-transform:none!important}
  ${H} .share-action-btn.share-action-download{background:#e0135c!important;border-color:#e0135c!important;color:#fff!important}
  ${H} .share-action-btn#share-ig-btn{color:#fff;border:0!important}

  /* video e dirette */
  ${H} :is(.video-modal-box,.live-player-box){background:#0e1b2d!important;border:0!important;border-radius:14px!important;box-shadow:0 24px 70px rgba(5,12,24,.55)!important;color:#fff;overflow:hidden}
  ${H} :is(.video-modal-title,.live-player-title){font-family:${TIT}!important;font-weight:700!important;font-style:normal!important;text-transform:none!important;color:#fff!important}
  ${H} :is(.video-modal-close,.live-player-close,.live-player-min,.live-player-expand){color:#fff!important;border-radius:8px!important}
  ${H} :is(.video-modal-close,.live-player-close,.live-player-min,.live-player-expand):hover{background:#e0135c!important}

  /* visualizzatore foto: fondo scuro, comandi come nelle pagine */
  ${H} #photo-lightbox{background:rgba(8,15,28,.95)!important;font-family:${TESTO}}
  ${H} #photo-lightbox :is(button,a,span,div){font-family:${TESTO}!important}
  ${H} #photo-lightbox button[style*="37,99,235"],${H} #photo-lightbox button[style*="37, 99, 235"]{background:#e0135c!important}

  /* notifiche */
  ${H} #notif-panel{background:#fff!important;border:1px solid #e3e8ef!important;border-radius:14px!important;box-shadow:0 18px 50px rgba(14,27,45,.24)!important;color:#101b2e;overflow-x:hidden}
  ${H} #notif-panel .notif-panel-head{font-family:${TIT}!important;font-weight:700!important;border-bottom:1px solid #e3e8ef!important;color:#101b2e}
  ${H} #notif-panel .notif-item{border-color:#e3e8ef!important}
  ${H} #notif-panel .notif-item:hover{background:#fde8f0!important}

  /* cookie e invito a iscriversi */
  ${H} #ics-cookie-banner{border:1px solid #e3e8ef!important;border-top:4px solid #e0135c!important;box-shadow:0 18px 50px rgba(14,27,45,.28)!important;font-size:15px!important}
  ${H} #ics-cookie-banner>div:first-child{font-family:${TIT}!important;font-size:17px}
  ${H} #ics-cookie-banner button{border-radius:9px!important;background:#fff!important;border:1px solid #cfd7e2!important}
  ${H} #ics-cookie-banner button:hover{border-color:#e0135c!important;color:#e0135c!important}
  ${H} #ics-join-popup{background:rgba(14,27,45,.72)!important}
  ${H} #ics-join-popup>div{background:#fff!important;color:#101b2e!important;border:0!important;border-radius:14px!important;font-family:${TESTO}!important}
  ${H} #ics-join-popup>div>div:first-child{height:6px!important;background:#e0135c}
  ${H} #ics-join-popup>div>div:first-child i{display:none}
  ${H} #ics-join-popup img{background:#0e1b2d;border-radius:12px;padding:12px 18px;height:76px!important;box-sizing:border-box}
  ${H} #ics-join-popup h3{font-family:${TIT}!important;font-weight:800!important;font-size:clamp(28px,7vw,34px)!important;line-height:1.1!important;text-transform:uppercase;color:#101b2e!important}
  ${H} #ics-join-popup :is(p,span){color:#56657e!important}
  ${H} #ics-join-popup a{color:#e0135c!important}
  ${H} #ics-join-popup #jp-si{background:#e0135c!important;border-radius:9px!important}
  ${H} #ics-join-popup :is(#jp-x,#jp-no){color:#61708a!important}

  /* pagina non trovata */
  ${H} main .not-found{box-sizing:border-box;max-width:1408px;width:calc(100% - 32px);margin:20px auto 40px;padding:56px 20px!important;border-radius:14px;color:#fff;text-align:center;
    background:linear-gradient(115deg,transparent 66%,rgba(224,19,92,.55) 66% 74%,transparent 74%),linear-gradient(120deg,#0e1b2d,#172a45)}
  ${H} main .not-found h2{font-size:64px!important;line-height:1.1!important;margin:0 0 8px}
  html:not(.n-admin) body main .not-found h2{font-family:${TIT}!important;font-weight:800!important;font-style:normal!important;color:#fff!important;-webkit-text-fill-color:#fff;background:none!important}
  ${H} main .not-found p{color:#d5deed!important;font-family:${TESTO}!important}
  ${H} main .not-found a{color:#fff!important;text-decoration:underline;font-weight:700}`;
  document.head.appendChild(stile);
  const percorso = () => location.hash.startsWith('#/') ? location.hash.slice(1) : location.pathname;
  const segna = () => document.documentElement.classList.toggle('n-admin', /^\/admin(\/|$)/.test(percorso().split('?')[0]));
  addEventListener('popstate', segna); addEventListener('hashchange', segna); setInterval(segna, 700); segna();
})();
