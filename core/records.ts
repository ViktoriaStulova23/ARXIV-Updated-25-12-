/** Lossless columnar layout of simple, regularly delimited records.
 * Cell lengths are stored separately from bytes in each column, allowing
 * different-width fields and preserving all separators, whitespace and UTF-8 bytes.
 * Unsupported or irregular layouts return undefined and use the original codecs.
 */
const MAX_ROWS = 250_000;
const MAX_COLS = 32;
const MAX_CELLS = 1_000_000;

export function columnarEncode(input: Buffer): Buffer | undefined {
  const json = input[0] === 91 && input[1] === 123; // [{ ... },{ ... }]
  const jsonBoundary = Buffer.from('},{');
  const firstEnd = json ? input.indexOf(jsonBoundary) : input.indexOf(10);
  if (firstEnd < 0 || firstEnd > 4096) return;
  let separator = 44;
  if (!json) {
    for (const candidate of [9, 59, 44]) {
      if (input.subarray(0, firstEnd).includes(candidate)) { separator = candidate; break; }
    }
  }
  let columns = 1;
  for (let i = 0; i < firstEnd; i++) if (input[i] === separator) columns++;
  if (columns < 2 || columns > MAX_COLS) return;
  const cells: { start: number; end: number }[][] = Array.from({length: columns}, () => []);
  let start = 0, rows = 0;
  while (start < input.length) {
    const boundary = json ? input.indexOf(jsonBoundary, start) : input.indexOf(10, start);
    // Keep every original separator, including JSON's trailing comma between objects.
    const fieldEnd = boundary < 0 ? input.length : boundary + (json ? 1 : 0);
    const end = boundary < 0 ? input.length : boundary + (json ? 2 : 1);
    let cellStart = start, col = 0;
    for (let i = start; i < fieldEnd; i++) {
      if (input[i] === separator) {
        if (col >= columns - 1) return;
        cells[col++]!.push({start: cellStart, end: i+1});
        cellStart = i+1;
      }
    }
    if (col !== columns - 1 || cellStart >= end) return;
    cells[col]!.push({start: cellStart, end});
    if (++rows > MAX_ROWS || rows * columns > MAX_CELLS) return;
    start = end;
  }
  if (rows < 8) return;
  const out = Buffer.allocUnsafe(2*input.length + 5);
  out[0] = columns;
  out.writeUInt32LE(rows, 1);
  let p = 5;
  for (const column of cells) {
    for (const cell of column) {
      let length = cell.end - cell.start;
      while (length >= 128) {
        out[p++] = (length & 127) | 128;
        length >>>= 7;
      }
      out[p++] = length;
    }
    for (const cell of column) {
      input.copy(out, p, cell.start, cell.end);
      p += cell.end - cell.start;
    }
  }
  return out.subarray(0,p);
}

export function columnarDecode(input: Buffer, originalSize: number): Buffer {
  const columns = input[0]!;
  if (input.length < 5 || columns < 2 || columns > MAX_COLS) throw new Error('Invalid column count');
  const rows = input.readUInt32LE(1);
  if (rows < 8 || rows > MAX_ROWS || rows * columns > originalSize || rows * columns > MAX_CELLS || input.length > 2 * originalSize + 5) throw new Error('Invalid rows');
  const lengths = new Uint32Array(rows * columns);
  const offsets = new Uint32Array(columns);
  let p = 5, total = 0;
  for (let col = 0; col < columns; col++) {
    let count = 0;
    for (let row = 0; row < rows; row++) {
      let x = 0, shift = 0, b = 0;
      do {
        if (p >= input.length || shift > 21) throw new Error('Invalid cell length');
        b = input[p++]!;
        x += (b & 127) * 2 ** shift;
        shift += 7;
      } while (b & 128);
      if (x < 1 || x > originalSize - total) throw new Error('Invalid cell size');
      lengths[col * rows + row] = x;
      count += x;
      total += x;
    }
    offsets[col] = p;
    p += count;
    if (p > input.length) throw new Error('Truncated column');
  }
  if (p !== input.length || total !== originalSize) throw new Error('Invalid column payload size');
  const output = Buffer.allocUnsafe(originalSize);
  let dest = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const length = lengths[col * rows + row]!;
      const start = offsets[col]!;
      input.copy(output, dest, start, start + length);
      offsets[col] = start + length;
      dest += length;
    }
  }
  return output;
}

/** In each column predict bytes from the preceding cell, aligned at the right
 * edge so differing widths of decimal fields do not shift their suffixes.
 * Preserve the exact length metadata and encode differences modulo 256.
 */
export function columnarDelta(input: Buffer, originalSize: number, inverse = false): Buffer {
  const columns = input[0]!;
  if (input.length < 5 || columns < 2 || columns > MAX_COLS) throw new Error('Invalid column count');
  const rows = input.readUInt32LE(1);
  if (rows < 8 || rows > MAX_ROWS || rows * columns > originalSize || rows * columns > MAX_CELLS || input.length > 2 * originalSize + 5) throw new Error('Invalid rows');
  const output = Buffer.from(input);
  const lengths = new Uint32Array(rows);
  let p = 5, total = 0;
  for (let col = 0; col < columns; col++) {
    for (let row = 0; row < rows; row++) {
      let x = 0, shift = 0, b = 0;
      do {
        if (p >= input.length || shift > 21) throw new Error('Invalid cell length');
        b = input[p++]!;
        x += (b & 127) * 2 ** shift;
        shift += 7;
      } while (b & 128);
      if (x < 1 || x > originalSize - total) throw new Error('Invalid cell size');
      lengths[row] = x;
      total += x;
    }
    let previous = 0, previousLength = 0;
    const source = inverse ? output : input;
    for (const length of lengths) {
      if (p+length > input.length) throw new Error('Truncated column');
      for (let j=0;j<length;j++) {
        const pos = j + previousLength - length;
        const prediction = pos >= 0 && pos < previousLength ? source[previous+pos]! : 0;
        output[p+j] = inverse ? (input[p+j]!+prediction)&255 : (input[p+j]!-prediction)&255;
      }
      previous = p;
      previousLength = length;
      p += length;
    }
  }
  if (p !== input.length || total !== originalSize) throw new Error('Invalid column payload size');
  return output;
}
