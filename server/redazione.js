'use strict';
// Redazione (PRIVATA, solo amministratori): registra la Redazione social e tiene i servizi che le servono.
//  - dati del sito (risultati dello scraper + inseriti a mano);
//  - chiamate all'AI con interruttore, limite mensile e registro dei consumi (tabella ai_usage);
//  - Ufficio Archivio: code di abbinamento e Archivista Squadre.
// Fino al 01/01/2027 qui si scrivevano anche articoli, radar notizie, ordini e reparto tech: tolti per scelta del proprietario.
const { senzaSuperate } = require('./manuali-superati');
const D = require('./redazione-dati');
const { rawQuery } = require('./db');
const fs = require('fs');
const path = require('path');

const MODEL = 'claude-sonnet-5';

module.exports = function registerRedazione(app, deps) {
  const { requireAdmin, getSupabase, SITE_URL } = deps;
  const sb = () => { const s = getSupabase(); if (!s) throw new Error('database non disponibile'); return s; };

  // ---------- dati del sito (GitHub Pages, con ripiego sui file del repository) ----------
  const _cache = {};
  async function getData(file) {
    const hit = _cache[file];
    if (hit && Date.now() - hit.ts < 10 * 60 * 1000) return hit.data;
    let data = null;
    try {
      const r = await fetch(`${SITE_URL}/data/${file}`, { signal: AbortSignal.timeout(15000) });
      if (r.ok) data = await r.json();
    } catch (_) { /* ripiego sul file locale */ }
    if (data == null) {
      try { data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', file), 'utf8')); } catch (_) { /* niente */ }
    }
    if (data == null) throw new Error('dati non disponibili: ' + file);
    _cache[file] = { data, ts: Date.now() };
    return data;
  }

  const shift = (iso, days) => new Date(Date.parse(iso + 'T12:00:00Z') + days * 86400000).toISOString().slice(0, 10);
  const today = () => new Date().toISOString().slice(0, 10);

  // ---------- risultati uniformi: scraper + inseriti a mano, numeri sicuri, senza doppioni (un solo punto d'accesso per tutte le funzioni giornalistiche) ----------
  const _ruCache = new Map();
  async function risultatiUniti({ da = null } = {}) {
    const chiave = da || '*', hit = _ruCache.get(chiave);
    if (hit && Date.now() - hit.t < 90 * 1000) return hit.v;
    const raw = ((await getData('results_raw.json')) || []).filter(r => !da || (r.data && String(r.data).slice(0, 10) >= da)), man = [];
    try {
      for (let from = 0; from < 30000; from += 1000) {
        let q = sb().from('manual_results').select('*'); if (da) q = q.gte('data', da);
        const { data, error } = await q.order('id').range(from, from + 999);
        if (error) throw new Error(error.message);
        man.push(...(data || [])); if (!data || data.length < 1000) break;
      }
    } catch (e) { console.warn('[redazione] risultati inseriti a mano non letti (si usa solo lo scraper):', e.message); }
    const v = D.uniscRisultati(raw, senzaSuperate(man));
    _ruCache.set(chiave, { t: Date.now(), v }); if (_ruCache.size > 12) _ruCache.delete(_ruCache.keys().next().value);
    return v;
  }
  function unisciBlocchi(blocks) {
    let out = '';
    for (const t of blocks) { if (/^\s*={3}[A-Z_]+={3}/.test(t) && out && !out.endsWith('\n')) out += '\n'; out += t; }
    return out;
  }
  // ---------- controllo dei costi: interruttori, limite mensile, registro dei consumi ----------
  // Impostazioni in kv_store ('redazione_ai_config'). Prezzi in dollari per milione di token: sono STIME da verificare sul listino Anthropic.
  const CFG_KEY = 'redazione_ai_config';
  const CFG_DEFAULT = { ai_attiva: true, limite_mensile_usd: 10, archivio_limite_mensile_usd: 54, archivio_auto: true, archivio_max_giorno: 40, prezzo_ricerca_usd: 0.01,
    prezzi: { 'claude-sonnet-5': { in: 3, out: 15 }, 'claude-haiku-4-5-20251001': { in: 1, out: 5 } } };
  let _cfg = null;
  async function getCfg(fresh) {
    if (_cfg && !fresh && Date.now() - _cfg.ts < 20000) return _cfg.v;
    let v = {};
    try { const { data } = await sb().from('kv_store').select('value').eq('key', CFG_KEY).maybeSingle(); v = (data && data.value) || {}; } catch (_) { /* valori predefiniti */ }
    const noti = Object.fromEntries(Object.entries(v).filter(([k]) => k in CFG_DEFAULT));          // le vecchie impostazioni degli articoli si lasciano cadere
    const out = { ...CFG_DEFAULT, ...noti, prezzi: { ...CFG_DEFAULT.prezzi, ...(v.prezzi || {}) } };
    _cfg = { v: out, ts: Date.now() };
    return out;
  }
  const meseOra = () => new Date().toISOString().slice(0, 7);
  // l'Ufficio Archivio ha un budget proprio (uso 'archivio_*'): non consuma il limite dei testi social e viceversa
  async function spesaMese() {
    const r = await rawQuery(`SELECT COALESCE(SUM(costo_usd),0)::float AS usd, COUNT(*)::int AS n FROM ai_usage WHERE mese=$1 AND esito='ok' AND uso NOT LIKE 'archivio%'`, [meseOra()]);
    return r.rows[0] || { usd: 0, n: 0 };
  }
  async function spesaArchivio() {
    const r = await rawQuery(`SELECT COALESCE(SUM(costo_usd),0)::float AS usd, COUNT(*)::int AS n FROM ai_usage WHERE mese=$1 AND esito='ok' AND uso LIKE 'archivio%'`, [meseOra()]);
    return r.rows[0] || { usd: 0, n: 0 };
  }
  async function consentiChiamata(uso) {                                     // se non e consentito, NON si chiama Claude
    const c = await getCfg();
    if (!c.ai_attiva) throw new Error("AI disattivata dalle impostazioni della Redazione");
    if (String(uso || '').startsWith('archivio')) {
      const a = await spesaArchivio();
      if (a.usd >= c.archivio_limite_mensile_usd) throw new Error(`limite mensile dell'Archivio raggiunto (${a.usd.toFixed(2)} $ su ${c.archivio_limite_mensile_usd} $): alzalo nelle impostazioni per continuare`);
      return c;
    }
    const s = await spesaMese();
    if (s.usd >= c.limite_mensile_usd) throw new Error(`limite mensile raggiunto (${s.usd.toFixed(2)} $ su ${c.limite_mensile_usd} $): alzalo nelle impostazioni per continuare`);
    return c;
  }
  async function registraUso(c, modello, usage, uso, esito) {
    try {
      const u = usage || {}, pr = c.prezzi[modello] || c.prezzi[MODEL] || { in: 3, out: 15 };
      const ricerche = (u.server_tool_use && u.server_tool_use.web_search_requests) || 0;
      const tin = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), tout = u.output_tokens || 0;
      const costo = tin / 1e6 * pr.in + tout / 1e6 * pr.out + ricerche * c.prezzo_ricerca_usd;
      await rawQuery(`INSERT INTO ai_usage (mese, modello, uso, token_in, token_out, ricerche, costo_usd, esito) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [meseOra(), modello, String(uso || '').slice(0, 40), tin, tout, ricerche, costo.toFixed(5), esito || 'ok']);
    } catch (e) { console.warn('[redazione] registro consumi:', e.message); }
  }
  async function callClaude(prompt, web, uso, opz) {
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key) throw new Error('ANTHROPIC_API_KEY non configurata');
    let messages = [{ role: 'user', content: prompt }];
    const body0 = { model: MODEL, max_tokens: web ? 14000 : 6000, thinking: { type: 'disabled' } };
    if (web) body0.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: (opz && opz.maxUses) || 5, ...((opz && opz.regione) ? { user_location: { type: 'approximate', country: 'IT', region: String(opz.regione) } } : {}) }];
    const fonti = new Map(); let texts = [], usage = null, stop = '';
    for (let giro = 0; giro < 4; giro++) {
      const cfg = await consentiChiamata(uso);                               // prima di OGNI chiamata a pagamento
      const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ ...body0, messages }), signal: AbortSignal.timeout(170000) });
      const j = await r.json();
      if (!r.ok) { await registraUso(cfg, MODEL, null, uso, 'errore'); throw new Error(`Claude ${r.status}: ${(j.error && j.error.message) || ''}`); }
      await registraUso(cfg, MODEL, j.usage, uso, 'ok');
      usage = j.usage; stop = j.stop_reason;
      for (const b of j.content || []) {
        if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) b.content.forEach(x => { if (x.url) fonti.set(x.url, { titolo: x.title || x.url, url: x.url, uso: 'consultata nella ricerca' }); });
        if (b.type === 'text') { texts.push(b.text); (b.citations || []).forEach(c => { if (c.url) fonti.set(c.url, { titolo: c.title || c.url, url: c.url, uso: 'citata nel testo' }); }); }
      }
      if (j.stop_reason !== 'pause_turn') { const intero = unisciBlocchi(texts); return { text: intero, lastText: intero, fonti: [...fonti.values()], usage, stop }; }
      messages = [...messages, { role: 'assistant', content: j.content }]; texts = [];
    }
    throw new Error('la ricerca web non si e conclusa: riprova');
  }
  // Ufficio Archivio: l'Archivista Squadre studia i collegamenti tra squadre (ricerca web, due esaminatori, regole nel codice)
  const ARCH_SQ = require('./archivista-squadre').creaProcesso({
    getData, sb, rawQuery,
    chiama: (prompt, web, uso, opz) => callClaude(prompt, web, uso, opz),
    consenti: uso => consentiChiamata(uso),
    registraCosto: async x => { try { await rawQuery(`INSERT INTO ai_usage (mese, modello, uso, token_in, token_out, ricerche, costo_usd, esito) VALUES ($1,$2,$3,$4,$5,$6,$7,'ok')`, [meseOra(), String(x.modello).slice(0, 60), String(x.uso).slice(0, 40), x.token_in || 0, x.token_out || 0, x.ricerche || 0, Number(x.costo || 0).toFixed(5)]); } catch (e) { console.warn('[archivio] registro costi:', e.message); } },
  });
  // Redazione social: proposte per Instagram, sempre da approvare
  require('./redazione-social').registra(app, {
    requireAdmin, sb, callClaude, pubblicaIg: deps.pubblicaIg, permessi: deps.permessi,
    spesaSocial: async () => { const r = await rawQuery(`SELECT COALESCE(SUM(costo_usd),0)::float AS usd FROM ai_usage WHERE mese=$1 AND esito='ok' AND uso='social'`, [meseOra()]); return (r.rows[0] || {}).usd || 0; },
    fonti: async fresh => {
      const da = today().slice(0, 4) + '-01-01', [strada, calS, atleti, cx] = await Promise.all([
        risultatiUniti({ da: [da, shift(today(), -30)].sort()[0] }), getData('calendar.json'), getData('athletes.json'), deps.cxDati ? deps.cxDati({ fresh: !!fresh }) : null]);
      return { righe: [...strada, ...((cx && cx.rows) || [])], calendario: [...calS, ...((cx && cx.calendar) || []).map(c => ({ ...c, _cx: true }))], atleti, stagioneCx: cx && cx.stagione };
    },
  });

  // l'Archivio lavora da solo (se acceso nelle impostazioni): piccoli lotti a intervalli, tetto giornaliero e budget mensile separato. Parte 8 minuti dopo l'avvio, per non sovrapporsi a un deploy.
  setTimeout(() => {
    setInterval(async () => {
      try { const r = await ARCH_SQ.giroAutomatico(await getCfg(true)); if (r && r.fatto) console.log('[archivio] giro automatico:', r.fatto); }
      catch (e) { console.warn('[archivio] giro automatico:', e.message); }
    }, 20 * 60000).unref();
  }, 8 * 60000).unref();

  // Ufficio Archivio: quanti casi aspettano in ciascuna coda (squadre da collegare, corse dell'albo da abbinare, schede doppie). Solo conteggi, nessuna chiamata AI.
  let _arcStato = null;
  app.get('/api/admin/redazione/archivio/stato', requireAdmin, async (req, res) => {
    try {
      if (_arcStato && Date.now() - _arcStato.at < 5 * 60000) return res.json(_arcStato.v);
      const kv = async k => { try { const { data } = await sb().from('kv_store').select('value').eq('key', k).maybeSingle(); return (data && data.value) || {}; } catch (_) { return {}; } };
      const conta = async (sql) => { try { return Number(((await rawQuery(sql)).rows[0] || {}).n) || 0; } catch (_) { return null; } };
      const squadre = await conta(`SELECT COUNT(*)::int AS n FROM team_lineage WHERE status = 'pending'`);
      let corse = null;
      try {
        const rev = await getData('albo/review.json'), man = await kv('albo_manual');
        const chiave = x => [x.a, x.b].sort().join('|') + '|' + (x.g || '');
        const decise = new Set([...(man.merges || []), ...(man.distinct || [])].map(chiave));
        corse = (Array.isArray(rev) ? rev : []).filter(x => !decise.has(chiave(x))).length;
      } catch (_) { /* albo non disponibile */ }
      let omonimi = await conta(`SELECT COUNT(*)::int AS n FROM (SELECT atleta_id FROM ciclismo_athletes WHERE atleta_id IS NOT NULL AND atleta_id !~ '_(19|20)[0-9][0-9]$' GROUP BY atleta_id HAVING COUNT(*) > 1) g`);
      if (omonimi != null) omonimi = Math.max(0, omonimi - Object.keys(await kv('omonimi_decisioni')).length);
      const v = { squadre, corse, omonimi, aggiornato: new Date().toISOString() };
      _arcStato = { at: Date.now(), v };
      res.json(v);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Archivista Squadre: stato, esame di prova, lotti, annullamento. Tutto solo su richiesta dell'admin.
  app.get('/api/admin/redazione/archivio/squadre', requireAdmin, async (req, res) => {
    try { const c = await getCfg(), a = await spesaArchivio(); res.json({ ...(await ARCH_SQ.stato()), spesa_mese_usd: a.usd, limite_mensile_usd: Number(c.archivio_limite_mensile_usd), auto: !!c.archivio_auto, max_giorno: Number(c.archivio_max_giorno) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/admin/redazione/archivio/squadre/esame', requireAdmin, async (req, res) => {
    try {
      if (!process.env.ANTHROPIC_API_KEY) return res.status(400).json({ error: 'ANTHROPIC_API_KEY non configurata' });
      const n = Math.max(10, Math.min(200, Number((req.body || {}).n) || 80));
      res.json({ ok: true, ...(await ARCH_SQ.avviaEsame({ nConf: n, nNeg: Math.round(n / 3) })) });
    } catch (e) { res.status(409).json({ error: e.message }); }
  });
  app.post('/api/admin/redazione/archivio/squadre/lotto', requireAdmin, async (req, res) => {
    try { res.json({ ok: true, ...(await ARCH_SQ.avviaLotto({ n: (req.body || {}).n })) }); }
    catch (e) { res.status(409).json({ error: e.message }); }
  });
  app.post('/api/admin/redazione/archivio/squadre/annulla/:id', requireAdmin, async (req, res) => {
    try { res.json(await ARCH_SQ.annulla(req.params.id)); } catch (e) { res.status(409).json({ error: e.message }); }
  });

  app.get('/api/admin/redazione/costi', requireAdmin, async (req, res) => {
    try {
      const c = await getCfg(true), s = await spesaMese();
      const ultime = (await rawQuery(`SELECT ts, modello, uso, token_in, token_out, ricerche, costo_usd::float AS costo_usd, esito FROM ai_usage ORDER BY ts DESC LIMIT 30`)).rows;
      const mesi = (await rawQuery(`SELECT mese, COUNT(*)::int AS richieste, COALESCE(SUM(token_in),0)::int AS token_in, COALESCE(SUM(token_out),0)::int AS token_out, COALESCE(SUM(costo_usd),0)::float AS costo_usd FROM ai_usage WHERE esito='ok' GROUP BY mese ORDER BY mese DESC LIMIT 6`)).rows;
      res.json({ config: c, modello: MODEL, chiave: !!process.env.ANTHROPIC_API_KEY, mese: meseOra(), spesa_mese: s.usd, richieste_mese: s.n, ultime, mesi });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.put('/api/admin/redazione/config', requireAdmin, async (req, res) => {
    try {
      const b = req.body || {}, c = await getCfg(true), nuovo = { ...c };
      if (typeof b.ai_attiva === 'boolean') nuovo.ai_attiva = b.ai_attiva;
      if (b.archivio_auto != null) nuovo.archivio_auto = !!b.archivio_auto;
      if (b.archivio_max_giorno != null) { const n = Math.round(Number(b.archivio_max_giorno)); if (!(n >= 1 && n <= 300)) return res.status(400).json({ error: 'casi al giorno non validi (1-300)' }); nuovo.archivio_max_giorno = n; }
      if (b.archivio_limite_mensile_usd != null) { const n = Number(b.archivio_limite_mensile_usd); if (!(n >= 0 && n <= 1000)) return res.status(400).json({ error: 'limite Archivio non valido (0-1000 $)' }); nuovo.archivio_limite_mensile_usd = n; }
      if (b.limite_mensile_usd != null) { const n = Number(b.limite_mensile_usd); if (!(n >= 0 && n <= 1000)) return res.status(400).json({ error: 'limite non valido (0-1000 $)' }); nuovo.limite_mensile_usd = n; }
      if (b.prezzi && typeof b.prezzi === 'object') for (const [m, p] of Object.entries(b.prezzi)) if (p && p.in >= 0 && p.out >= 0) nuovo.prezzi[m] = { in: Number(p.in), out: Number(p.out) };
      const { error } = await sb().from('kv_store').upsert({ key: CFG_KEY, value: nuovo, updated_at: new Date().toISOString() });
      if (error) throw new Error(error.message);
      _cfg = null;
      res.json({ ok: true, config: await getCfg(true) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // dati lasciati dalla vecchia redazione (bozze di articoli, spunti, radar, dossier, ordini, tech): si scaricano e si eliminano solo dal pulsante nella pagina
  const VECCHI = ['redazione_articoli', 'redazione_spunti', 'redazione_radar', 'redazione_dossier', 'redazione_ordini', 'redazione_tech_radar'];
  const leggiVecchi = async () => { const { data, error } = await sb().from('kv_store').select('key, value, updated_at').in('key', VECCHI); if (error) throw new Error(error.message); return data || []; };
  app.get('/api/admin/redazione/vecchi-dati', requireAdmin, async (req, res) => {
    try {
      const righe = await leggiVecchi(), art = (righe.find(r => r.key === 'redazione_articoli') || {}).value;
      res.json({ presenti: righe.length, bozze: Array.isArray(art) ? art.length : 0, ...(req.query.completo === '1' ? { righe } : {}) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.delete('/api/admin/redazione/vecchi-dati', requireAdmin, async (req, res) => {
    try {
      if ((req.body || {}).conferma !== 'ELIMINA') return res.status(400).json({ error: 'manca la conferma' });
      const { error } = await sb().from('kv_store').delete().in('key', VECCHI); if (error) throw new Error(error.message);
      const restano = (await leggiVecchi()).length; if (restano) throw new Error('alcuni dati non sono stati eliminati: riprova');
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
