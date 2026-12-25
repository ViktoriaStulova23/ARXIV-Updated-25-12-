import { describe, expect, it } from 'vitest';
import { brotliCompressSync } from 'node:zlib';
import { compress, decompress } from '../core/archive.js';
import { encodeCm, decodeCm } from '../core/cm.js';
import { radixEncode, radixDecode } from '../core/radix.js';
import { columnarEncode, columnarDecode, columnarDelta } from '../core/records.js';
import { numericColumnsEncode, numericColumnsDecode } from '../core/numeric-columns.js';
import { encodeHeader, parseArchive } from '../core/format.js';

describe('maximum compression extensions', () => {
  it.each([2,4] as const)('packs small alphabets and preserves width %s, overflow and tails', width=>{
    for(const alphabet of [1,2,3,7,16]) {
      const input=Buffer.alloc(1025*width+1);let x=0xffffff00;
      let seed=73;
      for(let i=0;i<1025;i++){
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        x=(x+31+((seed>>>16)%alphabet))>>>0;
        if(width===2)input.writeUInt16LE(x&65535,i*width);else input.writeUInt32LE(x,i*width);
      }
      input[input.length-1]=227;
      const encoded=radixEncode(input,width,input.length)!;
      expect(encoded).toBeDefined();
      expect(radixDecode(encoded,input.length)).toEqual(input);
      const archive=Buffer.concat([encodeHeader(input,'test.bin','BROTLI_FILTER'),Buffer.from([20]),encoded]);
      expect(decompress(archive).bytes).toEqual(input);
      expect(()=>radixDecode(encoded.subarray(0,encoded.length-1),input.length)).toThrow();
      expect(()=>radixDecode(Buffer.concat([encoded,Buffer.from([0])]),input.length)).toThrow();
    }
  });
  it.each([
    Buffer.from('time,value,group\r\n'+Array.from({length:300},(_,i)=>`${1700000000+i},${(100+Math.sin(i/50)*10).toFixed(3)},${String(i%19).padStart(3,'0')}`).join('\r\n')),
    Buffer.from(JSON.stringify(Array.from({length:120},(_,i)=>({id:i,name:'пользователь-'+i%13,active:i%2===0,count:i*17})))),
  ])('restores field widths, digits, fractional precision, separators and boundaries', input=>{
    const col=columnarEncode(input)!;
    const delta=columnarDelta(col,input.length);
    expect(columnarDelta(delta,input.length,true)).toEqual(col);
    const numeric=numericColumnsEncode(col,input.length)!;
    expect(numeric).toBeDefined();
    expect(columnarDecode(numericColumnsDecode(numeric,input.length),input.length)).toEqual(input);
    for(const [mode,bytes] of [[6,delta],[7,numeric]] as const){
      const archive=Buffer.concat([encodeHeader(input,'record','BROTLI_FILTER'),Buffer.from([mode]),brotliCompressSync(bytes)]);
      expect(decompress(archive).bytes).toEqual(input);
      expect(()=>decompress(Buffer.concat([archive,Buffer.from([0])]))).toThrow();
    }
    expect(()=>numericColumnsDecode(numeric.subarray(0,numeric.length-1),input.length)).toThrow();
    const auto=compress(input,'record');expect(decompress(auto.bytes).bytes).toEqual(input);
    expect(parseArchive(auto.bytes).originalSize).toBe(input.length);
  });
  it('uses the exact CM wire format of the previous release',()=>{
    for(const [input,encoded] of [
      [Buffer.from('Линейная алгебра и архиватор. '.repeat(20)), 'QVVSKOlcJuSVuO1XL2rCR7iQc0Taj+fbpCPp2l+rs+2Xd0sxJ0zslfto4WwZ'],
      [Buffer.from('hello hello hello world '.repeat(10)), 'rIABWVrr66mvBt1WRBeL1Fl3']
    ] as const) {
      const bytes=Buffer.from(encoded,'base64');
      expect(encodeCm(input)).toEqual(bytes);
      expect(decodeCm(bytes,input.length)).toEqual(input);
    }
  });
});
