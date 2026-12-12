// Otimização de memória por conta (contrato da rodada 3, docs/ARQUITETURA.md).
// - light: coleta de lixo + aviso de pressão de memória via wc.debugger (CDP), sem recarregar;
// - full: recria a view da conta na mesma partição (AccountManager.recreate).
// Política automática pura em `decideAuto`. Sem import do Electron: testado em test/optimizer.test.js.
import { IpcError, OPTIMIZE_MODES } from './ipc.js';

export class OptimizeError extends IpcError {}

/**
 * SEGURANÇA: únicos comandos CDP que o app envia, com parâmetros FIXOS. O depurador nunca lê a página,
 * cookies, rede nem armazenamento; é anexado só durante a otimização leve (e, desde a 1.3.0, enquanto o Modo jogo
 * congela a conta: LIFECYCLE_ALLOWLIST) e sempre desanexado.
 * Qualquer outro método é recusado em `sendAllowed` (e um teste garante que `.debugger` só aparece aqui).
 */
export const CDP_ALLOWLIST = Object.freeze({
  'HeapProfiler.collectGarbage': Object.freeze({}),
  'Memory.simulatePressureNotification': Object.freeze({ level: 'critical' }),
});
/** 1.3.0 — Modo jogo: o único outro comando, só com um destes dois estados (ver setLifecycle). */
const LIFECYCLE_METHOD = 'Page.setWebLifecycleState';
export const LIFECYCLE_ALLOWLIST = Object.freeze({ frozen: Object.freeze({ state: 'frozen' }), active: Object.freeze({ state: 'active' }) });
export const LIFECYCLE_STATES = Object.freeze(Object.keys(LIFECYCLE_ALLOWLIST));
export const LIGHT_STEPS = Object.freeze(['HeapProfiler.collectGarbage', 'Memory.simulatePressureNotification']);
/** Passo que vale para o app inteiro ("all processes"): limitado por `PressureGate` (auditoria rodada 3, B1). */
export const GLOBAL_STEP = 'Memory.simulatePressureNotification';
export const CDP_VERSION = '1.3';
export const LIGHT_TIMEOUT_MS = 10_000;
export const SETTLE_MS = 1_500; // espera antes de medir o "depois"
export const PRESSURE_GAP_MS = 60_000; // no máximo 1 aviso de pressão por minuto no app inteiro
/** Intervalo mínimo entre otimizações MANUAIS da mesma conta (auditoria rodada 3, B3). */
export const MANUAL_GAP_MS = Object.freeze({ light: 10_000, full: 30_000 });

/**
 * O ÚNICO envio de comando CDP do app: um método da CDP_ALLOWLIST com os parâmetros fixos dela, ou o ciclo de vida do
 * Modo jogo com um dos dois estados fixos de LIFECYCLE_ALLOWLIST. Qualquer outra coisa é recusada.
 */
function sendAllowed(dbg, method, lifecycle = null) {
  let params;
  if (method === LIFECYCLE_METHOD && lifecycle !== null && Object.hasOwn(LIFECYCLE_ALLOWLIST, lifecycle)) params = LIFECYCLE_ALLOWLIST[lifecycle];
  else if (!Object.hasOwn(CDP_ALLOWLIST, method)) throw new OptimizeError(`comando de depuração não permitido: ${method}`);
  else params = CDP_ALLOWLIST[method];
  return dbg.sendCommand(method, { ...params });
}

/**
 * Janela global do aviso de pressão de memória: o comando atinge todos os processos (GPU, UI, outras contas),
 * então só passa 1× a cada `gapMs` no app inteiro. A coleta de lixo da própria conta roda sempre.
 */
export class PressureGate {
  constructor({ gapMs = PRESSURE_GAP_MS } = {}) {
    this.gapMs = gapMs;
    this.lastAt = null;
  }

  /** true (e marca o horário) se o aviso global pode ser enviado agora. */
  tryAcquire(now) {
    if (this.lastAt != null && now - this.lastAt < this.gapMs) return false;
    this.lastAt = now;
    return true;
  }
}

/**
 * Otimização leve: anexa o depurador (só se ninguém estiver anexado), roda os passos da allowlist e
 * desanexa sempre (finally). Tempo máximo `timeoutMs`. Não recarrega a página.
 * `pressure: false` pula o passo global (`GLOBAL_STEP`): fica só a coleta de lixo da conta.
 */
export async function lightOptimize(wc, { timeoutMs = LIGHT_TIMEOUT_MS, pressure = true } = {}) {
  if (!wc || wc.isDestroyed()) throw new OptimizeError('a conta está desligada');
  const dbg = wc.debugger;
  if (dbg.isAttached()) throw new OptimizeError('o depurador desta conta já está em uso; tente mais tarde');
  let attached = false;
  let timer = null;
  try {
    dbg.attach(CDP_VERSION);
    attached = true;
    const steps = (async () => {
      for (const method of LIGHT_STEPS) {
        if (method === GLOBAL_STEP && !pressure) continue;
        await sendAllowed(dbg, method);
      }
    })();
    steps.catch(() => {}); // se o tempo estourar antes, a rejeição tardia não fica solta
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new OptimizeError(`a otimização passou de ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
    });
    await Promise.race([steps, timeout]);
  } catch (err) {
    if (err instanceof OptimizeError) throw err;
    throw new OptimizeError('não foi possível otimizar esta conta');
  } finally {
    clearTimeout(timer);
    try {
      if (attached && !wc.isDestroyed() && dbg.isAttached()) dbg.detach();
    } catch {}
  }
}

// ---------------------------------------------------------------- Modo jogo (1.3.0)

/**
 * SEGURANÇA: o Modo jogo (gamemode.js) congela e retoma a página da conta pelo ciclo de vida do Chromium. É o ÚNICO
 * outro comando CDP do app: um método, com `state` só 'frozen' ou 'active' (nada lê a página). O depurador fica
 * anexado só enquanto o Modo jogo está ligado e a conta participa do ciclo; nunca se anexa se outro (a otimização
 * leve, o DevTools) já estiver anexado.
 */
const lifecycleOwned = new WeakMap(); // webContents → ouvinte de 'detach' (só os que o Modo jogo anexou)

/** true se o depurador desta conta foi anexado pelo Modo jogo. */
export function lifecycleAttached(wc) {
  return Boolean(wc && !wc.isDestroyed() && lifecycleOwned.has(wc) && wc.debugger.isAttached());
}

/**
 * Anexa o depurador para o Modo jogo. false = outro já está anexado (otimização leve, DevTools) ou a conta fechou.
 * `onDetach(reason)` é chamado se a sessão cair sem ser por detachLifecycle (página fechada, DevTools aberto).
 */
export function attachLifecycle(wc, onDetach) {
  if (!wc || wc.isDestroyed()) return false;
  const dbg = wc.debugger;
  if (lifecycleOwned.has(wc) && dbg.isAttached()) return true;
  lifecycleOwned.delete(wc);
  if (dbg.isAttached()) return false;
  try {
    dbg.attach(CDP_VERSION);
  } catch {
    return false;
  }
  const handler = (_e, reason) => {
    dbg.removeListener?.('detach', handler);
    lifecycleOwned.delete(wc);
    onDetach?.(reason);
  };
  dbg.on?.('detach', handler);
  lifecycleOwned.set(wc, handler);
  return true;
}

/**
 * Congela ('frozen') ou retoma ('active') a página. Medido no Electron 45.6.2: com `backgroundThrottling: false`
 * o Chromium ignora o congelamento (a CPU não cai); por isso o estrangulamento é ligado só durante o congelamento
 * e desligado de novo logo depois de retomar (no ciclo "rodando" os timers do jogo seguem no ritmo normal).
 */
export async function setLifecycle(wc, state) {
  if (!LIFECYCLE_STATES.includes(state)) throw new OptimizeError(`estado de ciclo de vida inválido: ${state}`);
  if (!lifecycleAttached(wc)) return false;
  if (state === 'frozen') wc.setBackgroundThrottling(true);
  try {
    await sendAllowed(wc.debugger, LIFECYCLE_METHOD, state);
  } catch (err) {
    if (state === 'frozen' && !wc.isDestroyed()) wc.setBackgroundThrottling(false);
    throw err;
  } finally {
    if (state === 'active' && !wc.isDestroyed()) wc.setBackgroundThrottling(false);
  }
  return true;
}

/** Desanexa o depurador do Modo jogo (quem chama retoma a página antes). */
export function detachLifecycle(wc) {
  if (!wc || wc.isDestroyed()) return;
  const handler = lifecycleOwned.get(wc);
  if (!handler) return;
  lifecycleOwned.delete(wc);
  const dbg = wc.debugger;
  dbg.removeListener?.('detach', handler);
  try {
    if (dbg.isAttached()) dbg.detach();
  } catch {}
}

/**
 * A sessão do Modo jogo caiu com a página talvez congelada (ex.: DevTools aberto em desenvolvimento): anexa de novo
 * só para retomar e desanexa. false = não deu (outro anexado); o Chromium retoma a página ao abrir o DevTools.
 */
export async function rescueLifecycle(wc) {
  if (!wc || wc.isDestroyed()) return false;
  if (!attachLifecycle(wc)) {
    wc.setBackgroundThrottling(false);
    return false;
  }
  try {
    await setLifecycle(wc, 'active');
    return true;
  } catch {
    return false;
  } finally {
    detachLifecycle(wc);
  }
}

/**
 * Executa uma otimização (manual ou automática) e mede antes/depois.
 * deps: getContents(id) → webContents|null; recreate(id) → Promise; measure(id) → MB|null;
 * onResult(id, record); sleep(ms); now().
 */
export class Optimizer {
  constructor({
    getContents,
    recreate,
    measure,
    onResult,
    sleep,
    now = Date.now,
    settleMs = SETTLE_MS,
    timeoutMs = LIGHT_TIMEOUT_MS,
    pressureGate = new PressureGate(),
    manualGapMs = MANUAL_GAP_MS,
    hold = null,
  }) {
    // 1.3.0: hold(id) → Promise<release()>: o Modo jogo retoma a conta e solta o depurador durante a otimização
    this.hold = hold;
    this.getContents = getContents;
    this.recreate = recreate;
    this.measure = measure;
    this.onResult = onResult;
    this.sleep = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = now;
    this.settleMs = settleMs;
    this.timeoutMs = timeoutMs;
    this.pressureGate = pressureGate; // uma só para o app inteiro (B1)
    this.manualGapMs = manualGapMs;
    this.busy = new Set();
    this.lastRun = new Map(); // `${id}:${mode}` → início da última otimização (qualquer motivo)
  }

  isBusy(id) {
    return this.busy.has(id);
  }

  /** Milissegundos que faltam para uma otimização MANUAL `mode` desta conta ser aceita (0 = já pode). */
  manualWait(id, mode, now = this.now()) {
    const last = this.lastRun.get(`${id}:${mode}`);
    const gap = this.manualGapMs[mode] ?? 0;
    return last == null ? 0 : Math.max(0, last + gap - now);
  }

  /** Conta removida: esquece os horários. */
  forget(id) {
    for (const mode of OPTIMIZE_MODES) this.lastRun.delete(`${id}:${mode}`);
  }

  /** → { mode, beforeMB, afterMB }. Grava `lastOptimization` via onResult. */
  async run(id, mode, reason = 'manual') {
    if (!OPTIMIZE_MODES.includes(mode)) throw new OptimizeError('modo de otimização inválido');
    if (this.busy.has(id)) throw new OptimizeError('esta conta já está sendo otimizada');
    const wc = this.getContents(id);
    if (!wc) throw new OptimizeError('a conta está desligada');
    const now = this.now();
    if (reason === 'manual') {
      const wait = this.manualWait(id, mode, now);
      if (wait > 0) {
        const what = mode === 'light' ? 'otimizar' : 'reiniciar';
        throw new OptimizeError(`aguarde ${Math.ceil(wait / 1000)} s para ${what} esta conta de novo`);
      }
    }
    this.busy.add(id);
    // full conta do início (interrompe o jogo mesmo se falhar no meio); light só quando deu certo
    // (uma tentativa recusada, ex.: depurador ocupado, pode ser repetida na hora)
    if (mode === 'full') this.lastRun.set(`${id}:${mode}`, now);
    let release = null;
    try {
      // Modo jogo: a conta volta a rodar e o depurador fica livre até a otimização terminar
      if (this.hold) release = await this.hold(id);
      const beforeMB = this.measure(id);
      if (mode === 'light') {
        await lightOptimize(this.getContents(id) ?? wc, { timeoutMs: this.timeoutMs, pressure: this.pressureGate.tryAcquire(now) });
        this.lastRun.set(`${id}:${mode}`, now);
      } else await this.recreate(id);
      await this.sleep(this.settleMs);
      const afterMB = this.measure(id);
      const record = { at: this.now(), mode, reason, beforeMB, afterMB };
      this.onResult?.(id, record);
      return { mode, beforeMB, afterMB };
    } finally {
      this.busy.delete(id);
      try {
        release?.();
      } catch {}
    }
  }
}

// ---------------------------------------------------------------- política automática

export const AUTO = Object.freeze({
  SAMPLES: 3, // amostras seguidas acima do limite (3 × 2 s = 6 s)
  LIGHT_GAP_MS: 2 * 60_000, // entre duas light automáticas
  FULL_AFTER_LIGHT_MS: 30_000, // ainda acima 30 s depois da light → full
  IDLE_MS: 2 * 60_000, // sem clique/tecla na conta há 2 min para a full
  FULL_GAP_MS: 10 * 60_000, // entre duas full
  FULL_CHECK_MS: 2 * 60_000, // conferência depois da full
  TOO_LOW_PAUSE_MS: 30 * 60_000, // sem full automática depois de concluir que o limite é baixo demais
  MAX_FULLS_PER_DAY: 3, // teto de full automáticas por conta em 24 h (auditoria rodada 3, B2)
  DAY_MS: 24 * 60 * 60_000,
});

export const NOTE_IN_USE = 'aguardando você parar de usar esta conta';
export const NOTE_FULL_GAP = 'aguardando o intervalo de 10 min entre reinícios automáticos';
export const NOTE_FULL_CAP = 'limite de reinícios automáticos atingido hoje';
export const NOTE_FRAMES = 'a memória extra está em quadros de outros sites (anúncios): sem reinício automático';
export function noteTooLow(limitMB) {
  return `o jogo precisa de mais que ${limitMB} MB`;
}

export function initialAutoState() {
  return {
    overCount: 0, // amostras seguidas acima do limite (RAM total: página + iframes)
    mainOverCount: 0, // amostras seguidas com o processo do frame principal sozinho acima do limite
    overSince: null, // início da sequência atual acima do limite
    streakLightAt: null, // 1ª light desta sequência acima do limite (conta os 30 s da regra 2)
    lastLightAt: null,
    lastFullAt: null,
    autoFulls: [], // horários das full automáticas nas últimas 24 h (teto)
    fullCheckAt: null, // quando conferir se a full resolveu (regra 3)
    pausedUntil: null, // sem full automática até aqui (limite baixo demais)
    pauseLimitMB: null,
  };
}

/**
 * Política pura. Recebe o estado anterior da conta e a amostra atual; devolve
 * { action: 'light'|'full'|null, state, note: string|null }.
 * 1. 3 amostras seguidas acima → light, se a última light foi há ≥ 2 min.
 * 2. Acima sem parar desde a 1ª light da sequência e 30 s depois dela → full, se não houve clique/tecla nos últimos 2 min
 *    (senão NOTE_IN_USE) e se a última full foi há ≥ 10 min.
 * 3. 2 min depois de uma full, ainda acima (3 amostras) → limite baixo demais: noteTooLow(N) e sem full
 *    automática por 30 min. Até a conferência, nenhuma ação automática na conta.
 * B2 (auditoria rodada 3): `ramMB` (página + iframes) decide a light; a full (e a conferência da regra 3) só
 * olha `mainMB`, o processo do frame principal — um iframe de anúncio não consegue forçar reinícios. Sem
 * `mainMB` vale `ramMB`. No máximo AUTO.MAX_FULLS_PER_DAY full automáticas por conta em 24 h (NOTE_FULL_CAP).
 */
export function decideAuto(prev, { now, ramMB, limitMB, lastInputAt = null, mainMB }) {
  const s = { ...initialAutoState(), ...prev };
  s.autoFulls = (s.autoFulls ?? []).filter((t) => now - t < AUTO.DAY_MS);
  if (limitMB == null || typeof ramMB !== 'number') {
    return { action: null, state: { ...s, overCount: 0, mainOverCount: 0, overSince: null, streakLightAt: null, fullCheckAt: null }, note: null };
  }
  const over = ramMB > limitMB;
  const mainOver = (typeof mainMB === 'number' ? mainMB : ramMB) > limitMB;
  if (over) {
    s.overCount += 1;
    s.overSince ??= now;
  } else {
    s.overCount = 0;
    s.overSince = null;
    s.streakLightAt = null;
  }
  s.mainOverCount = over && mainOver ? s.mainOverCount + 1 : 0;
  const sustained = s.overCount >= AUTO.SAMPLES;
  const mainSustained = s.mainOverCount >= AUTO.SAMPLES;
  if (s.pausedUntil != null && now >= s.pausedUntil) {
    s.pausedUntil = null;
    s.pauseLimitMB = null;
  }
  const paused = s.pausedUntil != null;
  let note = paused ? noteTooLow(s.pauseLimitMB ?? limitMB) : null;

  // regra 3: depois de uma full, espera a página assentar e confere
  if (s.fullCheckAt != null) {
    if (now < s.fullCheckAt) return { action: null, state: s, note };
    if (mainSustained) {
      s.fullCheckAt = null;
      s.pausedUntil = now + AUTO.TOO_LOW_PAUSE_MS;
      s.pauseLimitMB = limitMB;
      return { action: null, state: s, note: noteTooLow(limitMB) };
    }
    if (over && mainOver) return { action: null, state: s, note }; // acima há pouco: espera confirmar
    s.fullCheckAt = null; // a full resolveu (o que sobrar é dos iframes: só light)
  }
  if (!sustained) return { action: null, state: s, note };

  // regra 2: a light não bastou
  // (lights repetidas na mesma sequência não reiniciam os 30 s: a 1ª já mostrou que não basta)
  const lightFailed = s.streakLightAt != null && now - s.streakLightAt >= AUTO.FULL_AFTER_LIGHT_MS;
  if (lightFailed && !paused) {
    if (!mainSustained) {
      note = NOTE_FRAMES;
    } else if (lastInputAt != null && now - lastInputAt < AUTO.IDLE_MS) {
      note = NOTE_IN_USE;
    } else if (s.autoFulls.length >= AUTO.MAX_FULLS_PER_DAY) {
      note = NOTE_FULL_CAP;
    } else if (s.lastFullAt != null && now - s.lastFullAt < AUTO.FULL_GAP_MS) {
      note = NOTE_FULL_GAP;
    } else {
      s.lastFullAt = now;
      s.autoFulls = [...s.autoFulls, now];
      s.fullCheckAt = now + AUTO.FULL_CHECK_MS;
      s.overCount = 0;
      s.mainOverCount = 0;
      s.overSince = null;
      s.streakLightAt = null;
      return { action: 'full', state: s, note: null };
    }
  }

  // regra 1: light
  if (s.lastLightAt == null || now - s.lastLightAt >= AUTO.LIGHT_GAP_MS) {
    s.lastLightAt = now;
    s.streakLightAt ??= now;
    return { action: 'light', state: s, note };
  }
  return { action: null, state: s, note };
}

/**
 * Liga a política às amostras do ResourceMonitor.
 * deps: run(id, mode, 'auto') → Promise (Optimizer.run); isBusy(id); setNote(id, note|null); now().
 */
export class AutoOptimizer {
  constructor({ run, isBusy = () => false, setNote, now = Date.now }) {
    this.run = run;
    this.isBusy = isBusy;
    this.setNote = setNote;
    this.now = now;
    this.states = new Map();
    this.lastInput = new Map();
    this.errors = new Map(); // falha da última ação automática (mostrada até a próxima dar certo)
  }

  /** Clique ou tecla do usuário dentro da conta. */
  noteInput(id, at = this.now()) {
    this.lastInput.set(id, at);
  }

  /** Otimização manual conta para os intervalos da automática. */
  recordManual(id, mode, at = this.now()) {
    const s = { ...initialAutoState(), ...this.states.get(id) };
    if (mode === 'light') {
      s.lastLightAt = at;
      if (s.overSince != null) s.streakLightAt ??= at; // já estava acima: a light manual conta para a regra 2
    }
    if (mode === 'full') s.lastFullAt = at;
    this.states.set(id, s);
  }

  /** O usuário mudou o limite: recomeça a contagem e tira a pausa/nota (mantém os intervalos). */
  resetLimit(id) {
    const prev = this.states.get(id);
    // o teto diário de full automáticas também fica (não é zerado mexendo no limite)
    this.states.set(id, {
      ...initialAutoState(),
      lastLightAt: prev?.lastLightAt ?? null,
      lastFullAt: prev?.lastFullAt ?? null,
      autoFulls: prev?.autoFulls ?? [],
    });
    this.errors.delete(id);
    this.setNote?.(id, null);
  }

  forget(id) {
    this.states.delete(id);
    this.lastInput.delete(id);
    this.errors.delete(id);
  }

  onSample(snap) {
    const now = snap?.at ?? this.now();
    const accounts = snap?.accounts ?? {};
    for (const [id, m] of Object.entries(accounts)) {
      if (this.isBusy(id)) continue; // otimização em andamento: a amostra não vale
      const { action, state, note } = decideAuto(this.states.get(id), {
        now,
        ramMB: m.ramMB,
        mainMB: m.mainMB,
        limitMB: m.limitMB,
        lastInputAt: this.lastInput.get(id) ?? null,
      });
      this.states.set(id, state);
      this.setNote?.(id, note ?? this.errors.get(id) ?? null);
      if (!action) continue;
      Promise.resolve()
        .then(() => this.run(id, action, 'auto'))
        .then(
          () => this.errors.delete(id),
          (err) => {
            const msg = `otimização automática falhou: ${err?.message ?? 'erro'}`;
            this.errors.set(id, msg);
            this.setNote?.(id, msg);
          },
        );
    }
    // contas desligadas: a sequência acima do limite recomeça quando voltarem
    for (const [id, s] of this.states) {
      if (!(id in accounts) && (s.overCount || s.overSince)) {
        this.states.set(id, { ...s, overCount: 0, mainOverCount: 0, overSince: null, streakLightAt: null });
      }
    }
  }
}
