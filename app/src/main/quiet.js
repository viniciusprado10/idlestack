// Modo de teste e2e "quieto": as janelas nascem fora da área visível e aparecem sem ativar (nunca roubam o
// foco de quem está usando o PC enquanto a suíte roda). Só em desenvolvimento (`dev` = isDevBuild de build.js,
// M3 da rodada 5): no app empacotado `quietModeEnabled` é sempre false (teste unitário + regra no check-security).
// Sem import do Electron: testado em test/quiet.test.js.

let placement = null; // { x, y } quando o modo está ligado

/** Liga só em desenvolvimento (dev === true) E com a variável de ambiente do modo de teste igual a "1". */
export function quietModeEnabled({ dev, env }) {
  return dev === true && env?.MULTIDECK_E2E_HIDDEN === '1';
}

/** Chamado uma vez pelo main.js (só quando quietModeEnabled); `pos` = ponto fora de todas as telas. */
export function enableQuietWindows(pos) {
  placement = { x: Math.round(pos.x), y: Math.round(pos.y) };
}

export function isQuiet() {
  return placement !== null;
}

/** Opções extras de qualquer janela nova: fora da tela e sem aparecer sozinha. Vazio fora do modo de teste. */
export function quietWindowOptions() {
  return placement ? { x: placement.x, y: placement.y, show: false } : {};
}

/** Mostra a janela; no modo de teste, sem ativar e sem foco. */
export function revealWindow(w, { focus = false } = {}) {
  if (!w || w.isDestroyed?.()) return;
  if (placement) {
    w.showInactive();
    return;
  }
  w.show();
  if (focus) w.focus();
}

/** Só para testes unitários. */
export function resetQuietWindows() {
  placement = null;
}
