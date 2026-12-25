import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { gzipSync } from 'node:zlib';
import { compress, decompress } from '../dist/core/archive.js';

const baselinePath = process.argv[2];
if (!baselinePath) throw new Error('Usage: node scripts/benchmark.mjs /path/to/old/ARXIV');
const old = await import(pathToFileURL(resolve(baselinePath, 'dist/core/archive.js')).href);
let state = 42;
function rand() {
  state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
  return state >>> 0;
}
const code = readFileSync(new URL('./fixtures/source.ts.txt', import.meta.url));
const text = Buffer.from('Архиватор сохраняет исходные данные без потерь. Проверка целостности выполняется после восстановления.\n'.repeat(2500));
const json = Buffer.from(JSON.stringify(Array.from({ length: 6000 }, (_, i) => ({ id: i, user: 'user-' + (i % 173), enabled: i % 2 === 0, count: rand() % 1000 }))));
const csv = Buffer.from('time,value,group\n' + Array.from({ length: 18000 }, (_, i) => `${1700000000 + i},${(Math.sin(i / 100) * 120 + 220).toFixed(3)},${i % 19}\n`).join(''));
const numeric = Buffer.alloc(512 * 1024);
let n = 0;
for (let i = 0; i < numeric.length; i += 4) {
  n = (n + 1024 + (rand() % 3)) >>> 0;
  numeric.writeUInt32LE(n, i);
}
const random = Buffer.alloc(512 * 1024); for (let i = 0; i < random.length; i++) random[i] = rand() & 255;
const mixed = Buffer.concat([code, random.subarray(0, 100000), csv.subarray(0, 200000)]);
const samples = { 'document.doc': readFileSync(new URL('./fixtures/document.doc', import.meta.url)), 'source.ts': code, 'text.txt': text, 'records.json': json, 'measurements.csv': csv, 'numbers.bin': numeric, 'random.bin': random, 'compressed.gz': gzipSync(json), 'mixed.bin': mixed };
// Holdout patterns with wide first or second differences. Use an independent
// generator so the original nine files stay identical across releases.
let sensorState = 2027;
for (const order of [1, 2]) {
  const values = Buffer.alloc(512 * 1024);
  let reading = 0, step = 1000;
  for (let offset = 0; offset < values.length; offset += 4) {
    sensorState = (Math.imul(sensorState, 1664525) + 1013904223) >>> 0;
    const change = (sensorState >>> 16) % 40;
    step = order === 1 ? 1000 + change : (step + change) >>> 0;
    reading = (reading + step) >>> 0;
    values.writeUInt32LE(reading, offset);
  }
  samples[`sensor-delta${order}.bin`] = values;
}
const median = xs => xs.sort((a,b) => a-b)[Math.floor(xs.length/2)];
const rows = [];
for (const [filename, input] of Object.entries(samples)) {
  const versions = [{label:'old', ...old}, {label:'new',compress,decompress}];
  const record = {};
  for (const v of versions) {
    // Warm up both implementations before measuring.
    if (!v.decompress(v.compress(input, filename).bytes).bytes.equals(input)) throw new Error('Warm-up mismatch');
    record[v.label] = {times: []};
  }
  for (let run = 0; run < 5; run++) {
    for (const v of run % 2 ? [...versions].reverse() : versions) {
      const t = performance.now();
      const archive = v.compress(input, filename);
      record[v.label].times.push(performance.now()-t);
      record[v.label].size = archive.bytes.length;
      record[v.label].codec = archive.codec;
      if (!v.decompress(archive.bytes).bytes.equals(input)) throw new Error('Round trip mismatch: ' + filename);
    }
  }
  const a = record.old, b = record.new;
  if (b.size > a.size) throw new Error('Compression regression: ' + filename);
  const row = {filename, original: input.length, oldSize: a.size, newSize: b.size, oldMs: +median(a.times).toFixed(2), newMs: +median(b.times).toFixed(2), oldCodec:a.codec, newCodec:b.codec};
  rows.push(row);
  console.log(JSON.stringify(row));
}
console.log(JSON.stringify({ node: process.version, rows }));
