// Extensões (fase 3): CRX3, ZIP endurecido, manifest/permissões, biblioteca no disco, download, config e IPC.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { CrxError, idFromPublicKey, isExtensionId, parseCrx3, protoFields } from '../src/main/extensions/crx.js';
import { readZip, safeEntryName, writeZip, ZipError } from '../src/main/extensions/zip.js';
import { analyzeManifest, hostsInCode, isBroadHostPattern, ManifestError } from '../src/main/extensions/manifest.js';
import {
  COMPAT_SHIM,
  COMPAT_WORKER,
  ExtensionLibrary,
  PackageError,
  compatShimSource,
  pendingFromCrx,
  readFolder,
} from '../src/main/extensions/package.js';
import { DOWNLOAD_HOSTS, downloadCrx, isAllowedRedirect, parseStoreInput, sessionFetcher, storeDownloadUrl } from '../src/main/extensions/download.js';
import { sanitizeConfig, sanitizeExtension, sanitizeHostList } from '../src/main/config.js';
import { CHANNELS, validate } from '../src/main/ipc.js';
import { blockedHostPatterns, isExtensionPageNavigationAllowed, webPrefsForExtensionPage } from '../src/main/security.js';
import { field, makeCrx, newKey, spki } from './helpers/make-crx.js';

const ACC = '123e4567-e89b-42d3-a456-426614174000';
const ACC2 = '223e4567-e89b-42d3-a456-426614174000';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'multideck-ext-unit-'));
const MANIFEST = { manifest_version: 3, name: 'Teste', version: '1.2.3', content_scripts: [{ matches: ['https://jogo.test/*'], js: ['cs.js'] }] };
const files = (m = MANIFEST, extra = {}) => ({ 'manifest.json': JSON.stringify(m), 'cs.js': '1;', ...extra });

describe('CRX3', () => {
  it('ID = sha256 da chave pública → 32 letras a–p', () => {
    const { publicKey } = newKey();
    const der = spki(publicKey);
    const id = idFromPublicKey(der);
    expect(isExtensionId(id)).toBe(true);
    const hex = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
    expect(id).toBe([...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join(''));
  });

  it('aceita pacote assinado pelo desenvolvedor (RSA) e confere o ID esperado', () => {
    const { crx, keys } = makeCrx({ files: files() });
    const id = idFromPublicKey(spki(keys[0].publicKey));
    const r = parseCrx3(crx, { expectedId: id });
    expect(r.id).toBe(id);
    expect(r.proofs[0]).toMatchObject({ alg: 'rsa', developer: true, valid: true });
    expect(() => parseCrx3(crx, { expectedId: 'a'.repeat(32) })).toThrow(/não da pedida/);
  });

  it('verifica também ECDSA e marca prova extra (ex.: da loja) separadamente', () => {
    const dev = { ...newKey(), alg: 'rsa' };
    const other = { ...newKey('ec'), alg: 'ecdsa' };
    const { crx } = makeCrx({ files: files(), keys: [dev, other] });
    const r = parseCrx3(crx);
    expect(r.proofs.map((p) => [p.alg, p.developer, p.valid])).toEqual([
      ['rsa', true, true],
      ['ecdsa', false, true],
    ]);
  });

  it('recusa conteúdo alterado depois da assinatura', () => {
    const { crx } = makeCrx({ files: files(), tamper: true });
    expect(() => parseCrx3(crx)).toThrow(/não confere/);
  });

  it('recusa assinatura de outra chave (ID não corresponde) e CRX2/lixo', () => {
    const other = newKey();
    const { crx } = makeCrx({ files: files(), crxIdOf: other.publicKey });
    expect(() => parseCrx3(crx)).toThrow(/nenhuma assinatura do desenvolvedor/);
    expect(() => parseCrx3(makeCrx({ files: files(), version: 2 }).crx)).toThrow(/só CRX3/);
    expect(() => parseCrx3(Buffer.from('PK\x03\x04qualquer coisa aqui'))).toThrow(CrxError);
    expect(() => parseCrx3(Buffer.alloc(4))).toThrow(CrxError);
  });

  it('protobuf: campo que passa do fim é recusado', () => {
    expect(() => protoFields(Buffer.from([0x0a, 0x10, 1, 2]))).toThrow(CrxError);
    expect(protoFields(field(1, Buffer.from('ab')))).toEqual([{ field: 1, wire: 2, value: Buffer.from('ab') }]);
  });
});

describe('ZIP endurecido', () => {
  it('lê entradas normais', () => {
    const out = readZip(writeZip([{ name: 'a/b.js', data: 'oi' }, { name: 'c.txt', data: 'x' }]));
    expect(out.map((e) => [e.name, e.data.toString()])).toEqual([['a/b.js', 'oi'], ['c.txt', 'x']]);
  });

  it.each([
    '../fora.js',
    'a/../../fora.js',
    '/abs.js',
    'C:/Windows/x.js',
    'a\\..\\b.js',
    'con.js',
    'pasta/NUL',
    'fim.',
    'fim ',
    'a//b.js',
    'x:stream',
    'nul\u0000.js',
  ])('recusa nome perigoso %j', (name) => {
    expect(safeEntryName(name)).toBeNull();
    expect(() => readZip(writeZip([{ name, data: '1' }]))).toThrow(ZipError);
  });

  it('recusa duplicados (sem diferenciar maiúsculas), criptografia, link simbólico, tamanho falso e CRC errado', () => {
    expect(() => readZip(writeZip([{ name: 'A.js', data: '1' }, { name: 'a.js', data: '2' }]))).toThrow(/repetido/);
    expect(() => readZip(writeZip([{ name: 'a.js', data: '1', flags: 1 }]))).toThrow(/criptografia/);
    expect(() => readZip(writeZip([{ name: 'l', data: '/etc/passwd', extAttr: (0o120777 << 16) >>> 0 }]))).toThrow(/link simbólico/);
    expect(() => readZip(writeZip([{ name: 'a.js', data: '1234', declaredSize: 2 }]))).toThrow(/tamanho/);
    expect(() => readZip(writeZip([{ name: 'a.js', data: '1', crc: 123 }]))).toThrow(/CRC/);
  });

  it('respeita os limites de quantidade e tamanho', () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ name: `f${i}.js`, data: '1' }));
    expect(() => readZip(writeZip(many), { maxFiles: 4, maxFileBytes: 100, maxTotalBytes: 100 })).toThrow(/demais/);
    expect(() => readZip(writeZip([{ name: 'g.js', data: 'x'.repeat(200) }]), { maxFiles: 10, maxFileBytes: 100, maxTotalBytes: 1000 })).toThrow(/grande/);
    expect(() => readZip(writeZip([{ name: 'a.js', data: 'x'.repeat(80) }, { name: 'b.js', data: 'x'.repeat(80) }]), { maxFiles: 10, maxFileBytes: 100, maxTotalBytes: 100 })).toThrow(/grande/);
  });
});

describe('manifest e permissões', () => {
  it('relatório básico: permissões, hosts, MAIN world, página única', () => {
    const r = analyzeManifest(
      {
        manifest_version: 3,
        name: 'Rotom de teste',
        short_name: 'Rotom',
        version: '1.5.10',
        permissions: ['storage', 'tabs'],
        host_permissions: ['https://pokeidle.io/*'],
        background: { service_worker: 'background.js' },
        action: { default_title: 'Abrir (Cockpit)' },
        content_scripts: [{ matches: ['https://pokeidle.io/*'], js: ['cs.js'], world: 'MAIN' }],
      },
      { files: ['manifest.json', 'background.js', 'cs.js', 'cockpit.html'], readText: (n) => (n === 'cs.js' ? 'fetch("https://api.exemplo.dev/x")' : '') },
    );
    expect(r.permissions).toEqual(['storage', 'tabs']);
    expect(r.hosts).toEqual(['https://pokeidle.io/*']);
    expect(r.mainWorld).toBe(true);
    expect(r.warnings.join(' ')).toMatch(/world: MAIN/);
    expect(r.danger).toEqual([]);
    expect(r.page).toBe('cockpit.html');
    expect(r.pageReason).toBe('single-page');
    expect(r.serviceWorker).toBe('background.js');
    expect(r.codeHosts).toEqual(['api.exemplo.dev']);
    expect(r.actionTitle).toBe('Abrir (Cockpit)');
  });

  it('popup tem prioridade sobre opções e página única', () => {
    const r = analyzeManifest({ manifest_version: 3, name: 'x', version: '1', action: { default_popup: 'p.html' }, options_page: 'o.html' }, { files: ['p.html', 'o.html'] });
    expect([r.page, r.pageReason]).toEqual(['p.html', 'popup']);
    const r2 = analyzeManifest({ manifest_version: 3, name: 'x', version: '1', options_ui: { page: 'o.html' } }, { files: ['p.html', 'o.html'] });
    expect([r2.page, r2.pageReason]).toEqual(['o.html', 'options']);
    const r3 = analyzeManifest({ manifest_version: 3, name: 'x', version: '1' }, { files: ['a.html', 'b.html'] });
    expect(r3.page).toBeNull();
    expect(r3.pages).toEqual(['a.html', 'b.html']);
  });

  it.each(['<all_urls>', '*://*/*', 'https://*/*', 'http://*/', 'file:///*', '*://*.com/*'])('host amplo %s exige confirmação dupla', (h) => {
    expect(isBroadHostPattern(h)).toBe(true);
    const r = analyzeManifest({ manifest_version: 3, name: 'x', version: '1', host_permissions: [h] });
    expect(r.danger.length).toBe(1);
  });

  it('host específico não é amplo', () => {
    expect(isBroadHostPattern('https://pokeidle.io/*')).toBe(false);
    expect(isBroadHostPattern('https://*.pokeidle.io/*')).toBe(false);
  });

  it.each(['debugger', 'cookies', 'webRequest', 'proxy', 'nativeMessaging', 'management'])('permissão %s exige confirmação dupla', (p) => {
    expect(analyzeManifest({ manifest_version: 3, name: 'x', version: '1', permissions: [p] }).danger).toEqual([`permissão "${p}"`]);
    expect(analyzeManifest({ manifest_version: 3, name: 'x', version: '1', optional_permissions: [p] }).danger.length).toBe(1);
  });

  it('localiza __MSG_x__ e limpa caracteres de controle/bidi', () => {
    const r = analyzeManifest(
      { manifest_version: 3, name: '__MSG_nome__', version: '1', default_locale: 'en' },
      { readText: (n) => (n === '_locales/en/messages.json' ? JSON.stringify({ Nome: { message: 'Nome\u202e real' } }) : null) },
    );
    expect(r.name).toBe('Nome real');
  });

  it('recusa manifest inválido', () => {
    expect(() => analyzeManifest(null)).toThrow(ManifestError);
    expect(() => analyzeManifest({ manifest_version: 1, name: 'x', version: '1' })).toThrow(/Manifest V3/);
    expect(() => analyzeManifest({ manifest_version: 3, name: 'x', version: '1.a' })).toThrow(/versão/);
    expect(() => analyzeManifest({ manifest_version: 3, name: 'x', version: '1', background: { service_worker: '../x.js' } })).toThrow(/service_worker/);
  });

  it('hostsInCode ignora referências de padrão', () => {
    expect(hostsInCode(['"http://www.w3.org/2000/svg" https://api.a.dev/x https://b.io'])).toEqual(['api.a.dev', 'b.io']);
  });
});

describe('biblioteca no disco (instalação atômica, compatibilidade, integridade)', () => {
  const SW_MANIFEST = { ...MANIFEST, background: { service_worker: 'bg.js' }, update_url: 'https://clients2.google.com/service/update2/crx' };

  it('instala com a chave do desenvolvedor no manifest, sem _metadata/update_url, com a camada de compatibilidade', () => {
    const { crx, keys } = makeCrx({ files: files(SW_MANIFEST, { 'bg.js': 'chrome.windows.getAll();', '_metadata/verified_contents.json': '[]' }) });
    const pending = pendingFromCrx(crx);
    expect(pending.storeSigned).toBe(false);
    expect(pending.report.warnings[0]).toMatch(/assinatura da Chrome Web Store/);
    const lib = new ExtensionLibrary(tmp());
    const meta = lib.install(pending);
    const dir = lib.versionDir(pending.id, '1.2.3');
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    expect(m.key).toBe(spki(keys[0].publicKey).toString('base64'));
    expect(idFromPublicKey(Buffer.from(m.key, 'base64'))).toBe(pending.id);
    expect(m.update_url).toBeUndefined();
    expect(m.background.service_worker).toBe(COMPAT_WORKER);
    expect(fs.readFileSync(path.join(dir, COMPAT_WORKER), 'utf8')).toMatch(/importScripts\("\/multideck_compat_shim\.js", "\/bg\.js"\)/);
    expect(fs.readFileSync(path.join(dir, 'bg.js'), 'utf8')).toBe('chrome.windows.getAll();'); // arquivo do autor intacto
    expect(fs.existsSync(path.join(dir, '_metadata'))).toBe(false);
    expect(meta.compat).toBe(true);
    expect(lib.verify(pending.id, '1.2.3')).toBe(true);
    fs.appendFileSync(path.join(dir, 'cs.js'), 'alterado();');
    expect(lib.verify(pending.id, '1.2.3')).toBe(false);
  });

  it('service worker module: usa import (a compatibilidade vem antes do original)', () => {
    const m = { ...SW_MANIFEST, background: { service_worker: 'bg.js', type: 'module' } };
    const pending = pendingFromCrx(makeCrx({ files: files(m, { 'bg.js': 'export {};' }) }).crx);
    expect(pending.files.get(COMPAT_WORKER).toString()).toMatch(/import "\/multideck_compat_shim\.js";\nimport "\/bg\.js";/);
  });

  it('camada de compatibilidade só preenche o que falta', () => {
    const run = (chrome) => {
      new Function('globalThis', compatShimSource())({ chrome });
      return chrome;
    };
    const filled = run({ tabs: {} });
    expect(typeof filled.windows.getAll).toBe('function');
    expect(typeof filled.action.onClicked.addListener).toBe('function');
    expect(typeof filled.tabs.create).toBe('function');
    const own = { windows: { mine: 1 }, action: { mine: 2 } };
    expect(run(own)).toEqual({ windows: { mine: 1 }, action: { mine: 2 } });
    let got;
    filled.windows.getAll({}, (v) => (got = v));
    expect(got).toEqual([]);
  });

  it('recusa nomes reservados e service worker ausente', () => {
    expect(() => pendingFromCrx(makeCrx({ files: files(MANIFEST, { [COMPAT_SHIM]: 'x' }) }).crx)).toThrow(/reservados/);
    expect(() => pendingFromCrx(makeCrx({ files: files(SW_MANIFEST) }).crx)).toThrow(/service worker ausente/);
    expect(() => pendingFromCrx(makeCrx({ files: { 'a.js': '1' } }).crx)).toThrow(/manifest/);
  });

  it('pela loja exige a prova da Chrome Web Store', () => {
    const { crx } = makeCrx({ files: files() });
    expect(() => pendingFromCrx(crx, { requireStore: true })).toThrow(PackageError);
  });

  it('pasta local: ID estável por pasta, sem links', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(MANIFEST));
    fs.writeFileSync(path.join(dir, 'cs.js'), '1;');
    const lib = new ExtensionLibrary(tmp());
    const a = lib.pendingFromFolder(dir);
    const b = lib.pendingFromFolder(dir);
    expect(a.id).toBe(b.id);
    expect(a.source).toBe('folder');
    expect(readFolder(dir).files.size).toBe(2);
  });

  it('remove e purge apagam só pastas de extensões', () => {
    const lib = new ExtensionLibrary(tmp());
    const p = pendingFromCrx(makeCrx({ files: files() }).crx);
    lib.install(p);
    fs.writeFileSync(path.join(lib.dir, 'local-keys.json'), '{}');
    lib.purge(new Set());
    expect(fs.existsSync(path.join(lib.dir, p.id))).toBe(false);
    expect(fs.existsSync(path.join(lib.dir, 'local-keys.json'))).toBe(true);
  });
});

describe('download da loja (S26)', () => {
  const ID = 'olccbpdjdkbfgondiiaicmlifhbcggmk';

  it('aceita ID e links da loja; recusa o resto', () => {
    expect(parseStoreInput(ID)).toBe(ID);
    expect(parseStoreInput(` https://chromewebstore.google.com/detail/rotom-sniper/${ID} `)).toBe(ID);
    expect(parseStoreInput(`https://chrome.google.com/webstore/detail/x/${ID}?hl=pt`)).toBe(ID);
    expect(parseStoreInput(`https://exemplo.com/detail/${ID}`)).toBeNull();
    expect(parseStoreInput(`http://chromewebstore.google.com/detail/x/${ID}`)).toBeNull();
    expect(parseStoreInput('ABC')).toBeNull();
  });

  it('URL fixa em clients2.google.com e redirecionamentos só para hosts do Google', () => {
    expect(new URL(storeDownloadUrl(ID, '140.0.1.2')).hostname).toBe(DOWNLOAD_HOSTS.start);
    expect(isAllowedRedirect('https://clients2.googleusercontent.com/crx/blobs/x')).toBe(true);
    expect(isAllowedRedirect('https://r1---sn.gvt1.com/edgedl/x.crx')).toBe(true);
    expect(isAllowedRedirect('https://evilgoogle.com/x')).toBe(false);
    expect(isAllowedRedirect('http://clients2.googleusercontent.com/x')).toBe(false);
    expect(isAllowedRedirect('https://u:p@gvt1.com/x')).toBe(false);
    expect(isAllowedRedirect('https://gvt1.com:8443/x')).toBe(false);
  });

  const res = (status, { location, body = Buffer.alloc(0), length } = {}) => ({
    status,
    ok: status >= 200 && status < 300,
    headers: new Map(Object.entries({ ...(location ? { location } : {}), ...(length ? { 'content-length': String(length) } : {}) })),
    arrayBuffer: async () => body,
  });

  it('segue redirecionamento permitido, sem credenciais', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push([new URL(url).hostname, init.credentials, init.redirect]);
      return calls.length === 1 ? res(302, { location: 'https://clients2.googleusercontent.com/crx/x.crx' }) : res(200, { body: Buffer.from('CRX') });
    };
    const buf = await downloadCrx(ID, { fetchImpl, chromeVersion: '140.0.0.0' });
    expect(buf.toString()).toBe('CRX');
    expect(calls).toEqual([
      ['clients2.google.com', 'omit', 'manual'],
      ['clients2.googleusercontent.com', 'omit', 'manual'],
    ]);
  });

  it('sessionFetcher: net.request sem cookies, sem seguir redirecionamento (S4)', async () => {
    let opts;
    const handlers = {};
    const fakeNet = {
      request: (o) => {
        opts = o;
        return { on: (ev, fn) => (handlers[ev] = fn), end: () => handlers.redirect(302, 'GET', 'https://x.gvt1.com/a.crx'), abort: () => {} };
      },
    };
    const r = await sessionFetcher(fakeNet, { fake: true })('https://clients2.google.com/x', {});
    expect(opts).toMatchObject({ credentials: 'omit', useSessionCookies: false, redirect: 'manual', session: { fake: true } });
    expect([r.status, r.headers.get('location')]).toEqual([302, 'https://x.gvt1.com/a.crx']);
  });

  it('recusa redirecionamento para fora, pacote grande e tempo esgotado', async () => {
    await expect(downloadCrx(ID, { fetchImpl: async () => res(302, { location: 'https://exemplo.com/x.crx' }) })).rejects.toThrow(/recusado/);
    await expect(downloadCrx(ID, { fetchImpl: async () => res(200, { length: 31 * 1024 * 1024 }) })).rejects.toThrow(/grande/);
    await expect(
      downloadCrx(ID, { fetchImpl: async () => res(200, { body: Buffer.alloc(50) }), limits: { timeoutMs: 1000, maxBytes: 10, maxRedirects: 5 } }),
    ).rejects.toThrow(/grande/);
    const hang = (_u, init) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(new Error('abort'))));
    await expect(downloadCrx(ID, { fetchImpl: hang, limits: { timeoutMs: 20, maxBytes: 10, maxRedirects: 5 } })).rejects.toThrow(/60 s/);
    await expect(downloadCrx(ID, { fetchImpl: async () => res(204) })).rejects.toThrow(/não encontrada/);
  });
});

describe('config de extensões', () => {
  it('saneia: ID/versão válidos, contas existentes, hosts válidos (máx. 32), página segura', () => {
    const cfg = sanitizeConfig({
      accounts: [{ id: ACC, url: 'https://a.test' }],
      extensions: [
        { id: 'a'.repeat(32), name: 'Ok', version: '1.0', enabledAccounts: [ACC, ACC2, ACC, 'x'], blockedHosts: ['API.X.dev', '*.y.com', '1.2.3.4', 'sem-ponto', 'https://z.com'], page: 'cockpit.html' },
        { id: 'a'.repeat(32), name: 'repetida', version: '1.0' },
        { id: 'z'.repeat(32), name: 'ID inválido', version: '1.0' },
        { id: 'b'.repeat(32), name: 'versão inválida', version: 'x' },
        { id: 'c'.repeat(32), name: 'página ruim', version: '2', page: '../../x.html' },
      ],
    });
    expect(cfg.extensions).toEqual([
      { id: 'a'.repeat(32), name: 'Ok', version: '1.0', enabledAccounts: [ACC], blockedHosts: ['api.x.dev'], page: 'cockpit.html', sourcePath: null, autoUpdate: false },
      { id: 'c'.repeat(32), name: 'página ruim', version: '2', enabledAccounts: [], blockedHosts: [], page: null, sourcePath: null, autoUpdate: false },
    ]);
    expect(sanitizeHostList(Array.from({ length: 40 }, (_, i) => `h${i}.test`))).toHaveLength(32);
  });

  it('config antigo (sem extensions) carrega com lista vazia', () => {
    expect(sanitizeConfig({ accounts: [{ id: ACC, url: 'https://a.test' }] }).extensions).toEqual([]);
  });

  it('nova extensão: desligada em todas as contas', () => {
    expect(sanitizeExtension({ id: 'd'.repeat(32), version: '1' }).enabledAccounts).toEqual([]);
  });
});

describe('IPC de extensões (S16)', () => {
  const EXT = 'a'.repeat(32);
  const TOKEN = 'f'.repeat(32);

  it('canais na allowlist', () => {
    for (const c of ['extensions:analyze', 'extensions:install', 'extensions:discard', 'extensions:setEnabled', 'extensions:update', 'extensions:remove', 'extensions:open']) {
      expect(CHANNELS).toContain(c);
    }
  });

  it('analyze: a UI nunca manda caminho de arquivo', () => {
    expect(validate('extensions:analyze', { source: 'file', input: 'C:/Windows/x.crx' })).toEqual({ source: 'file' });
    expect(validate('extensions:analyze', { source: 'store', input: ` ${EXT} ` })).toEqual({ source: 'store', input: EXT });
    expect(() => validate('extensions:analyze', { source: 'url', input: 'x' })).toThrow();
    expect(() => validate('extensions:analyze', { source: 'store', input: '' })).toThrow();
  });

  it('install: token hex, confirmação só com true literal, hosts saneados', () => {
    expect(validate('extensions:install', { token: TOKEN, confirmDanger: 'sim', blockedHosts: ['A.dev', 'x'] })).toEqual({ token: TOKEN, confirmDanger: false, blockedHosts: ['a.dev'], autoUpdate: false });
    expect(() => validate('extensions:install', { token: 'abc' })).toThrow();
    expect(() => validate('extensions:install', { token: TOKEN, blockedHosts: 'a.dev' })).toThrow();
    expect(() => validate('extensions:install', { token: TOKEN, blockedHosts: Array(65).fill('a.dev') })).toThrow();
  });

  it('setEnabled/open/remove/update validam IDs, conta e página', () => {
    expect(validate('extensions:setEnabled', { id: EXT, accountId: ACC, enabled: true, extra: 1 })).toEqual({ id: EXT, accountId: ACC, enabled: true });
    expect(() => validate('extensions:setEnabled', { id: EXT, accountId: 'x', enabled: true })).toThrow();
    expect(() => validate('extensions:setEnabled', { id: 'q'.repeat(32), accountId: ACC, enabled: true })).toThrow();
    expect(() => validate('extensions:setEnabled', { id: EXT, accountId: ACC, enabled: 1 })).toThrow();
    expect(validate('extensions:open', { id: EXT, accountId: ACC })).toEqual({ id: EXT, accountId: ACC });
    expect(validate('extensions:remove', { id: EXT })).toEqual({ id: EXT });
    expect(validate('extensions:update', { id: EXT, page: null, blockedHosts: ['b.io'] })).toEqual({ id: EXT, page: null, blockedHosts: ['b.io'] });
    expect(() => validate('extensions:update', { id: EXT, page: 'chrome-extension://x/a.html' })).toThrow();
    expect(() => validate('extensions:update', { id: EXT, page: '../a.html' })).toThrow();
  });
});

describe('janela da extensão e bloqueio de hosts (S27/S30)', () => {
  const EXT = 'a'.repeat(32);

  it('mesma partição da conta, sandbox e sem preload', () => {
    const p = webPrefsForExtensionPage(ACC);
    expect(p).toMatchObject({ partition: `persist:acct-${ACC}`, sandbox: true, contextIsolation: true, nodeIntegration: false });
    expect(p.preload).toBeUndefined();
  });

  it('navegação presa à extensão e ao site da conta', () => {
    const site = 'https://pokeidle.io/app';
    expect(isExtensionPageNavigationAllowed(`chrome-extension://${EXT}/cockpit.html`, EXT, site)).toBe(true);
    expect(isExtensionPageNavigationAllowed(`chrome-extension://${'b'.repeat(32)}/x.html`, EXT, site)).toBe(false);
    expect(isExtensionPageNavigationAllowed('https://pokeidle.io/market', EXT, site)).toBe(true);
    expect(isExtensionPageNavigationAllowed('https://www.pokeidle.io/', EXT, site)).toBe(true);
    expect(isExtensionPageNavigationAllowed('http://pokeidle.io/', EXT, site)).toBe(false);
    expect(isExtensionPageNavigationAllowed('https://pokeidle.io.evil.com/', EXT, site)).toBe(false);
    expect(isExtensionPageNavigationAllowed('file:///C:/', EXT, site)).toBe(false);
    expect(isExtensionPageNavigationAllowed('https://accounts.google.com/', EXT, site)).toBe(false);
  });

  it('padrões cobrem host e subdomínios', () => {
    expect(blockedHostPatterns(['api.x.dev'])).toEqual([
      '*://api.x.dev/*', '*://*.api.x.dev/*', 'ws://api.x.dev/*', 'ws://*.api.x.dev/*', 'wss://api.x.dev/*', 'wss://*.api.x.dev/*',
    ]);
  });
});
