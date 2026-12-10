// Atualização com pergunta ao usuário (rodada 9; S34 em docs/SEGURANCA.md).
// Só começa pelo clique em "Atualizar agora" e só instala depois da caixa nativa "Fechar o IdleStack e instalar…".
// - A versão vem do AppUpdateChecker (nunca da UI) e passa pelo semver estrito antes de entrar numa URL.
// - Endereços montados aqui a partir de REPO_URL: o instalador e o .sha256 em
//   github.com/<dono>/<repo>/releases/download/vX.Y.Z/, e o digest do asset na API da release (app-update.js).
// - Redirecionamento só para os hosts de assets do GitHub (ASSET_HOSTS), https, porta padrão; a API não segue nenhum.
// - Rede pelo fetcher de sessão em memória do aviso de versão (sem cookies); tempo e tamanho limitados.
// - Grava numa pasta temporária própria, nome fixo; o SHA-256 do arquivo precisa bater com o .sha256 E com o
//   digest "sha256:…" do asset na API (os dois são obrigatórios e precisam ser iguais). Confere de novo antes de abrir.
// - O instalador (NSIS do electron-builder) roda com /S e reabre o app com --updated; nada roda em DEV (o main
//   injeta um executor falso).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { REPO_URL } from './links.js';
import { STRICT_VERSION_RE, readLimited, releaseTagApiUrl, repoParts } from './app-update.js';

export const INSTALLER_NAME = 'IdleStack-Setup.exe';
// --updated: o NSIS repassa ao app ao reabrir; /S: silencioso; --force-run: reabre o app depois do modo silencioso
export const INSTALLER_ARGS = Object.freeze(['--updated', '/S', '--force-run']);
// github.com responde 302 para o armazenamento de assets: release-assets.githubusercontent.com (atual, 2025+) ou
// objects.githubusercontent.com (anterior). Nenhum outro host é aceito.
export const ASSET_HOSTS = Object.freeze(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
export const DOWNLOAD_LIMITS = Object.freeze({
  maxBytes: 300 * 1024 * 1024,
  shaMaxBytes: 1024,
  apiMaxBytes: 1024 * 1024,
  requestTimeoutMs: 15_000, // API e .sha256 (inteiros) e a primeira resposta do instalador
  idleTimeoutMs: 30_000, // instalador: sem receber nada por 30 s = desiste
  totalTimeoutMs: 30 * 60_000,
  maxRedirects: 5,
});
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export class UpdateError extends Error {}

/** Versão no formato estrito X.Y.Z, senão erro. */
export function strictVersion(v) {
  if (typeof v !== 'string' || !STRICT_VERSION_RE.test(v)) throw new UpdateError('versão inválida');
  return v;
}

/**
 * Endereços da atualização para `version`. `testServer` (http://127.0.0.1:porta) só é passado pelo main em DEV,
 * para o e2e com servidor falso; no app distribuído é sempre o GitHub.
 */
export function updateSources(version, { repoUrl = REPO_URL, testServer = null } = {}) {
  strictVersion(version);
  if (testServer) {
    const t = new URL(testServer);
    if (t.protocol !== 'http:' || t.hostname !== '127.0.0.1') throw new UpdateError('servidor de teste inválido');
    const dl = `${t.origin}/download/v${version}/${INSTALLER_NAME}`;
    return { api: `${t.origin}/api/releases/tags/v${version}`, installer: dl, sha: `${dl}.sha256`, protocol: 'http:', hosts: [t.host] };
  }
  const { owner, repo } = repoParts(repoUrl);
  const dl = `https://github.com/${owner}/${repo}/releases/download/v${version}/${INSTALLER_NAME}`;
  return { api: releaseTagApiUrl(version, repoUrl), installer: dl, sha: `${dl}.sha256`, protocol: 'https:', hosts: ASSET_HOSTS };
}

/** O endereço (inicial ou de redirecionamento) pode ser buscado? https + host da lista + porta padrão, sem usuário. */
export function isAllowedAssetUrl(url, src) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== src.protocol || u.username || u.password) return false;
  if (src.protocol === 'https:') return u.port === '' && src.hosts.includes(u.hostname);
  return src.hosts.includes(u.host);
}

/** Conteúdo do IdleStack-Setup.exe.sha256 ("<hash>  dist/IdleStack-Setup.exe" do sha256sum) → hash em minúsculas. */
export function parseShaFile(text) {
  const m = /^([0-9a-fA-F]{64})(?:[ \t]+\*?(\S+))?$/.exec(String(text ?? '').trim());
  if (!m) throw new UpdateError('arquivo .sha256 inválido');
  if (m[2] && m[2].split('/').pop() !== INSTALLER_NAME) throw new UpdateError('arquivo .sha256 de outro arquivo');
  return m[1].toLowerCase();
}

/** Resposta da API da release → { sha256, size } do IdleStack-Setup.exe (digest obrigatório). */
export function parseReleaseAsset(json, version) {
  if (!json || typeof json !== 'object' || json.tag_name !== `v${version}` || json.draft === true || json.prerelease === true) {
    throw new UpdateError('release não encontrada');
  }
  const asset = (Array.isArray(json.assets) ? json.assets : []).find((a) => a?.name === INSTALLER_NAME);
  const m = /^sha256:([0-9a-fA-F]{64})$/.exec(String(asset?.digest ?? ''));
  if (!m) throw new UpdateError('a release não informa o SHA-256 do instalador');
  if (!Number.isSafeInteger(asset.size) || asset.size <= 0) throw new UpdateError('tamanho do instalador inválido');
  return { sha256: m[1].toLowerCase(), size: asset.size };
}

/** GET com redirecionamentos só para hosts permitidos. `follow` false: qualquer 3xx é erro (API). */
export async function fetchAllowed(fetchImpl, url, src, { signal, follow = true, maxRedirects = DOWNLOAD_LIMITS.maxRedirects }) {
  let current = url;
  for (let i = 0; i <= maxRedirects; i++) {
    if (!isAllowedAssetUrl(current, src) && !(i === 0 && !follow && current === src.api)) throw new UpdateError('endereço não permitido');
    const res = await fetchImpl(current, { method: 'GET', credentials: 'omit', redirect: 'manual', cache: 'no-store', signal });
    if (REDIRECTS.has(res.status) && follow) {
      const loc = res.headers?.get?.('location');
      if (!loc) throw new UpdateError('redirecionamento sem destino');
      current = new URL(loc, current).href;
      continue;
    }
    if (res.status !== 200) throw new UpdateError(`resposta ${res.status}`);
    return res;
  }
  throw new UpdateError('redirecionamentos demais');
}

async function getText(fetchImpl, url, src, { max, timeoutMs, follow }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchAllowed(fetchImpl, url, src, { signal: ctrl.signal, follow });
    return await readLimited(res, max, ctrl.signal);
  } catch (err) {
    if (err instanceof UpdateError) throw err;
    throw new UpdateError(/grande/.test(err?.message) ? 'resposta grande demais' : ctrl.signal.aborted ? 'tempo esgotado' : 'falha de rede');
  } finally {
    clearTimeout(timer);
  }
}

/** SHA-256 de um arquivo (hex). */
export async function sha256File(file) {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}

/**
 * Baixa o instalador em `file` conferindo tamanho e hash enquanto grava. Arquivo incompleto/errado é apagado.
 * onProgress(received, total).
 */
export async function downloadInstaller({ fetchImpl, src, file, expected, limits = DOWNLOAD_LIMITS, onProgress = () => {} }) {
  const ctrl = new AbortController();
  let idle = null;
  const poke = () => {
    clearTimeout(idle);
    idle = setTimeout(() => ctrl.abort(), limits.idleTimeoutMs);
  };
  const total = setTimeout(() => ctrl.abort(), limits.totalTimeoutMs);
  poke();
  const hash = crypto.createHash('sha256');
  let fh = null;
  let received = 0;
  try {
    const res = await fetchAllowed(fetchImpl, src.installer, src, { signal: ctrl.signal, maxRedirects: limits.maxRedirects });
    const declared = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > 0 && declared !== expected.size) throw new UpdateError('tamanho diferente do publicado');
    const reader = res.body?.getReader?.();
    if (!reader) throw new UpdateError('resposta sem corpo');
    const stop = new Promise((_r, reject) => ctrl.signal.addEventListener('abort', () => reject(new UpdateError('tempo esgotado')), { once: true }));
    stop.catch(() => {});
    fh = await fs.promises.open(file, 'w');
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), stop]);
      if (done) break;
      poke();
      received += value.length;
      if (received > limits.maxBytes || received > expected.size) throw new UpdateError('arquivo grande demais');
      const buf = Buffer.from(value);
      hash.update(buf);
      await fh.write(buf);
      onProgress(received, expected.size);
    }
    await fh.close();
    fh = null;
    if (received !== expected.size) throw new UpdateError('download incompleto');
    if (hash.digest('hex') !== expected.sha256) throw new UpdateError('o SHA-256 do arquivo baixado não bate com o publicado');
    return { received };
  } catch (err) {
    await fh?.close().catch(() => {});
    fs.rmSync(file, { force: true });
    if (err instanceof UpdateError) throw err;
    throw new UpdateError(ctrl.signal.aborted ? 'tempo esgotado' : 'falha de rede');
  } finally {
    clearTimeout(idle);
    clearTimeout(total);
  }
}

/**
 * Assinatura de código (Authenticode). TODO(S23): quando o IdleStack-Setup.exe for assinado, conferir aqui que a
 * assinatura é válida e do certificado esperado (ex.: Get-AuthenticodeSignature / WinVerifyTrust, comparando o
 * thumbprint com uma constante de links.js) e recusar se não for. Hoje o instalador não tem assinatura: devolve
 * { checked: false } e a confiança vem dos dois SHA-256 publicados pelo GitHub Actions (+ attest-build-provenance).
 */
export async function verifyInstallerSignature(_file) {
  return { checked: false };
}

/** Inicia o instalador desacoplado (só no app distribuído; em DEV o main usa um executor falso). */
export function spawnInstaller(file, spawnImpl = spawn) {
  const child = spawnImpl(file, [...INSTALLER_ARGS], { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref?.();
  return child;
}

/**
 * Estado e fluxo do "Atualizar agora". info() vai para a UI:
 * { phase: 'idle'|'downloading'|'verifying'|'confirm'|'launching'|'error', version, received, total, error }.
 * confirm(version) → Promise<boolean> (caixa nativa); launch(file) inicia o instalador e sai do app.
 */
export class AppInstaller {
  constructor({ fetchImpl, dir, sourcesFor, confirm, launch, onChange = () => {}, limits = DOWNLOAD_LIMITS, verifySignature = verifyInstallerSignature, now = () => Date.now() }) {
    Object.assign(this, { fetchImpl, dir, sourcesFor, confirm, launch, onChange, limits, verifySignature, now });
    this.state = { phase: 'idle', version: null, received: 0, total: 0, error: null };
    this.lastPush = 0;
  }

  get file() {
    return path.join(this.dir, INSTALLER_NAME);
  }

  info() {
    return { ...this.state };
  }

  busy() {
    return ['downloading', 'verifying', 'confirm', 'launching'].includes(this.state.phase);
  }

  set(patch, force = true) {
    Object.assign(this.state, patch);
    const t = this.now();
    if (force || t - this.lastPush >= 250) {
      this.lastPush = t;
      this.onChange();
    }
  }

  /** Apaga o que estiver na pasta própria (download anterior, arquivo recusado). */
  clean() {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }

  /** Baixa, confere e pergunta. Devolve 'installing' | 'declined'; erros ficam em info().error. */
  async run(version) {
    if (this.busy()) throw new UpdateError('atualização em andamento');
    try {
      strictVersion(version);
      this.set({ phase: 'downloading', version, received: 0, total: 0, error: null });
      const src = this.sourcesFor(version);
      this.clean();
      fs.mkdirSync(this.dir, { recursive: true });
      const L = this.limits;
      const apiText = await getText(this.fetchImpl, src.api, src, { max: L.apiMaxBytes, timeoutMs: L.requestTimeoutMs, follow: false });
      let json;
      try {
        json = JSON.parse(apiText);
      } catch {
        throw new UpdateError('resposta da API inválida');
      }
      const asset = parseReleaseAsset(json, version);
      if (asset.size > L.maxBytes) throw new UpdateError('arquivo grande demais');
      const fileSha = parseShaFile(await getText(this.fetchImpl, src.sha, src, { max: L.shaMaxBytes, timeoutMs: L.requestTimeoutMs, follow: true }));
      if (fileSha !== asset.sha256) throw new UpdateError('o .sha256 e o digest da API não batem');
      this.set({ total: asset.size });
      await downloadInstaller({
        fetchImpl: this.fetchImpl,
        src,
        file: this.file,
        expected: asset,
        limits: L,
        onProgress: (received, total) => this.set({ received, total }, false),
      });
      this.set({ phase: 'verifying', received: asset.size });
      const sig = await this.verifySignature(this.file);
      if (sig?.checked === true && sig.valid !== true) throw new UpdateError('assinatura do instalador inválida');
      this.set({ phase: 'confirm' });
      const yes = (await this.confirm(version)) === true;
      if (!yes) {
        this.clean();
        this.set({ phase: 'idle', received: 0, total: 0 });
        return 'declined';
      }
      // confere de novo logo antes de abrir (o arquivo ficou no disco enquanto a caixa estava aberta)
      if ((await sha256File(this.file)) !== asset.sha256) throw new UpdateError('o arquivo mudou depois de conferido');
      this.set({ phase: 'launching' });
      await this.launch(this.file, version);
      return 'installing';
    } catch (err) {
      this.clean();
      this.set({ phase: 'error', error: err instanceof UpdateError ? err.message : 'falha inesperada' });
      return 'error';
    }
  }
}
