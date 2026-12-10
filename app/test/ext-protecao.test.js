// S33: extensões de terceiros nunca atuam nas páginas de login/conta do Google (src/main/extensions/protect.js).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PROTECTED_EXCLUDES,
  PROTECTION_NOTE,
  isProtectedUrl,
  patternCoversProtected,
  protectManifest,
  shouldCancelRequest,
} from '../src/main/extensions/protect.js';
import { analyzeManifest } from '../src/main/extensions/manifest.js';
import { ExtensionLibrary, pendingFromCrx, treeHash } from '../src/main/extensions/package.js';
import { makeCrx } from './helpers/make-crx.js';

const base = { manifest_version: 3, name: 'X', version: '1.0.0' };
const cs = (matches, extra = {}) => ({ matches, js: ['cs.js'], ...extra });

describe('reescrita do manifest (cópia instalada)', () => {
  it('todo content script ganha exclude_matches dos hosts protegidos; o resto fica igual', () => {
    const m = { ...base, content_scripts: [cs(['<all_urls>']), cs(['*://*.google.com/*'], { exclude_matches: ['*://x.test/*'], all_frames: true })] };
    const out = protectManifest(m);
    expect(out.content_scripts[0].exclude_matches).toEqual(PROTECTED_EXCLUDES);
    expect(out.content_scripts[1].exclude_matches).toEqual(['*://x.test/*', ...PROTECTED_EXCLUDES]);
    expect(out.content_scripts[1].all_frames).toBe(true);
    expect(out.content_scripts[0].matches).toEqual(['<all_urls>']);
    expect(PROTECTED_EXCLUDES).toContain('*://accounts.google.com/*');
    expect(m.content_scripts[0].exclude_matches).toBeUndefined(); // não muta o original
    expect(protectManifest(out)).toEqual(out); // idempotente
  });

  it('padrões que miram só hosts protegidos saem; content script sem matches sai', () => {
    const m = {
      ...base,
      permissions: ['storage', 'https://accounts.google.com/*'],
      host_permissions: ['https://jogo.test/*', '*://myaccount.google.com/*', 'https://*.google.com/*'],
      optional_host_permissions: ['https://oauth2.googleapis.com/*'],
      content_scripts: [cs(['https://accounts.google.com/*']), cs(['https://jogo.test/*', 'https://accounts.youtube.com/*'])],
    };
    const out = protectManifest(m);
    expect(out.permissions).toEqual(['storage']);
    expect(out.host_permissions).toEqual(['https://jogo.test/*', 'https://*.google.com/*']); // google.com inteiro não é bloqueado
    expect(out.optional_host_permissions).toEqual([]);
    expect(out.content_scripts).toHaveLength(1);
    expect(out.content_scripts[0].matches).toEqual(['https://jogo.test/*']);
  });

  it('quem alcança host protegido: amplos, *.google.com, exatos; jogos não', () => {
    for (const p of ['<all_urls>', '*://*/*', 'https://*/*', '*://*.google.com/*', 'https://accounts.google.com:443/*', 'https://*.youtube.com/*', 'lixo'])
      expect(patternCoversProtected(p), p).toBe(true);
    for (const p of ['https://jogo.test/*', 'https://mail.google.com/*', 'file:///*', 'https://*.notgoogle.com/*'])
      expect(patternCoversProtected(p), p).toBe(false);
  });

  it('pacote instalado já sai protegido; treeHash confere; instalação antiga é migrada', () => {
    const files = { 'manifest.json': JSON.stringify({ ...base, content_scripts: [cs(['<all_urls>'])] }), 'cs.js': '1;' };
    const pending = pendingFromCrx(makeCrx({ files }).crx);
    const lib = new ExtensionLibrary(fs.mkdtempSync(path.join(os.tmpdir(), 'idlex-prot-')));
    lib.install(pending);
    const dir = lib.versionDir(pending.id, '1.0.0');
    const read = () => JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    expect(read().content_scripts[0].exclude_matches).toEqual(PROTECTED_EXCLUDES);
    expect(lib.verify(pending.id, '1.0.0')).toBe(true);
    expect(lib.ensureProtected(pending.id, '1.0.0')).toBeNull(); // nada a fazer

    // simula cópia de uma versão anterior à proteção (manifest e treeHash antigos)
    const old = { ...read(), content_scripts: [cs(['<all_urls>'])] };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(old, null, 2));
    const meta = lib.readMeta(pending.id, '1.0.0');
    meta.treeHash = treeHash(new Map([['manifest.json', fs.readFileSync(path.join(dir, 'manifest.json'))], ...[...pending.files].filter(([n]) => n !== 'manifest.json')]));
    fs.writeFileSync(lib.metaFile(pending.id, '1.0.0'), JSON.stringify(meta));
    expect(lib.verify(pending.id, '1.0.0')).toBe(true);
    expect(lib.ensureProtected(pending.id, '1.0.0')).toMatch(/^[0-9a-f]{64}$/);
    expect(read().content_scripts[0].exclude_matches).toEqual(PROTECTED_EXCLUDES);
    expect(lib.verify(pending.id, '1.0.0')).toBe(true);
  });
});

describe('relatório', () => {
  it('avisa da proteção quando a extensão alcança o Google; com scripting, mostra o limite', () => {
    const r = analyzeManifest({ ...base, host_permissions: ['<all_urls>'], permissions: ['scripting'] });
    expect(r.warnings).toContain(PROTECTION_NOTE);
    expect(r.warnings.some((w) => w.startsWith('Limite: com "scripting"'))).toBe(true);
    const jogo = analyzeManifest({ ...base, content_scripts: [cs(['https://jogo.test/*'])] });
    expect(jogo.warnings).not.toContain(PROTECTION_NOTE);
  });
});

describe('filtro de requisições (onBeforeRequest)', () => {
  const ext = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
  const wc = (url) => ({ getURL: () => url });
  it('extensão → host protegido: cancela (service worker, página, iframe)', () => {
    expect(shouldCancelRequest({ url: 'https://accounts.google.com/x', initiatorOrigin: ext })).toBe(true);
    expect(shouldCancelRequest({ url: 'wss://accounts.google.com/x', initiatorOrigin: ext })).toBe(true);
    expect(shouldCancelRequest({ url: 'https://oauth2.googleapis.com/token', webContents: wc(`${ext}/popup.html`) })).toBe(true);
    expect(shouldCancelRequest({ url: 'https://myaccount.google.com/', frame: { url: `${ext}/f.html` }, webContents: wc('https://jogo.test/') })).toBe(true);
  });
  it('página da conta → host protegido: passa (login continua funcionando); extensão → outros hosts: passa', () => {
    expect(shouldCancelRequest({ url: 'https://accounts.google.com/x', initiatorOrigin: 'https://jogo.test', webContents: wc('https://jogo.test/') })).toBe(false);
    expect(shouldCancelRequest({ url: 'https://accounts.google.com/x' })).toBe(false); // navegação iniciada pelo navegador
    expect(shouldCancelRequest({ url: 'https://www.google.com/', initiatorOrigin: ext })).toBe(false);
    expect(shouldCancelRequest({ url: 'https://jogo.test/api', initiatorOrigin: ext })).toBe(false);
    expect(isProtectedUrl('https://accounts.google.com.evil.test/')).toBe(false);
  });
  it('blockedHosts do usuário continuam cancelando qualquer origem', () => {
    expect(shouldCancelRequest({ url: 'https://a.telemetria.test/x', initiatorOrigin: 'https://jogo.test' }, ['telemetria.test'])).toBe(true);
    expect(shouldCancelRequest({ url: 'https://outra.test/x' }, ['telemetria.test'])).toBe(false);
  });
});
