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

function strength(box) {
  return box.score ** 2 * box.area ** 0.30 * (box.clipped ? 0.40 : 1);
}

function findBike(person, bikes) {
  return bikes.find(box =>
    box.cy > person.cy + (person.b - person.t) * 0.12 && box.t < person.b &&
    box.b > person.cy && Math.abs(box.cx - person.cx) < (person.r - person.l) * 0.75 &&
    box.area < person.area * 2.7 && box.area > person.area * 0.20
  );
}

function frame(person, bike, width, height) {
  const l = Math.min(person.l, bike?.l ?? person.l);
  const r = Math.max(person.r, bike?.r ?? person.r);
  const b = Math.min(height, bike ? Math.max(person.b, bike.b) : person.b + (person.b - person.t) * 0.14);
  return { x: l / width, y: person.t / height, w: (r - l) / width, h: (b - person.t) / height };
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
        if (score < (bike > person ? 0.15 : 0.30)) continue;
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
  bikes.sort((a, b) => strength(b) - strength(a));
  const confidentBikes = bikes.filter(box => box.score >= 0.30);
  const riders = people.map(person => {
    const bike = findBike(person, confidentBikes);
    return { person, bike, strength: strength(person) * (bike ? 2.6 : 1) };
  });
  riders.sort((a, b) => b.strength - a.strength);
  return { riders, bikes };
}

function groupFrame(riders, width, height) {
  const people = [];
  for (const { person } of riders) {
    if (person.score < 0.55 || person.b - person.t < height * 0.35) continue;
    if (people.some(other => Math.abs(other.cx - person.cx) < width * 0.06)) continue;
    people.push(person);
  }
  if (people.length < 4) return null;
  const left = Math.min(...people.map(person => person.l));
  const right = Math.max(...people.map(person => person.r));
  const top = Math.min(...people.map(person => person.t));
  const bottom = Math.max(...people.map(person => person.b));
  return { x: left / width, y: top / height, w: (right - left) / width, h: (bottom - top) / height, group: true };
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
  const first = initial.riders[0];
  if (first?.bike && first.person.score >= 0.57) {
    const focus = frame(first.person, first.bike, width, height);
    if (focus.x > 0.02 && focus.x + focus.w < 0.98) return focus;
  }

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
  const ranked = candidates.flatMap(scan => scan.riders).filter(candidate => candidate.person.score >= 0.38);
  ranked.sort((a, b) => b.strength - a.strength);
  const paired = ranked.find(candidate => candidate.bike);
  if (paired) return frame(paired.person, paired.bike, width, height);

  // Un'impennata o una bici parzialmente coperta può essere rilevata solo
  // nella foto intera. Controlla se lo zoom su quella zona conferma il ciclista.
  const weakBike = initial.bikes[0];
  if (weakBike) {
    const w = Math.min(width, Math.max(Math.round(width * 0.36), Math.round((weakBike.r - weakBike.l) * 2.5)));
    const h = Math.min(height, Math.max(Math.round(height * 0.50), Math.round((weakBike.b - weakBike.t) * 2.3)));
    const left = Math.max(0, Math.min(width - w, Math.round(weakBike.cx - w / 2)));
    const top = Math.max(0, Math.min(height - h, Math.round(weakBike.cy - h * 0.63)));
    const detail = await scan({ left, top, width: w, height: h });
    const rider = detail.riders.find(({ person }) => person.score >= 0.34 && !person.clipped && findBike(person, [weakBike]));
    if (rider) return frame(rider.person, weakBike, width, height);
  }

  const group = groupFrame(initial.riders, width, height);
  if (group) return group;
  const best = ranked[0];
  return best ? frame(best.person, null, width, height) : null;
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
