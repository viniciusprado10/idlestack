// Regras de segurança centralizadas (ver docs/SEGURANCA.md).
// As funções puras são testadas em test/security.test.js; as que recebem objetos do Electron
// usam só a API pública e são cobertas pelos testes ponta a ponta.
import { quietWindowOptions, revealWindow } from './quiet.js';
import { originInfo, originLabel } from '../shared/origin.js';

export { originInfo, originLabel };

/** S6: uma partição persistente por conta. */
export function accountPartition(id) {
  return `persist:acct-${id}`;
}

const BASE_PREFS = Object.freeze({
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  webviewTag: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  experimentalFeatures: false,
  spellcheck: false, // evita download de dicionários (S1)
  backgroundThrottling: false, // jogos idle precisam continuar rodando
});

/** S12: única fábrica de webPreferences do app. */
export function webPrefsForUi(preloadPath) {
  return { ...BASE_PREFS, preload: preloadPath };
}

export function webPrefsForAccount(id) {
  return { ...BASE_PREFS, partition: accountPartition(id) }; // sem preload: a página do jogo não tem ponte com o app
}

/**
 * Página de extensão (popup/opções/"cockpit"): MESMA partição da conta, sandbox, sem preload nosso.
 * Assim a página só enxerga o chrome.storage e as abas daquela conta (S6/S27).
 */
export function webPrefsForExtensionPage(accountId) {
  return { ...BASE_PREFS, partition: accountPartition(accountId) };
}

/**
 * Navegação de uma janela de extensão: só páginas da própria extensão (chrome-extension://<id>/) e
 * https do site do jogo da conta (mesmo host ou subdomínio de `siteUrl`). Nada de file:, data:, outros sites.
 */
export function isExtensionPageNavigationAllowed(url, extId, siteUrl) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return false;
  }
  if (u.protocol === 'chrome-extension:') return u.hostname === extId;
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const site = hostOf(siteUrl);
  if (!site) return false;
  const h = u.hostname.toLowerCase();
  return h === site || h.endsWith(`.${site}`);
}

/**
 * B3 (auditoria rodada 4): navegações iniciadas pelo navegador (ex.: chrome.tabs.update({url}) de uma extensão,
 * loadURL) não passam por will-navigate. did-start-navigation vê todas: se o destino não é permitido, para.
 */
export function stopDisallowedNavigations(wc, allowed) {
  wc.on('did-start-navigation', (details, legacyUrl, _inPlace, legacyMain) => {
    const url = details?.url ?? legacyUrl;
    const main = details?.isMainFrame ?? legacyMain;
    // stop() síncrono dentro do evento derruba o processo principal (visto no Electron 45): adia um tique
    if (main && !allowed(String(url ?? ''))) setImmediate(() => !wc.isDestroyed() && wc.stop());
  });
}

/**
 * M1 (auditoria rodada 4): webContents que o Electron cria sozinho para extensões (página de fundo, 'remote').
 * MV2 já é recusado; isto é a segunda trava: sem window.open e navegação presa à própria extensão.
 */
export function isExtensionBackgroundContents(wc) {
  const type = wc?.getType?.();
  return type === 'backgroundPage' || type === 'remote';
}

export function hardenExtensionBackground(wc) {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  const guard = (event, url) => {
    let origin = null;
    try {
      const cur = new URL(wc.getURL());
      origin = cur.protocol === 'chrome-extension:' && cur.host ? `chrome-extension://${cur.host}` : null; // .origin é 'null' para esquemas não especiais
    } catch {}
    const target = String(url ?? '');
    if (!target.startsWith('chrome-extension://') || (origin && !target.startsWith(`${origin}/`))) event.preventDefault();
  };
  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard);
  wc.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) guard(event, event.url);
  });
}

/** Regras da janela de extensão: navegação presa, sem popups, sem <webview>. */
export function hardenExtensionPageContents(wc, extId, siteUrl) {
  const guard = (event, url) => {
    if (!isExtensionPageNavigationAllowed(url, extId, siteUrl)) event.preventDefault();
  };
  stopDisallowedNavigations(wc, (url) => isExtensionPageNavigationAllowed(url, extId, siteUrl));
  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard);
  wc.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) guard(event, event.url);
  });
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
}

/** Padrões de URL (webRequest) que cobrem um host e seus subdomínios. */
export function blockedHostPatterns(hosts) {
  // `*://` do Chromium cobre só http/https: WebSocket precisa de ws:// e wss:// explícitos (B1, auditoria rodada 4)
  return hosts.flatMap((h) => ['*', 'ws', 'wss'].flatMap((s) => [`${s}://${h}/*`, `${s}://*.${h}/*`]));
}

/** S13: permissões liberadas para páginas de jogo. Todo o resto é negado. */
export const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write']);

export function isPermissionAllowed(permission) {
  return ALLOWED_PERMISSIONS.has(permission);
}

/** S14: só http(s) navega dentro das contas. */
export function isNavigationAllowed(url) {
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/** Provedores de login que costumam abrir popup. */
export const LOGIN_HOSTS = [
  'accounts.google.com',
  'discord.com',
  'www.facebook.com',
  'id.twitch.tv',
  'github.com',
  'appleid.apple.com',
  'login.microsoftonline.com',
  'login.live.com',
  'steamcommunity.com',
  // passos intermediários comuns desses logins
  'accounts.youtube.com',
  'm.facebook.com',
  'www.twitch.tv',
];

function hostOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

function related(a, b) {
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

/**
 * Otimização completa (rodada 3): a página atual só é reaberta se for do mesmo site da URL configurada
 * (mesmo host ou subdomínio, http/https). Senão (login de terceiros, página de erro, about:blank) volta
 * para a configurada.
 */
export function isSameSite(currentUrl, configuredUrl) {
  const a = hostOf(currentUrl);
  const b = hostOf(configuredUrl);
  return Boolean(a && b && related(a, b));
}

/**
 * URL que a otimização completa reabre (auditoria rodada 3, B6): a página atual só se for http(s),
 * ≤ 2048 caracteres, sem credenciais e no MESMO host ou num subdomínio da configurada (nunca o domínio
 * pai, ex.: github.io). Retornos de login (?code/token/state) perdem a query. Senão, a configurada.
 */
export function recreateUrl(currentUrl, configuredUrl) {
  let cur;
  let conf;
  try {
    cur = new URL(String(currentUrl || ''));
    conf = new URL(String(configuredUrl || ''));
  } catch {
    return configuredUrl;
  }
  if (String(currentUrl).length > 2048) return configuredUrl;
  if (cur.protocol !== 'https:' && cur.protocol !== 'http:') return configuredUrl;
  if (cur.username || cur.password) return configuredUrl;
  const h = cur.hostname.toLowerCase();
  const base = conf.hostname.toLowerCase();
  if (!base || (h !== base && !h.endsWith('.' + base))) return configuredUrl;
  if (['code', 'token', 'state', 'access_token', 'id_token'].some((k) => cur.searchParams.has(k))) cur.search = '';
  return cur.href;
}

/**
 * S14: decide o que fazer com window.open de uma página de jogo.
 * 'popup' = janela filha na mesma partição (login, mesmo site); 'deny' = bloqueia.
 * Nunca abre o navegador do sistema sozinho (problema visto no estudo).
 */
export function decideWindowOpen(openerUrl, targetUrl) {
  if (targetUrl === 'about:blank') return 'popup';
  const target = hostOf(targetUrl);
  if (!target) return 'deny';
  const opener = hostOf(openerUrl);
  if (opener && related(opener, target)) return 'popup';
  if (LOGIN_HOSTS.some((h) => related(target, h))) return 'popup';
  return 'deny';
}

/**
 * M2 (auditoria rodada 2): um popup aberto por uma conta só navega para o mesmo site de quem abriu
 * ou para provedores de login — senão um popup sem barra de endereço viraria página falsa de login.
 */
export function isPopupNavigationAllowed(openerUrl, url) {
  return url !== 'about:blank' && decideWindowOpen(openerUrl, url) === 'popup';
}

/** S5: tira do User-Agent os tokens que identificam o app e o Electron. */
export function cleanUserAgent(ua) {
  return String(ua || '')
    .replace(/\s(meu-deck|multi[- ]?deck|multi[- ]?idle|idlex|idle-?stack|Electron)\/\S+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** S15: tipos de arquivo que nunca são baixados. */
const BLOCKED_DOWNLOAD = /\.(exe|msi|msix|appx|bat|cmd|com|scr|pif|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|lnk|reg|dll|cpl|jar|docm|xlsm|pptm|iso|img|vhd|vhdx)$/i;

export function isDownloadBlocked(filename) {
  return BLOCKED_DOWNLOAD.test(String(filename || '').trim());
}

/**
 * Aplica as regras a uma sessão de conta (uma vez por partição).
 * `denyNow(permission)`: recusa extra do momento. I-a (rodada 5): com as contas estacionadas, a tela cheia de
 * uma conta traria a janela principal minimizada de volta para a tela; ela é recusada até o usuário voltar.
 */
export function configureSession(ses, { denyNow = () => false, onDownloadBlocked = () => {} } = {}) {
  const allowed = (permission) => isPermissionAllowed(permission) && !denyNow(permission);
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(allowed(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => allowed(permission));
  ses.setDevicePermissionHandler(() => false);
  // auditoria rodada 8 (achado 8): download negado por padrão (qualquer tipo); a UI mostra "download bloqueado"
  ses.on('will-download', (event, item, wc) => {
    event.preventDefault();
    try {
      onDownloadBlocked(cleanFileName(item?.getFilename?.()), wc ?? null);
    } catch {}
  });
  // achado 11: escolha de dispositivo HID/serial/USB pedida pela página → nenhum (S13)
  for (const ev of SELECT_DEVICE_EVENTS) {
    ses.on?.(ev, (event, _details, callback) => {
      event.preventDefault();
      if (typeof callback === 'function') callback('');
    });
  }
}

/** Eventos de sessão em que a página pede para escolher um dispositivo (Electron 45): sempre negados. */
export const SELECT_DEVICE_EVENTS = Object.freeze(['select-hid-device', 'select-serial-port', 'select-usb-device']);

/** Bluetooth (evento do webContents): negado em contas e popups. */
export function denyBluetooth(wc) {
  wc.on?.('select-bluetooth-device', (event, _devices, callback) => {
    event.preventDefault();
    if (typeof callback === 'function') callback('');
  });
}

/** Nome de arquivo para o aviso: sem caracteres de controle, no máximo 80 caracteres. */
export function cleanFileName(name) {
  return String(name ?? '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 80);
}

/** Título fixo de um popup de conta: "endereço — nome da conta" (a página não muda; ver hardenAccountContents). */
export function popupTitle(url, accountName) {
  const label = originLabel(originInfo(url)) || '…';
  const name = String(accountName ?? '').trim();
  return name ? `${label} — ${name}` : label;
}

/**
 * Login com Google: o Google recusa navegadores embutidos que se apresentam como um Chrome comum
 * ("este navegador pode não ser seguro"), mas aceita quem se identifica como outro navegador.
 * SÓ nas páginas de login do Google o UA ganha o nosso token; os jogos continuam vendo o UA limpo (S5).
 */
export const GOOGLE_LOGIN_URLS = ['https://accounts.google.com/*'];

export function googleLoginUserAgent(ua) {
  return `${cleanUserAgent(ua)} IdleStack/1.0`;
}

export function useGoogleLoginUserAgent(ses) {
  const ua = googleLoginUserAgent(ses.getUserAgent());
  ses.webRequest.onBeforeSendHeaders({ urls: GOOGLE_LOGIN_URLS }, (details, cb) => cb({ requestHeaders: { ...details.requestHeaders, 'User-Agent': ua } }));
}

/**
 * M2 (auditoria rodada 5): o Electron não tem bloqueador de popups. Uma conta só abre popup logo depois de um
 * clique ou tecla real NELA (até POPUP_GESTURE_MS) e nunca com as contas estacionadas (janela minimizada ou na
 * bandeja): um iframe de anúncio não abre janelas sozinho por cima do que o usuário estiver fazendo.
 */
export const POPUP_GESTURE_MS = 5_000;
/** Popup que nasce em about:blank precisa navegar para um destino permitido neste prazo, senão fecha. */
export const BLANK_POPUP_MS = 5_000;

export function popupAllowed({ now, lastInputAt, parked }) {
  if (parked === true) return false;
  if (typeof lastInputAt !== 'number' || typeof now !== 'number') return false;
  const age = now - lastInputAt;
  return age >= 0 && age <= POPUP_GESTURE_MS;
}

/**
 * Aplica as regras de navegação a um webContents de conta (e aos popups que ele abrir).
 * `mayOpenPopup()`: gesto recente e não estacionada (popupAllowed); sem ela, nenhum popup abre.
 */
export function hardenAccountContents(wc, { mayOpenPopup = () => false, accountName = () => '', onLiveLink = null } = {}) {
  const guard = (event, url) => {
    if (!isNavigationAllowed(url)) event.preventDefault();
  };
  // 1.3.1: link de live da Twitch/Kick clicado no jogo vai para as Lives desta conta (só com clique real recente)
  const liveLink = (url) => typeof onLiveLink === 'function' && mayOpenPopup() && onLiveLink(url, wc.getURL()) === true;
  wc.on('will-navigate', (event, url) => {
    if (event.isMainFrame !== false && liveLink(url)) return event.preventDefault();
    guard(event, url);
  });
  wc.on('will-redirect', guard);
  stopDisallowedNavigations(wc, (url) => isNavigationAllowed(url));
  wc.setWindowOpenHandler(({ url }) => {
    if (liveLink(url)) return { action: 'deny' };
    if (decideWindowOpen(wc.getURL(), url) !== 'popup') return { action: 'deny' };
    if (!mayOpenPopup()) return { action: 'deny' }; // M2: sem gesto real recente, ou estacionada
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 560,
        height: 760,
        autoHideMenuBar: true,
        ...quietWindowOptions(), // modo de teste e2e: fora da tela
        show: false, // aparece só depois de checado (about:blank espera a navegação)
        webPreferences: { ...BASE_PREFS }, // a partição é herdada de quem abriu
      },
    };
  });
  denyBluetooth(wc);
  wc.on('did-create-window', (child, details) => {
    hardenPopupContents(child.webContents, wc.getURL());
    pinPopupTitle(child, details?.url, accountName);
    if (details?.url === 'about:blank' || !details?.url) holdBlankPopup(child);
    else revealWindow(child); // modo de teste e2e: sem roubar o foco
  });
}

/**
 * Rodada 8 (achado 2): o título do popup é do main ("endereço — conta"); a página não troca (page-title-updated
 * bloqueado, como nas janelas de extensão) e o endereço acompanha cada navegação.
 */
export function pinPopupTitle(child, url, accountName = () => '') {
  const set = (u) => {
    if (!child.isDestroyed?.()) child.setTitle?.(popupTitle(u, accountName()));
  };
  child.on?.('page-title-updated', (e) => e.preventDefault());
  set(url);
  const pwc = child.webContents;
  pwc?.on?.('did-navigate', (_e, u) => set(u));
  pwc?.on?.('did-navigate-in-page', (_e, u, isMainFrame) => {
    if (isMainFrame !== false) set(u);
  });
}

/**
 * M2 (rodada 5): popup em about:blank pode receber document.write de quem abriu (sem nenhuma navegação, logo
 * sem will-navigate): seria uma tela de login falsa sem barra de endereço. Ele fica escondido até navegar para
 * um destino permitido (os guardas de hardenPopupContents já barram os outros); se não navegar em
 * BLANK_POPUP_MS, fecha.
 */
export function holdBlankPopup(child, { timeoutMs = BLANK_POPUP_MS } = {}) {
  const pwc = child.webContents;
  let settled = false;
  const finish = (show) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    pwc.off?.('did-navigate', onNavigate);
    if (child.isDestroyed?.()) return;
    if (show) revealWindow(child);
    else child.close();
  };
  const onNavigate = (_e, url) => {
    if (/^https?:/i.test(String(url || ''))) finish(true);
  };
  pwc.on('did-navigate', onNavigate);
  const timer = setTimeout(() => finish(false), timeoutMs);
  timer.unref?.();
  child.once?.('closed', () => {
    settled = true;
    clearTimeout(timer);
  });
}

/** Popup aberto por uma conta: mesmas regras + navegação presa ao site de origem ou a login conhecido. */
export function hardenPopupContents(wc, openerUrl) {
  const guard = (event, url) => {
    if (!isNavigationAllowed(url) || !isPopupNavigationAllowed(openerUrl, url)) event.preventDefault();
  };
  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard);
  wc.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) guard(event, event.url);
  });
  stopDisallowedNavigations(wc, (url) => url === 'about:blank' || (isNavigationAllowed(url) && isPopupNavigationAllowed(openerUrl, url)));
  wc.setWindowOpenHandler(() => ({ action: 'deny' })); // popup não abre outro popup
  denyBluetooth(wc);
}

/**
 * Auditoria rodada 8 (achado 12): todo webContents nasce negando janelas e navegação. Quem tem regra própria
 * (UI, contas, popups, extensões) instala a sua depois e o setWindowOpenHandler dela substitui este; o guarda
 * de navegação só barra o que sai de http(s)/chrome-extension/arquivo da UI.
 */
export function denyByDefault(wc) {
  wc.setWindowOpenHandler?.(() => ({ action: 'deny' }));
  wc.on?.('will-navigate', (event, url) => {
    if (!isDefaultNavigationAllowed(wc, url)) event.preventDefault();
  });
  denyBluetooth(wc);
}

/** Navegação permitida pelo guarda padrão: http(s) e chrome-extension:// (contas, popups, extensões). */
export function isDefaultNavigationAllowed(_wc, url) {
  return /^(https?|chrome-extension):/i.test(String(url ?? ''));
}

/** A UI nunca navega nem abre janelas. */
export function hardenUiContents(wc) {
  wc.on('will-navigate', (event) => event.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
}
