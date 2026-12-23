import { app, BaseWindow, BrowserWindow, Menu, Notification, Tray, clipboard, dialog, ipcMain, nativeImage, net, powerMonitor, powerSaveBlocker, screen, session, shell } from 'electron';
import { EVENT_LABEL, EventLog, formatEvents } from './eventlog.js';
import { FEEDBACK_URL, PIX_CHAVE, PIX_COPIA_E_COLA, RELEASES_URL } from './links.js';
import { AppUpdateChecker } from './app-update.js';
import { AppInstaller, spawnInstaller, updateSources } from './app-download.js';
import { PhoneNotifier, generateTopic, ntfyPoster } from './notify-ntfy.js';
import { sessionFetcher } from './extensions/download.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigStore, MAX_ACCOUNTS, MAX_GROUPS, newAccount, newGroup, writeFileAtomic } from './config.js';
import { channelUrl } from '../shared/live.js';
import { PLATFORM_BASE, PLATFORM_LABEL, addLiveFromLink, fullLiveKey, isLiveSite, liveFromUrl, liveLinkNote, legacyLiveItems, liveKey, liveUrl, MAX_LIVES_PER_ACCOUNT, mergeLiveItems, moveLiveItem, sanitizeLivesSettings, setPlatformEnabled, tallyLives } from '../shared/lives.js';
import { LiveManager, liveAccounts } from './lives.js';
import { AccountManager } from './accounts.js';
import { IpcError, LIVES_VALIDATORS, registerIpc, validate } from './ipc.js';
import { contextMenuTemplate, matchShortcut, moveItem, shortcutTarget, visibleRunningIds } from './behavior.js';
import {
  cleanUserAgent,
  configureSession,
  denyByDefault,
  hardenAccountContents,
  hardenExtensionBackground,
  hardenUiContents,
  isExtensionBackgroundContents,
  pinPopupTitle,
  popupAllowed,
  webPrefsForAccount,
  webPrefsForUi,
} from './security.js';
import { ResourceMonitor } from './resources.js';
import { AutoOptimizer, Optimizer, lifecycleAttached } from './optimizer.js';
import { GameModeController } from './gamemode.js';
import { ExtensionError, ExtensionManager } from './extensions/manager.js';
import {
  CLOSE_DIALOG,
  LOGIN_CONFIRM,
  PowerGuard,
  closeAnswer,
  decideClose,
  isHiddenLaunch,
  legacyLoginItemPaths,
  legacyLoginItemRemovals,
  loginItemSettings,
  needsLoginConfirm,
  offscreenPosition,
  parkCorrection,
  runningCount,
  trayHiddenNotice,
  trayMenuModel,
} from './background.js';

import { PAUSED_ERROR, PauseController, wantPowerBlock } from './pause.js';
import { enableQuietWindows, isQuiet, quietModeEnabled, quietWindowOptions, revealWindow } from './quiet.js';
import { isDevBuild, rejectedPackagedArgs } from './build.js';
import { AlertTracker, alertsSettings, attentionIds } from './alerts.js';
import { restoreWindowBounds, windowToSave } from './window-state.js';
import { BACKUP_MAX_BYTES, BackupError, buildBackup, importDialog, parseBackup, planImport } from './backup.js';
import { alertLogoPng } from './icon.js';
import { APP_USER_MODEL_ID, legacyUserDataDir } from './migrate.js';
import { RELEASE } from './build-flags.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// Ícone próprio na janela/barra de tarefas (em desenvolvimento o electron.exe tem o ícone padrão do Electron).
const APP_ICON = path.join(here, '../assets', process.platform === 'win32' ? 'icon.ico' : 'icon-256.png');
// M3 (rodada 5): desenvolvimento = RELEASE false + isPackaged false + defaultApp (ver build.js). Renomear o
// executável do app distribuído não liga nada do que depende de DEV.
const DEV = isDevBuild({ release: RELEASE, isPackaged: app.isPackaged, defaultApp: process.defaultApp });
// Modo de teste e2e (só em desenvolvimento): janelas fora da tela e sem roubar o foco. Ver quiet.js.
const QUIET_E2E = quietModeEnabled({ dev: DEV, env: process.env });
// Início com o Windows (--hidden): a janela não aparece e as contas sobem já estacionadas.
const START_HIDDEN = isHiddenLaunch(process.argv);

// S18: build de produção nunca roda com porta de depuração nem inspetor do Node.
const DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'inspect', 'inspect-brk', 'inspect-port'];
if (
  !DEV &&
  (DEBUG_SWITCHES.some((sw) => app.commandLine.hasSwitch(sw)) || process.env.NODE_OPTIONS || process.env.ELECTRON_RUN_AS_NODE)
) {
  app.exit(1);
}
// Auditoria rodada 8 (achado 9): no app empacotado, nenhum argumento além de --hidden/--updated (build.js). Um
// atalho adulterado com `--proxy-server`, `--user-data-dir` ou `--load-extension` não abre o IdleStack.
if (!DEV && rejectedPackagedArgs(process.argv).length) {
  app.exit(1);
}

// Pasta de dados separada só em desenvolvimento/testes (nunca no app empacotado).
if (DEV && process.env.MEU_DECK_USER_DATA) {
  app.setPath('userData', process.env.MEU_DECK_USER_DATA);
}
// O app já se chamou "meu-deck", "MultiDeck" e "IdleX": na primeira abertura como IdleStack, a pasta de dados antiga
// (contas, logins) é renomeada para a nova (só a pasta padrão; a de testes nunca). Se não der (pasta em uso), continua usando a antiga — nada se perde.
{
  const keep = legacyUserDataDir(app.getPath('appData'), app.getPath('userData'));
  if (keep) app.setPath('userData', keep);
}

// Jogos idle precisam continuar rodando com a janela em segundo plano.
for (const sw of ['disable-renderer-backgrounding', 'disable-backgrounding-occluded-windows', 'disable-background-timer-throttling']) {
  app.commandLine.appendSwitch(sw);
}
// 1.3.7: o vídeo é decodificado dentro da página, não no processo de GPU. Esse processo é um só para o app inteiro:
// com os jogos desenhando pesado ele não dava conta e todas as lives paravam juntas ("encerrada" com o canal no ar).
app.commandLine.appendSwitch('disable-accelerated-video-decode');
app.enableSandbox();

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let win = null;
let store = null;
let accounts = null;
let monitor = null; // medição de RAM/CPU (evento `metrics`)
let optimizer = null; // otimização light/full
let auto = null; // otimização automática pelo limite de RAM
let extensions = null; // extensões por conta (fase 3)
let tray = null; // ícone da bandeja (fase 2)
let pauser = null; // "Pausar tudo" (pause.js): só na memória, não persiste
let appUpdate = null; // rodada 8: aviso de versão nova (app-update.js)
let appInstaller = null; // rodada 9: "Atualizar agora" (app-download.js)
let phone = null; // rodada 9: avisos no celular via ntfy (notify-ntfy.js)
let lives = null; // 1.2.0: lives da Twitch/Kick por conta de jogo (lives.js)
let livesWin = null; // janela "Lives"
let gameMode = null; // 1.3.0: 🎮 Modo jogo (gamemode.js)
let trayKey = '';
let quitting = false; // app saindo: o X não pergunta e nenhuma conta liga mais (B5)
let askingClose = false;
let everShown = false;
let trayNoticeShown = false; // B1 (rodada 5): aviso de "continua na bandeja" uma vez por sessão
let trayNotices = 0;
let quitReady = false; // B2 (rodada 5): as páginas já saíram (ou o prazo acabou); o próximo before-quit deixa sair
let quitStopping = false;
const QUIT_STOP_MS = 3_000;
// rodada 6: alertas do Windows (alerts.js). Só local: Notification do Electron, nada sai da máquina.
const alerts = new AlertTracker();
let alertTimer = null;
const alertLog = []; // últimos avisos (diagnóstico/e2e; no modo de teste só são registrados)
let liveNotes = []; // referências vivas: o GC não pode recolher a notificação antes do clique
let trayAlert = false;
let trayImages = null;
let windowPlan = null; // retângulo usado ao abrir (diagnóstico/e2e)
const startTimers = new Set(); // inícios escalonados pendentes (cancelados ao fechar/sair, B5)
const power = new PowerGuard({
  start: () => powerSaveBlocker.start('prevent-app-suspension'),
  stop: (id) => powerSaveBlocker.stop(id),
});
const START_GAP_MS = 1_500;
const UI_LOAD_FALLBACK_MS = 5_000;
const EXT_FIRST_TICK_MS = 30_000;
const EXT_TICK_MS = 10 * 60_000;
const UPDATE_PARTITION = 'idlex-update'; // em memória: sem cookies, sem cache gravado (app-update.js)
const NTFY_PARTITION = 'idlex-ntfy'; // rodada 9: em memória, só para os avisos no celular (notify-ntfy.js)
// rodada 9: servidores locais falsos dos e2e (só em desenvolvimento; no app distribuído são sempre null)
const UPDATE_TEST_SERVER = DEV ? (process.env.IDLEX_E2E_UPDATE_SERVER ?? null) : null;
const NTFY_TEST_SERVER = DEV ? (process.env.IDLEX_E2E_NTFY_SERVER ?? null) : null;
const KICK_TEST_SERVER = DEV ? (process.env.IDLEX_E2E_KICK_SERVER ?? null) : null;
const LIVES_TEST_SERVER = DEV ? (process.env.IDLEX_E2E_LIVES_SERVER ?? null) : null;
// e2e da janela Lives: Twitch/Kick falsas locais (/twitch/<canal>, /kick/<canal>) e tempos curtos (DEV apenas)
const LIVES_OPTIONS = LIVES_TEST_SERVER
  ? {
      bases: { twitch: `${LIVES_TEST_SERVER}/twitch`, kick: `${LIVES_TEST_SERVER}/kick` },
      timings: { sampleMs: 400, offlineSamples: 3, recheckOverrideMs: 3_000, priorityMs: 3_000, returnAfterInputMs: 0 },
    }
  : {};
const livesTestLog = []; // DEV: "Abrir no navegador" só registra (nenhum navegador abre nos e2e)
// e2e das lives: canal falso local no lugar de https://kick.com e rotação rápida (no app distribuído: nada disto)
const LIVE_OPTIONS = KICK_TEST_SERVER
  ? { base: KICK_TEST_SERVER, timings: { sampleMs: 400, offlineSamples: 3, recheckMs: 3_000, returnAfterInputMs: 0 } }
  : {};
const updateTestLog = []; // DEV: o executor falso só registra (nenhum instalador roda em desenvolvimento)
const updateTestHooks = { confirm: null };

function isPaused() {
  return pauser?.paused === true;
}

function state() {
  return {
    config: store.data,
    status: accounts.snapshot(),
    extensions: extensions?.info() ?? {},
    extensionUpdates: extensions?.updateStatus() ?? null,
    appUpdate: appUpdate ? { ...appUpdate.info(), install: appInstaller?.info() ?? null } : null,
    paused: isPaused(),
    livesOpen: lives?.openCount ?? 0, // 1.2.0: botão "📺 Lives" mostra quantas estão abertas
    livesTally: lives ? tallyLives(lives.snapshot()) : null, // 1.3.5: 📺 configuradas/abertas/ao vivo por conta e total
    gameMode: gameMode?.info() ?? null, // 1.3.0: botão "🎮 Modo jogo" (ligado/desligado, quantas congelando)
  };
}

/** Pausar tudo / Retomar (botão, bandeja, Ctrl+Shift+P). */
function togglePause() {
  pauser?.toggle().catch(() => {});
}

/** 🎮 Modo jogo (botão, bandeja, Ctrl+Shift+G). */
function toggleGameMode() {
  Promise.resolve(gameMode?.toggle()).catch(() => {});
}

/** Ações que precisam da página da conta viva recusam durante a pausa. */
function requireNotPaused() {
  if (isPaused()) throw new IpcError(PAUSED_ERROR);
}

// ---- registro de eventos (1.3.2) ----
let eventLog = null;
const logEvent = (id, type, detail = '') => eventLog?.add(id, type, detail);
let lastLogged = { paused: null, gameMode: null };

/** Mudanças gerais (Modo jogo, Pausar tudo) entram no registro de toda conta. */
function logGlobalChanges() {
  if (!eventLog) return;
  const paused = isPaused();
  if (lastLogged.paused !== null && paused !== lastLogged.paused) logEvent(null, 'pausa', paused ? 'pausado' : 'retomado');
  lastLogged.paused = paused;
  const gm = gameMode ? (gameMode.on ? `ligado (${gameMode.by === 'auto' ? 'sozinho, ao minimizar' : 'por você'})` : 'desligado') : null;
  if (gm && lastLogged.gameMode !== null && gm !== lastLogged.gameMode) logEvent(null, 'modo-jogo', gm);
  if (gm) lastLogged.gameMode = gm;
}

function pushState() {
  logGlobalChanges();
  if (win && !win.isDestroyed()) win.webContents.send('state', state());
  pushLivesState();
  syncBackground();
  syncAlerts();
}

// ---- janela "Lives" (1.2.0) ----

/** Estado da janela Lives: contas de jogo com as listas, contas Live (Kick) antigas, ajustes e o que está aberto. */
function livesState() {
  const cfg = store.data;
  return {
    accounts: liveAccounts(cfg).map((a) => ({ id: a.id, name: a.name, color: a.color, lives: a.lives })),
    legacy: cfg.accounts.filter((a) => a.kind === 'live').map((a) => ({ id: a.id, name: a.name, channels: a.channels })),
    settings: sanitizeLivesSettings(cfg.lives),
    runtime: lives?.snapshot() ?? null,
    paused: isPaused(),
  };
}

function pushLivesState() {
  if (livesWin && !livesWin.isDestroyed() && lives) livesWin.webContents.send('lives-state', livesState());
}

function openLivesWindow() {
  if (!lives) return;
  if (livesWin && !livesWin.isDestroyed()) {
    if (livesWin.isMinimized() && !isQuiet()) livesWin.restore();
    revealWindow(livesWin, { focus: true });
    return;
  }
  const w = new BrowserWindow({
    width: 1200,
    height: 760,
    minWidth: 900,
    minHeight: 560,
    show: false,
    title: 'IdleStack — Lives',
    icon: APP_ICON,
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    webPreferences: webPrefsForUi(path.join(here, '../preload/lives.cjs')),
    ...quietWindowOptions(), // modo de teste e2e: nasce fora da tela
  });
  livesWin = w;
  hardenUiContents(w.webContents);
  w.once('ready-to-show', () => revealWindow(w, { focus: true }));
  for (const ev of ['minimize', 'hide']) w.on(ev, () => lives?.setWindowShown(false));
  for (const ev of ['restore', 'show']) w.on(ev, () => lives?.setWindowShown(!w.isMinimized()));
  w.on('closed', () => {
    if (livesWin === w) livesWin = null;
    lives?.attachWindow(null); // as lives continuam fora da tela
  });
  w.loadFile(path.join(here, '../renderer/lives.html'));
  lives.attachWindow(w);
}

let pendingLiveFocus = null; // 1.3.1: live trazida do jogo, para a janela Lives que ainda está carregando

/** A janela Lives mostra esta conta, a aba da plataforma e a live (e o aviso do que aconteceu). */
function focusLivesWindow(focus) {
  const w = livesWin;
  if (w && !w.isDestroyed() && !w.webContents.isLoading()) {
    w.webContents.send('lives-focus', focus);
    openLivesWindow();
    return;
  }
  pendingLiveFocus = focus;
  openLivesWindow();
}

/**
 * 1.3.1: o jogo abriu um link de live da Twitch/Kick (clique real, conferido em hardenAccountContents). Em vez de
 * negar o popup, o canal entra nas lives desta conta (partição dela, login dela na plataforma) e a janela Lives
 * abre nele. → true quando desviou; false deixa as regras normais de popup decidirem.
 */
function onGameLiveLink(accountId, url, opener) {
  if (!lives || isLiveSite(opener)) return false; // conta navegando na própria Twitch/Kick: links seguem normais
  const live = liveFromUrl(url, LIVES_OPTIONS.bases ?? PLATFORM_BASE);
  const acc = store.data.accounts.find((a) => a.id === accountId);
  if (!live || !acc || acc.kind === 'live') return false;
  const { platform, channel } = live;
  let status = 'already';
  store.update((d) => {
    const a = d.accounts.find((x) => x.id === accountId);
    const res = addLiveFromLink(a.lives.items, platform, channel);
    status = res.status;
    a.lives.items = res.items;
  });
  if (status === 'enabled') lives.forgetEnded(fullLiveKey(accountId, platform, channel));
  if (status === 'added' || status === 'enabled') lives.reconcile();
  focusLivesWindow({ accountId, platform, channel: status === 'full' ? null : channel, note: liveLinkNote(status, platform, channel) });
  return true;
}

/** Conta de jogo (as lives são dela); a conta "Live (Kick)" antiga não entra aqui. */
function findLiveAccount(id) {
  const acc = findAccount(id);
  if (acc.kind === 'live') throw new IpcError('escolha uma conta de jogo');
  return acc;
}

/** Altera acc.lives (cópia) e replaneja as lives abertas. */
function updateLives(accountId, mutate) {
  findLiveAccount(accountId);
  store.update((d) => {
    const acc = d.accounts.find((a) => a.id === accountId);
    mutate(acc.lives);
  });
  lives.reconcile();
  return true;
}

function findLiveItem(accountId, platform, channel) {
  const acc = findLiveAccount(accountId);
  const it = acc.lives.items.find((x) => liveKey(x.platform, x.channel) === liveKey(platform, channel));
  if (!it) throw new IpcError('live não encontrada');
  return it;
}

/** Login na plataforma: janela própria na partição da conta, endereço fixo montado aqui (nunca lê cookie/token). */
function openLiveLogin(accountId, platform) {
  const acc = findLiveAccount(accountId);
  accounts.sessionFor(accountId); // regras de segurança da partição antes da primeira página
  const url = lives.loginUrl(platform);
  const w = new BrowserWindow({
    width: 520,
    height: 760,
    show: false,
    title: `${PLATFORM_LABEL[platform]} — ${acc.name}`,
    icon: APP_ICON,
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    webPreferences: webPrefsForAccount(accountId),
    ...quietWindowOptions(),
  });
  let lastInputAt = 0;
  w.webContents.on('input-event', (_e, input) => {
    if (USER_INPUT.has(input?.type)) lastInputAt = Date.now();
  });
  // mesmas regras das contas: popup (ex.: login com Google) só logo depois de um clique real nesta janela
  hardenAccountContents(w.webContents, {
    mayOpenPopup: () => popupAllowed({ now: Date.now(), lastInputAt, parked: false }),
    accountName: () => acc.name,
  });
  pinPopupTitle(w, url, () => acc.name);
  w.on('closed', () => lives?.reloadPlatform(accountId, platform)); // logou: as lives abertas recarregam com o login
  w.loadURL(url).catch(() => {});
  revealWindow(w, { focus: true });
  if (DEV) liveLoginWindows.push(w);
  return true;
}
const liveLoginWindows = []; // DEV/e2e: janelas de login abertas

const livesHandlers = {
  'lives:state': () => {
    const focus = pendingLiveFocus;
    pendingLiveFocus = null;
    return { ...livesState(), focus };
  },
  'lives:add': ({ accountId, platform, channel }) => {
    const acc = findLiveAccount(accountId);
    if (acc.lives.items.some((x) => liveKey(x.platform, x.channel) === liveKey(platform, channel))) throw new IpcError('esse canal já está na lista');
    if (acc.lives.items.length >= MAX_LIVES_PER_ACCOUNT) throw new IpcError(`limite de ${MAX_LIVES_PER_ACCOUNT} lives por conta`);
    updateLives(accountId, (l) => l.items.push({ platform, channel, enabled: true, muted: true }));
    return { platform, channel };
  },
  'lives:remove': ({ accountId, platform, channel }) => {
    findLiveItem(accountId, platform, channel);
    updateLives(accountId, (l) => {
      l.items = l.items.filter((x) => liveKey(x.platform, x.channel) !== liveKey(platform, channel));
    });
    lives.forget(fullLiveKey(accountId, platform, channel));
    return true;
  },
  'lives:setEnabled': ({ accountId, platform, channel, enabled }) => {
    findLiveItem(accountId, platform, channel);
    if (enabled) lives.forgetEnded(fullLiveKey(accountId, platform, channel));
    return updateLives(accountId, (l) => {
      for (const x of l.items) if (liveKey(x.platform, x.channel) === liveKey(platform, channel)) x.enabled = enabled;
    });
  },
  'lives:setMuted': ({ accountId, platform, channel, muted }) => {
    findLiveItem(accountId, platform, channel);
    return updateLives(accountId, (l) => {
      for (const x of l.items) if (liveKey(x.platform, x.channel) === liveKey(platform, channel)) x.muted = muted;
    });
  },
  'lives:move': ({ accountId, platform, channel, index }) => {
    findLiveItem(accountId, platform, channel);
    const next = moveLiveItem(findLiveAccount(accountId).lives.items, platform, channel, index);
    if (!next) throw new IpcError('posição inválida');
    return updateLives(accountId, (l) => {
      l.items = next;
    });
  },
  'lives:setAll': ({ accountId, platform, enabled }) => {
    const acc = findLiveAccount(accountId);
    if (enabled) for (const x of acc.lives.items) if (x.platform === platform) lives.forgetEnded(fullLiveKey(accountId, x.platform, x.channel));
    return updateLives(accountId, (l) => {
      l.items = setPlatformEnabled(l.items, platform, enabled);
    });
  },
  'lives:reload': ({ accountId, platform, channel }) => {
    requireNotPaused();
    findLiveItem(accountId, platform, channel);
    if (!lives.reload(fullLiveKey(accountId, platform, channel))) throw new IpcError('esta live não está aberta');
    return true;
  },
  // endereço fixo do canal montado aqui (sempre o site real); nos e2e só registra
  'lives:openBrowser': async ({ accountId, platform, channel }) => {
    findLiveItem(accountId, platform, channel);
    const url = liveUrl(platform, channel, PLATFORM_BASE);
    if (LIVES_TEST_SERVER) livesTestLog.push(url);
    else await shell.openExternal(url);
    return true;
  },
  'lives:login': ({ accountId, platform }) => {
    requireNotPaused();
    return openLiveLogin(accountId, platform);
  },
  'lives:accountSettings': ({ accountId, ...patch }) =>
    updateLives(accountId, (l) => {
      Object.assign(l, patch);
    }),
  'lives:settings': (patch) => {
    store.update((d) => {
      d.lives = { ...d.lives, ...patch };
    });
    lives.reconcile();
    return true;
  },
  'lives:copyTo': ({ accountId, targets }) => {
    const src = findLiveAccount(accountId);
    let added = 0;
    for (const t of targets) if (t !== accountId) findLiveAccount(t);
    store.update((d) => {
      for (const acc of d.accounts) {
        if (acc.id === accountId || !targets.includes(acc.id) || acc.kind === 'live') continue;
        const merged = mergeLiveItems(acc.lives.items, src.lives.items);
        acc.lives.items = merged.items;
        added += merged.added;
      }
    });
    lives.reconcile();
    return { added };
  },
  // migração: a conta antiga continua funcionando (login da Kick na partição dela); aqui só entram os nomes
  'lives:importLegacy': ({ accountId, fromId }) => {
    const from = findAccount(fromId);
    if (from.kind !== 'live') throw new IpcError('não é uma conta Live (Kick)');
    let added = 0;
    updateLives(accountId, (l) => {
      const merged = mergeLiveItems(l.items, legacyLiveItems(from));
      l.items = merged.items;
      added = merged.added;
    });
    return { added };
  },
  'lives:select': ({ accountId, platform, channel }) => {
    lives.select(accountId ? fullLiveKey(accountId, platform, channel) : null);
    return true;
  },
  'lives:bounds': (rect) => {
    lives.setRect(rect);
    return true;
  },
};

/** Rodada 6: acompanha as mudanças de status e agenda o próximo aviso (nada durante a pausa). */
function syncAlerts() {
  if (!store || !accounts) return;
  alerts.observe({ config: store.data, status: accounts.snapshot(), paused: isPaused(), now: Date.now() });
  scheduleAlertFlush();
}

function scheduleAlertFlush() {
  clearTimeout(alertTimer);
  alertTimer = null;
  const at = alerts.nextFlushAt();
  if (at === null || quitting) return;
  alertTimer = setTimeout(flushAlerts, Math.max(0, at - Date.now()));
  alertTimer.unref?.();
}

function flushAlerts() {
  alertTimer = null;
  if (!store || quitting) return;
  const settings = alertsSettings(store.data);
  const names = Object.fromEntries(store.data.accounts.map((a) => [a.id, a.name]));
  // rodada 9: o rastreador também serve aos avisos no celular (cada um com sua chave liga/desliga)
  const phoneOn = phone?.enabled() === true;
  const note = isPaused() ? null : alerts.flush({ now: Date.now(), names, enabled: settings.enabled || phoneOn });
  if (note && settings.enabled) showAlert(note, settings.sound);
  if (note && phoneOn) phone.notify(note.events).catch(() => {});
  scheduleAlertFlush();
}

function showAlert(note, sound) {
  alertLog.push({ ...note, at: Date.now() });
  if (alertLog.length > 20) alertLog.shift();
  // modo de teste e2e: só registra (nenhuma notificação do Windows enquanto a suíte roda)
  if (isQuiet() || !Notification.isSupported()) return;
  const n = new Notification({ title: note.title, body: note.body, silent: !sound, icon: trayImage(true) });
  n.on('click', () => openFromAlert(note.accountId));
  liveNotes = [...liveNotes.slice(-9), n];
  n.show();
}

/** Clique na notificação: abre o IdleStack e foca a conta (mesmo caminho do item da bandeja). */
function openFromAlert(id) {
  if (!store) return;
  runTrayAction('account', id);
}

/** Ícone da bandeja: normal (arquivo) ou com o ponto de alerta (gerado em memória). */
function trayImage(alert) {
  trayImages ??= {};
  if (alert) {
    if (!trayImages.alert) {
      const img = nativeImage.createFromBuffer(alertLogoPng(16), { scaleFactor: 1 });
      img.addRepresentation({ scaleFactor: 2, buffer: alertLogoPng(32) });
      trayImages.alert = img;
    }
    return trayImages.alert;
  }
  trayImages.normal ??= nativeImage.createFromPath(path.join(here, '../assets/tray.png'));
  return trayImages.normal;
}

function trayModel() {
  const status = accounts.snapshot();
  return trayMenuModel(store.data, status, { paused: isPaused(), attention: attentionIds(store.data, status, isPaused()).length, gameMode: gameMode?.on === true });
}

/** Bandeja e bloqueio de suspensão acompanham o estado (só reconstrói o menu quando algo mudou). */
function syncBackground() {
  if (!store || !accounts) return;
  power.sync(wantPowerBlock({ quitting, paused: isPaused(), configured: runningCount(store.data), live: accounts.runtimes.size + (lives?.openCount ?? 0) }));
  if (!tray || tray.isDestroyed()) return;
  const model = trayModel();
  const key = JSON.stringify(model);
  if (key === trayKey) return;
  trayKey = key;
  tray.setToolTip(model.tooltip);
  if (model.alert !== trayAlert) {
    trayAlert = model.alert;
    tray.setImage(trayImage(trayAlert));
  }
  tray.setContextMenu(Menu.buildFromTemplate(model.items.map(trayItem)));
}

function trayItem(item) {
  const { action, arg, submenu, ...rest } = item;
  const out = { ...rest };
  if (submenu) out.submenu = submenu.map(trayItem);
  if (action) out.click = () => runTrayAction(action, arg);
  return out;
}

function runTrayAction(action, arg) {
  if (action === 'open') showWindow();
  else if (action === 'account') {
    showWindow();
    if (store.data.accounts.some((a) => a.id === arg && a.running)) {
      accounts.clearPendingFocus();
      setFocused(arg);
      accounts.focusView(arg);
    }
  } else if (action === 'toggle-pause') togglePause();
  else if (action === 'toggle-game-mode') toggleGameMode();
  else if (action === 'start-all') setAllRunning(true);
  else if (action === 'stop-all') setAllRunning(false);
  // I-c (rodada 5): mesmo vindo de um menu nativo, o pedido passa pelo validador do IPC (o clique já é o gesto
  // que confirma o início com o Windows)
  else if (action === 'sound') applySettings(validate('settings:update', { audioMode: arg }));
  else if (action === 'login') applySettings(validate('settings:update', { startWithWindows: !store.data.startWithWindows }));
  else if (action === 'quit') requestQuit();
}

/** Tooltip, item de pausa e contas da bandeja (diagnóstico/e2e). */
function trayInfo() {
  const model = trayModel();
  const pause = model.items.find((i) => i.action === 'toggle-pause');
  return {
    tooltip: model.tooltip,
    alert: model.alert,
    pauseItem: { label: pause.label, enabled: pause.enabled },
    gameModeItem: (({ label, checked, accelerator }) => ({ label, checked, accelerator }))(model.items.find((i) => i.action === 'toggle-game-mode')),
    accounts: model.items.filter((i) => i.action === 'account').map((i) => i.label),
  };
}

function createTray() {
  trayAlert = false;
  tray = new Tray(trayImage(false));
  tray.on('click', () => {
    if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) win.hide();
    else showWindow();
  });
  trayKey = '';
  syncBackground();
}

function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (!everShown && store.data.window.maximized && !isQuiet()) win.maximize();
  if (win.isMinimized() && !isQuiet()) win.restore();
  revealWindow(win, { focus: true }); // modo de teste e2e: showInactive (também tira do minimizado)
}

function requestQuit() {
  quitting = true;
  app.quit();
}

/** Janela principal minimizada ou escondida → views no estacionamento; de volta → na janela principal. */
function syncParking() {
  if (!win || win.isDestroyed() || !accounts) return;
  const hidden = win.isMinimized() || !win.isVisible();
  if (hidden) accounts.park();
  else accounts.unpark();
  gameMode?.autoSync(hidden); // 1.3.0: liga sozinho ao minimizar/ir para a bandeja (se a opção estiver ligada)
}

/**
 * M1 (rodada 5): a janela de estacionamento volta para fora de todas as telas quando a configuração de monitores
 * muda ou quando algo a move (o Windows reposiciona janelas depois de trocar de monitor), e nunca fica em tela
 * cheia (I-a).
 */
function fixParkWindow(park = accounts?.parkWin) {
  if (!park || park.isDestroyed()) return;
  if (park.isFullScreen()) park.setFullScreen(false);
  const fix = parkCorrection(park.getBounds(), screen.getAllDisplays());
  if (fix) park.setPosition(fix.x, fix.y);
}

function onDisplaysChanged() {
  fixParkWindow();
  // o Windows às vezes mexe nas janelas um pouco depois do evento: confere de novo
  setTimeout(() => fixParkWindow(), 1_000).unref?.();
}

/** Janela de estacionamento: fora de todas as telas, sem moldura, não focável, fora da barra de tarefas. */
function createParkWindow({ width, height }) {
  const { x, y } = offscreenPosition(screen.getAllDisplays());
  const park = new BaseWindow({
    x,
    y,
    width,
    height,
    show: false,
    frame: false,
    focusable: false,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    hasShadow: false,
    fullscreenable: false, // I-a (rodada 5): um requestFullscreen da conta não a traz para a tela
    title: 'IdleStack (segundo plano)',
    icon: APP_ICON,
    backgroundColor: '#0f1115',
  });
  park.setContentSize(width, height);
  park.setIgnoreMouseEvents(true);
  park.on('move', () => fixParkWindow(park));
  park.on('enter-full-screen', () => fixParkWindow(park));
  return park;
}

/** Ligar/desligar todas (bandeja). Ligar é escalonado como no início do app. */
function setAllRunning(on) {
  store.update((d) => {
    for (const acc of d.accounts) acc.running = on;
  });
  if (on) scheduleStarts(store.data.accounts.filter((a) => !accounts.isRunning(a.id)));
  else for (const acc of store.data.accounts) accounts.stop(acc.id);
  refresh();
}

/** Liga as contas uma a cada START_GAP_MS; timers cancelados se a janela fechar ou o app sair (B5). */
function scheduleStarts(list) {
  if (isPaused()) return; // pausado: as contas ligadas no config voltam ao retomar
  list.forEach((acc, i) => {
    const t = setTimeout(() => {
      startTimers.delete(t);
      if (quitting || !win || win.isDestroyed()) return;
      const current = store.data.accounts.find((a) => a.id === acc.id); // pode ter mudado nesse meio-tempo
      if (current?.running) accounts.start(current);
    }, i * START_GAP_MS);
    startTimers.add(t);
  });
}

function clearStartTimers() {
  for (const t of startTimers) clearTimeout(t);
  startTimers.clear();
}

function applyLoginItem() {
  const settings = loginItemSettings(store.data.startWithWindows);
  // Em desenvolvimento não mexe no sistema (registraria o electron.exe); o e2e confere o que seria aplicado.
  if (!DEV) {
    // itens de nomes antigos: só os que apontam para um executável deste app (auditoria rodada 8, achado 5)
    for (const old of legacyLoginItemRemovals(legacyLaunchItems(), process.execPath)) app.setLoginItemSettings(old);
    app.setLoginItemSettings(settings);
  } else globalThis.__multideckLoginItem = settings;
}

/** Itens de início com o Windows registrados para os executáveis antigos da pasta deste app (ou nenhum). */
function legacyLaunchItems() {
  try {
    return legacyLoginItemPaths(process.execPath).flatMap((p) => app.getLoginItemSettings({ path: p }).launchItems ?? []);
  } catch {
    return [];
  }
}

/** O X escondeu a janela na bandeja: na 1ª vez da sessão, um aviso perto do relógio (B1, rodada 5). */
function hideToTray() {
  if (!win || win.isDestroyed()) return;
  win.hide();
  if (trayNoticeShown) return;
  trayNoticeShown = true;
  trayNotices++;
  // modo de teste e2e: conta o aviso, mas não mostra notificação do Windows enquanto a suíte roda
  if (!isQuiet() && tray && !tray.isDestroyed()) {
    tray.displayBalloon({ ...trayHiddenNotice(runningCount(store.data)), iconType: 'info', noSound: true });
  }
}

/** X da janela: perguntar, bandeja ou sair (config.closeBehavior). */
function onWindowClose(event) {
  const decision = decideClose({ closeBehavior: store.data.closeBehavior, quitting });
  if (decision === 'close') return;
  event.preventDefault();
  if (decision === 'tray') hideToTray();
  else if (decision === 'quit') requestQuit();
  else askClose();
}

async function askClose() {
  if (askingClose || !win || win.isDestroyed()) return;
  askingClose = true;
  try {
    // B3 (rodada 5): fechar pela miniatura da barra de tarefas com a janela minimizada deixaria o diálogo escondido
    if (win.isMinimized() || !win.isVisible()) showWindow();
    const { response, checkboxChecked } = await dialog.showMessageBox(win, { ...CLOSE_DIALOG });
    const { action, remember } = closeAnswer(response, checkboxChecked);
    if (remember) applySettings(validate('settings:update', { closeBehavior: remember }));
    if (action === 'tray') hideToTray();
    else if (action === 'quit') requestQuit();
  } finally {
    askingClose = false;
  }
}

/** Depois de mudar o config: reaplica o som efetivo em todas as contas e avisa a UI. */
function refresh() {
  accounts?.syncAudio(store.data);
  pushState();
}

/** Evento main → UI `command` (ex.: { type: 'open-add' }). */
function sendUiCommand(cmd) {
  if (win && !win.isDestroyed()) win.webContents.send('command', cmd);
}

function findAccount(id) {
  const acc = store.data.accounts.find((a) => a.id === id);
  if (!acc) throw new IpcError('conta não encontrada');
  return acc;
}

function findGroup(id) {
  const group = store.data.groups.find((g) => g.id === id);
  if (!group) throw new IpcError('grupo não encontrado');
  return group;
}

/** groupId null = sem grupo; senão o grupo precisa existir. */
function checkGroupRef(groupId) {
  if (groupId != null) findGroup(groupId);
}

function setFocused(id) {
  if (store.data.focusedId === id) return;
  // gravação adiada: trocar de foco rápido (Ctrl+Tab segurado) não grava o disco a cada troca
  store.update(
    (d) => {
      d.focusedId = id;
    },
    { defer: true },
  );
  refresh();
}

const handlers = {
  'state:get': () => state(),

  'accounts:add': ({ name, url, groupId = null, memLimitMB = store.data.defaultMemLimitMB, kind = 'game', channels = null }) => {
    if (store.data.accounts.length >= MAX_ACCOUNTS) throw new IpcError('limite de contas atingido');
    checkGroupRef(groupId);
    // sem memLimitMB no pedido, a conta nova herda o limite padrão
    const acc = newAccount({ name, url, groupId, memLimitMB, kind, channels }, store.data.accounts.length);
    if (!acc) throw new IpcError('conta inválida');
    store.update((d) => {
      d.accounts.push(acc);
      d.focusedId ??= acc.id;
    });
    accounts.start(findAccount(acc.id));
    refresh();
    return findAccount(acc.id);
  },

  'accounts:update': (patch) => {
    const before = findAccount(patch.id);
    if ('groupId' in patch) checkGroupRef(patch.groupId);
    // conta live: endereço vem só dos canais (montado no main); conta de jogo não tem canais
    if (before.kind === 'live' && 'url' in patch) throw new IpcError('conta live não aceita endereço; edite os canais');
    if (before.kind !== 'live' && 'channels' in patch) throw new IpcError('só contas live têm canais');
    if ('channels' in patch) patch = { ...patch, url: channelUrl(patch.channels[0]) };
    store.update((d) => Object.assign(d.accounts.find((a) => a.id === patch.id), patch));
    const acc = findAccount(patch.id);
    if ('memLimitMB' in patch) auto?.resetLimit(acc.id); // limite novo: a automática recomeça do zero
    if (acc.running && !accounts.isRunning(acc.id)) accounts.start(acc);
    else if (!acc.running && accounts.isRunning(acc.id)) accounts.stop(acc.id);
    else accounts.update(acc); // som, zoom/ajuste e URL valem na hora
    refresh();
    return acc;
  },

  'accounts:move': ({ id, index }) => {
    findAccount(id);
    if (!moveItem(store.data.accounts, id, index)) throw new IpcError('posição inválida');
    store.update((d) => {
      d.accounts = moveItem(d.accounts, id, index);
    });
    pushState();
    return true;
  },

  'accounts:remove': async ({ id }) => {
    findAccount(id);
    extensions?.closeAccount(id); // janelas de extensão desta conta
    await lives?.exclude(id); // as lives desta conta (mesma partição) saem antes da limpeza
    await accounts.stop(id); // espera a página sair, senão ela regravaria dados ao descarregar
    await accounts.clearData(id); // apaga cookies e dados da conta removida
    store.update((d) => {
      d.accounts = d.accounts.filter((a) => a.id !== id);
      if (d.focusedId === id) d.focusedId = d.accounts[0]?.id ?? null;
      d.pendingDeletes.push(id); // a pasta da partição é apagada no próximo início
    });
    accounts.forget(id);
    eventLog?.forget(id);
    gameMode?.forget(id);
    lives?.include(id);
    lives?.forget(id);
    auto?.forget(id);
    optimizer?.forget(id);
    refresh();
    return true;
  },

  'accounts:reload': ({ id }) => {
    requireNotPaused();
    accounts.reload(id);
    return true;
  },

  // rodada 3: light = coleta de lixo sem recarregar; full = recria a página na mesma partição
  'accounts:optimize': ({ id, mode }) => {
    findAccount(id);
    requireNotPaused();
    return optimizer.run(id, mode, 'manual');
  },

  // 1.2.1: o botão Otimizar reinicia a conta (processo novo); confirma uma vez, com "não perguntar de novo"
  'accounts:confirmOptimize': async ({ count }) => {
    requireNotPaused();
    if (store.data.optimizeNoAsk) return true;
    if (!win || win.isDestroyed()) return false;
    const many = count > 1;
    const { response, checkboxChecked } = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['Otimizar', 'Cancelar'],
      defaultId: 0,
      cancelId: 1,
      title: 'Otimizar memória',
      message: many ? `Otimizar ${count} contas?` : 'Otimizar esta conta?',
      detail: (many ? 'Cada jogo, um por vez,' : 'O jogo') + ' fecha e reabre num processo novo, na mesma página e com o mesmo login. ' +
        'É o que libera de verdade a memória acumulada. Leva alguns segundos.',
      checkboxLabel: 'Não perguntar de novo',
    });
    if (response !== 0) return false;
    if (checkboxChecked) store.update((d) => { d.optimizeNoAsk = true; });
    return true;
  },

  'accounts:focus': ({ id }) => {
    findAccount(id);
    accounts.clearPendingFocus();
    setFocused(id);
    return true;
  },

  // rodada 6 (B8): o mesmo fluxo do menu de contexto, com a confirmação nativa
  'accounts:clearData': async ({ id }) => {
    findAccount(id);
    return { cleared: await confirmClearData(id) };
  },

  // rodada 6: backup sem credenciais (diálogos de arquivo nativos aqui no main)
  'settings:export': () => exportBackup(),
  'settings:import': () => importBackup(),

  'layout:mode': ({ layout }) => {
    store.update((d) => {
      d.layout = layout;
    });
    pushState();
    return true;
  },

  'layout:bounds': (bounds) => {
    accounts.setBounds(bounds);
    return true;
  },

  'layout:viewGroup': ({ groupId }) => {
    checkGroupRef(groupId);
    store.update((d) => {
      d.viewGroupId = groupId;
      // a conta em foco acompanha o filtro (senão o modo Foco e o som ficariam numa conta escondida)
      const visible = visibleRunningIds(d);
      if (visible.length && !visible.includes(d.focusedId)) d.focusedId = visible[0];
    });
    refresh();
    return true;
  },

  'groups:add': ({ name }) => {
    if (store.data.groups.length >= MAX_GROUPS) throw new IpcError('limite de grupos atingido');
    const group = newGroup({ name }, store.data.groups.length);
    store.update((d) => {
      d.groups.push(group);
    });
    pushState();
    return findGroup(group.id);
  },

  'groups:update': (patch) => {
    findGroup(patch.id);
    store.update((d) => Object.assign(d.groups.find((g) => g.id === patch.id), patch));
    pushState();
    return findGroup(patch.id);
  },

  'groups:remove': ({ id }) => {
    findGroup(id);
    store.update((d) => {
      d.groups = d.groups.filter((g) => g.id !== id);
      for (const acc of d.accounts) if (acc.groupId === id) acc.groupId = null;
      if (d.viewGroupId === id) d.viewGroupId = null;
    });
    refresh();
    return true;
  },

  // B4 (rodada 5): ligar o início com o Windows pela UI pede confirmação nativa (a UI comprometida não ganha
  // persistência no logon sem um clique do usuário fora dela)
  'settings:update': async (patch) => {
    if (needsLoginConfirm(store.data.startWithWindows, patch)) {
      const ok = await confirmLoginItem();
      if (!ok) throw new IpcError('início com o Windows não confirmado');
    }
    return applySettings(patch);
  },

  // "Pausar tudo": fecha as páginas de todas as contas (o config não muda); "Retomar" religa as ligadas
  'app:pause': async () => {
    await pauser.pause();
    return true;
  },
  'app:resume': async () => {
    await pauser.resume();
    return true;
  },
  'app:openFeedback': async () => {
    await shell.openExternal(FEEDBACK_URL);
    return true;
  },
  // rodada 8: sempre a página fixa das releases; nada da resposta da API vira URL
  'app:openRelease': async () => {
    await shell.openExternal(RELEASES_URL);
    return true;
  },
  'app:copyPix': () => {
    clipboard.writeText(PIX_CHAVE);
    return PIX_CHAVE;
  },
  'app:copyPixCode': () => {
    clipboard.writeText(PIX_COPIA_E_COLA);
    return true;
  },
  'app:openLives': (p) => {
    // 1.3.5: o contador 📺 da conta abre a janela já nessa conta, na aba com lives ao vivo/abertas
    const t = p?.accountId && lives ? tallyLives(lives.snapshot()).byAccount[p.accountId] : null;
    if (t) {
      focusLivesWindow({ accountId: p.accountId, platform: t.platform, channel: null, note: '' });
      return true;
    }
    openLivesWindow();
    return true;
  },
  // 1.3.0: 🎮 Modo jogo ligado à mão (fica ligado ao voltar a janela) ou desligado (tudo volta ao normal na hora)
  'app:gameMode': async ({ on }) => {
    if (on) gameMode.enable('manual');
    else await gameMode.disable();
    return gameMode.info();
  },
  // rodada 9: só a versão que o próprio main achou (nunca da UI); baixa, confere os dois SHA-256 e pergunta
  'app:installUpdate': () => {
    const v = appUpdate?.info().available;
    if (!v) throw new IpcError('nenhuma versão nova');
    if (appInstaller.busy()) throw new IpcError('atualização em andamento');
    appInstaller.run(v).finally(pushState);
    return true;
  },
  // 1.3.0: "Verificar agora" nas Configurações (consulta na hora; o aviso do topo aparece se houver versão nova)
  // 1.3.2: registro de eventos (só leitura; o arquivo fica em userData e nada é enviado)
  'events:list': ({ id }) => {
    findAccount(id);
    return (eventLog?.list(id) ?? []).map((e) => ({ ...e, label: EVENT_LABEL[e.type] ?? e.type }));
  },
  'events:copy': ({ id }) => {
    const acc = findAccount(id);
    clipboard.writeText(formatEvents(eventLog?.list(id) ?? [], `Registro de eventos — ${acc.name} (IdleStack ${app.getVersion()})`));
    return true;
  },
  'events:openFolder': () => {
    if (eventLog?.file) shell.showItemInFolder(eventLog.file);
    return true;
  },
  'app:checkUpdate': async () => {
    requireNotPaused();
    try {
      return await appUpdate.checkNow();
    } catch (err) {
      throw new IpcError(/^(aguarde|o IdleStack)/.test(err?.message) ? err.message : 'não foi possível consultar o GitHub agora');
    } finally {
      pushState();
    }
  },
  'ntfy:newTopic': () => generateTopic(),
  'ntfy:copyTopic': ({ topic }) => {
    clipboard.writeText(topic);
    return true;
  },
  'ntfy:test': async (p) => {
    try {
      return await phone.test(p);
    } catch (err) {
      throw new IpcError(err?.message ?? 'falha ao enviar');
    }
  },

  // ---- extensões (fase 3): a lógica fica em extensions/manager.js
  'extensions:analyze': (p) => extCall(() => extensions.analyze(p)),
  'extensions:install': (p) => extCall(() => extensions.install(p)),
  'extensions:discard': (p) => extCall(() => extensions.discard(p)),
  'extensions:setEnabled': (p) => extCall(() => extensions.setEnabled(p)),
  'extensions:update': (p) => extCall(() => extensions.update(p)),
  'extensions:remove': (p) => extCall(() => extensions.remove(p)),
  'extensions:checkUpdates': () => extCall(() => extensions.checkUpdates()),
  'extensions:applyUpdate': (p) => extCall(() => extensions.applyUpdate(p)),
  'extensions:open': (p) => {
    requireNotPaused();
    return extCall(() => extensions.open(p));
  },
};

/** Grava configurações já validadas (IPC, bandeja, diálogo de fechar). */
function applySettings(patch) {
  store.update((d) => {
    const { extensionUpdates, appUpdates, ...rest } = patch;
    Object.assign(d, rest);
    if (extensionUpdates) d.extensionUpdates = { ...d.extensionUpdates, ...extensionUpdates }; // mantém lastCheck
    if (appUpdates) d.appUpdates = { ...d.appUpdates, ...appUpdates };
  });
  if ('startWithWindows' in patch) applyLoginItem();
  if ('gameMode' in patch) gameMode?.settingsChanged();
  refresh();
  return true;
}

/** Rodada 9: caixa nativa final antes de instalar (no e2e/DEV a resposta pode vir do gancho de teste). */
async function confirmInstall(version) {
  if (DEV && typeof updateTestHooks.confirm === 'boolean') return updateTestHooks.confirm;
  if (!win || win.isDestroyed()) return false;
  if (win.isMinimized() || !win.isVisible()) showWindow();
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    title: 'Atualizar o IdleStack',
    message: `Fechar o IdleStack e instalar a versão ${version}?`,
    detail: 'As contas fecham normalmente e o IdleStack abre de novo sozinho quando a instalação terminar. O arquivo foi conferido (SHA-256 publicado pelo GitHub).',
    buttons: ['Fechar e instalar', 'Agora não'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  return response === 0;
}

async function confirmLoginItem() {
  if (!win || win.isDestroyed()) return false;
  if (win.isMinimized() || !win.isVisible()) showWindow();
  const { response } = await dialog.showMessageBox(win, { ...LOGIN_CONFIRM });
  return response === 0;
}

/** Erros esperados das extensões voltam com a mensagem para a UI; o resto vira "erro interno". */
async function extCall(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ExtensionError) throw new IpcError(err.message);
    throw err;
  } finally {
    pushState();
  }
}

/** Extensões ligadas na conta que têm página para abrir (botões da célula e menu de contexto). */
function extensionPagesFor(id) {
  const info = extensions?.info() ?? {};
  return store.data.extensions
    .filter((e) => e.enabledAccounts.includes(id) && info[e.id]?.page)
    .map((e) => ({ name: info[e.id].shortName || e.name, open: () => extensions.open({ id: e.id, accountId: id }).catch(() => {}) }));
}

// ---- atalhos, foco por clique e menu de contexto ----

function runShortcut(action) {
  if (action.type === 'open-add') {
    win?.webContents.focus(); // o teclado vai para o diálogo, mesmo vindo de dentro de um jogo
    sendUiCommand({ type: 'open-add' });
    return;
  }
  if (action.type === 'toggle-pause') {
    togglePause();
    return;
  }
  if (action.type === 'toggle-game-mode') {
    toggleGameMode();
    return;
  }
  if (action.type === 'reload') {
    if (store.data.focusedId) accounts.reload(store.data.focusedId);
    return;
  }
  const target = shortcutTarget(action, store.data);
  if (!target) return;
  setFocused(target);
  accounts.focusView(target); // o teclado vai junto para a conta escolhida
}

/** before-input-event da UI e de todas as contas: só atalhos reconhecidos são consumidos. */
function onBeforeInput(event, input) {
  const action = matchShortcut(input);
  if (action) {
    event.preventDefault();
    runShortcut(action);
  } else if (input?.isAutoRepeat && matchShortcut({ ...input, isAutoRepeat: false })) {
    event.preventDefault(); // atalho segurado (ex.: F5): engole a repetição sem agir de novo
  }
}

/** "Reiniciar conta" interrompe o jogo por alguns segundos: pede confirmação (auditoria rodada 3, B3). */
async function confirmRestart(id) {
  const acc = store.data.accounts.find((a) => a.id === id);
  if (!acc || !win || win.isDestroyed()) return;
  const wait = optimizer.manualWait(id, 'full');
  if (wait > 0) {
    // B3: intervalo mínimo entre reinícios manuais; avisa em vez de perguntar
    await showOptimizeError(`Aguarde ${Math.ceil(wait / 1000)} s para reiniciar esta conta de novo.`);
    return;
  }
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['Reiniciar', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    title: 'Reiniciar conta',
    message: `Reiniciar "${acc.name}" para liberar memória?`,
    detail: 'O jogo fecha e reabre na mesma página, com o mesmo login. Leva alguns segundos.',
  });
  if (response === 0) await optimizer.run(id, 'full', 'manual');
}

/** Erro legível de uma otimização pedida pelo menu de contexto (o botão da célula mostra o seu na própria UI). */
async function showOptimizeError(err) {
  if (!win || win.isDestroyed()) return;
  const text = typeof err === 'string' ? err : err instanceof IpcError ? err.message : 'Não foi possível otimizar esta conta.';
  await dialog.showMessageBox(win, { type: 'info', buttons: ['OK'], title: 'Otimização de memória', message: text.charAt(0).toUpperCase() + text.slice(1) });
}

/** Exporta o backup (backup.js: sem ids, cookies, partições, tokens nem logins) para o arquivo escolhido. */
async function exportBackup() {
  if (!win || win.isDestroyed()) return { saved: false };
  const stamp = new Date().toISOString().slice(0, 10);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Exportar configurações',
    defaultPath: path.join(app.getPath('documents'), `IdleStack-backup-${stamp}.json`),
    filters: [{ name: 'Backup do IdleStack', extensions: ['json'] }],
  });
  if (canceled || !filePath) return { saved: false };
  try {
    writeFileAtomic(filePath, JSON.stringify(buildBackup(store.data), null, 2));
  } catch {
    throw new IpcError('não foi possível gravar o arquivo');
  }
  return { saved: true, accounts: store.data.accounts.length };
}

/** Importa um backup: lê, valida (sanitizeConfig), mostra o resumo e pede confirmação nativa. */
async function importBackup() {
  if (!win || win.isDestroyed()) return { imported: false };
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Importar configurações',
    properties: ['openFile'],
    filters: [{ name: 'Backup do IdleStack', extensions: ['json'] }],
  });
  if (canceled || !filePaths?.length) return { imported: false };
  let raw;
  try {
    const st = fs.statSync(filePaths[0]);
    if (!st.isFile() || st.size > BACKUP_MAX_BYTES) throw new BackupError('arquivo grande demais ou inválido');
    raw = parseBackup(fs.readFileSync(filePaths[0], 'utf8'));
  } catch (err) {
    throw new IpcError(err instanceof BackupError ? err.message : 'não foi possível ler o arquivo');
  }
  const preview = planImport(store.data, raw).summary;
  if (!win || win.isDestroyed()) return { imported: false };
  const { response } = await dialog.showMessageBox(win, importDialog(preview, path.basename(filePaths[0])));
  if (response !== 0) return { imported: false };
  // o config pode ter mudado com o diálogo aberto: planeja de novo sobre o atual
  const { config, summary } = planImport(store.data, raw);
  store.update((d) => Object.assign(d, config));
  const added = new Set(summary.addedIds);
  scheduleStarts(store.data.accounts.filter((a) => added.has(a.id) && a.running));
  refresh();
  const { addedIds, ...rest } = summary;
  return { imported: true, ...rest };
}

async function confirmClearData(id) {
  const acc = store.data.accounts.find((a) => a.id === id);
  if (!acc || !win || win.isDestroyed()) return false;
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Cancelar', 'Limpar dados'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: 'Limpar dados desta conta',
    message: `Limpar os dados de "${acc.name}"?`,
    detail: 'Isso apaga login e progresso local desta conta (cookies, armazenamento e cache). Não dá para desfazer.',
  });
  if (response !== 1 || !store.data.accounts.some((a) => a.id === id)) return false;
  logEvent(id, 'dados-limpos');
  await accounts.clearData(id); // sai da página, limpa e volta para a URL da conta
  return true;
}

function showContextMenu(wc, id, params) {
  const acc = store.data.accounts.find((a) => a.id === id);
  if (!acc || !win || win.isDestroyed() || wc.isDestroyed()) return;
  const nav = wc.navigationHistory;
  const template = contextMenuTemplate({
    params,
    canGoBack: nav.canGoBack(),
    canGoForward: nav.canGoForward(),
    muted: acc.muted,
    alwaysNormal: acc.kind === 'live' ? null : acc.alwaysNormal === true,
    extensions: extensionPagesFor(id),
    actions: {
      back: () => !wc.isDestroyed() && (accounts.expectNavigation(id), nav.goBack()),
      forward: () => !wc.isDestroyed() && (accounts.expectNavigation(id), nav.goForward()),
      reload: () => accounts.reload(id),
      copy: (text) => clipboard.writeText(String(text ?? '')),
      toggleMute: () => {
        const current = store.data.accounts.find((a) => a.id === id);
        if (current) handlers['accounts:update']({ id, muted: !current.muted });
      },
      edit: () => sendUiCommand({ type: 'edit-account', id }),
      toggleAlwaysNormal: () => {
        const current = store.data.accounts.find((a) => a.id === id);
        if (current) handlers['accounts:update']({ id, alwaysNormal: !current.alwaysNormal });
      },
      optimizeLight: () => optimizer.run(id, 'light', 'manual').catch((err) => showOptimizeError(err).catch(() => {})),
      optimizeFull: () => confirmRestart(id).catch((err) => showOptimizeError(err).catch(() => {})),
      clearData: () => confirmClearData(id).catch(() => {}),
    },
  });
  Menu.buildFromTemplate(template).popup({ window: win });
}

const USER_INPUT = new Set(['mouseDown', 'rawKeyDown', 'keyDown']);

/** Ligações de cada webContents de conta (chamado pelo AccountManager ao criar a view). */
function wireAccountContents(wc, id) {
  wc.on('before-input-event', onBeforeInput);
  // Foco por clique: só um clique real do mouse muda a conta em foco. O evento 'focus' não serve:
  // o Chromium foca sozinho a conta que carrega/recarrega (bug 1 da rodada 2).
  wc.on('input-event', (_e, input) => {
    // clique ou tecla: a otimização automática não reinicia uma conta que está sendo usada
    if (USER_INPUT.has(input.type)) {
      auto?.noteInput(id);
      gameMode?.noteInput(id); // Modo jogo: a conta usada retoma na hora e roda normal por alguns segundos
    }
    if (input.type !== 'mouseDown') return;
    accounts.clearPendingFocus();
    if (store.data.accounts.some((a) => a.id === id)) setFocused(id);
  });
  wc.on('context-menu', (_e, params) => showContextMenu(wc, id, params));
  // I-a (rodada 5): tela cheia pedida por uma conta estacionada não traz a janela de estacionamento para a tela
  wc.on('enter-html-full-screen', () => {
    if (accounts?.parked) fixParkWindow();
  });
}

function createWindow() {
  const { maximized } = store.data.window;
  // rodada 6: tamanho e posição lembrados; posição fora de todas as telas → centralizada na principal
  windowPlan = restoreWindowBounds(store.data.window, screen.getAllDisplays(), screen.getPrimaryDisplay());
  win = new BrowserWindow({
    x: windowPlan.x,
    y: windowPlan.y,
    width: windowPlan.width,
    height: windowPlan.height,
    minWidth: 800,
    minHeight: 500,
    show: false,
    title: 'IdleStack',
    icon: APP_ICON,
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    webPreferences: webPrefsForUi(path.join(here, '../preload/ui.cjs')),
    ...quietWindowOptions(), // modo de teste e2e: nasce fora da tela
  });
  hardenUiContents(win.webContents);
  win.webContents.on('before-input-event', onBeforeInput);
  win.once('ready-to-show', () => {
    if (START_HIDDEN) return; // início com o Windows: fica na bandeja até o usuário abrir
    if (maximized && !isQuiet()) win.maximize();
    revealWindow(win);
  });
  win.on('show', () => {
    everShown = true;
  });
  // segundo plano (fase 2): estaciona as contas ao minimizar/esconder e traz de volta ao restaurar
  for (const ev of ['minimize', 'restore', 'hide', 'show']) win.on(ev, syncParking);
  win.on('close', onWindowClose);
  // B2 (rodada 5): desligar/sair do Windows não emite before-quit; grava o que estava adiado (foco, janela)
  for (const ev of ['query-session-end', 'session-end']) win.on(ev, () => store?.flush());

  let saveTimer = null;
  const saveWindow = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!win || win.isDestroyed()) return; // a janela pode ter fechado antes do timer (win vira null)
      // retângulo "normal" (o de antes de maximizar), mesmo com a janela maximizada
      const next = windowToSave({ normalBounds: win.getNormalBounds(), maximized: win.isMaximized(), minimized: win.isMinimized() });
      if (!next) return;
      if (isQuiet()) {
        // modo de teste e2e: a janela está fora da tela de propósito; a posição não é gravada
        next.x = store.data.window.x;
        next.y = store.data.window.y;
      }
      store.update((d) => {
        d.window = next;
      });
    }, 400);
  };
  win.on('resize', saveWindow);
  win.on('move', saveWindow);
  win.on('maximize', saveWindow);
  win.on('unmaximize', saveWindow);
  win.on('closed', () => {
    if (livesWin && !livesWin.isDestroyed()) livesWin.close();
    monitor?.stop();
    clearStartTimers(); // B5: nenhum início atrasado depois de a janela fechar
    clearTimeout(saveTimer); // nada de gravar posição de uma janela que já fechou
    accounts?.close();
    accounts?.unpark();
    win = null;
  });

  win.loadFile(path.join(here, '../renderer/index.html'));
}

app.on('web-contents-created', (_e, wc) => {
  // rodada 8 (achado 12): nasce negando janelas e navegação para fora de http(s)/chrome-extension; UI, contas,
  // popups e páginas de extensão instalam as regras próprias depois (o setWindowOpenHandler delas substitui)
  denyByDefault(wc);
  wc.on('will-attach-webview', (event) => event.preventDefault()); // S12: nada de <webview>
  // M1 (rodada 4): página de fundo/remote criada pelo Electron para extensões não abre janelas nem navega para fora
  if (isExtensionBackgroundContents(wc)) hardenExtensionBackground(wc);
});

app.on('second-instance', () => showWindow());

/** Apaga as pastas das contas removidas antes que qualquer sessão delas seja aberta nesta execução. */
function purgeRemovedPartitions() {
  const left = store.data.pendingDeletes.filter((id) => {
    try {
      fs.rmSync(path.join(app.getPath('userData'), 'Partitions', `acct-${id}`), { recursive: true, force: true });
      return false;
    } catch {
      return true; // tenta de novo no próximo início
    }
  });
  if (left.length !== store.data.pendingDeletes.length) {
    store.update((d) => {
      d.pendingDeletes = left;
    });
  }
}

app.whenReady().then(() => {
  // Sem menu padrão do Electron: tira atalhos como Ctrl+Shift+I (ferramentas de desenvolvedor) e Ctrl+R da UI.
  Menu.setApplicationMenu(null);
  // 1.3.2: registro de eventos só neste computador (userData/eventos.log)
  eventLog = new EventLog({ dir: app.getPath('userData') });
  logEvent(null, 'app', `aberto (versão ${app.getVersion()})`);
  for (const [ev, text] of [
    ['suspend', 'PC entrou em suspensão'],
    ['resume', 'PC saiu da suspensão'],
    ['lock-screen', 'tela bloqueada'],
    ['unlock-screen', 'tela desbloqueada'],
  ]) {
    powerMonitor.on(ev, () => logEvent(null, 'sistema', text));
  }
  // S5: os jogos veem um Chrome comum, sem "IdleStack/x" nem "Electron/x".
  app.userAgentFallback = cleanUserAgent(app.userAgentFallback);
  configureSession(session.defaultSession);
  // rodada 6: as notificações do Windows saem com o nome do app (o instalador usa o mesmo AppUserModelID)
  if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID);
  if (QUIET_E2E) {
    // além da tela mais à direita, depois da área da janela de estacionamento
    const p = offscreenPosition(screen.getAllDisplays());
    enableQuietWindows({ x: p.x + 4_000, y: p.y });
  }
  store = new ConfigStore(app.getPath('userData'));
  store.load();
  purgeRemovedPartitions();
  createWindow();
  accounts = new AccountManager({
    win,
    onChange: pushState,
    getConfig: () => store.data,
    onContents: wireAccountContents,
    // só contas com alguma extensão ligada esperam a sessão ficar pronta
    prepare: (id) => (extensions?.enabledFor(id).length || extensions?.hasLoaded(id) ? extensions.prepare(id) : null),
    createParkWindow,
    live: LIVE_OPTIONS,
    beforeClose: (id) => gameMode?.wake(id) ?? null, // 1.3.0: página congelada volta a rodar antes de fechar
    isCycling: (id) => gameMode?.cycling(id) === true,
    onLiveLink: onGameLiveLink, // 1.3.1: live clicada no jogo vai para a janela Lives da conta
    onEvent: (id, type, detail) => {
      logEvent(id, type, detail); // 1.3.2: registro de eventos por conta
      // 1.3.3: conexão do jogo caindo em ciclo no Modo jogo → a conta para de congelar
      if (type === 'conexao' || type === 'conexao-erro') gameMode?.noteConnection(id);
      // 1.3.6: o jogo recarregou a página sozinho (desconexão) → aviso do Windows e do celular
      if (type === 'recarregou-sozinha' && !isPaused()) {
        alerts.noteEvent(id, 'reloaded');
        scheduleAlertFlush();
      }
    },
  });
  if (START_HIDDEN) accounts.park(); // as contas já nascem estacionadas
  lives = new LiveManager({
    getConfig: () => store.data,
    sessionFor: (id) => accounts.sessionFor(id),
    createHostWindow: createParkWindow, // fora da tela, não focável, fora da barra de tarefas
    onChange: pushState, // janela Lives, contador do botão 📺 na UI principal e bloqueio de suspensão
    onEvent: logEvent, // 1.3.4: estado das lives (travou, recarregou, encerrada e por quê) no registro da conta
    ...LIVES_OPTIONS,
  });
  // 1.3.0: 🎮 Modo jogo — contas ligadas e lives abertas; congelamento em ciclos, sem desenhar e prioridade baixa
  gameMode = new GameModeController({
    listTargets: () => [
      ...[...accounts.runtimes.values()].map((rt) => ({ id: rt.acc.id, kind: 'account', acc: rt.acc, wc: rt.view.webContents })),
      ...[...(lives?.runs.values() ?? [])].map((rt) => ({ id: `live|${rt.key}`, kind: 'live', wc: rt.view.webContents })),
    ],
    getSettings: () => store.data.gameMode,
    isPaused,
    pidsOf: (wc) => [wc.getOSProcessId(), ...(wc.mainFrame?.framesInSubtree ?? []).map((f) => f.osProcessId)],
    appPids: () => new Set(app.getAppMetrics().map((m) => m.pid)),
    setNoPaint: (on) => accounts.setNoPaint(on),
    reshow: (id) => accounts.reshow(id),
    onExempt: (id, { count, seconds }) =>
      logEvent(id, 'modo-jogo', `parou de congelar esta conta: a conexão do jogo caiu ${count} vezes em ${seconds} s (continua sem desenhar e com prioridade baixa até fechar o IdleStack)`),
    onChange: pushState,
  });
  if (START_HIDDEN) gameMode.autoSync(true);
  createTray();
  applyLoginItem();
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, onDisplaysChanged); // M1
  if (DEV) {
    // só em desenvolvimento/e2e: estado do segundo plano para os testes conferirem
    globalThis.__multideckBackground = () => ({
      parked: accounts.parked,
      refocused: accounts.lastRefocusId ?? null,
      power: power.active,
      paused: isPaused(),
      sampling: monitor?.running === true,
      trayNotices,
      park: accounts.parkWin && !accounts.parkWin.isDestroyed() ? { bounds: accounts.parkWin.getBounds(), fullscreenable: accounts.parkWin.isFullScreenable() } : null,
      tray: tray && !tray.isDestroyed() ? { tooltip: trayInfo().tooltip } : null,
      trayMenu: tray && !tray.isDestroyed() ? trayInfo() : null,
      windowPlan,
    });
    // 1.3.0: estado do Modo jogo para os e2e (ciclo, prioridade, erros)
    // O e2e da medição roda SEM o Playwright ligado às páginas (a emulação de foco do Playwright impede o Chromium de
    // congelar): fala com o main pelo inspetor do Node (só em desenvolvimento) e usa estas funções.
    globalThis.__idlexGameMode = {
      snapshot: () => gameMode.snapshot(),
      priorityOf: (pid) => os.getPriority(pid),
      set: (on) => handlers['app:gameMode'](validate('app:gameMode', { on })),
      addAccount: (name, url) => handlers['accounts:add'](validate('accounts:add', { name, url })),
      updateAccount: (patch) => handlers['accounts:update'](validate('accounts:update', patch)),
      status: () => accounts.snapshot(),
      pidOf: (id) => accounts.contentsOf(id)?.getOSProcessId() ?? null,
      titleOf: (id) => accounts.contentsOf(id)?.getTitle() ?? null, // a página falsa do e2e publica os contadores no título
      cpuSeconds: () => Object.fromEntries(app.getAppMetrics().map((m) => [m.pid, m.cpu.cumulativeCPUUsage])),
      lifecycleAttached: (id) => lifecycleAttached(accounts.contentsOf(id)),
      quit: () => requestQuit(),
    };
    // 1.2.0: estado das lives para os e2e (o que está aberto, janela de fora da tela e "Abrir no navegador")
    globalThis.__idlexLives = {
      snapshot: () => lives.snapshot(),
      opened: () => [...lives.runs.values()].map((rt) => ({ key: rt.key, url: rt.view.webContents.getURL(), where: rt.where, state: rt.watch.state })),
      browser: () => [...livesTestLog],
      logins: () => liveLoginWindows.filter((w) => !w.isDestroyed()).map((w) => w.webContents.getURL()),
      tick: () => lives.tick(),
    };
    // rodada 6: avisos registrados, o rastreador (o e2e encurta os intervalos) e o clique de uma notificação
    globalThis.__multideckAlerts = {
      log: () => alertLog.map((n) => ({ ...n })),
      tracker: alerts,
      click: (i) => openFromAlert(alertLog[i]?.accountId),
    };
  }
  extensions = new ExtensionManager({
    dir: path.join(app.getPath('userData'), 'extensions'),
    getConfig: () => store.data,
    updateConfig: (mutator) => store.update(mutator),
    sessionFor: (id) => accounts.sessionFor(id),
    isRunning: (id) => accounts.isRunning(id),
    reloadAccount: (id) => accounts.reload(id),
    getWin: () => (win && !win.isDestroyed() ? win : null),
    onChange: pushState,
    isPaused,
  });
  extensions.start();
  // atualizações: pastas observadas (fs.watch) + tique a cada 10 min; a loja só 1×/dia, com extensão da loja
  // instalada e fora da pausa (sem extensão da loja = nenhuma rede, S1)
  // rodada 8: aviso de versão nova do IdleStack (no máximo 1×/dia, fora da pausa; desligável no ⚙). Em
  // desenvolvimento/e2e não consulta sozinho (S1: o app de teste não faz rede própria).
  appUpdate = new AppUpdateChecker({
    fetchImpl: sessionFetcher(net, session.fromPartition(UPDATE_PARTITION)),
    getConfig: () => store.data,
    saveLastCheck: (at) =>
      store.update((d) => {
        d.appUpdates = { ...d.appUpdates, lastCheck: at };
      }),
    isPaused,
    currentVersion: app.getVersion(),
    onChange: pushState,
    ...(UPDATE_TEST_SERVER ? { url: `${UPDATE_TEST_SERVER}/api/releases/latest` } : {}),
  });
  // rodada 9: "Atualizar agora" — pasta temporária própria, caixa nativa e instalador desacoplado ao sair
  appInstaller = new AppInstaller({
    fetchImpl: appUpdate.fetchImpl,
    dir: path.join(app.getPath('temp'), DEV ? 'IdleStack-update-dev' : 'IdleStack-update'),
    sourcesFor: (v) => updateSources(v, { testServer: UPDATE_TEST_SERVER }),
    confirm: confirmInstall,
    launch: (file) => {
      if (DEV) {
        updateTestLog.push({ file, at: Date.now() }); // executor falso: nada roda em desenvolvimento
        return;
      }
      app.once('quit', () => spawnInstaller(file)); // depois de as contas fecharem e o config gravar
      app.quit();
    },
    onChange: pushState,
  });
  phone = new PhoneNotifier({
    post: ntfyPoster(net, session.fromPartition(NTFY_PARTITION)),
    getConfig: () => store.data,
    isPaused,
    serverOverride: NTFY_TEST_SERVER,
  });
  if (DEV) {
    // só em desenvolvimento/e2e: forçar a consulta (servidor falso), responder a caixa nativa e ver o executor falso
    globalThis.__idlexUpdate = {
      check: () => appUpdate.tick({ force: true }),
      answer: (yes) => {
        updateTestHooks.confirm = yes;
      },
      launched: () => updateTestLog.map((x) => ({ ...x })),
      dir: () => appInstaller.dir,
      phoneLog: () => phone.log.map((x) => ({ ...x })),
    };
  }
  const extTick = () => {
    if (!DEV) appUpdate?.tick();
    return extensions?.tick();
  };
  const firstTick = setTimeout(extTick, EXT_FIRST_TICK_MS);
  firstTick.unref?.();
  setInterval(extTick, EXT_TICK_MS).unref?.();
  startResources();
  pauser = new PauseController({
    stopViews: () => {
      extensions?.closeAll(); // janelas de páginas de extensão também saem
      // mesmo caminho do desligar: espera o pagehide de cada jogo; as lives também fecham
      return Promise.all([accounts.pause(), lives?.pause()]);
    },
    allowStarts: () => {
      accounts.resume();
      lives?.resume();
    },
    stopSampling: () => monitor?.stop(),
    startSampling: () => monitor?.start(),
    clearStarts: clearStartTimers,
    scheduleStarts,
    getConfig: () => store.data,
    onChange: pushState,
  });
  registerIpc(ipcMain, () => win?.webContents, handlers);
  // S16: a janela Lives tem allowlist própria e só a página dela pode chamar estes canais
  registerIpc(ipcMain, () => (livesWin && !livesWin.isDestroyed() ? livesWin.webContents : null), livesHandlers, LIVES_VALIDATORS);
  lives.start();

  // Liga as contas aos poucos para não sobrecarregar a máquina nem o servidor do jogo, e só depois de a UI
  // carregar: assim a UI já mandou o layout e cada jogo nasce no seu retângulo (e a UI é sempre a 1ª página).
  let started = false;
  const startAccounts = () => {
    if (started || quitting || !win || win.isDestroyed()) return;
    started = true;
    scheduleStarts(store.data.accounts.filter((a) => a.running));
  };
  win.webContents.once('did-finish-load', startAccounts);
  const fallback = setTimeout(() => {
    startTimers.delete(fallback);
    startAccounts();
  }, UI_LOAD_FALLBACK_MS); // não depende só do evento
  startTimers.add(fallback);
});

/** Medição a cada 2 s, otimização manual e automática (contrato da rodada 3). */
function startResources() {
  optimizer = new Optimizer({
    getContents: (id) => accounts.contentsOf(id),
    recreate: (id) => accounts.recreate(id),
    measure: (id) => monitor.measure(id),
    onResult: (id, record) => {
      const mb = (n) => (typeof n === 'number' ? `${Math.round(n)} MB` : '?');
      logEvent(id, 'otimizada', `${record.mode === 'full' ? 'reinício' : 'leve'} ${record.reason === 'manual' ? 'por você' : 'automática (limite de RAM)'}: ${mb(record.beforeMB)} → ${mb(record.afterMB)}`);
      accounts.setOptimization(id, record);
      if (record.reason === 'manual') auto.recordManual(id, record.mode, record.at);
    },
    hold: (id) => gameMode?.hold(id) ?? null, // 1.3.0: a conta sai do ciclo do Modo jogo durante a otimização
  });
  auto = new AutoOptimizer({
    run: (id, mode, reason) => optimizer.run(id, mode, reason),
    // 1.3.0: conta congelando no Modo jogo não entra na otimização automática (a amostra não vale)
    isBusy: (id) => optimizer.isBusy(id) || gameMode?.cycling(id) === true,
    setNote: (id, note) => accounts.setAutoNote(id, note),
  });
  monitor = new ResourceMonitor({
    getMetrics: () => app.getAppMetrics(),
    getContents: () => [...accounts.contentsEntries(), ...(lives?.contentsEntries() ?? [])],
    getLimits: () => Object.fromEntries(store.data.accounts.map((a) => [a.id, a.memLimitMB])),
    cores: os.availableParallelism(),
    onSample: (full) => {
      // as lives (chave "live|…") vão para a janela Lives; a UI principal e a otimização automática só veem contas
      const liveMetrics = {};
      const accountsOnly = {};
      for (const [k, m] of Object.entries(full.accounts)) {
        if (k.startsWith('live|')) liveMetrics[k.slice(5)] = m;
        else accountsOnly[k] = m;
      }
      const snap = { ...full, accounts: accountsOnly };
      lives?.onMetrics(liveMetrics);
      pushLivesState();
      if (win && !win.isDestroyed()) win.webContents.send('metrics', snap);
      auto.onSample(snap);
    },
  });
  monitor.start();
}

app.on('before-quit', (event) => {
  quitting = true; // o X deixa fechar; nenhuma conta liga mais (B5)
  clearStartTimers();
  clearTimeout(alertTimer); // sair (as contas fecham) não vira aviso de queda
  monitor?.stop();
  gameMode?.disable().catch(() => {}); // 1.3.0: nada sai congelado (cada página também é retomada antes de fechar)
  store?.flush();
  extensions?.closeAll();
  extensions?.stopWatching();
  const livesGone = lives?.close();
  accounts?.close();
  accounts?.unpark();
  power.sync(false);
  // páginas de uma pausa recém-pedida ainda saindo também são esperadas
  if (quitReady || !accounts || (accounts.runtimes.size === 0 && !pauser?.closing)) return;
  // B2 (rodada 5): espera as páginas saírem (pagehide/IndexedDB dos jogos gravam ao sair), no máximo QUIT_STOP_MS
  event.preventDefault();
  if (quitStopping) return;
  quitStopping = true;
  Promise.race([Promise.all([accounts.stopAll(), pauser?.stopping, livesGone]), new Promise((r) => setTimeout(r, QUIT_STOP_MS))])
    .catch(() => {})
    .finally(() => {
      quitReady = true;
      store?.flush();
      app.quit();
    });
});
app.on('will-quit', () => {
  logEvent(null, 'app', 'fechado');
  if (tray && !tray.isDestroyed()) tray.destroy();
  tray = null;
});
app.on('window-all-closed', () => app.quit());
