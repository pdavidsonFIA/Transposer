// The .pc -> MusicXML path the app uses (see src/loaders.ts), callable from Node via Vite's runner.
import { parsePc } from '../../src/pc/parsePc';
import { finalizeLyrics } from '../../src/model/lyrics';
import { writeMusicXml } from '../../src/musicxml/writeMusicXml';

export interface ConvertResult {
  xml: string | null;
  warnings: string[];
  error: string | null;
  formatByte: number;
}

export function convertPc(bytes: Uint8Array, fileName: string): ConvertResult {
  const formatByte = bytes.length > 0x1b ? bytes[0x1b] : -1;
  try {
    const score = parsePc(bytes, fileName);
    for (const p of score.parts) finalizeLyrics(p);
    return { xml: writeMusicXml(score), warnings: score.warnings, error: null, formatByte };
  } catch (e) {
    return { xml: null, warnings: [], error: (e as Error).message, formatByte };
  }
}
