// 1.3.0 — 🎮 Modo jogo: decisões do ciclo, configurações, exceções por conta e lives, restauração em erros,
// prioridade, ligação com a otimização e as regras do check-security.
import { describe, it, expect, vi } from 'vitest';
import os from 'node:os';
import {
  DETACH_PAUSE_MS,
  GameModeController,
  INPUT_GRACE_MS,
  LOW_PRIORITY,
  RECONNECT_LIMIT,
  RECONNECT_WINDOW_MS,
  autoDecision,
  countReconnect,
  cyclePhase,
  planTarget,
  staggerOffset,
  targetRole,
} from '../src/main/gamemode.js';
import { GAME_MODE_DEFAULTS, gameModeButtonModel, isFrozenSec, isRunSec, sanitizeGameMode } from '../src/shared/game-mode.js';
import { LIFECYCLE_ALLOWLIST, Optimizer, attachLifecycle, detachLifecycle, lifecycleAttached, rescueLifecycle, setLifecycle } from '../src/main/optimizer.js';
import { VALIDATORS } from '../src/main/ipc.js';
import { defaults, sanitizeConfig } from '../src/main/config.js';
import { contextMenuTemplate, matchShortcut } from '../src/main/behavior.js';
import { trayMenuModel } from '../src/main/background.js';
import { paintsOff } from '../src/main/accounts.js';
import { accountPatch } from '../src/shared/ui-logic.js';
import { checkSources, loadSources } from '../scripts/check-security.js';

const A = '123e4567-e89b-42d3-a456-426614174000';
const B = '223e4567-e89b-42d3-a456-426614174000';
const N = '323e4567-e89b-42d3-a456-426614174000';
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('configuração do Modo jogo', () => {
  it('padrão: liga sozinho, 2 s congelada / 1 s rodando; config antigo ganha o padrão', () => {
    expect(GAME_MODE_DEFAULTS).toEqual({ auto: true, frozenSec: 2, runSec: 1 });
    expect(defaults().gameMode).toEqual({ auto: true, frozenSec: 2, runSec: 1 });
    expect(sanitizeConfig({ accounts: [] }).gameMode).toEqual({ auto: true, frozenSec: 2, runSec: 1 });
  });

  it('limites seguros: congelado 1–10 s, rodando 0,5–5 s (passo de 0,5); fora disso vale o padrão', () => {
    expect(sanitizeGameMode({ auto: false, frozenSec: 4.4, runSec: 0.5 })).toEqual({ auto: false, frozenSec: 4.5, runSec: 0.5 });
    expect(sanitizeGameMode({ frozenSec: 0.5, runSec: 6 })).toEqual({ auto: true, frozenSec: 2, runSec: 1 });
    expect(sanitizeGameMode({ frozenSec: 11, runSec: 0.1 })).toEqual({ auto: true, frozenSec: 2, runSec: 1 });
    expect(sanitizeGameMode({ frozenSec: '3', runSec: NaN })).toEqual({ auto: true, frozenSec: 2, runSec: 1 });
    expect(sanitizeGameMode(null)).toEqual({ auto: true, frozenSec: 2, runSec: 1 });
    expect([isFrozenSec(1), isFrozenSec(10), isFrozenSec(0.9), isFrozenSec(10.5)]).toEqual([true, true, false, false]);
    expect([isRunSec(0.5), isRunSec(5), isRunSec(0.4), isRunSec(Infinity)]).toEqual([true, true, false, false]);
  });

  it('IPC: settings:update valida o gameMode inteiro; app:gameMode só { on }; alwaysNormal booleano', () => {
    const v = VALIDATORS['settings:update'];
    expect(v({ gameMode: { auto: false, frozenSec: 3, runSec: 1.5 } })).toEqual({ gameMode: { auto: false, frozenSec: 3, runSec: 1.5 } });
    expect(() => v({ gameMode: { auto: true, frozenSec: 0.2, runSec: 1 } })).toThrow(/congelado/);
    expect(() => v({ gameMode: { auto: true, frozenSec: 2, runSec: 9 } })).toThrow(/rodando/);
    expect(() => v({ gameMode: { auto: 'sim', frozenSec: 2, runSec: 1 } })).toThrow(/gameMode\.auto/);
    expect(() => v({ gameMode: 'ligado' })).toThrow();
    expect(VALIDATORS['app:gameMode']({ on: true })).toEqual({ on: true });
    expect(() => VALIDATORS['app:gameMode']({ on: 1 })).toThrow();
    expect(() => VALIDATORS['app:gameMode'](null)).toThrow();
    expect(VALIDATORS['accounts:update']({ id: A, alwaysNormal: true })).toEqual({ id: A, alwaysNormal: true });
    expect(() => VALIDATORS['accounts:update']({ id: A, alwaysNormal: 'sim' })).toThrow();
  });

  it('conta: alwaysNormal só true explícito; a UI manda a mudança no patch', () => {
    const cfg = sanitizeConfig({ accounts: [{ id: A, url: 'https://x.io', alwaysNormal: true }, { id: B, url: 'https://y.io', alwaysNormal: 'sim' }] });
    expect(cfg.accounts.map((a) => a.alwaysNormal)).toEqual([true, false]);
    const acc = cfg.accounts[1];
    expect(accountPatch(acc, { alwaysNormal: true })).toEqual({ id: B, alwaysNormal: true });
    expect(accountPatch(acc, { alwaysNormal: false })).toBe(null);
    expect(accountPatch(acc, {})).toBe(null);
  });

  it('atalho Ctrl+Shift+G, item da bandeja, menu da conta e botão da barra', () => {
    expect(matchShortcut({ type: 'keyDown', key: 'G', control: true, shift: true })).toEqual({ type: 'toggle-game-mode' });
    expect(matchShortcut({ type: 'keyDown', key: 'g', control: true, shift: true, isAutoRepeat: true })).toBe(null);
    expect(matchShortcut({ type: 'keyDown', key: 'g', control: true })).toBe(null);
    const item = (on) => trayMenuModel(defaults(), {}, { gameMode: on }).items.find((i) => i.action === 'toggle-game-mode');
    expect(item(true)).toMatchObject({ label: '🎮 Modo jogo', type: 'checkbox', checked: true, accelerator: 'Ctrl+Shift+G', registerAccelerator: false });
    expect(item(false).checked).toBe(false);
    const actions = { back() {}, forward() {}, reload() {}, copy() {}, toggleMute() {}, edit() {}, clearData() {}, toggleAlwaysNormal: vi.fn() };
    const menu = contextMenuTemplate({ actions, alwaysNormal: false });
    const normal = menu.find((i) => i.label === 'Rodar sempre normal (fora do Modo jogo)');
    expect(normal).toMatchObject({ type: 'checkbox', checked: false });
    normal.click();
    expect(actions.toggleAlwaysNormal).toHaveBeenCalled();
    expect(contextMenuTemplate({ actions, alwaysNormal: null }).some((i) => /Rodar sempre normal/.test(i.label ?? ''))).toBe(false); // conta live
    expect(gameModeButtonModel(null)).toMatchObject({ text: '🎮 Modo jogo', pressed: false });
    expect(gameModeButtonModel({ on: true, by: 'auto', frozen: 2 })).toMatchObject({ text: '🎮 Modo jogo: ligado', pressed: true });
    expect(gameModeButtonModel({ on: true, by: 'auto', frozen: 2 }).title).toMatch(/sozinho.*2 congeladas/);
  });
});

describe('decisões do ciclo', () => {
  it('cyclePhase: primeiro roda runMs, depois congela frozenMs; repete', () => {
    const ph = (t) => cyclePhase(t, 0, 2000, 1000);
    expect([ph(0), ph(999), ph(1000), ph(2999), ph(3000), ph(4100)]).toEqual(['active', 'active', 'frozen', 'frozen', 'active', 'frozen']);
    expect(cyclePhase(500, 0, 0, 1000)).toBe('active'); // sem tempo congelado: nunca congela
  });

  it('desencontro: deslocamento período × i / n, e duas contas nunca rodam juntas no padrão', () => {
    expect([0, 1, 2].map((i) => staggerOffset(i, 3, 3000))).toEqual([0, 1000, 2000]);
    expect(staggerOffset(-1, 2, 3000)).toBe(0);
    for (let t = 0; t < 6000; t += 50) {
      const a = cyclePhase(t, staggerOffset(0, 2, 3000), 2000, 1000);
      const b = cyclePhase(t, staggerOffset(1, 2, 3000), 2000, 1000);
      expect(a === 'active' && b === 'active').toBe(false);
    }
  });

  it('papéis e plano: lives e "Rodar sempre normal" nunca congelam; lives só perdem prioridade', () => {
    expect(targetRole({ kind: 'live' })).toBe('live');
    expect(targetRole({ kind: 'account', acc: { kind: 'live' } })).toBe('live'); // conta "Live (Kick)" antiga
    expect(targetRole({ kind: 'account', acc: { alwaysNormal: true } })).toBe('normal');
    expect(targetRole({ kind: 'account', acc: {} })).toBe('game');
    expect(planTarget({ role: 'live' })).toEqual({ freeze: false, noPaint: false, lowPriority: true });
    expect(planTarget({ role: 'normal' })).toEqual({ freeze: false, noPaint: false, lowPriority: false });
    expect(planTarget({ role: 'game' })).toEqual({ freeze: true, noPaint: true, lowPriority: true });
    for (const k of ['held', 'inUse', 'devtools', 'blocked', 'exempt']) expect(planTarget({ role: 'game', [k]: true }).freeze).toBe(false);
    expect([paintsOff({}), paintsOff({ kind: 'live' }), paintsOff({ alwaysNormal: true })]).toEqual([true, false, false]);
  });

  it('automático: liga ao esconder (se a opção estiver ligada); desliga ao voltar só se ligou sozinho', () => {
    expect(autoDecision({ auto: true, hidden: true, on: false })).toBe('on');
    expect(autoDecision({ auto: false, hidden: true, on: false })).toBe(null);
    expect(autoDecision({ auto: true, hidden: false, on: true, by: 'auto' })).toBe('off');
    expect(autoDecision({ auto: true, hidden: false, on: true, by: 'manual' })).toBe(null);
    expect(autoDecision({ auto: true, hidden: true, on: true, by: 'manual' })).toBe(null);
  });
});

/** Controlador com relógio, páginas, depurador e prioridade falsos. */
function setup({ targets: initial, settings = { auto: true, frozenSec: 2, runSec: 1 }, failFreeze = false, onExempt } = {}) {
  let now = 1_000_000;
  const log = [];
  const prio = new Map([[11, 0], [12, 0], [13, 0], [14, 0]]);
  const wc = (id, pid) => ({ id, pid, destroyed: false, isDestroyed() { return this.destroyed; } });
  const pages = { [A]: wc(A, 11), [B]: wc(B, 12), [N]: wc(N, 13), live: wc('live', 14) };
  let targets = initial ?? [
    { id: A, kind: 'account', acc: { id: A }, wc: pages[A] },
    { id: B, kind: 'account', acc: { id: B }, wc: pages[B] },
    { id: N, kind: 'account', acc: { id: N, alwaysNormal: true }, wc: pages[N] },
    { id: 'live|x', kind: 'live', wc: pages.live },
  ];
  const attached = new Set();
  const detachCbs = new Map();
  const state = new Map(); // wc → 'frozen'|'active' (o que a página "está")
  const lifecycle = {
    attach: (w, cb) => {
      log.push(['attach', w.id]);
      attached.add(w);
      detachCbs.set(w, cb);
      return true;
    },
    set: async (w, s) => {
      log.push([s, w.id]);
      if (s === 'frozen' && failFreeze) throw new Error('falhou');
      state.set(w, s);
    },
    detach: (w) => {
      log.push(['detach', w.id]);
      attached.delete(w);
    },
    rescue: async (w) => {
      log.push(['rescue', w.id]);
      state.set(w, 'active');
      return true;
    },
  };
  const noPaint = [];
  const reshown = [];
  const c = new GameModeController({
    listTargets: () => targets,
    getSettings: () => settings,
    pidsOf: (w) => [w.pid],
    appPids: () => new Set(prio.keys()),
    setNoPaint: (on) => noPaint.push(on),
    reshow: (id) => reshown.push(id),
    onExempt,
    lifecycle,
    priority: { get: (pid) => prio.get(pid), set: (pid, p) => prio.set(pid, p) },
    now: () => now,
    tickMs: 1e9, // os testes chamam tick() à mão
  });
  const at = async (ms) => {
    now += ms;
    c.tick();
    await flush();
  };
  return {
    c,
    log,
    prio,
    pages,
    attached,
    state,
    detachCbs,
    noPaint,
    reshown,
    at,
    setTargets: (t) => {
      targets = t;
    },
    pageState: (id) => state.get(pages[id]) ?? 'active',
  };
}

describe('conexão caindo em ciclo (1.3.3)', () => {
  it('countReconnect: 4 conexões em 60 s passam do limite; quase simultâneas contam uma vez; antigas saem', () => {
    expect([RECONNECT_LIMIT, RECONNECT_WINDOW_MS]).toEqual([4, 60_000]);
    let times = [];
    const add = (t) => {
      const r = countReconnect(times, t);
      times = r.times;
      return r.trouble;
    };
    expect([add(0), add(4000), add(4500), add(9000)]).toEqual([false, false, false, false]); // 4500 colado no 4000
    expect(times).toEqual([0, 4000, 9000]);
    expect(add(13000)).toBe(true);
    times = [];
    expect([add(0), add(30_000), add(61_000), add(90_000)]).toEqual([false, false, false, false]); // espalhadas: não
    expect(times).toEqual([61_000, 90_000]); // 30 s ficou na borda da janela de 60 s
    expect(countReconnect(null, 5).times).toEqual([5]);
  });

  it('conta que reconecta sem parar no ciclo sai do congelamento (retoma na hora) e continua sem desenhar', async () => {
    const exempted = [];
    const t = setup({ onExempt: (id, info) => exempted.push([id, info]) });
    t.c.enable('manual');
    for (let i = 0; i < 15; i++) await t.at(100);
    const id = t.pageState(A) === 'frozen' ? A : B;
    const other = id === A ? B : A;
    for (let i = 0; i < RECONNECT_LIMIT - 1; i++) {
      expect(t.c.noteConnection(id)).toBe(false);
      await t.at(3000);
    }
    expect(t.c.cycling(id)).toBe(true);
    while (t.pageState(id) !== 'frozen') await t.at(100);
    expect(t.c.noteConnection(id)).toBe(true);
    await flush();
    expect(t.pageState(id)).toBe('active');
    expect(t.attached.has(t.pages[id])).toBe(false); // depurador solto
    expect(exempted).toEqual([[id, { count: RECONNECT_LIMIT, seconds: expect.any(Number) }]]);
    expect(exempted[0][1].seconds).toBeGreaterThanOrEqual(9);
    expect(t.c.cycling(id)).toBe(false);
    expect(t.c.noteConnection(id)).toBe(false); // já liberada: não avisa de novo
    const seen = new Set();
    for (let i = 0; i < 60; i++) {
      await t.at(100);
      expect(t.pageState(id)).toBe('active');
      seen.add(t.pageState(other));
    }
    expect(seen.has('frozen')).toBe(true); // a outra conta continua no ciclo
    expect(t.noPaint).toEqual([true]); // sem desenhar continua
    expect(t.prio.get(t.pages[id].pid)).toBe(LOW_PRIORITY); // prioridade baixa continua
    expect(t.c.info().cycling).toBe(1);
    expect(t.c.snapshot().exempt).toEqual([id]);
    // desligar e ligar de novo: a liberação vale até fechar o app
    await t.c.disable();
    t.c.enable('manual');
    for (let i = 0; i < 40; i++) {
      await t.at(100);
      expect(t.pageState(id)).toBe('active');
    }
    t.c.forget(id); // conta removida
    expect(t.c.snapshot().exempt).toEqual([]);
  });

  it('fora do ciclo (modo desligado, conta normal, live) conexões não contam', () => {
    const t = setup();
    for (let i = 0; i < 10; i++) expect(t.c.noteConnection(A)).toBe(false);
    t.c.enable('manual');
    for (let i = 0; i < 10; i++) expect(t.c.noteConnection(N)).toBe(false);
    for (let i = 0; i < 10; i++) expect(t.c.noteConnection('live|x')).toBe(false);
    expect(t.c.snapshot().exempt).toEqual([]);
  });
});

describe('GameModeController', () => {
  it('congela e retoma em ciclos desencontrados; a conta normal e a live nunca congelam', async () => {
    const t = setup();
    t.c.enable('manual');
    await flush();
    expect(t.noPaint).toEqual([true]);
    const seen = new Set();
    for (let i = 0; i < 60; i++) {
      await t.at(100);
      seen.add(`${t.pageState(A)}/${t.pageState(B)}`);
      expect(t.pageState(N)).toBe('active');
      expect(t.log.some(([, id]) => id === N || id === 'live')).toBe(false); // nem anexa
    }
    expect(seen.has('frozen/active') && seen.has('active/frozen')).toBe(true);
    expect(seen.has('active/active')).toBe(false);
    expect(t.reshown.length).toBeGreaterThan(0); // a view à vista volta a desenhar ao retomar
    expect(t.c.info()).toMatchObject({ on: true, by: 'manual', cycling: 2 });
    expect(t.c.cycling(A)).toBe(true);
    expect(t.c.cycling(N)).toBe(false);
  });

  it('desligar: tudo active na hora, depurador solto, prioridade original e volta a desenhar', async () => {
    const t = setup();
    t.c.enable('manual');
    for (let i = 0; i < 25; i++) await t.at(100);
    expect([t.pageState(A), t.pageState(B)]).toContain('frozen');
    expect(t.prio.get(11)).toBe(LOW_PRIORITY);
    expect(t.prio.get(14)).toBe(LOW_PRIORITY); // live: prioridade baixa
    expect(t.prio.get(13)).toBe(0); // conta normal intacta
    await t.c.disable();
    expect([t.pageState(A), t.pageState(B)]).toEqual(['active', 'active']);
    expect(t.attached.size).toBe(0);
    expect([...t.prio.values()]).toEqual([0, 0, 0, 0]);
    expect(t.noPaint).toEqual([true, false]);
    expect(t.c.snapshot()).toMatchObject({ on: false, frozen: 0, entries: [], lowered: [] });
    await t.at(5000);
    expect(t.pageState(A)).toBe('active'); // desligado: o tique não faz nada
  });

  it('erro ao congelar: a conta é tratada como congelada e recebe active ao sair (nunca fica congelada)', async () => {
    const t = setup({ failFreeze: true });
    t.c.enable('manual');
    for (let i = 0; i < 15; i++) await t.at(100);
    expect(t.c.snapshot().errors[0]).toMatch(/falhou/);
    await t.c.disable();
    expect(t.log.filter(([s, id]) => s === 'active' && id === A).length).toBeGreaterThan(0);
    expect(t.attached.size).toBe(0);
  });

  it('fechar a conta (desligar, pausar, recriar, sair): wake() retoma antes e solta o depurador', async () => {
    const t = setup();
    t.c.enable('manual');
    for (let i = 0; i < 15; i++) await t.at(100);
    const frozenId = t.pageState(A) === 'frozen' ? A : B;
    expect(t.pageState(frozenId)).toBe('frozen');
    await t.c.wake(frozenId);
    expect(t.pageState(frozenId)).toBe('active');
    expect(t.c.wake('desconhecida')).toBe(null);
    // a conta sumiu da lista (fechou): sai do controle retomada
    t.setTargets([]);
    await t.at(100);
    expect([t.pageState(A), t.pageState(B)]).toEqual(['active', 'active']);
    expect(t.attached.size).toBe(0);
  });

  it('"Pausar tudo": nada fica congelado e o depurador é solto', async () => {
    const t = setup();
    t.c.isPaused = () => true;
    t.c.enable('manual');
    for (let i = 0; i < 30; i++) await t.at(100);
    expect(t.log.filter(([s]) => s === 'frozen')).toEqual([]);
  });

  it('otimização: hold() retoma e solta o depurador; a conta sai do ciclo até release()', async () => {
    const t = setup();
    t.c.enable('manual');
    for (let i = 0; i < 15; i++) await t.at(100);
    const id = t.pageState(A) === 'frozen' ? A : B;
    const release = await t.c.hold(id);
    expect(t.pageState(id)).toBe('active');
    expect(t.attached.has(t.pages[id])).toBe(false);
    for (let i = 0; i < 40; i++) {
      await t.at(100);
      expect(t.pageState(id)).toBe('active');
    }
    release();
    release(); // duas vezes não estraga
    for (let i = 0; i < 40; i++) await t.at(100);
    expect(t.log.filter(([s, x]) => s === 'frozen' && x === id).length).toBeGreaterThan(1);
  });

  it('clique/tecla na conta: retoma na hora e roda normal por INPUT_GRACE_MS', async () => {
    const t = setup();
    t.c.enable('manual');
    for (let i = 0; i < 15; i++) await t.at(100);
    const id = t.pageState(A) === 'frozen' ? A : B;
    t.c.noteInput(id);
    await flush();
    expect(t.pageState(id)).toBe('active');
    for (let i = 0; i < (INPUT_GRACE_MS - 500) / 100; i++) {
      await t.at(100);
      expect(t.pageState(id)).toBe('active');
    }
  });

  it('sessão do depurador caiu com a página congelada (DevTools): retoma pela rescue e espera para anexar de novo', async () => {
    const t = setup();
    t.c.enable('manual');
    for (let i = 0; i < 15; i++) await t.at(100);
    const id = t.pageState(A) === 'frozen' ? A : B;
    t.attached.delete(t.pages[id]);
    t.detachCbs.get(t.pages[id])('canceled_by_user');
    await flush();
    expect(t.log.at(-1)).toEqual(['rescue', id]);
    expect(t.pageState(id)).toBe('active');
    const attaches = t.log.filter(([s, x]) => s === 'attach' && x === id).length;
    for (let i = 0; i < (DETACH_PAUSE_MS - 200) / 100; i++) await t.at(100);
    expect(t.log.filter(([s, x]) => s === 'attach' && x === id).length).toBe(attaches);
  });

  it('view recriada (otimização completa): a página velha sai do controle e a nova entra', async () => {
    const t = setup();
    t.c.enable('manual');
    for (let i = 0; i < 15; i++) await t.at(100);
    const fresh = { id: 'A2', pid: 11, isDestroyed: () => false };
    t.setTargets([{ id: A, kind: 'account', acc: { id: A }, wc: fresh }]);
    await t.at(100);
    expect(t.pageState(A)).toBe('active');
    expect(t.attached.has(t.pages[A])).toBe(false);
  });

  it('prioridade: só pids vivos do app são restaurados; processo já baixo não é tocado', async () => {
    const t = setup();
    t.prio.set(12, 19); // já em "ociosa" por outro motivo
    t.c.enable('manual');
    await flush();
    expect(t.prio.get(11)).toBe(LOW_PRIORITY);
    expect(t.prio.get(12)).toBe(19);
    t.c.appPids = () => new Set([12, 13, 14]); // o 11 morreu (pid poderia ser reaproveitado)
    await t.c.disable();
    expect(t.prio.get(11)).toBe(LOW_PRIORITY); // não mexe num pid que não é mais do app
    expect(t.prio.get(12)).toBe(19);
    expect(t.prio.get(14)).toBe(0);
  });

  it('automático: autoSync liga ao esconder e desliga ao voltar; ligado à mão fica', async () => {
    const t = setup();
    t.c.autoSync(true);
    expect(t.c.info()).toMatchObject({ on: true, by: 'auto' });
    t.c.autoSync(false);
    await flush();
    expect(t.c.on).toBe(false);
    t.c.autoSync(true);
    t.c.enable('manual'); // o usuário confirmou com o botão
    t.c.autoSync(false);
    expect(t.c.on).toBe(true);
    await t.c.disable();
    const off = setup({ settings: { auto: false, frozenSec: 2, runSec: 1 } });
    off.c.autoSync(true);
    expect(off.c.on).toBe(false);
  });
});

/** webContents falso para o ciclo de vida (depurador com eventos). */
function fakeLifecycleWc({ attached = false, failOn = null } = {}) {
  const calls = [];
  const listeners = new Map();
  const dbg = {
    on_: attached,
    isAttached() {
      return this.on_;
    },
    attach(v) {
      calls.push(['attach', v]);
      this.on_ = true;
    },
    detach() {
      calls.push(['detach']);
      this.on_ = false;
    },
    on(ev, fn) {
      listeners.set(ev, fn);
    },
    removeListener(ev) {
      listeners.delete(ev);
    },
    sendCommand(method, params) {
      calls.push([method, params]);
      return method === failOn || params?.state === failOn ? Promise.reject(new Error('x')) : Promise.resolve({});
    },
  };
  const wc = {
    bt: false,
    isDestroyed: () => false,
    setBackgroundThrottling(v) {
      calls.push(['bt', v]);
      this.bt = v;
    },
  };
  Object.defineProperty(wc, 'debugger', { value: dbg });
  return { wc, calls, listeners, dbg };
}

describe('ciclo de vida via CDP (optimizer.js)', () => {
  it('só o método de ciclo de vida, com os dois estados fixos; estrangulamento só durante o congelamento', async () => {
    expect(LIFECYCLE_ALLOWLIST).toEqual({ frozen: { state: 'frozen' }, active: { state: 'active' } });
    expect(Object.isFrozen(LIFECYCLE_ALLOWLIST) && Object.isFrozen(LIFECYCLE_ALLOWLIST.frozen)).toBe(true);
    const { wc, calls } = fakeLifecycleWc();
    expect(attachLifecycle(wc)).toBe(true);
    expect(lifecycleAttached(wc)).toBe(true);
    await setLifecycle(wc, 'frozen');
    expect(wc.bt).toBe(true);
    await setLifecycle(wc, 'active');
    expect(wc.bt).toBe(false);
    await expect(setLifecycle(wc, 'discarded')).rejects.toThrow(/inválido/);
    detachLifecycle(wc);
    expect(lifecycleAttached(wc)).toBe(false);
    expect(calls).toEqual([
      ['attach', '1.3'],
      ['bt', true],
      ['Page.setWebLifecycleState', { state: 'frozen' }],
      ['Page.setWebLifecycleState', { state: 'active' }],
      ['bt', false],
      ['detach'],
    ]);
  });

  it('não anexa se outro (otimização leve, DevTools) já está anexado; não manda nada sem ser dono', async () => {
    const { wc, calls } = fakeLifecycleWc({ attached: true });
    expect(attachLifecycle(wc)).toBe(false);
    expect(await setLifecycle(wc, 'frozen')).toBe(false);
    detachLifecycle(wc);
    expect(calls).toEqual([]);
  });

  it('falha ao congelar: estrangulamento desligado de novo; sessão caída avisa onDetach; rescue retoma', async () => {
    const f = fakeLifecycleWc({ failOn: 'frozen' });
    attachLifecycle(f.wc);
    await expect(setLifecycle(f.wc, 'frozen')).rejects.toThrow();
    expect(f.wc.bt).toBe(false);
    const g = fakeLifecycleWc();
    const onDetach = vi.fn();
    attachLifecycle(g.wc, onDetach);
    g.dbg.on_ = false;
    g.listeners.get('detach')({}, 'canceled_by_user');
    expect(onDetach).toHaveBeenCalledWith('canceled_by_user');
    expect(lifecycleAttached(g.wc)).toBe(false);
    expect(await rescueLifecycle(g.wc)).toBe(true);
    expect(g.calls.slice(-3)).toEqual([['Page.setWebLifecycleState', { state: 'active' }], ['bt', false], ['detach']]);
  });

  it('Optimizer.run segura a conta no Modo jogo durante a otimização e solta no fim (mesmo com erro)', async () => {
    const order = [];
    const opt = new Optimizer({
      getContents: () => ({ isDestroyed: () => false }),
      recreate: async () => order.push('recreate'),
      measure: () => 100,
      sleep: async () => {},
      hold: async (id) => {
        order.push(`hold ${id}`);
        return () => order.push(`release ${id}`);
      },
    });
    await opt.run(A, 'full', 'auto');
    expect(order).toEqual([`hold ${A}`, 'recreate', `release ${A}`]);
    const bad = new Optimizer({
      getContents: () => ({ isDestroyed: () => false }),
      recreate: async () => {
        throw new Error('x');
      },
      measure: () => 1,
      sleep: async () => {},
      hold: async () => () => order.push('release bad'),
    });
    await expect(bad.run(B, 'full', 'auto')).rejects.toThrow();
    expect(order.at(-1)).toBe('release bad');
  });
});

describe('check-security (1.3.0)', () => {
  const real = loadSources();
  const add = (rel, text) => checkSources([...real.filter((f) => f.rel !== rel), { rel, text }]);
  it('o código atual passa', () => {
    expect(checkSources(real)).toEqual([]);
  });
  it('método de ciclo de vida só na constante exata do optimizer.js; outros métodos Page. continuam proibidos', () => {
    expect(add('main/outro.js', "const m = 'Page.setWebLifecycleState';").join()).toMatch(/S11/);
    const opt = real.find((f) => f.rel === 'main/optimizer.js').text;
    expect(add('main/optimizer.js', `${opt}\nconst X = 'Page.navigate';`).join()).toMatch(/S11/);
    expect(add('main/optimizer.js', opt.replace("const LIFECYCLE_METHOD = 'Page.setWebLifecycleState';", "const LIFECYCLE_METHOD = 'Page.captureScreenshot';")).join()).toMatch(/S11/);
  });
  it('prioridade de processo só na linha do Modo jogo', () => {
    expect(add('main/outro.js', 'os.setPriority(1, 19);').join()).toMatch(/S38/);
    const gm = real.find((f) => f.rel === 'main/gamemode.js').text;
    expect(add('main/gamemode.js', `${gm}\nos.setPriority(process.pid, -20);`).join()).toMatch(/S38/);
  });
  it('LOW_PRIORITY é "abaixo do normal" do Windows', () => {
    expect(LOW_PRIORITY).toBe(os.constants.priority.PRIORITY_BELOW_NORMAL);
  });
});
