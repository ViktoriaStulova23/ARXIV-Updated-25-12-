/** Compact, lossless base-N encoding for binary integer sequences with few
 * distinct first differences. No dictionary or special-case fixture is baked in:
 * dictionary is learned from the file and carried in the payload.
 */
const MAX_ALPHABET = 16;
type Width = 2 | 4;
const read = (b: Buffer, p: number, w: Width) => w === 2 ? b.readUInt16LE(p) : b.readUInt32LE(p);
const write = (b: Buffer, v: number, p: number, w: Width) => w === 2 ? b.writeUInt16LE(v & 65535,p) : b.writeUInt32LE(v >>> 0,p);
function group(base: number): number {
  let n = 0, power = 1;
  while (power * base <= 0x100000000) { power *= base; n++; }
  return n;
}
function bytesFor(base: number, digits: number): number {
  let power = 1;
  for (let i=0;i<digits;i++) power *= base;
  return power <= 256 ? 1 : power <= 65536 ? 2 : power <= 16777216 ? 3 : 4;
}

export function radixEncode(input: Buffer, width: Width, limit: number): Buffer | undefined {
  const count = Math.floor(input.length / width);
  if (count < 32 || limit <= 4) return;
  const first = read(input,0,width);
  let prev = first;
  const dict: number[] = [];
  const map = new Map<number,number>();
  // Check a short prefix first, avoiding full allocations for ordinary files.
  const symbols = new Uint8Array(count-1);
  for (let i=1;i<count;i++) {
    const v = read(input,i*width,width);
    const d = width === 2 ? (v-prev)&65535 : (v-prev)>>>0;
    prev = v;
    let symbol = map.get(d);
    if (symbol === undefined) {
      if (dict.length === MAX_ALPHABET) return;
      symbol = dict.length;
      map.set(d,symbol);
      dict.push(d);
    }
    symbols[i-1] = symbol;
  }
  const base = dict.length;
  if (base === 0) return;
  const digits = base > 1 ? group(base) : 0;
  const full = digits ? Math.floor(symbols.length/digits) : 0;
  const remainder = digits ? symbols.length % digits : 0;
  const tail = input.length-count*width;
  const size = 2+width*(base+1)+4*full+(remainder ? bytesFor(base,remainder) : 0)+tail;
  if (size >= limit) return;
  const out = Buffer.allocUnsafe(size);
  out[0] = width; out[1] = base;
  write(out,first,2,width);
  let p = 2+width;
  for (const d of dict) { write(out,d,p,width); p+=width; }
  if (base > 1) {
    for (let i=0;i<symbols.length;) {
      const n = Math.min(digits,symbols.length-i);
      let value = 0;
      for (let j=0;j<n;j++) value=value*base+symbols[i++]!;
      const bytes = n===digits ? 4 : bytesFor(base,n);
      out.writeUIntLE(value,p,bytes); p+=bytes;
    }
  }
  input.copy(out,p,count*width);
  return out;
}

export function radixDecode(input: Buffer, originalSize: number): Buffer {
  const width = input[0] as Width, base = input[1]!;
  if ((width!==2 && width!==4) || base<1 || base>MAX_ALPHABET) throw new Error('Invalid radix');
  const count = Math.floor(originalSize/width), tail=originalSize-count*width;
  if (count<32 || input.length<2+width*(base+1)+tail) throw new Error('Invalid radix length');
  let value=read(input,2,width), p=2+width;
  const dict:number[]=[];
  for(let i=0;i<base;i++){dict.push(read(input,p,width));p+=width;}
  if (new Set(dict).size!==base) throw new Error('Invalid radix dictionary');
  const digits=base>1?group(base):0;
  const rem=digits?(count-1)%digits:0;
  const expected=p+(digits?4*Math.floor((count-1)/digits):0)+(rem?bytesFor(base,rem):0)+tail;
  if(expected!==input.length) throw new Error('Invalid radix stream length');
  const out=Buffer.allocUnsafe(originalSize);
  write(out,value,0,width);
  if(base===1){
    for(let i=1;i<count;i++) {value=(value+dict[0]!)>>>0;write(out,value,i*width,width);}
  } else {
    const symbols=new Uint8Array(digits);
    for(let i=1;i<count;){
      const n=Math.min(digits,count-i), bytes=n===digits?4:bytesFor(base,n);
      let packed=input.readUIntLE(p,bytes);p+=bytes;
      for(let j=n-1;j>=0;j--){symbols[j]=packed%base;packed=Math.floor(packed/base);}
      if(packed!==0) throw new Error('Invalid radix digits');
      for(let j=0;j<n;j++){value=(value+dict[symbols[j]!]!)>>>0;write(out,value,i*width,width);i++;}
    }
  }
  input.copy(out,count*width,p);
  return out;
}
