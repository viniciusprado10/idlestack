// Correções da auditoria e da validação da rodada 2 (docs/auditorias/rodada-2.md).
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanUserAgent, isPopupNavigationAllowed } from '../src/main/security.js';
import { contextMenuTemplate, isCopyableUrl } from '../src/main/behavior.js';
import { ConfigStore, newAccount, sanitizeConfig } from '../src/main/config.js';

const here = path.dirname(fileURLToPath(import.meta.url));

describe('M1 / S5: User-Agent limpo', () => {
  it('tira meu-deck e Electron, mantém o resto', () => {
    const ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) meu-deck/0.1.0 Chrome/140.0.7339.80 Electron/45.6.2 Safari/537.36';
    expect(cleanUserAgent(ua)).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.7339.80 Safari/537.36',
    );
    expect(cleanUserAgent(undefined)).toBe('');
  });

  it('tira também o nome atual do app ("IdleStack/1.0.0")', () => {
    const ua = 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) IdleStack/1.0.0 Chrome/140.0.0.0 Electron/45.6.2 Safari/537.36';
    expect(cleanUserAgent(ua)).toBe('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36');
  });
});

describe('M2 / S14: popup preso ao site de origem ou a login', () => {
  const jogo = 'https://play.jogo.com/app';
  it('permite mesmo site e provedores de login', () => {
    expect(isPopupNavigationAllowed(jogo, 'https://jogo.com/callback')).toBe(true);
    expect(isPopupNavigationAllowed(jogo, 'https://accounts.google.com/signin')).toBe(true);
    expect(isPopupNavigationAllowed(jogo, 'https://accounts.youtube.com/x')).toBe(true);
  });
  it('bloqueia outros sites, about:blank e esquemas estranhos', () => {
    expect(isPopupNavigationAllowed(jogo, 'https://login-falso.example/')).toBe(false);
    expect(isPopupNavigationAllowed(jogo, 'about:blank')).toBe(false);
    expect(isPopupNavigationAllowed(jogo, 'file:///C:/')).toBe(false);
    expect(isPopupNavigationAllowed(jogo, 'https://jogo.com.evil.example/')).toBe(false);
  });
});

describe('B1: copiar só endereços normais', () => {
  it('isCopyableUrl', () => {
    expect(isCopyableUrl('https://jogo.com/a')).toBe(true);
    expect(isCopyableUrl('HTTP://jogo.com')).toBe(true);
    for (const u of ['javascript:alert(1)', 'data:text/html,x', 'file:///C:/', '', null, `https://x.com/${'a'.repeat(3000)}`]) {
      expect(isCopyableUrl(u)).toBe(false);
    }
  });
  it('o menu não oferece copiar link javascript: e desabilita página estranha', () => {
    const actions = new Proxy({}, { get: () => () => {} });
    const labels = (params) => contextMenuTemplate({ params, actions }).map((i) => i.label);
    expect(labels({ linkURL: 'javascript:void(0)', pageURL: 'https://j.com' })).not.toContain('Copiar endereço do link');
    expect(labels({ linkURL: 'https://j.com/x', pageURL: 'https://j.com' })).toContain('Copiar endereço do link');
    const page = contextMenuTemplate({ params: { pageURL: 'data:text/html,x' }, actions }).find((i) => i.label === 'Copiar endereço da página');
    expect(page.enabled).toBe(false);
  });
});

describe('M3: pastas de contas removidas', () => {
  it('pendingDeletes guarda só UUIDs de contas que não existem mais', () => {
    const a = newAccount({ name: 'A', url: 'https://a.test' });
    const gone = '33333333-3333-4333-8333-333333333333';
    const cfg = sanitizeConfig({ accounts: [a], pendingDeletes: [gone, gone, a.id, '../../Windows', 7] });
    expect(cfg.pendingDeletes).toEqual([gone]);
    expect(sanitizeConfig({}).pendingDeletes).toEqual([]);
  });
});

describe('B3: gravação adiada do foco', () => {
  afterEach(() => vi.useRealTimers());

  it('defer agrupa gravações e flush grava na hora', () => {
    vi.useFakeTimers();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meu-deck-'));
    const s = new ConfigStore(dir);
    s.load();
    const acc = newAccount({ name: 'A', url: 'https://a.test' });
    s.update((d) => d.accounts.push(acc));
    const save = vi.spyOn(s, 'save');
    for (let i = 0; i < 20; i++) s.update((d) => (d.focusedId = i % 2 ? acc.id : null), { defer: true });
    expect(save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(600);
    expect(save).toHaveBeenCalledTimes(1);
    s.update((d) => (d.focusedId = null), { defer: true });
    s.flush();
    expect(save).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).focusedId).toBeNull();
  });
});

describe('S17: CSP estrita na UI', () => {
  it('o index.html declara a política esperada', () => {
    const html = fs.readFileSync(path.join(here, '../src/renderer/index.html'), 'utf8');
    const m = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
    expect(m).toBeTruthy();
    const csp = Object.fromEntries(
      m[1].split(';').map((d) => d.trim().split(/\s+/)).filter((p) => p[0]).map(([k, ...v]) => [k, v]),
    );
    expect(csp['default-src']).toEqual(["'none'"]);
    expect(csp['script-src']).toEqual(["'self'"]);
    expect(csp['style-src']).toEqual(["'self'"]);
    expect(csp['connect-src']).toEqual(["'none'"]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(m[1]).not.toMatch(/unsafe-inline|unsafe-eval|https?:/);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/); // nada de script inline
  });
});
