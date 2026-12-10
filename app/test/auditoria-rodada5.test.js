// Auditoria da rodada 5 (segundo plano), M2: popup só com gesto real recente e nunca estacionada; popup em
// about:blank fica escondido até navegar para um destino permitido, senão fecha (document.write).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('electron', () => {
  class FakeContents {
    constructor() {
      this.listeners = {};
      this.url = 'https://jogo.test/';
      this.destroyed = false;
    }
    on(ev, fn) {
      (this.listeners[ev] ??= []).push(fn);
    }
    once(ev, fn) {
      this.on(ev, fn);
    }
    off(ev, fn) {
      this.listeners[ev] = (this.listeners[ev] ?? []).filter((f) => f !== fn);
    }
    emit(ev, ...args) {
      for (const fn of this.listeners[ev] ?? []) fn(...args);
    }
    setWindowOpenHandler(fn) {
      this.openHandler = fn;
    }
    isDestroyed() {
      return this.destroyed;
    }
    getURL() {
      return this.url;
    }
    isFocused() {
      return false;
    }
    setAudioMuted() {}
    setZoomFactor() {}
    loadURL(url) {
      this.url = url;
      return Promise.resolve();
    }
    focus() {}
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
    setVisible() {}
    setBounds() {}
  }
  const fakeSession = {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler: (fn) => (globalThis.__permCheck = fn), // a última sessão configurada
    setDevicePermissionHandler() {},
    on() {},
    getUserAgent: () => 'UA',
    webRequest: { onBeforeSendHeaders() {} },
  };
  return { WebContentsView, session: { fromPartition: () => fakeSession }, webContents: { getFocusedWebContents: () => null } };
});

const { AccountManager } = await import('../src/main/accounts.js');
const { BLANK_POPUP_MS, POPUP_GESTURE_MS, configureSession, hardenAccountContents, holdBlankPopup, popupAllowed } = await import('../src/main/security.js');

const A = '123e4567-e89b-42d3-a456-426614174000';

/** webContents falso mínimo para hardenAccountContents. */
function fakeWc(url = 'https://jogo.test/') {
  const listeners = {};
  return {
    listeners,
    on: (ev, fn) => (listeners[ev] ??= []).push(fn),
    off: (ev, fn) => (listeners[ev] = (listeners[ev] ?? []).filter((f) => f !== fn)),
    emit: (ev, ...args) => (listeners[ev] ?? []).forEach((fn) => fn(...args)),
    setWindowOpenHandler(fn) {
      this.openHandler = fn;
    },
    getURL: () => url,
    isDestroyed: () => false,
    stop() {},
  };
}

/** Janela de popup falsa. */
function fakePopup() {
  const listeners = {};
  return {
    webContents: fakeWc('about:blank'),
    shown: 0,
    closed: 0,
    destroyed: false,
    show() {
      this.shown++;
    },
    showInactive() {
      this.shown++;
    },
    focus() {},
    close() {
      this.closed++;
      this.destroyed = true;
      (listeners.closed ?? []).forEach((fn) => fn());
    },
    isDestroyed() {
      return this.destroyed;
    },
    once: (ev, fn) => (listeners[ev] ??= []).push(fn),
  };
}

describe('M2: popupAllowed', () => {
  it('só com clique/tecla real há até 5 s e nunca estacionada', () => {
    expect(POPUP_GESTURE_MS).toBe(5_000);
    expect(popupAllowed({ now: 10_000, lastInputAt: 9_000, parked: false })).toBe(true);
    expect(popupAllowed({ now: 10_000, lastInputAt: 5_000, parked: false })).toBe(true); // 5 s exatos
    expect(popupAllowed({ now: 10_001, lastInputAt: 5_000, parked: false })).toBe(false);
    expect(popupAllowed({ now: 10_000, lastInputAt: 9_000, parked: true })).toBe(false); // estacionada
    expect(popupAllowed({ now: 10_000, lastInputAt: undefined, parked: false })).toBe(false); // nunca houve gesto
    expect(popupAllowed({ now: 10_000, lastInputAt: 11_000, parked: false })).toBe(false); // relógio para trás
  });
});

describe('M2: hardenAccountContents', () => {
  afterEach(() => vi.useRealTimers());

  it('sem mayOpenPopup (ou falso) nega até popup do mesmo site; com gesto abre escondido', () => {
    const wc = fakeWc();
    hardenAccountContents(wc);
    expect(wc.openHandler({ url: 'https://jogo.test/login' })).toEqual({ action: 'deny' });
    const ok = fakeWc();
    hardenAccountContents(ok, { mayOpenPopup: () => true });
    const r = ok.openHandler({ url: 'https://jogo.test/login' });
    expect(r.action).toBe('allow');
    expect(r.overrideBrowserWindowOptions.show).toBe(false);
    expect(ok.openHandler({ url: 'https://propaganda.example/' })).toEqual({ action: 'deny' }); // gesto não libera outro site
    const no = fakeWc();
    hardenAccountContents(no, { mayOpenPopup: () => false });
    expect(no.openHandler({ url: 'about:blank' })).toEqual({ action: 'deny' });
  });

  it('popup de URL normal aparece logo; about:blank espera navegar', () => {
    vi.useFakeTimers();
    const wc = fakeWc();
    hardenAccountContents(wc, { mayOpenPopup: () => true });
    const normal = fakePopup();
    wc.emit('did-create-window', normal, { url: 'https://jogo.test/login' });
    expect(normal.shown).toBe(1);

    const blank = fakePopup();
    wc.emit('did-create-window', blank, { url: 'about:blank' });
    expect(blank.shown).toBe(0);
    blank.webContents.emit('did-navigate', {}, 'https://accounts.google.com/o/oauth2');
    expect(blank.shown).toBe(1);
    vi.advanceTimersByTime(BLANK_POPUP_MS + 1);
    expect(blank.closed).toBe(0); // já navegou: o prazo não fecha mais
  });

  it('about:blank escrito com document.write (sem navegação) fecha no prazo sem nunca aparecer', () => {
    vi.useFakeTimers();
    const popup = fakePopup();
    holdBlankPopup(popup);
    popup.webContents.emit('did-navigate', {}, 'about:blank'); // não conta
    vi.advanceTimersByTime(BLANK_POPUP_MS - 1);
    expect(popup.closed).toBe(0);
    vi.advanceTimersByTime(2);
    expect(popup.closed).toBe(1);
    expect(popup.shown).toBe(0);
  });

  it('popup fechado antes do prazo: nada acontece depois', () => {
    vi.useFakeTimers();
    const popup = fakePopup();
    holdBlankPopup(popup);
    popup.close();
    vi.advanceTimersByTime(BLANK_POPUP_MS * 2);
    expect(popup.closed).toBe(1);
  });
});

describe('M2: AccountManager liga o gesto de cada conta ao popup', () => {
  let mgr;
  let wc;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const config = { audioMode: 'all', focusedId: A, accounts: [{ id: A, name: 'A', url: 'https://jogo.test/', running: true, muted: false, fit: false, zoom: 1 }] };
    const win = { contentView: { addChildView() {}, removeChildView() {} }, isDestroyed: () => false, getContentBounds: () => ({ width: 800, height: 600 }) };
    const park = { contentView: { addChildView() {}, removeChildView() {} }, isDestroyed: () => false, destroy() {}, showInactive() {}, getContentBounds: () => ({ width: 800, height: 600 }) };
    mgr = new AccountManager({ win, getConfig: () => config, createParkWindow: () => park });
    mgr.start(config.accounts[0]);
    wc = mgr.contentsOf(A);
  });
  afterEach(() => vi.useRealTimers());

  const open = () => wc.openHandler({ url: 'https://jogo.test/login' }).action;

  it('sem gesto: negado; clique ou tecla: liberado por 5 s', () => {
    expect(open()).toBe('deny');
    wc.emit('input-event', {}, { type: 'mouseMove' });
    expect(open()).toBe('deny'); // mover o mouse não é gesto
    wc.emit('input-event', {}, { type: 'mouseDown' });
    expect(open()).toBe('allow');
    vi.advanceTimersByTime(POPUP_GESTURE_MS + 1);
    expect(open()).toBe('deny');
    wc.emit('input-event', {}, { type: 'rawKeyDown' });
    expect(open()).toBe('allow');
  });

  it('B2: desligar a conta fecha a página rodando beforeunload/pagehide (o jogo grava ao sair)', async () => {
    await mgr.stop(A);
    expect(wc.closeOpts).toEqual({ waitForBeforeUnload: true });
  });

  it('estacionada: negado mesmo logo depois de um clique', () => {
    wc.emit('input-event', {}, { type: 'mouseDown' });
    mgr.park();
    expect(mgr.parked).toBe(true);
    expect(open()).toBe('deny');
    mgr.unpark();
    expect(open()).toBe('allow');
  });
});

describe('I-a: tela cheia recusada com as contas estacionadas', () => {
  function fakeSession() {
    const s = { on() {}, setDevicePermissionHandler() {} };
    s.setPermissionRequestHandler = (fn) => (s.request = (p) => new Promise((r) => fn(null, p, r)));
    s.setPermissionCheckHandler = (fn) => (s.check = (p) => fn(null, p));
    return s;
  }

  it('configureSession: denyNow recusa na hora e libera depois', async () => {
    let parked = true;
    const ses = fakeSession();
    configureSession(ses, { denyNow: (p) => p === 'fullscreen' && parked });
    expect(await ses.request('fullscreen')).toBe(false);
    expect(ses.check('fullscreen')).toBe(false);
    expect(await ses.request('pointerLock')).toBe(true); // só a tela cheia
    parked = false;
    expect(await ses.request('fullscreen')).toBe(true);
    expect(await ses.request('geolocation')).toBe(false); // a lista fixa continua valendo
  });

  it('AccountManager: a sessão da conta recusa tela cheia só enquanto estacionada', () => {
    const win = { contentView: { addChildView() {}, removeChildView() {} }, isDestroyed: () => false, getContentBounds: () => ({ width: 800, height: 600 }) };
    const park = { contentView: { addChildView() {}, removeChildView() {} }, isDestroyed: () => false, destroy() {}, showInactive() {}, getContentBounds: () => ({ width: 800, height: 600 }) };
    const mgr = new AccountManager({ win, getConfig: () => ({ accounts: [] }), createParkWindow: () => park });
    mgr.sessionFor('423e4567-e89b-42d3-a456-426614174000');
    const check = globalThis.__permCheck;
    expect(check(null, 'fullscreen')).toBe(true);
    mgr.park();
    expect(check(null, 'fullscreen')).toBe(false);
    expect(check(null, 'pointerLock')).toBe(true);
    mgr.unpark();
    expect(check(null, 'fullscreen')).toBe(true);
  });
});
