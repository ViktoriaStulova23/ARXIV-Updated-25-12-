import { brotliCompressSync, constants } from 'node:zlib';

/** Numeric-column preprocessing for the reversible record layout.
 * Constant byte prefixes/suffixes, decimal width and scale are stored explicitly.
 * The first and last cells stay literal (header, JSON boundary etc.).
 * A second difference predicts smooth numeric series; zigzag varints encode errors.
 */
const MAX_ROWS = 250_000, MAX_COLUMNS = 32, MAX_CELLS = 1_000_000;
const MAX_VALUE = 999_999_999_999;
const MAX_VARINT = 4 * MAX_VALUE;

function put(out: Buffer, p: number, x: number): number {
  while (x >= 128) { out[p++] = (x % 128) | 128; x = Math.floor(x/128); }
  out[p++] = x;
  return p;
}
class Reader {
  p = 0;
  constructor(readonly data: Buffer) {}
  byte(): number { if (this.p >= this.data.length) throw new Error('truncated'); return this.data[this.p++]!; }
  number(max: number): number {
    let n=0, factor=1;
    for(let i=0;i<7;i++){
      const b=this.byte(); n+=(b&127)*factor;
      if(n>max) throw new Error('number limit');
      if(!(b&128)) return n;
      factor*=128;
    }
    throw new Error('invalid number');
  }
  bytes(n: number): Buffer {
    if(n<0 || n>this.data.length-this.p) throw new Error('truncated');
    const b=this.data.subarray(this.p,this.p+n); this.p+=n; return b;
  }
}
function header(r:Reader, originalSize:number): {cols:number;rows:number} {
  const cols=r.byte(), rows=r.bytes(4).readUInt32LE(0);
  if(cols<2||cols>MAX_COLUMNS||rows<8||rows>MAX_ROWS||cols*rows>originalSize||cols*rows>MAX_CELLS)throw new Error('bad layout');
  return {cols, rows};
}
function digit(x:number|undefined) {return x !== undefined && x>=48 && x<=57;}
function parseCell(cell:Buffer) {
  let a=0;
  while(a<cell.length&&!digit(cell[a]))a++;
  if(a===cell.length)return;
  let p=a,value=0,digits=0,scale=0;
  while(digit(cell[p])){value=value*10+cell[p++]!-48;digits++;if(digits>12)return;}
  if(cell[p]===46&&digit(cell[p+1])){
    p++;
    while(digit(cell[p])){value=value*10+cell[p++]!-48;digits++;scale++;if(digits>12)return;}
  }
  return {prefix:cell.subarray(0,a),suffix:cell.subarray(p),value,digits,scale};
}
function scanColumn(r:Reader, rows:number, max:number) {
  const lengths=new Uint32Array(rows); let sum=0;
  for(let i=0;i<rows;i++){
    const len=r.number(max-sum); if(!len)throw new Error('empty cell');
    lengths[i]=len; sum+=len;
  }
  const bytes=r.bytes(sum); let p=0;
  const cells=Array.from(lengths,len=>{const cell=bytes.subarray(p,p+len);p+=len;return cell;});
  return {cells,sum};
}
function numericColumn(cells:Buffer[], packed=false): {data:Buffer;mode:1|2}|undefined {
  const template=parseCell(cells[1]!);
  if(!template)return;
  const {prefix,suffix,scale}=template;
  if(prefix.length>128||suffix.length>128)return;
  const rows=cells.length;
  // At least one byte per cell, plus bounded 7-byte varint and width.
  const out=Buffer.allocUnsafe(prefix.length+suffix.length+cells[0]!.length+cells[rows-1]!.length+32+(rows-2)*8);
  let p=0;
  p=put(out,p,prefix.length); prefix.copy(out,p);p+=prefix.length;
  p=put(out,p,suffix.length); suffix.copy(out,p);p+=suffix.length;
  out[p++]=scale;
  for(const cell of [cells[0]!,cells[rows-1]!]){p=put(out,p,cell.length);cell.copy(out,p);p+=cell.length;}
  const widths=p; p+=rows-2;
  let prev=0, prevDelta=0;
  const values=packed?new Float64Array(rows-2):undefined;
  const residualStart=p;
  let min=MAX_VALUE,max=0;
  for(let i=1;i<rows-1;i++){
    const v=parseCell(cells[i]!);
    if(!v||v.scale!==scale||!v.prefix.equals(prefix)||!v.suffix.equals(suffix))return;
    out[widths+i-1]=v.digits;
    if(values){values[i-1]=v.value;min=Math.min(min,v.value);max=Math.max(max,v.value);}
    const delta=v.value-prev, error=delta-prevDelta;
    p=put(out,p,error<0?-error*2-1:error*2);
    prev=v.value;prevDelta=delta;
  }
  const normal=out.subarray(0,p);
  if(values){
    const bits=Math.ceil(Math.log2(max-min+1));
    const bytes=Math.ceil(bits*values.length/8);
    // For irregular measurements a fixed-width value stream can approach the
    // empirical entropy more closely than a variable-length residual stream.
    if(bits<=40&&bytes<normal.length-residualStart){
      const compact=Buffer.allocUnsafe(residualStart+8+bytes);
      normal.copy(compact,0,0,residualStart);
      let q=put(compact,residualStart,min);compact[q++]=bits;
      let accumulator=0,used=0;
      for(const value of values){
        const x=value-min;
        accumulator+=x*2**used;used+=bits;
        while(used>=8){compact[q++]=accumulator%256;accumulator=Math.floor(accumulator/256);used-=8;}
      }
      if(used)compact[q++]=accumulator;
      const candidate=compact.subarray(0,q);
      const opts={params:{[constants.BROTLI_PARAM_QUALITY]:4}};
      if(brotliCompressSync(candidate,opts).length+1<brotliCompressSync(normal,opts).length)
        return {data:candidate,mode:2};
    }
  }
  return {data:normal,mode:1};
}

export function numericColumnsEncode(layout:Buffer, originalSize:number, packed=false):Buffer|undefined {
  const r=new Reader(layout);const {cols,rows}=header(r,originalSize);
  const parts:Buffer[]=[layout.subarray(0,5)];let converted=0,total=0;
  for(let col=0;col<cols;col++){
    const start=r.p;const {cells,sum}=scanColumn(r,rows,originalSize-total);total+=sum;
    const raw=layout.subarray(start,r.p);
    const numeric=numericColumn(cells,packed);
    if(numeric&&numeric.data.length<raw.length){parts.push(Buffer.from([numeric.mode]),numeric.data);converted++;}
    else parts.push(Buffer.from([0]),raw);
  }
  if(r.p!==layout.length||total!==originalSize)throw new Error('bad column layout');
  if(!converted)return;
  return Buffer.concat(parts);
}

export function numericColumnsDecode(encoded:Buffer, originalSize:number, packed=false):Buffer {
  // Restore the exact previous layout before the ordinary columnar decoder.
  const r=new Reader(encoded);const {cols,rows}=header(r,originalSize);
  const out=Buffer.allocUnsafe(2*originalSize+5);encoded.copy(out,0,0,5);
  let p=5,total=0;
  for(let col=0;col<cols;col++){
    const mode=r.byte();
    if(mode===0){
      const start=r.p;
      const {sum}=scanColumn(r,rows,originalSize-total);total+=sum;
      if(p+r.p-start>out.length)throw new Error('size');
      encoded.copy(out,p,start,r.p);p+=r.p-start;
      continue;
    }
    if(mode!==1&&!(packed&&mode===2))throw new Error('mode');
    const prefix=r.bytes(r.number(128)),suffix=r.bytes(r.number(128)),scale=r.byte();
    if(scale>11)throw new Error('scale');
    const first=r.bytes(r.number(originalSize-total)),last=r.bytes(r.number(originalSize-total));
    const widths=r.bytes(rows-2);
    const cells:Buffer[]=[first];let prev=0,prevDelta=0;
    let min=0,bits=0,accumulator=0,available=0;
    let bitstream:Buffer|undefined,bitpos=0;
    if(mode===2){
      min=r.number(MAX_VALUE);bits=r.byte();
      if(bits>40)throw new Error('bit width');
      bitstream=r.bytes(Math.ceil(bits*widths.length/8));
    }
    for(const width of widths){
      if(width<1||width>12||width<=scale)throw new Error('width');
      let value:number,delta:number;
      if(mode===2){
        while(available<bits){accumulator+=bitstream![bitpos++]!*2**available;available+=8;}
        const unit=2**bits;
        value=min+accumulator%unit;accumulator=Math.floor(accumulator/unit);available-=bits;
        delta=value-prev;
      }else{
        const code=r.number(MAX_VARINT),error=code%2?-(code+1)/2:code/2;
        delta=prevDelta+error;value=prev+delta;
      }
      if(!Number.isSafeInteger(value)||value<0||value>MAX_VALUE)throw new Error('value');
      let str=String(value);
      if(str.length>width)throw new Error('width');
      str=str.padStart(width,'0');
      if(scale)str=str.slice(0,-scale)+'.'+str.slice(-scale);
      cells.push(Buffer.concat([prefix,Buffer.from(str,'ascii'),suffix]));
      prev=value;prevDelta=delta;
    }
    if(mode===2&&(accumulator!==0||bitpos!==bitstream!.length))throw new Error('bit padding');
    cells.push(last);
    let sum=0;
    for(const cell of cells){if(!cell.length||cell.length>originalSize-total-sum)throw new Error('size');sum+=cell.length;p=put(out,p,cell.length);}
    total+=sum;
    if(p+sum>out.length)throw new Error('size');
    for(const cell of cells){cell.copy(out,p);p+=cell.length;}
  }
  if(total!==originalSize||r.p!==encoded.length)throw new Error('size');
  return out.subarray(0,p);
}
