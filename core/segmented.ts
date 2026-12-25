import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';
import { encodeFiltered, decodeFiltered } from './filter.js';
import { encodeCm, decodeCm } from './cm.js';
import { ArchiveError } from './types.js';

const BLOCK = 2048;
const MIN_RUN = 4;
const MAX_SEGMENTS = 32;
const SEGMENT_CM_MAX_SIZE = 256 * 1024;
export const SEGMENT_MAX_SIZE = 8 * 1024 * 1024;
type Segment = {start:number;end:number;text:boolean};

function printable(v: number): boolean {
  return v===9||v===10||v===13||(v>=32&&v<=126);
}

/** Identify substantial transitions between text-like bytes and high-entropy
 * binary regions. Short fluctuations are absorbed into the preceding run. */
function findSegments(input:Buffer):Segment[]|undefined {
  if(input.length<64*1024||input.length>SEGMENT_MAX_SIZE)return;
  const blocks=Math.ceil(input.length/BLOCK);
  const tags = new Uint8Array(blocks);
  for(let i=0;i<blocks;i++){
    const start=i*BLOCK,end=Math.min(start+BLOCK,input.length);
    let print=0,zero=0;
    for(let p=start;p<end;p++){
      const v=input[p]!;if(printable(v))print++;
      if(v===0)zero++;
    }
    const n=end-start;
    // 1=text, 2=opaque binary, 0=ambiguous.
    tags[i]=print>=n*.86?1:print<=n*.60&&zero<=n*.03?2:0;
  }
  const transitions:{pos:number;tag:number}[]=[];
  let active=0, pending=0, streak=0;
  let seen=0;
  for(let i=0;i<blocks;i++){
    const tag=tags[i]!;
    if(!tag||tag===active){pending=0;streak=0;continue;}
    if(tag===pending)streak++;else{pending=tag;streak=1;}
    if(streak===MIN_RUN){
      const pos=(i-MIN_RUN+1)*BLOCK;
      if(!active)transitions.push({pos:0,tag});
      else transitions.push({pos,tag});
      active=tag;seen|=tag;pending=0;streak=0;
      if(transitions.length>MAX_SEGMENTS/2)return;
    }
  }
  if(seen!==3||transitions.length<2)return;
  // At a text/binary transition align with a nearby complete line, keeping
  // all ambiguous bytes in the neighboring binary segment.
  for(let i=1;i<transitions.length;i++){
    const entry=transitions[i]!, coarse=entry.pos;
    const low=Math.max(transitions[i-1]!.pos+1,coarse-BLOCK);
    const high=Math.min(input.length-1,coarse+BLOCK, (transitions[i+1]?.pos??input.length)-1);
    if(entry.tag===1){
      let lastBinary=low-1;
      for(let j=low;j<high;j++)if(!printable(input[j]!))lastBinary=j;
      const line=input.indexOf(10,lastBinary+1);
      if(line>=lastBinary+1&&line<high)entry.pos=line+1;
    }else{
      // Find the onset of a sustained opaque region before aligning to a line.
      // A newline among random bytes is a poor boundary for the text encoder.
      const window=64;
      let opaque=0;
      for(let j=low;j<Math.min(low+window,high);j++)if(!printable(input[j]!))opaque++;
      let firstOpaque=coarse;
      for(let j=low;j+window<=high;j++){
        if(opaque>=16){
          const end=j+window;
          while(j<end&&printable(input[j]!))j++;
          firstOpaque=j;
          break;
        }
        opaque+=Number(!printable(input[j+window]!))-Number(!printable(input[j]!));
      }
      const line=input.lastIndexOf(10,firstOpaque-1);
      if(line>=low)entry.pos=line+1;
    }
  }
  const out:Segment[]=[];
  for(let i=0;i<transitions.length;i++){
    const start=transitions[i]!.pos,end=transitions[i+1]?.pos??input.length;
    if(end<=start)return;
    const text=transitions[i]!.tag===1;
    if(text&&end-start>=4096&&input[end-1]!==10){
      // A partial trailing row would prevent rectangular record transforms.
      const lastLine=input.lastIndexOf(10,end-1);
      if(lastLine>=end-BLOCK&&lastLine>start+4096&&lastLine+1<end){
        out.push({start,end:lastLine+1,text:true},{start:lastLine+1,end,text:false});continue;
      }
    }
    out.push({start,end,text});
  }
  if(out.length>MAX_SEGMENTS)return;
  return out;
}

function pack(bytes:Buffer,quality:number):Buffer {
  return brotliCompressSync(bytes,{params:{
    [constants.BROTLI_PARAM_QUALITY]:quality,
    [constants.BROTLI_PARAM_LGWIN]:24,
    [constants.BROTLI_PARAM_SIZE_HINT]:bytes.length
  }});
}

/** One bounded candidate, tested only for clearly heterogeneous input. */
export function encodeSegmented(input:Buffer, bestSize:number):Buffer|undefined {
  const segments=findSegments(input);
  if(!segments)return;
  const chunks:Buffer[]=[Buffer.from([segments.length])];
  let total=1;
  for(const seg of segments){
    const original=input.subarray(seg.start,seg.end);
    let best=original,kind=0;
    if(original.length>=64){
      const candidate=pack(original,seg.text?6:4);
      if(candidate.length<best.length){best=candidate;kind=1;}
      if(seg.text&&original.length<=1024*1024&&best.length<original.length*.95){
        const stronger=pack(original,9);
        if(stronger.length<best.length){best=stronger;kind=1;}
        const filter=encodeFiltered(original,best.length);
        if(filter&&filter.length<best.length){best=filter;kind=2;}
        if(kind!==2&&original.length<=SEGMENT_CM_MAX_SIZE&&best.length>=original.length*.10){
          const context=encodeCm(original,best.length);
          if(context&&context.length<best.length){best=context;kind=3;}
        }
      }
    }
    const header=Buffer.allocUnsafe(9);
    header[0]=kind;header.writeUInt32LE(original.length,1);header.writeUInt32LE(best.length,5);
    total+=9+best.length;
    if(total>=bestSize)return;
    chunks.push(header,best);
  }
  return Buffer.concat(chunks,total);
}

export function decodeSegmented(payload:Buffer,originalSize:number):Buffer {
  try {
    const count=payload[0]!;
    if(originalSize>SEGMENT_MAX_SIZE||count<2||count>MAX_SEGMENTS)throw new Error('count');
    let p=1,used=0;
    const output=Buffer.allocUnsafe(originalSize);
    for(let i=0;i<count;i++){
      if(p+9>payload.length)throw new Error('header');
      const kind=payload[p]!,length=payload.readUInt32LE(p+1),packed=payload.readUInt32LE(p+5);p+=9;
      if(length<1||length>originalSize-used||packed<1||packed>payload.length-p||packed>length)throw new Error('size');
      const data=payload.subarray(p,p+packed);p+=packed;
      let restored:Buffer;
      if(kind===0)restored=data;
      else if(kind===1){
        const result=brotliDecompressSync(data,{maxOutputLength:length,info:true}) as unknown as {buffer:Buffer;engine:{bytesWritten:number}};
        if(result.engine.bytesWritten!==packed)throw new Error('trailing block');
        restored=result.buffer;
      }else if(kind===2)restored=decodeFiltered(data,length);
      else if(kind===3&&length<=SEGMENT_CM_MAX_SIZE)restored=decodeCm(data,length);
      else throw new Error('codec');
      if(restored.length!==length)throw new Error('restored size');
      restored.copy(output,used);used+=length;
    }
    if(p!==payload.length||used!==originalSize)throw new Error('trailing data');
    return output;
  }catch{
    throw new ArchiveError('INVALID_SEGMENTED','Повреждённые сегменты архива.');
  }
}
