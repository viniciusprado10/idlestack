import { describe, it, expect, vi, beforeEach } from 'vitest';

// Electron falso: só o que o AccountManager usa.
vi.mock('electron', () => {
  class FakeContents {
    constructor() {
      this.listeners = {};
      this.muted = null;
      this.zoom = null;
      this.focused = 0;
      this.url = '';
      this.hasFocus = false;
      this.destroyed = false;
    }
    on(ev, fn) {
      (this.listeners[ev] ??= []).push(fn);
    }
    once(ev, fn) {
      this.on(ev, fn);
    }
    emit(ev, ...args) {
      for (const fn of this.listeners[ev] ?? []) fn(...args);
    }
    setWindowOpenHandler() {}
    isDestroyed() {
      return this.destroyed;
    }
    getURL() {
      return this.url;
    }
    isFocused() {
      return this.hasFocus;
    }
    setAudioMuted(v) {
      this.muted = v;
    }
    setZoomFactor(z) {
      this.zoom = z;
    }
    loadURL(url) {
      this.url = url;
      return Promise.resolve();
    }
    focus() {
      this.focused++;
    }
    close() {
      this.destroyed = true;
      this.emit('destroyed');
    }
  }
  class WebContentsView {
    constructor() {
      this.webContents = new FakeContents();
    }
    setBackgroundColor() {}
    setVisible(v) {
      this.visible = v;
    }
    setBounds(b) {
      this.bounds = b;
    }
  }
  const fakeSession = { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {}, on() {}, getUserAgent: () => 'UA', webRequest: { onBeforeSendHeaders() {} } };
  return { WebContentsView, session: { fromPartition: () => fakeSession }, webContents: { getFocusedWebContents: () => null } };
});

const { AccountManager } = await import('../src/main/accounts.js');

const A = '123e4567-e89b-42d3-a456-426614174000';
const B = '223e4567-e89b-42d3-a456-426614174000';

function acc(id, extra = {}) {
  return { id, name: id, url: 'https://jogo.test/', groupId: null, running: true, muted: false, fit: false, zoom: 1, color: 'blue', ...extra };
}

describe('AccountManager (Electron falso)', () => {
  let config;
  let mgr;
  let wired;
  beforeEach(() => {
    config = { audioMode: 'focused', focusedId: A, accounts: [acc(A), acc(B)] };
    wired = [];
    const win = { contentView: { addChildView() {}, removeChildView() {} } };
    mgr = new AccountManager({ win, getConfig: () => config, onContents: (wc, id) => wired.push(id) });
    mgr.start(config.accounts[0]);
    mgr.start(config.accounts[1]);
  });
  const wc = (id) => mgr.runtimes.get(id).view.webContents;

  it('chama onContents para cada conta criada', () => {
    expect(wired).toEqual([A, B]);
  });

  it('som efetivo ao ligar e ao mudar foco/modo', () => {
    expect(wc(A).muted).toBe(false);
    expect(wc(B).muted).toBe(true);
    config = { ...config, focusedId: B };
    mgr.syncAudio(config);
    expect([wc(A).muted, wc(B).muted]).toEqual([true, false]);
    config = { ...config, audioMode: 'all' };
    mgr.syncAudio(config);
    expect([wc(A).muted, wc(B).muted]).toEqual([false, false]);
    config = { ...config, audioMode: 'none' };
    mgr.syncAudio(config);
    expect([wc(A).muted, wc(B).muted]).toEqual([true, true]);
  });

  it('syncAudio usa a versão atual da conta (mudo próprio)', () => {
    config = { ...config, audioMode: 'all', accounts: [acc(A, { muted: true }), acc(B)] };
    mgr.syncAudio(config);
    expect([wc(A).muted, wc(B).muted]).toEqual([true, false]);
  });

  it('update aplica zoom e ajuste na hora', () => {
    mgr.setBounds({ [A]: { x: 0, y: 0, width: 640, height: 360 } });
    mgr.update(acc(A, { fit: false, zoom: 1.5 }));
    expect(wc(A).zoom).toBe(1.5);
    mgr.update(acc(A, { fit: true, zoom: 1.5 }));
    expect(wc(A).zoom).toBe(0.5); // 640 / 1280
  });

  it('focusView espera a conta ficar visível', () => {
    mgr.focusView(B);
    expect(wc(B).focused).toBe(0);
    mgr.setBounds({ [B]: { x: 0, y: 0, width: 300, height: 200 } });
    expect(wc(B).focused).toBe(1);
    mgr.setBounds({ [B]: { x: 0, y: 0, width: 300, height: 200 } });
    expect(wc(B).focused).toBe(1); // só uma vez
    mgr.focusView(B);
    expect(wc(B).focused).toBe(2); // já visível: na hora
  });

  it('clearPendingFocus cancela o foco pendente', () => {
    mgr.focusView(A);
    mgr.clearPendingFocus();
    mgr.setBounds({ [A]: { x: 0, y: 0, width: 300, height: 200 } });
    expect(wc(A).focused).toBe(0);
  });
});

describe('AccountManager: rodada 3 (recriar view, último retângulo, status)', () => {
  let config;
  let mgr;
  let children;
  let changes;
  beforeEach(() => {
    config = { audioMode: 'focused', focusedId: A, accounts: [acc(A, { fit: true }), acc(B, { zoom: 1.5, muted: true })] };
    children = new Set();
    changes = 0;
    const win = { contentView: { addChildView: (v) => children.add(v), removeChildView: (v) => children.delete(v) } };
    mgr = new AccountManager({ win, getConfig: () => config, onChange: () => changes++ });
    mgr.start(config.accounts[0]);
    mgr.start(config.accounts[1]);
  });
  const view = (id) => mgr.runtimes.get(id).view;
  const wc = (id) => view(id).webContents;
  const RA = { x: 10, y: 20, width: 640, height: 360 };
  const RB = { x: 660, y: 20, width: 600, height: 360 };

  it('full: nova view no mesmo lugar, visível, com zoom de ajuste, som e página atual do mesmo site', async () => {
    mgr.setBounds({ [A]: RA, [B]: RB });
    const old = view(A);
    old.webContents.url = 'https://jogo.test/app#/batalha';
    const done = mgr.recreate(A);
    // M2: a página antiga é fechada antes de a nova existir; a conta aparece como "reiniciando…"
    expect(old.webContents.isDestroyed()).toBe(true);
    await done;
    expect(view(A)).not.toBe(old);
    expect(children.has(old)).toBe(false);
    expect(children.has(view(A))).toBe(true);
    expect(old.webContents.isDestroyed()).toBe(true);
    expect(view(A).bounds).toEqual(RA);
    expect(view(A).visible).toBe(true);
    expect(wc(A).zoom).toBe(0.5); // fit: 640 / 1280
    expect(wc(A).muted).toBe(false); // é a conta em foco no modo 'focused'
    expect(wc(A).url).toBe('https://jogo.test/app#/batalha');
    expect(mgr.isRunning(A)).toBe(true);
  });

  it('full: zoom manual e mudo da conta continuam', async () => {
    mgr.setBounds({ [A]: RA, [B]: RB });
    await mgr.recreate(B);
    expect(wc(B).zoom).toBe(1.5);
    expect(wc(B).muted).toBe(true);
    expect(view(B).bounds).toEqual(RB);
  });

  it('full: página de outro site (login, erro) volta para a URL configurada', async () => {
    wc(A).url = 'https://accounts.google.com/signin';
    await mgr.recreate(A);
    expect(wc(A).url).toBe('https://jogo.test/');
    wc(A).url = 'chrome-error://chromewebdata/';
    await mgr.recreate(A);
    expect(wc(A).url).toBe('https://jogo.test/');
  });

  it('full: conta escondida continua escondida; foco de teclado volta só se a conta o tinha', async () => {
    mgr.setBounds({ [A]: RA }); // B fora do layout
    await mgr.recreate(B);
    expect(view(B).visible).toBe(false);
    expect(wc(B).focused).toBe(0);
    wc(A).hasFocus = true;
    await mgr.recreate(A);
    expect(wc(A).focused).toBe(1);
  });

  it('full em conta desligada é recusada', async () => {
    await mgr.stop(B);
    await expect(mgr.recreate(B)).rejects.toThrow();
  });

  it('religar a conta reaplica o último retângulo (zoom de ajuste certo desde o início)', async () => {
    mgr.setBounds({ [A]: RA, [B]: RB });
    await mgr.stop(A);
    mgr.start(config.accounts[0]);
    expect(view(A).bounds).toEqual(RA);
    expect(wc(A).zoom).toBe(0.5);
  });

  it('conta que saiu do layout não reaparece sozinha ao religar (diálogo aberto = layout vazio)', async () => {
    mgr.setBounds({ [A]: RA, [B]: RB });
    mgr.setBounds({}); // diálogo aberto esconde tudo
    await mgr.recreate(A);
    expect(view(A).visible).toBe(false);
    expect(view(A).bounds).toEqual(RA);
  });

  it('retângulo de conta que ainda não ligou é guardado (início escalonado)', async () => {
    await mgr.stop(B);
    mgr.setBounds({ [A]: RA, [B]: RB });
    mgr.start(config.accounts[1]);
    expect(view(B).bounds).toEqual(RB);
    expect(view(B).visible).toBe(true);
  });

  it('ids desconhecidos não ficam guardados; forget esquece a conta', () => {
    const X = '323e4567-e89b-42d3-a456-426614174000';
    mgr.setBounds({ [X]: RA, [A]: RA });
    expect(mgr.lastBounds.has(X)).toBe(false);
    mgr.forget(A);
    expect(mgr.lastBounds.has(A)).toBe(false);
  });

  it('status traz lastOptimization e autoNote, que sobrevivem à recriação', async () => {
    expect(mgr.snapshot()[A]).toEqual({ status: 'loading', detail: '', lastOptimization: null, autoNote: null, origin: null, downloadBlocked: null });
    const rec = { at: 1, mode: 'light', reason: 'manual', beforeMB: 800, afterMB: 300 };
    mgr.setOptimization(A, rec);
    mgr.setAutoNote(A, 'aguardando você parar de usar esta conta');
    await mgr.recreate(A);
    expect(mgr.snapshot()[A]).toMatchObject({ lastOptimization: rec, autoNote: 'aguardando você parar de usar esta conta' });
  });

  it('setAutoNote só avisa a UI quando a nota muda', () => {
    const before = changes;
    mgr.setAutoNote(A, 'x');
    mgr.setAutoNote(A, 'x');
    mgr.setAutoNote(A, null);
    mgr.setAutoNote(A, null);
    expect(changes - before).toBe(2);
  });

  it('recuperação automática continua: queda do processo recarrega a mesma view', () => {
    vi.useFakeTimers();
    try {
      const w = wc(A);
      w.reload = vi.fn();
      w.emit('render-process-gone', {}, { reason: 'crashed' });
      expect(mgr.snapshot()[A].status).toBe('crashed');
      vi.advanceTimersByTime(5_000);
      expect(w.reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('timers da view antiga não agem na nova', async () => {
    vi.useFakeTimers();
    try {
      const old = wc(A);
      old.emit('did-fail-load', {}, -105, 'falhou', 'https://jogo.test/', true);
      await mgr.recreate(A);
      const fresh = wc(A);
      const spy = vi.spyOn(fresh, 'loadURL');
      vi.advanceTimersByTime(60_000);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('contentsOf e contentsEntries', async () => {
    expect(mgr.contentsOf(A)).toBe(wc(A));
    expect([...mgr.contentsEntries()].map(([id]) => id)).toEqual([A, B]);
    await mgr.stop(A);
    expect(mgr.contentsOf(A)).toBeNull();
  });
});
