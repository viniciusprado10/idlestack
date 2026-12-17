import { bestColumns, fitZoom } from '../shared/layout.js';
import { originLabel } from '../shared/origin.js';
import { liveCellLabel, parseChannels } from '../shared/live.js';
import { liveTallyText } from '../shared/lives.js';
import {
  ACCOUNT_COLORS,
  COLOR_LABELS,
  AUDIO_MODES,
  MAX_GROUPS,
  stepZoom,
  canStepZoom,
  zoomLabel,
  effectiveViewGroup,
  visibleAccounts,
  groupSections,
  cleanGroupName,
  dropPlan,
  groupDropPlan,
  keyboardMovePlan,
  accountPatch,
  defaultColor,
  normalizeGroupId,
} from '../shared/ui-logic.js';
import {
  MEM_LIMIT_SUGGESTIONS,
  URL_SUGGESTIONS,
  formatUsage,
  formatMB,
  levelIcon,
  levelText,
  usageDescription,
  normalizeMetrics,
  memLimitInputValue,
  parseMemLimit,
  optimizationText,
  optimizeTooltip,
  optimizeAllTargets,
  optimizeAllProgress,
  optimizeAllSummary,
} from '../shared/resources.js';
import { FROZEN_SEC_MAX, FROZEN_SEC_MIN, RUN_SEC_MAX, RUN_SEC_MIN, gameModeButtonModel, isFrozenSec, isRunSec, sanitizeGameMode } from '../shared/game-mode.js';
import { PAUSE_NOTICE, PAUSE_NOTICE_DETAIL, PAUSED_ACTION_HINT, PAUSED_CELL_TEXT, accountStatusKey, pauseButtonModel } from '../shared/pause-ui.js';
import { blockChoices, extensionButtons, folderNoteText, hhmm, parseHostInput, pendingUpdateCount, reloadNotice, reportLines, sourceLabel, updateSummary } from '../shared/extensions-ui.js';

const deck = window.deck;
const $ = (sel) => document.querySelector(sel);
const groupsBox = $('#groups');
const stage = $('#stage');

const STATUS_LABEL = {
  loading: 'carregando',
  ok: 'online',
  offline: 'sem conexão',
  crashed: 'caiu',
  frozen: 'travado',
  'gave-up': 'parado',
  off: 'desligada',
  paused: 'pausada',
};

let state = { config: { accounts: [], groups: [], layout: 'grid', audioMode: 'focused' }, status: {} };
let overlayOpen = false;
let tipOpen = false; // 1.3.0: dica do 🎮 Modo jogo aberta (as views das contas saem da frente, como num diálogo)
let looseCollapsed = false; // "Sem grupo" não é um grupo salvo: recolher fica só na sessão
let dragId = null;
let sidebarStale = false; // estado chegou durante um arraste: redesenha ao terminar
let metrics = null; // último evento `metrics` (normalizado); null até o main mandar o primeiro
const RESULT_MS = 10_000; // quanto tempo o resultado da otimização fica visível no cabeçalho
const optUi = new Map(); // id → { busy, text, error, until }: estado do botão 🧹 de cada conta
let optimizingAll = false;
let allProgress = '';

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

const cfg = () => state.config;
const groupsOf = () => cfg().groups ?? [];

function statusOf(acc) {
  return accountStatusKey(acc, state.status, state.paused);
}

/** "Pausar tudo" ativo (estado do main; não persiste). */
const isPaused = () => state.paused === true;

function findAcc(id) {
  return cfg().accounts.find((a) => a.id === id);
}

async function act(fn) {
  try {
    await fn();
  } catch (err) {
    console.error(err);
  }
}

function errorText(err) {
  return String(err?.message ?? err).replace(/^.*Error: /, '');
}

/** Só toca no DOM se o valor mudou (as métricas chegam a cada 2 s: nada de piscar nem de reanunciar). */
function setText(node, text) {
  if (node && node.textContent !== text) node.textContent = text;
}
function setAttr(node, name, value) {
  if (!node) return;
  if (value === null || value === undefined) node.removeAttribute(name);
  else if (node.getAttribute(name) !== value) node.setAttribute(name, value);
}
function setHidden(node, hidden) {
  if (node && node.hidden !== hidden) node.hidden = hidden;
}

const hasOptimize = () => typeof deck.optimizeAccount === 'function';
// pausado não há medição: os últimos números ficariam congelados na tela
const accMetrics = (id) => (isPaused() ? null : metrics?.accounts?.[id] ?? null);

// ---------------------------------------------------------------- sidebar

/** Aplica um plano de arraste: primeiro o grupo, depois a posição. */
async function applyPlan(id, plan) {
  if (!plan) return;
  if (plan.groupId !== undefined) await deck.updateAccount({ id, groupId: plan.groupId });
  if (plan.index !== null && plan.index !== undefined) await deck.moveAccount(id, plan.index);
}

function endDrag() {
  dragId = null;
  clearDropMarks();
  if (sidebarStale) renderSidebar();
}

function clearDropMarks() {
  for (const n of groupsBox.querySelectorAll('.drop-before, .drop-after, .drop-into')) {
    n.classList.remove('drop-before', 'drop-after', 'drop-into');
  }
}

/** 1.3.5: 📺 configuradas/abertas/ao vivo da conta; o clique abre a janela Lives nessa conta. */
function livesBadge(acc) {
  const t = state.livesTally?.byAccount?.[acc.id];
  const { text, title } = liveTallyText(t);
  if (!text) return null;
  return el(
    'button',
    {
      type: 'button',
      class: `icon lives-badge${t.live ? ' on' : ''}`,
      'data-key': `${acc.id}:lives`,
      title: `${title}\nClique para abrir as lives desta conta`,
      'aria-label': `Lives de ${acc.name}: ${title}. Abrir`,
      onclick: () => act(() => deck.openLives(acc.id)),
    },
    `📺 ${text}`,
  );
}

function renderAccountItem(acc) {
  const st = statusOf(acc);
  const li = el(
    'li',
    {
      class: `account ${acc.id === cfg().focusedId ? 'focused' : ''}`,
      'data-id': acc.id,
      draggable: 'true',
      ondragstart: (e) => {
        dragId = acc.id;
        e.dataTransfer.effectAllowed = 'move';
        // tipo próprio e sem conteúdo: se a conta for solta sobre um jogo, a página não lê o id (B4)
        e.dataTransfer.setData('application/x-meu-deck', '');
        li.classList.add('dragging');
      },
      ondragend: () => {
        li.classList.remove('dragging');
        endDrag();
      },
      ondragover: (e) => {
        if (!dragId || dragId === acc.id) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        const r = li.getBoundingClientRect();
        const after = e.clientY > r.top + r.height / 2;
        clearDropMarks();
        li.classList.add(after ? 'drop-after' : 'drop-before');
      },
      ondragleave: () => li.classList.remove('drop-before', 'drop-after'),
      ondrop: (e) => {
        if (!dragId) return;
        e.preventDefault();
        e.stopPropagation();
        const r = li.getBoundingClientRect();
        const after = e.clientY > r.top + r.height / 2;
        const id = dragId;
        endDrag();
        act(() => applyPlan(id, dropPlan(cfg(), id, acc.id, after)));
      },
    },
    el('span', { class: `dot c-${acc.color}`, 'aria-hidden': 'true' }),
    el(
      'button',
      {
        type: 'button',
        class: 'name',
        'data-key': `${acc.id}:name`,
        title: `${acc.url}\nAlt+↑/↓ para mover`,
        'aria-label': `${acc.name}, ${STATUS_LABEL[st] ?? st}. Focar conta`,
        onclick: () => act(() => deck.focusAccount(acc.id)),
        onkeydown: (e) => {
          if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
          e.preventDefault();
          const plan = keyboardMovePlan(cfg(), acc.id, e.key === 'ArrowDown' ? 1 : -1);
          act(async () => {
            await applyPlan(acc.id, plan);
            groupsBox.querySelector(`[data-key="${CSS.escape(`${acc.id}:name`)}"]`)?.focus();
          });
        },
      },
      el('span', { class: 'label' }, acc.name),
      el('small', { class: `st st-${st}` }, STATUS_LABEL[st] ?? st),
      el('small', { class: 'ram', hidden: true }),
    ),
    livesBadge(acc),
    el('button', {
      type: 'button',
      class: 'icon',
      'data-key': `${acc.id}:power`,
      title: acc.running ? 'Desligar' : 'Ligar',
      'aria-label': `${acc.running ? 'Desligar' : 'Ligar'} ${acc.name}`,
      onclick: () => act(() => deck.updateAccount({ id: acc.id, running: !acc.running })),
    }, acc.running ? '⏻' : '▶'),
    moreButton(`${acc.id}:more`, `Opções de ${acc.name}`, () => [
      { key: `${acc.id}:focus`, label: '🎯 Focar conta', run: () => act(() => deck.focusAccount(acc.id)) },
      { key: `${acc.id}:toggle`, label: acc.running ? '⏻ Desligar' : '▶ Ligar', run: () => act(() => deck.updateAccount({ id: acc.id, running: !acc.running })) },
      acc.running ? { key: `${acc.id}:reload`, label: '⟳ Recarregar', run: () => act(() => deck.reloadAccount(acc.id)) } : null,
      acc.running && hasOptimize() ? { key: `${acc.id}:optimize`, label: '🧹 Otimizar memória', run: () => optimizeOne(acc.id) } : null,
      { key: `${acc.id}:events`, label: '📜 Registro de eventos', run: () => openEventsDialog(acc.id) },
      { key: `${acc.id}:edit`, label: '✎ Editar conta…', run: () => openAccountDialog(acc.id) },
      {
        key: `${acc.id}:remove`,
        label: '✕ Remover conta…',
        danger: true,
        run: () =>
          confirmDialog({
            title: 'Remover conta',
            text: `Remover "${acc.name}"? Os cookies e dados desta conta serão apagados.`,
            ok: 'Remover',
            onConfirm: () => deck.removeAccount(acc.id),
          }),
      },
    ]),
  );
  paintAccountRam(li, acc);
  return li;
}

/** RAM da conta na sidebar (abaixo do status). Atualizado sozinho a cada amostra, sem redesenhar a lista. */
function paintAccountRam(li, acc) {
  const ram = li.querySelector('.ram');
  const m = acc.running ? accMetrics(acc.id) : null;
  setHidden(ram, !m);
  if (!m) return;
  const icon = levelIcon(m.level);
  setText(ram, `${icon ? `${icon} ` : ''}RAM ${formatMB(m.ramMB)}`);
  const cls = `ram lvl-${m.level}`;
  if (ram.className !== cls) ram.className = cls;
  setAttr(ram, 'title', usageDescription(m));
}

// ---- menu "⋯" de grupos e contas (1.3.0): substitui os botões soltos; o menu nativo do botão direito continua
const GROUP_COLORS = ['#a66bff', '#9dff3a', '#2ec4c4', '#ff9a3c', '#ff6bd5', '#4f8cff', '#f5d742'];
/** Cor estável de um grupo, pela posição dele na lista (só visual; nada é salvo). */
function groupColor(id) {
  const i = (cfg().groups ?? []).findIndex((g) => g.id === id);
  return GROUP_COLORS[(i < 0 ? 0 : i) % GROUP_COLORS.length];
}

let openMenu = null; // { pop, btn }
function closeMenu(focusBack = true) {
  if (!openMenu) return;
  const { pop, btn } = openMenu;
  openMenu = null;
  pop.remove();
  btn.setAttribute('aria-expanded', 'false');
  if (focusBack && btn.isConnected) btn.focus();
}
function moreButton(key, label, items) {
  const btn = el('button', {
    type: 'button',
    class: 'icon more',
    'data-key': key,
    title: 'Mais opções',
    'aria-label': label,
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    onclick: (e) => {
      e.stopPropagation();
      if (openMenu?.btn === btn) closeMenu();
      else openMenuFor(btn, items().filter(Boolean));
    },
    onkeydown: (e) => {
      if (e.key !== 'ArrowDown') return;
      e.preventDefault();
      if (openMenu?.btn !== btn) openMenuFor(btn, items().filter(Boolean));
    },
  }, '⋯');
  return btn;
}
function openMenuFor(btn, items) {
  closeMenu(false);
  const pop = el('div', { class: 'menu-pop', role: 'menu', 'aria-label': btn.getAttribute('aria-label') },
    ...items.map((it) => el('button', {
      type: 'button',
      role: 'menuitem',
      tabindex: '-1',
      class: it.danger ? 'danger' : '',
      'data-key': it.key,
      onclick: () => {
        closeMenu(false);
        it.run();
      },
    }, it.label)));
  document.body.append(pop);
  // o menu fica dentro da barra lateral (as páginas dos jogos ficam por cima do resto da janela)
  const side = btn.closest('.sidebar')?.getBoundingClientRect() ?? document.body.getBoundingClientRect();
  const r = btn.getBoundingClientRect();
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  pop.style.left = `${Math.max(side.left + 4, Math.min(r.right - w, side.right - w - 4))}px`;
  pop.style.top = `${r.bottom + 4 + h > window.innerHeight - 4 ? Math.max(4, r.top - h - 4) : r.bottom + 4}px`;
  btn.setAttribute('aria-expanded', 'true');
  openMenu = { pop, btn };
  const entries = () => [...pop.querySelectorAll('[role=menuitem]')];
  pop.addEventListener('keydown', (e) => {
    const list = entries();
    const i = list.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      list[e.key === 'Home' ? 0 : list.length - 1]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeMenu();
    } else if (e.key === 'Tab') closeMenu(false);
  });
  entries()[0]?.focus();
}
document.addEventListener('mousedown', (e) => {
  if (openMenu && !openMenu.pop.contains(e.target) && !openMenu.btn.contains(e.target)) closeMenu(false);
});
window.addEventListener('blur', () => closeMenu(false));
window.addEventListener('resize', () => closeMenu(false));

function renderSection(section, showHeader, viewGroup) {
  const isLoose = section.id === null;
  const collapsed = isLoose ? looseCollapsed : section.collapsed;
  const listId = `list-${isLoose ? 'loose' : section.id}`;
  const box = el('section', {
    class: `group ${isLoose ? 'loose' : ''} ${showHeader ? 'boxed' : ''}`,
    'data-group-id': isLoose ? '' : section.id,
    style: `--gc: ${isLoose ? 'var(--muted)' : groupColor(section.id)}`,
  });

  if (showHeader) {
    const head = el(
      'div',
      {
        class: `group-head ${!isLoose && viewGroup === section.id ? 'active' : ''}`,
        ondragover: (e) => {
          if (!dragId) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          clearDropMarks();
          head.classList.add('drop-into');
        },
        ondragleave: () => head.classList.remove('drop-into'),
        ondrop: (e) => {
          if (!dragId) return;
          e.preventDefault();
          const id = dragId;
          endDrag();
          const groupId = groupDropPlan(cfg(), id, section.id);
          if (groupId !== undefined) act(() => deck.updateAccount({ id, groupId }));
        },
      },
      el('button', {
        type: 'button',
        class: 'icon toggle',
        'data-key': `g:${isLoose ? 'loose' : section.id}:toggle`,
        'aria-expanded': collapsed ? 'false' : 'true',
        'aria-controls': listId,
        title: collapsed ? 'Expandir' : 'Recolher',
        'aria-label': `${collapsed ? 'Expandir' : 'Recolher'} ${section.name}`,
        onclick: () => {
          if (isLoose) {
            looseCollapsed = !looseCollapsed;
            renderSidebar();
          } else {
            act(() => deck.updateGroup({ id: section.id, collapsed: !section.collapsed }));
          }
        },
      }, collapsed ? '▸' : '▾'),
      isLoose
        ? el('span', { class: 'group-title loose' }, section.name, el('small', {}, ` ${section.accounts.length}`))
        : el(
          'button',
          {
            type: 'button',
            class: 'group-title',
            'data-key': `g:${section.id}:title`,
            'aria-pressed': viewGroup === section.id ? 'true' : 'false',
            title: 'Mostrar só este grupo na grade',
            onclick: () => act(() => deck.setViewGroup(viewGroup === section.id ? null : section.id)),
          },
          el('span', { class: 'label' }, section.name),
          el('small', {}, ` ${section.accounts.length}`),
        ),
      isLoose ? null : moreButton(`g:${section.id}:more`, `Opções do grupo ${section.name}`, () => [
        {
          key: `g:${section.id}:view`,
          label: viewGroup === section.id ? '▦ Mostrar todas as contas' : '▦ Mostrar só este grupo',
          run: () => act(() => deck.setViewGroup(viewGroup === section.id ? null : section.id)),
        },
        section.accounts.some((a) => !a.running)
          ? { key: `g:${section.id}:on`, label: '▶ Ligar as contas do grupo', run: () => act(async () => { for (const a of section.accounts) if (!a.running) await deck.updateAccount({ id: a.id, running: true }); }) }
          : null,
        section.accounts.some((a) => a.running)
          ? { key: `g:${section.id}:off`, label: '⏻ Desligar as contas do grupo', run: () => act(async () => { for (const a of section.accounts) if (a.running) await deck.updateAccount({ id: a.id, running: false }); }) }
          : null,
        { key: `g:${section.id}:rename`, label: '✎ Renomear grupo…', run: () => openGroupDialog(section.id) },
        {
          key: `g:${section.id}:remove`,
          label: '✕ Remover grupo…',
          danger: true,
          run: () =>
            confirmDialog({
              title: 'Remover grupo',
              text: `Remover o grupo "${section.name}"? As contas dele continuam no deck, em "Sem grupo".`,
              ok: 'Remover grupo',
              onConfirm: () => deck.removeGroup(section.id),
            }),
        },
      ]),
    );
    box.append(head);
  }

  const ul = el('ul', { class: 'account-list', id: listId }, ...section.accounts.map(renderAccountItem));
  if (showHeader && !isLoose && section.accounts.length === 0) {
    ul.append(el('li', { class: 'empty-group' }, 'Arraste contas para cá'));
  }
  ul.hidden = showHeader && collapsed;
  box.append(ul);
  return box;
}

function renderSidebar() {
  // Redesenhar no meio do arraste removeria o item arrastado (e o dragend nunca chegaria).
  sidebarStale = dragId !== null;
  if (sidebarStale) return;
  const config = cfg();
  const groups = groupsOf();
  const viewGroup = effectiveViewGroup(config);
  $('#empty-hint').hidden = config.accounts.length > 0;

  const all = $('#btn-view-all');
  all.classList.toggle('active', viewGroup === null);
  all.setAttribute('aria-pressed', viewGroup === null ? 'true' : 'false');

  const addGroup = $('#btn-add-group');
  addGroup.disabled = groups.length >= MAX_GROUPS;
  addGroup.title = addGroup.disabled ? `Limite de ${MAX_GROUPS} grupos` : 'Criar um grupo de contas';

  // O estado chega várias vezes por segundo (status): preserva o foco do teclado ao redesenhar.
  const focusKey = groupsBox.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;

  const hasGroups = groups.length > 0;
  const sections = groupSections(config).filter((s) => s.id !== null || s.accounts.length > 0 || hasGroups);
  groupsBox.replaceChildren(...sections.map((s) => renderSection(s, hasGroups, viewGroup)));

  if (focusKey) groupsBox.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus();
}

// ---------------------------------------------------------------- palco

function buildCell(id) {
  const zoomBy = (dir) => {
    const acc = findAcc(id);
    if (!acc) return;
    // Com "Ajustar" ligado o zoom real é o calculado pela largura da célula: parte dele.
    const host = stage.querySelector(`.view-host[data-account-id="${id}"]`);
    const base = acc.fit ? fitZoom(host?.getBoundingClientRect().width ?? 0) : acc.zoom;
    act(() => deck.updateAccount({ id, fit: false, zoom: stepZoom(base, dir) }));
  };
  return el(
    'section',
    { class: 'cell', 'data-id': id },
    el('header', { class: 'cell-head' },
      el('span', { class: 'dot', 'aria-hidden': 'true' }),
      el('span', { class: 'cell-name' }),
      // rodada 8: endereço atual (vem do main; a página não controla esta barra)
      el('small', { class: 'origin' }),
      el('small', { class: 'live-note', role: 'status', hidden: true }), // contas live: canal atual e estado
      el('small', { class: 'st' }),
      el('small', { class: 'dl-note', role: 'status', hidden: true }),
      el('span', { class: 'usage', hidden: true },
        el('span', { class: 'lvl-icon', 'aria-hidden': 'true' }),
        el('span', { class: 'usage-text' }),
        el('span', { class: 'sr-only usage-level' }),
      ),
      el('button', {
        type: 'button',
        class: 'icon optimize',
        'aria-label': 'Otimizar memória',
        onclick: () => optimizeOne(id),
      }, '🧹'),
      el('small', { class: 'opt-result', role: 'status', 'aria-live': 'polite' }),
      el('span', { class: 'spacer' }),
      el('span', { class: 'ext-buttons', role: 'group', 'aria-label': 'Extensões desta conta' }),
      el('div', { class: 'zoom', role: 'group', 'aria-label': 'Zoom' },
        el('button', { type: 'button', class: 'icon zoom-out', title: 'Diminuir zoom', 'aria-label': 'Diminuir zoom', onclick: () => zoomBy(-1) }, '−'),
        el('span', { class: 'zoom-val', 'aria-live': 'polite' }),
        el('button', { type: 'button', class: 'icon zoom-in', title: 'Aumentar zoom', 'aria-label': 'Aumentar zoom', onclick: () => zoomBy(1) }, '+'),
        el('button', {
          type: 'button',
          class: 'fit',
          title: 'Ajustar o jogo à largura da célula',
          onclick: () => {
            const acc = findAcc(id);
            if (acc) act(() => deck.updateAccount({ id, fit: !acc.fit }));
          },
        }, 'Ajustar'),
      ),
      el('button', {
        type: 'button',
        class: 'icon mute',
        onclick: () => {
          const acc = findAcc(id);
          if (acc) act(() => deck.updateAccount({ id, muted: !acc.muted }));
        },
      }),
      el('button', { type: 'button', class: 'icon reload', title: 'Recarregar', 'aria-label': 'Recarregar', onclick: () => act(() => deck.reloadAccount(id)) }, '↻'),
    ),
    // Faixa da otimização automática: só aparece com `autoNote` (o renderStage reenvia os retângulos).
    el('p', { class: 'auto-note', hidden: true }),
    el('div', { class: 'view-host', 'data-account-id': id }),
  );
}

function updateCell(cell, acc) {
  const st = statusOf(acc);
  cell.classList.toggle('focused', acc.id === cfg().focusedId);
  cell.classList.toggle('paused', st === 'paused');
  cell.querySelector('.dot').className = `dot c-${acc.color}`;
  cell.querySelector('.cell-name').textContent = acc.name;
  const stEl = cell.querySelector('.st');
  stEl.className = `st st-${st}`;
  stEl.textContent = st === 'paused' ? PAUSED_CELL_TEXT : state.status[acc.id]?.detail || STATUS_LABEL[st] || st;
  const origin = state.status[acc.id]?.origin ?? null;
  const originEl = cell.querySelector('.origin');
  const label = st === 'paused' ? '' : originLabel(origin);
  setText(originEl, label);
  originEl.classList.toggle('insecure', Boolean(label) && origin?.secure !== true);
  setAttr(originEl, 'title', label ? (origin?.secure ? `Endereço atual da conta: ${origin.host} (conexão https)` : 'Endereço atual sem https: não digite senhas aqui') : null);
  const live = st === 'paused' ? null : state.status[acc.id]?.live ?? null;
  const liveEl = cell.querySelector('.live-note');
  setHidden(liveEl, !live);
  setText(liveEl, liveCellLabel(live));
  liveEl.className = `live-note st-${live?.state ?? 'none'}`;
  const dl = state.status[acc.id]?.downloadBlocked ?? null;
  const dlEl = cell.querySelector('.dl-note');
  setHidden(dlEl, !dl);
  setText(dlEl, dl ? '⬇ download bloqueado' : '');
  setAttr(dlEl, 'title', dl ? `O IdleStack não baixa arquivos das contas${dl.name ? ` (${dl.name})` : ''}.` : null);
  const reload = cell.querySelector('.reload');
  reload.disabled = isPaused();
  setAttr(reload, 'title', isPaused() ? PAUSED_ACTION_HINT : 'Recarregar');

  const val = cell.querySelector('.zoom-val');
  val.textContent = zoomLabel(acc);
  val.title = acc.fit ? 'Zoom automático pela largura da célula' : 'Zoom atual';
  cell.querySelector('.zoom-out').disabled = !acc.fit && !canStepZoom(acc.zoom, -1);
  cell.querySelector('.zoom-in').disabled = !acc.fit && !canStepZoom(acc.zoom, 1);
  const fit = cell.querySelector('.fit');
  fit.classList.toggle('active', !!acc.fit);
  fit.setAttribute('aria-pressed', acc.fit ? 'true' : 'false');

  const mute = cell.querySelector('.mute');
  mute.textContent = acc.muted ? '🔇' : '🔊';
  mute.title = acc.muted ? 'Ativar som' : 'Silenciar';
  mute.setAttribute('aria-label', mute.title);

  const note = state.status[acc.id]?.autoNote;
  const noteEl = cell.querySelector('.auto-note');
  const noteText = typeof note === 'string' && note.trim() ? note.trim() : '';
  setHidden(noteEl, !noteText);
  setText(noteEl, noteText ? `⏸ ${noteText}` : '');
  setAttr(noteEl, 'title', noteText ? `Otimização automática: ${noteText}` : null);

  paintCellMetrics(cell, acc.id);
  paintOptimize(cell, acc.id);
  paintExtButtons(cell, acc.id);
}

/** Um botão por extensão ligada nesta conta que tem página (popup, opções ou a página única, ex.: "Cockpit"). */
function paintExtButtons(cell, id) {
  const box = cell.querySelector('.ext-buttons');
  const buttons = extensionButtons(cfg(), state.extensions, id);
  const paused = isPaused();
  const key = JSON.stringify([buttons, paused]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren(
    ...buttons.map((b) =>
      el('button', {
        type: 'button',
        class: 'ext-open',
        'data-ext-id': b.id,
        disabled: paused,
        title: paused ? PAUSED_ACTION_HINT : `${b.title} (janela desta conta)`,
        onclick: () => act(() => deck.openExtension(b.id, id)),
      }, `🧩 ${b.label}`),
    ),
  );
}

/** "RAM 412 MB · CPU 3%" no cabeçalho, com cor e ícone pelo nível (⚠ acima do limite, ▲ perto). */
function paintCellMetrics(cell, id) {
  const box = cell.querySelector('.usage');
  const m = accMetrics(id);
  setHidden(box, !m);
  if (!m) return;
  const cls = `usage lvl-${m.level}`;
  if (box.className !== cls) box.className = cls;
  const icon = levelIcon(m.level);
  setText(box.querySelector('.lvl-icon'), icon ? `${icon} ` : '');
  setText(box.querySelector('.usage-text'), formatUsage(m));
  const lvl = levelText(m.level, m.limitMB);
  setText(box.querySelector('.usage-level'), lvl ? `, ${lvl}` : '');
  setAttr(box, 'title', usageDescription(m));
}

/** Botão 🧹: ocupado durante a chamada; depois mostra o resultado por alguns segundos. */
function paintOptimize(cell, id) {
  const btn = cell.querySelector('.optimize');
  const out = cell.querySelector('.opt-result');
  const ui = optUi.get(id);
  const busy = !!ui?.busy;
  btn.classList.toggle('busy', busy);
  setAttr(btn, 'aria-busy', busy ? 'true' : 'false');
  setText(btn, busy ? '⏳' : '🧹');
  btn.disabled = !hasOptimize() || isPaused();
  const last = state.status[id]?.lastOptimization;
  setAttr(btn, 'title', !hasOptimize()
    ? 'Otimização de memória indisponível nesta versão'
    : isPaused() ? PAUSED_ACTION_HINT
    : busy ? 'Otimizando memória…' : optimizeTooltip(last, Date.now()));
  const text = ui && (busy || ui.until > Date.now()) ? ui.text : '';
  setText(out, text);
  setAttr(out, 'title', text || null);
  // célula estreita: enquanto o resultado aparece, ele ocupa o lugar de "RAM · CPU" (ver styles.css)
  cell.querySelector('.cell-head').classList.toggle('has-result', !!text);
  out.classList.toggle('err', !!ui?.error);
}

function cellOf(id) {
  return stage.querySelector(`.cell[data-id="${CSS.escape(id)}"]`);
}

function setOptResult(id, text, error) {
  const until = Date.now() + RESULT_MS;
  optUi.set(id, { busy: false, text, error, until });
  const cell = cellOf(id);
  if (cell) paintOptimize(cell, id);
  setTimeout(() => {
    if (optUi.get(id)?.until !== until) return;
    optUi.delete(id);
    const c = cellOf(id);
    if (c) paintOptimize(c, id);
  }, RESULT_MS);
}

/** Otimização leve de uma conta. Devolve `{ result }`, `{ error }` ou null (já ocupada / indisponível). */
async function optimizeOne(id, { confirmed = false } = {}) {
  if (!hasOptimize() || optUi.get(id)?.busy) return null;
  if (!confirmed && !(await deck.confirmOptimize(1).catch(() => false))) return null;
  optUi.set(id, { busy: true, text: 'otimizando…', error: false, until: Infinity });
  const cell = cellOf(id);
  if (cell) paintOptimize(cell, id);
  try {
    const result = await deck.optimizeAccount(id, 'full');
    setOptResult(id, optimizationText(result), false);
    return { result };
  } catch (err) {
    console.error(err);
    const msg = errorText(err);
    // intervalo mínimo entre otimizações manuais (B3): aviso, não falha
    setOptResult(id, /^aguarde /.test(msg) ? msg : `falhou: ${msg}`, true);
    return { error: errorText(err) };
  }
}

function renderStage() {
  const shown = visibleAccounts(cfg());
  const { gridColumns } = cfg();
  const rect = stage.getBoundingClientRect();
  const cols = gridColumns || bestColumns(shown.length, rect.width, rect.height);
  stage.style.gridTemplateColumns = `repeat(${Math.max(1, cols)}, minmax(0, 1fr))`;

  // Reaproveita as células existentes para não piscar.
  const existing = new Map([...stage.children].map((c) => [c.dataset.id, c]));
  const cells = shown.map((acc) => {
    const cell = existing.get(acc.id) ?? buildCell(acc.id);
    updateCell(cell, acc);
    return cell;
  });
  stage.replaceChildren(...cells);
  stage.classList.toggle('empty', cells.length === 0);
  stage.classList.toggle('filtered', effectiveViewGroup(cfg()) !== null);
  scheduleBounds();
}

// ---------------------------------------------------------------- barra

const audioSelect = $('#audio-mode');
audioSelect.append(...AUDIO_MODES.map((m) => el('option', { value: m.value }, m.label)));
audioSelect.addEventListener('change', () => act(() => deck.updateSettings({ audioMode: audioSelect.value })));

function renderToolbar() {
  // selo no botão 🧩 quando há atualização de extensão esperando revisão
  const ups = pendingUpdateCount(state.extensions);
  setText($('#btn-extensions'), ups ? `🧩 Extensões (${ups})` : '🧩 Extensões');
  // 1.3.5: total de todas as contas, configuradas/abertas/ao vivo
  const tally = liveTallyText(state.livesTally?.sum);
  setText($('#btn-lives'), tally.text ? `📺 Lives ${tally.text}` : state.livesOpen ? `📺 Lives (${state.livesOpen})` : '📺 Lives');
  $('#btn-lives').title = tally.title ? `Lives: ${tally.title}` : 'Lives da Twitch e da Kick por conta de jogo (janela própria)';
  for (const b of document.querySelectorAll('[data-layout]')) {
    const on = b.dataset.layout === cfg().layout;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  const mode = AUDIO_MODES.some((m) => m.value === cfg().audioMode) ? cfg().audioMode : 'focused';
  if (audioSelect.value !== mode) audioSelect.value = mode;

  const running = cfg().accounts.filter((a) => a.running);
  const ok = running.filter((a) => statusOf(a) === 'ok').length;
  const viewGroup = effectiveViewGroup(cfg());
  const groupName = viewGroup ? groupsOf().find((g) => g.id === viewGroup)?.name : null;
  const parts = [];
  if (running.length) parts.push(isPaused() ? 'pausado' : `${ok}/${running.length} online`);
  if (groupName) parts.push(`grade: ${groupName}`);
  $('#summary').textContent = parts.join(' · ');
  // rodada 8: versão nova do IdleStack (o main só manda o número; o botão abre a página fixa das releases)
  paintUpdate();
  paintOptimizeAll();
  paintPause(running.length);
  paintGameMode();
}

// ---- versão nova (rodada 8) e "Atualizar agora" (rodada 9): o main manda só o número e o progresso
let updateDismissed = null; // "Depois": esconde esta versão até o IdleStack abrir de novo

/** Texto/estado do aviso a partir de state.appUpdate ({ available, install: { phase, received, total, error } }). */
function updateView(info, dismissed) {
  const newer = typeof info?.available === 'string' ? info.available : null;
  const inst = info?.install ?? {};
  const busy = ['downloading', 'verifying', 'confirm', 'launching'].includes(inst.phase);
  if (!newer || (dismissed === newer && !busy && inst.phase !== 'error')) return { hidden: true };
  const pct = inst.total > 0 ? Math.min(100, Math.floor((inst.received / inst.total) * 100)) : 0;
  const text = {
    downloading: `Baixando IdleStack ${newer}… ${pct}%`,
    verifying: `Conferindo IdleStack ${newer}…`,
    confirm: `IdleStack ${newer} pronto: confirme na caixa do Windows`,
    launching: `Instalando IdleStack ${newer}…`,
    error: `Atualização falhou: ${inst.error ?? 'erro'}`,
  }[inst.phase] ?? `IdleStack ${newer} disponível`;
  return { hidden: false, text, busy, progress: inst.phase === 'downloading' ? pct : null };
}

function paintUpdate() {
  const v = updateView(state.appUpdate, updateDismissed);
  setHidden($('#update-note'), v.hidden);
  if (v.hidden) return;
  setText($('#update-text'), v.text);
  setHidden($('#update-progress'), v.progress === null);
  if (v.progress !== null) $('#update-progress').value = v.progress;
  $('#btn-update-now').disabled = v.busy;
  setHidden($('#btn-update-later'), v.busy);
}

// ---- recursos (RAM/CPU) e "Otimizar todas"
const btnOptimizeAll = $('#btn-optimize-all');
const optimizeAllStatus = $('#optimize-all-status');
const OPTIMIZE_ALL_TITLE = btnOptimizeAll.title;
let allSummaryTimer = 0;

function paintOptimizeAll() {
  setText(btnOptimizeAll, optimizingAll ? allProgress : '🧹 Otimizar todas');
  setAttr(btnOptimizeAll, 'aria-busy', optimizingAll ? 'true' : 'false');
  btnOptimizeAll.classList.toggle('busy', optimizingAll);
  // Durante a execução o botão continua habilitado (não perde o foco do teclado); o clique é ignorado.
  btnOptimizeAll.disabled = !optimizingAll && (!hasOptimize() || isPaused() || optimizeAllTargets(cfg()).length === 0);
  setAttr(btnOptimizeAll, 'title', isPaused() ? PAUSED_ACTION_HINT : OPTIMIZE_ALL_TITLE);
}

// ---- "Pausar tudo" (botão, aviso central; também na bandeja e em Ctrl+Shift+P)
const btnPause = $('#btn-pause');
const pauseNotice = $('#pause-notice');
setText($('#pause-notice-text'), PAUSE_NOTICE);
setText($('#pause-notice-detail'), PAUSE_NOTICE_DETAIL);

function paintPause(runningCount) {
  const m = pauseButtonModel(isPaused(), runningCount);
  setText(btnPause, m.text);
  setAttr(btnPause, 'title', m.title);
  setAttr(btnPause, 'aria-pressed', m.pressed ? 'true' : 'false');
  btnPause.disabled = m.disabled;
  btnPause.classList.toggle('active', m.pressed);
  setHidden(pauseNotice, !isPaused());
  document.body.classList.toggle('paused', isPaused());
}

function togglePause() {
  act(() => (isPaused() ? deck.resumeAll() : deck.pauseAll()));
}
btnPause.addEventListener('click', togglePause);
$('#pause-resume').addEventListener('click', () => {
  if (isPaused()) act(() => deck.resumeAll());
});

// ---- 🎮 Modo jogo (1.3.0): botão com estado, dica ⓘ (clique, foco ou teclado; o title cobre o mouse) e Ctrl+Shift+G
const btnGameMode = $('#btn-game-mode');
const gameTip = $('#game-mode-tip');
const gameInfo = $('#game-mode-info');

function paintGameMode() {
  const m = gameModeButtonModel(state.gameMode);
  setText(btnGameMode, m.text);
  setAttr(btnGameMode, 'title', m.title);
  setAttr(btnGameMode, 'aria-pressed', m.pressed ? 'true' : 'false');
  btnGameMode.classList.toggle('active', m.pressed);
}
btnGameMode.addEventListener('click', () => act(() => deck.setGameMode(state.gameMode?.on !== true)));

function setTip(open) {
  if (tipOpen === open) return;
  tipOpen = open;
  setHidden(gameTip, !open);
  setAttr(gameInfo, 'aria-expanded', open ? 'true' : 'false');
  scheduleBounds(); // a dica fica sobre a área dos jogos: as views saem da frente enquanto ela está aberta
}
gameInfo.addEventListener('focus', () => setTip(true));
gameInfo.addEventListener('blur', () => setTip(false));
gameInfo.addEventListener('click', () => setTip(!tipOpen));
gameInfo.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && tipOpen) {
    e.preventDefault();
    setTip(false);
  } else if ((e.key === 'Enter' || e.key === ' ') && !tipOpen) {
    e.preventDefault();
    setTip(true);
  }
});

async function optimizeAll() {
  if (optimizingAll || !hasOptimize()) return;
  const ids = optimizeAllTargets(cfg());
  if (!ids.length) return;
  if (!(await deck.confirmOptimize(ids.length).catch(() => false))) return;
  optimizingAll = true;
  clearTimeout(allSummaryTimer);
  setText(optimizeAllStatus, '');
  const results = [];
  try {
    for (let i = 0; i < ids.length; i++) {
      allProgress = optimizeAllProgress(i, ids.length);
      paintOptimizeAll();
      if (!findAcc(ids[i])?.running) continue; // desligada no meio do caminho
      const r = await optimizeOne(ids[i], { confirmed: true });
      if (r) results.push(r);
    }
  } finally {
    optimizingAll = false;
    paintOptimizeAll();
  }
  setText(optimizeAllStatus, optimizeAllSummary(results));
  allSummaryTimer = setTimeout(() => setText(optimizeAllStatus, ''), RESULT_MS);
}

btnOptimizeAll.addEventListener('click', () => optimizeAll());

/** Nova amostra: só troca textos (barra, cabeçalhos e sidebar); nada é redesenhado. */
function applyMetrics() {
  const appUsage = $('#app-usage');
  const app = isPaused() ? null : metrics?.app ?? null;
  setHidden(appUsage, !app);
  if (app) setText(appUsage, formatUsage(app));
  for (const cell of stage.querySelectorAll('.cell[data-id]')) {
    paintCellMetrics(cell, cell.dataset.id);
    paintOptimize(cell, cell.dataset.id); // a dica "há 3 min" anda com o tempo
  }
  for (const li of groupsBox.querySelectorAll('li.account[data-id]')) {
    const acc = findAcc(li.dataset.id);
    if (acc) paintAccountRam(li, acc);
  }
}

function render() {
  renderToolbar();
  renderSidebar();
  renderStage();
  refreshOpenDialogs();
}

// ---------------------------------------------------------------- envio dos retângulos

let boundsFrame = 0;
function scheduleBounds() {
  cancelAnimationFrame(boundsFrame);
  boundsFrame = requestAnimationFrame(sendBounds);
}

function sendBounds() {
  const bounds = {};
  if (!overlayOpen && !tipOpen) {
    for (const host of stage.querySelectorAll('.view-host')) {
      const r = host.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        bounds[host.dataset.accountId] = { x: r.left, y: r.top, width: r.width, height: r.height };
      }
    }
  }
  act(() => deck.setBounds(bounds));
}

new ResizeObserver(() => renderStage()).observe(stage);

// ---------------------------------------------------------------- diálogos
// As views das contas ficam por cima da UI; escondemos todas enquanto houver diálogo aberto.

const anyDialogOpen = () => document.querySelector('dialog[open]') !== null;

function showDialog(dlg) {
  if (dlg.open) return;
  overlayOpen = true;
  scheduleBounds();
  dlg.showModal();
}

for (const dlg of document.querySelectorAll('dialog')) {
  dlg.addEventListener('close', () => {
    overlayOpen = anyDialogOpen();
    scheduleBounds();
  });
  for (const b of dlg.querySelectorAll('.js-cancel')) b.addEventListener('click', () => dlg.close());
}

// ---------------------------------------------------------------- registro de eventos (1.3.2)

let eventsAccountId = null;
const evTime = (at) => {
  const d = new Date(at);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
/** Tipos que costumam explicar uma desconexão: destacados na lista. */
const EV_WARN = new Set(['caiu', 'desistiu', 'travou', 'falha-carregar', 'conexao-erro', 'reiniciada', 'recarregar', 'dados-limpos']);

async function paintEvents() {
  const box = $('#events-box');
  const status = $('#events-status');
  try {
    let list = await deck.listEvents(eventsAccountId);
    if ($('#events-only-account').checked) list = list.filter((e) => e.id !== null);
    box.replaceChildren(
      ...list.map((e) =>
        el(
          'div',
          { class: `ev-row ev-${e.type}${e.id === null ? ' ev-global' : ''}${EV_WARN.has(e.type) ? ' ev-warn' : ''}` },
          el('time', {}, evTime(e.at)),
          el('b', {}, e.label + (e.id === null ? ' · geral' : '')),
          el('span', {}, `${e.detail}${e.count > 1 ? ` (×${e.count})` : ''}`),
        ),
      ),
    );
    status.textContent = list.length ? `${list.length} eventos (mais recente no topo).` : 'Nenhum evento registrado ainda.';
  } catch (err) {
    showError(status, err);
  }
}

function openEventsDialog(id) {
  eventsAccountId = id;
  const acc = state.config.accounts.find((a) => a.id === id);
  $('#events-title').textContent = `📜 Registro de eventos — ${acc?.name ?? ''}`;
  showDialog($('#dlg-events'));
  paintEvents();
}

$('#btn-events-refresh').addEventListener('click', paintEvents);
$('#events-only-account').addEventListener('change', paintEvents);
$('#btn-events-copy').addEventListener('click', () =>
  deck.copyEvents(eventsAccountId).then(
    () => ($('#events-status').textContent = 'Copiado. Cole numa conversa para analisar.'),
    (err) => showError($('#events-status'), err),
  ),
);
$('#btn-events-folder').addEventListener('click', () => deck.openEventsFolder().catch((err) => showError($('#events-status'), err)));

function showError(box, err) {
  box.textContent = errorText(err);
  box.hidden = false;
}

// ---- conta (nova / editar)
const dlgAccount = $('#dlg-account');
const formAccount = $('#form-account');
const groupSelect = $('#account-group');
let editingId = null; // null = nova conta

$('#color-swatches').append(
  ...ACCOUNT_COLORS.map((c) =>
    el('label', { class: 'swatch', title: COLOR_LABELS[c] },
      el('input', { type: 'radio', name: 'color', value: c, 'aria-label': COLOR_LABELS[c] }),
      el('span', { class: `dot c-${c}`, 'aria-hidden': 'true' }),
    ),
  ),
);

$('#url-options').append(...URL_SUGGESTIONS.map((u) => el('option', { value: u })));
$('#mem-limit-options').append(...MEM_LIMIT_SUGGESTIONS.map((mb) => el('option', { value: String(mb) }, `${mb} MB`)));

const memInput = $('#account-mem');
const memError = $('#mem-error');

/** Valida o limite de RAM enquanto digita; devolve o resultado de `parseMemLimit`. */
function checkMemLimit() {
  const res = parseMemLimit(memInput.value);
  setHidden(memError, res.ok);
  setText(memError, res.ok ? '' : res.error);
  setAttr(memInput, 'aria-invalid', res.ok ? 'false' : 'true');
  return res;
}
memInput.addEventListener('input', checkMemLimit);

let groupOptionsKey = '';
function fillGroupSelect(selected) {
  const key = JSON.stringify(groupsOf().map((g) => [g.id, g.name]));
  if (key === groupOptionsKey && dlgAccount.open) return; // nada mudou: não fecha a lista aberta
  groupOptionsKey = key;
  groupSelect.replaceChildren(
    el('option', { value: '' }, 'Sem grupo'),
    ...groupsOf().map((g) => el('option', { value: g.id }, g.name)),
  );
  groupSelect.value = normalizeGroupId(selected, groupsOf()) ?? '';
}

function setColor(color) {
  for (const r of formAccount.elements.namedItem('color')) r.checked = r.value === color;
}

function openAccountDialog(id = null) {
  if (anyDialogOpen()) return;
  const acc = id ? findAcc(id) : null;
  if (id && !acc) return;
  editingId = acc ? acc.id : null;
  formAccount.reset();
  $('#account-error').hidden = true;
  $('#account-title').textContent = acc ? 'Editar conta' : 'Nova conta';
  $('#account-submit').textContent = acc ? 'Salvar' : 'Adicionar';
  $('#account-hint').hidden = !!acc;
  // rodada 6 (B8): limpar dados também daqui (o main pede a confirmação nativa)
  $('#account-danger').hidden = !acc;
  $('#account-clear-status').hidden = true;
  $('#account-clear').disabled = false;
  formAccount.elements.namedItem('name').value = acc ? acc.name : '';
  formAccount.elements.namedItem('url').value = acc && acc.kind !== 'live' ? acc.url : '';
  // tipo: escolhido só na criação; conta live edita a lista de canais
  for (const r of formAccount.elements.namedItem('kind')) {
    r.checked = r.value === (acc?.kind === 'live' ? 'live' : 'game');
    r.disabled = !!acc;
  }
  // 1.2.0: lives novas ficam na janela "📺 Lives" (por conta de jogo); o tipo antigo só aparece ao editar uma
  $('#account-kind').hidden = acc?.kind !== 'live';
  $('#account-channels').value = acc?.kind === 'live' ? acc.channels.join('\n') : '';
  $('#channels-error').hidden = true;
  syncAccountKind();
  setColor(acc ? acc.color : defaultColor(cfg().accounts.length));
  // Conta nova entra no grupo que está na grade, se houver.
  fillGroupSelect(acc ? acc.groupId : effectiveViewGroup(cfg()));
  // Conta nova começa com o limite padrão do deck.
  memInput.value = memLimitInputValue(acc ? acc.memLimitMB : cfg().defaultMemLimitMB);
  checkMemLimit();
  $('#account-normal').checked = acc?.alwaysNormal === true;
  showDialog(dlgAccount);
  formAccount.elements.namedItem('name').focus();
}

function accountKind() {
  return [...formAccount.elements.namedItem('kind')].find((r) => r.checked)?.value === 'live' ? 'live' : 'game';
}

/** Mostra o endereço (jogo) ou a lista de canais (live). */
function syncAccountKind() {
  const live = accountKind() === 'live';
  $('#account-url-label').hidden = live;
  formAccount.elements.namedItem('url').required = !live;
  $('#account-live').hidden = !live;
  $('#account-normal-label').hidden = live; // conta live já fica fora do congelamento
}
for (const r of formAccount.elements.namedItem('kind')) r.addEventListener('change', syncAccountKind);

/** Canais do diálogo validados; erro aparece no campo. */
function checkChannels() {
  const { channels, invalid } = parseChannels($('#account-channels').value);
  const msg = invalid.length ? `Canal inválido: ${invalid.slice(0, 3).join(', ')}` : channels.length ? '' : 'Informe ao menos um canal.';
  $('#channels-error').textContent = msg;
  $('#channels-error').hidden = !msg;
  return msg ? null : channels;
}

formAccount.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = new FormData(formAccount);
  const live = accountKind() === 'live';
  const channels = live ? checkChannels() : null;
  if (live && !channels) {
    $('#account-channels').focus();
    return;
  }
  const values = {
    name: String(data.get('name') || ''),
    url: String(data.get('url') || ''),
    color: String(data.get('color') || ''),
    groupId: String(data.get('groupId') || '') || null,
  };
  const limit = checkMemLimit();
  if (!limit.ok) {
    memInput.focus();
    return;
  }
  values.memLimitMB = limit.value;
  if (!live) values.alwaysNormal = $('#account-normal').checked;
  try {
    if (editingId) {
      const acc = findAcc(editingId);
      if (!acc) throw new Error('A conta não existe mais.');
      const patch = accountPatch(acc, live ? { ...values, url: '' } : values, groupsOf());
      const channelsChanged = live && channels.join('\n') !== (acc.channels ?? []).join('\n');
      if (patch || channelsChanged) await deck.updateAccount({ ...(patch ?? { id: acc.id }), ...(channelsChanged ? { channels } : {}) });
    } else {
      const acc = live
        ? await deck.addLiveAccount(values.name.trim(), channels, values.groupId)
        : await deck.addAccount(values.name.trim(), values.url.trim(), values.groupId);
      // o grupo já vai na criação; cor e limite de RAM (se diferentes dos padrões) seguem num update
      const patch = acc?.id
        ? accountPatch(acc, { color: values.color, groupId: values.groupId, memLimitMB: values.memLimitMB, alwaysNormal: values.alwaysNormal }, groupsOf())
        : null;
      if (patch) await deck.updateAccount(patch);
    }
    dlgAccount.close();
  } catch (err) {
    showError($('#account-error'), err);
  }
});

$('#account-clear').addEventListener('click', async () => {
  if (!editingId) return;
  const btn = $('#account-clear');
  const status = $('#account-clear-status');
  btn.disabled = true;
  try {
    const res = await deck.clearAccountData(editingId);
    if (res?.cleared) {
      status.textContent = 'Dados apagados. A conta abriu de novo sem login.';
      status.hidden = false;
    }
  } catch (err) {
    showError($('#account-error'), err);
  } finally {
    btn.disabled = false;
  }
});

// ---- grupo (novo / renomear)
const dlgGroup = $('#dlg-group');
const formGroup = $('#form-group');
let renamingGroupId = null;

function openGroupDialog(id = null) {
  if (anyDialogOpen()) return;
  const group = id ? groupsOf().find((g) => g.id === id) : null;
  if (id && !group) return;
  if (!group && groupsOf().length >= MAX_GROUPS) return;
  renamingGroupId = group ? group.id : null;
  formGroup.reset();
  $('#group-error').hidden = true;
  $('#group-title').textContent = group ? 'Renomear grupo' : 'Novo grupo';
  $('#group-submit').textContent = group ? 'Salvar' : 'Criar';
  formGroup.elements.namedItem('name').value = group ? group.name : '';
  showDialog(dlgGroup);
  formGroup.elements.namedItem('name').select();
}

formGroup.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = cleanGroupName(new FormData(formGroup).get('name'));
  try {
    if (!name) throw new Error('Dê um nome ao grupo.');
    if (renamingGroupId) await deck.updateGroup({ id: renamingGroupId, name });
    else await deck.addGroup(name);
    dlgGroup.close();
  } catch (err) {
    showError($('#group-error'), err);
  }
});

// ---- confirmação
const dlgConfirm = $('#dlg-confirm');
let pendingConfirm = null;

function confirmDialog({ title, text, ok, onConfirm }) {
  if (anyDialogOpen()) return;
  pendingConfirm = onConfirm;
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  $('#confirm-ok').textContent = ok;
  showDialog(dlgConfirm);
  dlgConfirm.querySelector('.js-cancel').focus(); // ação destrutiva: o foco começa no Cancelar
}

$('#form-confirm').addEventListener('submit', (e) => {
  e.preventDefault();
  const fn = pendingConfirm;
  pendingConfirm = null;
  dlgConfirm.close();
  if (fn) act(fn);
});
dlgConfirm.addEventListener('close', () => {
  pendingConfirm = null;
});

/** Se o estado mudou com um diálogo aberto (ex.: grupo removido), mantém o diálogo coerente. */
function refreshOpenDialogs() {
  if (dlgAccount.open) {
    if (editingId && !findAcc(editingId)) dlgAccount.close();
    else fillGroupSelect(groupSelect.value || null);
  }
  if (dlgGroup.open && renamingGroupId && !groupsOf().some((g) => g.id === renamingGroupId)) dlgGroup.close();
  if (dlgExt.open) renderExtList();
}

// ---- configurações (fase 2: segundo plano)
const dlgSettings = $('#dlg-settings');
const settingsError = $('#settings-error');

function openSettingsDialog() {
  if (anyDialogOpen()) return;
  settingsError.hidden = true;
  const close = cfg().closeBehavior;
  $('#settings-close').value = ['ask', 'tray', 'quit'].includes(close) ? close : 'ask';
  $('#settings-login').checked = cfg().startWithWindows === true;
  $('#settings-ext-updates').checked = cfg().extensionUpdates?.check !== false;
  $('#settings-app-updates').checked = cfg().appUpdates?.check !== false;
  fillAlertFields();
  fillPhoneFields();
  fillGameModeFields();
  $('#settings-backup-status').hidden = true;
  showDialog(dlgSettings);
  $('#settings-close').focus();
}

function fillAlertFields() {
  $('#settings-alerts').checked = cfg().alerts?.enabled !== false;
  $('#settings-alerts-sound').checked = cfg().alerts?.sound === true;
  $('#settings-alerts-sound').disabled = !$('#settings-alerts').checked;
}
$('#settings-alerts').addEventListener('change', () => {
  $('#settings-alerts-sound').disabled = !$('#settings-alerts').checked;
});

// 1.3.0: 🎮 Modo jogo (liga sozinho; ciclo congelado/rodando)
function fillGameModeFields() {
  const g = sanitizeGameMode(cfg().gameMode);
  $('#settings-game-auto').checked = g.auto;
  $('#settings-game-frozen').value = String(g.frozenSec).replace('.', ',');
  $('#settings-game-run').value = String(g.runSec).replace('.', ',');
}
/** Campos do ciclo validados; erro legível (com vírgula ou ponto). */
function gameModeForm() {
  const num = (input) => Number(String(input.value).trim().replace(',', '.'));
  const frozenSec = num($('#settings-game-frozen'));
  const runSec = num($('#settings-game-run'));
  if (!isFrozenSec(frozenSec)) throw new Error(`Modo jogo: congelado deve ficar entre ${FROZEN_SEC_MIN} e ${FROZEN_SEC_MAX} s.`);
  if (!isRunSec(runSec)) throw new Error(`Modo jogo: rodando deve ficar entre ${String(RUN_SEC_MIN).replace('.', ',')} e ${RUN_SEC_MAX} s.`);
  return { auto: $('#settings-game-auto').checked, frozenSec, runSec };
}

// rodada 9: avisos no celular (ntfy)
const phoneEventBoxes = () => [...document.querySelectorAll('[data-phone-event]')];
function phoneStatus(text) {
  setText($('#phone-status'), text);
}
function fillPhoneFields() {
  const p = cfg().phone ?? {};
  $('#phone-enabled').checked = p.enabled === true;
  $('#phone-topic').value = typeof p.topic === 'string' ? p.topic : '';
  $('#phone-server').value = typeof p.server === 'string' ? p.server : 'https://ntfy.sh';
  $('#phone-hide-names').checked = p.hideNames === true;
  for (const b of phoneEventBoxes()) b.checked = p.events?.[b.dataset.phoneEvent] !== false;
  phoneStatus('');
}
function phoneForm() {
  return {
    enabled: $('#phone-enabled').checked,
    server: $('#phone-server').value.trim() || 'https://ntfy.sh',
    topic: $('#phone-topic').value.trim(),
    hideNames: $('#phone-hide-names').checked,
    events: Object.fromEntries(phoneEventBoxes().map((b) => [b.dataset.phoneEvent, b.checked])),
  };
}
$('#phone-new-topic').addEventListener('click', async () => {
  try {
    $('#phone-topic').value = await deck.newNtfyTopic();
    phoneStatus('Tópico novo gerado. Copie e assine no app ntfy; depois Enviar teste e Salvar.');
  } catch (err) {
    phoneStatus(err.message);
  }
});
$('#phone-copy-topic').addEventListener('click', async () => {
  try {
    await deck.copyNtfyTopic($('#phone-topic').value.trim());
    phoneStatus('Tópico copiado. No app ntfy: + → cole o tópico → Assinar.');
  } catch (err) {
    phoneStatus(err.message);
  }
});
$('#phone-test').addEventListener('click', async () => {
  const f = phoneForm();
  phoneStatus('Enviando…');
  try {
    await deck.testNtfy(f.server, f.topic);
    phoneStatus('Teste enviado! Se não chegou, confira o tópico no app ntfy.');
  } catch (err) {
    phoneStatus(`Não deu: ${err.message}`);
  }
});

$('#form-settings').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await deck.updateSettings({
      closeBehavior: $('#settings-close').value,
      startWithWindows: $('#settings-login').checked,
      alerts: { enabled: $('#settings-alerts').checked, sound: $('#settings-alerts-sound').checked },
      extensionUpdates: { check: $('#settings-ext-updates').checked },
      appUpdates: { check: $('#settings-app-updates').checked },
      phone: phoneForm(),
      gameMode: gameModeForm(),
    });
    dlgSettings.close();
  } catch (err) {
    showError(settingsError, err);
  }
});

// rodada 6: backup (o main abre os diálogos de arquivo e pede a confirmação da importação)
function backupStatus(text) {
  const box = $('#settings-backup-status');
  box.textContent = text;
  box.hidden = !text;
}

async function runBackup(btn, fn) {
  settingsError.hidden = true;
  backupStatus('');
  for (const b of [$('#settings-export'), $('#settings-import')]) b.disabled = true;
  try {
    await fn();
  } catch (err) {
    showError(settingsError, err);
  } finally {
    for (const b of [$('#settings-export'), $('#settings-import')]) b.disabled = false;
    btn.focus();
  }
}

$('#settings-export').addEventListener('click', (e) =>
  runBackup(e.currentTarget, async () => {
    const res = await deck.exportSettings();
    if (res?.saved) backupStatus(`Backup salvo (${res.accounts} ${res.accounts === 1 ? 'conta' : 'contas'}, sem logins).`);
  }),
);

$('#settings-import').addEventListener('click', (e) =>
  runBackup(e.currentTarget, async () => {
    const res = await deck.importSettings();
    if (!res?.imported) return;
    // o backup troca layout/som/padrões/alertas: os campos do diálogo acompanham
    const close = cfg().closeBehavior;
    $('#settings-close').value = ['ask', 'tray', 'quit'].includes(close) ? close : 'ask';
    fillAlertFields();
    const missing = res.missing?.length ? ` Extensões a instalar de novo: ${res.missing.join(', ')}.` : '';
    backupStatus(`Importado: ${res.accounts} ${res.accounts === 1 ? 'conta' : 'contas'} e ${res.groups} ${res.groups === 1 ? 'grupo' : 'grupos'}. Entre no jogo de novo em cada conta importada.${missing}`);
  }),
);

// ---- extensões (fase 3)
const dlgExt = $('#dlg-ext');
const extError = $('#ext-error');
const extBusy = $('#ext-busy');
const extNotice = $('#ext-notice');
const extList = $('#ext-list');
const review = $('#ext-review');
let pendingExt = null; // { token, report }
let extListKey = '';
let removingExt = null; // id da extensão com a remoção aguardando o 2º clique
let dangerArmed = false; // risco alto: o 1º clique em Instalar só arma; o 2º confirma
let updateArmed = null; // id da extensão com a atualização perigosa armada (2º clique confirma)

function setExtBusy(text) {
  setText(extBusy, text);
  for (const b of [$('#ext-analyze'), $('#ext-file'), $('#ext-folder'), $('#ext-install')]) b.disabled = !!text;
}

function extFail(err) {
  showError(extError, err);
}

function openExtDialog() {
  if (anyDialogOpen()) return;
  extError.hidden = true;
  setText(extNotice, '');
  closeReview();
  extListKey = '';
  renderExtList();
  showDialog(dlgExt);
  $('#ext-input').focus();
}

function closeReview() {
  if (pendingExt) act(() => deck.discardExtension(pendingExt.token));
  pendingExt = null;
  dangerArmed = false;
  review.hidden = true;
}

dlgExt.addEventListener('close', () => closeReview());

async function analyze(source, input) {
  extError.hidden = true;
  closeReview();
  setExtBusy(source === 'store' ? 'Baixando da Chrome Web Store e verificando a assinatura…' : 'Verificando…');
  try {
    const res = await deck.analyzeExtension(source, input);
    if (res) showReview(res);
  } catch (err) {
    extFail(err);
  } finally {
    setExtBusy('');
  }
}

$('#form-ext-store').addEventListener('submit', (e) => {
  e.preventDefault();
  analyze('store', $('#ext-input').value);
});
$('#ext-file').addEventListener('click', () => analyze('file'));
$('#ext-folder').addEventListener('click', () => analyze('folder'));
$('#ext-review-cancel').addEventListener('click', () => closeReview());

$('#ext-check-now').addEventListener('click', async (e) => {
  e.target.disabled = true;
  setText(extNotice, 'Verificando atualizações…');
  try {
    const res = await deck.checkExtensionUpdates();
    setText(extNotice, res?.error ? `Não deu para consultar a loja: ${res.error}` : res?.pending ? `${res.pending} atualização(ões) esperando revisão.` : 'Tudo em dia.');
  } catch (err) {
    setText(extNotice, `Não deu: ${errorText(err)}`);
  } finally {
    e.target.disabled = false;
  }
});

function renderCheckStatus() {
  const u = state.extensionUpdates;
  const text = !u?.hasStore ? '' : u.checking ? 'consultando a loja…' : u.lastCheck ? `loja verificada às ${hhmm(u.lastCheck)}${u.error ? ` (falhou: ${u.error})` : ''}` : '';
  setText($('#ext-check-status'), text);
}

/** Aviso de atualização no cartão: o que a versão nova pede a mais e o botão "Atualizar" (1 clique). */
function updateBox(ext, update) {
  const sum = updateSummary(update);
  if (!sum) return null;
  const box = el('div', { class: 'ext-update ext-danger', 'data-ext-update': ext.id },
    el('strong', {}, sum.title),
    el('ul', { class: 'warnings' }, ...tags(sum.lines)),
  );
  if (sum.error) {
    box.append(el('p', { class: 'error' }, `Não deu para analisar: ${sum.error}`));
    return box;
  }
  const ok = sum.needsConfirm ? el('input', { type: 'checkbox', 'data-key': `ext:${ext.id}:update-ok` }) : null;
  if (ok) box.append(el('label', { class: 'check' }, ok, 'Entendo os riscos e quero atualizar mesmo assim'));
  const armed = updateArmed === ext.id;
  box.append(el('button', {
    type: 'button',
    class: armed ? 'primary danger' : 'primary',
    'data-key': `ext:${ext.id}:apply`,
    onclick: (e) => {
      if (sum.needsConfirm) {
        if (!ok.checked) {
          setText(extNotice, 'Marque "Entendo os riscos" para continuar.');
          return;
        }
        if (updateArmed !== ext.id) {
          updateArmed = ext.id;
          setText(e.target, 'Confirmar: atualizar mesmo com acesso perigoso');
          e.target.classList.add('danger');
          return;
        }
      }
      const confirm = sum.needsConfirm && updateArmed === ext.id;
      updateArmed = null;
      e.target.disabled = true;
      setText(extNotice, `Atualizando ${ext.name}…`);
      deck.applyExtensionUpdate(ext.id, confirm)
        .then((res) => setText(extNotice, `${ext.name} atualizada. ${res?.reloaded?.length ? reloadNotice(res.reloaded, cfg().accounts) : ''}`))
        .catch((err) => setText(extNotice, `Não deu: ${errorText(err)}`))
        .finally(() => renderExtList(true));
    },
  }, armed ? 'Confirmar: atualizar mesmo com acesso perigoso' : 'Atualizar'));
  return box;
}

/** Pasta de origem: "Atualizar automaticamente desta pasta" + último aviso. */
function folderRow(ext, i) {
  if (!i.sourcePath) return null;
  const note = folderNoteText(i.folderNote);
  return el('div', { class: 'ext-folder' },
    el('label', { class: 'check', title: i.sourcePath },
      el('input', {
        type: 'checkbox',
        'data-key': `ext:${ext.id}:auto`,
        checked: i.autoUpdate,
        onchange: (e) => act(() => deck.updateExtension({ id: ext.id, autoUpdate: e.target.checked })),
      }),
      'Atualizar automaticamente desta pasta',
    ),
    el('small', { class: 'hint' }, ` ${i.sourcePath}`),
    note ? el('p', { class: note.error ? 'error' : 'hint', 'data-ext-note': ext.id }, note.text) : null,
  );
}

function tags(list) {
  return list.map((t) => el('li', {}, t));
}

/** Lista de hosts com caixa de marcar (bloqueados) + campo para acrescentar outro. */
function blockEditor(choices, onChange) {
  const box = el('div', { class: 'block-list' });
  const rows = el('div', { class: 'block-list' });
  const draw = () => {
    rows.replaceChildren(
      ...(choices.length
        ? choices.map((c) =>
          el('label', { class: 'check' },
            el('input', {
              type: 'checkbox',
              'data-host': c.host,
              checked: c.checked,
              onchange: (e) => {
                c.checked = e.target.checked;
                onChange?.(choices);
              },
            }),
            c.host,
            c.suggested ? el('small', {}, ' (sugerido)') : null,
          ))
        : [el('small', {}, 'Nenhum site de terceiros encontrado no código.')]),
    );
  };
  draw();
  const input = el('input', { placeholder: 'outro site (ex.: api.exemplo.com)', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Site para bloquear' });
  const add = el('button', {
    type: 'button',
    onclick: () => {
      const host = parseHostInput(input.value);
      if (!host) {
        input.setAttribute('aria-invalid', 'true');
        return;
      }
      input.removeAttribute('aria-invalid');
      const found = choices.find((c) => c.host === host);
      if (found) found.checked = true;
      else choices.push({ host, checked: true, suggested: false });
      input.value = '';
      draw();
      onChange?.(choices);
    },
  }, 'Bloquear');
  box.append(rows, el('div', { class: 'block-add' }, input, add));
  return box;
}

const checkedHosts = (choices) => choices.filter((c) => c.checked).map((c) => c.host);

function showReview({ token, report }) {
  pendingExt = { token, report, choices: blockChoices({ suggested: report.suggestedBlock ?? [], offered: report.offeredBlock ?? [], current: report.currentBlocked }) };
  dangerArmed = false;
  const lines = reportLines(report);
  setText($('#ext-review-name'), `${report.name} ${report.version}`);
  const meta = [
    `Origem: ${sourceLabel(report.source)}`,
    report.storeSigned ? 'assinatura da loja conferida' : 'sem assinatura da loja',
    `ID ${report.id}`,
  ];
  if (report.installedVersion) meta.push(`instalada hoje: ${report.installedVersion}`);
  if (report.compat) meta.push('modo de compatibilidade (service worker)');
  setText($('#ext-review-meta'), meta.join(' · '));
  setText($('#ext-review-desc'), report.description || '');
  $('#ext-review-perms').replaceChildren(...tags(lines.permissions));
  $('#ext-review-hosts').replaceChildren(...tags(lines.hosts));
  const warns = [...lines.warnings];
  if (report.compat) warns.push('Modo de compatibilidade: o IdleStack acrescenta respostas vazias para chrome.windows/chrome.action quando faltarem, sem alterar os arquivos do autor.');
  if (report.page) warns.push(`Página da extensão: ${report.page} (abre num botão na célula da conta).`);
  else if (report.hasAction) warns.push('O botão da extensão não tem página que o IdleStack saiba abrir; escolha uma depois de instalar, se houver.');
  $('#ext-review-warnings').replaceChildren(...tags(warns));
  const danger = $('#ext-review-danger');
  danger.hidden = lines.danger.length === 0;
  $('#ext-review-danger-list').replaceChildren(...tags(lines.danger));
  $('#ext-danger-ok').checked = false;
  $('#ext-review-block').replaceChildren(blockEditor(pendingExt.choices));
  // rodada 8: atualização automática por pasta começa desligada; só aparece para pasta ainda sem a opção
  const installed = cfg().extensions.find((e) => e.id === report.id);
  setHidden($('#ext-auto-update-box'), report.source !== 'folder' || Boolean(installed?.sourcePath));
  $('#ext-auto-update').checked = false;
  setText($('#ext-install'), report.installedVersion ? 'Atualizar' : 'Instalar');
  review.hidden = false;
  review.scrollIntoView({ block: 'nearest' });
}

$('#ext-install').addEventListener('click', async () => {
  if (!pendingExt) return;
  const danger = (pendingExt.report.danger ?? []).length > 0;
  if (danger) {
    if (!$('#ext-danger-ok').checked) {
      extFail('Marque "Entendo os riscos" para continuar.');
      return;
    }
    if (!dangerArmed) {
      // 2ª confirmação explícita
      dangerArmed = true;
      setText($('#ext-install'), 'Confirmar: instalar mesmo com acesso perigoso');
      $('#ext-install').classList.add('danger');
      return;
    }
  }
  extError.hidden = true;
  const { token } = pendingExt;
  const hosts = checkedHosts(pendingExt.choices);
  setExtBusy('Instalando…');
  try {
    const auto = !$('#ext-auto-update-box').hidden && $('#ext-auto-update').checked;
    const res = await deck.installExtension(token, danger && dangerArmed, hosts, auto);
    pendingExt = null; // o token já foi usado
    review.hidden = true;
    setText(extNotice, res?.reloaded?.length ? `Atualizada. ${reloadNotice(res.reloaded, cfg().accounts)}` : 'Instalada. Ligue-a nas contas onde quiser usar.');
    $('#ext-input').value = '';
  } catch (err) {
    extFail(err);
  } finally {
    $('#ext-install').classList.remove('danger');
    dangerArmed = false;
    setExtBusy('');
  }
});

function extCard(ext, info) {
  const i = info ?? {};
  const badges = [
    el('span', { class: 'badge' }, `v${ext.version}`),
    el('span', { class: 'badge' }, sourceLabel(i.source)),
    i.mainWorld ? el('span', { class: 'badge warn', title: 'Roda junto com o código do jogo' }, 'world MAIN') : null,
    i.compat ? el('span', { class: 'badge', title: 'O IdleStack preenche APIs que o Electron não tem (chrome.windows/chrome.action) sem alterar os arquivos do autor' }, 'modo de compatibilidade') : null,
    (i.danger ?? []).length ? el('span', { class: 'badge bad' }, 'acesso perigoso') : null,
  ];
  const accountsBox = el('div', { class: 'ext-accounts', role: 'group', 'aria-label': `Contas onde ${ext.name} está ligada` },
    ...(cfg().accounts.length
      ? cfg().accounts.map((acc) =>
        el('label', { class: 'check' },
          el('input', {
            type: 'checkbox',
            'data-key': `ext:${ext.id}:${acc.id}`,
            'data-account-id': acc.id,
            checked: ext.enabledAccounts.includes(acc.id),
            onchange: (e) => {
              const on = e.target.checked;
              e.target.disabled = true;
              setText(extNotice, on ? `Ligando em "${acc.name}"…` : `Desligando em "${acc.name}"…`);
              deck.setExtensionEnabled(ext.id, acc.id, on)
                .then((res) => setText(extNotice, `${ext.name} ${on ? 'ligada' : 'desligada'} em "${acc.name}". ${reloadNotice(res?.reloaded, cfg().accounts)}`))
                .catch((err) => {
                  e.target.checked = !on;
                  setText(extNotice, `Não deu: ${errorText(err)}`);
                })
                .finally(() => {
                  e.target.disabled = false;
                });
            },
          }),
          acc.name,
        ))
      : [el('small', { class: 'hint' }, 'Nenhuma conta ainda.')]),
  );

  const pageRow = el('div', { class: 'ext-row' });
  if ((i.pages ?? []).length > 1 || ((i.pages ?? []).length && !i.page)) {
    const sel = el('select', {
      class: 'select',
      'data-key': `ext:${ext.id}:page`,
      'aria-label': 'Página aberta pelo botão da extensão',
      onchange: (e) => act(() => deck.updateExtension({ id: ext.id, page: e.target.value || null })),
    },
    el('option', { value: '' }, '(nenhuma)'),
    ...i.pages.map((p) => el('option', { value: p }, p)));
    sel.value = i.page ?? '';
    pageRow.append(el('small', { class: 'hint' }, 'Página do botão:'), sel);
  } else if (i.page) {
    pageRow.append(el('small', { class: 'hint' }, `Página do botão: ${i.page}`));
  }
  pageRow.append(el('span', { class: 'spacer' }));
  if (removingExt === ext.id) {
    pageRow.append(
      el('small', { class: 'hint' }, 'Remove de todas as contas e apaga os arquivos (o que ela guardou em cada conta continua lá).'),
      el('button', { type: 'button', 'data-key': `ext:${ext.id}:keep`, onclick: () => { removingExt = null; renderExtList(true); } }, 'Cancelar'),
      el('button', {
        type: 'button',
        class: 'danger',
        'data-key': `ext:${ext.id}:remove-ok`,
        onclick: () => {
          removingExt = null;
          deck.removeExtension(ext.id)
            .then((res) => setText(extNotice, `${ext.name} removida. ${res?.reloaded?.length ? reloadNotice(res.reloaded, cfg().accounts) : ''}`))
            .catch((err) => setText(extNotice, `Não deu: ${errorText(err)}`));
        },
      }, 'Remover de vez'),
    );
  } else {
    pageRow.append(el('button', { type: 'button', 'data-key': `ext:${ext.id}:remove`, onclick: () => { removingExt = ext.id; renderExtList(true); } }, 'Remover…'));
  }

  const choices = blockChoices({ suggested: [], offered: i.offeredBlock ?? [], current: ext.blockedHosts });
  const more = el('details', { class: 'ext-more', 'data-key': `ext:${ext.id}:more` },
    el('summary', {}, `Permissões, sites e conexões bloqueadas (${ext.blockedHosts.length})`),
    el('div', { class: 'ext-cols' },
      el('div', {}, el('h4', {}, 'Permissões'), el('ul', { class: 'tags' }, ...tags(reportLines(i).permissions))),
      el('div', {}, el('h4', {}, 'Sites que alcança'), el('ul', { class: 'tags' }, ...tags(reportLines(i).hosts))),
    ),
    (i.warnings ?? []).length ? el('ul', { class: 'warnings' }, ...tags(i.warnings)) : null,
    el('h4', {}, 'Conexões bloqueadas nas contas onde está ligada'),
    blockEditor(choices, (list) => act(() => deck.updateExtension({ id: ext.id, blockedHosts: checkedHosts(list) }))),
  );
  if (openDetails.has(ext.id)) more.open = true;
  more.addEventListener('toggle', () => (more.open ? openDetails.add(ext.id) : openDetails.delete(ext.id)));

  return el('article', { class: 'ext-card', 'data-ext-id': ext.id },
    el('div', { class: 'ext-card-head' }, el('strong', {}, ext.name), ...badges),
    i.error ? el('p', { class: 'error' }, i.error) : null,
    updateBox(ext, i.update),
    folderRow(ext, i),
    accountsBox,
    pageRow,
    more,
  );
}

const openDetails = new Set();

function renderExtList(force = false) {
  const exts = cfg().extensions ?? [];
  renderCheckStatus();
  const key = JSON.stringify([exts, cfg().accounts.map((a) => [a.id, a.name]), state.extensions ?? {}, removingExt, updateArmed]);
  if (!force && key === extListKey) return;
  extListKey = key;
  const focusKey = extList.contains(document.activeElement) ? document.activeElement.dataset?.key : undefined;
  extList.replaceChildren(
    ...(exts.length ? exts.map((e) => extCard(e, state.extensions?.[e.id])) : [el('p', { class: 'empty' }, 'Nenhuma extensão instalada.')]),
  );
  if (focusKey) extList.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus();
}

// ---------------------------------------------------------------- ligações

$('#btn-add').addEventListener('click', () => openAccountDialog());
$('#btn-add-group').addEventListener('click', () => openGroupDialog());
$('#btn-extensions').addEventListener('click', () => openExtDialog());
$('#btn-lives').addEventListener('click', () => deck.openLives().catch(() => {}));
$('#btn-settings').addEventListener('click', () => openSettingsDialog());
$('#btn-coffee').addEventListener('click', () => {
  $('#pix-status').textContent = '';
  $('#dlg-coffee').showModal();
});
$('#btn-copy-pix').addEventListener('click', async () => {
  try {
    await window.deck.copyPix();
    $('#pix-status').textContent = 'Chave copiada! Cole no app do seu banco, em Pix → Pagar com chave. Valeu demais!';
  } catch {
    $('#pix-status').textContent = 'Não consegui copiar; selecione a chave acima e copie à mão.';
  }
});
$('#btn-feedback').addEventListener('click', () => window.deck.openFeedback().catch(() => {}));
$('#btn-update').addEventListener('click', () => window.deck.openRelease().catch(() => {}));
$('#btn-update-now').addEventListener('click', () => window.deck.installUpdate().catch(() => {}));
$('#btn-check-update').addEventListener('click', async () => {
  const btn = $('#btn-check-update');
  const out = $('#check-update-status');
  btn.disabled = true;
  setText(out, 'Consultando o GitHub…');
  try {
    const r = await window.deck.checkUpdate();
    if (r.available) {
      updateDismissed = null; // mostra o aviso do topo de novo
      paintUpdate();
      setText(out, `Versão ${r.available} disponível! Use "Atualizar agora" no aviso do topo.`);
    } else setText(out, `Você já tem a versão mais nova (${r.current}).`);
  } catch (err) {
    setText(out, `Não deu para verificar: ${errorText(err)}.`);
  } finally {
    btn.disabled = false;
  }
});
$('#btn-update-later').addEventListener('click', () => {
  updateDismissed = state.appUpdate?.available ?? null;
  paintUpdate();
});
$('#btn-copy-pix-code').addEventListener('click', async () => {
  try {
    await window.deck.copyPixCode();
    $('#pix-status').textContent = 'Código copiado! No app do banco: Pix → Pix copia e cola → cole e escolha o valor. Valeu demais!';
  } catch {
    $('#pix-status').textContent = 'Não consegui copiar o código; use a chave ou o QR.';
  }
});
$('#btn-view-all').addEventListener('click', () => act(() => deck.setViewGroup(null)));

for (const b of document.querySelectorAll('[data-layout]')) {
  b.addEventListener('click', () => act(() => deck.setLayout(b.dataset.layout)));
}

deck.onCommand?.((cmd) => {
  if (!cmd || typeof cmd !== 'object') return;
  if (cmd.type === 'open-add') openAccountDialog();
  else if (cmd.type === 'edit-account' && typeof cmd.id === 'string') openAccountDialog(cmd.id);
});

// Ausente até o main da rodada 3 existir: a UI segue sem números.
deck.onMetrics?.((m) => {
  metrics = normalizeMetrics(m);
  applyMetrics();
});

deck.onState((s) => {
  state = s;
  render();
});

deck.getState().then((s) => {
  state = s;
  render();
});
