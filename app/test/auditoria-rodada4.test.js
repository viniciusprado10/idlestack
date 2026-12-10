// Correções da auditoria da rodada 4 (docs/auditorias/rodada-4-extensoes.md): um teste por achado.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeManifest, isBroadHostPattern, ManifestError } from '../src/main/extensions/manifest.js';
import { downloadCrx } from '../src/main/extensions/download.js';
import { readSameFile } from '../src/main/extensions/package.js';
import {
  blockedHostPatterns,
  hardenAccountContents,
  hardenExtensionBackground,
  isExtensionBackgroundContents,
  stopDisallowedNavigations,
} from '../src/main/security.js';

vi.mock('electron', () => ({ BrowserWindow: class {}, dialog: {}, net: {}, session: {} }));
const { compareVersions } = await import('../src/main/extensions/manager.js');

const base = { manifest_version: 3, name: 'x', version: '1' };
const danger = (m) => analyzeManifest({ ...base, ...m }).danger;

describe('A1: a confirmação dupla não pode ser contornada', () => {
  it.each([
    '*://*:*/*',
    'https://*:443/*',
    'HTTPS://*:8080/x',
    '<ALL_URLS>',
    '*://*.xn--p1ai/*',
    '*://*.co.uk/*',
    '*://*.com.br/*',
    '*://*.gov.au/*',
    '*://*.123/*',
    'https://*/',
    'chrome://*/*',
    'qualquer coisa',
    '*://a*b.com/*',
    '*://*.*.com/*',
  ])('padrão amplo: %s', (p) => {
    expect(isBroadHostPattern(p)).toBe(true);
    expect(danger({ host_permissions: [p] }).length).toBe(1);
  });

  it('padrões específicos continuam aceitos', () => {
    for (const p of ['https://pokeidle.io/*', 'https://*.pokeidle.io/*', 'http://127.0.0.1/*', 'https://pokeidle.io:443/x']) {
      expect(isBroadHostPattern(p)).toBe(false);
    }
  });

  it('item longo demais é recusado (não ignorado)', () => {
    expect(() => analyzeManifest({ ...base, host_permissions: [`*://*/${'a'.repeat(600)}`] })).toThrow(ManifestError);
  });

  it('mais de 200 itens: recusa (cookies/<all_urls> depois de 200 itens inócuos)', () => {
    expect(() => analyzeManifest({ ...base, permissions: [...Array(200).fill('storage'), 'cookies'] })).toThrow(/itens demais/);
    expect(() => analyzeManifest({ ...base, host_permissions: [...Array(200).fill('https://a.io/*'), '<all_urls>'] })).toThrow(/itens demais/);
    expect(danger({ permissions: [...Array(199).fill('storage'), 'cookies'] })).toEqual(['permissão "cookies"']);
  });

  it('mais de 100 content scripts: recusa; mainWorld e perigo olham todos', () => {
    const cs = Array.from({ length: 100 }, () => ({ matches: ['https://a.io/*'], js: ['a.js'] }));
    expect(() => analyzeManifest({ ...base, content_scripts: [...cs, { matches: ['<all_urls>'], js: ['m.js'], world: 'MAIN' }] })).toThrow(/content scripts demais/);
    const r = analyzeManifest({ ...base, content_scripts: [...cs.slice(1), { matches: ['<all_urls>'], js: ['m.js'], world: 'MAIN' }] });
    expect(r.mainWorld).toBe(true);
    expect(r.danger.length).toBe(1);
  });

  it('formatos estranhos são recusados; world desconhecido conta como MAIN', () => {
    expect(() => analyzeManifest({ ...base, permissions: 'cookies' })).toThrow(ManifestError);
    expect(() => analyzeManifest({ ...base, permissions: [{ x: 1 }] })).toThrow(ManifestError);
    expect(() => analyzeManifest({ ...base, content_scripts: [null] })).toThrow(ManifestError);
    expect(() => analyzeManifest({ ...base, content_scripts: [{ matches: 'https://a.io/*' }] })).toThrow(ManifestError);
    expect(analyzeManifest({ ...base, content_scripts: [{ matches: ['https://a.io/*'], world: 'main' }] }).mainWorld).toBe(true);
  });

  it('permissões perigosas em permissions com host misturado (MV2 antigo) também contam', () => {
    expect(danger({ permissions: ['<all_urls>', 'debugger'] }).length).toBe(2);
  });
});

describe('M1: só MV3 e páginas de fundo travadas', () => {
  it('recusa MV2 e background.page/scripts', () => {
    expect(() => analyzeManifest({ ...base, manifest_version: 2 })).toThrow(/Manifest V3/);
    expect(() => analyzeManifest({ ...base, background: { page: 'bg.html' } })).toThrow(/página de fundo/);
    expect(() => analyzeManifest({ ...base, background: { scripts: ['a.js'] } })).toThrow(/página de fundo/);
  });

  function fakeWc(type, url) {
    const handlers = {};
    return {
      handlers,
      openHandler: null,
      getType: () => type,
      getURL: () => url,
      on: (ev, fn) => (handlers[ev] = fn),
      setWindowOpenHandler(fn) {
        this.openHandler = fn;
      },
      stop: vi.fn(),
    };
  }

  it('webContents de fundo: nega window.open e prende a navegação à própria extensão', () => {
    const wc = fakeWc('backgroundPage', `chrome-extension://${'a'.repeat(32)}/bg.html`);
    expect(isExtensionBackgroundContents(wc)).toBe(true);
    expect(isExtensionBackgroundContents(fakeWc('window', ''))).toBe(false);
    hardenExtensionBackground(wc);
    expect(wc.openHandler({ url: 'https://login-falso.example/' })).toEqual({ action: 'deny' });
    const nav = (url) => {
      const e = { preventDefault: vi.fn() };
      wc.handlers['will-navigate'](e, url);
      return e.preventDefault.mock.calls.length === 0;
    };
    expect(nav(`chrome-extension://${'a'.repeat(32)}/outra.html`)).toBe(true);
    expect(nav(`chrome-extension://${'b'.repeat(32)}/x.html`)).toBe(false);
    expect(nav('https://login-falso.example/')).toBe(false);
  });

  it('B3: navegação iniciada pelo navegador (tabs.update) para destino proibido é parada', async () => {
    const tick = () => new Promise((r) => setImmediate(r));
    const fakeDestroyed = (wc) => Object.assign(wc, { isDestroyed: () => false });
    const wc = fakeDestroyed(fakeWc('window', 'https://jogo.test/'));
    hardenAccountContents(wc);
    wc.handlers['did-start-navigation']({ url: 'file:///C:/Windows/win.ini', isMainFrame: true });
    await tick();
    expect(wc.stop).toHaveBeenCalledTimes(1);
    wc.handlers['did-start-navigation']({ url: 'https://jogo.test/outra', isMainFrame: true });
    wc.handlers['did-start-navigation']({ url: 'data:text/html,x', isMainFrame: false }); // subframe: regra do Chromium
    await tick();
    expect(wc.stop).toHaveBeenCalledTimes(1);
    const legacy = fakeDestroyed(fakeWc('window', ''));
    stopDisallowedNavigations(legacy, () => false);
    legacy.handlers['did-start-navigation']({}, 'data:x', false, true); // assinatura antiga (url, inPlace, isMainFrame)
    await tick();
    expect(legacy.stop).toHaveBeenCalledTimes(1);
  });
});

describe('B1: bloqueio também para WebSocket', () => {
  it('padrões ws:// e wss://', () => {
    const p = blockedHostPatterns(['api.hunt-medidas.workers.dev']);
    expect(p).toContain('wss://api.hunt-medidas.workers.dev/*');
    expect(p).toContain('ws://*.api.hunt-medidas.workers.dev/*');
  });
});

describe('B4: versão', () => {
  it('compara versões do Chrome numericamente', () => {
    expect(compareVersions('1.5.10', '1.5.9')).toBe(1);
    expect(compareVersions('1.0', '1.0.0.0')).toBe(0);
    expect(compareVersions('1.0.31', '2')).toBe(-1);
  });
});

describe('B6: o corte de tempo vale para a leitura do corpo', () => {
  it('corpo que nunca termina não pendura a análise', async () => {
    const fetchImpl = async () => ({
      status: 200,
      ok: true,
      headers: { get: () => null },
      body: { getReader: () => ({ read: () => new Promise(() => {}) }) },
    });
    await expect(downloadCrx('a'.repeat(32), { fetchImpl, limits: { timeoutMs: 30, maxBytes: 100, maxRedirects: 5 } })).rejects.toThrow(/60 s/);
  });
});

describe('B7: arquivo trocado entre lstat e leitura', () => {
  it('recusa se não é o mesmo arquivo', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multideck-b7-'));
    const a = path.join(dir, 'a.js');
    const b = path.join(dir, 'b.js');
    fs.writeFileSync(a, 'um');
    fs.writeFileSync(b, 'outro arquivo');
    expect(readSameFile(a, fs.lstatSync(a), 100).toString()).toBe('um');
    expect(() => readSameFile(a, fs.lstatSync(b), 100)).toThrow(/mudou/);
  });
});

const { makeCrx, newKey } = await import('./helpers/make-crx.js');
const { pendingFromCrx } = await import('../src/main/extensions/package.js');
const { ExtensionManager } = await import('../src/main/extensions/manager.js');

describe('B4/B8: atualização pelo gerenciador (Electron falso)', () => {
  const ACC = '123e4567-e89b-42d3-a456-426614174000';
  const manifest = (version) => JSON.stringify({ manifest_version: 3, name: 'Teste', version, content_scripts: [{ matches: ['https://jogo.test/*'], js: ['cs.js'] }] });

  function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multideck-b4-'));
    let config = { accounts: [{ id: ACC, url: 'https://jogo.test/' }], extensions: [] };
    const asked = [];
    const answer = { ok: false };
    const mgr = new ExtensionManager({
      dir,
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
      askDanger: async (opts) => {
        asked.push(opts);
        return answer.ok;
      },
    });
    const key = { ...newKey(), alg: 'rsa' };
    const crxFile = (version) => {
      const f = path.join(dir, `${version}-${Math.random()}.crx`);
      fs.writeFileSync(f, makeCrx({ files: { 'manifest.json': manifest(version), 'cs.js': '1;' }, keys: [key] }).crx);
      return f;
    };
    return { mgr, dir, crxFile, getConfig: () => config, asked, answer };
  }

  it('extensão que veio da loja não aceita atualização sem a prova da loja', async () => {
    const { mgr, crxFile } = setup();
    const p = pendingFromCrx(fs.readFileSync(crxFile('1.0')), { source: 'store' }); // simula instalação pela loja
    mgr.library.install(p);
    mgr.updateConfig((d) => d.extensions.push({ id: p.id, name: 'Teste', version: '1.0', enabledAccounts: [ACC], blockedHosts: [], page: null }));
    mgr.pick = async () => crxFile('1.1');
    await expect(mgr.analyze({ source: 'file' })).rejects.toThrow(/assinatura da loja/);
  });

  it('versão mais antiga exige confirmação; contas ligadas continuam e o relatório avisa', async () => {
    const { mgr, crxFile, getConfig, asked, answer } = setup();
    mgr.pick = async () => crxFile('2.0');
    const first = await mgr.analyze({ source: 'file' });
    const { id } = await mgr.install({ token: first.token, confirmDanger: false, blockedHosts: [] });
    mgr.updateConfig((d) => (d.extensions[0].enabledAccounts = [ACC]));
    mgr.pick = async () => crxFile('1.9');
    const down = await mgr.analyze({ source: 'file' });
    expect(down.report.danger).toEqual(['versão mais antiga que a instalada (2.0 → 1.9)']);
    expect(down.report.warnings[0]).toMatch(/Continua ligada em 1 conta/);
    // rodada 8: quem decide é a confirmação nativa do main, não o confirmDanger da UI
    await expect(mgr.install({ token: down.token, confirmDanger: true, blockedHosts: [] })).rejects.toThrow(/não foram confirmados/);
    expect(asked.at(-1)).toMatchObject({ action: 'update', danger: ['versão mais antiga que a instalada (2.0 → 1.9)'] });
    answer.ok = true;
    await mgr.install({ token: down.token, confirmDanger: false, blockedHosts: [] });
    expect(getConfig().extensions[0]).toMatchObject({ id, version: '1.9', enabledAccounts: [ACC] });
  });

  it('B8: análises pendentes têm teto de quantidade', async () => {
    const { mgr, crxFile } = setup();
    const tokens = [];
    for (let i = 0; i < 6; i++) {
      mgr.pick = async () => crxFile(`1.${i}`);
      tokens.push((await mgr.analyze({ source: 'file' })).token);
    }
    expect(mgr.pending.size).toBe(4);
    expect(mgr.pending.has(tokens[0])).toBe(false);
    expect(mgr.pending.has(tokens[5])).toBe(true);
  });
});
