/* ============================================================
   ICS — Road to Pro: gli italiani che passano nelle squadre UCI, anno per anno
   (Continental, ProTeam, WorldTeam): da quale squadra arrivano e dove vanno.
   Dati: data/road-to-pro.json, generato da scripts/build_road_to_pro.py partendo
   dall'incrocio dei registri UCI con lo storico ICS (cartella road-to-pro, locale).
   ============================================================ */
'use strict';

(function () {
  const LIV = { WT: 'WorldTeam', PRO: 'ProTeam', CT: 'Continental' };
  const ORDINE = ['WT', 'PRO', 'CT'];
  // la stagione e quella che finisce: chi la chiude da dilettante (o in una squadra di livello piu basso)
  // e l'anno dopo corre in una squadra UCI di livello piu alto; gli stagisti sono in prova a fine stagione
  const RANGO = { CT: 1, PRO: 2, WT: 3 };
  const TIPI = [['', 'Tutti i passaggi', 'dai dilettanti e chi sale di livello'], ['p', 'Passano nelle UCI', 'dai dilettanti a una squadra UCI'], ['g', 'Salgono di livello', 'già in una UCI, salgono a ProTeam o WorldTeam'], ['s', 'Stagisti', 'in prova a fine stagione']];
  const st = { anno: null, g: 'M', t: '', l: '' };
  let dati = null;

  const stile = `
  .rtp{max-width:1180px;margin:0 auto;color:#101b2e;font-family:'Source Sans 3',system-ui,sans-serif}
  .rtp-testa{background:linear-gradient(115deg,transparent 62%,rgba(224,19,92,.55) 62% 70%,transparent 70%),linear-gradient(120deg,#0e1b2d,#172a45);color:#fff;border-radius:14px;padding:26px 24px;margin-bottom:14px}
  #app .rtp .rtp-testa h1{margin:0;font:800 32px Montserrat,sans-serif;text-transform:uppercase;letter-spacing:.5px;color:#fff!important}
  .rtp-testa p{margin:6px 0 0;color:#d5deed;font-size:16px;max-width:640px}
  .rtp-barra{display:flex;flex-wrap:wrap;gap:10px;align-items:center;background:#fff;border:1px solid #e3e8ef;border-radius:12px;padding:12px;margin-bottom:14px}
  .rtp-barra select{font:700 15px 'Source Sans 3',sans-serif;padding:8px 12px;border:1px solid #cfd7e2;border-radius:9px;background:#fff;color:#101b2e}
  .rtp-seg{display:flex;border:1px solid #cfd7e2;border-radius:9px;overflow:hidden}
  .rtp-seg button{font:600 14px 'Source Sans 3',sans-serif;padding:8px 12px;border:0;background:#fff;color:#101b2e;cursor:pointer}
  .rtp-seg button+button{border-left:1px solid #cfd7e2}
  .rtp-seg button[aria-pressed=true]{background:#0e1b2d;color:#fff}
  .rtp-tipi{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:14px}
  .rtp-tipi button{text-align:left;background:#fff;border:1px solid #e3e8ef;border-radius:12px;padding:12px 14px;cursor:pointer;color:#101b2e}
  .rtp-tipi button b{display:block;font:700 16px Montserrat,sans-serif}
  .rtp-tipi button small{color:#61708a;font-size:13px}
  .rtp-tipi button span{float:right;font:800 22px Montserrat,sans-serif;color:#e0135c}
  .rtp-tipi button[aria-pressed=true]{border-color:#e0135c;box-shadow:inset 0 0 0 1px #e0135c}
  .rtp-griglia{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:14px;align-items:start}
  .rtp-card{background:#fff;border:1px solid #e3e8ef;border-radius:12px;padding:14px 16px;margin-bottom:14px}
  .rtp .rtp-card h2{margin:0 0 10px;font:700 17px Montserrat,sans-serif;display:flex;align-items:center;gap:8px}
  .rtp-card h2 small{margin-left:auto;font:600 13px 'Source Sans 3',sans-serif;color:#61708a}
  .rtp-liv{display:inline-block;font:800 11px Montserrat,sans-serif;letter-spacing:.4px;padding:3px 7px;border-radius:6px;color:#fff;vertical-align:middle}
  .rtp-liv.WT{background:#e0135c}.rtp-liv.PRO{background:#1f4e8c}.rtp-liv.CT{background:#4a5b74}.rtp-liv.CLUB{background:#8a97ab}
  .rtp-riga{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1.4fr);gap:4px 14px;padding:10px 0;border-top:1px solid #eef1f5}
  .rtp-riga:first-of-type{border-top:0}
  .rtp-nome{font-weight:700;font-size:16px}
  .rtp-nome a{color:#101b2e;text-decoration:none}.rtp-nome a:hover{color:#e0135c}
  .rtp-nome small{display:block;font-weight:400;color:#61708a;font-size:13px}
  .rtp-strada{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:14px}
  .rtp-strada .da{color:#61708a}
  .rtp-strada .fr{color:#e0135c;font-weight:800}
  .rtp-strada .a{font-weight:700}
  .rtp-vivai ol{margin:0;padding:0;list-style:none}
  .rtp-vivai li{display:flex;gap:10px;padding:7px 0;border-top:1px solid #eef1f5;font-size:14px}
  .rtp-vivai li:first-child{border-top:0}
  .rtp-vivai li b{margin-left:auto;font:800 15px Montserrat,sans-serif}
  .rtp-num{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;text-align:center}
  .rtp-num div{border:1px solid #eef1f5;border-radius:10px;padding:10px 4px}
  .rtp-num b{display:block;font:800 26px Montserrat,sans-serif}
  .rtp-num small{color:#61708a;font-size:12px}
  .rtp-nota{color:#61708a;font-size:13px;line-height:1.45}
  .rtp-vuoto{color:#61708a;padding:8px 0}
  .rtp-ann{display:inline-block;margin-left:6px;font:700 11px 'Source Sans 3',sans-serif;color:#9a5b00;background:#fff4e0;border-radius:5px;padding:1px 6px;text-decoration:none;vertical-align:middle}
  .rtp-via{margin-left:6px;border:0;background:none;color:#b3261e;font-weight:800;cursor:pointer;font-size:15px}
  .rtp-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
  .rtp-form label{display:flex;flex-direction:column;gap:3px;font-size:13px;color:#61708a}
  .rtp-form input,.rtp-form select{font:15px 'Source Sans 3',sans-serif;padding:7px 9px;border:1px solid #cfd7e2;border-radius:8px;color:#101b2e;background:#fff}
  .rtp-form .largo{grid-column:1/-1}
  .rtp-form button{grid-column:1/-1;font:700 15px Montserrat,sans-serif;padding:10px;border:0;border-radius:9px;background:#e0135c;color:#fff;cursor:pointer}
  .rtp-esito{grid-column:1/-1;font-size:14px;margin:0}
  @media (max-width:900px){.rtp-griglia{grid-template-columns:minmax(0,1fr)}.rtp-tipi{grid-template-columns:repeat(2,minmax(0,1fr))}.rtp-tipi button span{font-size:18px}}
  @media (max-width:600px){#app .rtp .rtp-testa h1{font-size:26px!important}.rtp-seg{flex:1 1 100%}.rtp-seg button{flex:1;padding:8px 4px;font-size:13px}.rtp-riga{grid-template-columns:minmax(0,1fr)}.rtp-barra{gap:8px}.rtp-barra select{flex:1}}`;

  const filtrate = (t = st.t) => dati.righe.filter(r => r.sz === st.anno && r.g === st.g && (t ? r.t === t : r.t !== 's'));
  const admin = () => { try { return authUser()?.role === 'admin'; } catch (_) { return false; } };
  // ufficiali: registri UCI; annunciati: dai giornali (file) e inseriti a mano dall'admin (server)
  let ufficiali = [], annunciati = [], esclusi = new Set(), manuali = { righe: [], nascosti: [] };
  function prepara() {
    const chiave = r => r.a + '|' + (r.id || r.n.toLowerCase());
    // righe UCI sbagliate, tolte a mano nel file degli annunciati ("anno|ID")
    const uff = ufficiali.filter(r => !esclusi.has(r.a + '|' + r.id));
    const noti = new Set(uff.map(chiave));
    const nascosti = new Set(manuali.nascosti || []);
    // un passaggio annunciato sparisce da solo quando arriva nei registri UCI di quell'anno
    const ann = [...annunciati, ...(manuali.righe || [])].filter(r => !nascosti.has(r.k) && !noti.has(chiave(r))).map(r => ({ ...r, ann: 1 }));
    const righe = [...uff, ...ann]
      // i cambi di squadra allo stesso livello (o verso il basso) non sono passaggi
      .filter(r => r.t !== 'g' || (RANGO[r.l] > (RANGO[r.dl] || 9)))
      .map(r => ({ ...r, sz: r.t === 's' ? r.a : r.a - 1 }));
    righe.sort((a, b) => (b.a - a.a) || (RANGO[b.l] - RANGO[a.l]) || a.n.localeCompare(b.n));
    dati.righe = righe;
  }
  async function caricaManuali() {
    try { const r = await fetch(`${API_BASE}/public/road-to-pro`, { cache: 'no-store' }); if (r.ok) manuali = await r.json(); } catch (_) { /* senza server restano gli altri */ }
  }

  function riga(r) {
    const nome = r.id ? `<a href="/atleta/${esc(r.id)}">${esc(r.n)}</a>` : esc(r.n);
    const sotto = r.t === 's' ? 'stagista' : r.max && r.max !== r.l ? `poi ${LIV[r.max]}` : '';
    const da = r.da ? `<span class="da">${esc(r.da)}${r.dl ? ` <span class="rtp-liv ${r.dl}" title="${LIV[r.dl]}">${r.dl}</span>` : r.t === 'p' ? ` <span class="rtp-liv CLUB" title="Società dilettantistica o juniores">CLUB</span>` + (r.dy && r.dy !== r.sz ? ` (ultima su ICS: ${r.dy})` : '') : r.dy && r.dy !== r.sz ? ` (ultima su ICS: ${r.dy})` : ''}</span><span class="fr" aria-label="passa a">→</span>` : '';
    const ann = r.ann ? (r.f ? `<a class="rtp-ann" href="${esc(r.f)}" target="_blank" rel="noopener nofollow" title="Fonte dell'annuncio">annunciato ↗</a>` : '<span class="rtp-ann">annunciato</span>') + (admin() && r.k ? `<button type="button" class="rtp-via" data-via="${esc(r.k)}" title="Togli questo passaggio" aria-label="Togli">×</button>` : '') : '';
    return `<div class="rtp-riga"><div class="rtp-nome">${nome}${ann}${sotto ? `<small>${esc(sotto)}</small>` : ''}</div>
      <div class="rtp-strada">${da}<span class="a">${esc(r.s)} <span class="rtp-liv ${r.l}" title="${LIV[r.l]}">${r.l}</span></span></div></div>`;
  }

  function disegna() {
    const box = document.getElementById('rtp-corpo');
    if (!box) return;
    const anni = [...new Set(dati.righe.map(r => r.sz))].sort((a, b) => b - a);
    const ultimo = Math.max(...ufficiali.filter(r => r.t !== 's').map(r => r.a));
    const tutte = filtrate(), l = st.l ? tutte.filter(r => r.l === st.l) : tutte;
    const conta = t => filtrate(t).length;
    const vivai = new Map();
    filtrate('p').forEach(r => { if (r.da) vivai.set(r.da, (vivai.get(r.da) || 0) + 1); });
    const topVivai = [...vivai].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10);
    const perLiv = ORDINE.map(k => [k, l.filter(r => r.l === k)]).filter(x => x[1].length);
    box.innerHTML = `
      <div class="rtp-barra">
        <select id="rtp-anno" aria-label="Stagione">${anni.map(a => `<option value="${a}"${a === st.anno ? ' selected' : ''}>Fine stagione ${a}</option>`).join('')}</select>
        <div class="rtp-seg" role="group" aria-label="Genere">${[['M', 'Uomini'], ['F', 'Donne']].map(([k, n]) => `<button type="button" data-g="${k}" aria-pressed="${st.g === k}">${n}</button>`).join('')}</div>
        <div class="rtp-seg" role="group" aria-label="Livello">${[['', 'Tutti'], ...ORDINE.map(k => [k, LIV[k]])].map(([k, n]) => `<button type="button" data-l="${k}" aria-pressed="${st.l === k}">${n}</button>`).join('')}</div>
      </div>
      <div class="rtp-tipi">${TIPI.map(([k, n, d]) => `<button type="button" data-t="${k}" aria-pressed="${st.t === k}"><span>${conta(k)}</span><b>${n}</b><small>${d}</small></button>`).join('')}</div>
      <div class="rtp-griglia">
        <div>${perLiv.length ? perLiv.map(([k, rr]) => `<section class="rtp-card"><h2><span class="rtp-liv ${k}">${k}</span> ${st.t === 's' ? 'Stagisti in ' + LIV[k] : LIV[k] + ' nel ' + (st.anno + 1)}<small>${rr.length} ${rr.length === 1 ? 'corridore' : 'corridori'}</small></h2>${rr.map(riga).join('')}</section>`).join('')
          : `<section class="rtp-card"><p class="rtp-vuoto">Nessun corridore per questa scelta.</p></section>`}
          ${st.anno >= ultimo && st.t !== 's' ? `<section class="rtp-card"><p class="rtp-nota" style="margin:0">Le squadre ${st.anno + 1} saranno ufficiali quando l'UCI pubblica gli organici, di solito a gennaio. Fino ad allora qui ci sono i passaggi già annunciati (segnati «annunciato», con la fonte), che poi lasciano il posto a quelli dei registri.</p></section>` : ''}
          ${admin() ? formAdmin() : ''}</div>
        <aside>
          <section class="rtp-card"><h2>Fine ${st.anno} → ${st.anno + 1}</h2>
            <div class="rtp-num">${ORDINE.map(k => `<div><b>${tutte.filter(r => r.l === k).length}</b><small>${LIV[k]}</small></div>`).join('')}</div>
            <p class="rtp-nota" style="margin:10px 0 0">${TIPI.find(x => x[0] === st.t)[1]}, ${st.g === 'M' ? 'uomini' : 'donne'}.</p></section>
          ${topVivai.length ? `<section class="rtp-card rtp-vivai"><h2>Da dove arrivano<small>fine ${st.anno}</small></h2><ol>${topVivai.map(([n, c]) => `<li><span>${esc(n)}</span><b>${c}</b></li>`).join('')}</ol></section>` : ''}
          <section class="rtp-card"><h2>Come leggere</h2><p class="rtp-nota">Per ogni stagione, gli italiani che alla fine dell'anno passano: a sinistra della freccia la squadra con cui hanno corso, a destra quella dell'anno dopo e il suo livello. «Passano nelle UCI» sono i dilettanti che entrano per la prima volta in una squadra UCI (per gli anni più vecchi i registri possono avere lacune); «Salgono di livello» chi era già in una Continental o in una ProTeam e sale. Chi cambia squadra restando allo stesso livello non compare. Il nome porta alla scheda solo quando siamo sicuri che sia la stessa persona.</p>
            <p class="rtp-nota">Fonte: registri squadre UCI, incrociati con lo storico ICS; i passaggi «annunciati» vengono dai giornali, con il link alla notizia. Aggiornato al ${esc(new Date(dati.aggiornato).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' }))}.</p></section>
        </aside>
      </div>`;
  }

  function formAdmin() {
    const sel = (nome, voci, v) => `<select name="${nome}">${voci.map(([k, n]) => `<option value="${k}"${k === v ? ' selected' : ''}>${n}</option>`).join('')}</select>`;
    return `<section class="rtp-card"><h2>Aggiungi un passaggio<small>solo admin</small></h2>
      <form class="rtp-form" id="rtp-form" autocomplete="off">
        <label class="largo">Corridore (Cognome Nome)<input name="n" required maxlength="80"></label>
        <label>Squadra di partenza<input name="da" maxlength="80"></label>
        <label>Livello di partenza${sel('dl', [['', 'Dilettanti / club'], ['CT', 'Continental'], ['PRO', 'ProTeam']], '')}</label>
        <label>Squadra di arrivo<input name="s" required maxlength="80"></label>
        <label>Livello di arrivo${sel('l', [['WT', 'WorldTeam'], ['PRO', 'ProTeam'], ['CT', 'Continental']], 'PRO')}</label>
        <label>Stagione di arrivo<input name="a" type="number" min="2000" max="2100" value="${st.anno + 1}"></label>
        <label>Genere${sel('g', [['M', 'Uomini'], ['F', 'Donne']], st.g)}</label>
        <label>Tipo${sel('t', [['', 'Passaggio'], ['s', 'Stagista']], '')}</label>
        <label>Id scheda ICS (facoltativo)<input name="ics" maxlength="80" placeholder="ROSSI_MARIO"></label>
        <label class="largo">Fonte (link all'annuncio, facoltativo)<input name="f" type="url" maxlength="300" placeholder="https://"></label>
        <button type="submit">Aggiungi</button><p class="rtp-esito" id="rtp-esito" role="status"></p>
      </form></section>`;
  }
  async function aggiungi(form) {
    const v = Object.fromEntries(new FormData(form));
    v.id = v.ics; delete v.ics;   // il campo non si chiama "id": coprirebbe l'id del modulo
    const esito = document.getElementById('rtp-esito');
    // tipo: stagista, oppure dai dilettanti (p) o da una squadra UCI che sale (g)
    v.t = v.t === 's' ? 's' : v.dl ? 'g' : 'p';
    if (v.t === 'g' && RANGO[v.l] <= RANGO[v.dl]) { esito.textContent = 'Il livello di arrivo deve essere più alto di quello di partenza.'; return; }
    try {
      await apiCall('/admin/road-to-pro', { method: 'POST', body: v });
      await caricaManuali(); prepara(); st.anno = +v.a - (v.t === 's' ? 0 : 1); disegna();
      const e2 = document.getElementById('rtp-esito'); if (e2) e2.textContent = 'Aggiunto.';
    } catch (e) { esito.textContent = 'Non salvato: ' + (e.message || e); }
  }
  async function togli(k) {
    if (!confirm('Togliere questo passaggio dalla pagina?')) return;
    try { await apiCall('/admin/road-to-pro/' + encodeURIComponent(k), { method: 'DELETE' }); await caricaManuali(); prepara(); disegna(); }
    catch (e) { alert('Non riuscito: ' + (e.message || e)); }
  }

  window.renderRoadToPro = async function () {
    setPage('<div class="loading-bar"></div>');
    setPageMeta('Road to Pro: gli italiani che passano professionisti', 'Anno per anno, i corridori italiani che passano in una squadra UCI (Continental, ProTeam, WorldTeam): da quale squadra arrivano e dove vanno.');
    try {
      if (!dati) {
        const [u, a] = await Promise.all([loadJson('data/road-to-pro.json'), loadJson('data/road-to-pro-annunciati.json').catch(() => ({ righe: [] })), caricaManuali()]);
        dati = { aggiornato: u.aggiornato, righe: [] };
        ufficiali = u.righe || []; annunciati = (a && a.righe) || []; esclusi = new Set((a && a.esclusi) || []);
      } else await caricaManuali();
      prepara();
    } catch (_) { setPage('<div class="hx-wrap"><div class="hx-none">Road to Pro non disponibile in questo momento.</div></div>'); return; }
    // si apre sull'ultima stagione che ha dei passaggi (anche solo annunciati)
    if (!st.anno) st.anno = Math.max(...dati.righe.filter(r => r.t !== 's').map(r => r.sz));
    setPage(`<style>${stile}</style><div class="rtp">
      <header class="rtp-testa"><h1>Road to Pro</h1><p>Chi alla fine della stagione passa professionista: da quale squadra parte, dove arriva e a che livello.</p></header>
      <div id="rtp-corpo"></div></div>`);
    disegna();
    const box = document.getElementById('rtp-corpo');
    box.addEventListener('change', ev => { if (ev.target.id === 'rtp-anno') { st.anno = +ev.target.value; disegna(); } });
    box.addEventListener('submit', ev => { if (ev.target.matches('form.rtp-form')) { ev.preventDefault(); aggiungi(ev.target); } });
    box.addEventListener('click', ev => {
      const b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.via) return togli(b.dataset.via);
      if (b.dataset.g) st.g = b.dataset.g;
      else if (b.dataset.t) st.t = b.dataset.t;
      else if ('l' in b.dataset) st.l = b.dataset.l;
      else return;
      disegna();
    });
  };
})();
