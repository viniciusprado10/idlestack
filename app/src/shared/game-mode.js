// 🎮 Modo jogo (1.3.0): configuração (limites, padrão e saneamento), usada pelo main, pelo IPC e pela UI.
// Sem import nenhum: roda no main e no renderer.

export const GAME_MODE_DEFAULTS = Object.freeze({ auto: true, frozenSec: 2, runSec: 1 });
export const FROZEN_SEC_MIN = 1;
export const FROZEN_SEC_MAX = 10;
export const RUN_SEC_MIN = 0.5;
export const RUN_SEC_MAX = 5;
export const GAME_MODE_SHORTCUT = 'Ctrl+Shift+G';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const halfStep = (v) => Math.round(v * 2) / 2;

/** Segundos congelada: número entre 1 e 10 (passo de 0,5). */
export function isFrozenSec(v) {
  return isNum(v) && v >= FROZEN_SEC_MIN && v <= FROZEN_SEC_MAX;
}

/** Segundos rodando: número entre 0,5 e 5 (passo de 0,5). */
export function isRunSec(v) {
  return isNum(v) && v >= RUN_SEC_MIN && v <= RUN_SEC_MAX;
}

/** Configuração gravada → { auto, frozenSec, runSec } dentro dos limites (fora deles: o padrão). */
export function sanitizeGameMode(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    auto: r.auto !== false,
    frozenSec: isFrozenSec(r.frozenSec) ? halfStep(r.frozenSec) : GAME_MODE_DEFAULTS.frozenSec,
    runSec: isRunSec(r.runSec) ? Math.max(RUN_SEC_MIN, halfStep(r.runSec)) : GAME_MODE_DEFAULTS.runSec,
  };
}

/** Botão "🎮 Modo jogo" da barra: texto, dica e estado (info = state.gameMode do main). */
export function gameModeButtonModel(info) {
  const on = info?.on === true;
  if (!on) {
    return { text: '🎮 Modo jogo', pressed: false, title: `Liberar processador e placa de vídeo para outro jogo (${GAME_MODE_SHORTCUT})` };
  }
  const how = info.by === 'auto' ? 'ligado sozinho; desliga ao voltar' : 'ligado';
  const frozen = Number.isInteger(info.frozen) && info.frozen > 0 ? ` · ${info.frozen} congelada${info.frozen > 1 ? 's' : ''} agora` : '';
  return { text: '🎮 Modo jogo: ligado', pressed: true, title: `Modo jogo ${how}${frozen}. Clique para desligar (${GAME_MODE_SHORTCUT})` };
}
