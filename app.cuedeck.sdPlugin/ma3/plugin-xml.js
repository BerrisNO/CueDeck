// Lager CueDeck.xml – plugin-filen grandMA3 importerer – av CueDeck.lua.
//
// Formatet er det grandMA3 2.5 selv skriver når en plugin eksporteres: BOM, <UserPlugin> med én <ComponentLua>, og
// Lua-koden lagt inn i <FileContent> som Base64-blokker på 1024 byte (Size = antall blokker). Koden ligger altså i
// selve XML-filen, og FileName peker i tillegg på CueDeck.lua, som leveres ved siden av med nøyaktig samme innhold.
// Brukes både av plugin.js («Save to Desktop») og av build-release.js, så de to aldri kan komme i utakt.

'use strict';

const PLUGIN_NAME = 'CueDeck';
const LUA_FILE = 'CueDeck.lua';
const XML_FILE = 'CueDeck.xml';
const BLOCK_BYTES = 1024;

const escapeAttr = text => String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** «1.2.3» -> «1.2.3.0»: grandMA3 skriver versjoner med fire ledd. */
function fourPartVersion(version) {
  const parts = String(version || '').split('.').filter(p => /^\d+$/.test(p)).slice(0, 4);
  while (parts.length < 4) parts.push('0');
  return parts.join('.');
}

/**
 * @param {Buffer} lua      innholdet i CueDeck.lua
 * @param {string} version  produktversjonen (fra manifest.json)
 * @returns {Buffer} CueDeck.xml, klar til å skrives som den er
 */
function pluginXml(lua, version) {
  const blocks = [];
  for (let at = 0; at < lua.length; at += BLOCK_BYTES) blocks.push(lua.subarray(at, at + BLOCK_BYTES).toString('base64'));
  const lines = [
    '﻿<?xml version="1.0" encoding="UTF-8"?>',
    '<GMA3 DataVersion="2.5.0.3">',
    `    <UserPlugin Name="${PLUGIN_NAME}" Author="${PLUGIN_NAME}" Version="${escapeAttr(fourPartVersion(version))}">`,
    `        <ComponentLua Name="${PLUGIN_NAME}" FileName="${LUA_FILE}">`,
    `            <FileContent Size="${blocks.length}">`,
    ...blocks.map(b => `                <Block Base64="${b}"/>`),
    '            </FileContent>',
    '        </ComponentLua>',
    '    </UserPlugin>',
    '</GMA3>',
    '',
  ];
  return Buffer.from(lines.join('\n'), 'utf8');
}

/** Leser Lua-koden ut av en CueDeck.xml igjen (til kontroll i byggeskriptet og testene). */
function luaFromXml(xml) {
  const blocks = [...xml.toString('utf8').matchAll(/<Block Base64="([^"]*)"/g)].map(m => Buffer.from(m[1], 'base64'));
  return Buffer.concat(blocks);
}

module.exports = { PLUGIN_NAME, LUA_FILE, XML_FILE, pluginXml, luaFromXml };
