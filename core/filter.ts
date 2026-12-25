import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';
import { ArchiveError } from './types.js';
import { columnarEncode, columnarDecode, columnarDelta } from './records.js';

import { radixDecode, radixEncode } from './radix.js';
import { encodeRansDelta, decodeRansDelta } from './rans.js';
import { numericColumnsEncode, numericColumnsDecode } from './numeric-columns.js';

export const FILTER_MAX_SIZE = 8 * 1024 * 1024;

/** Reversible little-endian word delta, then byte-plane shuffle.
 * Width 1 is ordinary byte delta. Remaining partial word bytes are copied verbatim.
 * Width is stored as the first byte of the payload.
 */
export const FILTER_WIDTHS = [1, 2, 4] as const;
type Width = typeof FILTER_WIDTHS[number];

export function filterBytes(input: Buffer, width: Width): Buffer {
  const count = Math.floor(input.length / width);
  const output = Buffer.allocUnsafe(input.length);
  let previous = 0;
  for (let i = 0; i < count; i++) {
    const value = width === 1 ? input[i]! : width === 2 ? input.readUInt16LE(i * 2) : input.readUInt32LE(i * 4);
    const delta = (value - previous) >>> 0;
    previous = value;
    for (let j = 0; j < width; j++) output[j * count + i] = (delta >>> (j * 8)) & 255;
  }
  input.copy(output, count * width, count * width);
  return output;
}

export function unfilterBytes(input: Buffer, width: Width): Buffer {
  const count = Math.floor(input.length / width);
  const output = Buffer.allocUnsafe(input.length);
  let previous = 0;
  for (let i = 0; i < count; i++) {
    let delta = 0;
    for (let j = 0; j < width; j++) delta |= input[j * count + i]! << (j * 8);
    const value = (previous + delta) >>> 0;
    previous = value;
    if (width === 1) output[i] = value & 255;
    else if (width === 2) output.writeUInt16LE(value & 65535, i * 2);
    else output.writeUInt32LE(value, i * 4);
  }
  input.copy(output, count * width, count * width);
  return output;
}

function pack(input: Buffer, quality: number, maxOutputLength?: number): Buffer {
  return brotliCompressSync(input, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: quality,
      [constants.BROTLI_PARAM_LGWIN]: 24,
      [constants.BROTLI_PARAM_SIZE_HINT]: input.length,
    },
    ...(maxOutputLength === undefined ? {} : { maxOutputLength }),
  });
}

function ransFilter(input: Buffer, width: 2 | 4, limit: number, order: 1 | 2): Buffer | undefined {
  const packed = encodeRansDelta(input, width, limit - 1, order);
  return packed && Buffer.concat([Buffer.from([20 + order]), packed]);
}

export function encodeNumericDeltas(input: Buffer, order: 1 | 2): Buffer | undefined {
  if (input.length > FILTER_MAX_SIZE) return;
  let best: Buffer | undefined;
  for (const width of [2, 4] as const) {
    const candidate = ransFilter(input, width, best?.length ?? Infinity, order);
    if (candidate && (!best || candidate.length < best.length)) best = candidate;
  }
  return best;
}

/** Try only promising filters, selected by actual compression of a bounded sample. */
export function encodeFiltered(input: Buffer, bestSize: number): Buffer | undefined {
  if (input.length < 128 || input.length > FILTER_MAX_SIZE || bestSize <= 8) return;
  const sampleSize = 8192;
  const middle = Math.floor(input.length / 8) * 4;
  const sample = input.length <= sampleSize * 2 ? input :
    Buffer.concat([input.subarray(0, sampleSize), input.subarray(middle, middle + sampleSize)]);
  const normalSize = pack(sample, 4).length;
  let mode: number | undefined;
  let size = normalSize * 0.85;
  for (const w of FILTER_WIDTHS) {
    const compressed = pack(filterBytes(sample, w), 4).length;
    if (compressed < size) {
      size = compressed;
      mode = w;
    }
  }
  // Plain byte-plane shuffling can help UTF-16 and interleaved binary fields.
  for (const w of [2, 4] as const) {
    const compressed = pack(shuffle(sample, w), 4).length;
    if (compressed < size) {
      size = compressed;
      mode = w + 8;
    }
  }
  let best: Buffer | undefined;
  // Small-alphabet differences in integer data can be stored in base N,
  // avoiding byte granularity and the extra dictionary cost of a generic codec.
  for (const width of [2, 4] as const) {
    const hasSmallAlphabet = radixEncode(sample, width, sample.length);
    if (hasSmallAlphabet) {
      const candidate = radixEncode(input, width, bestSize - 1);
      if (candidate && candidate.length + 1 < bestSize) {
        bestSize = candidate.length + 1;
        best = Buffer.concat([Buffer.from([20]), candidate]);
      }
    }
    // Use a continuous sample so a join between distant offsets cannot add
    // an artificial delta to the alphabet.
    const prefix = input.subarray(0, sampleSize);
    for (const order of [1, 2] as const) {
      if (!(order === 1 && hasSmallAlphabet) && !encodeRansDelta(prefix, width, sampleSize, order)) continue;
      const entropy = ransFilter(input, width, bestSize, order);
      if (entropy && entropy.length < bestSize) {
        bestSize = entropy.length;
        best = entropy;
      }
    }
  }
  function tryCandidate(filtered: Buffer, id: number, qualities: number[]) {
    for (const q of qualities) {
      if (bestSize <= 2) break;
      try {
        const candidate = pack(filtered, q, bestSize - 1);
        if (candidate.length + 1 < bestSize) {
          bestSize = candidate.length + 1;
          best = Buffer.concat([Buffer.from([id]), candidate]);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ERR_BUFFER_TOO_LARGE') throw error;
      }
    }
  }
  if (mode !== undefined) tryCandidate(mode > 8 ? shuffle(input, mode - 8) : filterBytes(input, mode as Width), mode, [4, 8]);
  // Legacy .doc/.xls/.ppt (OLE compound files) often contain UTF-16LE streams.
  // Try byte-plane shuffling at high quality even when the small sample is inconclusive.
  const ole = input.length >= 8 && input.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'));
  if (ole && input.length <= 1024 * 1024) tryCandidate(shuffle(input, 2), 10, [11]);
  // Columns can substantially improve simple CSV/TSV and arrays of uniform JSON objects.
  // Limit layout analysis to plausible text with many separators and a bounded file size.
  const textPrefix = input.subarray(0, Math.min(4096, input.length));
  if (!textPrefix.includes(0) && (textPrefix.includes(10) || textPrefix[0] === 91)) {
    const columnar = columnarEncode(input);
    if (columnar) {
      tryCandidate(columnar, 5, [6, 9]);
      const beforeNumeric = bestSize;
      if (input.length <= 1024 * 1024) {
        const numeric = numericColumnsEncode(columnar, input.length);
        if (numeric) {
          tryCandidate(numeric, 7, [6, 11]);
          // New packed representation competes with the unchanged predictor.
          const packed = numericColumnsEncode(columnar, input.length, true);
          if (packed && !packed.equals(numeric)) tryCandidate(packed, 8, [6, 11]);
        }
      }
      const delta = columnarDelta(columnar, input.length);
      // The new expensive delta branch is unnecessary when an exact numeric
      // transform already beats the old columnar archive by a wide margin.
      tryCandidate(delta, 6, bestSize < beforeNumeric * 0.65 ? [6] : input.length <= 1024 * 1024 ? [6, 11] : [6, 9]);
    }
  }
  return best;
}

function shuffle(input: Buffer, width: number, inverse = false): Buffer {
  const count = Math.floor(input.length / width);
  const out = Buffer.allocUnsafe(input.length);
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < width; j++) {
      const a = i * width + j, b = j * count + i;
      if (inverse) out[a] = input[b]!;
      else out[b] = input[a]!;
    }
  }
  input.copy(out, count * width, count * width);
  return out;
}

export function decodeFiltered(payload: Buffer, originalSize: number): Buffer {
  try {
    const mode = payload[0]!;
    if (originalSize > FILTER_MAX_SIZE || ![1, 2, 4, 5, 6, 7, 8, 10, 12, 20, 21, 22].includes(mode) || payload.length < 2) throw new Error('Invalid filter');
    if (mode === 20) return radixDecode(payload.subarray(1), originalSize);
    if (mode === 21 || mode === 22) return decodeRansDelta(payload.subarray(1), originalSize, mode === 21 ? 1 : 2);
    const compressed = payload.subarray(1);
    const result = brotliDecompressSync(compressed, { maxOutputLength: Math.max(1, (mode === 5 || mode === 6 || mode === 7 || mode === 8) ? originalSize * 2 + 37 : originalSize), info: true }) as unknown as {
      buffer: Buffer; engine: { bytesWritten: number };
    };
    if (result.engine.bytesWritten !== compressed.length) throw new Error('Trailing payload');
    if (mode === 7 || mode === 8) return columnarDecode(numericColumnsDecode(result.buffer, originalSize, mode === 8), originalSize);
    if (mode === 5 || mode === 6) return columnarDecode(mode === 6 ? columnarDelta(result.buffer, originalSize, true) : result.buffer, originalSize);
    if (result.buffer.length !== originalSize) throw new Error('Invalid size');
    return mode > 8 ? shuffle(result.buffer, mode - 8, true) : unfilterBytes(result.buffer, mode as Width);
  } catch {
    throw new ArchiveError('INVALID_BROTLI_FILTER', 'Повреждённые данные Brotli с предобработкой.');
  }
}
