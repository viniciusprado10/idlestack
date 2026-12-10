// Monta pacotes CRX3 de teste (assinados com chaves geradas na hora). Usado pelos testes unitários e e2e.
import crypto from 'node:crypto';
import { writeZip } from '../../src/main/extensions/zip.js';

function varint(n) {
  const out = [];
  while (n > 127) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return Buffer.from(out);
}

export function field(num, data) {
  return Buffer.concat([varint(num * 8 + 2), varint(data.length), data]);
}

export function newKey(type = 'rsa') {
  return type === 'ec'
    ? crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    : crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
}

export function spki(publicKey) {
  return publicKey.export({ format: 'der', type: 'spki' });
}

/**
 * files: { nome: texto|Buffer } ou um ZIP pronto (Buffer, em `zip`).
 * keys: [{ privateKey, publicKey, alg: 'rsa'|'ecdsa' }] — a 1ª define o crx_id (salvo `crxIdOf`).
 * tamper: altera o ZIP depois de assinar.
 */
export function makeCrx({ files = {}, zip = null, keys = [{ ...newKey(), alg: 'rsa' }], crxIdOf = null, tamper = false, version = 3 } = {}) {
  const archive = zip ?? writeZip(Object.entries(files).map(([name, data]) => ({ name, data })));
  const idKey = crxIdOf ?? keys[0].publicKey;
  const crxId = crypto.createHash('sha256').update(spki(idKey)).digest().subarray(0, 16);
  const signedData = field(1, crxId);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(signedData.length);
  const message = Buffer.concat([Buffer.from('CRX3 SignedData\x00', 'latin1'), len, signedData, archive]);
  const proofs = keys.map((k) => {
    const sig = crypto.sign('sha256', message, k.privateKey);
    return field(k.alg === 'ecdsa' ? 3 : 2, Buffer.concat([field(1, spki(k.publicKey)), field(2, sig)]));
  });
  const header = Buffer.concat([...proofs, field(10000, signedData)]);
  const head = Buffer.alloc(12);
  head.write('Cr24', 0, 'latin1');
  head.writeUInt32LE(version, 4);
  head.writeUInt32LE(header.length, 8);
  const body = Buffer.from(archive);
  if (tamper) body[body.length - 30] ^= 0xff;
  return { crx: Buffer.concat([head, header, body]), crxId, keys };
}
