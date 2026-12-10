// Download de extensões da Chrome Web Store: a ÚNICA rede própria do app (S2/S26), e só por ação do usuário.
// Destino fixo (clients2.google.com) e redirecionamentos só para hosts de download do Google.
// Testado em test/ext-download.test.js com um fetch falso.
import { isExtensionId } from './crx.js';
import { parseUpdateCheck, UPDATECHECK_MAX_BYTES } from './updates.js';

export class DownloadError extends Error {}

export const DOWNLOAD_LIMITS = Object.freeze({ timeoutMs: 60_000, maxBytes: 30 * 1024 * 1024, maxRedirects: 5 });

/** Lista exibida na UI ("O que sai deste computador"): é exatamente o que este módulo aceita contatar. */
export const DOWNLOAD_HOSTS = Object.freeze({
  start: 'clients2.google.com',
  redirectSuffixes: ['googleusercontent.com', 'gvt1.com', 'google.com'],
});

/** fetch de uma sessão do Electron (a sessão de download é em memória e não tem cookies de conta: S4). */
// Um salto por chamada: o redirecionamento NÃO é seguido aqui (downloadCrx confere o destino antes).
// O `fetch` do Electron recusa redirect:'manual' ("Redirect was cancelled"), por isso usamos net.request.
export const sessionFetcher = (net, ses) => (url, init = {}) =>
  new Promise((resolve, reject) => {
    const req = net.request({ url, method: 'GET', session: ses, credentials: 'omit', useSessionCookies: false, redirect: 'manual', cache: 'no-store' });
    const headersOf = (h) => ({ get: (k) => [h?.[k.toLowerCase()]].flat()[0] ?? null });
    const onAbort = () => {
      req.abort();
      reject(new Error('abort'));
    };
    init.signal?.addEventListener('abort', onAbort, { once: true });
    req.on('redirect', (status, _method, redirectUrl) => {
      req.abort();
      resolve({ status, ok: false, headers: { get: (k) => (k.toLowerCase() === 'location' ? redirectUrl : null) } });
    });
    req.on('response', (res) => {
      const it = res[Symbol.asyncIterator]();
      init.signal?.addEventListener('abort', () => res.destroy?.(), { once: true });
      resolve({
        status: res.statusCode,
        ok: res.statusCode >= 200 && res.statusCode < 300,
        headers: headersOf(res.headers),
        body: { getReader: () => ({ read: () => it.next() }) },
      });
    });
    req.on('error', (err) => reject(err));
    req.end();
  });

/** Aceita um ID (32 letras a–p) ou um link da loja (chromewebstore.google.com / chrome.google.com/webstore). */
export function parseStoreInput(input) {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (text.length > 2048) return null;
  if (isExtensionId(text)) return text;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);
  const okHost =
    (host === 'chromewebstore.google.com' && parts[0] === 'detail') ||
    (host === 'chrome.google.com' && parts[0] === 'webstore' && parts[1] === 'detail');
  if (!okHost) return null;
  const id = parts.find((p) => isExtensionId(p));
  return id ?? null;
}

export function storeDownloadUrl(id, chromeVersion) {
  if (!isExtensionId(id)) throw new DownloadError('ID de extensão inválido');
  const prod = /^\d+(\.\d+){0,3}$/.test(String(chromeVersion)) ? chromeVersion : '140.0.0.0';
  const x = encodeURIComponent(`id=${id}&installsource=ondemand&uc`);
  return `https://${DOWNLOAD_HOSTS.start}/service/update2/crx?response=redirect&prodversion=${prod}&acceptformat=crx3&x=${x}`;
}

/** Consulta de atualização (response=updatecheck): um `x` por extensão com a versão instalada. */
export function storeUpdateCheckUrl(items, chromeVersion) {
  if (!items.length || items.length > 50) throw new DownloadError('lista de extensões inválida');
  const prod = /^\d+(\.\d+){0,3}$/.test(String(chromeVersion)) ? chromeVersion : '140.0.0.0';
  const xs = items.map(({ id, version }) => {
    if (!isExtensionId(id) || !/^\d+(\.\d+){0,3}$/.test(String(version))) throw new DownloadError('extensão inválida');
    return `x=${encodeURIComponent(`id=${id}&v=${version}&uc`)}`;
  });
  return `https://${DOWNLOAD_HOSTS.start}/service/update2/crx?response=updatecheck&prodversion=${prod}&acceptformat=crx3&${xs.join('&')}`;
}

export const UPDATECHECK_LIMITS = Object.freeze({ timeoutMs: 30_000, maxBytes: UPDATECHECK_MAX_BYTES });

/**
 * Pergunta à loja se há versão nova (mesma sessão em memória, sem cookies, mesmo host fixo). Sem
 * redirecionamentos: a resposta vem direto de clients2.google.com. → Map id → versão anunciada.
 */
export async function checkStoreUpdates(items, { fetchImpl, chromeVersion, limits = UPDATECHECK_LIMITS }) {
  const url = storeUpdateCheckUrl(items, chromeVersion);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), limits.timeoutMs);
  try {
    const res = await fetchImpl(url, { method: 'GET', credentials: 'omit', redirect: 'manual', cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) throw new DownloadError(`a loja respondeu ${res.status}`);
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > limits.maxBytes) throw new DownloadError('resposta grande demais');
    const buf = await readLimited(res, limits.maxBytes, ctrl);
    return parseUpdateCheck(buf.toString('utf8'));
  } catch (err) {
    if (err instanceof DownloadError) throw err;
    if (ctrl.signal.aborted) throw new DownloadError('a loja demorou demais para responder');
    throw new DownloadError('falha de rede ao consultar a Chrome Web Store');
  } finally {
    clearTimeout(timer);
  }
}

/** Redirecionamento aceito: https, sem credenciais, porta padrão, host do Google de download. */
export function isAllowedRedirect(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return false;
  const h = u.hostname.toLowerCase();
  return DOWNLOAD_HOSTS.redirectSuffixes.some((s) => h === s || h.endsWith(`.${s}`));
}

/**
 * Baixa o CRX. `fetchImpl(url, init)` = fetch de uma sessão em memória, sem cookies (credentials: 'omit').
 * Segue no máximo 5 redirecionamentos, conferindo cada destino. Corta em 30 MB e em 60 s.
 */
export async function downloadCrx(id, { fetchImpl, chromeVersion, limits = DOWNLOAD_LIMITS }) {
  let url = storeDownloadUrl(id, chromeVersion);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), limits.timeoutMs);
  try {
    for (let hop = 0; hop <= limits.maxRedirects; hop++) {
      const res = await fetchImpl(url, {
        method: 'GET',
        credentials: 'omit',
        redirect: 'manual',
        cache: 'no-store',
        signal: ctrl.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get('location');
        if (!next) throw new DownloadError('a loja respondeu sem endereço de download');
        const abs = new URL(next, url).href;
        if (!isAllowedRedirect(abs)) throw new DownloadError(`redirecionamento recusado para ${new URL(abs).hostname}`);
        url = abs;
        continue;
      }
      if (res.status === 204 || res.status === 404) throw new DownloadError('extensão não encontrada na Chrome Web Store');
      if (!res.ok) throw new DownloadError(`a loja respondeu ${res.status}`);
      const declared = Number(res.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > limits.maxBytes) throw new DownloadError('pacote grande demais (máx. 30 MB)');
      return await readLimited(res, limits.maxBytes, ctrl);
    }
    throw new DownloadError('redirecionamentos demais');
  } catch (err) {
    if (err instanceof DownloadError) throw err;
    if (ctrl.signal.aborted) throw new DownloadError('o download demorou mais de 60 s');
    throw new DownloadError('falha de rede ao baixar da Chrome Web Store');
  } finally {
    clearTimeout(timer);
  }
}

async function readLimited(res, max, ctrl) {
  if (!res.body?.getReader) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > max) throw new DownloadError('pacote grande demais (máx. 30 MB)');
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  // B6 (auditoria rodada 4): o corte de 60 s vale também para a leitura do corpo, mesmo se o stream nunca terminar
  const aborted = new Promise((_r, reject) => {
    const stop = () => reject(new DownloadError('o download demorou mais de 60 s'));
    if (ctrl.signal.aborted) stop();
    else ctrl.signal.addEventListener('abort', stop, { once: true });
  });
  aborted.catch(() => {});
  for (;;) {
    const { done, value } = await Promise.race([reader.read(), aborted]);
    if (done) break;
    total += value.length;
    if (total > max) {
      ctrl.abort();
      throw new DownloadError('pacote grande demais (máx. 30 MB)');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}
