// Fase 2 (estacionamento das views) e restos da auditoria da rodada 3 no AccountManager (I1, I2, I3, B5).
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('electron', () => {
  class FakeContents {
    constructor() {
      this.listeners = {};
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
    setAudioMuted() {}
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
      this.visible = undefined;
      this.bounds = null;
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

const A = '123e4567-e89b-42d3-a456-426614174000';
const B = '223e4567-e89b-42d3-a456-426614174000';
const C = '323e4567-e89b-42d3-a456-426614174000';
const acc = (id, extra = {}) => ({ id, name: id, url: 'https://jogo.test/', running: true, muted: false, fit: false, zoom: 1, ...extra });

/** Janela falsa com contentView que guarda os filhos. */
function fakeWindow(name, { width = 1200, height = 800 } = {}) {
  const children = new Set();
  return {
    name,
    children,
    destroyed: false,
    shown: 0,
    contentView: { addChildView: (v) => children.add(v), removeChildView: (v) => children.delete(v) },
    isDestroyed() {
      return this.destroyed;
    },
    destroy() {
      this.destroyed = true;
    },
    showInactive() {
      this.shown++;
    },
    getContentBounds: () => ({ x: 0, y: 0, width, height }),
  };
}

const RA = { x: 10, y: 20, width: 640, height: 360 };
const popupContents = () => ({ on() {}, setWindowOpenHandler() {} });

describe('estacionamento (janela minimizada/escondida)', () => {
  let config;
  let main;
  let parks;
  let mgr;
  beforeEach(() => {
    globalThis.__focusedWc = null;
    config = { audioMode: 'all', focusedId: A, accounts: [acc(A, { fit: true }), acc(B, { zoom: 1.5 })] };
    main = fakeWindow('main');
    parks = [];
    mgr = new AccountManager({
      win: main,
      getConfig: () => config,
      createParkWindow: (size) => {
        const w = fakeWindow('park', size);
        w.size = size;
        parks.push(w);
        return w;
      },
    });
    mgr.start(config.accounts[0]);
    mgr.start(config.accounts[1]);
    mgr.setBounds({ [A]: RA }); // B ligada, mas fora do layout
  });
  const view = (id) => mgr.runtimes.get(id).view;

  it('park: as views vão para a janela fora da tela, todas visíveis; a principal fica vazia', () => {
    expect(mgr.park()).toBe(true);
    expect(parks).toHaveLength(1);
    expect(parks[0].size).toEqual({ width: 1200, height: 800 });
    expect(parks[0].shown).toBe(1);
    expect(main.children.size).toBe(0);
    expect([...parks[0].children]).toEqual([view(A), view(B)]);
    expect(view(A)).toMatchObject({ visible: true, bounds: RA });
    expect(view(B)).toMatchObject({ visible: true, bounds: { x: 0, y: 0, width: 1200, height: 800 } }); // sem retângulo: a janela toda
    expect(mgr.park()).toBe(false); // idempotente
    expect(parks).toHaveLength(1);
  });

  it('unpark: de volta à principal com os mesmos retângulos, visibilidade e zoom; janela de estacionamento destruída', () => {
    const zoomA = view(A).webContents.zoom;
    mgr.park();
    expect(mgr.unpark()).toBe(true);
    expect(parks[0].destroyed).toBe(true);
    expect([...main.children]).toEqual([view(A), view(B)]);
    expect(view(A)).toMatchObject({ visible: true, bounds: RA });
    expect(view(B).visible).toBe(false);
    expect(view(A).webContents.zoom).toBe(zoomA); // fit: 640/1280
    expect(view(B).webContents.zoom).toBe(1.5);
    expect(mgr.unpark()).toBe(false);
  });

  it('a mesma página (webContents) atravessa: nada recarrega', () => {
    const wcA = view(A).webContents;
    const loads = vi.spyOn(wcA, 'loadURL');
    mgr.park();
    mgr.unpark();
    expect(view(A).webContents).toBe(wcA);
    expect(loads).not.toHaveBeenCalled();
  });

  it('layout que chega estacionado fica guardado e vale ao voltar', () => {
    mgr.park();
    const R2 = { x: 100, y: 100, width: 500, height: 300 };
    mgr.setBounds({ [B]: R2 }); // A saiu do layout
    expect(view(A).visible).toBe(true); // estacionada, segue desenhando
    expect(view(B)).toMatchObject({ visible: true, bounds: R2 });
    mgr.unpark();
    expect(view(A).visible).toBe(false);
    expect(view(B)).toMatchObject({ visible: true, bounds: R2 });
  });

  it('conta ligada ou recriada estacionada nasce na janela de estacionamento', async () => {
    mgr.park();
    mgr.start(acc(C));
    expect(parks[0].children.has(view(C))).toBe(true);
    expect(view(C).visible).toBe(true);
    await mgr.recreate(A);
    expect(parks[0].children.has(view(A))).toBe(true);
    expect(view(A)).toMatchObject({ visible: true, bounds: RA });
    const vb = view(B);
    await mgr.stop(B);
    expect(parks[0].children.has(vb)).toBe(false);
  });

  it('foco de teclado: a conta que o tinha recebe de volta ao restaurar', () => {
    globalThis.__focusedWc = view(A).webContents;
    mgr.park();
    expect(view(A).webContents.focused).toBe(0);
    mgr.unpark();
    expect(view(A).webContents.focused).toBe(1);
  });

  it('foco de teclado: minimizar tira o foco antes do evento; vale a conta que perdeu o teclado há < 1 s', () => {
    view(A).webContents.emit('blur');
    mgr.park();
    mgr.unpark();
    expect(view(A).webContents.focused).toBe(1);
    expect(mgr.lastRefocusId).toBe(A);
  });

  it('atalho para focar uma conta enquanto estacionado vale ao voltar', () => {
    mgr.park();
    mgr.focusView(A);
    expect(view(A).webContents.focused).toBe(0);
    mgr.unpark();
    expect(view(A).webContents.focused).toBe(1);
  });

  it('sem fábrica de janela, park não faz nada; com o app saindo também não', () => {
    const plain = new AccountManager({ win: fakeWindow('m'), getConfig: () => config });
    expect(plain.park()).toBe(false);
    mgr.close();
    expect(mgr.park()).toBe(false);
  });

  it('app saindo com as contas estacionadas: unpark só desmonta e destrói a janela', () => {
    mgr.park();
    mgr.close();
    mgr.unpark();
    expect(parks[0].destroyed).toBe(true);
    expect(main.children.size).toBe(0);
  });
});

describe('restos da auditoria da rodada 3', () => {
  let config;
  let main;
  let mgr;
  beforeEach(() => {
    config = { audioMode: 'all', focusedId: A, accounts: [acc(A), acc(B)] };
    main = fakeWindow('main');
    mgr = new AccountManager({ win: main, getConfig: () => config });
    mgr.start(config.accounts[0]);
  });
  const wc = (id) => mgr.runtimes.get(id).view.webContents;

  it('B5: com o app saindo ou a janela destruída, start não cria view', () => {
    mgr.close();
    mgr.start(config.accounts[1]);
    expect(mgr.isRunning(B)).toBe(false);
    const m2 = new AccountManager({ win: { ...fakeWindow('x'), isDestroyed: () => true }, getConfig: () => config });
    expect(() => m2.start(config.accounts[1])).not.toThrow();
    expect(m2.isRunning(B)).toBe(false);
  });

  it('I1: popups abertos pela conta fecham ao desligar e ao recriar', async () => {
    const popup = (() => {
      const l = {};
      return {
        webContents: popupContents(),
        destroyed: false,
        isDestroyed() {
          return this.destroyed;
        },
        close: vi.fn(function () {
          this.destroyed = true;
          l.closed?.();
        }),
        once: (ev, fn) => (l[ev] = fn),
      };
    })();
    wc(A).emit('did-create-window', popup);
    await mgr.recreate(A);
    expect(popup.close).toHaveBeenCalledTimes(1);
    const p2 = { webContents: popupContents(), isDestroyed: () => false, close: vi.fn(), once() {} };
    wc(A).emit('did-create-window', p2);
    await mgr.stop(A);
    expect(p2.close).toHaveBeenCalledTimes(1);
  });

  it('I2: a recriação mantém o histórico de quedas (e "desistir após 5" continua valendo)', async () => {
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 4; i++) wc(A).emit('render-process-gone', {}, { reason: 'crashed' });
      const done = mgr.recreate(A);
      await vi.runAllTimersAsync();
      await done;
      expect(mgr.runtimes.get(A).crashes).toHaveLength(4);
      wc(A).emit('render-process-gone', {}, { reason: 'crashed' });
      expect(mgr.snapshot()[A].status).toBe('gave-up');
    } finally {
      vi.useRealTimers();
    }
  });

  it('I3: resultado ou nota atrasados de conta removida não são gravados', () => {
    config = { ...config, accounts: [acc(A)] }; // B removida
    mgr.setOptimization(B, { at: 1, mode: 'light' });
    mgr.setAutoNote(B, 'x');
    expect(mgr.extras.has(B)).toBe(false);
    mgr.setOptimization(A, { at: 1, mode: 'light' });
    expect(mgr.extras.get(A).lastOptimization).toEqual({ at: 1, mode: 'light' });
  });
});
