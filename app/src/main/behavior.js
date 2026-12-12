// Regras de comportamento puras (atalhos, som, foco, menu de contexto).
// Sem import do Electron: testadas em test/behavior.test.js e usadas pelo main.js.

const DIGIT_RE = /^(?:Digit|Numpad)([1-9])$/;

/** Letra da tecla, tolerante a layouts não latinos (cai para o código físico). */
function letterOf(input) {
  if (typeof input.key === 'string' && /^[a-z]$/i.test(input.key)) return input.key.toLowerCase();
  if (typeof input.code === 'string' && /^Key[A-Z]$/.test(input.code)) return input.code.slice(3).toLowerCase();
  return null;
}

/**
 * Traduz o `input` do evento `before-input-event` do Electron em uma ação do deck.
 * Devolve { type: 'focus-index', index } | { type: 'next' } | { type: 'prev' } | { type: 'reload' } |
 * { type: 'open-add' } | { type: 'toggle-pause' } | { type: 'toggle-game-mode' } | null.
 * - Ctrl+1…9 (linha de números ou teclado numérico): N-ésima conta ligada visível (index 0…8);
 * - Ctrl+Tab / Ctrl+Shift+Tab: próxima / anterior;
 * - F5 ou Ctrl+R (com ou sem Shift): recarrega a conta em foco (repetição automática ignorada);
 * - Ctrl+N: abre o diálogo "Nova conta" (repetição automática ignorada);
 * - Ctrl+Shift+P: pausa tudo / retoma (repetição automática ignorada);
 * - Ctrl+Shift+G: liga/desliga o 🎮 Modo jogo (1.3.0; repetição automática ignorada).
 * Cmd (meta) vale como Ctrl, para o macOS.
 */
export function matchShortcut(input) {
  if (!input || typeof input !== 'object' || input.type !== 'keyDown') return null;
  const ctrl = input.control === true || input.meta === true;
  const shift = input.shift === true;
  const alt = input.alt === true;
  const repeat = input.isAutoRepeat === true;
  if (alt) return null; // AltGr chega como Ctrl+Alt no Windows: nunca é atalho do deck

  if (input.key === 'F5' || input.code === 'F5') {
    if (ctrl || shift) return null;
    return repeat ? null : { type: 'reload' };
  }
  if (!ctrl) return null;

  if (input.key === 'Tab' || input.code === 'Tab') return { type: shift ? 'prev' : 'next' };

  const digit = typeof input.code === 'string' ? DIGIT_RE.exec(input.code) : null;
  if (digit && !shift) return { type: 'focus-index', index: Number(digit[1]) - 1 };

  const letter = letterOf(input);
  // Ctrl+Shift+R também: senão cairia no "forçar recarga" do menu padrão, que recarrega a UI
  if (letter === 'r') return repeat ? null : { type: 'reload' };
  if (letter === 'n' && !shift) return repeat ? null : { type: 'open-add' };
  // "Pausar tudo" / "Retomar" (Ctrl+P sem Shift não é do deck)
  if (letter === 'p' && shift) return repeat ? null : { type: 'toggle-pause' };
  if (letter === 'g' && shift) return repeat ? null : { type: 'toggle-game-mode' };
  return null;
}

/** Som efetivo de uma conta: mudo próprio, modo "nenhuma" ou modo "conta em foco" e não é a focada. */
export function effectiveMuted(acc, config) {
  if (!acc) return true;
  const mode = config?.audioMode ?? 'focused';
  return acc.muted === true || mode === 'none' || (mode === 'focused' && acc.id !== config?.focusedId);
}

/** Ids das contas ligadas visíveis (filtro viewGroupId), na ordem do array — a ordem de Ctrl+1…9. */
export function visibleRunningIds(config) {
  const view = config?.viewGroupId ?? null;
  return (config?.accounts ?? []).filter((a) => a.running && (view === null || a.groupId === view)).map((a) => a.id);
}

/**
 * Conta que deve receber o foco para uma ação de atalho (ou null se nada muda).
 * Próxima/anterior dão a volta; se a focada não está na lista, começam pela primeira/última.
 */
export function shortcutTarget(action, config) {
  const ids = visibleRunningIds(config);
  if (!action || ids.length === 0) return null;
  if (action.type === 'focus-index') return ids[action.index] ?? null;
  if (action.type !== 'next' && action.type !== 'prev') return null;
  const at = ids.indexOf(config.focusedId);
  if (at < 0) return action.type === 'next' ? ids[0] : ids[ids.length - 1];
  const step = action.type === 'next' ? 1 : -1;
  return ids[(at + step + ids.length) % ids.length];
}

/** Nova ordem das contas com `id` movida para a posição `index` (final). Devolve null se inválido. */
export function moveItem(list, id, index) {
  const from = list.findIndex((a) => a.id === id);
  if (from < 0 || !Number.isInteger(index) || index < 0 || index >= list.length) return null;
  const out = list.slice();
  const [item] = out.splice(from, 1);
  out.splice(index, 0, item);
  return out;
}

/** B1 (auditoria rodada 2): só copia endereços http(s) de tamanho normal (nada de javascript:/data: gigantes). */
export function isCopyableUrl(url) {
  if (typeof url !== 'string' || !url || url.length > 2048) return false;
  return /^https?:\/\//i.test(url);
}

/**
 * Modelo do menu de contexto de uma conta, no formato de template do Electron (Menu.buildFromTemplate).
 * `actions` traz as funções de clique; `params` é o do evento 'context-menu'.
 */
export function contextMenuTemplate({ params = {}, canGoBack = false, canGoForward = false, muted = false, alwaysNormal = null, actions, extensions = [] }) {
  const items = [
    { label: 'Voltar', enabled: canGoBack, click: () => actions.back() },
    { label: 'Avançar', enabled: canGoForward, click: () => actions.forward() },
    { label: 'Recarregar', click: () => actions.reload() },
    { type: 'separator' },
  ];
  if (isCopyableUrl(params.linkURL)) {
    items.push({ label: 'Copiar endereço do link', click: () => actions.copy(params.linkURL) });
  }
  items.push(
    { label: 'Copiar endereço da página', enabled: isCopyableUrl(params.pageURL), click: () => actions.copy(params.pageURL) },
    { type: 'separator' },
    // rodada 3: light (sem recarregar) e full (recria a página, mantendo login e configuração)
    { label: 'Otimizar memória', click: () => actions.optimizeLight?.() },
    { label: 'Reiniciar conta (otimização completa)', click: () => actions.optimizeFull?.() },
    { type: 'separator' },
  );
  // fase 3: uma entrada por extensão ligada nesta conta que tem página (popup, opções ou página única)
  for (const ext of extensions.slice(0, 20)) {
    items.push({ label: `Abrir ${String(ext.name).slice(0, 40)}`, click: () => ext.open() });
  }
  if (extensions.length) items.push({ type: 'separator' });
  items.push(
    { label: muted ? 'Ativar som' : 'Silenciar', click: () => actions.toggleMute() },
    // 1.3.0: só contas de jogo (alwaysNormal null = conta live, que já fica fora do congelamento)
    ...(alwaysNormal === null
      ? []
      : [{ label: 'Rodar sempre normal (fora do Modo jogo)', type: 'checkbox', checked: alwaysNormal === true, click: () => actions.toggleAlwaysNormal?.() }]),
    { label: 'Editar conta…', click: () => actions.edit() },
    { label: 'Limpar dados desta conta…', click: () => actions.clearData() },
  );
  return items;
}
