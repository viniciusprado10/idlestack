// Configuração persistente: schema, saneamento e gravação atômica com backup.
// Módulo puro (só node:fs), testável sem Electron.
import { defaultPhone, sanitizePhone } from './notify-ntfy.js';
import { channelUrl, sanitizeChannels } from '../shared/live.js';
import { LIVES_DEFAULTS, sanitizeAccountLives, sanitizeLivesSettings } from '../shared/lives.js';
import { GAME_MODE_DEFAULTS, sanitizeGameMode } from '../shared/game-mode.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const COLORS = ['slate', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple'];
export const LAYOUTS = ['grid', 'focus'];
export const AUDIO_MODES = ['focused', 'all', 'none'];
/** Fechar a janela no X: perguntar, continuar na bandeja ou sair e desligar as contas. */
export const CLOSE_BEHAVIORS = Object.freeze(['ask', 'tray', 'quit']); // allowlist do IPC: imutável (I-b, rodada 5)
export const MAX_ACCOUNTS = 64;
export const MAX_GROUPS = 32;
export const ACCOUNT_NAME_MAX = 40;
export const GROUP_NAME_MAX = 30;
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 3;
/** Limite de RAM por conta (MB): null = sem limite. */
export const MEM_LIMIT_MIN = 256;
export const MEM_LIMIT_MAX = 16384;
/** Extensões (fase 3). */
export const MAX_EXTENSIONS = 50;
export const MAX_EXTENSIONS_PER_ACCOUNT = 20;
export const MAX_BLOCKED_HOSTS = 32;
const EXT_ID_RE = /^[a-p]{32}$/;
const EXT_VERSION_RE = /^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){0,3}$/;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function defaults() {
  return {
    version: 1,
    layout: 'grid',
    gridColumns: 0, // 0 = automático
    focusedId: null,
    viewGroupId: null, // grupo exibido na grade (null = todos)
    audioMode: 'focused', // som só da conta em foco
    startWithWindows: false, // S24: desligado por padrão
    closeBehavior: 'ask', // fechar no X: 'ask' | 'tray' | 'quit'
    optimizeNoAsk: false, // 1.2.1: Otimizar reinicia a conta; true = não pedir confirmação
    defaultMemLimitMB: null, // limite de RAM herdado pelas contas novas (null = sem limite)
    alerts: { enabled: true, sound: false }, // rodada 6: avisos do Windows quando uma conta cai e quando volta
    phone: defaultPhone(), // rodada 9: avisos no celular via ntfy (desligado; notify-ntfy.js)
    gameMode: { ...GAME_MODE_DEFAULTS }, // 1.3.0: Modo jogo (liga sozinho ao minimizar; ciclo congelada/rodando)
    lives: { ...LIVES_DEFAULTS }, // 1.2.0: limite global de lives abertas, reconferir encerradas, limite de RAM por live
    window: { x: null, y: null, width: 1280, height: 800, maximized: false }, // x/y null = centralizada
    groups: [],
    accounts: [],
    extensions: [], // extensões instaladas; cada uma começa desligada em todas as contas
    extensionUpdates: { check: true, lastCheck: null }, // loja: verificação 1×/dia (nunca instala sozinho)
    appUpdates: { check: true, lastCheck: null }, // rodada 8: aviso de versão nova do IdleStack (1×/dia, só avisa)
    pendingDeletes: [], // contas removidas cuja pasta Partitions/acct-<id> será apagada no próximo início
  };
}

/** Ids de contas e grupos são UUIDs (minúsculos, como os de crypto.randomUUID). */
export function isUuid(id) {
  return typeof id === 'string' && ID_RE.test(id);
}

export const isAccountId = isUuid;
export const isGroupId = isUuid;

/** Aceita só http(s). Devolve a URL normalizada ou null. */
export function sanitizeUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null; // nada de credenciais embutidas na URL
  return url.href;
}

export function cleanText(value, max, fallback) {
  if (typeof value !== 'string') return fallback;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
  return text || fallback;
}

function clamp(n, min, max, fallback) {
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Posição de janela gravada: inteiro razoável ou null (centralizar). */
function coord(v) {
  return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 100_000 ? Math.round(v) : null;
}

/** Limite de RAM salvo: inteiro entre MEM_LIMIT_MIN e MEM_LIMIT_MAX; qualquer outra coisa vira null (sem limite). */
export function sanitizeMemLimit(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const mb = Math.round(value);
  return mb >= MEM_LIMIT_MIN && mb <= MEM_LIMIT_MAX ? mb : null;
}

/**
 * `groupIds` (Set) = grupos existentes; groupId que não está nele vira null.
 * Sem `groupIds`, só confere o formato (o sanitizeConfig confere a existência).
 */
export function sanitizeAccount(raw, index = 0, groupIds = null) {
  if (!raw || typeof raw !== 'object') return null;
  const live = raw.kind === 'live';
  const channels = live ? sanitizeChannels(raw.channels) : null;
  if (live && !channels.length) return null;
  // conta "Live (Kick)": a URL é sempre a do primeiro canal, montada aqui (nunca a gravada/enviada)
  const url = live ? channelUrl(channels[0]) : sanitizeUrl(raw.url);
  if (!isAccountId(raw.id) || !url) return null;
  const groupOk = isGroupId(raw.groupId) && (!groupIds || groupIds.has(raw.groupId));
  return {
    id: raw.id,
    name: cleanText(raw.name, ACCOUNT_NAME_MAX, `Conta ${index + 1}`),
    url,
    groupId: groupOk ? raw.groupId : null,
    running: raw.running !== false,
    muted: live ? raw.muted !== false : raw.muted === true, // live: sem som por padrão (modo econômico)
    fit: raw.fit !== false,
    zoom: clamp(raw.zoom, ZOOM_MIN, ZOOM_MAX, 1),
    color: COLORS.includes(raw.color) ? raw.color : COLORS[index % COLORS.length],
    memLimitMB: sanitizeMemLimit(raw.memLimitMB),
    alwaysNormal: raw.alwaysNormal === true, // 1.3.0: fora do Modo jogo (nunca congela nem perde prioridade)
    // 1.2.0: lives da Twitch/Kick da conta de jogo (a conta "Live (Kick)" antiga segue com os canais dela)
    ...(live ? { kind: 'live', channels } : { lives: sanitizeAccountLives(raw.lives) }),
  };
}

/** Hostname válido (minúsculo, com ao menos um ponto, sem porta, curinga nem IP). */
export function isHostname(h) {
  return typeof h === 'string' && HOST_RE.test(h) && !/^\d+(\.\d+){3}$/.test(h);
}

/** Lista de hosts saneada: só hostnames válidos, sem repetição, no máximo MAX_BLOCKED_HOSTS. */
export function sanitizeHostList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list) {
    if (typeof raw !== 'string' || raw.length > 260) continue;
    const h = raw.trim().toLowerCase().replace(/\.$/, '');
    if (isHostname(h) && !out.includes(h)) out.push(h);
    if (out.length >= MAX_BLOCKED_HOSTS) break;
  }
  return out;
}

export const isExtensionIdLike = (v) => typeof v === 'string' && EXT_ID_RE.test(v);

/** Página da extensão escolhida pelo usuário: caminho relativo .html sem '..'. */
export function sanitizeExtPage(v) {
  if (typeof v !== 'string' || v.length > 300 || !/\.html?$/i.test(v)) return null;
  if (/[\\:*?"<>|\u0000-\u001f]/.test(v) || v.startsWith('/')) return null;
  return v.split('/').every((p) => p && p !== '.' && p !== '..') ? v : null;
}

/**
 * Extensão instalada: { id, name, version, enabledAccounts: [uuid], blockedHosts: [host], page }.
 * `accountIds` (Set) = contas existentes; ligações para contas que não existem caem.
 */
export function sanitizeExtension(raw, accountIds = null) {
  if (!raw || typeof raw !== 'object' || !isExtensionIdLike(raw.id)) return null;
  if (typeof raw.version !== 'string' || !EXT_VERSION_RE.test(raw.version)) return null;
  const enabled = [...new Set(Array.isArray(raw.enabledAccounts) ? raw.enabledAccounts : [])]
    .filter((id) => isUuid(id) && (!accountIds || accountIds.has(id)))
    .slice(0, MAX_ACCOUNTS);
  return {
    id: raw.id,
    name: cleanText(raw.name, 80, raw.id),
    version: raw.version,
    enabledAccounts: enabled,
    blockedHosts: sanitizeHostList(raw.blockedHosts),
    page: sanitizeExtPage(raw.page),
    // instalada por pasta: origem guardada pelo main (a UI nunca manda caminho) e atualização automática
    sourcePath: sanitizeSourcePath(raw.sourcePath),
    autoUpdate: raw.autoUpdate === true && sanitizeSourcePath(raw.sourcePath) !== null,
  };
}

/** Pasta de origem de uma extensão local: caminho absoluto, sem caracteres de controle. */
export function sanitizeSourcePath(v) {
  if (typeof v !== 'string' || !v || v.length > 1024 || /[\u0000-\u001f]/.test(v)) return null;
  return path.isAbsolute(v) ? v : null;
}

export function sanitizeGroup(raw, index = 0) {
  if (!raw || typeof raw !== 'object' || !isGroupId(raw.id)) return null;
  return {
    id: raw.id,
    name: cleanText(raw.name, GROUP_NAME_MAX, `Grupo ${index + 1}`),
    collapsed: raw.collapsed === true,
  };
}

export function sanitizeConfig(raw) {
  const base = defaults();
  if (!raw || typeof raw !== 'object') return base;
  const groupIds = new Set();
  const groups = [];
  for (const item of Array.isArray(raw.groups) ? raw.groups : []) {
    const group = sanitizeGroup(item, groups.length);
    if (group && !groupIds.has(group.id) && groups.length < MAX_GROUPS) {
      groupIds.add(group.id);
      groups.push(group);
    }
  }
  const seen = new Set();
  const accounts = [];
  for (const item of Array.isArray(raw.accounts) ? raw.accounts : []) {
    const acc = sanitizeAccount(item, accounts.length, groupIds);
    if (acc && !seen.has(acc.id) && accounts.length < MAX_ACCOUNTS) {
      seen.add(acc.id);
      accounts.push(acc);
    }
  }
  const extIds = new Set();
  const extensions = [];
  for (const item of Array.isArray(raw.extensions) ? raw.extensions : []) {
    const ext = sanitizeExtension(item, seen);
    if (ext && !extIds.has(ext.id) && extensions.length < MAX_EXTENSIONS) {
      extIds.add(ext.id);
      extensions.push(ext);
    }
  }
  // limite por conta: as primeiras da lista ficam
  const perAccount = new Map();
  for (const ext of extensions) {
    ext.enabledAccounts = ext.enabledAccounts.filter((id) => {
      const n = perAccount.get(id) ?? 0;
      if (n >= MAX_EXTENSIONS_PER_ACCOUNT) return false;
      perAccount.set(id, n + 1);
      return true;
    });
  }
  const win = raw.window && typeof raw.window === 'object' ? raw.window : {};
  return {
    version: 1,
    layout: LAYOUTS.includes(raw.layout) ? raw.layout : base.layout,
    gridColumns: Math.round(clamp(raw.gridColumns, 0, 8, 0)),
    focusedId: seen.has(raw.focusedId) ? raw.focusedId : null,
    viewGroupId: groupIds.has(raw.viewGroupId) ? raw.viewGroupId : null,
    audioMode: AUDIO_MODES.includes(raw.audioMode) ? raw.audioMode : base.audioMode,
    startWithWindows: raw.startWithWindows === true,
    optimizeNoAsk: raw.optimizeNoAsk === true,
    closeBehavior: CLOSE_BEHAVIORS.includes(raw.closeBehavior) ? raw.closeBehavior : base.closeBehavior,
    defaultMemLimitMB: sanitizeMemLimit(raw.defaultMemLimitMB),
    alerts: {
      enabled: raw.alerts?.enabled !== false,
      sound: raw.alerts?.sound === true,
    },
    phone: sanitizePhone(raw.phone),
    gameMode: sanitizeGameMode(raw.gameMode),
    lives: sanitizeLivesSettings(raw.lives),
    window: {
      x: coord(win.x),
      y: coord(win.y),
      width: Math.round(clamp(win.width, 640, 10000, base.window.width)),
      height: Math.round(clamp(win.height, 480, 10000, base.window.height)),
      maximized: win.maximized === true,
    },
    groups,
    accounts,
    extensions,
    extensionUpdates: {
      check: raw.extensionUpdates?.check !== false,
      lastCheck: Number.isFinite(raw.extensionUpdates?.lastCheck) && raw.extensionUpdates.lastCheck >= 0 ? raw.extensionUpdates.lastCheck : null,
    },
    appUpdates: {
      check: raw.appUpdates?.check !== false,
      lastCheck: Number.isFinite(raw.appUpdates?.lastCheck) && raw.appUpdates.lastCheck >= 0 ? raw.appUpdates.lastCheck : null,
    },
    pendingDeletes: [...new Set(Array.isArray(raw.pendingDeletes) ? raw.pendingDeletes : [])]
      .filter((id) => isUuid(id) && !seen.has(id))
      .slice(0, 256),
  };
}

/** Conta nova. `memLimitMB` normalmente vem de `config.defaultMemLimitMB` (quem chama decide). */
export function newAccount({ name, url, groupId = null, memLimitMB = null, kind = 'game', channels = null }, index = 0) {
  return sanitizeAccount({ id: crypto.randomUUID(), name, url, groupId, running: true, memLimitMB, kind, channels }, index);
}

export function newGroup({ name }, index = 0) {
  return sanitizeGroup({ id: crypto.randomUUID(), name, collapsed: false }, index);
}

/** Grava em arquivo temporário, fsync, e troca por rename: nunca deixa um config pela metade. */
export function writeFileAtomic(file, text) {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, text, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

export class ConfigStore {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'config.json');
    this.backup = path.join(dir, 'config.backup.json');
    this.data = defaults();
  }

  load() {
    for (const file of [this.file, `${this.file}.tmp`, this.backup]) {
      try {
        this.data = sanitizeConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
        if (file !== this.file) this.save(); // recuperado: regrava o principal
        return this.data;
      } catch (err) {
        if (err.code !== 'ENOENT' && file === this.file) {
          // config ilegível: preserva para diagnóstico e tenta as cópias
          try {
            fs.copyFileSync(this.file, path.join(this.dir, `config.corrupt-${Date.now()}.json`));
          } catch {}
        }
      }
    }
    this.data = defaults();
    return this.data;
  }

  save() {
    clearTimeout(this.timer);
    this.timer = null;
    fs.mkdirSync(this.dir, { recursive: true });
    const text = JSON.stringify(this.data, null, 2);
    if (fs.existsSync(this.file)) {
      try {
        fs.copyFileSync(this.file, this.backup);
      } catch {}
    }
    writeFileAtomic(this.file, text);
  }

  /**
   * Aplica `mutator` numa cópia, saneia e grava.
   * `defer: true` agrupa gravações frequentes (ex.: troca de foco) numa só, 500 ms depois.
   */
  update(mutator, { defer = false } = {}) {
    const draft = structuredClone(this.data);
    mutator(draft);
    this.data = sanitizeConfig(draft);
    if (!defer) this.save();
    else if (!this.timer) this.timer = setTimeout(() => this.save(), 500);
    return this.data;
  }

  /** Grava agora se houver gravação adiada pendente (chamar ao sair). */
  flush() {
    if (this.timer) this.save();
  }
}
