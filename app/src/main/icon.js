// Ícone próprio do IdleStack: quadrado arredondado quase preto (degradê roxo-escuro → preto, 135°) com três placas
// isométricas empilhadas em diagonal — cada uma deslocada para a direita em relação à de baixo — formando um bloco
// inclinado (a pilha de contas). Faces laterais em roxo; a face de cima da placa do topo em verde-lima (a conta "ligada").
// Uma única descrição geométrica (LOGO/logoFaces) gera o SVG (logoSvg) e o rasterizador sem dependências (drawLogo).
// `scripts/make-icon.js` grava src/assets (bandeja, janela, .ico, .svg), build/icons (PNG 16–512) e os ícones do site;
// test/icon.test.js confere que os arquivos estão em dia.
import zlib from 'node:zlib';

const BG_FROM = [0x24, 0x14, 0x40]; // roxo bem escuro (canto superior esquerdo)
const BG_TO = [0x08, 0x07, 0x0d]; // quase preto (canto inferior direito)
const TOP = [0xa7, 0x7b, 0xff]; // face de cima das placas: roxo claro
const LEFT = [0x75, 0x45, 0xe8]; // face da esquerda: roxo
const RIGHT = [0x4c, 0x26, 0xa8]; // face da direita: roxo escuro
const LIME = [0xa6, 0xff, 0x2e]; // face de cima da placa do topo: verde-lima
const SUB = 4; // supersampling 4×4 para bordas suaves

/** Geometria em coordenadas normalizadas (0..1). Placas: centro da face de cima, de baixo para cima. */
export const LOGO = Object.freeze({
  radius: 0.22,
  w: 0.52, // largura do losango de cima
  h: 0.3, // altura do losango (≈ isométrico)
  t: 0.11, // espessura da placa
  slabs: [
    [0.42, 0.6],
    [0.5, 0.435],
    [0.58, 0.27],
  ],
});

/** Faces (polígonos convexos) na ordem de pintura: placa de baixo primeiro; em cada placa esquerda, direita, topo. */
export function logoFaces() {
  const { w, h, t, slabs } = LOGO;
  const faces = [];
  slabs.forEach(([cx, cy], i) => {
    const top = i === slabs.length - 1 ? LIME : TOP;
    const L = [cx - w / 2, cy];
    const R = [cx + w / 2, cy];
    const N = [cx, cy - h / 2];
    const S = [cx, cy + h / 2];
    faces.push({ color: LEFT, pts: [L, S, [S[0], S[1] + t], [L[0], L[1] + t]] });
    faces.push({ color: RIGHT, pts: [S, R, [R[0], R[1] + t], [S[0], S[1] + t]] });
    faces.push({ color: top, pts: [N, R, S, L] });
  });
  return faces;
}

/** Ponto dentro do polígono convexo (qualquer sentido)? */
function inConvex(x, y, pts) {
  let sign = 0;
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[(i + 1) % pts.length];
    const c = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (c === 0) continue;
    const s = c > 0 ? 1 : -1;
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

/** Dentro do retângulo arredondado [x0,y0,x1,y1] com raio r? */
function inRoundedRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return Math.hypot(x - cx, y - cy) <= r;
}

const FACES = logoFaces();

/** Cor (RGB 0..255) num ponto dentro do fundo. */
function colorAt(x, y) {
  let rgb = null;
  for (const f of FACES) if (inConvex(x, y, f.pts)) rgb = f.color;
  if (rgb) return rgb;
  const k = (x + y) / 2; // 135°: do canto superior esquerdo ao inferior direito
  return BG_FROM.map((c, i) => c + (BG_TO[i] - c) * k);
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

const hex = (rgb) => '#' + rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('');
const n = (v) => +(v * 512).toFixed(2);

/** O mesmo desenho em SVG (viewBox 0 0 512 512). */
export function logoSvg() {
  const r = n(LOGO.radius);
  const faces = FACES.map((f) => `  <polygon points="${f.pts.map(([x, y]) => `${n(x)},${n(y)}`).join(' ')}" fill="${hex(f.color)}"/>`).join('\n');
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">',
    '  <title>IdleStack</title>',
    '  <defs>',
    `    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${hex(BG_FROM)}"/><stop offset="1" stop-color="${hex(BG_TO)}"/></linearGradient>`,
    '  </defs>',
    `  <rect width="512" height="512" rx="${r}" fill="url(#g)"/>`,
    faces,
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
