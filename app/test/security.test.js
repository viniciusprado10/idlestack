import { describe, it, expect, vi } from 'vitest';
import {
  accountPartition,
  configureSession,
  decideWindowOpen,
  isDownloadBlocked,
  isNavigationAllowed,
  isPermissionAllowed,
  isSameSite,
  webPrefsForAccount,
  webPrefsForUi,
} from '../src/main/security.js';

const ID = '123e4567-e89b-42d3-a456-426614174000';

describe('webPreferences (S12)', () => {
  for (const [nome, prefs] of [['ui', webPrefsForUi('p.cjs')], ['conta', webPrefsForAccount(ID)]]) {
    it(`${nome}: isolamento completo`, () => {
      expect(prefs).toMatchObject({
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webviewTag: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
      });
    });
  }
  it('conta: partição própria e sem preload (S6)', () => {
    const p = webPrefsForAccount(ID);
    expect(p.partition).toBe(`persist:acct-${ID}`);
    expect(p.preload).toBeUndefined();
    expect(accountPartition('a')).not.toBe(accountPartition('b'));
  });
});

describe('permissões (S13)', () => {
  it('nega câmera, microfone, geolocalização, notificações', () => {
    for (const p of ['media', 'geolocation', 'notifications', 'midi', 'hid', 'serial', 'usb', 'openExternal', 'clipboard-read']) {
      expect(isPermissionAllowed(p)).toBe(false);
    }
    expect(isPermissionAllowed('fullscreen')).toBe(true);
  });

  it('configureSession instala os handlers', () => {
    const ses = {
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      setDevicePermissionHandler: vi.fn(),
      on: vi.fn(),
    };
    configureSession(ses);
    const req = ses.setPermissionRequestHandler.mock.calls[0][0];
    const cb = vi.fn();
    req(null, 'media', cb);
    expect(cb).toHaveBeenCalledWith(false);
    expect(ses.setDevicePermissionHandler.mock.calls[0][0]()).toBe(false);
    const [evt, onDownload] = ses.on.mock.calls[0];
    expect(evt).toBe('will-download');
    const e = { preventDefault: vi.fn() };
    onDownload(e, { getFilename: () => 'premio.exe' });
    expect(e.preventDefault).toHaveBeenCalled();
  });
});

describe('navegação e popups (S14)', () => {
  it('só http(s)', () => {
    expect(isNavigationAllowed('https://a.test')).toBe(true);
    for (const u of ['file:///C:/', 'javascript:1', 'chrome://settings', 'devtools://x', 'about:config']) {
      expect(isNavigationAllowed(u)).toBe(false);
    }
  });
  it('popup só para o mesmo site ou login conhecido', () => {
    expect(decideWindowOpen('https://play.jogo.com/app', 'https://jogo.com/loja')).toBe('popup');
    expect(decideWindowOpen('https://jogo.com', 'https://accounts.google.com/o/oauth2')).toBe('popup');
    expect(decideWindowOpen('https://jogo.com', 'about:blank')).toBe('popup');
    expect(decideWindowOpen('https://jogo.com', 'https://propaganda.example')).toBe('deny');
    expect(decideWindowOpen('https://jogo.com', 'file:///C:/Windows')).toBe('deny');
    expect(decideWindowOpen('https://jogo.com', 'https://evilgoogle.com')).toBe('deny');
  });
});

describe('downloads (S15)', () => {
  it('bloqueia executáveis e scripts', () => {
    for (const f of ['a.exe', 'B.MSI', 'x.ps1', 'atalho.lnk', 'm.docm', 'x.js']) expect(isDownloadBlocked(f)).toBe(true);
    for (const f of ['save.json', 'print.png', 'dados.txt']) expect(isDownloadBlocked(f)).toBe(false);
  });
});

describe('isSameSite (otimização completa reabre a página atual só no mesmo site)', () => {
  it('mesmo host ou subdomínio, http(s)', () => {
    expect(isSameSite('https://pokeidle.io/app#/batalha', 'https://pokeidle.io/app')).toBe(true);
    expect(isSameSite('https://play.jogo.com/x', 'https://jogo.com/')).toBe(true);
    expect(isSameSite('http://127.0.0.1:5000/p', 'http://127.0.0.1:5000/')).toBe(true);
  });
  it('outro site, página de erro, about:blank → URL configurada', () => {
    expect(isSameSite('https://accounts.google.com/signin', 'https://pokeidle.io/app')).toBe(false);
    expect(isSameSite('https://pokeidle.io.evil.example/', 'https://pokeidle.io/app')).toBe(false);
    expect(isSameSite('chrome-error://chromewebdata/', 'https://pokeidle.io/app')).toBe(false);
    expect(isSameSite('about:blank', 'https://pokeidle.io/app')).toBe(false);
    expect(isSameSite('', 'https://pokeidle.io/app')).toBe(false);
    expect(isSameSite('file:///C:/x', 'https://pokeidle.io/app')).toBe(false);
  });
});

describe('recreateUrl (auditoria rodada 3, B6)', () => {
  const conf = 'https://pokeidle.io/app';
  it('mantém a página atual do mesmo host ou subdomínio', async () => {
    const { recreateUrl } = await import('../src/main/security.js');
    expect(recreateUrl('https://pokeidle.io/app#/batalha', conf)).toBe('https://pokeidle.io/app#/batalha');
    expect(recreateUrl('https://play.pokeidle.io/x', conf)).toBe('https://play.pokeidle.io/x');
  });
  it('volta para a configurada: domínio pai, outro site, credenciais, URL enorme, esquema estranho', async () => {
    const { recreateUrl } = await import('../src/main/security.js');
    expect(recreateUrl('https://github.io/', 'https://x.github.io/')).toBe('https://x.github.io/');
    expect(recreateUrl('https://accounts.google.com/', conf)).toBe(conf);
    expect(recreateUrl('https://u:p@pokeidle.io/app', conf)).toBe(conf);
    expect(recreateUrl('https://pokeidle.io/' + 'a'.repeat(3000), conf)).toBe(conf);
    expect(recreateUrl('javascript:alert(1)', conf)).toBe(conf);
    expect(recreateUrl('about:blank', conf)).toBe(conf);
  });
  it('descarta a query de retorno de login', async () => {
    const { recreateUrl } = await import('../src/main/security.js');
    expect(recreateUrl('https://pokeidle.io/app?code=abc&state=1#x', conf)).toBe('https://pokeidle.io/app#x');
  });
});

describe('login com Google (UA identificado só em accounts.google.com)', () => {
  it('o filtro cobre só o login do Google e o UA não leva Electron', async () => {
    const { GOOGLE_LOGIN_URLS, googleLoginUserAgent, useGoogleLoginUserAgent } = await import('../src/main/security.js');
    expect(GOOGLE_LOGIN_URLS).toEqual(['https://accounts.google.com/*']);
    const base = 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0.0.0 Electron/45.6.2 Safari/537.36';
    expect(googleLoginUserAgent(base)).toBe('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36 IdleStack/1.0');
    let filter, handler;
    const ses = { getUserAgent: () => base, webRequest: { onBeforeSendHeaders: (f, h) => { filter = f; handler = h; } } };
    useGoogleLoginUserAgent(ses);
    expect(filter.urls).toEqual(GOOGLE_LOGIN_URLS);
    let out;
    handler({ requestHeaders: { Accept: '*/*', 'User-Agent': base } }, (r) => { out = r; });
    expect(out.requestHeaders).toEqual({ Accept: '*/*', 'User-Agent': googleLoginUserAgent(base) });
  });
});
