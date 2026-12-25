/**
 * CM: собственный компрессор со смешиванием контекстов (context mixing, в духе lpaq).
 * Побитовое предсказание: несколько моделей (порядки 1-4, 6, слово, разреженный контекст, match-модель)
 * выдают вероятности, нейросеть-смеситель объединяет их, арифметический кодер записывает результат.
 * Только целочисленная арифметика: кодер и декодер получают одинаковые предсказания.
 */
const SQ = [1, 2, 3, 6, 10, 16, 27, 45, 73, 120, 194, 310, 488, 747, 1101, 1546, 2047, 2549, 2994, 3348, 3607, 3785,
  3901, 3975, 4022, 4050, 4068, 4079, 4085, 4089, 4092, 4093, 4094];
function squash(d: number): number {
  if (d > 2047) return 4095;
  if (d < -2047) return 0;
  const w = d & 127;
  const i = (d >> 7) + 16;
  return (SQ[i]! * (128 - w) + SQ[i + 1]! * w + 64) >> 7;
}
const SQUASH = new Int16Array(4096);
for (let i = 0; i < 4096; i++) SQUASH[i] = squash(i - 2048);
const STRETCH = new Int16Array(4096);
{
  let pi = 0;
  for (let x = -2047; x <= 2047; x++) {
    const v = squash(x);
    for (let i = pi; i <= v; i++) STRETCH[i] = x;
    pi = v + 1;
  }
  for (let i = pi; i < 4096; i++) STRETCH[i] = 2047;
}
const APM_ROW = new Uint16Array(33);
for (let j = 0; j < APM_ROW.length; j++) APM_ROW[j] = squash((j - 16) * 128) * 16;
const RATE = new Int32Array(1024);
for (let i = 0; i < 1024; i++) RATE[i] = Math.floor(65536 / (i + 1.5));

const NCTX = 7; // хешируемые контексты
const NIN = NCTX + 3; // + order0 + match + bias
const MBITS = 22;
export const CM_MAX_SIZE = 16 * 1024 * 1024;

function tableBits(size: number): number {
  return Math.min(22, Math.max(16, Math.ceil(Math.log2(size + 1)) + 3));
}

class Model {
  // таблицы вероятностей (16 бит) и счётчиков для каждого контекста
  readonly tbits: number;
  readonly tsize: number;
  readonly state: Uint32Array;
  readonly p0 = new Uint16Array(256).fill(32768);
  readonly n0 = new Uint8Array(256);
  readonly hashes = new Int32Array(NCTX);
  readonly idx = new Int32Array(NCTX);
  readonly st = new Int32Array(NIN);
  // смеситель
  readonly SETS = 256 * 4;
  readonly w = new Int32Array(this.SETS * NIN).fill(1 << 14);
  wbase = 0;
  pr = 2048;
  // match-модель
  readonly buf: Uint8Array;
  readonly mt = new Int32Array(1 << MBITS);
  matchPtr = -1;
  matchLen = 0;
  predictedBit = 0;
  readonly mp = new Uint16Array(64 * 2).fill(32768);
  readonly mn = new Uint8Array(64 * 2);
  mIdx = 0;
  // APM
  readonly apm = new Uint16Array(65536 * 33);
  apmIdx = 0;
  apmW = 0;
  // состояние
  c0 = 1;
  c4 = 0;
  c8 = 0;
  word = 0;
  pos = 0;
  bitPos = 0;
  pmix = 2048;

  constructor(buf: Uint8Array, size: number) {
    this.buf = buf;
    this.tbits = tableBits(size);
    this.tsize = 1 << this.tbits;
    this.state = new Uint32Array(NCTX * this.tsize);
    this.apm.set(APM_ROW);
    for (let end = 33; end < this.apm.length; end *= 2) this.apm.copyWithin(end, 0, end);
    this.byteUpdate();
    this.predict();
  }

  private byteUpdate() {
    const c4 = this.c4, c8 = this.c8;
    const h = this.hashes;
    h[0] = Math.imul((c4 & 0xff) + 1, 0x2F0B4A27);
    h[1] = Math.imul((c4 & 0xffff) + 0x10000, 0x6F4F2A35) ^ 0x1234567;
    h[2] = Math.imul((c4 & 0xffffff) + 0x3000000, 0x5BD1E995) ^ 0x2345678;
    h[3] = Math.imul(c4 ^ 0x4000000, 0x27D4EB2F) ^ 0x3456789;
    h[4] = Math.imul(c4, 0x165667B1) ^ Math.imul((c8 & 0xffff) + 0x7000000, 0x9E3779B1) ^ 0x456789A;
    h[5] = Math.imul(this.word + 0x5000000, 0x85EBCA6B) ^ Math.imul(c4 & 0xff, 0xC2B2AE35) ^ 0x56789AB;
    h[6] = Math.imul((c4 & 0xffff00) + 0x6000000, 0x7FEB352D) ^ 0x6789ABC; // разреженный: байты 2-3
    const shift = 32 - this.tbits;
    for (let i = 0; i < NCTX; i++) h[i] = h[i]! >>> shift;
    // match
    const buf = this.buf, pos = this.pos;
    if (this.matchLen > 0 && this.matchPtr >= 0 && buf[this.matchPtr] === (c4 & 0xff)) {
      this.matchLen++;
      this.matchPtr++;
    } else {
      this.matchLen = 0;
    }
    if (pos >= 6) {
      const key = (Math.imul(c4, 0x9E3779B1) ^ Math.imul(c8 & 0xffff, 0x85EBCA6B)) >>> (32 - MBITS);
      if (this.matchLen === 0) {
        const cand = this.mt[key]! - 1;
        if (cand >= 0) {
          let len = 0;
          while (len < 32 && cand - len - 1 >= 0 && buf[cand - len - 1] === buf[pos - len - 1]) len++;
          if (len >= 6) { this.matchLen = len; this.matchPtr = cand; }
        }
      }
      this.mt[key] = pos + 1;
    }
  }

  predict() {
    const c0 = this.c0;
    const st = this.st;
    const mul = Math.imul(c0, 0x9E3779B1) >>> (32 - this.tbits);
    const idx = this.idx, pstate = this.state, h = this.hashes, stride = this.tsize;
    const j0 = 0 * stride + (h[0]! ^ mul); idx[0] = j0; st[0] = STRETCH[((pstate[j0]! & 65535) ^ 32768) >>> 4]!;
    const j1 = 1 * stride + (h[1]! ^ mul); idx[1] = j1; st[1] = STRETCH[((pstate[j1]! & 65535) ^ 32768) >>> 4]!;
    const j2 = 2 * stride + (h[2]! ^ mul); idx[2] = j2; st[2] = STRETCH[((pstate[j2]! & 65535) ^ 32768) >>> 4]!;
    const j3 = 3 * stride + (h[3]! ^ mul); idx[3] = j3; st[3] = STRETCH[((pstate[j3]! & 65535) ^ 32768) >>> 4]!;
    const j4 = 4 * stride + (h[4]! ^ mul); idx[4] = j4; st[4] = STRETCH[((pstate[j4]! & 65535) ^ 32768) >>> 4]!;
    const j5 = 5 * stride + (h[5]! ^ mul); idx[5] = j5; st[5] = STRETCH[((pstate[j5]! & 65535) ^ 32768) >>> 4]!;
    const j6 = 6 * stride + (h[6]! ^ mul); idx[6] = j6; st[6] = STRETCH[((pstate[j6]! & 65535) ^ 32768) >>> 4]!;
    st[NCTX] = STRETCH[this.p0[c0]! >> 4]!;
    // match
    let mctx = 0;
    if (this.matchLen > 0) {
      const pb = this.buf[this.matchPtr]!;
      const expectedHigh = (pb | 256) >> (8 - this.bitPos);
      if (expectedHigh === c0) {
        this.predictedBit = (pb >> (7 - this.bitPos)) & 1;
        const lb = this.matchLen > 31 ? 31 : this.matchLen;
        this.mIdx = lb * 2 + this.predictedBit;
        const s = STRETCH[this.mp[this.mIdx]! >> 4]!;
        st[NCTX + 1] = s;
        mctx = this.matchLen < 16 ? 1 : this.matchLen < 32 ? 2 : 3;
      } else { st[NCTX + 1] = 0; this.mIdx = -1; this.matchLen = 0; }
    } else { st[NCTX + 1] = 0; this.mIdx = -1; }
    st[NCTX + 2] = 256;
    // смеситель
    this.wbase = (mctx * 256 + c0) * NIN;
    const w = this.w, wb = this.wbase;
    const dot = w[wb + 0]! * st[0]! +
      w[wb + 1]! * st[1]! +
      w[wb + 2]! * st[2]! +
      w[wb + 3]! * st[3]! +
      w[wb + 4]! * st[4]! +
      w[wb + 5]! * st[5]! +
      w[wb + 6]! * st[6]! +
      w[wb + 7]! * st[7]! +
      w[wb + 8]! * st[8]! +
      w[wb + 9]! * st[9]!;
    let pm = dot >> 16;
    if (pm > 2047) pm = 2047; else if (pm < -2047) pm = -2047;
    this.pmix = SQUASH[pm + 2048]!;
    // APM по контексту порядка 1
    const s = pm + 2048; // 1..4095
    const lo = s >> 7, wt = s & 127;
    this.apmIdx = (((this.c4 & 0xff) << 8) | c0) * 33 + lo;
    this.apmW = wt;
    const pa = ((this.apm[this.apmIdx]! * (128 - wt) + this.apm[this.apmIdx + 1]! * wt) >> 11);
    let p = (this.pmix + 3 * pa + 2) >> 2;
    if (p < 1) p = 1; else if (p > 4095) p = 4095;
    this.pr = p;
  }

  update(y: number) {
    // счётчики
    const idx = this.idx, states = this.state, target = (y << 16) - y;
    { const j = idx[0]!, old = states[j]!, n = old >>> 16, p = (old & 65535) ^ 32768; states[j] = ((n < 255 ? n+1 : n) << 16) | (((p + (((target - p) * RATE[n]!) >> 16)) & 65535) ^ 32768); }
    { const j = idx[1]!, old = states[j]!, n = old >>> 16, p = (old & 65535) ^ 32768; states[j] = ((n < 255 ? n+1 : n) << 16) | (((p + (((target - p) * RATE[n]!) >> 16)) & 65535) ^ 32768); }
    { const j = idx[2]!, old = states[j]!, n = old >>> 16, p = (old & 65535) ^ 32768; states[j] = ((n < 255 ? n+1 : n) << 16) | (((p + (((target - p) * RATE[n]!) >> 16)) & 65535) ^ 32768); }
    { const j = idx[3]!, old = states[j]!, n = old >>> 16, p = (old & 65535) ^ 32768; states[j] = ((n < 127 ? n+1 : n) << 16) | (((p + (((target - p) * RATE[n]!) >> 16)) & 65535) ^ 32768); }
    { const j = idx[4]!, old = states[j]!, n = old >>> 16, p = (old & 65535) ^ 32768; states[j] = ((n < 127 ? n+1 : n) << 16) | (((p + (((target - p) * RATE[n]!) >> 16)) & 65535) ^ 32768); }
    { const j = idx[5]!, old = states[j]!, n = old >>> 16, p = (old & 65535) ^ 32768; states[j] = ((n < 127 ? n+1 : n) << 16) | (((p + (((target - p) * RATE[n]!) >> 16)) & 65535) ^ 32768); }
    { const j = idx[6]!, old = states[j]!, n = old >>> 16, p = (old & 65535) ^ 32768; states[j] = ((n < 255 ? n+1 : n) << 16) | (((p + (((target - p) * RATE[n]!) >> 16)) & 65535) ^ 32768); }
    {
      const n = this.n0[this.c0]!, p = this.p0[this.c0]!;
      this.p0[this.c0] = p + ((((y << 16) - y - p) * RATE[n]!) >> 16);
      if (n < 255) this.n0[this.c0] = n + 1;
    }
    if (this.mIdx >= 0) {
      const n = this.mn[this.mIdx]!, p = this.mp[this.mIdx]!;
      // mp хранит вероятность того, что бит = 1 при данном предсказании
      this.mp[this.mIdx] = p + ((((y << 16) - y - p) * RATE[n]!) >> 16);
      if (n < 255) this.mn[this.mIdx] = n + 1;
    }
    // смеситель
    const err = ((y << 12) - this.pmix) * 6;
    const w = this.w, wb = this.wbase, st = this.st;
    w[wb + 0] = w[wb + 0]! + ((st[0]! * err + 0x2000) >> 14);
    w[wb + 1] = w[wb + 1]! + ((st[1]! * err + 0x2000) >> 14);
    w[wb + 2] = w[wb + 2]! + ((st[2]! * err + 0x2000) >> 14);
    w[wb + 3] = w[wb + 3]! + ((st[3]! * err + 0x2000) >> 14);
    w[wb + 4] = w[wb + 4]! + ((st[4]! * err + 0x2000) >> 14);
    w[wb + 5] = w[wb + 5]! + ((st[5]! * err + 0x2000) >> 14);
    w[wb + 6] = w[wb + 6]! + ((st[6]! * err + 0x2000) >> 14);
    w[wb + 7] = w[wb + 7]! + ((st[7]! * err + 0x2000) >> 14);
    w[wb + 8] = w[wb + 8]! + ((st[8]! * err + 0x2000) >> 14);
    w[wb + 9] = w[wb + 9]! + ((st[9]! * err + 0x2000) >> 14);
    // APM
    const t = (y << 16) + (y << 5) - y - y;
    const a = this.apmIdx;
    if (this.apmW < 64) this.apm[a] = this.apm[a]! + ((t - this.apm[a]!) >> 6);
    else this.apm[a + 1] = this.apm[a + 1]! + ((t - this.apm[a + 1]!) >> 6);
    // состояние
    this.c0 = (this.c0 << 1) | y;
    this.bitPos++;
    if (this.bitPos === 8) {
      const c = this.c0 & 0xff;
      this.buf[this.pos] = c;
      this.pos++;
      this.c8 = (this.c8 << 8) | (this.c4 >>> 24);
      this.c4 = ((this.c4 << 8) | c) | 0;
      const isLetter = (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c >= 128;
      this.word = isLetter ? (Math.imul(this.word, 0x2F0B4A27) + c + 1) | 0 : 0;
      this.c0 = 1;
      this.bitPos = 0;
      this.byteUpdate();
    }
    this.predict();
  }
}

export function encodeCm(input: Uint8Array, bestSize = Infinity): Buffer | null {
  const n = input.length;
  if (bestSize <= 4) return null;
  const out = Buffer.allocUnsafe(Math.min(n + (n >> 2) + 1024, bestSize));
  const model = new Model(new Uint8Array(n + 8), n);
  let o = 0;
  let x1 = 0, x2 = 0xffffffff;
  for (let i = 0; i < n; i++) {
    const c = input[i]!;
    for (let b = 7; b >= 0; b--) {
      const y = (c >> b) & 1;
      const xmid = x1 + ((x2 - x1) >>> 12) * model.pr;
      if (y) x2 = xmid; else x1 = xmid + 1;
      model.update(y);
      while (((x1 ^ x2) & 0xff000000) === 0) {
        if (o >= out.length || o + 5 >= bestSize) return null;
        out[o++] = x2 >>> 24;
        x1 = (x1 << 8) >>> 0;
        x2 = ((x2 << 8) | 255) >>> 0;
      }
    }
  }
  if (o + 4 > out.length || o + 4 >= bestSize) return null;
  out[o++] = x1 >>> 24; out[o++] = (x1 >>> 16) & 255; out[o++] = (x1 >>> 8) & 255; out[o++] = x1 & 255;
  return out.subarray(0, o);
}

export function decodeCm(payload: Uint8Array, originalSize: number): Buffer {
  const out = Buffer.allocUnsafe(originalSize);
  const model = new Model(new Uint8Array(originalSize + 8), originalSize);
  let ip = 0;
  let x1 = 0, x2 = 0xffffffff, x = 0;
  if (payload.length < 4) throw new Error('CM payload truncated');
  for (let i = 0; i < 4; i++) x = ((x << 8) | payload[ip++]!) >>> 0;
  for (let i = 0; i < originalSize; i++) {
    let c = 0;
    for (let b = 0; b < 8; b++) {
      const xmid = x1 + ((x2 - x1) >>> 12) * model.pr;
      const y = x <= xmid ? 1 : 0;
      if (y) x2 = xmid; else x1 = xmid + 1;
      model.update(y);
      c = (c << 1) | y;
      while (((x1 ^ x2) & 0xff000000) === 0) {
        x1 = (x1 << 8) >>> 0;
        x2 = ((x2 << 8) | 255) >>> 0;
        if (ip >= payload.length) throw new Error('CM payload truncated');
        x = ((x << 8) | payload[ip++]!) >>> 0;
      }
    }
    out[i] = c;
  }
  if (ip !== payload.length) throw new Error('CM payload length mismatch');
  return out;
}
