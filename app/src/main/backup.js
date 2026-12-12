// Backup de configurações (rodada 6): exportar/importar um JSON SEM credenciais. Lógica pura (sem Electron),
// testada em test/rodada6.test.js; o main.js abre os diálogos nativos, lê/grava o arquivo e pede a confirmação.
//
// Vai no arquivo: contas (nome, URL sem parâmetros sensíveis, grupo, cor, zoom/ajuste, mudo, limite de RAM,
// ligada), grupos, layout, modo de som, padrões, alertas e a lista de extensões (id, nome, versão, contas ligadas).
// NUNCA vai: ids de conta (= nome da partição), cookies, armazenamento, tokens, logins, arquivos de extensão,
// início com o Windows, janela, foco, remoções pendentes.
import crypto from 'node:crypto';
import { MAX_ACCOUNTS, MAX_GROUPS, cleanText, sanitizeConfig, sanitizeUrl } from './config.js';

export const BACKUP_FORMAT = 'multideck-backup';
export const BACKUP_VERSION = 1;
export const BACKUP_MAX_BYTES = 1024 * 1024;

/** Nomes de parâmetro de URL que podem carregar sessão/credencial: saem do backup. */
const SENSITIVE_PARAM = /token|auth|session|sess|sid|key|pass|secret|code|ticket|sig|nonce|jwt|login|cred/i;

/** URL para o backup: sem usuário/senha, sem #fragmento e sem parâmetros com cara de credencial. */
export function scrubUrl(value) {
  const href = sanitizeUrl(value);
  if (!href) return null;
  const url = new URL(href);
  url.hash = '';
  for (const name of [...url.searchParams.keys()]) if (SENSITIVE_PARAM.test(name)) url.searchParams.delete(name);
  return url.href;
}

/** Objeto do arquivo de backup a partir do config atual. */
export function buildBackup(config, now = new Date()) {
  const groups = config.groups ?? [];
  const accounts = config.accounts ?? [];
  const groupRef = new Map(groups.map((g, i) => [g.id, i]));
  const accountRef = new Map(accounts.map((a, i) => [a.id, i]));
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    settings: {
      layout: config.layout,
      gridColumns: config.gridColumns,
      audioMode: config.audioMode,
      closeBehavior: config.closeBehavior,
      defaultMemLimitMB: config.defaultMemLimitMB,
      alerts: { enabled: config.alerts?.enabled !== false, sound: config.alerts?.sound === true },
      gameMode: config.gameMode, // 1.3.0: Modo jogo (liga sozinho, ciclo)
    },
    groups: groups.map((g) => ({ name: g.name, collapsed: g.collapsed === true })),
    accounts: accounts.map((a) => ({
      name: a.name,
      url: scrubUrl(a.url),
      group: groupRef.has(a.groupId) ? groupRef.get(a.groupId) : null,
      color: a.color,
      fit: a.fit,
      zoom: a.zoom,
      muted: a.muted,
      memLimitMB: a.memLimitMB,
      running: a.running,
      ...(a.alwaysNormal === true ? { alwaysNormal: true } : {}), // 1.3.0
    })),
    extensions: (config.extensions ?? []).map((e) => ({
      id: e.id,
      name: e.name,
      version: e.version,
      accounts: e.enabledAccounts.filter((id) => accountRef.has(id)).map((id) => accountRef.get(id)),
    })),
  };
}

export class BackupError extends Error {}

/** Lê o texto do arquivo; erro legível se não for um backup do IdleStack. */
export function parseBackup(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > BACKUP_MAX_BYTES) throw new BackupError('arquivo grande demais');
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new BackupError('o arquivo não é um JSON válido');
  }
  if (!raw || typeof raw !== 'object' || raw.format !== BACKUP_FORMAT) throw new BackupError('o arquivo não é um backup do IdleStack');
  if (raw.version !== BACKUP_VERSION) throw new BackupError('versão de backup não suportada');
  return raw;
}

/** Opções do diálogo nativo que confirma a importação (botão 0 = Importar). */
export function importDialog(summary, fileName) {
  const lines = [
    `Contas novas: ${summary.accounts}${summary.skipped > 0 ? ` (${summary.skipped} ficaram de fora: inválidas ou acima do limite)` : ''}.`,
    `Grupos novos: ${summary.groups}.`,
    'As contas importadas começam SEM login: cada uma ganha uma partição nova, então será preciso entrar no jogo de novo.',
    'As contas que você já tem não mudam. Layout, som, padrões e alertas passam a ser os do backup.',
  ];
  if (summary.extensionsLinked) lines.push(`Extensões já instaladas ligadas às contas novas: ${summary.extensionsLinked}.`);
  if (summary.missing.length) lines.push(`Extensões que não estão instaladas aqui (instale de novo, se quiser): ${summary.missing.join(', ')}.`);
  return {
    type: 'question',
    buttons: ['Importar', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: 'Importar configurações',
    message: `Importar as configurações de "${cleanText(fileName, 120, 'backup')}"?`,
    detail: lines.join('\n'),
  };
}

const list = (v) => (Array.isArray(v) ? v : []);
const isIndex = (v, max) => Number.isInteger(v) && v >= 0 && v < max;

/**
 * Plano de importação (puro): ACRESCENTA as contas do backup às atuais, cada uma com id novo (partição nova:
 * o login precisa ser refeito); grupos com o mesmo nome de um existente são reaproveitados; layout, som, padrões e
 * alertas são substituídos; extensões só são ligadas se já estiverem instaladas aqui (as outras vão em `missing`).
 * Tudo passa pelo sanitizeConfig. Devolve { config, summary }.
 */
export function planImport(current, raw, newId = () => crypto.randomUUID()) {
  const base = structuredClone(current);
  const s = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  for (const key of ['layout', 'gridColumns', 'audioMode', 'closeBehavior', 'defaultMemLimitMB']) {
    if (Object.hasOwn(s, key)) base[key] = s[key];
  }
  if (s.alerts && typeof s.alerts === 'object') base.alerts = { enabled: s.alerts.enabled !== false, sound: s.alerts.sound === true };
  if (s.gameMode && typeof s.gameMode === 'object') base.gameMode = s.gameMode; // saneado pelo sanitizeConfig

  // grupos: mesmo nome (sem diferenciar maiúsculas) = o existente
  const groupIds = [];
  let groupsAdded = 0;
  for (const g of list(raw.groups).slice(0, MAX_GROUPS)) {
    const name = cleanText(g?.name, 30, '');
    const same = name && base.groups.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (same) groupIds.push(same.id);
    else if (name && base.groups.length < MAX_GROUPS) {
      const id = newId();
      base.groups.push({ id, name, collapsed: g.collapsed === true });
      groupIds.push(id);
      groupsAdded++;
    } else groupIds.push(null);
  }

  const before = new Set(base.accounts.map((a) => a.id));
  const accountIds = [];
  for (const a of list(raw.accounts)) {
    if (base.accounts.length >= MAX_ACCOUNTS || !a || typeof a !== 'object') {
      accountIds.push(null);
      continue;
    }
    const id = newId();
    accountIds.push(id);
    base.accounts.push({
      id,
      name: a.name,
      url: a.url,
      groupId: isIndex(a.group, groupIds.length) ? groupIds[a.group] : null,
      running: a.running !== false,
      muted: a.muted,
      fit: a.fit,
      zoom: a.zoom,
      color: a.color,
      memLimitMB: a.memLimitMB,
      alwaysNormal: a.alwaysNormal === true,
    });
  }

  const missing = [];
  let linked = 0;
  for (const e of list(raw.extensions)) {
    const local = base.extensions.find((x) => x.id === e?.id);
    const ids = list(e?.accounts).filter((i) => isIndex(i, accountIds.length) && accountIds[i]).map((i) => accountIds[i]);
    if (!local) {
      if (typeof e?.id === 'string') missing.push(cleanText(e.name, 80, e.id));
      continue;
    }
    for (const id of ids) {
      if (!local.enabledAccounts.includes(id)) {
        local.enabledAccounts.push(id);
        linked++;
      }
    }
  }

  const config = sanitizeConfig(base);
  const added = config.accounts.filter((a) => !before.has(a.id));
  return {
    config,
    summary: {
      accounts: added.length,
      skipped: list(raw.accounts).length - added.length,
      groups: groupsAdded,
      extensionsLinked: linked,
      missing: missing.slice(0, 20),
      addedIds: added.map((a) => a.id),
    },
  };
}
