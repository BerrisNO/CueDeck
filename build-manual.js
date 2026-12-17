#!/usr/bin/env node
// Builds the install guide as a PDF:  dist/CueDeck-<version>-Install-Guide.pdf
//
// The source is manual/install-guide.html. Headless Chrome (or Edge) prints it; the pictures come from branding/ and
// docs/images/, so the PDF always shows the same pictures as the wiki. build-release.js runs this too and puts the PDF
// in the release zip as "CueDeck Install Guide.pdf".
//
// Run:  node build-manual.js        (needs Chrome or Edge; set CHROME=<path> if it is not found)

'use strict';
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = __dirname;
const MANUAL_DIR = path.join(ROOT, 'manual');
const TEMPLATE = path.join(MANUAL_DIR, 'install-guide.html');

function findChrome() {
  const candidates = [process.env.CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return candidates.find(candidate => candidate && fs.existsSync(candidate));
}
const fileUrl = file => `file:///${file.replace(/\\/g, '/')}`;

/** «0.3.0.0» -> «0.3.0»: the fourth part is only there because the Stream Deck manifest wants four. */
const shownVersion = version => String(version).replace(/^(\d+\.\d+\.\d+)\.0$/, '$1');

/** All the text in a PDF, compressed streams included — so a check for personal words can see it. */
function pdfText(pdf) {
  const raw = pdf.toString('latin1');
  let text = raw;
  const streamStart = /stream\r?\n/g;
  let found;
  while ((found = streamStart.exec(raw))) {
    const start = found.index + found[0].length;
    const end = raw.indexOf('endstream', start);
    try { text += `\n${zlib.inflateSync(pdf.subarray(start, end)).toString('latin1')}`; } catch { /* pictures and other binary streams */ }
  }
  return text;
}

/** @returns {{ pdf: Buffer, pages: number, text: string }} */
function buildManual(version) {
  const chrome = findChrome();
  if (!chrome) throw new Error('the install guide is printed with Chrome or Edge, and neither was found. Set CHROME=<path to the browser>.');
  const html = fs.readFileSync(TEMPLATE, 'utf8').replace(/\{\{version\}\}/g, shownVersion(version));
  // The page is written next to the template, so its relative picture paths (../branding, ../docs) still work.
  const page = path.join(MANUAL_DIR, `.print-${process.pid}.html`);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuedeck-manual-'));
  const target = path.join(workDir, 'guide.pdf');
  try {
    fs.writeFileSync(page, html);
    // --no-pdf-header-footer: without it Chrome prints the file path and the date on every page.
    execFileSync(chrome, ['--headless=new', '--disable-gpu', '--no-pdf-header-footer', '--allow-file-access-from-files',
      `--user-data-dir=${path.join(workDir, 'chrome-profile')}`, `--print-to-pdf=${target}`, fileUrl(page)],
    { stdio: 'ignore', timeout: 120000 });
    const pdf = fs.readFileSync(target);
    const text = pdfText(pdf);
    const pages = (text.match(/\/Type\s*\/Page(?![s\w])/g) || []).length;
    return { pdf, pages, text };
  } finally {
    fs.rmSync(page, { force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

module.exports = { buildManual, findChrome, pdfText, shownVersion };

if (require.main === module) {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.cuedeck.sdPlugin', 'manifest.json'), 'utf8'));
  const { pdf, pages } = buildManual(manifest.Version);
  const target = path.join(ROOT, 'dist', `CueDeck-${manifest.Version}-Install-Guide.pdf`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, pdf);
  console.log(`-> ${path.relative(ROOT, target)}   ${pages} pages, ${(pdf.length / 1024).toFixed(1)} kB`);
}
