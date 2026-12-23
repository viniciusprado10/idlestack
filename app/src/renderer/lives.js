// Janela "Lives" (1.2.0): lista de lives da Twitch e da Kick de uma conta de jogo, a live selecionada na área
// principal e os ajustes. Tudo passa pela ponte window.lives (preload/lives.cjs); URLs, estado e pontos vêm do main.
import {
  MAX_OPEN_MAX,
  PLATFORM_LABEL,
  formatPoints,
  itemsOf,
  liveCounts,
  liveKey,
  liveStateInfo,
  parseLiveInput,
} from '../shared/lives.js';

const api = window.lives;
let state = null;
let accountId = null;
let platform = 'twitch';
const selectedByAccount = new Map(); // conta → liveKey selecionada
let dragKey = null;
let metricsText = '';

const $ = (sel) => document.querySelector(sel);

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

function setText(node, text) {
  if (node && node.textContent !== text) node.textContent = text;
}

function errorText(err) {
  return String(err?.message ?? err).replace(/^.*Error: /, '');
}

async function act(fn, box = $('#lv-add-error')) {
  try {
    setText(box, '');
    return await fn();
  } catch (err) {
    setText(box, errorText(err));
    return null;
  }
}

const account = () => state?.accounts.find((a) => a.id === accountId) ?? null;
const runtimeOf = (accId) => state?.runtime?.accounts?.[accId] ?? { items: {}, login: {} };
const selectedKey = () => selectedByAccount.get(accountId) ?? null;
const selectedItem = () => account()?.lives.items.find((it) => liveKey(it.platform, it.channel) === selectedKey()) ?? null;
const mb = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1).replace('.', ',')} GB` : `${Math.round(n)} MB`);

// ---------------------------------------------------------------- área principal (view da live por cima)

let boundsTimer = null;
function scheduleBounds() {
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(sendBounds, 30);
}

function sendBounds() {
  const r = $('#lv-stage').getBoundingClientRect();
  // diálogo aberto: a live sai de cima (a view ficaria por cima do HTML)
  const hidden = document.querySelector('dialog[open]') !== null || r.width < 10 || r.height < 10;
  api.setBounds(hidden ? null : { x: r.left, y: r.top, width: r.width, height: r.height }).catch(() => {});
}

new ResizeObserver(scheduleBounds).observe($('#lv-stage'));
window.addEventListener('resize', scheduleBounds);

function select(key) {
  if (accountId) selectedByAccount.set(accountId, key);
  const it = selectedItem();
  api.select(it ? accountId : null, it?.platform, it?.channel).catch(() => {});
  scheduleBounds();
  render();
}

// ---------------------------------------------------------------- desenho

function render() {
  if (!state) return;
  const accounts = state.accounts;
  if (!accounts.some((a) => a.id === accountId)) {
    accountId = accounts.find((a) => a.lives.items.length)?.id ?? accounts[0]?.id ?? null;
    const it = selectedItem();
    api.select(it ? accountId : null, it?.platform, it?.channel).catch(() => {});
  }
  renderAccountSelect();
  renderSide();
  renderMain();
}

function renderAccountSelect() {
  const sel = $('#lv-account');
  const wanted = state.accounts.map((a) => `${a.id}:${a.name}`).join('|');
  if (sel.dataset.key !== wanted) {
    sel.replaceChildren(...state.accounts.map((a) => el('option', { value: a.id }, a.name)));
    sel.dataset.key = wanted;
  }
  if (accountId) sel.value = accountId;
  sel.disabled = !state.accounts.length;
}

function renderSide() {
  const acc = account();
  const rt = runtimeOf(accountId);
  const counts = liveCounts(acc?.lives);
  for (const b of document.querySelectorAll('[data-platform]')) {
    const on = b.dataset.platform === platform;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  }
  for (const c of document.querySelectorAll('[data-count]')) setText(c, String(counts[c.dataset.count] ?? 0));
  const total = acc?.lives.items.length ?? 0;
  const open = Object.values(rt.items).filter((x) => x.open).length;
  setText($('#lv-count'), `Lives ${open}/${total}`);
  const ordered = acc?.lives.ordered !== false;
  $('#lv-ordered').checked = ordered;
  $('#lv-ordered').disabled = !acc;
  const limit = acc?.lives.max ?? state.settings.maxOpen;
  setText(
    $('#lv-ordered-hint'),
    ordered ? `Só as ${limit} primeiras ao vivo ficam abertas; as de baixo são reserva.` : `Todas abrem, até o limite de ${limit}.`,
  );
  const items = itemsOf(acc?.lives, platform);
  const list = $('#lv-list');
  if (dragKey) return; // não redesenha no meio do arraste
  let cut = false;
  list.replaceChildren(
    ...items.map((it, index) => {
      const k = liveKey(it.platform, it.channel);
      const r = rt.items[k] ?? { state: it.enabled ? 'reserva' : 'desligada' };
      const info = liveStateInfo(r.state, { recheckMin: state.settings.recheckMin, offline: r.offline });
      const extra = [info.label, r.ramMB ? mb(r.ramMB) : null, Number.isFinite(r.points) ? `${formatPoints(r.points)} pts` : null].filter(Boolean).join(' · ');
      const reserveCut = ordered && !cut && r.state === 'reserva';
      if (reserveCut) cut = true;
      const li = el(
        'li',
        {
          class: `lv-item lv-st-${r.state}${k === selectedKey() ? ' selected' : ''}${reserveCut ? ' reserve-cut' : ''}`,
          'data-key': k,
          draggable: 'true',
          title: info.detail,
          onclick: () => select(k),
        },
        el('span', { class: 'lv-grip', 'aria-hidden': 'true' }, '⋮⋮'),
        el('span', { class: 'lv-dot', 'aria-hidden': 'true' }),
        el('span', { class: 'lv-name' }, el('span', { class: 'label' }, it.channel), el('small', { class: 'lv-sub' }, extra)),
        el(
          'button',
          {
            type: 'button',
            class: `icon power${it.enabled ? ' on' : ''}`,
            title: it.enabled ? 'Desligar esta live' : 'Ligar esta live',
            'aria-label': it.enabled ? `Desligar ${it.channel}` : `Ligar ${it.channel}`,
            'aria-pressed': it.enabled ? 'true' : 'false',
            onclick: (e) => {
              e.stopPropagation();
              act(() => api.setEnabled(accountId, it.platform, it.channel, !it.enabled));
            },
          },
          '⏻',
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'icon remove',
            title: 'Remover da lista',
            'aria-label': `Remover ${it.channel}`,
            onclick: (e) => {
              e.stopPropagation();
              if (selectedKey() === k) select(null);
              act(() => api.remove(accountId, it.platform, it.channel));
            },
          },
          '✕',
        ),
      );
      wireDrag(li, it, index);
      return li;
    }),
  );
  setText(
    $('#lv-empty'),
    !acc
      ? 'Crie uma conta de jogo na janela principal para adicionar lives.'
      : items.length
        ? ''
        : `Nenhuma live da ${PLATFORM_LABEL[platform]} nesta conta. Use "+ Abrir outra live" lá embaixo.`,
  );
  $('#lv-all-on').disabled = !items.length;
  $('#lv-all-off').disabled = !items.length;
  // contas do tipo antigo "Live (Kick)": trazer os canais para esta conta (a antiga continua como está)
  const legacy = state.legacy ?? [];
  $('#lv-legacy').hidden = !legacy.length || !acc;
  $('#lv-legacy-list').replaceChildren(
    ...legacy.map((l) =>
      el(
        'button',
        { type: 'button', 'data-legacy': l.id, onclick: () => act(() => api.importLegacy(accountId, l.id)) },
        `Trazer ${l.channels.length === 1 ? "o canal" : `os ${l.channels.length} canais`} de "${l.name}" para a Kick desta conta`,
      ),
    ),
  );
  // ajustes
  const maxSel = $('#lv-acc-max');
  if (!maxSel.options.length) {
    maxSel.append(el('option', { value: '' }, 'Só o limite total'), ...Array.from({ length: MAX_OPEN_MAX }, (_, i) => el('option', { value: String(i + 1) }, `${i + 1}`)));
  }
  maxSel.value = acc?.lives.max == null ? '' : String(acc.lives.max);
  maxSel.disabled = !acc;
  if (document.activeElement !== $('#lv-max-open')) $('#lv-max-open').value = String(state.settings.maxOpen);
  if (document.activeElement !== $('#lv-recheck')) $('#lv-recheck').value = String(state.settings.recheckMin);
}

function renderMain() {
  const acc = account();
  const it = selectedItem();
  const rt = runtimeOf(accountId);
  const r = it ? (rt.items[liveKey(it.platform, it.channel)] ?? null) : null;
  const info = liveStateInfo(r?.state, { recheckMin: state.settings.recheckMin, offline: r?.offline });
  for (const b of ['#lv-reload', '#lv-mute', '#lv-browser']) $(b).disabled = !it;
  $('#lv-reload').disabled = !r?.open;
  setText($('#lv-mute'), it && !it.muted ? '🔊' : '🔇');
  $('#lv-mute').setAttribute('aria-pressed', it && !it.muted ? 'true' : 'false');
  $('#lv-mute').title = it?.muted === false ? 'Silenciar esta live' : 'Ligar o som desta live';
  setText($('#lv-url'), r?.url ? r.url.replace(/^https?:\/\//, '') : '');
  setText($('#lv-state'), it ? info.detail : '');
  $('#lv-state').className = `lv-state lv-st-${r?.state ?? 'none'}`;
  setText($('#lv-points'), Number.isFinite(r?.points) ? `◆ ${formatPoints(r.points)} pontos` : '');
  const p = it?.platform ?? platform;
  const logged = rt.login?.[p];
  const login = $('#lv-login');
  setText(login, logged === true ? `✓ Conectado na ${PLATFORM_LABEL[p]}` : `Entrar na ${PLATFORM_LABEL[p]}`);
  login.classList.toggle('logged', logged === true);
  login.title =
    logged === true
      ? `Esta conta está logada na ${PLATFORM_LABEL[p]} (visto na página). Clique para abrir a página de login de novo.`
      : `Abre a página de login da ${PLATFORM_LABEL[p]} nesta conta (o login fica só nela)${logged === null ? '. Ainda não deu para ver se já está logada.' : '.'}`;
  login.disabled = !acc || state.paused;
  let placeholder = '';
  if (!acc) placeholder = 'Nenhuma conta de jogo ainda.';
  else if (state.paused) placeholder = 'Pausado: "Pausar tudo" fechou as lives. Retome na janela principal.';
  else if (!it) placeholder = 'Escolha uma live na lista (ou adicione uma) para ver aqui.';
  else if (!r?.open) placeholder = `${it.channel}: ${info.detail}`;
  setText($('#lv-placeholder'), placeholder);
  const totals = state.runtime?.totals;
  metricsText = state.runtime?.open ? `${state.runtime.open} aberta${state.runtime.open > 1 ? 's' : ''} · ${mb(totals?.ramMB ?? 0)} · CPU ${String(totals?.cpu ?? 0).replace('.', ',')}%` : 'Nenhuma live aberta';
  setText($('#lv-usage'), metricsText);
  $('#lv-copy').disabled = !acc || !acc.lives.items.length || state.accounts.length < 2;
}

// ---------------------------------------------------------------- arrastar para ordenar

function wireDrag(li, it, index) {
  li.addEventListener('dragstart', (e) => {
    dragKey = liveKey(it.platform, it.channel);
    li.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragKey);
  });
  li.addEventListener('dragend', () => {
    dragKey = null;
    render();
  });
  li.addEventListener('dragover', (e) => {
    if (!dragKey) return;
    e.preventDefault();
    const after = e.offsetY > li.clientHeight / 2;
    li.classList.toggle('drop-before', !after);
    li.classList.toggle('drop-after', after);
  });
  li.addEventListener('dragleave', () => li.classList.remove('drop-before', 'drop-after'));
  li.addEventListener('drop', (e) => {
    e.preventDefault();
    const after = li.classList.contains('drop-after');
    li.classList.remove('drop-before', 'drop-after');
    const items = itemsOf(account()?.lives, platform);
    const from = items.findIndex((x) => liveKey(x.platform, x.channel) === dragKey);
    if (from < 0) return;
    let to = index + (after ? 1 : 0);
    if (from < to) to--;
    const moved = items[from];
    dragKey = null;
    if (to !== from) act(() => api.move(accountId, moved.platform, moved.channel, to));
    else render();
  });
}

// ---------------------------------------------------------------- ações

$('#lv-account').addEventListener('change', (e) => {
  accountId = e.target.value;
  const it = selectedItem();
  api.select(it ? accountId : null, it?.platform, it?.channel).catch(() => {});
  render();
});

for (const b of document.querySelectorAll('[data-platform]')) {
  b.addEventListener('click', () => {
    platform = b.dataset.platform;
    render();
  });
}

$('#lv-all-on').addEventListener('click', () => act(() => api.setAll(accountId, platform, true)));
$('#lv-all-off').addEventListener('click', () => act(() => api.setAll(accountId, platform, false)));
$('#lv-ordered').addEventListener('change', (e) => act(() => api.accountSettings({ accountId, ordered: e.target.checked })));
$('#lv-acc-max').addEventListener('change', (e) => act(() => api.accountSettings({ accountId, max: e.target.value ? Number(e.target.value) : null })));
$('#lv-max-open').addEventListener('change', (e) => act(() => api.settings({ maxOpen: Math.round(Number(e.target.value)) })));
$('#lv-recheck').addEventListener('change', (e) => act(() => api.settings({ recheckMin: Math.round(Number(e.target.value)) })));

$('#lv-reload').addEventListener('click', () => {
  const it = selectedItem();
  if (it) act(() => api.reload(accountId, it.platform, it.channel));
});
$('#lv-mute').addEventListener('click', () => {
  const it = selectedItem();
  if (it) act(() => api.setMuted(accountId, it.platform, it.channel, !it.muted));
});
$('#lv-browser').addEventListener('click', () => {
  const it = selectedItem();
  if (it) act(() => api.openInBrowser(accountId, it.platform, it.channel));
});
$('#lv-login').addEventListener('click', () => {
  const it = selectedItem();
  if (accountId) act(() => api.login(accountId, it?.platform ?? platform));
});

$('#lv-add').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#lv-add-input');
  const parsed = parseLiveInput(input.value, platform);
  if (parsed.error) {
    setText($('#lv-add-error'), parsed.error);
    input.setAttribute('aria-invalid', 'true');
    input.focus();
    return;
  }
  input.removeAttribute('aria-invalid');
  if (!accountId) {
    setText($('#lv-add-error'), 'Crie uma conta de jogo antes.');
    return;
  }
  const ok = await act(() => api.add(accountId, parsed.platform, parsed.channel));
  if (ok) {
    input.value = '';
    platform = parsed.platform;
    select(liveKey(parsed.platform, parsed.channel));
  }
});
$('#lv-add-input').addEventListener('input', () => {
  setText($('#lv-add-error'), '');
  $('#lv-add-input').removeAttribute('aria-invalid');
});

// copiar a lista para outras contas
const dlgCopy = $('#dlg-copy');
$('#lv-copy').addEventListener('click', () => {
  const others = state.accounts.filter((a) => a.id !== accountId);
  $('#copy-list').replaceChildren(...others.map((a) => el('label', {}, el('input', { type: 'checkbox', value: a.id }), a.name)));
  $('#copy-error').hidden = true;
  dlgCopy.showModal();
  scheduleBounds();
});
dlgCopy.addEventListener('close', scheduleBounds);
for (const b of dlgCopy.querySelectorAll('.js-cancel')) b.addEventListener('click', () => dlgCopy.close());
$('#form-copy').addEventListener('submit', async (e) => {
  e.preventDefault();
  const targets = [...$('#copy-list').querySelectorAll('input:checked')].map((i) => i.value);
  if (!targets.length) {
    $('#copy-error').textContent = 'Marque ao menos uma conta.';
    $('#copy-error').hidden = false;
    return;
  }
  try {
    await api.copyTo(accountId, targets);
    dlgCopy.close();
  } catch (err) {
    $('#copy-error').textContent = errorText(err);
    $('#copy-error').hidden = false;
  }
});

// ---------------------------------------------------------------- estado

// 1.3.1: live clicada num jogo: abre na conta dela, na aba da plataforma, com a live selecionada
let noteTimer = null;
function applyFocus(f) {
  if (!f || !state?.accounts.some((a) => a.id === f.accountId)) return;
  accountId = f.accountId;
  platform = f.platform;
  if (f.channel) selectedByAccount.set(accountId, liveKey(f.platform, f.channel));
  setText($('#lv-add-error'), '');
  setText($('#lv-note'), f.note ?? '');
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => setText($('#lv-note'), ''), 15_000);
  const it = selectedItem();
  api.select(it ? accountId : null, it?.platform, it?.channel).catch(() => {});
  scheduleBounds();
  render();
}

api.onState((s) => {
  state = s;
  render();
});
api.onFocus(async (f) => {
  state = await api.getState().catch(() => state); // a lista já tem a live nova
  render();
  applyFocus(f);
});
api.getState().then((s) => {
  const { focus, ...rest } = s;
  state ??= rest;
  render();
  applyFocus(focus);
  scheduleBounds();
});
