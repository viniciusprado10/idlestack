// Lógica pura da interface (sem DOM, sem Electron), usada pelo renderer e coberta pelos testes ui-*.
import { isValidMemLimit, normalizeMemLimit } from './resources.js';

/** Mesma lista e mesma ordem de `COLORS` em src/main/config.js (um teste garante). */
export const ACCOUNT_COLORS = ['slate', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple'];

export const COLOR_LABELS = {
  slate: 'Cinza',
  red: 'Vermelho',
  orange: 'Laranja',
  yellow: 'Amarelo',
  green: 'Verde',
  teal: 'Turquesa',
  blue: 'Azul',
  purple: 'Roxo',
};

export const AUDIO_MODES = [
  { value: 'focused', label: 'Som: conta em foco' },
  { value: 'all', label: 'Som: todas' },
  { value: 'none', label: 'Som: nenhuma' },
];

export const MAX_GROUPS = 32;
export const GROUP_NAME_MAX = 30;
export const ACCOUNT_NAME_MAX = 40;

export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 3;
export const ZOOM_STEP = 0.1;

const EPS = 1e-9;
const round2 = (n) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------- zoom

/** Limita o zoom a 0,25–3 com duas casas; valores inválidos viram 1. */
export function clampZoom(z) {
  if (typeof z !== 'number' || !Number.isFinite(z)) return 1;
  return round2(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)));
}

/**
 * Um passo de zoom (dir > 0 aumenta, dir < 0 diminui). Encaixa na grade de 0,1:
 * 0,53 → + 0,6 / − 0,5; 1 → + 1,1 / − 0,9. Sempre dentro de 0,25–3.
 */
export function stepZoom(current, dir) {
  const z = clampZoom(current);
  const tenths = z / ZOOM_STEP;
  const next = dir > 0
    ? (Math.floor(tenths + EPS) + 1) * ZOOM_STEP
    : (Math.ceil(tenths - EPS) - 1) * ZOOM_STEP;
  return clampZoom(next);
}

/** Se ainda dá para andar nessa direção. */
export function canStepZoom(current, dir) {
  const z = clampZoom(current);
  return dir > 0 ? z < ZOOM_MAX - EPS : z > ZOOM_MIN + EPS;
}

/** Texto do zoom no cabeçalho da célula: "auto" com Ajustar ligado, senão "%". */
export function zoomLabel(acc) {
  if (!acc) return '';
  if (acc.fit) return 'auto';
  return `${Math.round(clampZoom(acc.zoom) * 100)}%`;
}

// ---------------------------------------------------------------- grupos e visibilidade

/** groupId válido (existe em `groups`) ou null. */
export function normalizeGroupId(groupId, groups = []) {
  if (typeof groupId !== 'string') return null;
  return groups.some((g) => g.id === groupId) ? groupId : null;
}

/** Grupo efetivamente exibido na grade: null quando "Todas" ou quando o grupo não existe mais. */
export function effectiveViewGroup(config) {
  return normalizeGroupId(config?.viewGroupId, config?.groups ?? []);
}

/** Contas ligadas do grupo exibido (ou de todos), na ordem do array. */
export function gridAccounts(config) {
  const accounts = config?.accounts ?? [];
  const groups = config?.groups ?? [];
  const view = effectiveViewGroup(config);
  return accounts.filter((a) => a.running && (view === null || normalizeGroupId(a.groupId, groups) === view));
}

/**
 * Contas que ganham célula no palco.
 * - grade: ligadas do grupo exibido;
 * - foco: a conta em foco, se ligada (mesmo fora do grupo exibido); senão a primeira da grade; senão a
 *   primeira ligada.
 */
export function visibleAccounts(config) {
  const grid = gridAccounts(config);
  if (config?.layout !== 'focus') return grid;
  const running = (config?.accounts ?? []).filter((a) => a.running);
  const f = running.find((a) => a.id === config.focusedId) ?? grid[0] ?? running[0];
  return f ? [f] : [];
}

/**
 * Seções da sidebar: uma por grupo (na ordem de `groups`) e, por último, "Sem grupo" (id null).
 * Contas com groupId desconhecido caem em "Sem grupo". A ordem das contas segue o array global.
 */
export function groupSections(config) {
  const groups = config?.groups ?? [];
  const accounts = config?.accounts ?? [];
  const sections = groups.map((g) => ({ id: g.id, name: g.name, collapsed: g.collapsed === true, accounts: [] }));
  const byId = new Map(sections.map((s) => [s.id, s]));
  const loose = { id: null, name: 'Sem grupo', collapsed: false, accounts: [] };
  for (const acc of accounts) {
    (byId.get(acc.groupId) ?? loose).accounts.push(acc);
  }
  sections.push(loose);
  return sections;
}

/** Nome de grupo limpo (sem controles, aparado, até 30). String vazia = inválido. */
export function cleanGroupName(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, GROUP_NAME_MAX);
}

// ---------------------------------------------------------------- reordenação

/** Simula `accounts:move` (tira da posição atual e insere em `index`). Não altera a entrada. */
export function applyMove(accounts, id, index) {
  const from = accounts.findIndex((a) => a.id === id);
  if (from < 0) return accounts.slice();
  const out = accounts.slice();
  const [item] = out.splice(from, 1);
  const to = Math.min(out.length, Math.max(0, index));
  out.splice(to, 0, item);
  return out;
}

/**
 * O que fazer ao soltar a conta `dragId` antes (after=false) ou depois (after=true) da conta `targetId`.
 * Devolve `{ index, groupId }`:
 * - `index`: posição final no array global para `moveAccount`, ou null se a ordem não muda;
 * - `groupId`: novo grupo (string|null) se a conta alvo está em outro grupo, ou undefined.
 * Devolve null se o arraste não faz sentido (ids desconhecidos ou a mesma conta).
 */
export function dropPlan(config, dragId, targetId, after) {
  const accounts = config?.accounts ?? [];
  const groups = config?.groups ?? [];
  if (dragId === targetId) return null;
  const from = accounts.findIndex((a) => a.id === dragId);
  const target = accounts.findIndex((a) => a.id === targetId);
  if (from < 0 || target < 0) return null;
  let to = target + (after ? 1 : 0);
  if (from < to) to -= 1;
  const fromGroup = normalizeGroupId(accounts[from].groupId, groups);
  const toGroup = normalizeGroupId(accounts[target].groupId, groups);
  return {
    index: to === from ? null : to,
    groupId: fromGroup === toGroup ? undefined : toGroup,
  };
}

/**
 * Soltar sobre o título de um grupo (ou de "Sem grupo", groupId null): só muda o grupo.
 * Devolve o novo groupId, ou undefined se já está nele / conta desconhecida.
 */
export function groupDropPlan(config, dragId, groupId) {
  const groups = config?.groups ?? [];
  const acc = (config?.accounts ?? []).find((a) => a.id === dragId);
  if (!acc) return undefined;
  const to = normalizeGroupId(groupId, groups);
  return normalizeGroupId(acc.groupId, groups) === to ? undefined : to;
}

/**
 * Mover com o teclado (Alt+↑/↓): troca de lugar com a vizinha dentro da mesma seção da sidebar.
 * Devolve o plano de `dropPlan` ou null se já está na ponta.
 */
export function keyboardMovePlan(config, id, delta) {
  const section = groupSections(config).find((s) => s.accounts.some((a) => a.id === id));
  if (!section) return null;
  const i = section.accounts.findIndex((a) => a.id === id);
  const neighbor = section.accounts[i + (delta > 0 ? 1 : -1)];
  if (!neighbor) return null;
  return dropPlan(config, id, neighbor.id, delta > 0);
}

// ---------------------------------------------------------------- diálogo de conta

/**
 * Patch de `accounts:update` só com o que mudou no diálogo "Editar conta".
 * `values` = { name, url, color, groupId ('' ou null = sem grupo), memLimitMB? (null = sem limite) }.
 * Sem mudanças → null.
 */
export function accountPatch(acc, values, groups = []) {
  const patch = {};
  const name = String(values.name ?? '').trim().slice(0, ACCOUNT_NAME_MAX);
  if (name && name !== acc.name) patch.name = name;
  const url = String(values.url ?? '').trim();
  if (url && url !== acc.url) patch.url = url;
  if (ACCOUNT_COLORS.includes(values.color) && values.color !== acc.color) patch.color = values.color;
  const groupId = normalizeGroupId(values.groupId || null, groups);
  if (groupId !== normalizeGroupId(acc.groupId, groups)) patch.groupId = groupId;
  // memLimitMB: undefined = campo não veio (não mexe); null = sem limite; inteiro 256–16384
  if (values.memLimitMB === null || isValidMemLimit(values.memLimitMB)) {
    if (values.memLimitMB !== normalizeMemLimit(acc.memLimitMB)) patch.memLimitMB = values.memLimitMB;
  }
  // 1.3.0: "Rodar sempre normal (fora do Modo jogo)"; undefined = campo não veio
  if (typeof values.alwaysNormal === 'boolean' && values.alwaysNormal !== (acc.alwaysNormal === true)) patch.alwaysNormal = values.alwaysNormal;
  return Object.keys(patch).length ? { id: acc.id, ...patch } : null;
}

/** Cor sugerida para uma conta nova (a mesma regra do main: índice módulo 8). */
export function defaultColor(accountCount) {
  return ACCOUNT_COLORS[(accountCount >>> 0) % ACCOUNT_COLORS.length];
}
