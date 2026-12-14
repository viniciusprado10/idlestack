// Aviso de versão nova do IdleStack (auditoria rodada 8, achado 4; S34 em docs/SEGURANCA.md).
// - Opcional (padrão ligado, desligável no ⚙), no máximo 1×/dia, nunca durante "Pausar tudo".
// - Um único GET para a API pública de releases do próprio repositório; sessão em memória (sem cookies, sem
//   cache gravado), sem seguir redirecionamento, 15 s e 256 KB no máximo. Nada é enviado além do GET.
// - Da resposta só sai o número da versão (tag vX.Y.Z). O botão abre sempre RELEASES_URL (links.js), nunca uma
//   URL que veio da resposta. Rodada 9: baixar e instalar só pelo botão "Atualizar agora" + caixa nativa
//   (app-download.js); o endereço da API de UMA release (releaseTagApiUrl) também é montado só aqui.
// A rede passa pelo sessionFetcher de extensions/download.js (exceção estreita no check-security).
// Lógica pura testada em test/rodada8.test.js com fetch falso.
import { REPO_URL } from './links.js';

export const DAY_MS = 24 * 60 * 60_000;
export const APP_UPDATE_LIMITS = Object.freeze({ timeoutMs: 15_000, maxBytes: 256 * 1024 });

/** Endereço da API montado do REPO_URL fixo (github.com/<dono>/<repo> → api.github.com/repos/<dono>/<repo>). */
export function releasesApiUrl(repoUrl = REPO_URL) {
  const { owner, repo } = repoParts(repoUrl);
  return `https://api.github.com/repos/${owner}/${repo}/releases/latest`;
}

/** Dono e repositório do REPO_URL (só https://github.com/<dono>/<repo>). */
export function repoParts(repoUrl = REPO_URL) {
  const u = new URL(repoUrl);
  if (u.protocol !== 'https:' || u.hostname !== 'github.com') throw new Error('REPO_URL precisa ser https://github.com/<dono>/<repo>');
  const [owner, repo] = u.pathname.split('/').filter(Boolean);
  if (!/^[\w.-]+$/.test(owner ?? '') || !/^[\w.-]+$/.test(repo ?? '')) throw new Error('REPO_URL inválido');
  return { owner, repo };
}

/** Semver estrito X.Y.Z (sem zero à esquerda, sem sufixo): única forma que entra numa URL de download. */
export const STRICT_VERSION_RE = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;

/** Rodada 9: API de UMA release, pela tag vX.Y.Z (para o digest do instalador). */
export function releaseTagApiUrl(version, repoUrl = REPO_URL) {
  if (!STRICT_VERSION_RE.test(String(version))) throw new Error('versão inválida');
  const { owner, repo } = repoParts(repoUrl);
  return `https://api.github.com/repos/${owner}/${repo}/releases/tags/v${version}`;
}

/** "v1.2.3" / "1.2.3" → [1, 2, 3]; qualquer outra forma → null. */
export function parseVersion(v) {
  const m = /^v?(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(String(v ?? '').trim());
  return m ? m.slice(1).map(Number) : null;
}

/** `remote` é maior que `current`? (versões inválidas: não) */
export function isNewerVersion(remote, current) {
  const a = parseVersion(remote);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** Versão da release mais recente (só o tag_name; rascunho/pré-lançamento não conta). */
export function parseLatestRelease(json) {
  if (!json || typeof json !== 'object' || json.draft === true || json.prerelease === true) return null;
  const v = parseVersion(json.tag_name);
  return v ? v.join('.') : null;
}

/** Hora de verificar? Ligado, fora da pausa e 1×/dia (relógio voltando conta como "passou"). */
export function shouldCheckApp({ enabled, paused, now, lastCheck }) {
  if (!enabled || paused) return false;
  if (!Number.isFinite(lastCheck)) return true;
  return now - lastCheck >= DAY_MS || lastCheck > now + 60_000;
}

export async function readLimited(res, max, signal) {
  const reader = res.body?.getReader?.();
  if (!reader) throw new Error('resposta sem corpo');
  const stop = new Promise((_r, reject) => {
    if (signal.aborted) reject(new Error('tempo esgotado'));
    else signal.addEventListener('abort', () => reject(new Error('tempo esgotado')), { once: true });
  });
  stop.catch(() => {});
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await Promise.race([reader.read(), stop]);
    if (done) break;
    total += value.length;
    if (total > max) throw new Error('resposta grande demais');
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Um GET na API de releases → versão mais recente (ou null). `fetchImpl` = sessionFetcher (sessão em memória). */
export async function fetchLatestVersion({ fetchImpl, url = releasesApiUrl(), limits = APP_UPDATE_LIMITS }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), limits.timeoutMs);
  try {
    const res = await fetchImpl(url, { method: 'GET', credentials: 'omit', redirect: 'manual', cache: 'no-store', signal: ctrl.signal });
    if (res.status !== 200) throw new Error(`resposta ${res.status}`);
    return parseLatestRelease(JSON.parse(await readLimited(res, limits.maxBytes, ctrl.signal)));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verificação agendada. getConfig().appUpdates = { check, lastCheck }; saveLastCheck(ms) grava no config.
 * info() vai para o estado da UI: { available: 'X.Y.Z' | null, current }.
 */
export class AppUpdateChecker {
  constructor({ fetchImpl, getConfig, saveLastCheck, isPaused, currentVersion, onChange = () => {}, now = () => Date.now(), url = releasesApiUrl() }) {
    Object.assign(this, { fetchImpl, getConfig, saveLastCheck, isPaused, currentVersion, onChange, now, url });
    this.available = null;
    this.running = null;
    this.manualFound = false; // "Verificar agora" achou versão: mostra o aviso mesmo com a consulta diária desligada
    this.lastManual = 0;
  }

  info() {
    const hidden = this.getConfig().appUpdates?.check === false && !this.manualFound;
    return { available: hidden ? null : this.available, current: this.currentVersion };
  }

  /**
   * 1.3.0 — botão "Verificar agora" das Configurações: consulta na hora (o mesmo pedido sem cookies da verificação
   * diária), no máximo 1 vez a cada 10 s, nunca com o IdleStack pausado. Erros sobem para a UI mostrar.
   */
  async checkNow({ minGapMs = 10_000 } = {}) {
    if (this.isPaused()) throw new Error('o IdleStack está pausado');
    const now = this.now();
    if (now - this.lastManual < minGapMs) throw new Error(`aguarde ${Math.ceil((this.lastManual + minGapMs - now) / 1000)} s para verificar de novo`);
    this.lastManual = now;
    if (this.running) await this.running;
    this.saveLastCheck(now);
    const v = await fetchLatestVersion({ fetchImpl: this.fetchImpl, url: this.url });
    const next = v && isNewerVersion(v, this.currentVersion) ? v : null;
    this.manualFound = !!next;
    if (next !== this.available) {
      this.available = next;
      this.onChange();
    }
    return { available: next, current: this.currentVersion };
  }

  /** Chamado pelo tique do main: verifica só se for a hora (ver shouldCheckApp). `force`: só o e2e (DEV). */
  tick({ force = false } = {}) {
    const cfg = this.getConfig().appUpdates ?? {};
    const st = { enabled: cfg.check !== false, paused: this.isPaused(), now: this.now(), lastCheck: force ? null : cfg.lastCheck };
    if (this.running || !shouldCheckApp(st)) return null;
    this.saveLastCheck(this.now()); // falha também conta: no máximo 1 tentativa por dia
    this.running = fetchLatestVersion({ fetchImpl: this.fetchImpl, url: this.url })
      .then((v) => {
        const next = v && isNewerVersion(v, this.currentVersion) ? v : null;
        if (next !== this.available) {
          this.available = next;
          this.onChange();
        }
      })
      .catch(() => {}) // sem rede ou resposta estranha: tenta amanhã, sem incomodar
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }
}
