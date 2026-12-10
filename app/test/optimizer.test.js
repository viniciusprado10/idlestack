import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AUTO,
  AutoOptimizer,
  CDP_ALLOWLIST,
  LIGHT_STEPS,
  LIGHT_TIMEOUT_MS,
  MANUAL_GAP_MS,
  NOTE_FRAMES,
  NOTE_FULL_CAP,
  NOTE_FULL_GAP,
  NOTE_IN_USE,
  PRESSURE_GAP_MS,
  PressureGate,
  OptimizeError,
  Optimizer,
  decideAuto,
  lightOptimize,
  noteTooLow,
} from '../src/main/optimizer.js';
import { IpcError } from '../src/main/ipc.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const A = '123e4567-e89b-42d3-a456-426614174000';

/** webContents falso só com o que a otimização leve usa. */
function fakeWc({ attached = false, failOn = null, hang = false, attachThrows = false } = {}) {
  const calls = [];
  const dbg = {
    on: attached,
    isAttached() {
      return this.on;
    },
    attach(v) {
      calls.push(['attach', v]);
      if (attachThrows) throw new Error('Another debugger is already attached');
      this.on = true;
    },
    detach() {
      calls.push(['detach']);
      this.on = false;
    },
    sendCommand(method, params) {
      calls.push([method, params]);
      if (hang) return new Promise(() => {});
      if (method === failOn) return Promise.reject(new Error('falhou'));
      return Promise.resolve({});
    },
  };
  return { wc: { isDestroyed: () => false, debugger: dbg }, calls, dbg };
}

describe('lightOptimize (CDP com allowlist)', () => {
  afterEach(() => vi.useRealTimers());

  it('anexa, envia exatamente os 2 comandos da allowlist com parâmetros fixos e desanexa', async () => {
    const { wc, calls, dbg } = fakeWc();
    await lightOptimize(wc);
    expect(calls).toEqual([
      ['attach', '1.3'],
      ['HeapProfiler.collectGarbage', {}],
      ['Memory.simulatePressureNotification', { level: 'critical' }],
      ['detach'],
    ]);
    expect(dbg.isAttached()).toBe(false);
  });

  it('a allowlist tem só os dois comandos de memória', () => {
    expect(Object.keys(CDP_ALLOWLIST).sort()).toEqual(['HeapProfiler.collectGarbage', 'Memory.simulatePressureNotification']);
    expect([...LIGHT_STEPS].sort()).toEqual(Object.keys(CDP_ALLOWLIST).sort());
    expect(Object.isFrozen(CDP_ALLOWLIST)).toBe(true);
    expect(Object.isFrozen(CDP_ALLOWLIST['Memory.simulatePressureNotification'])).toBe(true);
  });

  it('não anexa se outro depurador já está anexado (e não desanexa o dele)', async () => {
    const { wc, calls, dbg } = fakeWc({ attached: true });
    await expect(lightOptimize(wc)).rejects.toBeInstanceOf(OptimizeError);
    expect(calls).toEqual([]);
    expect(dbg.isAttached()).toBe(true);
  });

  it('desanexa mesmo quando um comando falha', async () => {
    const { wc, calls, dbg } = fakeWc({ failOn: 'HeapProfiler.collectGarbage' });
    await expect(lightOptimize(wc)).rejects.toThrow(/não foi possível/);
    expect(calls.at(-1)).toEqual(['detach']);
    expect(dbg.isAttached()).toBe(false);
  });

  it('falha ao anexar: não tenta desanexar', async () => {
    const { wc, calls } = fakeWc({ attachThrows: true });
    await expect(lightOptimize(wc)).rejects.toBeInstanceOf(OptimizeError);
    expect(calls).toEqual([['attach', '1.3']]);
  });

  it(`tempo máximo de ${LIGHT_TIMEOUT_MS / 1000} s, depois desanexa`, async () => {
    vi.useFakeTimers();
    const { wc, dbg } = fakeWc({ hang: true });
    const p = lightOptimize(wc);
    const check = expect(p).rejects.toThrow(/10 s/);
    await vi.advanceTimersByTimeAsync(LIGHT_TIMEOUT_MS);
    await check;
    expect(dbg.isAttached()).toBe(false);
  });

  it('conta destruída', async () => {
    await expect(lightOptimize({ isDestroyed: () => true })).rejects.toThrow(/desligada/);
    await expect(lightOptimize(null)).rejects.toThrow(/desligada/);
  });

  it('erros de otimização viram mensagem para a UI (IpcError)', () => {
    expect(new OptimizeError('x')).toBeInstanceOf(IpcError);
  });
});

describe('S16/rodada 3: o depurador CDP só aparece no optimizer.js', () => {
  function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
      const p = path.join(dir, d.name);
      return d.isDirectory() ? walk(p) : /\.(c?js|mjs|html)$/.test(d.name) ? [p] : [];
    });
  }
  it('nenhum outro arquivo usa wc.debugger nem debugger.sendCommand', () => {
    const src = path.join(here, '../src');
    const offenders = walk(src)
      .filter((f) => !f.endsWith(path.join('main', 'optimizer.js')))
      .filter((f) => /\.debugger\b|\.sendCommand\s*\(/.test(fs.readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
  it('no optimizer.js, sendCommand só é chamado pela função que confere a allowlist', () => {
    const text = fs.readFileSync(path.join(here, '../src/main/optimizer.js'), 'utf8');
    expect(text.match(/\.sendCommand\(/g)).toHaveLength(1);
    expect(text).toMatch(/if \(!Object\.hasOwn\(CDP_ALLOWLIST, method\)\) throw/);
  });
});

describe('Optimizer.run', () => {
  function setup({ wc = fakeWc().wc, mb = [800, 300] } = {}) {
    const results = [];
    const sleeps = [];
    const queue = [...mb];
    const opt = new Optimizer({
      getContents: (id) => (id === A ? wc : null),
      recreate: vi.fn(async () => {}),
      measure: () => queue.shift() ?? null,
      onResult: (id, r) => results.push([id, r]),
      sleep: async (ms) => sleeps.push(ms),
      now: () => 42,
    });
    return { opt, results, sleeps };
  }

  it('light: mede antes, otimiza, espera ~1,5 s, mede depois e grava lastOptimization', async () => {
    const { opt, results, sleeps } = setup();
    expect(await opt.run(A, 'light')).toEqual({ mode: 'light', beforeMB: 800, afterMB: 300 });
    expect(sleeps).toEqual([1500]);
    expect(results).toEqual([[A, { at: 42, mode: 'light', reason: 'manual', beforeMB: 800, afterMB: 300 }]]);
    expect(opt.isBusy(A)).toBe(false);
  });

  it('full: recria a view e marca o motivo', async () => {
    const { opt, results } = setup();
    await opt.run(A, 'full', 'auto');
    expect(opt.recreate).toHaveBeenCalledWith(A);
    expect(results[0][1]).toMatchObject({ mode: 'full', reason: 'auto' });
  });

  it('uma otimização por vez por conta; conta desligada e modo inválido são recusados', async () => {
    const { opt } = setup();
    const first = opt.run(A, 'light');
    await expect(opt.run(A, 'full')).rejects.toThrow(/já está sendo otimizada/);
    await first;
    await expect(opt.run('outra', 'light')).rejects.toThrow(/desligada/);
    await expect(opt.run(A, 'turbo')).rejects.toBeInstanceOf(OptimizeError);
  });

  it('falha: libera a conta e não grava resultado', async () => {
    const { opt, results } = setup({ wc: fakeWc({ attached: true }).wc });
    await expect(opt.run(A, 'light')).rejects.toBeInstanceOf(OptimizeError);
    expect(opt.isBusy(A)).toBe(false);
    expect(results).toEqual([]);
  });
});

// ---------------------------------------------------------------- política automática (relógio falso)

/** Simula amostras a cada 2 s. `tick(ramMB, extra)` avança o relógio e devolve a decisão. */
function sim(limitMB = 500) {
  let state;
  let now = 0;
  const log = [];
  return {
    get now() {
      return now;
    },
    set now(v) {
      now = v;
    },
    get state() {
      return state;
    },
    log,
    tick(ramMB, extra = {}) {
      now += 2_000;
      const d = decideAuto(state, { now, ramMB, limitMB, ...extra });
      state = d.state;
      log.push({ now, ...d });
      return d;
    },
    /** Repete `tick` até `until` (ms, inclusivo); devolve as decisões com ação. */
    run(until, ramMB, extra = {}) {
      const out = [];
      while (now + 2_000 <= until) {
        const d = this.tick(ramMB, typeof extra === 'function' ? extra(now + 2_000) : extra);
        if (d.action) out.push({ at: now, action: d.action });
      }
      return out;
    },
  };
}

const HIGH = 800;
const LOW = 300;

describe('decideAuto', () => {
  it('sem limite: nunca age', () => {
    const s = sim(null);
    for (let i = 0; i < 20; i++) expect(s.tick(99_999)).toMatchObject({ action: null, note: null });
  });

  it('regra 1: só a 3ª amostra seguida acima dispara a light', () => {
    const s = sim();
    expect(s.tick(HIGH).action).toBeNull();
    expect(s.tick(HIGH).action).toBeNull();
    expect(s.tick(HIGH).action).toBe('light');
    expect(s.now).toBe(6_000);
  });

  it('regra 1: amostra abaixo zera a contagem', () => {
    const s = sim();
    s.tick(HIGH);
    s.tick(HIGH);
    s.tick(LOW);
    s.tick(HIGH);
    expect(s.tick(HIGH).action).toBeNull();
    expect(s.tick(HIGH).action).toBe('light');
  });

  it('regra 1: no máximo uma light a cada 2 min', () => {
    const s = sim();
    s.run(6_000, HIGH); // light em 6 s
    s.run(20_000, LOW); // a light resolveu
    const acts = s.run(6_000 + AUTO.LIGHT_GAP_MS + 2_000, HIGH);
    expect(acts).toEqual([{ at: 6_000 + AUTO.LIGHT_GAP_MS, action: 'light' }]);
  });

  it('light que resolveu não leva a full', () => {
    const s = sim();
    s.run(6_000, HIGH);
    expect(s.run(5 * 60_000, LOW)).toEqual([]);
  });

  it('regra 2: ainda acima 30 s depois da light e sem uso → full', () => {
    const s = sim();
    const acts = s.run(60_000, HIGH);
    expect(acts).toEqual([
      { at: 6_000, action: 'light' },
      { at: 6_000 + AUTO.FULL_AFTER_LIGHT_MS, action: 'full' },
    ]);
  });

  it('regra 2: a sequência acima precisa vir de antes da light', () => {
    const s = sim();
    s.run(6_000, HIGH); // light em 6 s
    s.run(10_000, LOW); // caiu
    // subiu de novo: a light anterior não conta para a full; espera a próxima light (2 min)
    const acts = s.run(6_000 + AUTO.LIGHT_GAP_MS + AUTO.FULL_AFTER_LIGHT_MS, HIGH);
    expect(acts).toEqual([
      { at: 6_000 + AUTO.LIGHT_GAP_MS, action: 'light' },
      { at: 6_000 + AUTO.LIGHT_GAP_MS + AUTO.FULL_AFTER_LIGHT_MS, action: 'full' },
    ]);
  });

  it('regra 2: clique/tecla nos últimos 2 min bloqueia a full com autoNote; parado há 2 min, libera', () => {
    const s = sim();
    const lastInputAt = 30_000; // usou a conta em 30 s
    const acts = s.run(lastInputAt + AUTO.IDLE_MS + 60_000, HIGH, { lastInputAt });
    const blocked = s.log.find((d) => d.now === 36_000);
    expect(blocked).toMatchObject({ action: null, note: NOTE_IN_USE });
    // light em 6 s e de novo em 126 s (2 min); parado há 2 min em 150 s → full na hora
    expect(acts).toEqual([
      { at: 6_000, action: 'light' },
      { at: 126_000, action: 'light' },
      { at: 150_000, action: 'full' },
    ]);
    // a nota fica estável enquanto espera (não pisca depois da 2ª light)
    for (let t = 36_000; t < 150_000; t += 2_000) expect(s.log.find((d) => d.now === t).note).toBe(NOTE_IN_USE);
    // a full limpa a nota
    expect(s.log.find((d) => d.action === 'full').note).toBeNull();
  });

  it('regra 2: uso contínuo nunca leva a full, mas a light continua a cada 2 min', () => {
    const s = sim();
    const acts = s.run(10 * 60_000, HIGH, (t) => ({ lastInputAt: t - 1_000 }));
    expect(acts.every((a) => a.action === 'light')).toBe(true);
    expect(acts.map((a) => a.at)).toEqual([6_000, 126_000, 246_000, 366_000, 486_000]);
    expect(s.log.at(-1).note).toBe(NOTE_IN_USE);
  });

  it('regra 3: até 2 min depois da full nenhuma ação automática', () => {
    const s = sim();
    s.run(36_000, HIGH); // full em 36 s
    expect(s.run(36_000 + AUTO.FULL_CHECK_MS - 2_000, HIGH)).toEqual([]);
  });

  it('regra 2: 10 min entre fulls (com autoNote enquanto espera)', () => {
    const s = sim();
    s.run(36_000, HIGH); // light 6 s, full 36 s
    s.run(36_000 + AUTO.FULL_CHECK_MS, LOW); // conferência: resolveu
    const acts = s.run(36_000 + AUTO.FULL_GAP_MS + 60_000, HIGH);
    const fulls = acts.filter((a) => a.action === 'full');
    expect(fulls).toHaveLength(1);
    expect(fulls[0].at).toBeGreaterThanOrEqual(36_000 + AUTO.FULL_GAP_MS);
    expect(s.log.some((d) => d.note === NOTE_FULL_GAP)).toBe(true);
  });

  it('regra 3: ainda acima 2 min depois da full → limite baixo demais, sem full por 30 min', () => {
    const s = sim(500);
    s.run(36_000, HIGH); // full em 36 s
    const checkAt = 36_000 + AUTO.FULL_CHECK_MS;
    const acts = s.run(checkAt + AUTO.TOO_LOW_PAUSE_MS - 2_000, HIGH);
    const check = s.log.find((d) => d.now === checkAt);
    expect(check).toMatchObject({ action: null, note: noteTooLow(500) });
    expect(noteTooLow(500)).toBe('o jogo precisa de mais que 500 MB');
    expect(acts.some((a) => a.action === 'full')).toBe(false);
    expect(acts.some((a) => a.action === 'light')).toBe(true); // a light (não interrompe) continua
    expect(s.log.at(-1).note).toBe(noteTooLow(500));
    // passou a pausa: a full volta a ser possível
    const later = s.run(checkAt + AUTO.TOO_LOW_PAUSE_MS + AUTO.LIGHT_GAP_MS + AUTO.FULL_AFTER_LIGHT_MS, HIGH);
    expect(later.some((a) => a.action === 'full')).toBe(true);
  });

  it('regra 3: a pausa usa o limite da época e some quando o limite é tirado', () => {
    const s = sim(500);
    s.run(36_000 + AUTO.FULL_CHECK_MS, HIGH);
    expect(s.log.at(-1).note).toBe(noteTooLow(500));
    const d = decideAuto(s.state, { now: s.now + 2_000, ramMB: HIGH, limitMB: null });
    expect(d).toMatchObject({ action: null, note: null });
  });
});

describe('AutoOptimizer', () => {
  function setup() {
    let now = 0;
    const runs = [];
    const notes = [];
    const busy = new Set();
    let fail = false;
    const auto = new AutoOptimizer({
      run: async (id, mode, reason) => {
        runs.push([id, mode, reason]);
        if (fail) throw new OptimizeError('o depurador desta conta já está em uso');
      },
      isBusy: (id) => busy.has(id),
      setNote: (id, note) => notes.push([id, note]),
      now: () => now,
    });
    const sample = (ramMB, limitMB = 500) => {
      now += 2_000;
      auto.onSample({ at: now, accounts: { [A]: { ramMB, cpu: 1, limitMB, level: 'over' } } });
    };
    return {
      auto,
      runs,
      notes,
      busy,
      sample,
      setFail: (v) => (fail = v),
      get now() {
        return now;
      },
    };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('3 amostras acima → light automática (motivo "auto")', async () => {
    const t = setup();
    t.sample(HIGH);
    t.sample(HIGH);
    t.sample(HIGH);
    await flush();
    expect(t.runs).toEqual([[A, 'light', 'auto']]);
  });

  it('amostras durante uma otimização não contam', async () => {
    const t = setup();
    t.busy.add(A);
    for (let i = 0; i < 5; i++) t.sample(HIGH);
    await flush();
    expect(t.runs).toEqual([]);
  });

  it('clique/tecla recente segura a full e mostra a nota', async () => {
    const t = setup();
    for (let i = 0; i < 3; i++) t.sample(HIGH); // light
    t.auto.noteInput(A, t.now);
    for (let i = 0; i < 20; i++) t.sample(HIGH);
    await flush();
    expect(t.runs.map((r) => r[1])).toEqual(['light']);
    expect(t.notes.at(-1)).toEqual([A, NOTE_IN_USE]);
  });

  it('falha da automática vira nota até a próxima dar certo', async () => {
    const t = setup();
    t.setFail(true);
    for (let i = 0; i < 3; i++) t.sample(HIGH);
    await flush();
    expect(t.notes.at(-1)[1]).toMatch(/otimização automática falhou: o depurador/);
    t.sample(LOW);
    expect(t.notes.at(-1)[1]).toMatch(/falhou/);
  });

  it('otimização manual conta para os intervalos; resetLimit limpa pausa e nota', async () => {
    const t = setup();
    t.auto.recordManual(A, 'light', 0);
    for (let i = 0; i < 10; i++) t.sample(HIGH);
    await flush();
    expect(t.runs).toEqual([]); // light manual há menos de 2 min e a sequência começou depois dela: nada
    t.auto.resetLimit(A);
    expect(t.notes.at(-1)).toEqual([A, null]);
    expect(t.auto.states.get(A)).toMatchObject({ overCount: 0, lastLightAt: 0, pausedUntil: null });
  });

  it('conta desligada perde a sequência acima do limite', () => {
    const t = setup();
    t.sample(HIGH);
    t.sample(HIGH);
    t.auto.onSample({ at: t.now + 2_000, accounts: {} });
    expect(t.auto.states.get(A)).toMatchObject({ overCount: 0, overSince: null });
    t.auto.forget(A);
    expect(t.auto.states.has(A)).toBe(false);
  });
});

// ---------------------------------------------------------------- restos da auditoria da rodada 3 (B1, B2, B3)

describe('B1: aviso de pressão de memória global no máximo 1× por minuto no app inteiro', () => {
  it('PressureGate', () => {
    const g = new PressureGate();
    expect(g.tryAcquire(1_000)).toBe(true);
    expect(g.tryAcquire(1_000 + PRESSURE_GAP_MS - 1)).toBe(false);
    expect(g.tryAcquire(1_000 + PRESSURE_GAP_MS)).toBe(true);
    expect(PRESSURE_GAP_MS).toBe(60_000);
  });

  it('lightOptimize sem pressão: só a coleta de lixo da conta', async () => {
    const { wc, calls } = fakeWc();
    await lightOptimize(wc, { pressure: false });
    expect(calls).toEqual([['attach', '1.3'], ['HeapProfiler.collectGarbage', {}], ['detach']]);
  });

  it('"Otimizar todas" em 3 contas: coleta em cada uma, pressão uma vez só; de novo depois de 60 s', async () => {
    const B = '223e4567-e89b-42d3-a456-426614174000';
    const C = '323e4567-e89b-42d3-a456-426614174000';
    const wcs = { [A]: fakeWc(), [B]: fakeWc(), [C]: fakeWc() };
    let now = 0;
    const opt = new Optimizer({
      getContents: (id) => wcs[id]?.wc ?? null,
      recreate: async () => {},
      measure: () => 100,
      sleep: async () => {},
      now: () => now,
    });
    for (const id of [A, B, C]) await opt.run(id, 'light', 'manual');
    const pressures = () => Object.values(wcs).flatMap((w) => w.calls).filter(([m]) => m === 'Memory.simulatePressureNotification').length;
    const gcs = () => Object.values(wcs).flatMap((w) => w.calls).filter(([m]) => m === 'HeapProfiler.collectGarbage').length;
    expect([gcs(), pressures()]).toEqual([3, 1]);
    now = 30_000;
    await opt.run(A, 'light', 'auto'); // automática também respeita a janela global
    expect([gcs(), pressures()]).toEqual([4, 1]);
    now = 61_000;
    await opt.run(B, 'light', 'manual');
    expect([gcs(), pressures()]).toEqual([5, 2]);
  });
});

describe('B3: intervalo mínimo entre otimizações manuais da mesma conta', () => {
  function setup() {
    let now = 0;
    const B = '223e4567-e89b-42d3-a456-426614174000';
    const opt = new Optimizer({
      getContents: (id) => fakeWc().wc,
      recreate: vi.fn(async () => {}),
      measure: () => 100,
      sleep: async () => {},
      now: () => now,
    });
    return { opt, B, tick: (ms) => (now += ms) };
  }

  it('light 10 s e full 30 s, com mensagem legível', async () => {
    expect(MANUAL_GAP_MS).toEqual({ light: 10_000, full: 30_000 });
    const t = setup();
    await t.opt.run(A, 'light');
    t.tick(4_000);
    await expect(t.opt.run(A, 'light')).rejects.toThrow('aguarde 6 s para otimizar esta conta de novo');
    await expect(t.opt.run(A, 'light')).rejects.toBeInstanceOf(OptimizeError);
    t.tick(6_000);
    await expect(t.opt.run(A, 'light')).resolves.toMatchObject({ mode: 'light' });
    await t.opt.run(A, 'full');
    t.tick(29_000);
    await expect(t.opt.run(A, 'full')).rejects.toThrow('aguarde 1 s para reiniciar esta conta de novo');
    expect(t.opt.manualWait(A, 'full')).toBe(1_000);
    t.tick(1_000);
    await expect(t.opt.run(A, 'full')).resolves.toMatchObject({ mode: 'full' });
  });

  it('light recusada (depurador ocupado) não conta para o intervalo; full conta mesmo falhando', async () => {
    let now = 0;
    let busyDbg = true;
    const opt = new Optimizer({
      getContents: () => fakeWc({ attached: busyDbg }).wc,
      recreate: async () => {
        throw new OptimizeError('falhou no meio');
      },
      measure: () => 100,
      sleep: async () => {},
      now: () => now,
    });
    await expect(opt.run(A, 'light')).rejects.toThrow(/depurador/);
    busyDbg = false;
    await expect(opt.run(A, 'light')).resolves.toBeTruthy();
    await expect(opt.run(A, 'full')).rejects.toThrow(/falhou no meio/);
    now = 5_000;
    await expect(opt.run(A, 'full')).rejects.toThrow(/aguarde 25 s/);
  });

  it('é por conta e por modo; a automática não é barrada; forget esquece', async () => {
    const t = setup();
    await t.opt.run(A, 'light');
    await expect(t.opt.run(t.B, 'light')).resolves.toBeTruthy(); // outra conta
    await expect(t.opt.run(A, 'full')).resolves.toBeTruthy(); // outro modo
    await expect(t.opt.run(A, 'light', 'auto')).resolves.toBeTruthy(); // automática tem seus próprios intervalos
    await expect(t.opt.run(A, 'light')).rejects.toThrow(/aguarde/);
    t.opt.forget(A);
    await expect(t.opt.run(A, 'light')).resolves.toBeTruthy();
  });
});

describe('B2: full automática decidida pelo processo do frame principal; teto de 3 em 24 h', () => {
  it('iframe de anúncio acima do limite: light sim, full nunca (com nota)', () => {
    const s = sim(500);
    // total 900 MB (página 300 + iframe 600): a página sozinha está abaixo do limite
    const acts = s.run(60 * 60_000, 900, { mainMB: 300 });
    expect(acts.length).toBeGreaterThan(0);
    expect(acts.every((a) => a.action === 'light')).toBe(true);
    expect(s.log.at(-1).note).toBe(NOTE_FRAMES);
  });

  it('memória oscilando em volta do limite (iframe aloca e libera): nunca reinicia', () => {
    const s = sim(500);
    // 40 s acima, 20 s abaixo, por 6 h; só o iframe oscila
    const acts = s.run(6 * 60 * 60_000, 0, (t) => ((t % 60_000) < 40_000 ? { ramMB: 900, mainMB: 350 } : { ramMB: 450, mainMB: 350 }));
    expect(acts.some((a) => a.action === 'full')).toBe(false);
  });

  it('memória oscilando na própria página: no máximo 3 full automáticas em 24 h, depois nota', () => {
    const s = sim(500);
    // acima por 3 min, abaixo por 13 min (a full "resolve" na conferência e a página volta a crescer)
    const wave = (t) => ((t % (16 * 60_000)) < 3 * 60_000 ? 900 : 300);
    const acts = [];
    while (s.now < 24 * 60 * 60_000 - 2_000) {
      const ram = wave(s.now + 2_000);
      const d = s.tick(ram, { mainMB: ram });
      if (d.action) acts.push({ at: s.now, action: d.action });
    }
    const fulls = acts.filter((a) => a.action === 'full');
    expect(fulls).toHaveLength(3);
    expect(s.log.some((d) => d.note === NOTE_FULL_CAP)).toBe(true);
    expect(NOTE_FULL_CAP).toBe('limite de reinícios automáticos atingido hoje');
    // 24 h depois da 1ª, volta a poder
    const later = [];
    while (s.now < fulls[0].at + AUTO.DAY_MS + 40 * 60_000) {
      const ram = wave(s.now + 2_000);
      const d = s.tick(ram, { mainMB: ram });
      if (d.action) later.push(d.action);
    }
    expect(later).toContain('full');
  });

  it('sem mainMB (amostra antiga): vale a RAM total, como antes', () => {
    const s = sim(500);
    expect(s.run(60_000, 800).map((a) => a.action)).toEqual(['light', 'full']);
  });

  it('a conferência da regra 3 também olha o frame principal', () => {
    const s = sim(500);
    s.run(36_000, 800, { mainMB: 800 }); // full em 36 s
    // depois da full a página ficou boa (300), mas um iframe segue pesado: não é "limite baixo demais"
    s.run(36_000 + AUTO.FULL_CHECK_MS + 10_000, 900, { mainMB: 300 });
    expect(s.state.pausedUntil).toBeNull();
    expect(s.log.some((d) => /precisa de mais/.test(d.note ?? ''))).toBe(false);
  });

  it('AutoOptimizer repassa mainMB da amostra', async () => {
    const runs = [];
    let now = 0;
    const auto = new AutoOptimizer({ run: async (id, mode) => runs.push(mode), setNote: () => {}, now: () => now });
    for (let i = 0; i < 40; i++) {
      now += 2_000;
      auto.onSample({ at: now, accounts: { [A]: { ramMB: 900, mainMB: 200, limitMB: 500 } } });
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(runs).toEqual(['light']);
  });

  it('resetLimit não zera o teto diário', () => {
    const auto = new AutoOptimizer({ run: async () => {}, setNote: () => {} });
    auto.states.set(A, { autoFulls: [1, 2, 3] });
    auto.resetLimit(A);
    expect(auto.states.get(A).autoFulls).toEqual([1, 2, 3]);
  });
});