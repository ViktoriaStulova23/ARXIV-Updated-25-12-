/** Static byte-renormalized range asymmetric numeral system for low-cardinality
 * integer differences. The model is learned from the file and serialized.
 */
const SCALE=4096, LOW=1<<23, MAX_SYMBOLS=64;
type Width=2|4;
const read=(b:Buffer,p:number,w:Width)=>w===2?b.readUInt16LE(p):b.readUInt32LE(p);
const write=(b:Buffer,v:number,p:number,w:Width)=>w===2?b.writeUInt16LE(v&65535,p):b.writeUInt32LE(v>>>0,p);

export function encodeRansDelta(input:Buffer,width:Width,limit:number,order:1|2=1):Buffer|undefined{
  const count=Math.floor(input.length/width);
  if(count<64||limit<16)return;
  const first=read(input,0,width);let previous=first,previousDelta=0;
  const mask=width===2?65535:0xffffffff;
  const dictionary:number[]=[],map=new Map<number,number>(),symbols=new Uint8Array(count-1),counts=new Uint32Array(MAX_SYMBOLS);
  for(let i=1;i<count;i++){
    const value=read(input,i*width,width);
    const delta=((value-previous)&mask)>>>0;
    const d=order===1?delta:((delta-previousDelta)&mask)>>>0;
    previous=value;previousDelta=delta;
    let s=map.get(d);
    if(s===undefined){if(dictionary.length===MAX_SYMBOLS)return;s=dictionary.length;dictionary.push(d);map.set(d,s);}
    symbols[i-1]=s;counts[s]=counts[s]!+1;
  }
  const base=dictionary.length;
  if(base<1)return;
  const freqs=new Uint16Array(base),cum=new Uint16Array(base);
  let sum=0,largest=0;
  for(let i=0;i<base;i++){
    freqs[i]=Math.max(1,Math.floor(counts[i]!*SCALE/symbols.length));sum+=freqs[i]!;
    if(counts[i]!>counts[largest]!)largest=i;
  }
  freqs[largest]=freqs[largest]!+SCALE-sum;
  let c=0;
  for(let i=0;i<base;i++){cum[i]=c;c+=freqs[i]!;}
  const tail=input.length-count*width, header=2+width*(base+1)+2*base+4;
  if(header+tail>=limit)return;
  const capacity=Math.min(input.length,limit-header-tail-1);
  if(capacity<=0)return;
  const stream=Buffer.allocUnsafe(capacity);let pos=capacity,state=LOW;
  for(let i=symbols.length-1;i>=0;i--){
    const s=symbols[i]!,f=freqs[s]!,threshold=(LOW>>>12)*256*f;
    while(state>=threshold){if(pos===0)return;stream[--pos]=state&255;state=state>>>8;}
    state=(Math.floor(state/f)*SCALE+(state%f)+cum[s]!)>>>0;
  }
  const out=Buffer.allocUnsafe(header+capacity-pos+tail);
  if(out.length>=limit)return;
  out[0]=width;out[1]=base;write(out,first,2,width);
  let p=2+width;
  for(const d of dictionary){write(out,d,p,width);p+=width;}
  for(const f of freqs){out.writeUInt16LE(f,p);p+=2;}
  out.writeUInt32LE(state,p);p+=4;
  stream.copy(out,p,pos);p+=capacity-pos;
  input.copy(out,p,count*width);
  return out;
}

export function decodeRansDelta(input:Buffer,originalSize:number,order:1|2=1):Buffer {
  const width=input[0] as Width,base=input[1]!;
  if((width!==2&&width!==4)||base<1||base>MAX_SYMBOLS)throw new Error('model');
  const count=Math.floor(originalSize/width),tail=originalSize-count*width;
  const header=2+width*(base+1)+2*base+4,end=input.length-tail;
  if(count<64||end<header)throw new Error('length');
  let value=read(input,2,width),p=2+width,delta=0;
  const mask=width===2?65535:0xffffffff;
  const dictionary:number[]=[];
  for(let i=0;i<base;i++){dictionary.push(read(input,p,width));p+=width;}
  if(new Set(dictionary).size!==base)throw new Error('dictionary');
  const freqs=new Uint16Array(base),cum=new Uint16Array(base),lookup=new Uint8Array(SCALE);
  let sum=0;
  for(let i=0;i<base;i++){
    const f=input.readUInt16LE(p);p+=2;if(!f||sum+f>SCALE)throw new Error('frequency');
    freqs[i]=f;cum[i]=sum;lookup.fill(i,sum,sum+f);sum+=f;
  }
  if(sum!==SCALE)throw new Error('frequency sum');
  let state=input.readUInt32LE(p);p+=4;
  if(state<LOW||state>=LOW*256)throw new Error('state');
  const out=Buffer.allocUnsafe(originalSize);write(out,value,0,width);
  for(let i=1;i<count;i++){
    const slot=state&(SCALE-1),s=lookup[slot]!;
    state=freqs[s]!*(state>>>12)+slot-cum[s]!;
    while(state<LOW){if(p>=end)throw new Error('stream');state=state*256+input[p++]!;}
    delta=order===1?dictionary[s]!:((delta+dictionary[s]!)&mask)>>>0;
    value=((value+delta)&mask)>>>0;write(out,value,i*width,width);
  }
  if(state!==LOW||p!==end)throw new Error('trailing rans');
  input.copy(out,count*width,p);
  return out;
}
