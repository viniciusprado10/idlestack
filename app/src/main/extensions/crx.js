// Leitor e verificador de pacotes CRX3 (formato público do Chromium), escrito do zero.
// Módulo puro (só node:crypto): testado em test/ext-crx.test.js.
//
// Formato: "Cr24" | uint32le versão (3) | uint32le tamanho do cabeçalho | CrxFileHeader (protobuf) | ZIP
// CrxFileHeader: 2 = provas RSA (AsymmetricKeyProof), 3 = provas ECDSA, 10000 = signed_header_data
// AsymmetricKeyProof: 1 = chave pública (DER SPKI), 2 = assinatura
// SignedData (signed_header_data): 1 = crx_id (16 bytes)
// Mensagem assinada: "CRX3 SignedData\0" | uint32le tamanho(signed_header_data) | signed_header_data | ZIP
import crypto from 'node:crypto';

export class CrxError extends Error {}

const MAGIC = 'Cr24';
const SIGN_PREFIX = Buffer.from('CRX3 SignedData\x00', 'latin1');
const MAX_HEADER = 256 * 1024;
const MAX_PROOFS = 16;

/** ID de extensão: 32 letras de 'a' a 'p'. */
export const EXTENSION_ID_RE = /^[a-p]{32}$/;

export function isExtensionId(v) {
  return typeof v === 'string' && EXTENSION_ID_RE.test(v);
}

/** 16 bytes → 32 letras a–p (cada meio byte vira uma letra). */
export function idFromBytes(bytes) {
  let out = '';
  for (const b of bytes.subarray(0, 16)) out += String.fromCharCode(97 + (b >> 4), 97 + (b & 15));
  return out;
}

/** ID que o Chromium dá a uma extensão: sha256 da chave pública (DER SPKI), 16 primeiros bytes. */
export function idFromPublicKey(der) {
  return idFromBytes(crypto.createHash('sha256').update(der).digest());
}

// ---- protobuf mínimo (só o que o CRX3 usa: varint e length-delimited)

function readVarint(buf, pos) {
  let value = 0;
  let mul = 1;
  for (let i = 0; i < 10; i++) {
    if (pos >= buf.length) throw new CrxError('cabeçalho CRX truncado');
    const b = buf[pos++];
    value += (b & 0x7f) * mul;
    if (value > Number.MAX_SAFE_INTEGER) throw new CrxError('número grande demais no cabeçalho CRX');
    if (!(b & 0x80)) return [value, pos];
    mul *= 128;
  }
  throw new CrxError('varint inválido no cabeçalho CRX');
}

/** Lista os campos de uma mensagem protobuf: [{ field, wire, value (Buffer|number) }]. */
export function protoFields(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    let key;
    [key, pos] = readVarint(buf, pos);
    const field = Math.floor(key / 8);
    const wire = key & 7;
    if (field === 0) throw new CrxError('campo protobuf inválido');
    if (wire === 0) {
      let v;
      [v, pos] = readVarint(buf, pos);
      out.push({ field, wire, value: v });
    } else if (wire === 2) {
      let len;
      [len, pos] = readVarint(buf, pos);
      if (pos + len > buf.length) throw new CrxError('campo protobuf passa do fim');
      out.push({ field, wire, value: buf.subarray(pos, pos + len) });
      pos += len;
    } else if (wire === 5) {
      if (pos + 4 > buf.length) throw new CrxError('cabeçalho CRX truncado');
      pos += 4;
    } else if (wire === 1) {
      if (pos + 8 > buf.length) throw new CrxError('cabeçalho CRX truncado');
      pos += 8;
    } else {
      throw new CrxError('tipo protobuf não suportado no cabeçalho CRX');
    }
  }
  return out;
}

function proofsOf(fields, number) {
  return fields
    .filter((f) => f.field === number && f.wire === 2)
    .map((f) => {
      const inner = protoFields(f.value);
      const key = inner.find((x) => x.field === 1 && x.wire === 2)?.value;
      const sig = inner.find((x) => x.field === 2 && x.wire === 2)?.value;
      return key && sig ? { publicKey: Buffer.from(key), signature: Buffer.from(sig) } : null;
    })
    .filter(Boolean);
}

function verifyProof(proof, message) {
  try {
    const key = crypto.createPublicKey({ key: proof.publicKey, format: 'der', type: 'spki' });
    return crypto.verify('sha256', message, key, proof.signature);
  } catch {
    return false;
  }
}

/**
 * Lê e verifica um CRX3.
 * Devolve { id, publicKey (DER do desenvolvedor), zip (Buffer), proofs: [{alg, keySha256, valid, developer}] }.
 * Lança CrxError se: não for CRX3, o crx_id não vier, nenhuma prova do desenvolvedor (chave que gera o ID)
 * for válida, ou `expectedId` for dado e não bater.
 */
export function parseCrx3(buf, { expectedId = null } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) throw new CrxError('arquivo pequeno demais para ser um CRX');
  if (buf.toString('latin1', 0, 4) !== MAGIC) throw new CrxError('não é um pacote CRX (assinatura "Cr24" ausente)');
  const version = buf.readUInt32LE(4);
  if (version !== 3) throw new CrxError(`CRX versão ${version} não é aceito (só CRX3)`);
  const headerSize = buf.readUInt32LE(8);
  if (headerSize > MAX_HEADER || 12 + headerSize > buf.length) throw new CrxError('tamanho de cabeçalho CRX inválido');
  const header = buf.subarray(12, 12 + headerSize);
  const zip = buf.subarray(12 + headerSize);
  if (zip.length < 22) throw new CrxError('CRX sem conteúdo');

  const fields = protoFields(header);
  const signedData = fields.find((f) => f.field === 10000 && f.wire === 2)?.value;
  if (!signedData) throw new CrxError('CRX sem dados assinados (signed_header_data)');
  const crxIdBytes = protoFields(signedData).find((f) => f.field === 1 && f.wire === 2)?.value;
  if (!crxIdBytes || crxIdBytes.length !== 16) throw new CrxError('CRX sem crx_id válido');
  const id = idFromBytes(crxIdBytes);

  const rsa = proofsOf(fields, 2).map((p) => ({ ...p, alg: 'rsa' }));
  const ecdsa = proofsOf(fields, 3).map((p) => ({ ...p, alg: 'ecdsa' }));
  const all = [...rsa, ...ecdsa];
  if (all.length === 0) throw new CrxError('CRX sem nenhuma assinatura');
  if (all.length > MAX_PROOFS) throw new CrxError('CRX com assinaturas demais');

  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(signedData.length);
  const message = Buffer.concat([SIGN_PREFIX, lenBuf, signedData, zip]);

  const proofs = all.map((p) => {
    const keyId = idFromPublicKey(p.publicKey);
    return {
      alg: p.alg,
      publicKey: p.publicKey,
      keySha256: crypto.createHash('sha256').update(p.publicKey).digest('hex'),
      developer: keyId === id,
      valid: verifyProof(p, message),
    };
  });
  const dev = proofs.find((p) => p.developer && p.valid);
  if (!dev) {
    throw new CrxError(
      proofs.some((p) => p.developer)
        ? 'a assinatura do desenvolvedor não confere (pacote alterado ou corrompido)'
        : 'nenhuma assinatura do desenvolvedor corresponde ao ID do pacote',
    );
  }
  if (expectedId && expectedId !== id) throw new CrxError(`o pacote é da extensão ${id}, não da pedida (${expectedId})`);
  return {
    id,
    publicKey: dev.publicKey,
    zip,
    proofs: proofs.map(({ publicKey, ...rest }) => rest),
  };
}
