// "Pausar tudo": desliga de verdade as páginas de todas as contas ligadas sem mexer no `running` delas no config,
// para o usuário jogar outra coisa sem fechar o IdleStack. Só lógica pura (sem import do Electron): testada em
// test/pausa.test.js. O main.js liga isto ao AccountManager, ao monitor de recursos e aos timers de início.
// A pausa vive só na memória: ao abrir o app de novo, tudo volta ao normal.

export const PAUSED_TOOLTIP = 'IdleStack: pausado';
/** Erro devolvido pelo IPC às ações que precisam da conta viva (otimizar, recarregar, abrir extensão). */
export const PAUSED_ERROR = 'IdleStack pausado: clique em Retomar';
export const TRAY_PAUSE_LABEL = 'Pausar tudo';
export const TRAY_RESUME_LABEL = 'Retomar';

/** Contas que voltam ao retomar: as ligadas no config agora (vale o que o usuário mudou durante a pausa), na ordem. */
export function resumeTargets(config) {
  return (config?.accounts ?? []).filter((a) => a.running === true);
}

/** Bloqueio de suspensão: só com o app aberto, sem pausa e com alguma conta ligada (no config ou viva). */
export function wantPowerBlock({ quitting = false, paused = false, configured = 0, live = 0 }) {
  return !quitting && !paused && (configured > 0 || live > 0);
}

/**
 * Estado da pausa e a ordem das etapas.
 * deps:
 * - stopViews(): Promise — fecha as páginas de todas as contas esperando o pagehide (AccountManager.pause);
 * - allowStarts(bool): libera/bloqueia a criação de views (AccountManager.resume / pause já bloqueia);
 * - stopSampling() / startSampling(): amostragem de métricas (e com ela a otimização automática);
 * - clearStarts(): cancela os inícios escalonados pendentes;
 * - scheduleStarts(list): liga as contas escalonadas, como no início do app;
 * - getConfig(); onChange(): avisa UI, bandeja e bloqueio de suspensão.
 */
export class PauseController {
  constructor(deps) {
    this.deps = deps;
    this.paused = false;
    this.stopping = Promise.resolve(); // páginas ainda saindo da última pausa
    this.generation = 0; // cada pausa/retomada invalida a retomada anterior que ainda esperava
    this.closing = false; // páginas da pausa ainda saindo (o app saindo espera por elas)
  }

  /** Pausa. Resolve quando as páginas saíram. false = já estava pausado. */
  async pause() {
    if (this.paused) return false;
    this.paused = true;
    this.generation++;
    const d = this.deps;
    d.clearStarts();
    d.stopSampling();
    this.closing = true;
    this.stopping = Promise.resolve()
      .then(() => d.stopViews())
      .catch(() => {})
      .finally(() => {
        this.closing = false;
      });
    d.onChange();
    await this.stopping;
    return true;
  }

  /**
   * Retoma: espera as páginas da pausa terminarem de sair (duas instâncias na mesma partição podem recuar o save)
   * e religa as contas ligadas no config. false = não estava pausado (ou pausou de novo no meio).
   */
  async resume() {
    if (!this.paused) return false;
    this.paused = false;
    const gen = ++this.generation;
    this.deps.onChange();
    await this.stopping;
    if (this.paused || gen !== this.generation) return false;
    const d = this.deps;
    d.allowStarts(true);
    d.startSampling();
    d.scheduleStarts(resumeTargets(d.getConfig()));
    d.onChange();
    return true;
  }

  toggle() {
    return this.paused ? this.resume() : this.pause();
  }
}
