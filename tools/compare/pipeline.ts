// The .pc -> MusicXML path the app uses (see src/loaders.ts), callable from Node via Vite's runner.
import { parsePc } from '../../src/pc/parsePc';
import { finalizeLyrics } from '../../src/model/lyrics';
import { writeMusicXml } from '../../src/musicxml/writeMusicXml';
import type { Score } from '../../src/model/types';

export interface ConvertStats {
  title: string;
  parts: number;
  staves: number;
  /** Measures of the first part (all parts have the same count) */
  measures: number;
  /** Pitched note heads, grace notes included, chord members counted individually */
  notes: number;
}

export interface ConvertResult {
  xml: string | null;
  warnings: string[];
  error: string | null;
  formatByte: number;
  stats: ConvertStats | null;
}

export function scoreStats(score: Score): ConvertStats {
  let notes = 0;
  for (const p of score.parts) for (const m of p.measures) for (const st of m.staves) for (const ev of st.events) if (ev.kind === 'note') notes++;
  return {
    title: score.title ?? '',
    parts: score.parts.length,
    staves: score.parts.reduce((a, p) => a + p.staffCount, 0),
    measures: score.parts[0]?.measures.length ?? 0,
    notes,
  };
}

export function convertPc(bytes: Uint8Array, fileName: string): ConvertResult {
  const formatByte = bytes.length > 0x1b ? bytes[0x1b] : -1;
  try {
    const score = parsePc(bytes, fileName);
    for (const p of score.parts) finalizeLyrics(p);
    return { xml: writeMusicXml(score), warnings: score.warnings, error: null, formatByte, stats: scoreStats(score) };
  } catch (e) {
    return { xml: null, warnings: [], error: (e as Error).message || String(e), formatByte, stats: null };
  }
}
