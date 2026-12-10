import { describe, it, expect, vi, afterEach } from 'vitest';
import { ResourceMonitor, aggregate, collectPids, memLevel, processMemoryKB, SAMPLE_MS } from '../src/main/resources.js';

const A = '123e4567-e89b-42d3-a456-426614174000';
const B = '223e4567-e89b-42d3-a456-426614174000';

/** Processo no formato de app.getAppMetrics() (memória em KB). */
function proc(pid, { mb = 0, privMB, cpu = 0, type = 'Tab' } = {}) {
  const memory = { workingSetSize: mb * 1024, peakWorkingSetSize: mb * 1024 };
  if (privMB !== undefined) memory.privateBytes = privMB * 1024;
  return { pid, type, cpu: { percentCPUUsage: cpu, idleWakeupsPerSecond: 0 }, memory };
}

describe('aggregate (contrato da rodada 3)', () => {
  const metrics = [
    proc(1, { mb: 150, privMB: 120, cpu: 4, type: 'Browser' }),
    proc(2, { mb: 300, privMB: 250, cpu: 2, type: 'GPU' }),
    proc(10, { mb: 500, privMB: 400, cpu: 16 }), // conta A, página
    proc(11, { mb: 100, privMB: 80, cpu: 8 }), // conta A, iframe de outro site
    proc(20, { mb: 900, privMB: 700, cpu: 1.6 }), // conta B
  ];

  it('soma processos distintos de cada conta (pid repetido conta uma vez)', () => {
    const out = aggregate(metrics, { [A]: [10, 11, 10, 11], [B]: [20] }, 8, {}, 123);
    expect(out.at).toBe(123);
    expect(out.cores).toBe(8);
    expect(out.accounts[A].ramMB).toBe(480); // 400 + 80 (privateBytes)
    expect(out.accounts[A].cpu).toBe(3); // (16 + 8) / 8
    expect(out.accounts[B].ramMB).toBe(700);
    expect(out.accounts[B].cpu).toBe(0.2); // 1,6 / 8, 1 casa
  });

  it('app = todos os processos (inclui principal e GPU)', () => {
    const out = aggregate(metrics, {}, 4);
    expect(out.app.ramMB).toBe(120 + 250 + 400 + 80 + 700);
    expect(out.app.cpu).toBe(Math.round(((4 + 2 + 16 + 8 + 1.6) / 4) * 10) / 10);
    expect(out.accounts).toEqual({});
  });

  it('sem privateBytes (fora do Windows) usa workingSetSize', () => {
    expect(processMemoryKB(proc(1, { mb: 10 }))).toBe(10 * 1024);
    expect(processMemoryKB(proc(1, { mb: 10, privMB: 6 }))).toBe(6 * 1024);
    expect(processMemoryKB({})).toBe(0);
    expect(processMemoryKB({ memory: { workingSetSize: NaN } })).toBe(0);
  });

  it('level: ok / warn (≥ 80%) / over (> limite); sem limite = ok', () => {
    const out = aggregate(metrics, { [A]: [10, 11], [B]: [20] }, 8, { [A]: 600, [B]: 512 });
    expect(out.accounts[A]).toMatchObject({ ramMB: 480, limitMB: 600, level: 'warn' }); // 480 = 80%
    expect(out.accounts[B]).toMatchObject({ limitMB: 512, level: 'over' });
    expect(memLevel(479, 600)).toBe('ok');
    expect(memLevel(600, 600)).toBe('warn');
    expect(memLevel(601, 600)).toBe('over');
    expect(memLevel(99999, null)).toBe('ok');
    expect(aggregate(metrics, { [A]: [10] }, 8).accounts[A]).toMatchObject({ limitMB: null, level: 'ok' });
  });

  it('conta sem processo conhecido (ainda carregando) = 0 MB; entradas estranhas não quebram', () => {
    const out = aggregate(metrics, { [A]: [], [B]: [999] }, 8);
    expect(out.accounts[A]).toEqual({ ramMB: 0, cpu: 0, mainMB: null, limitMB: null, level: 'ok' });
    expect(out.accounts[B].ramMB).toBe(0);
    expect(aggregate(null, null, 0)).toMatchObject({ cores: 1, app: { ramMB: 0, cpu: 0 }, accounts: {} });
  });

  it('B2: mainMB = só o processo do frame principal (iframes ficam de fora)', () => {
    const out = aggregate(metrics, { [A]: [10, 11], [B]: [20] }, 8, {}, 1, { [A]: 10, [B]: 999 });
    expect(out.accounts[A]).toMatchObject({ ramMB: 480, mainMB: 400 });
    expect(out.accounts[B]).toMatchObject({ ramMB: 700, mainMB: null }); // pid desconhecido
  });
});

describe('mainPid', () => {
  it('pid do frame principal, tolerante a página destruída ou erro', async () => {
    const { mainPid } = await import('../src/main/resources.js');
    expect(mainPid({ isDestroyed: () => false, getOSProcessId: () => 7 })).toBe(7);
    expect(mainPid({ isDestroyed: () => true, getOSProcessId: () => 7 })).toBeNull();
    expect(mainPid({ isDestroyed: () => false, getOSProcessId: () => 0 })).toBeNull();
    expect(mainPid({ isDestroyed: () => false, getOSProcessId: () => { throw new Error('x'); } })).toBeNull();
    expect(mainPid(null)).toBeNull();
  });
});

describe('collectPids', () => {
  const wc = (pid, frames, destroyed = false) => ({
    isDestroyed: () => destroyed,
    getOSProcessId: () => pid,
    mainFrame: { framesInSubtree: frames.map((osProcessId) => ({ osProcessId })) },
  });

  it('página + iframes, sem repetição, só pids válidos', () => {
    expect(collectPids(wc(10, [10, 11, 11, 0, -1]))).toEqual([10, 11]);
  });

  it('página destruída ou sem frame', () => {
    expect(collectPids(wc(10, [10], true))).toEqual([]);
    expect(collectPids(null)).toEqual([]);
    expect(collectPids({ isDestroyed: () => false, getOSProcessId: () => 7, mainFrame: null })).toEqual([7]);
    const broken = {
      isDestroyed: () => false,
      getOSProcessId: () => {
        throw new Error('x');
      },
      get mainFrame() {
        throw new Error('y');
      },
    };
    expect(collectPids(broken)).toEqual([]);
  });
});

describe('ResourceMonitor', () => {
  afterEach(() => vi.useRealTimers());

  function setup() {
    const contents = new Map([
      [A, { isDestroyed: () => false, getOSProcessId: () => 10, mainFrame: { framesInSubtree: [{ osProcessId: 10 }] } }],
    ]);
    const samples = [];
    let metrics = [proc(1, { privMB: 100 }), proc(10, { privMB: 300, cpu: 8 })];
    const mon = new ResourceMonitor({
      getMetrics: () => metrics,
      getContents: () => contents.entries(),
      getLimits: () => ({ [A]: 256 }),
      cores: 4,
      onSample: (s) => samples.push(s),
    });
    return { mon, samples, contents, setMetrics: (m) => (metrics = m) };
  }

  it(`amostra a cada ${SAMPLE_MS} ms e para quando pedido`, () => {
    vi.useFakeTimers();
    const { mon, samples } = setup();
    mon.start();
    mon.start(); // idempotente
    vi.advanceTimersByTime(SAMPLE_MS * 3);
    expect(samples).toHaveLength(3);
    expect(samples[0].accounts[A]).toMatchObject({ ramMB: 300, cpu: 2, limitMB: 256, level: 'over' });
    expect(samples[0].app.ramMB).toBe(400);
    mon.stop();
    expect(mon.running).toBe(false);
    vi.advanceTimersByTime(SAMPLE_MS * 5);
    expect(samples).toHaveLength(3);
  });

  it('measure mede uma conta na hora; conta desligada = null', () => {
    const { mon, setMetrics } = setup();
    expect(mon.measure(A)).toBe(300);
    setMetrics([proc(10, { privMB: 50 })]);
    expect(mon.measure(A)).toBe(50);
    expect(mon.measure(B)).toBeNull();
  });

  it('falha de medição não derruba nada', () => {
    const { mon, samples } = setup();
    mon.getMetrics = () => {
      throw new Error('falhou');
    };
    expect(mon.sample()).toBeNull();
    expect(mon.measure(A)).toBeNull();
    expect(samples).toHaveLength(0);
  });
});
