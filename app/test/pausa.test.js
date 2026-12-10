// "Pausar tudo" (docs/ARQUITETURA.md, "Pausar tudo"): lógica pura, bandeja, atalho, IPC, preload, UI e o
// AccountManager (com um 'electron' falso).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

vi.mock('electron', () => {
  class FakeContents {
    constructor() {
      this.listeners = {};
      this.zoom = null;
      this.focused = 0;
      this.hasFocus = false;
      this.destroyed = false;
      this.closeOpts = null;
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
      return '';
    }
    isFocused() {
      return this.hasFocus;
    }
    setAudioMuted(m) {
      this.muted = m;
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
    close(opts) {
      this.closeOpts = opts;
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
  return { WebContentsView, session: { fromPartition: () => fakeSession }, webContents: { getFocusedWebContents: () => globalThis.__focusedWc ?? null } };
});

const { AccountManager } = await import('../src/main/accounts.js');
const { PauseController, resumeTargets, wantPowerBlock, PAUSED_TOOLTIP, PAUSED_ERROR } = await import('../src/main/pause.js');
const { trayMenuModel, trayTooltip, accountStatusText } = await import('../src/main/background.js');
const { matchShortcut } = await import('../src/main/behavior.js');
const { CHANNELS, validate } = await import('../src/main/ipc.js');
const { pauseButtonModel, accountStatusKey, PAUSE_NOTICE } = await import('../src/shared/pause-ui.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const A = '123e4567-e89b-42d3-a456-426614174000';
const B = '223e4567-e89b-42d3-a456-426614174000';
const C = '323e4567-e89b-42d3-a456-426614174000';
const acc = (id, extra = {}) => ({ id, name: id.slice(0, 3), url: `https://jogo.test/${id.slice(0, 3)}`, running: true, muted: false, fit: false, zoom: 1, ...extra });

function fakeWindow() {
  const children = new Set();
  return {
    children,
    contentView: { addChildView: (v) => children.add(v), removeChildView: (v) => children.delete(v) },
    isDestroyed: () => false,
    getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
  };
}

describe('lógica pura', () => {
  it('resumeTargets: só as ligadas no config agora, na ordem', () => {
    const config = { accounts: [acc(A), acc(B, { running: false }), acc(C)] };
    expect(resumeTargets(config).map((a) => a.id)).toEqual([A, C]);
    expect(resumeTargets(null)).toEqual([]);
  });

  it('wantPowerBlock: pausado ou saindo nunca bloqueia a suspensão', () => {
    expect(wantPowerBlock({ configured: 2 })).toBe(true);
    expect(wantPowerBlock({ live: 1 })).toBe(true);
    expect(wantPowerBlock({ configured: 2, paused: true })).toBe(false);
    expect(wantPowerBlock({ configured: 2, quitting: true })).toBe(false);
    expect(wantPowerBlock({})).toBe(false);
  });
});

describe('PauseController', () => {
  let calls;
  let config;
  let ctl;
  let releaseStop;
  beforeEach(() => {
    calls = [];
    config = { accounts: [acc(A), acc(B, { running: false })] };
    releaseStop = null;
    ctl = new PauseController({
      stopViews: () => {
        calls.push('stopViews');
        return new Promise((r) => (releaseStop = r));
      },
      allowStarts: (v) => calls.push(`allowStarts:${v}`),
      stopSampling: () => calls.push('stopSampling'),
      startSampling: () => calls.push('startSampling'),
      clearStarts: () => calls.push('clearStarts'),
      scheduleStarts: (list) => calls.push(`schedule:${list.map((a) => a.id.slice(0, 3)).join(',')}`),
      getConfig: () => config,
      onChange: () => calls.push('change'),
    });
  });

  it('pausar: cancela inícios, para a amostragem, fecha as páginas e avisa; resolve só quando saíram', async () => {
    let done = false;
    const p = ctl.pause().then((v) => (done = v));
    expect(ctl.paused).toBe(true);
    await Promise.resolve();
    expect(calls).toEqual(['clearStarts', 'stopSampling', 'change', 'stopViews']);
    expect(done).toBe(false);
    expect(ctl.closing).toBe(true); // o app saindo agora espera estas páginas
    releaseStop();
    await p;
    expect(done).toBe(true);
    expect(ctl.closing).toBe(false);
    expect(await ctl.pause()).toBe(false); // já pausado: nada de novo
  });

  it('retomar: religa as contas ligadas no config (inclusive mudanças feitas durante a pausa)', async () => {
    const p = ctl.pause();
    await Promise.resolve();
    releaseStop();
    await p;
    config.accounts[1].running = true; // ligada durante a pausa: vale para o config
    config.accounts[0].running = false; // desligada durante a pausa
    calls = [];
    expect(await ctl.resume()).toBe(true);
    expect(ctl.paused).toBe(false);
    expect(calls).toEqual(['change', 'allowStarts:true', 'startSampling', 'schedule:223', 'change']);
    expect(await ctl.resume()).toBe(false);
  });

  it('retomar no meio da pausa espera as páginas saírem antes de religar (sem duas páginas na mesma partição)', async () => {
    ctl.pause();
    await Promise.resolve();
    const r = ctl.resume();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).not.toContain('allowStarts:true');
    releaseStop();
    await r;
    expect(calls.at(-2)).toBe('schedule:123');
  });

  it('pausar de novo antes de a retomada terminar cancela a retomada', async () => {
    ctl.pause();
    await Promise.resolve();
    const r = ctl.resume();
    const p2 = ctl.pause();
    releaseStop();
    expect(await r).toBe(false);
    await Promise.resolve();
    releaseStop?.();
    await p2;
    expect(calls).not.toContain('allowStarts:true');
    expect(ctl.paused).toBe(true);
  });

  it('toggle alterna', async () => {
    const p = ctl.toggle();
    await Promise.resolve();
    releaseStop();
    await p;
    expect(ctl.paused).toBe(true);
    await ctl.toggle();
    expect(ctl.paused).toBe(false);
  });

  it('falha ao fechar as páginas não trava a pausa', async () => {
    const c2 = new PauseController({ ...ctl.deps, stopViews: () => Promise.reject(new Error('x')) });
    await expect(c2.pause()).resolves.toBe(true);
    await expect(c2.resume()).resolves.toBe(true);
  });
});

describe('AccountManager.pause/resume', () => {
  let config;
  let mgr;
  const R1 = { x: 10, y: 20, width: 640, height: 360 };
  beforeEach(() => {
    globalThis.__focusedWc = null;
    config = { audioMode: 'all', focusedId: A, accounts: [acc(A, { zoom: 1.5 }), acc(B, { muted: true })] };
    mgr = new AccountManager({ win: fakeWindow(), getConfig: () => config });
    mgr.start(config.accounts[0]);
    mgr.start(config.accounts[1]);
    mgr.setBounds({ [A]: R1 });
  });

  it('fecha as páginas pelo caminho do desligar (beforeunload/pagehide) e bloqueia start até resume', async () => {
    const wcA = mgr.runtimes.get(A).view.webContents;
    await mgr.pause();
    expect(wcA.closeOpts).toEqual({ waitForBeforeUnload: true });
    expect(mgr.runtimes.size).toBe(0);
    expect(mgr.snapshot()).toEqual({});
    mgr.start(config.accounts[0]); // timer atrasado, recriação, limpeza de dados...
    expect(mgr.isRunning(A)).toBe(false);
    mgr.resume();
    mgr.start(config.accounts[0]);
    expect(mgr.isRunning(A)).toBe(true);
  });

  it('ao religar: mesma posição/visibilidade, zoom e som do config', async () => {
    await mgr.pause();
    mgr.resume();
    mgr.start(config.accounts[0]);
    mgr.start(config.accounts[1]);
    const vA = mgr.runtimes.get(A).view;
    const vB = mgr.runtimes.get(B).view;
    expect(vA.bounds).toEqual(R1);
    expect(vA.visible).toBe(true);
    expect(vA.webContents.zoom).toBe(1.5);
    expect(vA.webContents.url).toBe(config.accounts[0].url);
    expect(vB.visible).toBe(false); // estava fora do layout
    expect(vB.webContents.muted).toBe(true);
  });

  it('a conta que tinha o teclado recebe de volta ao religar', async () => {
    globalThis.__focusedWc = mgr.runtimes.get(A).view.webContents;
    await mgr.pause();
    mgr.resume();
    mgr.start(config.accounts[1]);
    expect(mgr.runtimes.get(B).view.webContents.focused).toBe(0);
    mgr.start(config.accounts[0]);
    expect(mgr.runtimes.get(A).view.webContents.focused).toBe(1);
  });

  it('recriação (otimização completa) em andamento não religa a conta durante a pausa', async () => {
    const rec = mgr.recreate(A);
    await mgr.pause();
    await rec;
    expect(mgr.isRunning(A)).toBe(false);
  });
});

describe('bandeja', () => {
  const config = { accounts: [acc(A), acc(B, { running: false })] };
  it('pausado: tooltip "IdleStack: pausado", contas ligadas aparecem como pausadas, item vira Retomar', () => {
    const { tooltip, items } = trayMenuModel(config, {}, { paused: true });
    expect(tooltip).toBe(PAUSED_TOOLTIP);
    expect(tooltip).toBe('IdleStack: pausado');
    expect(items.filter((i) => i.action === 'account').map((i) => i.label)).toEqual(['123: pausada', '223: desligada']);
    expect(items.find((i) => i.action === 'toggle-pause')).toMatchObject({ label: 'Retomar', enabled: true });
  });

  it('normal: item "Pausar tudo", só habilitado com conta ligada', () => {
    const { tooltip, items } = trayMenuModel(config, { [A]: { status: 'ok' } });
    expect(tooltip).toBe('IdleStack: 1 conta ligada');
    expect(items.find((i) => i.action === 'toggle-pause')).toMatchObject({ label: 'Pausar tudo', enabled: true });
    const off = trayMenuModel({ accounts: [acc(A, { running: false })] }, {}).items;
    expect(off.find((i) => i.action === 'toggle-pause').enabled).toBe(false);
    // pausado com tudo desligado durante a pausa: Retomar continua disponível
    expect(trayMenuModel({ accounts: [] }, {}, { paused: true }).items.find((i) => i.action === 'toggle-pause').enabled).toBe(true);
  });

  it('helpers aceitam o estado de pausa', () => {
    expect(trayTooltip(3, true)).toBe('IdleStack: pausado');
    expect(accountStatusText(acc(A), { [A]: { status: 'ok' } }, true)).toBe('pausada');
    expect(accountStatusText(acc(A), { [A]: { status: 'ok' } })).toBe('online');
  });
});

describe('atalho Ctrl+Shift+P', () => {
  const key = (extra) => ({ type: 'keyDown', key: 'P', code: 'KeyP', control: true, shift: true, ...extra });
  it('pausa/retoma; repetição, sem Shift, com Alt (AltGr) ou keyUp não', () => {
    expect(matchShortcut(key())).toEqual({ type: 'toggle-pause' });
    expect(matchShortcut(key({ meta: true, control: false }))).toEqual({ type: 'toggle-pause' });
    expect(matchShortcut(key({ key: 'з' }))).toEqual({ type: 'toggle-pause' }); // layout não latino: código físico
    expect(matchShortcut(key({ isAutoRepeat: true }))).toBeNull();
    expect(matchShortcut(key({ shift: false, key: 'p' }))).toBeNull();
    expect(matchShortcut(key({ alt: true }))).toBeNull();
    expect(matchShortcut(key({ type: 'keyUp' }))).toBeNull();
  });
});

describe('IPC e preload', () => {
  it('app:pause e app:resume na allowlist, sem dados', () => {
    for (const ch of ['app:pause', 'app:resume']) {
      expect(CHANNELS).toContain(ch);
      expect(validate(ch, undefined)).toBeNull();
      expect(validate(ch, null)).toBeNull();
      expect(validate(ch, {})).toBeNull();
      expect(() => validate(ch, { paused: true })).toThrow(/não leva dados/);
      expect(() => validate(ch, [])).toThrow(/objeto/);
      expect(() => validate(ch, 'x')).toThrow(/objeto/);
    }
    expect(PAUSED_ERROR).toMatch(/Retomar/);
  });

  it('window.deck.pauseAll/resumeAll chamam os canais sem payload', async () => {
    const invoked = [];
    let deck = null;
    const electron = {
      contextBridge: { exposeInMainWorld: (_n, api) => (deck = api) },
      ipcRenderer: { invoke: async (c, p) => (invoked.push([c, p]), { ok: true, value: true }), on() {}, removeListener() {} },
    };
    vm.runInNewContext(fs.readFileSync(path.join(here, '../src/preload/ui.cjs'), 'utf8'), { require: () => electron });
    await deck.pauseAll();
    await deck.resumeAll();
    expect(invoked).toEqual([['app:pause', undefined], ['app:resume', undefined]]);
  });
});

describe('UI (pause-ui.js)', () => {
  it('botão: Pausar tudo / Retomar', () => {
    expect(pauseButtonModel(false, 2)).toMatchObject({ text: '⏸ Pausar tudo', pressed: false, disabled: false });
    expect(pauseButtonModel(false, 2).title).toMatch(/Ctrl\+Shift\+P/);
    expect(pauseButtonModel(false, 0).disabled).toBe(true);
    expect(pauseButtonModel(true, 0)).toMatchObject({ text: '▶ Retomar', pressed: true, disabled: false });
  });

  it('status: desligada > pausada > status da página', () => {
    const status = { [A]: { status: 'ok' } };
    expect(accountStatusKey(acc(A), status, false)).toBe('ok');
    expect(accountStatusKey(acc(A), status, true)).toBe('paused');
    expect(accountStatusKey(acc(A, { running: false }), status, true)).toBe('off');
    expect(accountStatusKey(acc(B), {}, false)).toBe('loading');
    expect(PAUSE_NOTICE).toBe('IdleStack pausado — clique em Retomar');
  });
});
