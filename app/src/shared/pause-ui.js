// "Pausar tudo" na UI: textos e regras puras (testadas em test/pausa.test.js). O estado vem do main em
// `state.paused`; ver src/main/pause.js.

export const PAUSE_NOTICE = 'IdleStack pausado — clique em Retomar';
export const PAUSE_NOTICE_DETAIL = 'Os jogos estão fechados e não usam CPU, memória nem rede. Ao retomar, as contas ligadas voltam como estavam.';
export const PAUSED_CELL_TEXT = 'Pausada';
/** Dica dos botões que precisam da conta aberta (otimizar, recarregar, página de extensão). */
export const PAUSED_ACTION_HINT = 'Indisponível com o IdleStack pausado (clique em Retomar)';

/** Botão da barra: texto, dica, aria-pressed e se fica desabilitado (sem conta ligada para pausar). */
export function pauseButtonModel(paused, runningCount = 0) {
  if (paused) {
    return { text: '▶ Retomar', title: 'Religar as contas que estavam ligadas (Ctrl+Shift+P)', pressed: true, disabled: false };
  }
  const none = !(runningCount > 0);
  return {
    text: '⏸ Pausar tudo',
    title: none
      ? 'Nenhuma conta ligada para pausar'
      : 'Fechar os jogos de todas as contas sem desligá-las, para liberar o PC (Ctrl+Shift+P)',
    pressed: false,
    disabled: none,
  };
}

/** Chave de status de uma conta na UI: desligada, pausada ou o status da página. */
export function accountStatusKey(acc, status, paused) {
  if (!acc?.running) return 'off';
  if (paused === true) return 'paused';
  return status?.[acc.id]?.status ?? 'loading';
}
