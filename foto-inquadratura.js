'use strict';

(() => {
  const limita = (value, min, max) => Math.max(min, Math.min(max, value));

  // Il riquadro del soggetto è espresso in frazioni della foto originale.
  // Lo zoom e il trascinamento della modale sono relativi a questo ritaglio.
  function calcola(width, height, frameW, frameH, focus, adjust = {}, verticalCenter = 0.5) {
    if (!focus || ![focus.x, focus.y, focus.w, focus.h].every(Number.isFinite)
        || focus.w <= 0 || focus.h <= 0) return null;
    const ratio = frameW / frameH;
    const fullW = Math.min(width, height * ratio);
    const fullH = fullW / ratio;
    const subjectW = focus.w * width;
    const subjectH = focus.h * height;
    const autoW = limita(Math.max(subjectW / 0.72, subjectH * ratio / 0.77), fullW / 2.4, fullW);
    const autoH = autoW / ratio;
    const zoom = Math.max(1, adjust.scale || 1);
    const sw = autoW / zoom, sh = autoH / zoom;
    const x = (focus.x + focus.w / 2) * width;
    const y = (focus.y + focus.h / 2) * height;
    // A zoom 100%, ammorbidisce il posizionamento verso l'alto quando
    // sposterebbe la parte inferiore del soggetto fuori dall'inquadratura.
    const center = limita(verticalCenter, 0.30, 0.60);
    const autoTop = Math.max(y - autoH * center, (focus.y + focus.h) * height - autoH * 0.94);
    const sx = limita(x - sw / 2 - (adjust.offsetX || 0) * sw / frameW, 0, width - sw);
    const sy = limita(autoTop + (autoH - sh) * center - (adjust.offsetY || 0) * sh / frameH, 0, height - sh);
    return { sx, sy, sw, sh };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { calcola };
  else window.ICSFotoInquadratura = { calcola };
})();
