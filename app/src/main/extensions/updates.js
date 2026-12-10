// Atualização de extensões: lógica pura (sem Electron, sem rede). Testada em test/ext-atualizacao.test.js.
// - pasta do usuário: decide se a mudança entra sozinha ou fica pendente para revisão;
// - loja: lê a resposta do updatecheck e agenda a verificação no máximo 1×/dia.
import { isExtensionId } from './crx.js';
import { isChromeVersion } from './manifest.js';

export const DAY_MS = 24 * 60 * 60_000;
export const UPDATECHECK_MAX_BYTES = 256 * 1024;

const list = (v) => (Array.isArray(v) ? v : []);
const norm = (s) => String(s).toLowerCase();

/** -1, 0 ou 1 comparando versões do Chrome ("1.2.10" > "1.2.9"). */
export function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 4; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * O que a versão nova pede A MAIS que a instalada: permissões (inclui opcionais), hosts (inclui opcionais),
 * perigos novos e `world: MAIN` novo.
 */
export function permissionDiff(oldReport, newReport) {
  const had = (key, key2) => new Set([...list(oldReport?.[key]), ...list(oldReport?.[key2])].map(norm));
  const fresh = (key, key2, seen) => [...new Set([...list(newReport?.[key]), ...list(newReport?.[key2])])].filter((x) => !seen.has(norm(x)));
  const permissions = fresh('permissions', 'optionalPermissions', had('permissions', 'optionalPermissions'));
  const hosts = fresh('hosts', 'optionalHosts', had('hosts', 'optionalHosts'));
  const oldDanger = new Set(list(oldReport?.danger));
  const danger = list(newReport?.danger).filter((d) => !oldDanger.has(d));
  const mainWorld = Boolean(newReport?.mainWorld) && !oldReport?.mainWorld;
  return { permissions, hosts, danger, mainWorld };
}

export const diffIsEmpty = (d) => !d.permissions.length && !d.hosts.length && !d.danger.length && !d.mainWorld;

/**
 * Pasta mudou? → 'same' (nada a fazer), 'apply' (reinstala sozinho) ou 'review' (pede confirmação no diálogo).
 * Fica pendente se pedir permissão/host novo, ganhar perigo ou world MAIN, ou se a versão diminuir.
 * Sem relatório anterior (metadados perdidos) também não aplica sozinho.
 */
export function folderUpdateDecision({ oldReport, newReport, oldHash, newHash, oldVersion, newVersion }) {
  if (oldHash && newHash === oldHash) return { action: 'same', diff: null };
  if (!oldReport) return { action: 'review', diff: permissionDiff({}, newReport) };
  const diff = permissionDiff(oldReport, newReport);
  if (oldVersion && newVersion && compareVersions(newVersion, oldVersion) < 0) {
    diff.danger = [...diff.danger, `versão mais antiga que a instalada (${oldVersion} → ${newVersion})`];
  }
  return { action: diffIsEmpty(diff) ? 'apply' : 'review', diff };
}

/** Atributos de uma tag XML simples (só aspas duplas/simples; sem entidades além das básicas). */
function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[m[1]] = m[3] ?? m[4];
  return out;
}

/**
 * Resposta do updatecheck (protocolo 2.0 em XML) → Map id → versão nova (só quando status="ok" e a versão
 * é válida). Ignora `codebase`: a atualização baixa pelo caminho normal (downloadCrx), que confere os hosts.
 */
export function parseUpdateCheck(text) {
  const out = new Map();
  if (typeof text !== 'string' || text.length > UPDATECHECK_MAX_BYTES) return out;
  for (const m of text.matchAll(/<app\b([^>]*)>([\s\S]*?)<\/app>/g)) {
    const app = attrs(m[1]);
    if (!isExtensionId(app.appid ?? '')) continue;
    const uc = m[2].match(/<updatecheck\b([^>]*?)\/?>/);
    if (!uc) continue;
    const a = attrs(uc[1]);
    if (a.status === 'ok' && isChromeVersion(a.version ?? '')) out.set(app.appid, a.version);
  }
  return out;
}

/** Hora de verificar a loja? Só ligado, com extensão da loja, fora da pausa, e 1×/dia (relógio voltando conta). */
export function shouldCheckStore({ enabled, hasStore, paused, now, lastCheck }) {
  if (!enabled || !hasStore || paused) return false;
  if (!Number.isFinite(lastCheck)) return true;
  return now - lastCheck >= DAY_MS || lastCheck > now + 60_000;
}

/** Versões da loja mais novas que as instaladas: [{ id, version }]. */
export function newerVersions(installed, found) {
  return installed
    .filter((e) => found.has(e.id) && compareVersions(found.get(e.id), e.version) > 0)
    .map((e) => ({ id: e.id, version: found.get(e.id) }));
}
