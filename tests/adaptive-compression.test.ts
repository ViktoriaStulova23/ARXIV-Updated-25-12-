import { describe,expect,it } from 'vitest';
import { compress,decompress } from '../core/archive.js';
import { encodeHeader, HEADER_SIZE } from '../core/format.js';
import { encodeSegmented,decodeSegmented } from '../core/segmented.js';
import { encodeRansDelta,decodeRansDelta } from '../core/rans.js';
import { numericColumnsEncode,numericColumnsDecode } from '../core/numeric-columns.js';
import { columnarEncode,columnarDecode } from '../core/records.js';
import { brotliCompressSync } from 'node:zlib';

function pseudoRandom(size:number):Buffer {
  let x=12345;const out=Buffer.alloc(size);
  for(let i=0;i<size;i++){x^=x<<13;x^=x>>>17;x^=x<<5;out[i]=x&255;}
  return out;
}

describe('adaptive compression',()=>{
  it('separates mixed text and random data without dropping separators or partial records',()=>{
    const left=Buffer.from('header text in a mixed file\n'.repeat(1400));
    const binary=pseudoRandom(49031);
    const right=Buffer.from(Array.from({length:2200},(_,i)=>`${1700000000+i},${(200+Math.sin(i/50)*10).toFixed(3)},${i%17}\n`).join('')+'123,456');
    const original=Buffer.concat([left,binary,right]);
    const packed=encodeSegmented(original,original.length)!;
    expect(packed).toBeDefined();
    expect(decodeSegmented(packed,original.length)).toEqual(original);
    const archive=Buffer.concat([encodeHeader(original,'mix.bin','SEGMENTED'),packed]);
    expect(decompress(archive).bytes).toEqual(original);
    expect(()=>decodeSegmented(packed.subarray(0,packed.length-1),original.length)).toThrow();
    expect(()=>decodeSegmented(Buffer.concat([packed,Buffer.from([0])]),original.length)).toThrow();
    const auto=compress(original,'mix.bin');expect(decompress(auto.bytes).bytes).toEqual(original);
  });
  it('does not segment homogeneous high-entropy or plain text input',()=>{
    expect(encodeSegmented(pseudoRandom(100000),100000)).toBeUndefined();
    const text=Buffer.from('plain text\n'.repeat(10000));
    expect(encodeSegmented(text,text.length)).toBeUndefined();
  });
  it.each([2,4] as const)('restores biased and uniform rANS sequences with width %i',width=>{
    for(const alphabet of [2,3,7,16])for(const skew of [false,true]){
      let seed=42,value=0xffffff00;
      const data=Buffer.alloc(width*10001+1);
      for(let i=0;i<10001;i++){
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        value=(value+17+(skew&&seed%10!==0?0:(seed>>>16)%alphabet))>>>0;
        if(width===2)data.writeUInt16LE(value&65535,i*width);else data.writeUInt32LE(value,i*width);
      }
      data[data.length-1]=91;
      const encoded=encodeRansDelta(data,width,data.length)!;
      expect(encoded).toBeDefined();
      expect(decodeRansDelta(encoded,data.length)).toEqual(data);
      expect(()=>decodeRansDelta(encoded.subarray(0,encoded.length-1),data.length)).toThrow();
      const archive=Buffer.concat([encodeHeader(data,'data.bin','BROTLI_FILTER'),Buffer.from([21]),encoded]);
      expect(decompress(archive).bytes).toEqual(data);
    }
  });
  it.each([2,4] as const)('uses rANS for wide delta alphabets and second differences at width %i',width=>{
    const words=25001,original=Buffer.alloc(words*width+1);
    let value=0xfffffabc,delta=0xffffffe0,seed=42;
    for(let i=0;i<words;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      delta=(delta+50+((seed>>>16)%35))>>>0;
      value=(value+delta)>>>0;
      if(width===2)original.writeUInt16LE(value&65535,i*width);
      else original.writeUInt32LE(value,i*width);
    }
    original[original.length-1]=91;
    const encoded=encodeRansDelta(original,width,original.length,2)!;
    expect(encoded[1]).toBeGreaterThan(16);
    expect(decodeRansDelta(encoded,original.length,2)).toEqual(original);
    expect(()=>decodeRansDelta(encoded.subarray(0,encoded.length-1),original.length,2)).toThrow();
    const result=compress(original,'sensor.bin');
    expect(result.codec).toBe('BROTLI_FILTER');
    expect(result.bytes[HEADER_SIZE+Buffer.byteLength('sensor.bin')]).toBe(22);
    expect(decompress(result.bytes).bytes).toEqual(original);
  });
  it('restores packed irregular numeric fields, including wide integers and leading zeros',()=>{
    let seed=42;
    const input=Buffer.from('a,b,c\n'+Array.from({length:1500},(_,i)=>{
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      return `${i},${String(seed%1000).padStart(4,'0')},${900000000000+seed}\n`;
    }).join(''));
    const layout=columnarEncode(input)!;
    const encoded=numericColumnsEncode(layout,input.length,true)!;
    expect(encoded).toBeDefined();
    expect(columnarDecode(numericColumnsDecode(encoded,input.length,true),input.length)).toEqual(input);
    expect(()=>numericColumnsDecode(encoded.subarray(0,encoded.length-1),input.length,true)).toThrow();
    const archive=Buffer.concat([encodeHeader(input,'table.csv','BROTLI_FILTER'),Buffer.from([8]),brotliCompressSync(encoded)]);
    expect(decompress(archive).bytes).toEqual(input);
  });
});
