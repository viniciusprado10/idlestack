// Biblioteca de extensões no disco: prepara (verifica + analisa) e instala de forma atômica em
// userData/extensions/<id>/<versão>/, com o relatório em <versão>.json. Sem Electron: testado em
// test/ext-package.test.js. Nada aqui executa código da extensão.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CrxError, idFromPublicKey, isExtensionId, parseCrx3 } from './crx.js';
import { readZip, safeEntryName, ZIP_LIMITS, ZipError } from './zip.js';
import { analyzeManifest, isChromeVersion, ManifestError } from './manifest.js';
import { protectManifest } from './protect.js';
import { writeFileAtomic, isHostname, sanitizeHostList, MAX_BLOCKED_HOSTS } from '../config.js';

export { isHostname, sanitizeHostList, MAX_BLOCKED_HOSTS };

export class PackageError extends Error {}

/** sha256 da chave pública de publicação da Chrome Web Store (prova ECDSA presente em todo CRX baixado da loja). */
export const WEBSTORE_KEY_SHA256 = '61f7f2a6bfcf74cd0bc1fe2497cc9b04254c658f79f2145392867ea8366367cf';

/** Arquivos da camada de compatibilidade (gerados na cópia instalada; os do autor ficam intactos). */
export const COMPAT_WORKER = 'multideck_compat_sw.js';
export const COMPAT_SHIM = 'multideck_compat_shim.js';

/**
 * Sugestões de bloqueio de rede por extensão conhecida (análise em docs/extensoes/analise-terceiros.md).
 * `block` vem marcado por padrão; `offer` aparece desmarcado para o usuário decidir.
 */
export const KNOWN_SUGGESTIONS = Object.freeze({
  // /hunt for PokeIdle: telemetria anônima sempre ligada; WishList consulta dois sites de terceiros
  mhnplloljgchpfpcpbhmcokmnefodjnh: { block: ['api.hunt-medidas.workers.dev'], offer: ['pokeidleguide.io', 'pokeidle-gg.pages.dev'] },
});

/** Hash da árvore: sha256 de (nome, sha256 do conteúdo) de cada arquivo, em ordem. */
export function treeHash(files) {
  const h = crypto.createHash('sha256');
  for (const [name, data] of [...files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    h.update(name).update('\0').update(crypto.createHash('sha256').update(data).digest()).update('\n');
  }
  return h.digest('hex');
}

/** Código da camada de compatibilidade: só preenche o que o Electron não tem; nunca substitui o que existe. */
export function compatShimSource() {
  return `// IdleStack: camada de compatibilidade para service workers de extensão (gerada na instalação).
// Preenche só APIs que o Electron não oferece, com respostas vazias e seguras. Não faz rede nem abre janelas.
(() => {
  const c = globalThis.chrome;
  if (!c) return;
  const event = () => ({ addListener() {}, removeListener() {}, hasListener: () => false, hasListeners: () => false });
  const answer = (value) => (...args) => {
    const cb = args.find((a) => typeof a === 'function');
    if (cb) { cb(value); return undefined; }
    return Promise.resolve(value);
  };
  if (!c.windows) {
    c.windows = {
      WINDOW_ID_NONE: -1, WINDOW_ID_CURRENT: -2,
      getAll: answer([]), get: answer(undefined), getCurrent: answer(undefined), getLastFocused: answer(undefined),
      create: answer(undefined), update: answer(undefined), remove: answer(undefined),
      onCreated: event(), onRemoved: event(), onFocusChanged: event(), onBoundsChanged: event(),
    };
  }
  if (!c.action) {
    c.action = {
      onClicked: event(), setBadgeText: answer(undefined), setBadgeBackgroundColor: answer(undefined),
      setBadgeTextColor: answer(undefined), getBadgeText: answer(''), setTitle: answer(undefined),
      getTitle: answer(''), setIcon: answer(undefined), setPopup: answer(undefined), getPopup: answer(''),
      enable: answer(undefined), disable: answer(undefined),
    };
  }
  if (c.tabs && !c.tabs.create) c.tabs.create = answer(undefined);
})();
`;
}

function compatWorkerSource(original, type) {
  const target = JSON.stringify(`/${original}`);
  const shim = JSON.stringify(`/${COMPAT_SHIM}`);
  return type === 'module'
    ? `// IdleStack: carrega a compatibilidade e depois o service worker original, sem alterá-lo.\nimport ${shim};\nimport ${target};\n`
    : `// IdleStack: carrega a compatibilidade e depois o service worker original, sem alterá-lo.\nimportScripts(${shim}, ${target});\n`;
}

function parseManifest(files) {
  const raw = files.get('manifest.json');
  if (!raw) throw new PackageError('o pacote não tem manifest.json na raiz');
  try {
    return JSON.parse(raw.toString('utf8').replace(/^﻿/, ''));
  } catch {
    throw new PackageError('manifest.json ilegível');
  }
}

function readTextFrom(files) {
  return (name) => {
    const b = files.get(name);
    return b && b.length <= 8 * 1024 * 1024 ? b.toString('utf8') : null;
  };
}

/** Chave pública (DER SPKI) a partir do campo "key" do manifest, ou null. */
export function keyFromManifest(manifest) {
  if (typeof manifest?.key !== 'string' || manifest.key.length > 4096) return null;
  try {
    const der = Buffer.from(manifest.key.replace(/\s+/g, ''), 'base64');
    crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
    return der;
  } catch {
    return null;
  }
}

/**
 * Monta o pacote pendente a partir dos arquivos (Map nome→Buffer) e da chave pública que define o ID.
 * Aplica as transformações da cópia instalada: tira _metadata/ e update_url, fixa "key" (o Electron
 * gera o mesmo ID da loja), a proteção das páginas de login do Google (S33, protect.js) e, se houver service
 * worker, a camada de compatibilidade. Assinatura/prova da loja já foram verificadas sobre o pacote original.
 */
export function buildPending({ files, publicKey, source, storeSigned }) {
  const manifest = parseManifest(files);
  for (const n of [...files.keys()]) if (n.startsWith('_metadata/')) files.delete(n);
  let report;
  try {
    report = analyzeManifest(manifest, { files: [...files.keys()], readText: readTextFrom(files) });
  } catch (err) {
    if (err instanceof ManifestError) throw new PackageError(err.message);
    throw err;
  }
  const id = idFromPublicKey(publicKey);
  if (files.has(COMPAT_WORKER) || files.has(COMPAT_SHIM)) throw new PackageError('o pacote usa nomes de arquivo reservados do IdleStack');
  if (report.serviceWorker && !files.has(report.serviceWorker)) throw new PackageError(`service worker ausente: ${report.serviceWorker}`);

  const out = protectManifest({ ...manifest, key: publicKey.toString('base64') });
  delete out.update_url;
  let compat = false;
  if (report.serviceWorker) {
    out.background = { ...manifest.background, service_worker: COMPAT_WORKER };
    files.set(COMPAT_SHIM, Buffer.from(compatShimSource(), 'utf8'));
    files.set(COMPAT_WORKER, Buffer.from(compatWorkerSource(report.serviceWorker, report.workerType), 'utf8'));
    compat = true;
  }
  files.set('manifest.json', Buffer.from(JSON.stringify(out, null, 2), 'utf8'));

  if (!storeSigned) report.warnings.unshift('Não tem a assinatura da Chrome Web Store: a origem não foi verificada pela loja.');
  const known = KNOWN_SUGGESTIONS[id];
  const suggestedBlock = sanitizeHostList(known?.block ?? []);
  const offered = sanitizeHostList([...(known?.offer ?? []), ...report.codeHosts]).filter((h) => !suggestedBlock.includes(h));
  return {
    id,
    version: report.version,
    source,
    storeSigned: Boolean(storeSigned),
    compat,
    files,
    report: { ...report, id, source, storeSigned: Boolean(storeSigned), compat, suggestedBlock, offeredBlock: offered },
  };
}

/** Pacote CRX3 (da loja ou de arquivo). `expectedId` vem da loja; `requireStore` exige a prova da Web Store. */
export function pendingFromCrx(buf, { expectedId = null, requireStore = false, source = 'crx' } = {}) {
  let crx;
  try {
    crx = parseCrx3(buf, { expectedId });
  } catch (err) {
    if (err instanceof CrxError) throw new PackageError(err.message);
    throw err;
  }
  const storeSigned = crx.proofs.some((p) => p.keySha256 === WEBSTORE_KEY_SHA256 && p.valid);
  if (requireStore && !storeSigned) throw new PackageError('o pacote não tem a assinatura válida da Chrome Web Store');
  let entries;
  try {
    entries = readZip(crx.zip);
  } catch (err) {
    if (err instanceof ZipError) throw new PackageError(err.message);
    throw err;
  }
  const files = new Map(entries.map((e) => [e.name, e.data]));
  const pending = buildPending({ files, publicKey: crx.publicKey, source, storeSigned });
  if (pending.id !== crx.id) throw new PackageError('ID do pacote não confere com a chave do desenvolvedor');
  return pending;
}

/**
 * B7 (auditoria rodada 4): lê pelo descritor e confere que é o MESMO arquivo visto no lstat (ino/dev/tamanho);
 * se alguém trocou por um link entre as duas chamadas, recusa.
 */
export function readSameFile(abs, lst, maxBytes, rel = abs) {
  const fd = fs.openSync(abs, 'r');
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.ino !== lst.ino || st.dev !== lst.dev || st.size !== lst.size) {
      throw new PackageError(`o arquivo mudou durante a leitura: ${rel}`);
    }
    if (st.size > maxBytes) throw new PackageError(`arquivo grande demais: ${rel}`);
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < buf.length) {
      const n = fs.readSync(fd, buf, off, buf.length - off, off);
      if (n === 0) break;
      off += n;
    }
    if (off !== buf.length) throw new PackageError(`o arquivo mudou durante a leitura: ${rel}`);
    return buf;
  } finally {
    fs.closeSync(fd);
  }
}

/** Lê uma pasta descompactada (modo desenvolvedor): sem links, mesmos limites do ZIP. */
export function readFolder(dir, { skipDot = true, limits = ZIP_LIMITS } = {}) {
  const root = fs.realpathSync(dir);
  const files = new Map();
  let total = 0;
  const walk = (abs, rel) => {
    for (const d of fs.readdirSync(abs, { withFileTypes: true })) {
      if (skipDot && d.name.startsWith('.')) continue;
      const childRel = rel ? `${rel}/${d.name}` : d.name;
      const childAbs = path.join(abs, d.name);
      const st = fs.lstatSync(childAbs);
      if (st.isSymbolicLink()) throw new PackageError(`a pasta tem um link (não aceito): ${childRel}`);
      if (st.isDirectory()) {
        if (!safeEntryName(`${childRel}/`)) throw new PackageError(`nome de pasta perigoso: ${childRel}`);
        walk(childAbs, childRel);
      } else if (st.isFile()) {
        if (!safeEntryName(childRel)) throw new PackageError(`nome de arquivo perigoso: ${childRel}`);
        if (st.size > limits.maxFileBytes) throw new PackageError(`arquivo grande demais: ${childRel}`);
        total += st.size;
        if (total > limits.maxTotalBytes) throw new PackageError('pasta grande demais');
        if (files.size >= limits.maxFiles) throw new PackageError('arquivos demais na pasta');
        files.set(childRel, readSameFile(childAbs, st, limits.maxFileBytes, childRel));
      } else {
        throw new PackageError(`tipo de arquivo não aceito: ${childRel}`);
      }
    }
  };
  walk(root, '');
  return { root, files };
}

export class ExtensionLibrary {
  constructor(dir) {
    this.dir = dir; // userData/extensions
  }

  versionDir(id, version) {
    if (!isExtensionId(id) || !isChromeVersion(version)) throw new PackageError('extensão inválida');
    return path.join(this.dir, id, version);
  }

  metaFile(id, version) {
    return `${this.versionDir(id, version)}.json`;
  }

  /** Chave pública fixa por pasta local (para o ID não mudar entre reinstalações da mesma pasta). */
  localKeyFor(folder) {
    const file = path.join(this.dir, 'local-keys.json');
    let map = {};
    try {
      map = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {}
    if (!map || typeof map !== 'object' || Array.isArray(map)) map = {};
    const key = folder.toLowerCase();
    if (typeof map[key] === 'string') {
      try {
        const der = Buffer.from(map[key], 'base64');
        crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
        return der;
      } catch {}
    }
    const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const der = publicKey.export({ format: 'der', type: 'spki' });
    map[key] = der.toString('base64');
    fs.mkdirSync(this.dir, { recursive: true });
    writeFileAtomic(file, JSON.stringify(map, null, 2));
    return der;
  }

  pendingFromFolder(folder) {
    const { root, files } = readFolder(folder);
    const manifest = parseManifest(files);
    const publicKey = keyFromManifest(manifest) ?? this.localKeyFor(root);
    const pending = buildPending({ files, publicKey, source: 'folder', storeSigned: false });
    pending.sourcePath = root; // guardado no config pelo main: atualização automática desta pasta
    return pending;
  }

  /** extId → pasta, pelas chaves locais geradas por pasta (migração de instalações antigas). */
  foldersByLocalKey() {
    const out = new Map();
    let map = {};
    try {
      map = JSON.parse(fs.readFileSync(path.join(this.dir, 'local-keys.json'), 'utf8'));
    } catch {
      return out;
    }
    if (!map || typeof map !== 'object' || Array.isArray(map)) return out;
    for (const [folder, b64] of Object.entries(map)) {
      try {
        if (typeof b64 === 'string' && path.isAbsolute(folder)) out.set(idFromPublicKey(Buffer.from(b64, 'base64')), folder);
      } catch {}
    }
    return out;
  }

  /** Grava a versão de forma atômica (pasta temporária + rename) e o relatório ao lado. */
  install(pending) {
    const { id, version } = pending;
    const final = this.versionDir(id, version);
    const parent = path.dirname(final);
    fs.mkdirSync(parent, { recursive: true });
    const tmp = path.join(parent, `.novo-${crypto.randomBytes(6).toString('hex')}`);
    try {
      for (const [name, data] of pending.files) {
        const safe = safeEntryName(name);
        if (!safe || safe !== name) throw new PackageError(`nome perigoso: ${name}`);
        const abs = path.join(tmp, ...name.split('/'));
        if (!abs.startsWith(tmp + path.sep)) throw new PackageError(`caminho fora da pasta: ${name}`);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, data, { flag: 'wx' });
      }
      let old = null;
      if (fs.existsSync(final)) {
        old = path.join(parent, `.velho-${crypto.randomBytes(6).toString('hex')}`);
        fs.renameSync(final, old);
      }
      fs.renameSync(tmp, final);
      if (old) fs.rmSync(old, { recursive: true, force: true });
    } catch (err) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw err;
    }
    const meta = {
      id,
      version,
      source: pending.source,
      storeSigned: pending.storeSigned,
      compat: pending.compat,
      treeHash: treeHash(pending.files),
      installedAt: Date.now(),
      report: pending.report,
    };
    writeFileAtomic(this.metaFile(id, version), JSON.stringify(meta, null, 2));
    return meta;
  }

  readMeta(id, version) {
    try {
      const meta = JSON.parse(fs.readFileSync(this.metaFile(id, version), 'utf8'));
      return meta?.id === id && meta?.version === version ? meta : null;
    } catch {
      return null;
    }
  }

  /** Confere se os arquivos no disco ainda são os instalados (alteração = não carrega). */
  verify(id, version) {
    const meta = this.readMeta(id, version);
    if (!meta) return false;
    const dir = this.versionDir(id, version);
    try {
      const { files } = readFolder(dir, { skipDot: false });
      return treeHash(files) === meta.treeHash;
    } catch {
      return false;
    }
  }

  /**
   * S33: instalações anteriores à proteção das páginas de login do Google ganham a cópia protegida do manifest.
   * O chamador já conferiu `verify` (arquivos íntegros); o `treeHash` passa a ser o da cópia nova.
   * Devolve o `treeHash` novo, ou null se nada mudou.
   */
  ensureProtected(id, version) {
    const meta = this.readMeta(id, version);
    if (!meta) return null;
    const dir = this.versionDir(id, version);
    const file = path.join(dir, 'manifest.json');
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      return null;
    }
    const safe = protectManifest(manifest);
    if (JSON.stringify(safe) === JSON.stringify(manifest)) return null;
    writeFileAtomic(file, JSON.stringify(safe, null, 2));
    meta.treeHash = treeHash(readFolder(dir, { skipDot: false }).files);
    writeFileAtomic(this.metaFile(id, version), JSON.stringify(meta, null, 2));
    return meta.treeHash;
  }

  /** Apaga todas as versões de uma extensão. Devolve false se algo ficou (arquivo em uso). */
  remove(id) {
    if (!isExtensionId(id)) return false;
    try {
      fs.rmSync(path.join(this.dir, id), { recursive: true, force: true, maxRetries: 3 });
      return true;
    } catch {
      return false;
    }
  }

  /** Apaga pastas de extensões que não estão no config (restos de remoções que falharam). */
  purge(keepIds) {
    let names = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (isExtensionId(n) && !keepIds.has(n)) this.remove(n);
    }
  }

  /** Apaga versões antigas, deixando só `version`. */
  prune(id, version) {
    const dir = path.join(this.dir, id);
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (n === version || n === `${version}.json`) continue;
      try {
        fs.rmSync(path.join(dir, n), { recursive: true, force: true });
      } catch {}
    }
  }
}
