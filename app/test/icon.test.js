// Ícone próprio da bandeja (fase 2): PNG válido, desenho esperado e arquivos de src/assets em dia.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { ICO_SIZES, LOGO, drawLogo, encodePng, logoFaces, logoIco, logoPng, logoSvg } from '../src/main/icon.js';

const assets = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/assets');

function readPng(buf) {
  expect([...buf.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunks = [];
  let off = 8;
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    const crc = buf.readUInt32BE(off + 8 + len);
    expect(zlib.crc32(buf.subarray(off + 4, off + 8 + len)) >>> 0).toBe(crc);
    chunks.push({ type, data });
    off += 12 + len;
  }
  return chunks;
}

describe('ícone do IdleStack', () => {
  it('PNG RGBA com CRC certo e tamanho pedido', () => {
    const chunks = readPng(logoPng(32));
    expect(chunks.map((c) => c.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
    const ihdr = chunks[0].data;
    expect([ihdr.readUInt32BE(0), ihdr.readUInt32BE(4), ihdr[8], ihdr[9]]).toEqual([32, 32, 8, 6]);
    expect(zlib.inflateSync(chunks[1].data)).toHaveLength((32 * 4 + 1) * 32);
  });

  it('cantos transparentes, fundo quase preto, placas roxas empilhadas em diagonal e topo verde-lima', () => {
    const size = 64;
    const px = drawLogo(size);
    const at = (x, y) => [...px.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];
    expect(at(0, 0)[3]).toBe(0);
    expect(at(size - 1, size - 1)[3]).toBe(0);
    const bg = at(6, 32); // fundo à esquerda: escuro
    expect(bg[3]).toBe(255);
    expect(Math.max(...bg.slice(0, 3))).toBeLessThan(60);
    const top = at(Math.round(0.58 * size), Math.round(0.27 * size)); // centro da face de cima da placa do topo
    expect(top[1]).toBeGreaterThan(220); // verde-lima: G alto, B baixo
    expect(top[2]).toBeLessThan(90);
    const left = at(Math.round(0.3 * size), Math.round(0.72 * size)); // face esquerda da placa de baixo: roxo
    expect(left[2]).toBeGreaterThan(left[1] + 80);
    expect(left[0]).toBeGreaterThan(left[1]);
    // a pilha se inclina: a placa de cima está mais à direita que a de baixo
    const [[x0], , [x2]] = LOGO.slabs;
    expect(x2).toBeGreaterThan(x0);
    expect(logoFaces()).toHaveLength(LOGO.slabs.length * 3);
  });

  it('SVG e .ico com os tamanhos do Windows', () => {
    expect(logoSvg()).toMatch(/^<svg [^>]*viewBox="0 0 512 512"/);
    expect(logoSvg()).toContain('<linearGradient');
    const ico = logoIco();
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)]).toEqual([0, 1, ICO_SIZES.length]);
    const sizes = ICO_SIZES.map((_, i) => ico[6 + i * 16] || 256);
    expect(sizes).toEqual([16, 24, 32, 48, 64, 128, 256]);
    const last = 6 + (ICO_SIZES.length - 1) * 16;
    const off = ico.readUInt32LE(last + 12);
    expect(ico.subarray(off, off + 4).toString('latin1')).toBe('PNG');
    expect(off + ico.readUInt32LE(last + 8)).toBe(ico.length);
  });

  it('tamanho fora do intervalo é recusado', () => {
    expect(() => drawLogo(4)).toThrow();
    expect(() => drawLogo(2048)).toThrow();
    expect(() => encodePng(1, 1, new Uint8Array(4))).not.toThrow();
  });

  it('src/assets está em dia com o desenho (rode scripts/make-icon.js se mudar)', () => {
    expect(fs.readFileSync(path.join(assets, 'tray.png')).equals(logoPng(16))).toBe(true);
    expect(fs.readFileSync(path.join(assets, 'tray@2x.png')).equals(logoPng(32))).toBe(true);
    expect(fs.readFileSync(path.join(assets, 'icon.svg'), 'utf8')).toBe(logoSvg());
    expect(fs.readFileSync(path.join(assets, 'icon.ico')).equals(fs.readFileSync(path.join(assets, '../../build/icon.ico')))).toBe(true);
    expect(fs.readFileSync(path.join(assets, '../../build/icons/512x512.png')).equals(logoPng(512))).toBe(true);
  }, 60_000);

  it('ícones do site em dia com o desenho', () => {
    const site = path.join(assets, '../../../site');
    expect(fs.readFileSync(path.join(site, 'icon.svg'), 'utf8')).toBe(logoSvg());
    expect(fs.readFileSync(path.join(site, 'favicon.png')).equals(logoPng(32))).toBe(true);
    expect(fs.readFileSync(path.join(site, 'og.png')).equals(logoPng(512))).toBe(true);
  }, 60_000);
});
