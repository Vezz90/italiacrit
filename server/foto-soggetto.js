'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const sharp = require('sharp');

const INPUT = 416;
const CHANNEL = INPUT * INPUT;
const CACHE_LIMIT = 256;
const cache = new Map();
let active = 0;
let session;

function dimensioniFoto({ width, height, orientation }) {
  return orientation >= 5 && orientation <= 8 ? { width: height, height: width } : { width, height };
}

function decode(data, scale, width, height, region) {
  const people = [], bikes = [];
  let index = 0;
  for (const stride of [8, 16, 32]) {
    const side = INPUT / stride;
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++, index += 85) {
        const person = data[index + 4] * data[index + 5];
        const bike = data[index + 4] * data[index + 6];
        const score = Math.max(person, bike);
        if (score < 0.30) continue;
        const cx = region.left + (data[index] + x) * stride / scale;
        const cy = region.top + (data[index + 1] + y) * stride / scale;
        if (cx < region.left || cy < region.top || cx >= region.left + region.width || cy >= region.top + region.height) continue;
        const w = Math.exp(data[index + 2]) * stride / scale;
        const h = Math.exp(data[index + 3]) * stride / scale;
        const l = Math.max(0, cx - w / 2), r = Math.min(width, cx + w / 2);
        const t = Math.max(0, cy - h / 2), b = Math.min(height, cy + h / 2);
        const area = (r - l) * (b - t);
        if (area < width * height * 0.004) continue;
        const clipped = l <= region.left + 2 || r >= region.left + region.width - 2;
        (person >= bike ? people : bikes).push({ l, r, t, b, cx, cy, area, score, clipped });
      }
    }
  }
  const rank = box => box.score ** 2 * box.area ** 0.30 * (box.clipped ? 0.40 : 1);
  bikes.sort((a, b) => rank(b) - rank(a));
  const riders = people.map(person => {
    const personWidth = person.r - person.l;
    const personHeight = person.b - person.t;
    // Cerca l'abbinamento per ogni persona. Uno spettatore può essere più
    // grande e nitido del corridore, specialmente dietro una transenna.
    const bike = bikes.find(box =>
      box.cy > person.cy + personHeight * 0.12 && box.t < person.b &&
      box.b > person.cy && Math.abs(box.cx - person.cx) < personWidth * 0.75 &&
      box.area < person.area * 2.7 && box.area > person.area * 0.20
    );
    return { person, bike, strength: rank(person) * (bike ? 2.6 : 1) };
  });
  riders.sort((a, b) => b.strength - a.strength);
  const candidate = riders[0];
  if (!candidate) return null;
  const { person: subject, bike, strength } = candidate;
  const l = Math.min(subject.l, bike?.l ?? subject.l);
  const r = Math.max(subject.r, bike?.r ?? subject.r);
  const b = Math.min(height, bike ? Math.max(subject.b, bike.b) : subject.b + (subject.b - subject.t) * 0.14);
  return {
    score: subject.score, strength, hasBike: Boolean(bike),
    focus: { x: l / width, y: subject.t / height, w: (r - l) / width, h: (b - subject.t) / height },
  };
}

async function detectRegion(ort, model, image, width, height, region) {
  const scale = Math.min(INPUT / region.width, INPUT / region.height);
  const { data: rgb, info } = await sharp(image).extract(region).resize(
    Math.max(1, Math.round(region.width * scale)), Math.max(1, Math.round(region.height * scale)), { fit: 'fill' }
  ).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });

  // YOLOX-Nano usa BGR 0–255, CHW, con margini di valore 114 in basso e a destra.
  const pixels = new Float32Array(3 * CHANNEL).fill(114);
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const source = (y * info.width + x) * 3, dest = y * INPUT + x;
      pixels[dest] = rgb[source + 2];
      pixels[CHANNEL + dest] = rgb[source + 1];
      pixels[2 * CHANNEL + dest] = rgb[source];
    }
  }
  const output = await model.run({ [model.inputNames[0]]: new ort.Tensor('float32', pixels, [1, 3, INPUT, INPUT]) });
  return decode(output[model.outputNames[0]].data, scale, width, height, region);
}

async function infer(raw) {
  const ort = require('onnxruntime-node');
  if (!session) {
    session = ort.InferenceSession.create(path.join(__dirname, 'models', 'yolox-nano.onnx'), {
      executionProviders: ['cpu'], intraOpNumThreads: 1, interOpNumThreads: 1,
    });
    session.catch(() => { session = null; });
  }
  const meta = await sharp(raw).metadata();
  const { width, height } = dimensioniFoto(meta);
  const image = meta.orientation > 1 ? await sharp(raw).rotate().toBuffer() : raw;
  const model = await session;
  const scan = region => detectRegion(ort, model, image, width, height, region);
  const initial = await scan({ left: 0, top: 0, width, height });
  if (initial?.hasBike && initial.score >= 0.57 && initial.focus.x > 0.02 && initial.focus.x + initial.focus.w < 0.98) return initial.focus;

  // Un arrivo ripreso da lontano può lasciare il corridore minuscolo nella
  // foto, tra spettatori vicini. Due ritagli sovrapposti aiutano a leggere
  // la zona della corsa senza ingrandire gli spettatori sui bordi.
  const candidates = [initial];
  for (const fraction of [0.15, 0.30]) {
    candidates.push(await scan({
      left: Math.floor(width * fraction), top: Math.floor(height * 0.26),
      width: Math.max(1, Math.floor(width * 0.55)), height: Math.max(1, Math.floor(height * 0.69)),
    }));
  }
  return candidates.filter(candidate => candidate?.score >= 0.38).sort((a, b) => b.strength - a.strength)[0]?.focus || null;
}

function trovaSoggetto(raw) {
  if (!raw) return Promise.resolve(null);
  const key = crypto.createHash('sha256').update(raw).digest('hex');
  if (cache.has(key)) return cache.get(key);
  if (active >= 2) return Promise.resolve(null);
  active++;
  const pending = infer(raw).catch(() => {
    cache.delete(key);
    return null;
  }).finally(() => { active--; });
  cache.set(key, pending);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  return pending;
}

module.exports = { trovaSoggetto, dimensioniFoto };
