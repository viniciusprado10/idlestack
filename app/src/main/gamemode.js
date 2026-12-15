// 🎮 Modo jogo (1.3.0): libera processador e placa de vídeo para outro jogo/programa enquanto o IdleStack fica em
// segundo plano. Três medidas, todas desfeitas ao sair do modo:
// 1. CPU — as contas de jogo são congeladas e retomadas em ciclos (padrão 2 s congelada / 1 s rodando) pelo ciclo de
//    vida do Chromium (método CDP Page.setWebLifecycleState, via optimizer.js: único método, estado fixo). Cada conta tem o
//    ciclo deslocado (desencontrado), para não acordarem todas no mesmo instante. Jogo que conta o tempo pelo relógio
//    (Date.now) recupera o atraso ao retomar.
// 2. Placa de vídeo — estacionadas (janela minimizada/na bandeja), as contas ficam invisíveis e o Chromium para de
//    desenhar (o requestAnimationFrame cai para ~1/s); ver AccountManager.present.
// 3. Prioridade — os processos das contas e das lives ficam com prioridade "abaixo do normal" no Windows.
// Lives (janela Lives e contas "Live (Kick)") nunca congelam nem param de desenhar: os pontos dependem do vídeo
// andando; só a prioridade baixa. Conta marcada "Rodar sempre normal" fica fora de tudo.
// 1.3.3: jogo cuja conexão com o servidor cai em ciclo (o servidor desiste da página congelada e o jogo reconecta sem
// parar, até recarregar na tela de login) sai sozinho do congelamento: RECONNECT_LIMIT conexões abertas em
// RECONNECT_WINDOW_MS enquanto a conta está no ciclo. Continua sem desenhar e com prioridade baixa (não derrubam
// conexão) até fechar o IdleStack.
// Lógica pura + controlador com dependências injetadas: testado em test/gamemode.test.js sem Electron.
import os from 'node:os';
import { attachLifecycle, detachLifecycle, rescueLifecycle, setLifecycle } from './optimizer.js';
import { GAME_MODE_DEFAULTS, GAME_MODE_SHORTCUT, FROZEN_SEC_MAX, FROZEN_SEC_MIN, RUN_SEC_MAX, RUN_SEC_MIN, isFrozenSec, isRunSec, sanitizeGameMode } from '../shared/game-mode.js';

export { GAME_MODE_DEFAULTS, GAME_MODE_SHORTCUT, FROZEN_SEC_MAX, FROZEN_SEC_MIN, RUN_SEC_MAX, RUN_SEC_MIN, isFrozenSec, isRunSec, sanitizeGameMode };

export const TICK_MS = 100; // resolução do ciclo
export const PRIORITY_MS = 2_000; // a cada quanto a prioridade dos processos é conferida
export const INPUT_GRACE_MS = 10_000; // clique/tecla numa conta: ela roda normal por 10 s
export const WAKE_TIMEOUT_MS = 1_000; // retomar uma conta antes de fechá-la: no máximo isso de espera
export const DETACH_PAUSE_MS = 5_000; // a sessão do depurador caiu (DevTools): espera antes de anexar de novo
export const LOW_PRIORITY = os.constants.priority.PRIORITY_BELOW_NORMAL;
export const RECONNECT_LIMIT = 4; // conexões abertas pela página do jogo enquanto congela em ciclo...
export const RECONNECT_WINDOW_MS = 60_000; // ...dentro desta janela: a conexão está caindo por causa do congelamento
export const RECONNECT_GAP_MS = 1_000; // conexões quase simultâneas (várias abertas no mesmo carregamento) contam uma vez

/**
 * Registra uma conexão em `times` (instantes já contados) e diz se passou do limite. Devolve a lista nova
 * (só os instantes dentro da janela) e `trouble`.
 */
export function countReconnect(times, now, { limit = RECONNECT_LIMIT, windowMs = RECONNECT_WINDOW_MS, gapMs = RECONNECT_GAP_MS } = {}) {
  const recent = (times ?? []).filter((t) => now - t < windowMs && t <= now);
  if (recent.length && now - recent[recent.length - 1] < gapMs) return { times: recent, trouble: recent.length >= limit };
  recent.push(now);
  return { times: recent, trouble: recent.length >= limit };
}

/** Fase do ciclo: os primeiros `runMs` de cada período rodando, o resto congelada. */
export function cyclePhase(elapsedMs, offsetMs, frozenMs, runMs) {
  const period = frozenMs + runMs;
  if (!(period > 0) || !(frozenMs > 0)) return 'active';
  const p = (((elapsedMs + offsetMs) % period) + period) % period;
  return p < runMs ? 'active' : 'frozen';
}

/** Desencontro: a conta `index` de `count` começa o ciclo deslocada de período × index / count. */
export function staggerOffset(index, count, periodMs) {
  return count > 0 && index >= 0 ? Math.round((index * periodMs) / count) : 0;
}

/** 'live' (janela Lives ou conta "Live (Kick)"), 'normal' (marcada "Rodar sempre normal") ou 'game'. */
export function targetRole(t) {
  if (t?.kind === 'live' || t?.acc?.kind === 'live') return 'live';
  if (t?.acc?.alwaysNormal === true) return 'normal';
  return 'game';
}

/**
 * O que o Modo jogo faz com cada conta: { freeze (entra no ciclo), noPaint (para de desenhar se não estiver à vista),
 * lowPriority }. Conta de jogo sai do ciclo enquanto a otimização a segura (`held`), logo depois de um clique/tecla
 * (`inUse`), com o DevTools aberto ou logo depois de a sessão do depurador cair (`blocked`), e de vez se a conexão
 * do jogo não aguenta o congelamento (`exempt`, 1.3.3).
 */
export function planTarget({ role, held = false, inUse = false, devtools = false, blocked = false, exempt = false }) {
  if (role === 'normal') return { freeze: false, noPaint: false, lowPriority: false };
  if (role === 'live') return { freeze: false, noPaint: false, lowPriority: true };
  return { freeze: !held && !inUse && !devtools && !blocked && !exempt, noPaint: true, lowPriority: true };
}

/** Liga sozinho ao esconder (se a opção estiver ligada); desliga ao voltar só se foi ligado sozinho. */
export function autoDecision({ auto, hidden, on, by }) {
  if (hidden && auto && !on) return 'on';
  if (!hidden && on && by === 'auto') return 'off';
  return null;
}

/** Resolve com a promessa ou depois de `ms` (uma página presa não trava o fechamento). */
function withTimeout(promise, ms) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
    Promise.resolve(promise)
      .catch(() => {})
      .finally(() => {
        clearTimeout(t);
        resolve();
      });
  });
}

/**
 * deps:
 * - listTargets(): [{ id, kind: 'account'|'live', acc?, wc }] — contas ligadas e lives abertas agora;
 * - getSettings(): { auto, frozenSec, runSec }; isPaused();
 * - pidsOf(wc): pids dos processos da página (quadro principal e iframes); appPids(): pids vivos do app;
 * - setNoPaint(on): contas estacionadas param/voltam a desenhar; reshow(id): a view à vista volta a desenhar
 *   depois de retomar (o congelamento esconde a página para o compositor);
 * - onExempt(id, { count, seconds }): a conta saiu do congelamento porque a conexão do jogo ficou caindo (1.3.3);
 * - onChange(); lifecycle/priority/isDevTools/now: trocados nos testes.
 */
export class GameModeController {
  constructor({
    listTargets,
    getSettings,
    isPaused = () => false,
    pidsOf = () => [],
    appPids = null,
    setNoPaint = () => {},
    reshow = () => {},
    onExempt = () => {},
    onChange = () => {},
    lifecycle = { attach: attachLifecycle, set: setLifecycle, detach: detachLifecycle, rescue: rescueLifecycle },
    priority = { get: (pid) => os.getPriority(pid), set: (pid, p) => os.setPriority(pid, p) },
    isDevTools = (wc) => wc?.isDevToolsOpened?.() === true,
    now = Date.now,
    tickMs = TICK_MS,
  }) {
    Object.assign(this, { listTargets, getSettings, isPaused, pidsOf, appPids, setNoPaint, reshow, onExempt, onChange, lifecycle, priority, isDevTools, now, tickMs });
    this.on = false;
    this.by = null; // 'manual' | 'auto'
    this.epoch = 0;
    this.timer = null;
    this.entries = new Map(); // id → { id, wc, role, state: 'active'|'frozen', attached, queued, chain, blockedUntil }
    this.releasing = new Map(); // id → promessa de retomada em andamento (fechar a conta espera por ela)
    this.held = new Map(); // id → quantas otimizações seguram a conta
    this.inputAt = new Map();
    this.connections = new Map(); // id → instantes das conexões abertas enquanto a conta estava no ciclo
    this.exempt = new Set(); // 1.3.3: contas cuja conexão não aguenta o congelamento (até fechar o app)
    this.lowered = new Map(); // pid → prioridade original
    this.lastPriorityAt = -Infinity;
    this.errors = []; // últimas falhas (diagnóstico/e2e)
  }

  settings() {
    return sanitizeGameMode(this.getSettings?.());
  }

  info() {
    let frozen = 0;
    let cycling = 0;
    for (const e of this.entries.values()) {
      if (e.role === 'game' && !this.exempt.has(e.id)) cycling++;
      if (e.state === 'frozen') frozen++;
    }
    return { on: this.on, by: this.by, frozen, cycling, settings: this.settings() };
  }

  /** Estado detalhado (diagnóstico/e2e). */
  snapshot() {
    return {
      ...this.info(),
      entries: [...this.entries.values()].map((e) => ({ id: e.id, role: e.role, state: e.state, attached: e.attached })),
      exempt: [...this.exempt],
      lowered: [...this.lowered.keys()],
      errors: this.errors.slice(-5),
    };
  }

  note(err) {
    this.errors.push(String(err?.message ?? err));
    if (this.errors.length > 20) this.errors.shift();
  }

  /** Liga. `by`: 'manual' (botão, atalho, bandeja) ou 'auto' (minimizou/foi para a bandeja). */
  enable(by = 'manual') {
    if (this.on) {
      if (by === 'manual') this.by = 'manual'; // ligado sozinho e confirmado pelo usuário: não desliga ao voltar
      this.onChange();
      return false;
    }
    this.on = true;
    this.by = by;
    this.epoch = this.now();
    this.lastPriorityAt = -Infinity;
    this.setNoPaint(true);
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.timer.unref?.();
    this.tick();
    this.onChange();
    return true;
  }

  /** Desliga: todas as contas voltam a 'active' na hora, depurador solto, prioridade original. */
  async disable() {
    if (!this.on) return false;
    this.on = false;
    this.by = null;
    clearInterval(this.timer);
    this.timer = null;
    this.setNoPaint(false);
    const done = this.releaseAll();
    this.onChange();
    await done;
    this.onChange();
    return true;
  }

  toggle() {
    return this.on ? this.disable() : this.enable('manual');
  }

  /** Janela principal escondida/minimizada (true) ou de volta (false). */
  autoSync(hidden) {
    const d = autoDecision({ auto: this.settings().auto, hidden, on: this.on, by: this.by });
    if (d === 'on') this.enable('auto');
    else if (d === 'off') this.disable().catch((err) => this.note(err));
  }

  /** Configuração mudou: o ciclo novo vale já (o desencontro recomeça). */
  settingsChanged() {
    if (this.on) this.epoch = this.now();
    this.onChange();
  }

  /** Conta em ciclo neste momento (os detectores de "travou" e a otimização automática ignoram). */
  cycling(id) {
    return this.on && this.entries.get(id)?.role === 'game' && !this.exempt.has(id);
  }

  /**
   * 1.3.3: a página do jogo abriu uma conexão (WebSocket). Em ciclo, conexões repetidas querem dizer que o servidor
   * derruba a página congelada: a conta sai do congelamento (retoma na hora) e fica sem desenhar e com prioridade baixa.
   * → true se a conta acabou de ser liberada.
   */
  noteConnection(id) {
    if (!this.cycling(id)) return false;
    const now = this.now();
    const { times, trouble } = countReconnect(this.connections.get(id), now);
    if (!trouble) {
      this.connections.set(id, times);
      return false;
    }
    this.connections.delete(id);
    this.exempt.add(id);
    const e = this.entries.get(id);
    if (e) this.enqueue(e, async () => {
      if (e.state === 'frozen') await this.wakeEntry(e);
      this.detachEntry(e);
    });
    try {
      this.onExempt(id, { count: times.length, seconds: Math.max(1, Math.round((now - times[0]) / 1000)) });
    } catch (err) {
      this.note(err);
    }
    this.onChange();
    return true;
  }

  /** A conta foi removida: esquece a liberação e a contagem. */
  forget(id) {
    this.exempt.delete(id);
    this.connections.delete(id);
    this.inputAt.delete(id);
  }

  /** Clique/tecla do usuário na conta: ela retoma na hora e roda normal por INPUT_GRACE_MS. */
  noteInput(id) {
    this.inputAt.set(id, this.now());
    const e = this.entries.get(id);
    if (e && e.state === 'frozen' && !e.queued) this.enqueue(e, () => this.wakeEntry(e));
  }

  /**
   * A otimização vai mexer na conta: retoma, solta o depurador e tira a conta do ciclo até `release()`.
   * → Promise<release>.
   */
  async hold(id) {
    this.held.set(id, (this.held.get(id) ?? 0) + 1);
    const e = this.entries.get(id);
    if (e) {
      await this.enqueue(e, async () => {
        await this.wakeEntry(e);
        this.detachEntry(e);
      });
    }
    await this.releasing.get(id);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const n = (this.held.get(id) ?? 1) - 1;
      if (n > 0) this.held.set(id, n);
      else this.held.delete(id);
    };
  }

  /**
   * A conta vai fechar (desligar, pausar, recriar, sair do app): retoma antes, para o jogo gravar no pagehide.
   * → Promise (no máximo WAKE_TIMEOUT_MS) ou null se não há nada a fazer.
   */
  wake(id) {
    const pending = this.releasing.get(id);
    const e = this.entries.get(id);
    if (e) {
      this.entries.delete(id);
      return withTimeout(this.release(e), WAKE_TIMEOUT_MS);
    }
    return pending ? withTimeout(pending, WAKE_TIMEOUT_MS) : null;
  }

  /** Um passo do ciclo (a cada tickMs). */
  tick() {
    if (!this.on) return;
    const now = this.now();
    const { frozenSec, runSec } = this.settings();
    const frozenMs = frozenSec * 1000;
    const runMs = runSec * 1000;
    let targets = [];
    if (!this.isPaused()) {
      try {
        targets = (this.listTargets() ?? []).filter((t) => t?.wc && !t.wc.isDestroyed());
      } catch (err) {
        this.note(err);
      }
    }
    const games = targets.filter((t) => targetRole(t) === 'game');
    const seen = new Set();
    for (const t of targets) {
      seen.add(t.id);
      let e = this.entries.get(t.id);
      if (e && e.wc !== t.wc) {
        // view recriada (otimização completa, recuperação): a página antiga sai do controle
        this.entries.delete(t.id);
        this.release(e);
        e = null;
      }
      if (!e) {
        e = { id: t.id, wc: t.wc, role: 'game', state: 'active', attached: false, queued: 0, chain: Promise.resolve(), blockedUntil: 0 };
        this.entries.set(t.id, e);
      }
      e.role = targetRole(t);
      const plan = planTarget({
        role: e.role,
        held: this.held.has(t.id),
        inUse: now - (this.inputAt.get(t.id) ?? -Infinity) < INPUT_GRACE_MS,
        devtools: this.isDevTools(t.wc),
        blocked: e.blockedUntil > now,
        exempt: this.exempt.has(t.id),
      });
      if (e.queued) continue;
      const want = plan.freeze ? cyclePhase(now - this.epoch, staggerOffset(games.indexOf(t), games.length, frozenMs + runMs), frozenMs, runMs) : 'active';
      if (want === 'frozen' && e.state !== 'frozen') this.enqueue(e, () => this.freezeEntry(e));
      else if (want === 'active' && e.state === 'frozen') this.enqueue(e, () => this.wakeEntry(e));
      else if (!plan.freeze && e.attached) this.enqueue(e, () => this.detachEntry(e));
    }
    for (const [id, e] of this.entries) {
      if (!seen.has(id)) {
        this.entries.delete(id);
        this.release(e);
      }
    }
    if (now - this.lastPriorityAt >= PRIORITY_MS) {
      this.lastPriorityAt = now;
      this.applyPriorities(targets);
    }
  }

  // ---- interno ----

  /** Comandos de uma conta em fila (nunca dois ao mesmo tempo na mesma página). */
  enqueue(e, fn) {
    e.queued++;
    const p = e.chain
      .then(fn)
      .catch((err) => this.note(err))
      .finally(() => {
        e.queued--;
      });
    e.chain = p;
    return p;
  }

  async freezeEntry(e) {
    if (!this.on || e.wc.isDestroyed() || this.entries.get(e.id) !== e) return;
    if (!e.attached) {
      e.attached = this.lifecycle.attach(e.wc, (reason) => this.onDetach(e, reason));
      if (!e.attached) {
        // outro anexado (otimização leve em andamento, DevTools): tenta de novo mais tarde
        e.blockedUntil = this.now() + DETACH_PAUSE_MS;
        return;
      }
    }
    e.state = 'frozen'; // antes do comando: qualquer erro daqui em diante termina num 'active'
    await this.lifecycle.set(e.wc, 'frozen');
  }

  async wakeEntry(e) {
    if (e.wc.isDestroyed()) {
      e.state = 'active';
      return;
    }
    const wasFrozen = e.state === 'frozen';
    if (e.attached) await this.lifecycle.set(e.wc, 'active');
    else if (wasFrozen) await this.lifecycle.rescue(e.wc);
    e.state = 'active';
    if (wasFrozen) this.reshow(e.id);
  }

  detachEntry(e) {
    if (e.attached) this.lifecycle.detach(e.wc);
    e.attached = false;
  }

  /** A sessão do depurador caiu por fora (página fechou, DevTools): retoma a página se ela estava congelada. */
  onDetach(e, _reason) {
    e.attached = false;
    e.blockedUntil = this.now() + DETACH_PAUSE_MS;
    if (e.state === 'frozen' && !e.wc.isDestroyed()) {
      this.enqueue(e, () => this.wakeEntry(e));
    } else {
      e.state = 'active';
    }
  }

  /** Tira a conta do controle: retoma (se preciso) e solta o depurador. Nunca deixa a página congelada. */
  release(e) {
    const p = this.enqueue(e, async () => {
      try {
        if (e.state === 'frozen' || e.attached) await withTimeout(this.wakeEntry(e), WAKE_TIMEOUT_MS * 2);
      } finally {
        this.detachEntry(e);
        e.state = 'active';
      }
    });
    this.releasing.set(e.id, p);
    p.finally(() => {
      if (this.releasing.get(e.id) === p) this.releasing.delete(e.id);
    });
    return p;
  }

  async releaseAll() {
    const all = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(all.map((e) => this.release(e)));
    this.restorePriorities();
  }

  /** Prioridade baixa nos processos das contas de jogo e das lives (nunca num processo de conta "normal"). */
  applyPriorities(targets) {
    const low = new Set();
    const keep = new Set();
    for (const t of targets) {
      const { lowPriority } = planTarget({ role: targetRole(t) });
      let pids = [];
      try {
        pids = this.pidsOf(t.wc) ?? [];
      } catch {}
      for (const pid of pids) if (Number.isInteger(pid) && pid > 0) (lowPriority ? low : keep).add(pid);
    }
    for (const pid of low) {
      if (keep.has(pid)) continue;
      try {
        const cur = this.priority.get(pid);
        if (!this.lowered.has(pid)) {
          if (cur >= LOW_PRIORITY) continue; // já está baixa (por outro motivo): não mexe nem restaura
          this.lowered.set(pid, cur);
        }
        if (cur !== LOW_PRIORITY) this.priority.set(pid, LOW_PRIORITY);
      } catch (err) {
        this.note(err);
      }
    }
    for (const pid of [...this.lowered.keys()]) {
      if (!low.has(pid) || keep.has(pid)) this.restorePid(pid);
    }
  }

  restorePid(pid) {
    const orig = this.lowered.get(pid);
    this.lowered.delete(pid);
    // só processos ainda vivos do próprio app (um pid reaproveitado por outro programa não é tocado)
    if (this.appPids && !this.appPids().has(pid)) return;
    try {
      this.priority.set(pid, orig);
    } catch {}
  }

  restorePriorities() {
    for (const pid of [...this.lowered.keys()]) this.restorePid(pid);
  }
}
