// Medição de RAM e CPU por conta (contrato da rodada 3, docs/ARQUITETURA.md).
// Sem import do Electron: quem usa injeta `app.getAppMetrics` e os webContents. Só lê números de
// processos do próprio app; nada de rede e nada do conteúdo das páginas.

export const SAMPLE_MS = 2_000;
export const WARN_RATIO = 0.8;

/** Memória de um processo em KB: privateBytes (só existe no Windows) ou, senão, workingSetSize. */
export function processMemoryKB(metric) {
  const mem = metric?.memory ?? {};
  const kb = typeof mem.privateBytes === 'number' ? mem.privateBytes : mem.workingSetSize;
  return typeof kb === 'number' && Number.isFinite(kb) && kb > 0 ? kb : 0;
}

function processCpu(metric) {
  const cpu = metric?.cpu?.percentCPUUsage;
  return typeof cpu === 'number' && Number.isFinite(cpu) && cpu > 0 ? cpu : 0;
}

/** `warn` a partir de 80% do limite, `over` acima do limite; sem limite é sempre `ok`. */
export function memLevel(ramMB, limitMB) {
  if (limitMB == null) return 'ok';
  if (ramMB > limitMB) return 'over';
  if (ramMB >= limitMB * WARN_RATIO) return 'warn';
  return 'ok';
}

function totals(list, cores) {
  let kb = 0;
  let cpu = 0;
  for (const m of list) {
    kb += processMemoryKB(m);
    cpu += processCpu(m);
  }
  // percentCPUUsage é % de um núcleo: dividido pelos núcleos vira % da máquina inteira
  return { ramMB: Math.round(kb / 1024), cpu: Math.round((cpu / cores) * 10) / 10 };
}

/**
 * Função pura do contrato: junta `app.getAppMetrics()` por conta.
 * - metrics: [{ pid, cpu: { percentCPUUsage }, memory: { workingSetSize, privateBytes? } }] (KB);
 * - pidsById: { [id]: number[] } — processos da conta (frame principal + iframes), repetidos ou não;
 * - cores: núcleos lógicos da máquina; limits: { [id]: number|null }.
 * Cada processo conta uma vez só por conta, mesmo que apareça em vários frames.
 * - mainPids: { [id]: number } — processo do frame principal. Vira `mainMB` (só ele decide a otimização
 *   completa automática; auditoria rodada 3, B2). Sem ele, `mainMB` é null.
 */
export function aggregate(metrics, pidsById, cores, limits = {}, at = Date.now(), mainPids = {}) {
  const list = Array.isArray(metrics) ? metrics : [];
  const n = Number.isFinite(cores) && cores >= 1 ? cores : 1;
  const byPid = new Map(list.map((m) => [m.pid, m]));
  const accounts = {};
  for (const [id, pids] of Object.entries(pidsById ?? {})) {
    const own = [...new Set(pids ?? [])].map((pid) => byPid.get(pid)).filter(Boolean);
    const limitMB = limits?.[id] ?? null;
    const t = totals(own, n);
    const main = byPid.get(mainPids?.[id]);
    const mainMB = main ? Math.round(processMemoryKB(main) / 1024) : null;
    accounts[id] = { ...t, mainMB, limitMB, level: memLevel(t.ramMB, limitMB) };
  }
  return { at, cores: n, app: totals(list, n), accounts };
}

/**
 * Processos de um webContents de conta: o da página e os dos iframes de outros sites
 * (`mainFrame.framesInSubtree[].osProcessId`), sem repetição. Tolerante a página destruída.
 */
export function collectPids(wc) {
  if (!wc || wc.isDestroyed?.()) return [];
  const out = new Set();
  const add = (pid) => {
    if (Number.isInteger(pid) && pid > 0) out.add(pid);
  };
  try {
    add(wc.getOSProcessId());
  } catch {}
  try {
    for (const frame of wc.mainFrame?.framesInSubtree ?? []) add(frame.osProcessId);
  } catch {}
  return [...out];
}

/** Processo do frame principal (ou null). */
export function mainPid(wc) {
  if (!wc || wc.isDestroyed?.()) return null;
  try {
    const pid = wc.getOSProcessId();
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Amostrador periódico.
 * - getMetrics(): como app.getAppMetrics();
 * - getContents(): iterável de [id, webContents] das contas ligadas;
 * - getLimits(): { [id]: memLimitMB|null };
 * - onSample(snapshot): recebe o resultado de `aggregate` a cada `intervalMs`.
 */
export class ResourceMonitor {
  constructor({ getMetrics, getContents, getLimits, cores, onSample, intervalMs = SAMPLE_MS, now = Date.now }) {
    this.getMetrics = getMetrics;
    this.getContents = getContents;
    this.getLimits = getLimits ?? (() => ({}));
    this.cores = cores;
    this.onSample = onSample;
    this.intervalMs = intervalMs;
    this.now = now;
    this.timer = null;
    this.last = null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.sample(), this.intervalMs);
    this.timer.unref?.(); // a amostragem nunca segura o processo vivo
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  get running() {
    return this.timer !== null;
  }

  pidsById(only = null) {
    return this.processes(only).pids;
  }

  /** { pids: { [id]: number[] }, main: { [id]: number|null } } das contas ligadas (ou só de `only`). */
  processes(only = null) {
    const pids = {};
    const main = {};
    for (const [id, wc] of this.getContents() ?? []) {
      if (only !== null && id !== only) continue;
      pids[id] = collectPids(wc);
      main[id] = mainPid(wc);
    }
    return { pids, main };
  }

  sample() {
    let snap;
    try {
      const { pids, main } = this.processes();
      snap = aggregate(this.getMetrics(), pids, this.cores, this.getLimits(), this.now(), main);
    } catch {
      return null; // medição é informativa: uma falha aqui nunca derruba o app
    }
    this.last = snap;
    try {
      this.onSample?.(snap);
    } catch {}
    return snap;
  }

  /** RAM atual (MB) de uma conta, medida na hora (antes/depois de uma otimização). null se desligada. */
  measure(id) {
    try {
      const snap = aggregate(this.getMetrics(), this.pidsById(id), this.cores, {}, this.now());
      return snap.accounts[id]?.ramMB ?? null;
    } catch {
      return null;
    }
  }
}
