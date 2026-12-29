// Batch converter (tools/batch): odd file names, failures that must not stop the run, the MIDI
// check, collisions, and resuming. Runs the real CLI on a temporary copy of the 2.x samples.
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, existsSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error plain ES module without types
import { signature, classify, decodeName, assignOutputs } from '../tools/batch/lib.mjs';

const repo = join(__dirname, '..');
const pc = (n: string) => join(repo, 'testdata', 'oldformat', 'pc', `${n}.PC`);
const mid = (n: string) => join(repo, 'testdata', 'oldformat', 'midi', `${n}.MID`);

describe('batch helpers', () => {
  it('groups messages that differ only in offsets, numbers, quotes and hex dumps', () => {
    const a = signature('Failed to read measure block 0 at 0x4a8: misaligned note record at 0x591: 01 00 40 00 00 ef 00 0a');
    const b = signature('Failed to read measure block 12 at 0x81d: misaligned note record at 0x875: 01 00 00 00 00 fa 00 00');
    expect(a).toBe(b);
    expect(signature('Unknown music-font glyph 0x41 inside the text "Fine"; left out.')).toBe('Unknown music-font glyph 0x# inside the text "…"; left out.');
  });
  it('classifies ok / warn / music lost / fail; the format notice alone is ok', () => {
    expect(classify(['File format version 0x0 differs from the tested version 0x29; results may be incomplete.'], null).status).toBe('ok');
    expect(classify(['Unknown dynamic glyph 0xae in measure 4.'], null)).toMatchObject({ status: 'warn', severity: 1 });
    expect(classify(['Unexpected data at offset 0xeef after 15 measure blocks; stopped reading music.'], null)).toMatchObject({ status: 'warn', severity: 2, lost: true });
    expect(classify([], 'Not a Personal Composer file')).toMatchObject({ status: 'fail', severity: 3 });
  });
  it('reads non-UTF-8 names as Windows-1252 and de-duplicates output names', () => {
    expect(decodeName(Buffer.from([0x4d, 0xdc, 0x4c, 0x4c, 0x45, 0x52]))).toEqual({ name: 'MÜLLER', lossy: true });
    const files = assignOutputs([{ dir: 'a', stem: 'X' }, { dir: 'a', stem: 'x' }, { dir: '', stem: 'x' }]);
    expect(files.map((f: { out: string }) => f.out)).toEqual(['a/X.musicxml', 'a/x (2).musicxml', 'x.musicxml']);
  });
});

describe('npm run batch', () => {
  let tmp: string;
  let inDir: string;
  let outDir: string;
  let midiDir: string;
  const run = (...extra: string[]) =>
    execFileSync(process.execPath, [join(repo, 'tools', 'batch', 'batch.mjs'), inDir, outDir, '--midi', midiDir, '-q', '--jobs', '2', ...extra], { encoding: 'utf8' });
  const report = () => {
    const [head, ...lines] = readFileSync(join(outDir, 'batch-report.csv'), 'utf8').trim().split('\n');
    const cols = head.split(',');
    // test data has no commas or quotes in the fields we read
    return lines.map((l) => Object.fromEntries(l.split(',').map((v, i) => [cols[i], v]))) as Record<string, string>[];
  };

  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'pcbatch-'));
    inDir = join(tmp, 'in');
    outDir = join(tmp, 'out');
    midiDir = join(tmp, 'midi');
    mkdirSync(join(inDir, 'Sub Dir', 'Tiefer Ordner'), { recursive: true });
    mkdirSync(join(inDir, 'UPPER'), { recursive: true });
    mkdirSync(midiDir);
    copyFileSync(pc('SEIGE1'), join(inDir, 'Sub Dir', 'Müller Walzer.pc'));
    copyFileSync(pc('ROLL1'), join(inDir, 'UPPER', 'ROLL1.PC'));
    copyFileSync(pc('SONNY1'), join(inDir, 'Sub Dir', 'Tiefer Ordner', 'SONNY1.PC'));
    copyFileSync(pc('TRUMPET1'), Buffer.concat([Buffer.from(join(inDir, 'UPPER') + '/'), Buffer.from([0x4d, 0xdc, 0x4c, 0x4c, 0x45, 0x52]), Buffer.from('.PC')]));
    copyFileSync(pc('STARDOWN'), join(inDir, 'dup.pc'));
    copyFileSync(pc('SONYSM1'), join(inDir, 'DUP.PC'));
    writeFileSync(join(inDir, 'junk.pc'), 'this is not a Personal Composer file\n'.repeat(40));
    writeFileSync(join(inDir, 'empty.PC'), '');
    writeFileSync(join(inDir, 'notes.txt'), 'ignored');
    copyFileSync(mid('SEIGE1'), join(midiDir, 'müller walzer.mid'));
    copyFileSync(mid('ROLL1'), join(midiDir, 'roll1.MID'));
  });
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('converts everything it can, mirrors folders and reports the rest', () => {
    const stdout = run();
    expect(stdout).toContain('# Batch conversion');
    expect(stdout).toContain('Converted 8, reused 0');
    for (const f of ['Sub Dir/Müller Walzer.musicxml', 'Sub Dir/Tiefer Ordner/SONNY1.musicxml', 'UPPER/ROLL1.musicxml', 'UPPER/MÜLLER.musicxml', 'DUP.musicxml', 'dup (2).musicxml']) {
      expect(existsSync(join(outDir, f)), f).toBe(true);
    }
    expect(readFileSync(join(outDir, 'Sub Dir/Müller Walzer.musicxml'), 'utf8')).toContain('<score-partwise');
    const rows = report();
    expect(rows).toHaveLength(8);
    const by = Object.fromEntries(rows.map((r) => [r.path, r]));
    expect(by['junk.pc']).toMatchObject({ status: 'fail', output: '' });
    expect(by['junk.pc'].error).toMatch(/Not a Personal Composer file/);
    expect(by['empty.PC'].status).toBe('fail');
    expect(by['Sub Dir/Müller Walzer.pc']).toMatchObject({ status: 'ok', format: '0x00', version: '2.x', measures: '79', midi_match_pct: '100', midi_file: 'müller walzer.mid' });
    expect(by['UPPER/ROLL1.PC']).toMatchObject({ status: 'warn', midi_match_pct: '100' });
    expect(by['UPPER/MÜLLER.PC']).toMatchObject({ status: 'ok', title: 'Trumpet Hornpipe' });
    // failures first in the CSV
    expect(rows.slice(0, 2).map((r) => r.status)).toEqual(['fail', 'fail']);
    const md = readFileSync(join(outDir, 'batch-summary.md'), 'utf8');
    expect(md).toMatch(/\| fail \| 2 \|/);
    expect(md).toContain('## Problems by signature');
  });

  it('reuses up-to-date results and redoes changed files or everything with --force', () => {
    expect(run()).toContain('Converted 0, reused 8');
    const t = new Date(Date.now() + 5000);
    utimesSync(join(inDir, 'UPPER', 'ROLL1.PC'), t, t);
    expect(run()).toContain('Converted 1, reused 7');
    rmSync(join(outDir, 'DUP.musicxml'));
    expect(run()).toContain('Converted 1, reused 7');
    expect(run('--force')).toContain('Converted 8, reused 0');
  });
});
