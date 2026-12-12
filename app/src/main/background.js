// Segundo plano (fase 2): bandeja, fechar no X, iniciar com o Windows, bloqueio de suspensão e posição da
// janela de estacionamento. Só lógica pura (sem import do Electron): testada em test/background.test.js.
// O main.js liga isto ao Electron; o estacionamento das views fica no AccountManager (accounts.js).
import { CLOSE_BEHAVIORS } from './config.js';
import { PAUSED_TOOLTIP, TRAY_PAUSE_LABEL, TRAY_RESUME_LABEL } from './pause.js';
import { attentionTooltip } from './alerts.js';

/** Argumento de linha de comando do início com o Windows: a janela não aparece e as contas já sobem estacionadas. */
export const HIDDEN_ARG = '--hidden';
/** Distância da janela de estacionamento além da borda direita do monitor mais à direita. */
export const PARK_MARGIN = 400;
/** Contas listadas no menu da bandeja (o resto vira "… e mais N"). */
export const TRAY_MAX_ACCOUNTS = 20;

export const STATUS_TEXT = Object.freeze({
  loading: 'carregando',
  ok: 'online',
  offline: 'sem conexão',
  crashed: 'caiu',
  frozen: 'travado',
  'gave-up': 'parado',
  off: 'desligada',
  paused: 'pausada',
});

export const SOUND_MODES = Object.freeze([
  { value: 'focused', label: 'Conta em foco' },
  { value: 'all', label: 'Todas' },
  { value: 'none', label: 'Nenhuma' },
]);

export function isHiddenLaunch(argv) {
  return Array.isArray(argv) && argv.includes(HIDDEN_ARG);
}

/** O que fazer quando o usuário fecha a janela no X. 'close' = deixar fechar (o app já está saindo). */
export function decideClose({ closeBehavior, quitting = false }) {
  if (quitting) return 'close';
  return CLOSE_BEHAVIORS.includes(closeBehavior) && closeBehavior !== 'ask' ? closeBehavior : 'ask';
}

/** Rótulo de "sair": as contas não são desligadas no config e voltam na próxima abertura (I-d, rodada 5). */
export const QUIT_LABEL = 'Sair (as contas voltam ao abrir de novo)';

/** Diálogo nativo do "perguntar". Botões na ordem de `closeAnswer`. */
export const CLOSE_DIALOG = Object.freeze({
  type: 'question',
  buttons: ['Continuar rodando na bandeja', QUIT_LABEL, 'Cancelar'],
  defaultId: 0,
  cancelId: 2,
  noLink: true,
  title: 'Fechar o IdleStack',
  message: 'As contas ligadas devem continuar rodando?',
  detail:
    'Na bandeja (perto do relógio) o IdleStack segue com os jogos abertos e, enquanto houver conta ligada, o PC não ' +
    'entra em suspensão sozinho. Clique no ícone para voltar.',
  checkboxLabel: 'Lembrar minha escolha',
  checkboxChecked: false,
});

/** Resposta do diálogo → { action: 'tray'|'quit'|null, remember: 'tray'|'quit'|null }. */
export function closeAnswer(response, checkboxChecked) {
  const action = response === 0 ? 'tray' : response === 1 ? 'quit' : null;
  return { action, remember: action && checkboxChecked === true ? action : null };
}

/**
 * B1 (rodada 5): aviso da 1ª vez em cada sessão que o X esconde a janela na bandeja (no Windows 11 o ícone novo
 * fica escondido entre os ícones ocultos e parece que o app fechou).
 */
export function trayHiddenNotice(runningAccounts) {
  const n = Number.isInteger(runningAccounts) && runningAccounts > 0 ? runningAccounts : 0;
  const what = n === 0 ? 'sem contas ligadas' : n === 1 ? 'com 1 conta ligada' : `com ${n} contas ligadas`;
  return {
    title: 'IdleStack continua aberto',
    content: `O IdleStack continua na bandeja ${what}. Clique no ícone para voltar ou use Sair no menu dele.`,
  };
}

/** B4 (rodada 5): ligar o início com o Windows pela UI pede confirmação nativa. */
export const LOGIN_CONFIRM = Object.freeze({
  type: 'question',
  buttons: ['Iniciar com o Windows', 'Cancelar'],
  defaultId: 1,
  cancelId: 1,
  noLink: true,
  title: 'Iniciar com o Windows',
  message: 'Abrir o IdleStack sempre que você entrar no Windows?',
  detail: 'Ele abre escondido na bandeja e liga as contas que estavam ligadas. Dá para desligar no ⚙ ou no menu da bandeja.',
});

/** Precisa de confirmação: o pedido LIGA o início com o Windows, que estava desligado. */
export function needsLoginConfirm(current, patch) {
  return patch?.startWithWindows === true && current !== true;
}

/** Nome do item de início com o Windows (valor em HKCU\...\Run); igual ao AppUserModelID. */
export const LOGIN_ITEM_NAME = 'IdleStack';
/** Itens de versões anteriores (o app se chamava IdleX, MultiDeck…): removidos ao aplicar a configuração. */
export const LEGACY_LOGIN_ITEM_NAMES = Object.freeze(['IdleX', 'MultiDeck', 'meu-deck']);

/** Configuração do item de início com o Windows (sempre com --hidden). */
export function loginItemSettings(enabled) {
  return { openAtLogin: enabled === true, args: [HIDDEN_ARG], name: LOGIN_ITEM_NAME };
}

/** Executáveis que este app já teve (o desenvolvimento roda pelo electron.exe). */
export const LEGACY_LOGIN_EXES = Object.freeze(['idlex.exe', 'multideck.exe', 'meu-deck.exe', 'electron.exe']);

const winDir = (p) => String(p ?? '').replace(/\//g, '\\').replace(/\\[^\\]*$/, '').toLowerCase();
const winBase = (p) => String(p ?? '').replace(/\//g, '\\').split('\\').pop().toLowerCase();

/** Caminhos de executável a consultar no registro: os nomes antigos na pasta deste app. */
export function legacyLoginItemPaths(execPath) {
  const dir = String(execPath ?? '').replace(/[\\/][^\\/]*$/, '');
  return dir ? LEGACY_LOGIN_EXES.map((exe) => `${dir}\\${exe}`) : [];
}

/**
 * Auditoria rodada 8 (achado 5): configurações que desligam itens antigos de início com o Windows — só os que têm
 * nome antigo E apontam para um executável deste app (mesma pasta de `execPath`, nome IdleX/MultiDeck/meu-deck/
 * electron.exe). `launchItems` vem de app.getLoginItemSettings; sem como conferir, não remove nada.
 */
export function legacyLoginItemRemovals(launchItems, execPath) {
  if (!Array.isArray(launchItems) || !execPath) return [];
  const dir = winDir(execPath);
  const out = [];
  for (const item of launchItems) {
    if (!LEGACY_LOGIN_ITEM_NAMES.includes(item?.name) || typeof item.path !== 'string') continue;
    if (winDir(item.path) !== dir || !LEGACY_LOGIN_EXES.includes(winBase(item.path))) continue;
    if (!out.some((o) => o.name === item.name)) out.push({ openAtLogin: false, name: item.name, path: item.path });
  }
  return out;
}

/** Canto superior esquerdo da janela de estacionamento: fora de todas as telas, à direita da última. */
export function offscreenPosition(displays) {
  const list = (Array.isArray(displays) ? displays : []).map((d) => d?.bounds).filter(Boolean);
  if (!list.length) return { x: 10_000, y: 0 };
  return {
    x: Math.max(...list.map((b) => b.x + b.width)) + PARK_MARGIN,
    y: Math.min(...list.map((b) => b.y)),
  };
}

/** Folga em volta de cada tela na conferência (sombra, bordas invisíveis, arredondamento de DPI). */
export const PARK_SAFETY = 50;

/** Retângulo que cruza alguma tela (ou chega a menos de `margin` px dela). */
export function overlapsAnyDisplay(rect, displays, margin = 0) {
  if (!rect) return false;
  return (Array.isArray(displays) ? displays : [])
    .map((d) => d?.bounds)
    .filter(Boolean)
    .some(
      (b) =>
        rect.x < b.x + b.width + margin &&
        rect.x + rect.width > b.x - margin &&
        rect.y < b.y + b.height + margin &&
        rect.y + rect.height > b.y - margin,
    );
}

/**
 * M1 (auditoria rodada 5): para onde mover a janela de estacionamento depois de uma mudança de telas (monitor
 * novo, projetor, resolução) ou de o Windows mexer nela. null = continua fora de todas as telas (com folga);
 * não corrige diferenças de 1 px do DPI, senão cada `move` causaria outro.
 */
export function parkCorrection(rect, displays) {
  if (rect && !overlapsAnyDisplay(rect, displays, PARK_SAFETY)) return null;
  return offscreenPosition(displays);
}

/** Rótulo de menu: o Windows trata `&` como atalho de teclado. */
function menuText(text) {
  return String(text ?? '').replaceAll('&', '&&');
}

export function runningCount(config) {
  return (config?.accounts ?? []).filter((a) => a.running).length;
}

export function trayTooltip(running, paused = false) {
  if (paused) return PAUSED_TOOLTIP;
  if (!running) return 'IdleStack: nenhuma conta ligada';
  return `IdleStack: ${running} ${running === 1 ? 'conta ligada' : 'contas ligadas'}`;
}

export function accountStatusText(acc, status, paused = false) {
  if (!acc.running) return STATUS_TEXT.off;
  if (paused) return STATUS_TEXT.paused;
  return STATUS_TEXT[status?.[acc.id]?.status] ?? STATUS_TEXT.loading;
}

/**
 * Modelo do menu da bandeja (puro). Itens com `action` (e `arg`) que o main liga ao Electron:
 * open, account (arg = id), toggle-pause, start-all, stop-all, sound (arg = modo), login, quit.
 * paused: "Pausar tudo" ativo (as contas aparecem como pausadas e o item vira "Retomar").
 */
export function trayMenuModel(config, status, { paused = false, attention = 0, gameMode = false } = {}) {
  const accounts = config?.accounts ?? [];
  const running = runningCount(config);
  const items = [{ label: 'Abrir IdleStack', action: 'open' }, { type: 'separator' }];
  if (!accounts.length) items.push({ label: 'Nenhuma conta', enabled: false });
  for (const acc of accounts.slice(0, TRAY_MAX_ACCOUNTS)) {
    items.push({ label: `${menuText(acc.name)}: ${accountStatusText(acc, status, paused)}`, action: 'account', arg: acc.id });
  }
  if (accounts.length > TRAY_MAX_ACCOUNTS) items.push({ label: `… e mais ${accounts.length - TRAY_MAX_ACCOUNTS}`, enabled: false });
  items.push(
    { type: 'separator' },
    { label: paused ? TRAY_RESUME_LABEL : TRAY_PAUSE_LABEL, action: 'toggle-pause', enabled: paused || running > 0 },
    // 1.3.0: 🎮 Modo jogo (também Ctrl+Shift+G com o IdleStack em foco)
    { label: '🎮 Modo jogo', type: 'checkbox', checked: gameMode === true, accelerator: 'Ctrl+Shift+G', registerAccelerator: false, action: 'toggle-game-mode' },
    { label: 'Ligar todas', action: 'start-all', enabled: running < accounts.length },
    { label: 'Desligar todas', action: 'stop-all', enabled: running > 0 },
    { type: 'separator' },
    {
      label: 'Som',
      submenu: SOUND_MODES.map((m) => ({ label: m.label, type: 'radio', checked: config?.audioMode === m.value, action: 'sound', arg: m.value })),
    },
    { label: 'Iniciar com o Windows', type: 'checkbox', checked: config?.startWithWindows === true, action: 'login' },
    { type: 'separator' },
    { label: QUIT_LABEL, action: 'quit' },
  );
  // rodada 6: contas caídas/travadas mudam o tooltip ("N precisam de atenção") e o ícone (alert: true)
  const alert = !paused && attention > 0;
  return { tooltip: alert ? attentionTooltip(attention) : trayTooltip(running, paused), alert, items };
}

/**
 * Bloqueio de suspensão do app ('prevent-app-suspension') só enquanto houver conta ligada.
 * deps: start() → id; stop(id).
 */
export class PowerGuard {
  constructor({ start, stop }) {
    this.startFn = start;
    this.stopFn = stop;
    this.id = null;
  }

  get active() {
    return this.id !== null;
  }

  sync(wanted) {
    if (wanted && this.id === null) this.id = this.startFn();
    else if (!wanted && this.id !== null) {
      this.stopFn(this.id);
      this.id = null;
    }
    return this.active;
  }
}
