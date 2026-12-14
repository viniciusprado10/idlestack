// 1.3.1: link de live da Twitch/Kick clicado dentro de um jogo vai para a janela Lives da conta (partição e login
// da conta), em vez de ser negado como popup. Reconhecimento do link, entrada na lista e o desvio no webContents.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';

vi.mock('electron', () => ({ BrowserWindow: class {}, dialog: {}, net: {}, session: {} }));
const { hardenAccountContents } = await import('../src/main/security.js');
const { MAX_LIVES_PER_ACCOUNT, addLiveFromLink, isLiveSite, liveFromUrl, liveLinkNote } = await import('../src/shared/lives.js');

describe('liveFromUrl', () => {
  it.each([
    ['https://www.twitch.tv/Gaules', 'twitch', 'Gaules'],
    ['https://twitch.tv/gaules?ref=jogo', 'twitch', 'gaules'],
    ['https://m.twitch.tv/gaules/', 'twitch', 'gaules'],
    ['https://www.twitch.tv/gaules/videos', 'twitch', 'gaules'],
    ['https://player.twitch.tv/?channel=gaules&parent=jogo.com', 'twitch', 'gaules'],
    ['https://kick.com/meu-canal', 'kick', 'meu-canal'],
    ['https://www.kick.com/meu_canal#chat', 'kick', 'meu_canal'],
    ['https://player.kick.com/meu-canal', 'kick', 'meu-canal'],
  ])('%s → %s/%s', (url, platform, channel) => {
    expect(liveFromUrl(url)).toEqual({ platform, channel });
  });

  it.each([
    'http://www.twitch.tv/gaules', // só https
    'https://www.twitch.tv/directory',
    'https://www.twitch.tv/videos/123',
    'https://www.twitch.tv/',
    'https://kick.com/categories',
    'https://clips.twitch.tv/gaules',
    'https://twitch.tv.golpe.com/gaules',
    'https://user:x@twitch.tv/gaules',
    'https://twitch.tv:8443/gaules',
    'https://player.twitch.tv/?video=123',
    'https://jogo.com/twitch.tv/gaules',
    'javascript:alert(1)',
    'nada',
    null,
  ])('%s → null', (url) => {
    expect(liveFromUrl(url)).toBeNull();
  });

  it('bases dos e2e: só os endereços delas valem', () => {
    const bases = { twitch: 'http://127.0.0.1:9/twitch', kick: 'http://127.0.0.1:9/kick' };
    expect(liveFromUrl('http://127.0.0.1:9/kick/canal1', bases)).toEqual({ platform: 'kick', channel: 'canal1' });
    expect(liveFromUrl('https://www.twitch.tv/gaules', bases)).toBeNull();
  });
});

describe('isLiveSite', () => {
  it('Twitch e Kick (e subdomínios), nada mais', () => {
    expect(isLiveSite('https://www.twitch.tv/x')).toBe(true);
    expect(isLiveSite('https://kick.com/')).toBe(true);
    expect(isLiveSite('https://notkick.com/')).toBe(false);
    expect(isLiveSite('https://jogo.com/')).toBe(false);
    expect(isLiveSite('')).toBe(false);
  });
});

describe('addLiveFromLink', () => {
  const it1 = { platform: 'kick', channel: 'a', enabled: true, muted: true };
  it('entra no fim, ligada e sem som', () => {
    const r = addLiveFromLink([it1], 'twitch', 'Gaules');
    expect(r.status).toBe('added');
    expect(r.items.at(-1)).toEqual({ platform: 'twitch', channel: 'Gaules', enabled: true, muted: true });
  });
  it('já na lista: religa se estava desligada, senão nada muda', () => {
    const off = { ...it1, enabled: false, muted: false };
    const r = addLiveFromLink([off], 'kick', 'A');
    expect(r.status).toBe('enabled');
    expect(r.items[0]).toEqual({ ...off, enabled: true });
    const same = [it1];
    expect(addLiveFromLink(same, 'kick', 'a')).toEqual({ items: same, status: 'already' });
  });
  it('lista cheia: nada muda', () => {
    const full = Array.from({ length: MAX_LIVES_PER_ACCOUNT }, (_, i) => ({ platform: 'kick', channel: `c${i}`, enabled: true, muted: true }));
    expect(addLiveFromLink(full, 'twitch', 'novo')).toEqual({ items: full, status: 'full' });
  });
  it('avisos', () => {
    expect(liveLinkNote('added', 'twitch', 'gaules')).toMatch(/gaules \(Twitch\).*entrou/);
    expect(liveLinkNote('enabled', 'kick', 'a')).toMatch(/religada/);
    expect(liveLinkNote('already', 'kick', 'a')).toMatch(/já está/);
    expect(liveLinkNote('full', 'kick', 'a')).toMatch(/Limite/);
  });
});

function fakeWc(url = 'https://jogo.test/') {
  const listeners = {};
  return {
    listeners,
    on: (ev, fn) => (listeners[ev] ??= []).push(fn),
    setWindowOpenHandler(fn) {
      this.openHandler = fn;
    },
    getURL: () => url,
    isDestroyed: () => false,
    stop() {},
  };
}

describe('hardenAccountContents: desvio para as Lives', () => {
  it('popup de live com clique real: negado e entregue a onLiveLink', () => {
    const wc = fakeWc();
    const onLiveLink = vi.fn(() => true);
    hardenAccountContents(wc, { mayOpenPopup: () => true, onLiveLink });
    expect(wc.openHandler({ url: 'https://www.twitch.tv/gaules' })).toEqual({ action: 'deny' });
    expect(onLiveLink).toHaveBeenCalledWith('https://www.twitch.tv/gaules', 'https://jogo.test/');
  });
  it('sem clique real: onLiveLink nem é chamado', () => {
    const wc = fakeWc();
    const onLiveLink = vi.fn(() => true);
    hardenAccountContents(wc, { mayOpenPopup: () => false, onLiveLink });
    expect(wc.openHandler({ url: 'https://www.twitch.tv/gaules' })).toEqual({ action: 'deny' });
    expect(onLiveLink).not.toHaveBeenCalled();
  });
  it('onLiveLink recusa: valem as regras normais de popup', () => {
    const wc = fakeWc();
    hardenAccountContents(wc, { mayOpenPopup: () => true, onLiveLink: () => false });
    expect(wc.openHandler({ url: 'https://jogo.test/loja' }).action).toBe('allow');
  });
  it('navegação do quadro principal para a live: cancelada e desviada; subquadro não', () => {
    const wc = fakeWc();
    const onLiveLink = vi.fn(() => true);
    hardenAccountContents(wc, { mayOpenPopup: () => true, onLiveLink });
    const ev = { isMainFrame: true, preventDefault: vi.fn() };
    wc.listeners['will-navigate'][0](ev, 'https://kick.com/canal');
    expect(ev.preventDefault).toHaveBeenCalled();
    const sub = { isMainFrame: false, preventDefault: vi.fn() };
    wc.listeners['will-navigate'][0](sub, 'https://kick.com/canal');
    expect(sub.preventDefault).not.toHaveBeenCalled();
    expect(onLiveLink).toHaveBeenCalledTimes(1);
  });
});

describe('ligação no main e na janela Lives', () => {
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const preload = fs.readFileSync(new URL('../src/preload/lives.cjs', import.meta.url), 'utf8');
  it('AccountManager recebe onLiveLink e o main ignora quem já está na Twitch/Kick', () => {
    expect(main).toMatch(/onLiveLink: onGameLiveLink/);
    expect(main).toMatch(/isLiveSite\(opener\)/);
  });
  it('preload só escuta lives-focus (nada novo enviado ao main)', () => {
    expect(preload).toMatch(/ipcRenderer\.on\('lives-focus'/);
  });
});
