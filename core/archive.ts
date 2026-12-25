import { timingSafeEqual } from 'node:crypto';
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants, deflateRawSync, inflateRawSync } from 'node:zlib';
import { decodeRle, rleEncodedSize, writeRle } from './rle.js';
import { decodeLz, encodeLzChunks } from './lz.js';
import { CM_MAX_SIZE, decodeCm, encodeCm } from './cm.js';
import { encodeFiltered, decodeFiltered, encodeNumericDeltas } from './filter.js';
import { encodeSegmented, decodeSegmented } from './segmented.js';
import { encodeHeader, parseArchive, safeFilename, sha256 } from './format.js';
import { ArchiveError, checkOriginalSize, isMethod, type Codec, type Method } from './types.js';

/**
 * Brotli quality is chosen by input size so that the whole operation stays well inside
 * the 120 s limit: q11 ~2 s/MB, q10 ~1 s/MB, q9 ~0.1 s/MB (measured on Node 22).
 */
/** Верхняя граница размера файла, для которого AUTO пробует CM (время ~3 с на МиБ). */
export const CM_AUTO_MAX_SIZE = 4 * 1024 * 1024;

export function brotliQuality(size: number): number {
  if (size <= 8 * 1024 * 1024) return 11;
  if (size <= 32 * 1024 * 1024) return 10;
  return 9;
}

function brotliEncode(bytes: Buffer, maxOutputLength?: number, quality = brotliQuality(bytes.length)): Buffer {
  return brotliCompressSync(bytes, {
    params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: quality,
      [zlibConstants.BROTLI_PARAM_LGWIN]: 24,
      [zlibConstants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
    },
    ...(maxOutputLength === undefined ? {} : { maxOutputLength }),
  });
}

/** Independent of HTTP. AUTO compares actual payloads; headers have equal length. */
export function compress(bytes: Buffer, filename: string, method: Method = 'auto') {
  checkOriginalSize(bytes.length);
  if (!isMethod(method)) throw new ArchiveError('INVALID_METHOD', 'Неизвестный метод сжатия.');
  if (method === 'cm' && bytes.length > CM_MAX_SIZE) {
    throw new ArchiveError('CM_TOO_LARGE', 'Метод cm доступен для файлов до 16 MiB.');
  }
  let payloadSize = bytes.length;
  let chunks: Buffer[] = [bytes];
  let codec: Codec = 'STORE';
  if (method === 'rle' || method === 'auto') {
    const size = rleEncodedSize(bytes);
    if (method === 'rle' || size < payloadSize) {
      payloadSize = size;
      chunks = [];
      codec = 'RLE';
    }
  }
  if (method === 'lz' || method === 'auto') {
    const candidate = encodeLzChunks(bytes, method === 'auto' ? payloadSize : Infinity);
    if (candidate && (method === 'lz' || candidate.length < payloadSize)) {
      payloadSize = candidate.length;
      chunks = candidate.chunks;
      codec = 'LZ';
    }
  }
  if (method === 'deflate' || method === 'auto') {
    if (method === 'deflate' || payloadSize > 0) {
      try {
        const candidate = deflateRawSync(bytes, { level: 6, windowBits: 15, memLevel: 8,
          ...(method === 'auto' ? { maxOutputLength: payloadSize } : {}) });
        if (method === 'deflate' || candidate.length < payloadSize) {
          payloadSize = candidate.length;
          chunks = [candidate];
          codec = 'DEFLATE';
        }
      } catch (error) {
        if (method !== 'auto' || (error as NodeJS.ErrnoException).code !== 'ERR_BUFFER_TOO_LARGE') throw error;
      }
    }
  }
  function tryBrotli(quality = brotliQuality(bytes.length)) {
    try {
      const candidate = brotliEncode(bytes, method === 'auto' ? payloadSize : undefined, quality);
      if (method === 'brotli' || candidate.length < payloadSize) {
        payloadSize = candidate.length;
        chunks = [candidate];
        codec = 'BROTLI';
      }
    } catch (error) {
      if (method !== 'auto' || (error as NodeJS.ErrnoException).code !== 'ERR_BUFFER_TOO_LARGE') throw error;
    }
  }

  if (method === 'brotli') tryBrotli();
  let strongPreprocessing = false;
  if (method === 'auto') {
    const sizeBeforeBrotli = payloadSize;
    const rawBrotliUseful = sizeBeforeBrotli > 0 && sizeBeforeBrotli < bytes.length * 0.98;
    // Small or already highly compressible inputs rarely benefit from planning
    // extra transforms first. A tight early bound limits their fallback work.
    const rawBrotliFirst = rawBrotliUseful &&
      (bytes.length < 64 * 1024 || sizeBeforeBrotli * 64 < bytes.length);
    if (rawBrotliFirst) tryBrotli();
    if (bytes.length <= 8 * 1024 * 1024 && payloadSize > 4) {
      // The fast settings also provide a reference for assessing preprocessing.
      if (bytes.length <= 1024 * 1024 && payloadSize < bytes.length * 0.98) {
        tryBrotli(4);
        tryBrotli(7);
      } else {
        tryBrotli(4);
      }
    }
    const unfilteredSize = payloadSize;
    if (payloadSize > 4) {
      const candidate = encodeFiltered(bytes, payloadSize);
      if (candidate && candidate.length < payloadSize) {
        payloadSize = candidate.length;
        chunks = [candidate];
        codec = 'BROTLI_FILTER';
        const usesIntegerDeltas = candidate[0] === 21 || candidate[0] === 22;
        strongPreprocessing = bytes.length >= 64 * 1024 &&
          payloadSize * (usesIntegerDeltas ? 3 : 4) <= unfilteredSize;
      }
    }
    if (payloadSize > 8) {
      const candidate = encodeSegmented(bytes, payloadSize);
      if (candidate && candidate.length < payloadSize) {
        payloadSize = candidate.length;
        chunks = [candidate];
        codec = 'SEGMENTED';
        strongPreprocessing ||= payloadSize * 1.5 <= unfilteredSize;
      }
    }
    // A wide lead over the fast raw codecs is enough to avoid running two more
    // expensive whole-file encoders. Close comparisons still get the full pass.
    if (!strongPreprocessing && rawBrotliUseful && !rawBrotliFirst) {
      tryBrotli();
    }
  }
  if (method === 'cm' || (method === 'auto' && !strongPreprocessing &&
      bytes.length <= CM_AUTO_MAX_SIZE && payloadSize > 0 && payloadSize < bytes.length * 0.9)) {
    const candidate = encodeCm(bytes, method === 'auto' ? payloadSize : Infinity);
    if (candidate && (method === 'cm' || candidate.length < payloadSize)) {
      payloadSize = candidate.length;
      chunks = [candidate];
      codec = 'CM';
    }
  }
  if (method === 'rans' || method === 'rans2') {
    const candidate = encodeNumericDeltas(bytes, method === 'rans' ? 1 : 2);
    if (!candidate) {
      throw new ArchiveError('RANS_UNSUPPORTED_INPUT',
        'rANS подходит для двоичных рядов целых чисел до 8 MiB с повторяющимися разностями. Для другого файла выберите Auto.');
    }
    payloadSize = candidate.length;
    chunks = [candidate];
    codec = 'BROTLI_FILTER';
  }
  if (method === 'segmented') {
    const candidate = encodeSegmented(bytes, Infinity);
    if (!candidate) {
      throw new ArchiveError('SEGMENTS_UNSUPPORTED_INPUT',
        'Сегментный режим подходит для файлов от 64 KiB до 8 MiB с отдельными участками текста и двоичных данных. Для другого файла выберите Auto.');
    }
    payloadSize = candidate.length;
    chunks = [candidate];
    codec = 'SEGMENTED';
  }
  const name = safeFilename(filename);
  const header = encodeHeader(bytes, name, codec);
  const archive = Buffer.allocUnsafeSlow(header.length + payloadSize);
  archive.set(header);
  if (codec === 'RLE') writeRle(bytes, archive.subarray(header.length));
  else {
    let offset = header.length;
    for (const chunk of chunks) { archive.set(chunk, offset); offset += chunk.length; }
  }
  return { bytes: archive, filename: name, codec, originalSize: bytes.length };
}

export function decompress(archiveBytes: Buffer) {
  const { codec, originalSize, filename, hash, payload } = parseArchive(archiveBytes);
  let bytes: Buffer;
  if (codec === 'STORE') {
    bytes = payload;
  } else if (codec === 'RLE') {
    bytes = decodeRle(payload, originalSize);
  } else if (codec === 'LZ') {
    bytes = decodeLz(payload, originalSize);
  } else if (codec === 'CM') {
    if (originalSize > CM_MAX_SIZE) throw new ArchiveError('CM_TOO_LARGE', 'Размер для метода CM превышает 16 MiB.');
    try {
      bytes = decodeCm(payload, originalSize);
    } catch {
      throw new ArchiveError('INVALID_CM', 'Повреждённые данные CM.');
    }
  } else if (codec === 'SEGMENTED') {
    bytes = decodeSegmented(payload, originalSize);
  } else if (codec === 'BROTLI_FILTER') {
    bytes = decodeFiltered(payload, originalSize);
  } else if (codec === 'BROTLI') {
    try {
      const result = brotliDecompressSync(payload, { maxOutputLength: Math.max(1, originalSize), info: true }) as unknown as {
        buffer: Buffer; engine: { bytesWritten: number };
      };
      if (result.engine.bytesWritten !== payload.length) throw new Error('Trailing payload');
      bytes = result.buffer;
    } catch {
      throw new ArchiveError('INVALID_BROTLI', 'Повреждённый Brotli или превышен размер из заголовка.');
    }
  } else {
    try {
      // @types/node 22 omits the info:true return overload; Node returns this object.
      const result = inflateRawSync(payload, { maxOutputLength: Math.max(1, originalSize), info: true }) as unknown as {
        buffer: Buffer; engine: { bytesWritten: number };
      };
      // Node accepts trailing input by default. SARC requires exactly one payload.
      if (result.engine.bytesWritten !== payload.length) throw new Error('Trailing payload');
      bytes = result.buffer;
    } catch {
      throw new ArchiveError('INVALID_DEFLATE', 'Повреждённый DEFLATE или превышен размер из заголовка.');
    }
  }
  if (bytes.length !== originalSize) throw new ArchiveError('SIZE_MISMATCH', 'Восстановленный размер не совпадает с заголовком.');
  if (!timingSafeEqual(sha256(bytes), hash)) throw new ArchiveError('CHECKSUM_MISMATCH', 'Проверка SHA-256 не пройдена: архив повреждён.');
  return { bytes, filename, codec, originalSize, verified: true as const };
}
