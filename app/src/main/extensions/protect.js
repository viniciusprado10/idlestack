// Proteção fixa das páginas de login/conta do Google contra extensões de terceiros (S33, docs/SEGURANCA.md).
// Módulo puro (sem Electron): testado em test/ext-protecao.test.js. Vale sempre, independente do config.
//
// Duas camadas, porque o Electron não tem a política `runtime_blocked_hosts` do Chrome:
// 1) na cópia instalada do manifest, todo content script ganha `exclude_matches` com os hosts protegidos e os
//    padrões que miram SÓ esses hosts saem de `matches`/`host_permissions` (a verificação da assinatura e da
//    loja é feita antes, sobre o pacote original; o `treeHash` gravado já é o da cópia protegida);
// 2) na sessão da conta, `onBeforeRequest` cancela toda requisição de origem `chrome-extension://` (service
//    worker, páginas e iframes da extensão) para esses hosts.

/** Hosts do fluxo de login/conta do Google (exatos, sem subdomínios; nunca google.com inteiro). */
export const PROTECTED_HOSTS = Object.freeze([
  'accounts.google.com',
  'myaccount.google.com',
  'passwords.google.com',
  'accounts.youtube.com',
  'oauth2.googleapis.com',
]);

const PROTECTED = new Set(PROTECTED_HOSTS);

export const PROTECTION_NOTE = 'Não terá acesso às páginas de login do Google (proteção do IdleStack).';

export function isProtectedHost(host) {
  return PROTECTED.has(String(host ?? '').toLowerCase().replace(/\.$/, ''));
}

export function isProtectedUrl(url) {
  try {
    const u = new URL(url);
    return ['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol) && isProtectedHost(u.hostname);
  } catch {
    return false;
  }
}

/** `exclude_matches` acrescentado a cada content script. */
export const PROTECTED_EXCLUDES = Object.freeze(PROTECTED_HOSTS.map((h) => `*://${h}/*`));

/** Padrões de URL do webRequest para os hosts protegidos (http/https e WebSocket). */
export function protectedRequestPatterns() {
  return PROTECTED_HOSTS.flatMap((h) => ['*', 'ws', 'wss'].map((s) => `${s}://${h}/*`));
}

function parsePattern(p) {
  const text = String(p).trim().toLowerCase();
  if (text === '<all_urls>') return { all: true };
  const m = /^([a-z*][a-z0-9+.*-]*):\/\/([^/]*)(\/.*)?$/.exec(text);
  if (!m) return null;
  return { scheme: m[1], host: m[2].replace(/:(\*|\d*)$/, '') };
}

const WEB_SCHEMES = new Set(['*', 'http', 'https', 'ws', 'wss']);

/** O padrão pode alcançar algum host protegido? (na dúvida, sim) */
export function patternCoversProtected(p) {
  const pat = parsePattern(p);
  if (!pat) return true;
  if (pat.all) return true;
  if (!WEB_SCHEMES.has(pat.scheme)) return false;
  if (pat.host === '*') return true;
  if (pat.host.startsWith('*.')) {
    const base = pat.host.slice(2);
    return PROTECTED_HOSTS.some((h) => h === base || h.endsWith(`.${base}`));
  }
  return isProtectedHost(pat.host);
}

/** O padrão mira SÓ hosts protegidos (ex.: `https://accounts.google.com/*`)? Esses saem da cópia instalada. */
export function patternOnlyProtected(p) {
  const pat = parsePattern(p);
  if (!pat || pat.all || !WEB_SCHEMES.has(pat.scheme)) return false;
  const host = pat.host.startsWith('*.') ? pat.host.slice(2) : pat.host;
  return PROTECTED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

const isHostLike = (p) => typeof p === 'string' && (p.trim().toLowerCase() === '<all_urls>' || /^[a-z*][a-z0-9+.*-]*:\/\//i.test(p.trim()));
const keepList = (list) => (Array.isArray(list) ? list.filter((p) => !(isHostLike(p) && patternOnlyProtected(p))) : list);

/**
 * Cópia protegida do manifest (idempotente): cada content script ganha os `exclude_matches` dos hosts
 * protegidos; padrões só de hosts protegidos saem de matches/host_permissions/permissions (e o content script
 * que ficar sem `matches` sai). Não mexe em nada mais.
 */
export function protectManifest(manifest) {
  const out = { ...manifest };
  for (const k of ['host_permissions', 'optional_host_permissions', 'permissions', 'optional_permissions']) {
    if (Array.isArray(out[k])) out[k] = keepList(out[k]);
  }
  if (Array.isArray(out.content_scripts)) {
    out.content_scripts = out.content_scripts
      .map((cs) => {
        if (!cs || typeof cs !== 'object' || Array.isArray(cs)) return cs;
        const matches = keepList(cs.matches);
        if (Array.isArray(matches) && !matches.length) return null;
        const prev = Array.isArray(cs.exclude_matches) ? cs.exclude_matches : [];
        return { ...cs, matches, exclude_matches: [...new Set([...prev, ...PROTECTED_EXCLUDES])] };
      })
      .filter((cs) => cs !== null);
  }
  return out;
}

/** Requisição feita por uma extensão (service worker, página, iframe ou janela `chrome-extension://`). */
export function isExtensionRequest(details) {
  if (String(details?.initiatorOrigin ?? '').startsWith('chrome-extension:')) return true;
  for (const src of [details?.frame, details?.webContents]) {
    try {
      const url = typeof src?.getURL === 'function' ? src.getURL() : src?.url;
      if (String(url ?? '').startsWith('chrome-extension:')) return true;
    } catch {}
  }
  return false;
}

/** Decisão do `onBeforeRequest` da conta: bloqueio do usuário (`blockedHosts`) ou proteção fixa. */
export function shouldCancelRequest(details, blockedHosts = []) {
  let host;
  try {
    host = new URL(details.url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (blockedHosts.some((h) => host === h || host.endsWith(`.${h}`))) return true;
  return isProtectedUrl(details.url) && isExtensionRequest(details);
}
