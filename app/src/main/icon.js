// Ícone próprio do IdleStack: quadrado arredondado com o degradê azul-violeta da UI (#6d7cff → #a46bff, 135°),
// quatro "janelas" em cascata (a pilha de contas) e, na da frente, um "zZ" de idle (Z grosso escuro, z fino violeta).
// Uma única descrição geométrica (LOGO) gera o SVG (logoSvg) e o rasterizador sem dependências (drawLogo).
// `scripts/make-icon.js` grava src/assets (bandeja, janela, .ico, .svg) e build/icons (PNG 16–512);
// test/icon.test.js confere que os arquivos estão em dia.
import zlib from 'node:zlib';

const FROM = [0x6d, 0x7c, 0xff];
const TO = [0xa4, 0x6b, 0xff];
const INK = [0x4a, 0x3f, 0xd8]; // "Z" grande: tom escuro do degradê
const INK2 = [0x9a, 0x5c, 0xf5]; // "z" pequeno: violeta do fim do degradê
const SUB = 4; // supersampling 4×4 para bordas suaves

/** Geometria em coordenadas normalizadas (0..1). Cartas: [x0, y0, x1, y1, opacidade do branco], do fundo à frente. */
export const LOGO = Object.freeze({
  radius: 0.23,
  cards: [
    [0.38, 0.12, 0.88, 0.5, 0.25],
    [0.29, 0.22, 0.79, 0.6, 0.45],
    [0.2, 0.32, 0.7, 0.7, 0.7],
    [0.11, 0.42, 0.61, 0.8, 1],
  ],
  cardRadius: 0.06,
  // letras "Z": caixa [x0, y0, x1, y1] e meia espessura do traço
  marks: [
    { box: [0.23, 0.52, 0.43, 0.72], half: 0.03 },
    { box: [0.47, 0.46, 0.56, 0.55], half: 0.018 },
  ],
});

/** Pontos do "Z" na caixa: topo, diagonal, base. */
function zPoints([x0, y0, x1, y1]) {
  return [[x0, y0], [x1, y0], [x0, y1], [x1, y1]];
}

/** Os traços de cada letra: [[[x0, y0], [x1, y1]], ...] por letra. */
export function markSegments() {
  return LOGO.marks.map(({ box }) => {
    const p = zPoints(box);
    return [[p[0], p[1]], [p[1], p[2]], [p[2], p[3]]];
  });
}

/** Distância do ponto (px,py) ao segmento a→b. */
function segDist(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Dentro do retângulo arredondado [x0,y0,x1,y1] com raio r? */
function inRoundedRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return Math.hypot(x - cx, y - cy) <= r;
}

const MARK = markSegments();
const MARK_COLORS = [INK, INK2];

/** Cor das letras no ponto ou null. */
function markAt(x, y) {
  for (let i = 0; i < MARK.length; i++) {
    if (MARK[i].some(([a, b]) => segDist(x, y, a, b) <= LOGO.marks[i].half)) return MARK_COLORS[i];
  }
  return null;
}

/** Cor (RGB 0..255) num ponto dentro do fundo. */
function colorAt(x, y) {
  const t = (x + y) / 2; // 135°: do canto superior esquerdo ao inferior direito
  let rgb = FROM.map((c, i) => c + (TO[i] - c) * t);
  for (const [x0, y0, x1, y1, op] of LOGO.cards) {
    if (inRoundedRect(x, y, x0, y0, x1, y1, LOGO.cardRadius)) rgb = rgb.map((c) => c + (255 - c) * op);
  }
  const mark = markAt(x, y);
  if (mark) rgb = mark.slice();
  return rgb;
}

/** RGBA (Uint8Array, size×size×4) do ícone. */
export function drawLogo(size) {
  if (!Number.isInteger(size) || size < 8 || size > 1024) throw new Error('tamanho inválido');
  const out = new Uint8Array(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let cover = 0;
      const acc = [0, 0, 0];
      for (let sy = 0; sy < SUB; sy++) {
        for (let sx = 0; sx < SUB; sx++) {
          const x = (px + (sx + 0.5) / SUB) / size;
          const y = (py + (sy + 0.5) / SUB) / size;
          if (!inRoundedRect(x, y, 0, 0, 1, 1, LOGO.radius)) continue;
          cover++;
          const c = colorAt(x, y);
          acc[0] += c[0];
          acc[1] += c[1];
          acc[2] += c[2];
        }
      }
      if (!cover) continue;
      const i = (py * size + px) * 4;
      for (let c = 0; c < 3; c++) out[i + c] = Math.round(acc[c] / cover);
      out[i + 3] = Math.round((255 * cover) / (SUB * SUB));
    }
  }
  return out;
}

const hex = (rgb) => '#' + rgb.map((c) => c.toString(16).padStart(2, '0')).join('');
const n = (v) => +(v * 512).toFixed(2);

/** O mesmo desenho em SVG (viewBox 0 0 512 512). */
export function logoSvg() {
  const r = n(LOGO.radius);
  const cards = LOGO.cards
    .map(
      ([x0, y0, x1, y1, op]) =>
        `  <rect x="${n(x0)}" y="${n(y0)}" width="${n(x1 - x0)}" height="${n(y1 - y0)}" rx="${n(LOGO.cardRadius)}" fill="#ffffff"${op < 1 ? ` fill-opacity="${op}"` : ''}/>`,
    )
    .join('\n');
  const letters = LOGO.marks
    .map(({ box, half }, i) => {
      const d = zPoints(box).map(([x, y], k) => `${k ? 'L' : 'M'}${n(x)} ${n(y)}`).join(' ');
      return `  <path d="${d}" fill="none" stroke="${hex(MARK_COLORS[i])}" stroke-width="${n(half * 2)}" stroke-linecap="round" stroke-linejoin="round"/>`;
    })
    .join('\n');
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">',
    '  <title>IdleStack</title>',
    '  <defs>',
    `    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${hex(FROM)}"/><stop offset="1" stop-color="${hex(TO)}"/></linearGradient>`,
    '  </defs>',
    `  <rect width="512" height="512" rx="${r}" fill="url(#g)"/>`,
    cards,
    letters,
    '</svg>',
    '',
  ].join('\n');
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

/** PNG RGBA 8 bits sem entrelaçamento. */
export function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bits por canal
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filtro "nenhum"
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function logoPng(size) {
  return encodePng(size, size, drawLogo(size));
}

/** Imagem DIB 32 bits (BGRA, de baixo para cima, máscara AND vazia) para entradas pequenas do .ico. */
function encodeDib(size, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // altura dobrada: cor + máscara
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const s = (y * size + x) * 4;
      const d = ((size - 1 - y) * size + x) * 4;
      pixels[d] = rgba[s + 2];
      pixels[d + 1] = rgba[s + 1];
      pixels[d + 2] = rgba[s];
      pixels[d + 3] = rgba[s + 3];
    }
  }
  const mask = Buffer.alloc(Math.ceil(size / 32) * 4 * size);
  return Buffer.concat([header, pixels, mask]);
}

export const ICO_SIZES = Object.freeze([16, 24, 32, 48, 64, 128, 256]);

/** .ico com vários tamanhos: DIB até 128 px, PNG em 256 px (padrão do Windows). */
export function logoIco(sizes = ICO_SIZES) {
  const images = sizes.map((s) => (s >= 256 ? logoPng(s) : encodeDib(s, drawLogo(s))));
  const head = Buffer.alloc(6);
  head.writeUInt16LE(1, 2); // tipo: ícone
  head.writeUInt16LE(sizes.length, 4);
  const dir = Buffer.alloc(16 * sizes.length);
  let offset = 6 + dir.length;
  sizes.forEach((s, i) => {
    const e = i * 16;
    dir[e] = s >= 256 ? 0 : s;
    dir[e + 1] = s >= 256 ? 0 : s;
    dir.writeUInt16LE(1, e + 4); // planos
    dir.writeUInt16LE(32, e + 6); // bits por pixel
    dir.writeUInt32LE(images[i].length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += images[i].length;
  });
  return Buffer.concat([head, dir, ...images]);
}

const ALERT = [0xf0, 0x4a, 0x4a];

/**
 * Variante de alerta da bandeja (rodada 6): o mesmo ícone com um ponto vermelho de borda branca no canto inferior
 * direito. Gerada em memória pelo main (sem arquivo).
 */
export function drawAlertLogo(size) {
  const out = drawLogo(size);
  const cx = 0.76;
  const cy = 0.76;
  const r = 0.24;
  const ring = 0.07;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let dot = 0;
      let edge = 0;
      for (let sy = 0; sy < SUB; sy++) {
        for (let sx = 0; sx < SUB; sx++) {
          const d = Math.hypot((px + (sx + 0.5) / SUB) / size - cx, (py + (sy + 0.5) / SUB) / size - cy);
          if (d <= r - ring) dot++;
          else if (d <= r) edge++;
        }
      }
      if (!dot && !edge) continue;
      const i = (py * size + px) * 4;
      const total = SUB * SUB;
      const a = (dot + edge) / total;
      for (let c = 0; c < 3; c++) {
        const mark = (ALERT[c] * dot + 255 * edge) / (dot + edge);
        out[i + c] = Math.round(out[i + c] * (1 - a) + mark * a);
      }
      out[i + 3] = Math.max(out[i + 3], Math.round(255 * a));
    }
  }
  return out;
}

export function alertLogoPng(size) {
  return encodePng(size, size, drawAlertLogo(size));
}
