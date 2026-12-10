// Musiche per i video di Condividi (bozza). Tutto sintetizzato nel browser con Web Audio: niente brani con diritti.
// Ogni brano segue il video: crescita mentre entra la scheda (filtro che si apre, rullata, "whoosh"),
// DROP quando partono grafico e foto, colpo finale con eco sul logo.
//   ICSMusica.suona(actx, dest, { inizio, rottura, drop, fine }, indice)
//   tempi in secondi del contesto audio: inizio = parte il ritmo, rottura = il logo si rompe,
//   drop = esplode il brano, fine = arriva il logo finale.
(function () {
  'use strict';
  const hz = n => 440 * Math.pow(2, (n - 69) / 12);
  const ACC = { M: [0, 4, 7], m: [0, 3, 7], m7: [0, 3, 7, 10], M7: [0, 4, 7, 11], sus: [0, 5, 7] };

  function motore(actx, dest) {
    // catena finale: compressore "colla" + limitatore, come nel mastering di un brano
    const comp = actx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.ratio.value = 4; comp.attack.value = 0.01; comp.release.value = 0.2; comp.knee.value = 8;
    const lim = actx.createDynamicsCompressor();
    lim.threshold.value = -6; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.08; lim.knee.value = 0;
    const master = actx.createGain(); master.gain.value = 1.0;
    comp.connect(master).connect(lim).connect(dest);
    // riverbero: risposta all'impulso generata (rumore che si spegne in 2,4 s)
    const rev = actx.createConvolver(), len = Math.floor(actx.sampleRate * 2.4), ir = actx.createBuffer(2, len, actx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6); }
    rev.buffer = ir; const revOut = actx.createGain(); revOut.gain.value = 0.32; rev.connect(revOut).connect(comp);
    // "pompa": tutto tranne la batteria si abbassa a ogni cassa e risale (sidechain)
    const gruppo = actx.createGain(); gruppo.connect(comp);   // tutto il ritmo: si chiude all'arrivo del logo
    const pompa = actx.createGain(); pompa.connect(gruppo);
    const pompaRev = actx.createGain(); pompaRev.gain.value = 0.5; pompa.connect(pompaRev).connect(rev);
    const batt = actx.createGain(); batt.connect(gruppo);
    const battRev = actx.createGain(); battRev.gain.value = 0.18; batt.connect(battRev).connect(rev);
    let rumore = null;
    const nb = () => { if (!rumore) { const n = actx.sampleRate * 2, b = actx.createBuffer(1, n, actx.sampleRate), d = b.getChannelData(0); for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1; rumore = b; } return rumore; };
    const curva = (k) => { const n = 1024, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = i / n * 2 - 1; c[i] = Math.tanh(k * x); } return c; };
    const sat = actx.createWaveShaper(); sat.curve = curva(2.5); const satOut = actx.createGain(); satOut.gain.value = 0.6; sat.connect(satOut).connect(batt);

    const env = (g, t, a, d, v, fine = 0.0001) => { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + a); g.gain.exponentialRampToValueAtTime(fine, t + a + d); };
    const T = {
      actx, pompa, batt, rev, comp, gruppo,
      duck(t, prof = 0.25, rec = 0.3) { pompa.gain.setValueAtTime(prof, t); pompa.gain.linearRampToValueAtTime(1, t + rec); },
      kick(t, v = 1, lungo = false, verso = sat) {
        const o = actx.createOscillator(), g = actx.createGain();
        o.frequency.setValueAtTime(190, t); o.frequency.exponentialRampToValueAtTime(48, t + 0.09); o.frequency.exponentialRampToValueAtTime(38, t + (lungo ? 0.6 : 0.3));
        env(g, t, 0.003, lungo ? 0.75 : 0.38, v); o.connect(g).connect(verso); o.start(t); o.stop(t + 0.9);
        const c = actx.createBufferSource(), f = actx.createBiquadFilter(), gc = actx.createGain(); c.buffer = nb(); f.type = 'highpass'; f.frequency.value = 3000;
        env(gc, t, 0.001, 0.02, 0.35 * v); c.connect(f).connect(gc).connect(verso === sat ? batt : verso); c.start(t, Math.random()); c.stop(t + 0.05);
      },
      rumore(t, d, v, tipo, f, q = 0.8, verso = batt) {
        const s = actx.createBufferSource(), fl = actx.createBiquadFilter(), g = actx.createGain(); s.buffer = nb(); fl.type = tipo; fl.frequency.value = f; fl.Q.value = q;
        env(g, t, 0.002, d, v); s.connect(fl).connect(g).connect(verso); s.start(t, Math.random()); s.stop(t + d + 0.05);
      },
      snare(t, v = 0.7) { T.rumore(t, 0.2, v, 'bandpass', 2200, 0.7); T.tono(t, 190, 0.09, v * 0.5, 'triangle', T.batt); },
      clap(t, v = 0.7) { [0, 0.012, 0.024].forEach(d => T.rumore(t + d, 0.11, v * 0.6, 'bandpass', 1300, 1.2)); },
      hat(t, v = 0.18, aperto = false) { T.rumore(t, aperto ? 0.22 : 0.045, v, 'highpass', 8000, 0.5); },
      tom(t, f, v = 0.8) { const o = actx.createOscillator(), g = actx.createGain(); o.frequency.setValueAtTime(f * 1.6, t); o.frequency.exponentialRampToValueAtTime(f, t + 0.12); env(g, t, 0.004, 0.6, v); o.connect(g).connect(sat); o.start(t); o.stop(t + 0.7); T.rumore(t, 0.25, v * 0.3, 'lowpass', 900); },
      tono(t, f, d, v, onda = 'sine', verso = pompa) { const o = actx.createOscillator(), g = actx.createGain(); o.type = onda; o.frequency.value = f; env(g, t, 0.005, d, v); o.connect(g).connect(verso); o.start(t); o.stop(t + d + 0.05); },
      // basso 808: sinusoide saturata con scivolata facoltativa
      sub(t, n, d, v = 0.7, verso = null, n2 = null) {
        const o = actx.createOscillator(), g = actx.createGain(), w = actx.createWaveShaper(); w.curve = curva(3);
        o.frequency.setValueAtTime(hz(n), t); if (n2 != null) o.frequency.exponentialRampToValueAtTime(hz(n2), t + Math.min(0.18, d * 0.5));
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + 0.006); g.gain.setValueAtTime(v, t + d * 0.7); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
        o.connect(w).connect(g).connect(verso || gruppo); o.start(t); o.stop(t + d + 0.05);
      },
      // "supersaw": 7 seghe leggermente stonate per nota, con filtro che si apre
      saw(t, note, d, v, taglio = 3000, taglio2 = null, voci = 7, verso = pompa) {
        const fl = actx.createBiquadFilter(), g = actx.createGain(); fl.type = 'lowpass'; fl.Q.value = 1.2;
        fl.frequency.setValueAtTime(taglio, t); if (taglio2) fl.frequency.exponentialRampToValueAtTime(taglio2, t + d);
        g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(v, t + 0.01); g.gain.setValueAtTime(v, t + d * 0.85); g.gain.linearRampToValueAtTime(0.0001, t + d);
        fl.connect(g).connect(verso);
        const pv = 1 / Math.sqrt(voci * note.length);
        for (const n of note) for (let i = 0; i < voci; i++) {
          const o = actx.createOscillator(), gv = actx.createGain(); o.type = 'sawtooth'; o.frequency.value = hz(n);
          o.detune.value = voci > 1 ? (i / (voci - 1) - 0.5) * 38 : 0; gv.gain.value = pv;
          o.connect(gv).connect(fl); o.start(t, Math.random() * 0.01); o.stop(t + d + 0.05);
        }
      },
      // basso "reese" (drum & bass): due seghe stonate filtrate
      reese(t, n, d, v = 0.35) { T.saw(t, [n], d, v, 420, 300, 2, gruppo); T.sub(t, n, d, 0.35); },
      // salita prima del drop: rumore che si apre + tono che sale
      riser(t0, t1, v = 0.35) {
        const s = actx.createBufferSource(), fl = actx.createBiquadFilter(), g = actx.createGain(); s.buffer = nb(); s.loop = true;
        fl.type = 'bandpass'; fl.Q.value = 2; fl.frequency.setValueAtTime(300, t0); fl.frequency.exponentialRampToValueAtTime(9000, t1);
        g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(v, t1 - 0.02); g.gain.linearRampToValueAtTime(0.0001, t1 + 0.03);
        s.connect(fl).connect(g).connect(comp); s.connect(fl); g.connect(rev); s.start(t0); s.stop(t1 + 0.1);
        const o = actx.createOscillator(), go = actx.createGain(); o.type = 'sawtooth'; o.frequency.setValueAtTime(110, t0); o.frequency.exponentialRampToValueAtTime(880, t1);
        go.gain.setValueAtTime(0.0001, t0); go.gain.exponentialRampToValueAtTime(v * 0.2, t1 - 0.02); go.gain.linearRampToValueAtTime(0.0001, t1 + 0.02);
        o.connect(go).connect(comp); o.start(t0); o.stop(t1 + 0.05);
      },
      // colpo grosso: cassa lunga + sub che scende + piatto con eco
      impatto(t, v = 1) {
        T.kick(t, v, true, comp);
        const o = actx.createOscillator(), g = actx.createGain(); o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(28, t + 1.6);
        env(g, t, 0.01, 1.7, 0.7 * v); o.connect(g).connect(comp); o.start(t); o.stop(t + 1.8);
        const s = actx.createBufferSource(), fl = actx.createBiquadFilter(), gs = actx.createGain(); s.buffer = nb(); fl.type = 'highpass'; fl.frequency.value = 4000;
        env(gs, t, 0.003, 1.8, 0.35 * v); s.connect(fl).connect(gs); gs.connect(comp); gs.connect(rev); s.start(t); s.stop(t + 2);
      },
      vetro(t) {   // il logo che si rompe
        const n = Math.floor(actx.sampleRate * 1.0), b = actx.createBuffer(1, n, actx.sampleRate), d = b.getChannelData(0);
        for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3) * (Math.random() < 0.08 ? 1.6 : 0.6);
        const s = actx.createBufferSource(), hp = actx.createBiquadFilter(), g = actx.createGain(); s.buffer = b; hp.type = 'highpass'; hp.frequency.value = 2800; g.gain.value = 0.55;
        s.connect(hp).connect(g); g.connect(comp); g.connect(rev); s.start(t);
        [2637, 3136, 3951, 4699].forEach((f, i) => T.tono(t + i * 0.025, f, 0.5, 0.05, 'sine', rev));
        T.impatto(t, 0.8);
      },
    };
    return T;
  }

  // ---------- gli stili. bar(T, t0, bt, fase, toni, rad, p, x): suona una battuta.
  // fase: 'cresce' (p da 0 a 1 verso il drop) o 'drop'. x(k) = tempo del sedicesimo k.
  const STILI = [
    { nome: 'EDM Drop', bpm: 128, giro: [[57, 'm'], [53, 'M'], [48, 'M'], [55, 'M']],
      bar(T, t0, bt, fase, toni, rad, p, x) {
        const drop = fase === 'drop';
        for (let k = 0; k < 16; k += 4) { if (drop || p > 0.25) { T.kick(x(k), drop ? 1 : 0.8); if (drop) T.duck(x(k)); } }
        for (let k = 2; k < 16; k += 4) T.hat(x(k), drop ? 0.2 : 0.12, drop);
        if (drop) { [4, 12].forEach(k => T.clap(x(k), 0.6)); for (let k = 0; k < 16; k += 2) T.sub(x(k + 1), rad - 12, x(1) - x(0) + 0.02, 0.4); }
        // accordi supersaw: filtrati nella crescita, aperti nel drop
        T.saw(t0, toni.map(n => n + 12), x(16) - t0, drop ? 0.22 : 0.1, drop ? 5200 : 400 + 2600 * p, drop ? 2600 : null);
        if (drop) { const mel = [0, 2, 1, 2, 0, 3, 2, 1]; [0, 3, 6, 8, 10, 12, 14, 15].forEach((k, i) => T.saw(x(k), [toni[mel[i] % 3] + 24 + (mel[i] === 3 ? 12 : 0)], (x(1) - x(0)) * 1.6, 0.09, 6000, 2000, 5)); }
      } },
    { nome: 'Trap', bpm: 140, giro: [[53, 'm'], [49, 'M'], [56, 'M'], [51, 'M']],
      bar(T, t0, bt, fase, toni, rad, p, x) {
        const drop = fase === 'drop', s = x(1) - x(0);
        // charleston con le rullate tipiche (terzine e 32esimi)
        for (let k = 0; k < 16; k += 2) {
          if (drop && (k === 6 || k === 14)) { for (let r = 0; r < 4; r++) T.hat(x(k) + r * s / 2, 0.11); }
          else if (drop && k === 10) { for (let r = 0; r < 3; r++) T.hat(x(k) + r * s * 2 / 3, 0.12); }
          else T.hat(x(k), drop ? 0.15 : 0.09);
        }
        T.saw(t0, toni.map(n => n + 12), x(16) - t0, 0.08, drop ? 2200 : 500 + 1200 * p, null, 5);   // tappeto scuro
        [0, 7, 10].forEach((k, i) => T.tono(x(k), hz(toni[i % 3] + 36), s * 3, drop ? 0.07 : 0.05, 'triangle'));   // campanella
        if (drop) {
          T.kick(x(0)); T.kick(x(10), 0.8); T.snare(x(8), 0.8); T.clap(x(8), 0.5);
          T.sub(x(0), rad - 12, s * 7, 0.8); T.sub(x(7), rad - 12, s * 3, 0.7, null, rad - 7); T.sub(x(10), rad - 7, s * 6, 0.75, null, rad - 12);
        } else if (p > 0.4) T.kick(x(0), 0.7);
      } },
    { nome: 'Epica trailer', bpm: 92, giro: [[50, 'm'], [46, 'M'], [53, 'M'], [48, 'M']],
      bar(T, t0, bt, fase, toni, rad, p, x) {
        const drop = fase === 'drop', s = x(1) - x(0);
        // archi (tappeto) sempre, ottoni (seghe aperte) nel drop, tamburi grossi
        T.saw(t0, toni.map(n => n + 12).concat([rad + 24]), x(16) - t0, drop ? 0.16 : 0.08 + 0.06 * p, drop ? 3200 : 700 + 1500 * p, null, 5);
        if (drop) {
          [0, 3, 6, 8, 11, 14].forEach((k, i) => T.tom(x(k), i % 2 ? 72 : 55, 0.9));
          [4, 12].forEach(k => T.snare(x(k), 0.7)); T.sub(t0, rad - 12, x(16) - t0, 0.5);
          [0, 6, 8, 12].forEach((k, i) => T.saw(x(k), [toni[i % 3] + 24], s * 3, 0.12, 4000, 1500, 5));
        } else {
          T.tom(x(0), 55, 0.5 + 0.4 * p); if (p > 0.5) T.tom(x(8), 62, 0.6);
          // ostinato degli archi che accelera
          for (let k = 0; k < 16; k += p > 0.6 ? 1 : 2) T.tono(x(k), hz(toni[Math.floor(k / 2) % 3] + 24), s * 0.9, 0.05 + 0.04 * p, 'sawtooth');
        }
      } },
    { nome: 'Drum & Bass', bpm: 172, giro: [[52, 'm'], [52, 'm'], [48, 'M'], [50, 'M']],
      bar(T, t0, bt, fase, toni, rad, p, x) {
        const drop = fase === 'drop';
        T.saw(t0, toni.map(n => n + 12), x(16) - t0, 0.08, drop ? 1800 : 500 + 1400 * p, null, 5);
        for (let k = 0; k < 16; k += 2) T.hat(x(k), drop ? 0.13 : 0.08, k % 8 === 6);
        if (drop) {
          // ritmo spezzato classico: cassa 0 e 10, rullante 4 e 12
          [0, 10].forEach(k => { T.kick(x(k)); T.duck(x(k), 0.4, 0.2); }); [4, 12].forEach(k => T.snare(x(k), 0.9));
          T.snare(x(15), 0.25); T.reese(t0, rad - 12, x(8) - t0, 0.4); T.reese(x(8), rad - 12 + (bt % 2 ? 3 : 0), x(16) - x(8), 0.4);
        } else if (p > 0.3) { T.kick(x(0), 0.6); T.snare(x(8), 0.4); }
      } },
    { nome: 'Outrun', bpm: 112, giro: [[50, 'm'], [46, 'M'], [53, 'M'], [48, 'M']],
      bar(T, t0, bt, fase, toni, rad, p, x) {
        const drop = fase === 'drop', s = x(1) - x(0);
        for (let k = 0; k < 16; k++) T.tono(x(k), hz(toni[[0, 1, 2, 1][k % 4]] + 24), s * 0.9, drop ? 0.06 : 0.04, 'sawtooth', T.pompa);   // arpeggio
        for (let k = 0; k < 16; k += 2) T.sub(x(k), rad - 12, s * 1.6, drop ? 0.45 : 0.3);   // basso a ottavi
        if (drop || p > 0.35) [0, 8].forEach(k => { T.kick(x(k), drop ? 1 : 0.7); T.duck(x(k), 0.5, 0.25); });
        if (drop) {
          [4, 12].forEach(k => { T.snare(x(k), 0.9); T.rumore(x(k), 0.6, 0.25, 'bandpass', 1800, 0.5, T.rev); });   // rullante "gated" con tanto riverbero
          T.saw(t0, toni.map(n => n + 12), x(16) - t0, 0.12, 3500, 1800, 7);
          [0, 4, 6, 10].forEach((k, i) => T.saw(x(k), [toni[[2, 1, 0, 1][i]] + 24], s * 3.5, 0.1, 5000, 2500, 5));
        } else T.saw(t0, toni.map(n => n + 12), x(16) - t0, 0.08, 500 + 2000 * p, null, 7);
      } },
  ];

  function suona(actx, dest, tempi, indice) {
    const S = STILI[indice % STILI.length], T = motore(actx, dest);
    const { inizio, rottura, drop, fine } = tempi;
    if (rottura != null) T.vetro(rottura);
    const sedic = 60 / S.bpm / 4, batt = sedic * 16;
    // le battute sono allineate al drop: il drop cade sempre sull'inizio di una battuta
    const primo = drop - Math.ceil((drop - inizio) / batt) * batt;
    for (let bt = 0; ; bt++) {
      const t0 = primo + bt * batt; if (t0 >= fine) break;
      const x = k => t0 + k * sedic, fase = t0 >= drop - 1e-6 ? 'drop' : 'cresce';
      const p = fase === 'drop' ? 1 : Math.max(0, Math.min(1, (t0 - inizio) / Math.max(0.1, drop - inizio)));
      const [rad, q] = S.giro[(bt - Math.round((drop - primo) / batt) + 400) % S.giro.length], toni = ACC[q].map(n => rad + n);
      if (t0 + batt < inizio) continue;
      // per non suonare prima dell'inizio, le note prima di "inizio" vengono saltate dal browser: le si sposta all'inizio
      S.bar(T, Math.max(t0, inizio), bt, fase, toni, rad, p, k => Math.max(x(k), inizio));
    }
    // le ultime 2 battute prima del drop: rullata che accelera e salita
    const r0 = Math.max(inizio, drop - batt * 2);
    T.riser(r0, drop, 0.3);
    for (let t = drop - batt; t < drop - 0.01;) { const q = (t - (drop - batt)) / batt; T.snare(t, 0.25 + 0.45 * q); t += q < 0.5 ? sedic * 2 : q < 0.75 ? sedic : sedic / 2; }
    T.impatto(drop, 1);
    // fine: si ferma tutto, colpo con eco e accordo lungo
    T.gruppo.gain.setValueAtTime(1, fine - 0.04); T.gruppo.gain.linearRampToValueAtTime(0, fine);
    T.impatto(fine, 1);
    const [rad, q] = S.giro[0];
    T.saw(fine, ACC[q].map(n => rad + 12 + n).concat([rad + 24]), 2.2, 0.18, 4000, 600, 7, T.rev);
    T.saw(fine, ACC[q].map(n => rad + 12 + n), 1.6, 0.12, 4000, 500, 7);
  }

  window.ICSMusica = { STILI: STILI.map(s => s.nome), suona };
})();
