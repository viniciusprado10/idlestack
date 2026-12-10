// Leitura do manifest.json de uma extensão e relatório de permissões/riscos mostrado antes de instalar.
// Módulo puro: testado em test/ext-manifest.test.js. Regras próprias (ver docs/SEGURANCA.md, S21/S26–S31).

import { patternCoversProtected, PROTECTION_NOTE } from './protect.js';

export class ManifestError extends Error {}

/**
 * Permissões que exigem confirmação dupla explícita: dão à extensão poder sobre a conta inteira
 * (cookies, todo o tráfego, depuração, proxy, programas do computador, outras extensões).
 */
export const DANGEROUS_PERMISSIONS = Object.freeze([
  'debugger',
  'cookies',
  'webRequest',
  'webRequestBlocking',
  'proxy',
  'nativeMessaging',
  'management',
]);

/** Permissões que só merecem um aviso (não bloqueiam). */
const NOTABLE_PERMISSIONS = {
  tabs: 'vê o endereço das páginas abertas nesta conta',
  scripting: 'pode injetar código nas páginas que alcança',
  clipboardRead: 'lê a área de transferência',
  clipboardWrite: 'escreve na área de transferência',
  history: 'lê o histórico',
  downloads: 'pode baixar arquivos',
  declarativeNetRequest: 'pode bloquear ou alterar requisições',
  declarativeNetRequestWithHostAccess: 'pode bloquear ou alterar requisições',
  webNavigation: 'acompanha a navegação',
  privacy: 'altera configurações de privacidade',
  identity: 'pede login em contas (OAuth)',
  geolocation: 'pede a localização',
};

/** APIs que o Electron não oferece: a extensão pode ficar pela metade (aviso). */
const UNSUPPORTED_PERMISSIONS = ['notifications', 'contextMenus', 'sidePanel', 'offscreen', 'tabGroups', 'bookmarks', 'sessions', 'tts', 'idle', 'identity', 'downloads', 'history', 'commands'];

const VERSION_RE = /^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){0,3}$/;

export function isChromeVersion(v) {
  return typeof v === 'string' && VERSION_RE.test(v) && v.split('.').every((n) => Number(n) <= 65535);
}

/** Limites do manifest: passou disso, o pacote é RECUSADO (nunca truncado: o Chromium veria o que o relatório não viu). */
export const MANIFEST_LIMITS = Object.freeze({ maxItems: 200, maxItemLength: 512, maxContentScripts: 100 });

/** 2º nível típico de sufixo público (co.uk, com.br, gov.au...): `*.` + isso alcança um país inteiro. */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'ne', 'or', 'go', 'gob', 'mil', 'nic', 'ltd', 'plc', 'sch', 'nom', 'biz', 'info', 'gen', 'web', 'int', 'res', 'lg', 'ed', 'gv', 'blog', 'art', 'tv']);

/**
 * Padrão de host que alcança qualquer site, um domínio de topo/sufixo público inteiro ou arquivos locais.
 * A porta é ignorada ("*://*:*" e "https://*:443" com qualquer caminho são amplos). Padrão que não dá para
 * entender = amplo.
 */
export function isBroadHostPattern(p) {
  if (typeof p !== 'string') return true;
  const text = p.trim().toLowerCase();
  if (text === '<all_urls>') return true;
  const m = /^([a-z*][a-z0-9+.*-]*):\/\/([^/]*)(\/.*)?$/.exec(text);
  if (!m) return true; // na dúvida, amplo
  const [, scheme, rawHost] = m;
  if (scheme === 'file') return true;
  if (scheme !== '*' && !['http', 'https', 'ws', 'wss', 'ftp', 'urn'].includes(scheme)) return true;
  const host = rawHost.replace(/:(\*|\d*)$/, ''); // tira a porta
  if (host === '*' || host === '' || host.includes(':') || host.includes('@')) return true;
  if (!host.startsWith('*.')) return host.includes('*'); // curinga no meio do nome: não é padrão válido
  const rest = host.slice(2);
  if (!rest || rest.includes('*')) return true;
  const labels = rest.split('.');
  if (labels.some((l) => !l)) return true;
  if (labels.length === 1) return true; // *.com, *.io, *.xn--p1ai, *.123
  if (labels.length === 2 && (SECOND_LEVEL.has(labels[0]) || (labels[1].length === 2 && labels[0].length <= 3))) return true; // *.co.uk, *.com.br
  return false;
}

/**
 * Auditoria rodada 8 (achado 3): padrão (não amplo) que alcança um site do Google onde mora o login da conta:
 * google.com e qualquer subdomínio (inclusive os regionais, google.com.br), ou um host protegido (S33). Esses
 * exigem confirmação dupla: a extensão agiria com o login Google daquela conta.
 */
export function isGooglePattern(p) {
  if (isBroadHostPattern(p)) return false; // amplo já é perigo por si
  if (patternCoversProtected(p)) return true;
  const h = hostOfPattern(p);
  return Boolean(h) && /(^|\.)google\.com(\.[a-z]{2})?$/.test(h);
}

/** Lista de strings do manifest; formato inválido ou acima dos limites → ManifestError (recusa). */
function strictList(v, what, max = MANIFEST_LIMITS.maxItems) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new ManifestError(`"${what}" precisa ser uma lista`);
  if (v.length > max) throw new ManifestError(`"${what}" tem itens demais (máx. ${max})`);
  for (const x of v) {
    if (typeof x !== 'string') throw new ManifestError(`"${what}" tem item que não é texto`);
    if (x.length > MANIFEST_LIMITS.maxItemLength) throw new ManifestError(`"${what}" tem item longo demais`);
  }
  return v;
}

const looksLikeHost = (p) => p.trim().toLowerCase() === '<all_urls>' || /^[a-z*][a-z0-9+.*-]*:\/\//i.test(p.trim());

/** Textos __MSG_nome__ resolvidos pelo _locales (pt_BR, pt, default_locale, en). */
export function localize(text, manifest, readLocale) {
  if (typeof text !== 'string') return '';
  const m = /^__MSG_(\w+)__$/.exec(text.trim());
  if (!m || typeof readLocale !== 'function') return text;
  const key = m[1].toLowerCase();
  for (const loc of ['pt_BR', 'pt', manifest.default_locale, 'en', 'en_US']) {
    if (typeof loc !== 'string' || !/^[A-Za-z_]{2,10}$/.test(loc)) continue;
    const messages = readLocale(loc);
    if (!messages || typeof messages !== 'object') continue;
    for (const [k, v] of Object.entries(messages)) {
      if (k.toLowerCase() === key && typeof v?.message === 'string') return v.message;
    }
  }
  return text;
}

/** Caminho relativo seguro dentro do pacote (para páginas e scripts citados no manifest). */
export function safeRelPath(p) {
  if (typeof p !== 'string') return null;
  const clean = p.replace(/^\/+/, '').split(/[?#]/)[0];
  if (!clean || clean.length > 300 || /[\\:\u0000-\u001f]/.test(clean)) return null;
  const parts = clean.split('/');
  if (parts.some((x) => !x || x === '.' || x === '..')) return null;
  return parts.join('/');
}

function cleanLabel(v, max) {
  return String(v ?? '')
    .replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, '')
    .trim()
    .slice(0, max);
}

/** Hosts citados no código (https://host), para sugerir bloqueios de rede. Ignora referências de padrão. */
const IGNORED_CODE_HOSTS = /(^|\.)(w3\.org|example\.(com|org|net)|schema\.org|opensource\.org|stackoverflow\.com|d-project\.com|denso-wave\.com|mozilla\.org|localhost)$/i;

export function hostsInCode(texts, max = 32) {
  const out = new Set();
  for (const t of texts) {
    for (const m of String(t).matchAll(/\bhttps?:\/\/([a-z0-9][a-z0-9.-]{0,251}[a-z0-9])(?=[/:"'`?#\s)]|$)/gi)) {
      const h = m[1].toLowerCase();
      if (!h.includes('.') || IGNORED_CODE_HOSTS.test(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h)) continue;
      out.add(h);
      if (out.size >= max) return [...out];
    }
  }
  return [...out];
}

/** Host de um padrão de match (sem o "*."), ou null. */
export function hostOfPattern(p) {
  const m = /^[a-z*]+:\/\/(\*\.)?([^/:*]+)/i.exec(String(p));
  return m ? m[2].toLowerCase() : null;
}

/**
 * Relatório de uma extensão a partir do manifest e da lista de arquivos.
 * `files`: nomes relativos do pacote; `readText(name)` devolve o texto de um arquivo (ou null).
 * Lança ManifestError se o manifest for inválido.
 */
export function analyzeManifest(manifest, { files = [], readText = () => null } = {}) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new ManifestError('manifest.json inválido');
  const mv = manifest.manifest_version;
  // só MV3: MV2 tem página de fundo (webContents fora das travas do app) e está obsoleto no Chrome
  if (mv !== 3) throw new ManifestError('só extensões Manifest V3 são aceitas');
  if (!isChromeVersion(manifest.version)) throw new ManifestError('versão inválida no manifest.json');
  const readLocale = (loc) => {
    try {
      return JSON.parse(String(readText(`_locales/${loc}/messages.json`) ?? 'null').replace(/^﻿/, ''));
    } catch {
      return null;
    }
  };
  const name = cleanLabel(localize(manifest.name, manifest, readLocale), 80);
  if (!name) throw new ManifestError('extensão sem nome');
  const shortName = cleanLabel(localize(manifest.short_name, manifest, readLocale), 40);
  const description = cleanLabel(localize(manifest.description, manifest, readLocale), 300);

  // nada é truncado nem ignorado: o que o Chromium vai respeitar é exatamente o que entra no relatório
  const rawPerms = strictList(manifest.permissions, 'permissions');
  const rawOptional = strictList(manifest.optional_permissions, 'optional_permissions');
  const permissions = rawPerms.filter((p) => !looksLikeHost(p));
  const optionalPermissions = rawOptional.filter((p) => !looksLikeHost(p));
  const hostPermissions = [...strictList(manifest.host_permissions, 'host_permissions'), ...rawPerms.filter(looksLikeHost)];
  const optionalHosts = [...strictList(manifest.optional_host_permissions, 'optional_host_permissions'), ...rawOptional.filter(looksLikeHost)];
  if (manifest.content_scripts !== undefined && !Array.isArray(manifest.content_scripts)) throw new ManifestError('"content_scripts" precisa ser uma lista');
  const contentScripts = manifest.content_scripts ?? [];
  if (contentScripts.length > MANIFEST_LIMITS.maxContentScripts) throw new ManifestError(`content scripts demais (máx. ${MANIFEST_LIMITS.maxContentScripts})`);
  const csMatches = [];
  let mainWorld = false;
  let allFrames = false;
  for (const cs of contentScripts) {
    if (!cs || typeof cs !== 'object' || Array.isArray(cs)) throw new ManifestError('content script inválido');
    csMatches.push(...strictList(cs.matches, 'content_scripts.matches'));
    strictList(cs.js, 'content_scripts.js');
    strictList(cs.css, 'content_scripts.css');
    if (cs.world !== undefined && cs.world !== 'ISOLATED') mainWorld = true; // MAIN (ou valor estranho: na dúvida, MAIN)
    if (cs.all_frames === true || cs.match_about_blank === true || cs.match_origin_as_fallback === true) allFrames = true;
  }
  const hosts = [...new Set([...hostPermissions, ...csMatches])];

  const danger = [];
  const broad = [...new Set([...hosts, ...optionalHosts].filter(isBroadHostPattern))];
  if (broad.length) danger.push(`alcança qualquer site da conta (${broad.join(', ')}), inclusive páginas de login`);
  const google = [...new Set([...hosts, ...optionalHosts].filter(isGooglePattern))];
  if (google.length) danger.push(`alcança sites do Google (${google.join(', ')}), onde fica o login da sua conta Google`);
  for (const p of [...permissions, ...optionalPermissions]) {
    if (DANGEROUS_PERMISSIONS.includes(p.trim())) danger.push(`permissão "${p}"`);
  }
  // o Electron não deixa barrar chrome.scripting nos hosts protegidos (S33): scripting + amplo/Google = perigo
  if ((broad.length || google.length) && [...permissions, ...optionalPermissions].some((p) => p.trim() === 'scripting')) {
    danger.push('permissão "scripting" com acesso amplo ou ao Google: pode injetar código até numa página de login do Google aberta na conta (o IdleStack não consegue impedir isso)');
  }

  const warnings = [];
  if (mainWorld) warnings.push('Roda código junto com o código do jogo (world: MAIN): enxerga e pode alterar tudo da página.');
  if (allFrames) warnings.push('Roda também dentro dos quadros (iframes) das páginas.');
  for (const p of permissions) if (NOTABLE_PERMISSIONS[p]) warnings.push(`"${p}": ${NOTABLE_PERMISSIONS[p]}.`);
  if (optionalHosts.length) warnings.push(`Pode pedir acesso a mais sites depois: ${optionalHosts.join(', ')}.`);
  const csp = manifest.content_security_policy;
  const cspText = typeof csp === 'string' ? csp : JSON.stringify(csp ?? '');
  if (/unsafe-eval/.test(cspText)) warnings.push('A política de segurança da extensão permite eval (código gerado em tempo de execução).');
  if (manifest.externally_connectable) warnings.push('Aceita mensagens de sites externos (externally_connectable).');
  // S33: content scripts e requisições da extensão nunca alcançam as páginas de login do Google
  if ([...hosts, ...optionalHosts].some(patternCoversProtected)) {
    warnings.push(PROTECTION_NOTE);
    if ([...permissions, ...optionalPermissions].includes('scripting')) {
      warnings.push('Limite: com "scripting", o Electron não deixa o IdleStack barrar injeção de código por chrome.scripting numa aba que esteja numa página de login do Google.');
    }
  }
  const unsupported = permissions.filter((p) => UNSUPPORTED_PERMISSIONS.includes(p));
  if (unsupported.length) warnings.push(`APIs que o IdleStack (Electron) não tem: ${unsupported.join(', ')}. Partes da extensão podem não funcionar.`);

  const bg = manifest.background && typeof manifest.background === 'object' ? manifest.background : {};
  const serviceWorker = safeRelPath(bg.service_worker);
  const workerType = bg.type === 'module' ? 'module' : 'classic';
  if (bg.service_worker && !serviceWorker) throw new ManifestError('caminho inválido em background.service_worker');
  if (bg.page !== undefined || bg.scripts !== undefined) throw new ManifestError('página de fundo (background.page/scripts) não é aceita: só service worker');

  // páginas que o deck sabe abrir
  const fileSet = new Set(files);
  const action = manifest.action ?? manifest.browser_action ?? null;
  const popup = safeRelPath(action?.default_popup);
  const options = safeRelPath(manifest.options_ui?.page ?? manifest.options_page);
  const pages = files.filter((f) => /\.html?$/i.test(f) && !f.startsWith('_')).slice(0, 50);
  let page = null;
  let pageReason = null;
  if (popup && fileSet.has(popup)) {
    page = popup;
    pageReason = 'popup';
  } else if (options && fileSet.has(options)) {
    page = options;
    pageReason = 'options';
  } else if (pages.length === 1) {
    // action sem popup: o clique é tratado pelo service worker (chrome.action.onClicked), que o deck não
    // consegue disparar. Se a extensão tem uma única página, é ela que o clique abriria.
    page = pages[0];
    pageReason = 'single-page';
  }
  const actionTitle = cleanLabel(localize(action?.default_title, manifest, readLocale), 80);

  const texts = files.filter((f) => /\.(m?js|html?|json)$/i.test(f) && !f.startsWith('_metadata/')).map((f) => readText(f) ?? '');
  const ownHosts = new Set(hosts.map(hostOfPattern).filter(Boolean));
  const codeHosts = hostsInCode(texts).filter((h) => ![...ownHosts].some((o) => h === o || h.endsWith(`.${o}`)));

  return {
    name,
    shortName,
    description,
    version: manifest.version,
    manifestVersion: mv,
    permissions,
    optionalPermissions,
    hosts,
    optionalHosts,
    mainWorld,
    serviceWorker,
    workerType,
    page,
    pageReason,
    pages,
    actionTitle,
    hasAction: Boolean(action),
    danger,
    warnings,
    codeHosts,
  };
}

/**
 * Caixa nativa de confirmação de acesso perigoso (auditoria rodada 8, achado 6), mostrada pelo main antes de
 * instalar/atualizar ou de ligar numa conta. Botão 1 = confirmar; o padrão e o Esc cancelam.
 */
export function dangerConfirmDialog({ action, name, danger = [], account = '' }) {
  const verb = action === 'enable' ? 'Ligar' : action === 'update' ? 'Atualizar' : 'Instalar';
  const where = action === 'enable' && account ? ` na conta "${account}"` : '';
  const list = danger.slice(0, 8).map((d) => `• ${d}`).join('\n');
  return {
    type: 'warning',
    buttons: ['Cancelar', `${verb} mesmo assim`],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: 'Acesso perigoso',
    message: `${verb} "${name}"${where}?`,
    detail: `Esta extensão pede acessos perigosos:\n${list}\n\nEla vai agir com o login das contas onde estiver ligada, nos sites que alcança. Só continue se confia no autor.`,
  };
}
