// Leitor de ZIP endurecido para pacotes de extensão (escrito do zero, só node:zlib).
// Lê pelo diretório central, confere cada cabeçalho local, tamanho e CRC, e recusa tudo que possa
// escrever fora da pasta de destino. Testado em test/ext-zip.test.js (inclusive com ZIPs maliciosos).
import zlib from 'node:zlib';

export class ZipError extends Error {}

export const ZIP_LIMITS = Object.freeze({
  maxFiles: 5000,
  maxFileBytes: 50 * 1024 * 1024,
  maxTotalBytes: 200 * 1024 * 1024,
  maxNameLength: 400,
  maxDepth: 32,
});

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;
const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;

/**
 * Nome de entrada seguro: relativo, só '/', sem '..', sem segmentos vazios, sem ':' (fluxos NTFS ou letra
 * de unidade), sem caracteres de controle, sem nomes reservados do Windows e sem ponto/espaço no fim de um
 * segmento (o Windows os apaga e dois nomes diferentes viram o mesmo arquivo).
 * Devolve o nome normalizado ou null.
 */
export function safeEntryName(name) {
  if (typeof name !== 'string' || !name || name.length > ZIP_LIMITS.maxNameLength) return null;
  if (/[\u0000-\u001f\u007f\\:*?"<>|]/.test(name)) return null;
  if (name.startsWith('/')) return null;
  const isDir = name.endsWith('/');
  const parts = (isDir ? name.slice(0, -1) : name).split('/');
  if (parts.length > ZIP_LIMITS.maxDepth) return null;
  for (const p of parts) {
    if (!p || p === '.' || p === '..') return null;
    if (/[. ]$/.test(p) || WIN_RESERVED.test(p)) return null;
  }
  return parts.join('/') + (isDir ? '/' : '');
}

function findEocd(buf) {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  throw new ZipError('ZIP sem diretório central');
}

const crc32 = typeof zlib.crc32 === 'function' ? (b) => zlib.crc32(b) >>> 0 : null;

/**
 * Lê todas as entradas de arquivo do ZIP. Devolve [{ name, data }] (pastas são implícitas).
 * Lança ZipError em qualquer coisa suspeita.
 */
export function readZip(buf, limits = ZIP_LIMITS) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new ZipError('ZIP vazio ou truncado');
  const eocd = findEocd(buf);
  const disk = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (disk !== 0 || cdDisk !== 0) throw new ZipError('ZIP em vários volumes não é aceito');
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipError('ZIP64 não é aceito');
  if (count > limits.maxFiles) throw new ZipError(`arquivos demais no pacote (máx. ${limits.maxFiles})`);
  if (cdOffset + cdSize > eocd) throw new ZipError('diretório central fora do arquivo');

  const out = [];
  const seen = new Set();
  let total = 0;
  let pos = cdOffset;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > eocd || buf.readUInt32LE(pos) !== CEN_SIG) throw new ZipError('diretório central corrompido');
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const csize = buf.readUInt32LE(pos + 20);
    const usize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const extAttr = buf.readUInt32LE(pos + 38);
    const localOffset = buf.readUInt32LE(pos + 42);
    const rawName = buf.subarray(pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;
    if (pos > eocd) throw new ZipError('diretório central corrompido');

    const name = safeEntryName(rawName.toString('utf8'));
    if (!name) throw new ZipError(`nome de arquivo perigoso no pacote: ${JSON.stringify(rawName.toString('utf8').slice(0, 80))}`);
    if (flags & 0x1) throw new ZipError('ZIP com criptografia não é aceito');
    if (csize === 0xffffffff || usize === 0xffffffff || localOffset === 0xffffffff) throw new ZipError('ZIP64 não é aceito');
    const unixMode = extAttr >>> 16;
    if ((unixMode & 0o170000) === 0o120000) throw new ZipError(`link simbólico no pacote: ${name}`);

    const key = name.toLowerCase();
    if (seen.has(key)) throw new ZipError(`arquivo repetido no pacote: ${name}`);
    seen.add(key);
    if (name.endsWith('/')) continue; // pasta

    if (usize > limits.maxFileBytes) throw new ZipError(`arquivo grande demais no pacote: ${name}`);
    total += usize;
    if (total > limits.maxTotalBytes) throw new ZipError('conteúdo do pacote grande demais');

    if (localOffset + 30 > cdOffset || buf.readUInt32LE(localOffset) !== LOC_SIG) throw new ZipError(`cabeçalho local inválido: ${name}`);
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const lName = buf.subarray(localOffset + 30, localOffset + 30 + lNameLen);
    if (!lName.equals(rawName)) throw new ZipError(`nome diferente no cabeçalho local: ${name}`);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    if (start + csize > cdOffset) throw new ZipError(`dados fora do lugar: ${name}`);
    const raw = buf.subarray(start, start + csize);

    let data;
    if (method === 0) {
      if (csize !== usize) throw new ZipError(`tamanho declarado não confere: ${name}`);
      data = Buffer.from(raw);
    } else if (method === 8) {
      try {
        data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1) });
      } catch {
        throw new ZipError(`dados comprimidos inválidos ou maiores que o declarado: ${name}`);
      }
      if (data.length !== usize) throw new ZipError(`tamanho declarado não confere: ${name}`);
    } else {
      throw new ZipError(`método de compressão não suportado (${method}): ${name}`);
    }
    if (crc32 && crc32(data) !== crc) throw new ZipError(`CRC não confere: ${name}`);
    out.push({ name, data });
  }
  return out;
}

// ---- gravação de ZIP (só para os testes e para montar pacotes de teste; sem compressão)

function crcOf(data) {
  if (crc32) return crc32(data);
  throw new Error('zlib.crc32 indisponível');
}

/** Monta um ZIP "store" a partir de [{ name, data }]. Não valida nomes: os testes usam para criar ZIPs maliciosos. */
export function writeZip(entries) {
  const locals = [];
  const cens = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data ?? ''), 'utf8');
    const crc = e.crc ?? crcOf(data);
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(LOC_SIG, 0);
    loc.writeUInt16LE(20, 4);
    loc.writeUInt16LE(e.flags ?? 0, 6);
    loc.writeUInt16LE(0, 8);
    loc.writeUInt32LE(crc, 14);
    loc.writeUInt32LE(data.length, 18);
    loc.writeUInt32LE(e.declaredSize ?? data.length, 22);
    loc.writeUInt16LE(name.length, 26);
    locals.push(loc, name, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(CEN_SIG, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(e.flags ?? 0, 8);
    cen.writeUInt16LE(0, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(e.declaredSize ?? data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(e.extAttr ?? 0, 38);
    cen.writeUInt32LE(offset, 42);
    cens.push(cen, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(cens);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
