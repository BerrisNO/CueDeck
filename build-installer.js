#!/usr/bin/env node
// Builds the Windows installer:  dist/CueDeck-Setup-<version>.exe
//
// 1. runs build-release.js (dist/CueDeck-<version>.zip, with all its checks),
// 2. unpacks that zip into a staging folder,
// 3. compiles installer/CueDeck.iss with Inno Setup 6 (ISCC.exe).
//
// Run:  node build-installer.js     (Windows; Inno Setup 6 installed, or ISCC=<path to ISCC.exe>)

'use strict';
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = __dirname;

function fail(message) {
  console.error(`\nINSTALLER NOT BUILT: ${message}`);
  process.exit(1);
}

function findIscc() {
  const candidates = [process.env.ISCC,
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
    'C:/Program Files (x86)/Inno Setup 6/ISCC.exe', 'C:/Program Files/Inno Setup 6/ISCC.exe'];
  return candidates.find(candidate => candidate && fs.existsSync(candidate));
}

if (process.platform !== 'win32') fail('the installer is built on Windows.');
const iscc = findIscc();
if (!iscc) fail('Inno Setup 6 was not found. Install it (winget install JRSoftware.InnoSetup) or set ISCC=<path to ISCC.exe>.');

// 1. The release zip. Requiring the script runs it; it exits the process if a check fails.
const release = require('./build-release.js');
console.log('');

// 2. Unpack it.
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cuedeck-installer-'));
const stage = path.join(work, 'stage');
try {
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `Expand-Archive -LiteralPath '${release.target.replace(/'/g, "''")}' -DestinationPath '${stage.replace(/'/g, "''")}'`],
  { stdio: 'inherit' });
  for (const needed of ['app.cuedeck.streamDeckPlugin', 'grandMA3/CueDeck.xml', 'grandMA3/CueDeck.lua', 'CueDeck Install Guide.pdf']) {
    if (!fs.existsSync(path.join(stage, needed))) fail(`${needed} is missing from the release zip`);
  }

  // The setup icon: the plugin's own 256 px icon, wrapped as a one-picture .ico (a PNG inside an ICO is fine since Vista).
  const png = fs.readFileSync(path.join(ROOT, 'app.cuedeck.sdPlugin', 'imgs', 'plugin.png'));
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(1, 4);   // reserved, type icon, 1 picture
  header.writeUInt8(0, 6); header.writeUInt8(0, 7);                                    // 0 = 256 px wide and high
  header.writeUInt16LE(1, 10); header.writeUInt16LE(32, 12);                           // planes, bits per pixel
  header.writeUInt32LE(png.length, 14); header.writeUInt32LE(22, 18);                  // size, offset
  const icon = path.join(work, 'CueDeck.ico');
  fs.writeFileSync(icon, Buffer.concat([header, png]));

  // 3. Compile.
  const outDir = path.join(ROOT, 'dist');
  execFileSync(iscc, ['/Q', `/DAppVersion=${release.fileVersion}`, `/DStage=${stage}`, `/DIconFile=${icon}`, `/O${outDir}`,
    path.join(ROOT, 'installer', 'CueDeck.iss')], { stdio: 'inherit' });
  const exe = path.join(outDir, `CueDeck-Setup-${release.fileVersion}.exe`);
  if (!fs.existsSync(exe)) fail('ISCC ran, but the installer is not there');
  console.log(`-> ${path.relative(ROOT, exe)}   ${(fs.statSync(exe).size / 1024).toFixed(1)} kB`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
