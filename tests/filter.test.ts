import { describe, expect, it } from 'vitest';
import { brotliCompressSync } from 'node:zlib';
import { compress, decompress } from '../core/archive.js';
import { encodeCm } from '../core/cm.js';
import { decodeFiltered, filterBytes, unfilterBytes, FILTER_WIDTHS } from '../core/filter.js';
import { columnarEncode, columnarDecode } from '../core/records.js';
import { encodeHeader, parseArchive } from '../core/format.js';

describe('reversible filtered Brotli', () => {
  it.each(FILTER_WIDTHS)('restores bytes at width %i including partial words and overflow', width => {
    for (let n = 0; n < 37; n++) {
      const data = Buffer.from(Array.from({length: n}, (_,i) => (i * 197 + 251) & 255));
      expect(unfilterBytes(filterBytes(data,width),width)).toEqual(data);
    }
  });
  it('improves slowly changing 32-bit samples and verifies the entire archive', () => {
    const data = Buffer.alloc(65536);
    let x = 0;
    for (let i=0; i<data.length; i+=4) { x += 1024 + i%3; data.writeUInt32LE(x, i); }
    const result = compress(data, 'values.bin');
    expect(result.codec).toBe('BROTLI_FILTER');
    expect(result.bytes.length).toBeLessThan(compress(data,'values.bin','brotli').bytes.length);
    expect(decompress(result.bytes).bytes.equals(data)).toBe(true);
    const broken = Buffer.from(result.bytes);
    broken[broken.length - parseArchive(broken).payload.length] = 255;
    expect(() => decompress(broken)).toThrow();
    expect(() => decompress(Buffer.concat([result.bytes,Buffer.from([0])]))).toThrow();
  });
  it.each([
    Buffer.from('a,b,c\r\n'+'1,2,3\r\n'.repeat(15)+'x,y,z'),
    Buffer.from('left;right\n'+'a;b\n'.repeat(15)),
    Buffer.from(JSON.stringify(Array.from({length:20},(_,i)=>({id:i,name:'имя',active:i%2===0})))),
  ])('restores columnar records exactly', input => {
    const encoded = columnarEncode(input)!;
    expect(encoded).toBeDefined();
    expect(columnarDecode(encoded,input.length)).toEqual(input);
    const payload = Buffer.concat([Buffer.from([5]),brotliCompressSync(encoded)]);
    const archive = Buffer.concat([encodeHeader(input,'test','BROTLI_FILTER'),payload]);
    expect(decompress(archive).bytes).toEqual(input);
    expect(() => columnarDecode(encoded.subarray(0,encoded.length-1),input.length)).toThrow();
  });
  it('rejects invalid filters, sizes and trailing data', () => {
    expect(() => decodeFiltered(Buffer.from([9,0]), 1)).toThrow();
    const payload = Buffer.concat([Buffer.from([1]),brotliCompressSync(Buffer.alloc(100))]);
    expect(() => decodeFiltered(payload, 1)).toThrow();
    expect(() => decodeFiltered(payload, 100000000)).toThrow();
    expect(() => decodeFiltered(Buffer.concat([payload,Buffer.from([0])]),100)).toThrow();
  });
  it('does not alter CM output when it is below the bound', () => {
    const data = Buffer.from('test cm output '.repeat(100));
    const full = encodeCm(data)!;
    expect(full).not.toBeNull();
    expect(encodeCm(data,full.length+1)).toEqual(full);
    expect(encodeCm(data,full.length)).toBeNull();
    expect(encodeCm(data,4)).toBeNull();
  });
});
