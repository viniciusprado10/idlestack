// Correções da auditoria de segurança da rodada 8 (docs/PROGRESSO.md): um bloco por achado.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { checkFuseWire, checkPackageFuses, REQUIRED_FUSES } from '../scripts/fuses.js';
import { checkSources, loadSources } from '../scripts/check-security.js';
import { rejectedPackagedArgs } from '../src/main/build.js';
import { analyzeManifest, dangerConfirmDialog, isGooglePattern } from '../src/main/extensions/manifest.js';
import { AppUpdateChecker, DAY_MS, fetchLatestVersion, isNewerVersion, parseLatestRelease, releasesApiUrl, shouldCheckApp } from '../src/main/app-update.js';
import { RELEASES_URL } from '../src/main/links.js';
import { originInfo, originLabel } from '../src/shared/origin.js';
import { sanitizeConfig } from '../src/main/config.js';
import { validate } from '../src/main/ipc.js';

vi.mock('electron', () => ({ BrowserWindow: class {}, dialog: {}, net: {}, session: {} }));
const { SELECT_DEVICE_EVENTS, configureSession, denyByDefault, pinPopupTitle, popupTitle } = await import('../src/main/security.js');
const { ExtensionManager } = await import('../src/main/extensions/manager.js');

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

describe('achado 1: fuses (S19)', () => {
  it('package.json tem todos os fuses exigidos; tirar um é recusado', () => {
    expect(checkPackageFuses(pkg)).toEqual([]);
    expect(pkg.build.electronFuses).toMatchObject({ enableCookieEncryption: true, enableEmbeddedAsarIntegrityValidation: true, grantFileProtocolExtraPrivileges: true });
    const { enableCookieEncryption, ...sem } = pkg.build.electronFuses;
    expect(checkPackageFuses({ build: { electronFuses: sem } }).join()).toMatch(/enableCookieEncryption precisa ser true/);
    expect(checkPackageFuses({ build: { electronFuses: { ...pkg.build.electronFuses, grantFileProtocolExtraPrivileges: false } } }).join()).toMatch(/grantFileProtocolExtraPrivileges/);
    expect(checkPackageFuses({})).toHaveLength(1);
  });

  it('fio de fuses do executável: confere cada um', () => {
    const options = { RunAsNode: 0, EnableCookieEncryption: 1, EnableNodeOptionsEnvironmentVariable: 2, EnableNodeCliInspectArguments: 3, EnableEmbeddedAsarIntegrityValidation: 4, OnlyLoadAppFromAsar: 5, GrantFileProtocolExtraPrivileges: 7 };
    const states = { DISABLE: 48, ENABLE: 49 };
    const good = { 0: 48, 1: 49, 2: 48, 3: 48, 4: 49, 5: 49, 6: 48, 7: 49, version: '1' };
    expect(checkFuseWire(good, options, states)).toEqual([]);
    // o 1.0.0: cookies sem cifra, integridade desligada, file:// com privilégios (necessário: a UI usa módulos ES em file://)
    const old = { ...good, 1: 48, 4: 48, 7: 49 };
    expect(checkFuseWire(old, options, states)).toHaveLength(2);
    expect(Object.keys(REQUIRED_FUSES)).toHaveLength(7);
  });
});

describe('achado 9: linha de comando do app empacotado', () => {
  it('só --hidden e --updated (do instalador NSIS)', () => {
    expect(rejectedPackagedArgs(['C:\\IdleStack\\IdleStack.exe'])).toEqual([]);
    expect(rejectedPackagedArgs(['IdleStack.exe', '--hidden'])).toEqual([]);
    expect(rejectedPackagedArgs(['IdleStack.exe', '--updated'])).toEqual([]);
    for (const bad of ['--user-data-dir=C:\\x', '--proxy-server=1.2.3.4:80', '-remote-debugging-port=9222', '/load-extension=C:\\x', '--hidden=1', '--HIDDEN', 'https://x.test', '--allow-file-access-from-files'])
      expect(rejectedPackagedArgs(['IdleStack.exe', '--hidden', bad])).toEqual([bad]);
    expect(rejectedPackagedArgs(null)).toEqual([]);
  });
});

describe('achado 3: perigo para Google e scripting', () => {
  const base = { manifest_version: 3, name: 'x', version: '1' };
  const danger = (m) => analyzeManifest({ ...base, ...m }).danger;

  it('host/matches que alcançam o Google ou hosts protegidos exigem confirmação dupla', () => {
    for (const p of ['https://*.google.com/*', 'https://mail.google.com/*', '*://google.com/*', 'https://accounts.google.com/*', 'https://oauth2.googleapis.com/*', 'https://*.youtube.com/*', 'https://www.google.com.br/*'])
      expect(isGooglePattern(p), p).toBe(true);
    for (const p of ['https://jogo.test/*', 'https://*.notgoogle.com/*', 'https://google.com.evil.io/*', '<all_urls>']) expect(isGooglePattern(p), p).toBe(false);
    expect(danger({ host_permissions: ['https://mail.google.com/*'] }).join()).toMatch(/sites do Google/);
    expect(danger({ content_scripts: [{ matches: ['https://*.google.com/*'], js: ['a.js'] }] }).join()).toMatch(/login da sua conta Google/);
    expect(danger({ host_permissions: ['https://jogo.test/*'], permissions: ['scripting'] })).toEqual([]);
  });

  it('scripting com host amplo ou Google vira perigo próprio', () => {
    expect(danger({ host_permissions: ['<all_urls>'], permissions: ['scripting'] }).join()).toMatch(/"scripting" com acesso amplo ou ao Google/);
    expect(danger({ host_permissions: ['https://*.google.com/*'], optional_permissions: ['scripting'] }).join()).toMatch(/"scripting"/);
  });
});

describe('achados 6 e 7: confirmação nativa e atualização automática por pasta', () => {
  it('caixa nativa: cancelar é o padrão; lista os perigos e a conta', () => {
    const box = dangerConfirmDialog({ action: 'enable', name: 'Ext', danger: ['permissão "cookies"'], account: 'Main' });
    expect(box).toMatchObject({ defaultId: 0, cancelId: 0, buttons: ['Cancelar', 'Ligar mesmo assim'] });
    expect(box.message).toBe('Ligar "Ext" na conta "Main"?');
    expect(box.detail).toContain('• permissão "cookies"');
  });

  function setup(manifest) {
    const ACC = '123e4567-e89b-42d3-a456-426614174000';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idlex-r8-'));
    const src = path.join(dir, 'src');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'manifest.json'), JSON.stringify(manifest));
    fs.writeFileSync(path.join(src, 'cs.js'), '1;');
    let config = { accounts: [{ id: ACC, name: 'Main', url: 'https://jogo.test/' }], extensions: [] };
    const asked = [];
    const answer = { ok: false };
    const mgr = new ExtensionManager({
      dir: path.join(dir, 'ext'),
      getConfig: () => config,
      updateConfig: (fn) => {
        const d = structuredClone(config);
        fn(d);
        config = d;
      },
      sessionFor: () => ({ extensions: { getAllExtensions: () => [] } }),
      isRunning: () => false,
      reloadAccount: () => {},
      getWin: () => null,
      askDanger: async (o) => {
        asked.push(o);
        return answer.ok;
      },
    });
    mgr.pick = async () => src;
    return { mgr, ACC, asked, answer, cfg: () => config };
  }

  it('pasta nova: atualização automática desligada salvo se o usuário pedir', async () => {
    const m = { manifest_version: 3, name: 'P', version: '1.0', content_scripts: [{ matches: ['https://jogo.test/*'], js: ['cs.js'] }] };
    const a = setup(m);
    const p1 = await a.mgr.analyze({ source: 'folder' });
    await a.mgr.install({ token: p1.token, blockedHosts: [] });
    expect(a.cfg().extensions[0]).toMatchObject({ autoUpdate: false });
    expect(a.cfg().extensions[0].sourcePath).toBeTruthy();
    const b = setup(m);
    const p2 = await b.mgr.analyze({ source: 'folder' });
    await b.mgr.install({ token: p2.token, blockedHosts: [], autoUpdate: true });
    expect(b.cfg().extensions[0].autoUpdate).toBe(true);
  });

  it('perigo: instalar e ligar numa conta pedem a caixa nativa; confirmDanger da UI não basta', async () => {
    const m = { manifest_version: 3, name: 'Perigo', version: '1.0', permissions: ['cookies'], content_scripts: [{ matches: ['https://jogo.test/*'], js: ['cs.js'] }] };
    const { mgr, ACC, asked, answer, cfg } = setup(m);
    const p = await mgr.analyze({ source: 'folder' });
    await expect(mgr.install({ token: p.token, confirmDanger: true, blockedHosts: [] })).rejects.toThrow(/não foram confirmados/);
    expect(asked[0]).toMatchObject({ action: 'install', name: 'Perigo' });
    answer.ok = true;
    const { id } = await mgr.install({ token: p.token, blockedHosts: [] });
    answer.ok = false;
    await expect(mgr.setEnabled({ id, accountId: ACC, enabled: true })).rejects.toThrow(/não ligada/);
    expect(asked.at(-1)).toMatchObject({ action: 'enable', account: 'Main' });
    expect(cfg().extensions[0].enabledAccounts).toEqual([]);
    answer.ok = true;
    await mgr.setEnabled({ id, accountId: ACC, enabled: true });
    expect(cfg().extensions[0].enabledAccounts).toEqual([ACC]);
    const n = asked.length;
    await mgr.setEnabled({ id, accountId: ACC, enabled: false }); // desligar não pergunta
    expect(asked.length).toBe(n);
  });

  it('IPC: autoUpdate só com true', () => {
    const T = 'a'.repeat(32);
    expect(validate('extensions:install', { token: T, blockedHosts: [], autoUpdate: 'sim' }).autoUpdate).toBe(false);
    expect(validate('extensions:install', { token: T, blockedHosts: [], autoUpdate: true }).autoUpdate).toBe(true);
  });
});

describe('achado 4: aviso de versão nova (S34)', () => {
  it('URL da API sai do REPO_URL; o botão abre a página fixa', () => {
    expect(releasesApiUrl()).toBe('https://api.github.com/repos/viniciusprado10/idlestack/releases/latest');
    expect(() => releasesApiUrl('https://evil.test/a/b')).toThrow();
    expect(RELEASES_URL).toBe('https://github.com/viniciusprado10/idlestack/releases/latest');
  });

  it('versões e resposta', () => {
    expect(isNewerVersion('1.0.2', '1.0.1')).toBe(true);
    expect(isNewerVersion('v1.10.0', '1.9.9')).toBe(true);
    expect(isNewerVersion('1.0.1', '1.0.1')).toBe(false);
    expect(isNewerVersion('2.0.0-beta', '1.0.0')).toBe(false);
    expect(parseLatestRelease({ tag_name: 'v1.2.3', html_url: 'https://evil.test' })).toBe('1.2.3');
    expect(parseLatestRelease({ tag_name: 'v9.0.0', prerelease: true })).toBeNull();
    expect(parseLatestRelease({ tag_name: '<script>' })).toBeNull();
  });

  it('agenda: ligada, fora da pausa, 1×/dia', () => {
    expect(shouldCheckApp({ enabled: true, paused: false, now: 10, lastCheck: null })).toBe(true);
    expect(shouldCheckApp({ enabled: false, paused: false, now: 10, lastCheck: null })).toBe(false);
    expect(shouldCheckApp({ enabled: true, paused: true, now: 10, lastCheck: null })).toBe(false);
    expect(shouldCheckApp({ enabled: true, paused: false, now: DAY_MS, lastCheck: 1 })).toBe(false);
    expect(shouldCheckApp({ enabled: true, paused: false, now: DAY_MS + 1, lastCheck: 1 })).toBe(true);
  });

  const body = (text) => {
    const chunks = [Buffer.from(text)];
    return { getReader: () => ({ read: async () => (chunks.length ? { done: false, value: chunks.shift() } : { done: true }) }) };
  };

  it('um GET sem cookies e sem seguir redirecionamento; limites de tamanho', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return { status: 200, body: body(JSON.stringify({ tag_name: 'v1.0.9' })) };
    };
    expect(await fetchLatestVersion({ fetchImpl })).toBe('1.0.9');
    expect(calls[0].url).toBe(releasesApiUrl());
    expect(calls[0].init).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'manual' });
    expect(calls[0].init.body).toBeUndefined();
    await expect(fetchLatestVersion({ fetchImpl: async () => ({ status: 302 }) })).rejects.toThrow(/302/);
    const big = async () => ({ status: 200, body: body('x'.repeat(300 * 1024)) });
    await expect(fetchLatestVersion({ fetchImpl: big })).rejects.toThrow(/grande/);
  });

  it('checker: grava a hora antes, avisa só se maior, nada na pausa nem desligado', async () => {
    let config = sanitizeConfig({});
    expect(config.appUpdates).toEqual({ check: true, lastCheck: null });
    let paused = false;
    let n = 0;
    const c = new AppUpdateChecker({
      fetchImpl: async () => {
        n++;
        return { status: 200, body: body('{"tag_name":"v1.2.0"}') };
      },
      getConfig: () => config,
      saveLastCheck: (at) => (config = { ...config, appUpdates: { ...config.appUpdates, lastCheck: at } }),
      isPaused: () => paused,
      currentVersion: '1.0.1',
      now: () => 1_000,
    });
    await c.tick();
    expect(c.info()).toEqual({ available: '1.2.0', current: '1.0.1' });
    expect(config.appUpdates.lastCheck).toBe(1_000);
    expect(c.tick()).toBeNull(); // mesmo dia
    config = { ...config, appUpdates: { check: true, lastCheck: null } };
    paused = true;
    expect(c.tick()).toBeNull();
    expect(n).toBe(1);
    config = { ...config, appUpdates: { check: false, lastCheck: null } };
    paused = false;
    expect(c.tick()).toBeNull();
    expect(c.info().available).toBeNull();
    expect(validate('settings:update', { appUpdates: { check: false } })).toEqual({ appUpdates: { check: false } });
    expect(validate('app:openRelease', {})).toBeNull();
    expect(() => validate('app:openRelease', { url: 'https://evil.test' })).toThrow();
  });

  it('"Verificar agora" (1.3.0): consulta na hora, mostra o aviso mesmo com a diária desligada, respeita pausa e intervalo', async () => {
    let config = { ...sanitizeConfig({}), appUpdates: { check: false, lastCheck: null } };
    let paused = false;
    let t = 50_000;
    let tag = 'v1.0.1';
    const c = new AppUpdateChecker({
      fetchImpl: async () => ({ status: 200, body: body(`{"tag_name":"${tag}"}`) }),
      getConfig: () => config,
      saveLastCheck: (at) => (config = { ...config, appUpdates: { ...config.appUpdates, lastCheck: at } }),
      isPaused: () => paused,
      currentVersion: '1.0.1',
      now: () => t,
    });
    expect(await c.checkNow()).toEqual({ available: null, current: '1.0.1' });
    await expect(c.checkNow()).rejects.toThrow(/aguarde 10 s/);
    t += 10_000;
    tag = 'v1.3.0';
    expect(await c.checkNow()).toEqual({ available: '1.3.0', current: '1.0.1' });
    expect(c.info().available).toBe('1.3.0'); // diária desligada, mas o usuário pediu
    expect(config.appUpdates.lastCheck).toBe(t);
    t += 10_000;
    paused = true;
    await expect(c.checkNow()).rejects.toThrow(/pausado/);
    expect(validate('app:checkUpdate', {})).toBeNull();
    expect(() => validate('app:checkUpdate', { url: 'x' })).toThrow();
  });

  it('check-security: api.github.com e sessionFetcher fora do lugar são recusados', () => {
    const real = loadSources();
    const add = (rel, text) => checkSources([...real.filter((f) => f.rel !== rel), { rel, text }]).join('\n');
    expect(add('main/outro.js', "const u = 'https://api.github.com/x';\n")).toMatch(/S34/);
    expect(add('main/outro.js', 'x = sessionFetcher(net, ses);\n')).toMatch(/S34/);
    const main = real.find((f) => f.rel === 'main/main.js').text.replace("const UPDATE_PARTITION = 'idlex-update';", "const UPDATE_PARTITION = 'persist:idlex-update';");
    expect(add('main/main.js', main)).toMatch(/UPDATE_PARTITION/);
  });
});

describe('achado 2: endereço confiável', () => {
  it('origem e texto', () => {
    expect(originInfo('https://jogo.test/a?b#c')).toEqual({ host: 'jogo.test', secure: true, scheme: 'https' });
    expect(originLabel(originInfo('http://jogo.test:8080/'))).toBe('⚠ jogo.test:8080 (sem https)');
    expect(originLabel(originInfo('https://xn--ggle-0nda.com/'))).toBe('🔒 xn--ggle-0nda.com'); // IDN aparece em punycode
    expect(originLabel(originInfo('https://gооgle.com/'))).toMatch(/xn--/); // "о" cirílico
    expect(originLabel(originInfo('about:blank'))).toBe('⚠ about');
    expect(originLabel(originInfo('lixo'))).toBe('');
    expect(popupTitle('https://accounts.google.com/x', 'Main')).toBe('🔒 accounts.google.com — Main');
  });

  it('popup: título do main, page-title-updated bloqueado, acompanha a navegação', () => {
    const child = new EventEmitter();
    child.webContents = new EventEmitter();
    child.isDestroyed = () => false;
    child.setTitle = vi.fn();
    pinPopupTitle(child, 'https://jogo.test/login', () => 'Conta 1');
    expect(child.setTitle).toHaveBeenLastCalledWith('🔒 jogo.test — Conta 1');
    const e = { preventDefault: vi.fn() };
    child.emit('page-title-updated', e, 'Google — Fazer login');
    expect(e.preventDefault).toHaveBeenCalled();
    child.webContents.emit('did-navigate', {}, 'http://falso.test/');
    expect(child.setTitle).toHaveBeenLastCalledWith('⚠ falso.test (sem https) — Conta 1');
    child.webContents.emit('did-navigate-in-page', {}, 'https://outro.test/', false); // iframe: não muda
    expect(child.setTitle).toHaveBeenLastCalledWith('⚠ falso.test (sem https) — Conta 1');
  });
});

describe('achados 8, 11 e 12: downloads, dispositivos e padrão negar-tudo', () => {
  it('download sempre cancelado e avisado; HID/serial/USB negados', () => {
    const ses = new EventEmitter();
    Object.assign(ses, { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {} });
    const blocked = [];
    configureSession(ses, { onDownloadBlocked: (name) => blocked.push(name) });
    const e = { preventDefault: vi.fn() };
    ses.emit('will-download', e, { getFilename: () => 'save\u202egpj.txt' });
    expect(e.preventDefault).toHaveBeenCalled();
    expect(blocked).toEqual(['savegpj.txt']); // sem caracteres de controle/direção
    expect(SELECT_DEVICE_EVENTS).toEqual(['select-hid-device', 'select-serial-port', 'select-usb-device']);
    for (const ev of SELECT_DEVICE_EVENTS) {
      const ee = { preventDefault: vi.fn() };
      const cb = vi.fn();
      ses.emit(ev, ee, {}, cb);
      expect(ee.preventDefault).toHaveBeenCalled();
      expect(cb).toHaveBeenCalledWith('');
    }
  });

  it('webContents não previsto: sem janelas, sem navegar para fora de http(s)/chrome-extension, sem bluetooth', () => {
    const wc = new EventEmitter();
    wc.setWindowOpenHandler = (fn) => (wc.handler = fn);
    denyByDefault(wc);
    expect(wc.handler({ url: 'https://x.test' })).toEqual({ action: 'deny' });
    for (const [url, blocked] of [['file:///C:/', true], ['javascript:1', true], ['https://x.test', false], ['chrome-extension://abc/p.html', false]]) {
      const e = { preventDefault: vi.fn() };
      wc.emit('will-navigate', e, url);
      expect(e.preventDefault.mock.calls.length > 0, url).toBe(blocked);
    }
    const e = { preventDefault: vi.fn() };
    const cb = vi.fn();
    wc.emit('select-bluetooth-device', e, [{ deviceId: 'x' }], cb);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(cb).toHaveBeenCalledWith('');
  });
});
