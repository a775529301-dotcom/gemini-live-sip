'use strict';

// Pure JS G.711 A-law (PCMA) & u-law (PCMU) codecs + linear resampling for 8kHz <-> 16kHz / 24kHz.

function linearToAlaw(sample) {
  let s = sample;
  if (s >= 0) {
    s = Math.min(s, 32767);
  } else {
    s = Math.max(s, -32768);
  }
  const isNeg = s < 0;
  if (isNeg) s = -s;
  if (s > 32635) s = 32635;
  const sign = isNeg ? 0x00 : 0x80;

  let exp = 7;
  for (let expMask = 0x4000; (s & expMask) === 0 && exp > 0; exp--, expMask >>= 1) {
    // find highest bit
  }
  const mantissa = (s >> (exp === 0 ? 4 : exp + 3)) & 0x0f;
  const alaw = sign | (exp << 4) | mantissa;
  return (alaw ^ 0x55) & 0xff;
}

function alawToLinear(alawByte) {
  let a = alawByte ^ 0x55;
  let t = (a & 0x0f) << 4;
  const seg = (a & 0x70) >> 4;
  if (seg === 0) {
    t += 8;
  } else if (seg === 1) {
    t += 0x108;
  } else {
    t += 0x108;
    t <<= seg - 1;
  }
  return a & 0x80 ? t : -t;
}

function linearToUlaw(sample) {
  const BIAS = 0x84;
  const CLIP = 32635;
  let s = sample;
  let sign = (s >> 8) & 0x80;
  if (sign !== 0) s = -s;
  if (s > CLIP) s = CLIP;
  s += BIAS;

  let exp = 7;
  for (let expMask = 0x4000; (s & expMask) === 0 && exp > 0; exp--, expMask >>= 1) {
    // find highest bit
  }
  const mantissa = (s >> (exp + 3)) & 0x0f;
  return (~(sign | (exp << 4) | mantissa)) & 0xff;
}

function ulawToLinear(ulawByte) {
  const u = (~ulawByte) & 0xff;
  let t = ((u & 0x0f) << 3) + 0x84;
  t <<= (u & 0x70) >> 4;
  return u & 0x80 ? 0x84 - t : t - 0x84;
}

function decodeG711ToPcm16(buf, codec = 'PCMA') {
  const out = new Int16Array(buf.length);
  const fn = codec === 'PCMU' ? ulawToLinear : alawToLinear;
  for (let i = 0; i < buf.length; i++) {
    out[i] = fn(buf[i]);
  }
  return out;
}

function encodePcm16ToG711(samples, codec = 'PCMA') {
  const out = Buffer.allocUnsafe(samples.length);
  const fn = codec === 'PCMU' ? linearToUlaw : linearToAlaw;
  for (let i = 0; i < samples.length; i++) {
    out[i] = fn(samples[i]);
  }
  return out;
}

// Upsample 8kHz Int16Array -> 16kHz Int16Array (linear interpolation)
function resample8kTo16k(input) {
  const out = new Int16Array(input.length * 2);
  for (let i = 0; i < input.length; i++) {
    const a = input[i];
    const b = i + 1 < input.length ? input[i + 1] : a;
    out[i * 2] = a;
    out[i * 2 + 1] = (a + b) >> 1;
  }
  return out;
}

// Downsample 24kHz Int16Array -> 8kHz Int16Array (3-sample average anti-aliasing)
function resample24kTo8k(input) {
  const outLen = Math.floor(input.length / 3);
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const j = i * 3;
    out[i] = Math.round((input[j] + input[j + 1] + input[j + 2]) / 3);
  }
  return out;
}

function int16ToBufferLE(samples) {
  return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
}

function bufferLEToInt16(buf) {
  const len = Math.floor(buf.length / 2);
  const out = new Int16Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = buf.readInt16LE(i * 2);
  }
  return out;
}

module.exports = {
  linearToAlaw,
  alawToLinear,
  linearToUlaw,
  ulawToLinear,
  decodeG711ToPcm16,
  encodePcm16ToG711,
  resample8kTo16k,
  resample24kTo8k,
  int16ToBufferLE,
  bufferLEToInt16
};
