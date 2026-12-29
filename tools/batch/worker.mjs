// Worker for tools/batch/batch.mjs: converts one .pc (bytes in, MusicXML string out) at a time,
// so a file that hangs or crashes the parser can be killed without stopping the batch.
import { parentPort, workerData } from 'node:worker_threads';
import { join } from 'node:path';
import { compareWithMidi } from '../compare/score.mjs';

const { root, tol } = workerData;
const { runnerImport } = await import('vite');
const { convertPc } = (await runnerImport(join(root, 'tools', 'compare', 'pipeline.ts'), { root, configFile: false, logLevel: 'silent' })).module;

parentPort.on('message', (job) => {
  const t0 = performance.now();
  const bytes = new Uint8Array(job.bytes);
  let r;
  try {
    r = convertPc(bytes, job.name);
  } catch (e) {
    r = { xml: null, warnings: [], error: `converter crashed: ${e?.message ?? e}`, formatByte: bytes.length > 0x1b ? bytes[0x1b] : -1, stats: null };
  }
  let midi = null;
  if (r.xml && job.midiBytes) {
    try {
      midi = compareWithMidi(bytes, r.xml, new Uint8Array(job.midiBytes), tol);
    } catch (e) {
      midi = { error: `MIDI comparison failed: ${e?.message ?? e}` };
    }
  }
  parentPort.postMessage({ id: job.id, ...r, midi, ms: Math.round(performance.now() - t0) });
});
parentPort.postMessage({ ready: true });
