#!/usr/bin/env node
// Render MusicXML to PDF for eyeballing against Personal Composer's own printout.
//
//   npm run render                       # every tools/compare/out/*.musicxml (run `npm run compare` first)
//   npm run render -- SEIGE1 TRUMPET1    # selected samples
//   npm run render -- path/to/file.musicxml
//
// Verovio (the app's own renderer, already a dependency) lays the score out as SVG pages; headless
// Chrome prints them to PDF (tools/compare/out/render/<NAME>.pdf), and pdftoppm, if present, adds
// one PNG per page. Without Chrome you still get <NAME>.html to open in a browser.
//
// This is how the app will show the file, not how MuseScore will. A MuseScore CLI render would
// be the better check for "MuseScore imports it well", but MuseScore ships as an AppImage that has
// to be installed by hand (see tools/compare/README.md); if `mscore`/`musescore` is on PATH or
// MSCORE is set, it is used as well (<NAME>.mscore.pdf).
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'out');
const renderDir = join(outDir, 'render');
mkdirSync(renderDir, { recursive: true });

const args = process.argv.slice(2);
let inputs = [];
if (!args.length) {
  inputs = existsSync(outDir) ? readdirSync(outDir).filter((n) => n.endsWith('.musicxml')).map((n) => join(outDir, n)) : [];
} else {
  for (const a of args) {
    if (a.endsWith('.musicxml') || a.endsWith('.xml')) inputs.push(resolve(a));
    else inputs.push(join(outDir, `${a.toUpperCase()}.musicxml`));
  }
}
if (!inputs.length) {
  console.error('nothing to render: run `npm run compare` first, or pass .musicxml files');
  process.exit(2);
}

const which = (cmd) => {
  const r = spawnSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
};
const chrome = process.env.CHROME || which('google-chrome') || which('chromium') || which('chromium-browser');
const pdftoppm = which('pdftoppm');
const mscore = process.env.MSCORE || which('mscore') || which('musescore') || which('mscore4portable');

const { default: createVerovioModule } = await import('verovio/wasm');
const { VerovioToolkit } = await import('verovio/esm');
const tk = new VerovioToolkit(await createVerovioModule());

for (const file of inputs) {
  if (!existsSync(file)) { console.error(`missing ${file}`); continue; }
  const name = basename(file).replace(/\.(musicxml|xml)$/i, '');
  // A4 portrait at Verovio's 1/10 mm units, like PC's printout.
  tk.setOptions({
    pageWidth: 2100, pageHeight: 2970, pageMarginLeft: 100, pageMarginRight: 100, pageMarginTop: 100,
    pageMarginBottom: 100, scale: 40, breaks: 'auto', footer: 'none', header: 'auto', adjustPageHeight: false,
  });
  if (!tk.loadData(readFileSync(file, 'utf8'))) { console.error(`${name}: Verovio could not load the file`); continue; }
  const pages = [];
  for (let i = 1; i <= tk.getPageCount(); i++) pages.push(tk.renderToSVG(i));
  const html = `<!doctype html><meta charset="utf-8"><title>${name}</title>
<style>@page{size:A4;margin:0}body{margin:0}div.page{width:210mm;height:297mm;page-break-after:always}div.page:last-child{page-break-after:auto}div.page svg{width:100%;height:100%}</style>
${pages.map((s) => `<div class="page">${s}</div>`).join('\n')}`;
  const htmlPath = join(renderDir, `${name}.html`);
  writeFileSync(htmlPath, html);
  const made = [basename(htmlPath)];
  if (chrome) {
    const pdf = join(renderDir, `${name}.pdf`);
    const r = spawnSync(chrome, ['--headless', '--disable-gpu', '--no-pdf-header-footer', `--print-to-pdf=${pdf}`, pathToFileURL(htmlPath).href],
      { encoding: 'utf8', timeout: 60000 });
    if (r.status === 0 && existsSync(pdf)) {
      made.push(basename(pdf));
      if (pdftoppm) {
        spawnSync(pdftoppm, ['-r', '80', '-png', pdf, join(renderDir, name)]);
        made.push(`${name}-N.png`);
      }
    } else console.error(`${name}: Chrome failed: ${(r.stderr || '').split('\n').slice(-3).join(' ')}`);
  }
  if (mscore) {
    const pdf = join(renderDir, `${name}.mscore.pdf`);
    const r = spawnSync(mscore, ['-o', pdf, file], { encoding: 'utf8', timeout: 120000, env: { ...process.env, QT_QPA_PLATFORM: 'offscreen' } });
    if (r.status === 0) made.push(basename(pdf));
    else console.error(`${name}: MuseScore failed: ${(r.stderr || '').split('\n').slice(-3).join(' ')}`);
  }
  console.log(`${name}: ${pages.length} page(s) -> ${renderDir}/{${made.join(', ')}}`);
}
