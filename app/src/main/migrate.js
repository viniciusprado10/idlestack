// Nome do app ao longo do tempo: "meu-deck" → "MultiDeck" → (nome provisório de poucas horas) → "IdleX" → "IdleStack" (1.1.0). A pasta de dados (contas, sessões,
// logins, extensões) fica em %APPDATA%\<nome>; na primeira abertura com o nome novo a pasta antiga é renomeada.
// Sem import do Electron: testado em test/migrate.test.js.
import fs from 'node:fs';
import path from 'node:path';

/** AppUserModelID do Windows (notificações, barra de tarefas); o instalador usa o mesmo valor como appId. */
export const APP_USER_MODEL_ID = 'IdleStack';

/** Pastas de dados de nomes anteriores, da mais recente para a mais antiga. */
// "Multi Idle" é o nome provisório de poucas horas (rodada 7): pode existir em quem rodou o app naquele intervalo.
export const LEGACY_DATA_DIRS = Object.freeze(['IdleX', 'Multi Idle', 'MultiDeck', 'meu-deck']);

/**
 * Pasta sem contas nem extensões (sem config.json, ou config.json válido com as duas listas vazias)? Uma pasta
 * nova assim pode ter sido criada por uma abertura que não conseguiu migrar; ela não impede a migração.
 */
export function isEmptyProfile(dir, fsImpl = fs) {
  const file = path.join(dir, 'config.json');
  if (!fsImpl.existsSync(file)) return true;
  try {
    const cfg = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
    const empty = (v) => !Array.isArray(v) || v.length === 0;
    return empty(cfg?.accounts) && empty(cfg?.extensions);
  } catch {
    return false; // ilegível: na dúvida, é tratada como pasta com dados
  }
}

/**
 * Auditoria rodada 8 (achado 5): a pasta antiga só é adotada se tiver um config.json com a forma que o config.js
 * grava (objeto com `version: 1` e a lista `accounts`). Pasta sem config, ilegível ou de outro programa com o
 * mesmo nome nunca vira a pasta de dados do IdleStack.
 */
export function looksLikeAppProfile(dir, fsImpl = fs) {
  try {
    const cfg = JSON.parse(fsImpl.readFileSync(path.join(dir, 'config.json'), 'utf8'));
    return Boolean(cfg) && typeof cfg === 'object' && !Array.isArray(cfg) && cfg.version === 1 && Array.isArray(cfg.accounts);
  } catch {
    return false;
  }
}

/**
 * Migra a pasta de dados para `userData` (= appData/<nome atual>) quando há uma pasta de nome antigo com dados.
 * - Pasta de dados personalizada (fora de appData, ex.: --user-data-dir) nunca recebe a pasta antiga.
 * - Pasta nova com contas/extensões: fica como está (já migrada).
 * - Pasta nova vazia (ver isEmptyProfile) e antiga com dados: a nova é guardada ao lado ("<nome>.vazia-<data>")
 *   e a antiga assume o lugar.
 * Devolve `null` quando o app deve usar a pasta padrão (nova) ou o caminho da pasta antiga quando a renomeação
 * falhou (pasta em uso, por exemplo) — assim nenhuma conta ou sessão se perde.
 */
export function legacyUserDataDir(appData, userData, fsImpl = fs, now = Date.now()) {
  const newDir = path.resolve(userData);
  if (path.dirname(newDir) !== path.resolve(appData)) return null;
  const newName = path.basename(newDir);
  const newExists = fsImpl.existsSync(newDir);
  if (newExists && !isEmptyProfile(newDir, fsImpl)) return null;
  const found = LEGACY_DATA_DIRS.filter((name) => name !== newName)
    .map((name) => path.join(appData, name))
    .filter((dir) => fsImpl.existsSync(dir) && looksLikeAppProfile(dir, fsImpl));
  // só pastas com config.json do app; a mais recente COM dados; sem nenhuma com dados, a mais recente (só se a
  // nova ainda não existe)
  const oldDir = found.find((dir) => !isEmptyProfile(dir, fsImpl)) ?? (newExists ? undefined : found[0]);
  if (oldDir) {
    try {
      if (newExists) fsImpl.renameSync(newDir, `${newDir}.vazia-${now}`);
    } catch {
      return oldDir; // a nova vazia está em uso: abre com a antiga, que tem as contas
    }
    try {
      fsImpl.renameSync(oldDir, newDir);
      return null;
    } catch {
      return oldDir;
    }
  }
  return null;
}
