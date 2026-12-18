// S16: IPC com allowlist de canais, verificação de remetente e validação de payload.
import { NTFY_EVENTS, isValidTopic, normalizeServer } from './notify-ntfy.js';
import {
  isAccountId,
  isGroupId,
  sanitizeUrl,
  cleanText,
  LAYOUTS,
  COLORS,
  AUDIO_MODES,
  CLOSE_BEHAVIORS,
  MAX_ACCOUNTS,
  ACCOUNT_NAME_MAX,
  GROUP_NAME_MAX,
  ZOOM_MIN,
  ZOOM_MAX,
  MEM_LIMIT_MIN,
  MEM_LIMIT_MAX,
  isExtensionIdLike,
  sanitizeHostList,
  sanitizeExtPage,
} from './config.js';
import { MAX_CHANNELS, isChannelName } from '../shared/live.js';
import { FROZEN_SEC_MAX, FROZEN_SEC_MIN, RUN_SEC_MAX, RUN_SEC_MIN, isFrozenSec, isRunSec } from '../shared/game-mode.js';
import { MAX_LIVES_PER_ACCOUNT, MAX_OPEN_MAX, MAX_OPEN_MIN, RECHECK_MAX, RECHECK_MIN, isLiveChannel, isPlatform } from '../shared/lives.js';

/** Origens de instalação de extensão (o caminho do arquivo/pasta é escolhido no diálogo nativo do main). */
export const EXT_SOURCES = Object.freeze(['store', 'file', 'folder']);
const TOKEN_RE = /^[0-9a-f]{32}$/;

/** Modos de otimização de memória (ver optimizer.js). */
export const OPTIMIZE_MODES = Object.freeze(['light', 'full']);

export class IpcError extends Error {}

/** Lista de canais da Kick: 1–20 nomes [A-Za-z0-9_-]{1,25}, sem repetidos. */
function channelList(v) {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_CHANNELS) fail(`lista de canais precisa ter de 1 a ${MAX_CHANNELS} canais`);
  const seen = new Set();
  for (const c of v) {
    if (!isChannelName(c)) fail('canal inválido (use letras, números, _ ou -, até 25)');
    if (seen.has(c.toLowerCase())) fail('canal repetido');
    seen.add(c.toLowerCase());
  }
  return [...v];
}

function fail(msg) {
  throw new IpcError(msg);
}

function obj(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) fail('payload deve ser um objeto');
  return p;
}

/** Só propriedades próprias contam (nada herdado do protótipo). */
function has(p, key) {
  return Object.hasOwn(p, key);
}

function id(p) {
  if (!isAccountId(p.id)) fail('id inválido');
  return p.id;
}

function bool(v, what) {
  if (typeof v !== 'boolean') fail(`${what} deve ser verdadeiro/falso`);
  return v;
}

/** groupId: UUID de grupo ou null (a existência é conferida no handler). */
function groupRef(v) {
  if (v === null) return null;
  if (!isGroupId(v)) fail('grupo inválido');
  return v;
}

function accountName(v) {
  if (typeof v !== 'string') fail('nome inválido');
  return v.slice(0, ACCOUNT_NAME_MAX);
}

function groupName(v) {
  const name = cleanText(v, GROUP_NAME_MAX, '');
  if (!name) fail('nome do grupo inválido');
  return name;
}

function zoom(v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < ZOOM_MIN || v > ZOOM_MAX) fail('zoom inválido');
  return Math.round(v * 100) / 100;
}

/** Limite de RAM (MB): null = sem limite; senão número entre MEM_LIMIT_MIN e MEM_LIMIT_MAX (arredondado). */
function memLimit(v) {
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < MEM_LIMIT_MIN || v > MEM_LIMIT_MAX) {
    fail(`limite de RAM deve ser vazio ou entre ${MEM_LIMIT_MIN} e ${MEM_LIMIT_MAX} MB`);
  }
  return Math.round(v);
}

function rect(r) {
  obj(r);
  const out = {};
  for (const k of ['x', 'y', 'width', 'height']) {
    const n = r[k];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 20000) fail(`retângulo inválido (${k})`);
    out[k] = Math.round(n);
  }
  return out;
}

/** Cada canal: função que valida e devolve o payload limpo. */
export const VALIDATORS = {
  'state:get': () => null,
  'accounts:add': (p) => {
    obj(p);
    const name = typeof p.name === 'string' ? p.name.slice(0, ACCOUNT_NAME_MAX) : '';
    if (has(p, 'kind') && p.kind !== 'game' && p.kind !== 'live') fail('tipo de conta inválido');
    const live = p.kind === 'live';
    // conta live: só a lista de canais; a URL (https://kick.com/<canal>) é montada no main
    const url = live ? null : sanitizeUrl(p.url);
    if (!live && !url) fail('URL precisa ser http(s)');
    const out = live ? { name, kind: 'live', channels: channelList(p.channels) } : { name, url };
    // extensão opcional: já cria a conta dentro de um grupo
    if (has(p, 'groupId') && p.groupId !== undefined) out.groupId = groupRef(p.groupId);
    // opcional: sem ele a conta herda config.defaultMemLimitMB
    if (has(p, 'memLimitMB') && p.memLimitMB !== undefined) out.memLimitMB = memLimit(p.memLimitMB);
    return out;
  },
  'accounts:update': (p) => {
    obj(p);
    const out = { id: id(p) };
    if (has(p, 'name')) out.name = accountName(p.name);
    if (has(p, 'url')) out.url = sanitizeUrl(p.url) ?? fail('URL precisa ser http(s)');
    if (has(p, 'running')) out.running = bool(p.running, 'running');
    if (has(p, 'muted')) out.muted = bool(p.muted, 'muted');
    if (has(p, 'color')) out.color = COLORS.includes(p.color) ? p.color : fail('cor inválida');
    if (has(p, 'groupId')) out.groupId = groupRef(p.groupId);
    if (has(p, 'fit')) out.fit = bool(p.fit, 'fit');
    if (has(p, 'zoom')) out.zoom = zoom(p.zoom);
    if (has(p, 'memLimitMB')) out.memLimitMB = memLimit(p.memLimitMB);
    if (has(p, 'channels')) out.channels = channelList(p.channels);
    if (has(p, 'alwaysNormal')) out.alwaysNormal = bool(p.alwaysNormal, 'alwaysNormal');
    return out;
  },
  'accounts:optimize': (p) => {
    obj(p);
    if (!OPTIMIZE_MODES.includes(p.mode)) fail('modo de otimização inválido');
    return { id: id(p), mode: p.mode };
  },
  'accounts:confirmOptimize': (p) => {
    obj(p);
    if (!Number.isInteger(p.count) || p.count < 1 || p.count > MAX_ACCOUNTS) fail('quantidade inválida');
    return { count: p.count };
  },
  'accounts:move': (p) => {
    obj(p);
    const out = { id: id(p) };
    if (!Number.isInteger(p.index) || p.index < 0 || p.index >= MAX_ACCOUNTS) fail('posição inválida');
    out.index = p.index;
    return out;
  },
  'accounts:remove': (p) => ({ id: id(obj(p)) }),
  'accounts:reload': (p) => ({ id: id(obj(p)) }),
  'accounts:focus': (p) => ({ id: id(obj(p)) }),
  // rodada 6 (B8): "Limpar dados desta conta…" do diálogo de editar; o main pede confirmação nativa
  'accounts:clearData': (p) => ({ id: id(obj(p)) }),
  // 1.3.2: registro de eventos da conta (ler, copiar, abrir a pasta do arquivo)
  'events:list': (p) => ({ id: id(obj(p)) }),
  'events:copy': (p) => ({ id: id(obj(p)) }),
  'events:openFolder': (p) => noPayload(p),
  'layout:mode': (p) => {
    obj(p);
    if (!LAYOUTS.includes(p.layout)) fail('layout inválido');
    return { layout: p.layout };
  },
  'layout:bounds': (p) => {
    obj(p);
    const entries = Object.entries(p);
    if (entries.length > 64) fail('contas demais');
    const out = {};
    for (const [k, r] of entries) {
      if (!isAccountId(k)) fail('id inválido');
      out[k] = rect(r);
    }
    return out;
  },
  'layout:viewGroup': (p) => {
    obj(p);
    if (!has(p, 'groupId')) fail('groupId ausente');
    return { groupId: groupRef(p.groupId) };
  },
  'groups:add': (p) => ({ name: groupName(obj(p).name) }),
  'groups:update': (p) => {
    obj(p);
    if (!isGroupId(p.id)) fail('id inválido');
    const out = { id: p.id };
    if (has(p, 'name')) out.name = groupName(p.name);
    if (has(p, 'collapsed')) out.collapsed = bool(p.collapsed, 'collapsed');
    return out;
  },
  'groups:remove': (p) => {
    obj(p);
    if (!isGroupId(p.id)) fail('id inválido');
    return { id: p.id };
  },
  'settings:update': (p) => {
    obj(p);
    const out = {};
    if (has(p, 'audioMode')) {
      if (!AUDIO_MODES.includes(p.audioMode)) fail('modo de som inválido');
      out.audioMode = p.audioMode;
    }
    if (has(p, 'defaultMemLimitMB')) out.defaultMemLimitMB = memLimit(p.defaultMemLimitMB);
    // segundo plano (fase 2)
    if (has(p, 'closeBehavior')) {
      if (!CLOSE_BEHAVIORS.includes(p.closeBehavior)) fail('opção de fechar inválida');
      out.closeBehavior = p.closeBehavior;
    }
    if (has(p, 'startWithWindows')) out.startWithWindows = bool(p.startWithWindows, 'startWithWindows');
    // rodada 6: alertas do Windows ({ enabled, sound }, os dois obrigatórios)
    if (has(p, 'alerts')) {
      const a = obj(p.alerts);
      out.alerts = { enabled: bool(a.enabled, 'alerts.enabled'), sound: bool(a.sound, 'alerts.sound') };
    }
    // verificação diária de atualização das extensões da loja
    if (has(p, 'extensionUpdates')) out.extensionUpdates = { check: bool(obj(p.extensionUpdates).check, 'extensionUpdates.check') };
    // rodada 8: aviso de versão nova do IdleStack (1×/dia)
    if (has(p, 'appUpdates')) out.appUpdates = { check: bool(obj(p.appUpdates).check, 'appUpdates.check') };
    // rodada 9: avisos no celular (ntfy). Objeto completo; ligado exige tópico válido
    if (has(p, 'phone')) out.phone = phoneSettings(p.phone);
    // 1.3.0: Modo jogo ({ auto, frozenSec, runSec }, os três obrigatórios, dentro dos limites)
    if (has(p, 'gameMode')) {
      const g = obj(p.gameMode);
      if (!isFrozenSec(g.frozenSec)) fail(`tempo congelado deve ficar entre ${FROZEN_SEC_MIN} e ${FROZEN_SEC_MAX} s`);
      if (!isRunSec(g.runSec)) fail(`tempo rodando deve ficar entre ${RUN_SEC_MIN} e ${RUN_SEC_MAX} s`);
      out.gameMode = { auto: bool(g.auto, 'gameMode.auto'), frozenSec: Math.round(g.frozenSec * 2) / 2, runSec: Math.round(g.runSec * 2) / 2 };
    }
    return out;
  },
  // rodada 6: backup de configurações. Sem dados: o caminho do arquivo é escolhido no diálogo nativo do main
  'settings:export': (p) => noPayload(p),
  'settings:import': (p) => noPayload(p),
  // "Pausar tudo" / "Retomar": sem dados (nada ou objeto vazio)
  'app:pause': (p) => noPayload(p),
  'app:resume': (p) => noPayload(p),
  // botões do canto: abrir a página de feedback e copiar a chave Pix (endereço e chave fixos no main)
  'app:openFeedback': (p) => noPayload(p),
  'app:copyPix': (p) => noPayload(p),
  // rodada 8: abre a página fixa das releases (RELEASES_URL), sem dados
  'app:openRelease': (p) => noPayload(p),
  // rodada 9: baixar/conferir/instalar a versão que o MAIN achou (a UI não manda versão nem URL)
  'app:installUpdate': (p) => noPayload(p),
  'app:checkUpdate': (p) => noPayload(p),
  'app:copyPixCode': (p) => noPayload(p),
  // 1.2.0: abre (ou traz para frente) a janela "Lives", sem dados
  'app:openLives': (p) => (p === undefined || p === null ? null : (() => {
    const o = obj(p);
    if (Object.keys(o).some((k) => k !== 'accountId')) fail('app:openLives só aceita accountId');
    if (!isAccountId(o.accountId)) fail('conta inválida');
    return { accountId: o.accountId };
  })()),
  // 1.3.0: liga/desliga o Modo jogo ({ on })
  'app:gameMode': (p) => ({ on: bool(obj(p).on, 'on') }),
  // rodada 9: ntfy — novo tópico (gerado no main), copiar o tópico e o teste (servidor/tópico do formulário)
  'ntfy:newTopic': (p) => noPayload(p),
  'ntfy:copyTopic': (p) => ({ topic: topicOf(obj(p).topic) }),
  'ntfy:test': (p) => {
    obj(p);
    return { server: serverOf(p.server), topic: topicOf(p.topic) };
  },

  // ---- extensões (fase 3)
  'extensions:analyze': (p) => {
    obj(p);
    if (!EXT_SOURCES.includes(p.source)) fail('origem inválida');
    if (p.source !== 'store') return { source: p.source };
    if (typeof p.input !== 'string' || !p.input.trim() || p.input.length > 2048) fail('informe o link ou o ID da extensão');
    return { source: 'store', input: p.input.trim() };
  },
  'extensions:install': (p) => {
    obj(p);
    // confirmDanger: aceito por compatibilidade; quem confirma acesso perigoso é a caixa nativa do main (rodada 8)
    return { token: token(p.token), confirmDanger: p.confirmDanger === true, blockedHosts: hostList(p.blockedHosts), autoUpdate: p.autoUpdate === true };
  },
  'extensions:discard': (p) => ({ token: token(obj(p).token) }),
  'extensions:setEnabled': (p) => {
    obj(p);
    return { id: extId(p.id), accountId: id({ id: p.accountId }), enabled: bool(p.enabled, 'enabled') };
  },
  'extensions:update': (p) => {
    obj(p);
    const out = { id: extId(p.id) };
    if (has(p, 'blockedHosts')) out.blockedHosts = hostList(p.blockedHosts);
    if (has(p, 'autoUpdate')) out.autoUpdate = bool(p.autoUpdate, 'autoUpdate');
    if (has(p, 'page')) {
      if (p.page === null) out.page = null;
      else out.page = sanitizeExtPage(p.page) ?? fail('página inválida');
    }
    return out;
  },
  'extensions:remove': (p) => ({ id: extId(obj(p).id) }),
  // atualizações: "Verificar agora" (loja + pastas) e aplicar a pendente (1 clique; perigo pede confirmação dupla)
  'extensions:checkUpdates': (p) => noPayload(p),
  'extensions:applyUpdate': (p) => {
    obj(p);
    return { id: extId(p.id), confirmDanger: p.confirmDanger === true };
  },
  'extensions:open': (p) => {
    obj(p);
    return { id: extId(p.id), accountId: id({ id: p.accountId }) };
  },
};

function topicOf(t) {
  if (!isValidTopic(t)) fail('tópico inválido: use de 8 a 64 letras, números, - ou _');
  return t;
}

function serverOf(v) {
  const s = normalizeServer(v);
  if (!s) fail('servidor inválido: use um endereço https:// sem caminho');
  return s;
}

function phoneSettings(v) {
  const p = obj(v);
  const ev = obj(p.events);
  const out = {
    enabled: bool(p.enabled, 'phone.enabled'),
    server: serverOf(p.server),
    topic: p.topic === '' && p.enabled === false ? '' : topicOf(p.topic),
    hideNames: bool(p.hideNames, 'phone.hideNames'),
    // 1.3.6: aviso novo ("reloaded") ausente = ligado (formulário/backup de antes)
    events: Object.fromEntries(NTFY_EVENTS.map((e) => [e, e === 'reloaded' && ev[e] === undefined ? true : bool(ev[e], `phone.events.${e}`)])),
  };
  return out;
}

function noPayload(p) {
  if (p === undefined || p === null) return null;
  if (Object.keys(obj(p)).length) fail('este pedido não leva dados');
  return null;
}

function extId(v) {
  if (!isExtensionIdLike(v)) fail('id de extensão inválido');
  return v;
}

function token(v) {
  if (typeof v !== 'string' || !TOKEN_RE.test(v)) fail('análise inválida');
  return v;
}

/** Lista de hosts: array de até 64 textos; o que não for hostname válido cai (máx. 32 no fim). */
function hostList(v) {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 64) fail('lista de hosts inválida');
  return sanitizeHostList(v);
}

export const CHANNELS = Object.freeze(Object.keys(VALIDATORS));

// ---- janela "Lives" (1.2.0): allowlist própria, aceita só pedidos vindos da página da janela de Lives

function platformOf(v) {
  if (!isPlatform(v)) fail('plataforma inválida');
  return v;
}

/** { accountId, platform, channel } com o nome validado pela regra da plataforma. */
function liveRef(p) {
  obj(p);
  const platform = platformOf(p.platform);
  if (!isLiveChannel(platform, p.channel)) fail(platform === 'twitch' ? 'canal da Twitch inválido (3 a 25 letras, números ou _)' : 'canal da Kick inválido (até 25 letras, números, _ ou -)');
  return { accountId: id({ id: p.accountId }), platform, channel: p.channel };
}

function intIn(v, min, max, what) {
  if (!Number.isInteger(v) || v < min || v > max) fail(`${what} deve ser um número de ${min} a ${max}`);
  return v;
}

export const LIVES_VALIDATORS = {
  'lives:state': (p) => noPayload(p),
  'lives:add': (p) => liveRef(p),
  'lives:remove': (p) => liveRef(p),
  'lives:reload': (p) => liveRef(p),
  'lives:openBrowser': (p) => liveRef(p),
  'lives:setEnabled': (p) => ({ ...liveRef(p), enabled: bool(p.enabled, 'enabled') }),
  'lives:setMuted': (p) => ({ ...liveRef(p), muted: bool(p.muted, 'muted') }),
  'lives:move': (p) => ({ ...liveRef(p), index: intIn(p.index, 0, MAX_LIVES_PER_ACCOUNT - 1, 'posição') }),
  // "Ligar tudo"/"Desligar tudo": só a plataforma da aba aberta
  'lives:setAll': (p) => {
    obj(p);
    return { accountId: id({ id: p.accountId }), platform: platformOf(p.platform), enabled: bool(p.enabled, 'enabled') };
  },
  'lives:login': (p) => {
    obj(p);
    return { accountId: id({ id: p.accountId }), platform: platformOf(p.platform) };
  },
  // por conta: "Ordem e reserva" e limite próprio (null = só o global)
  'lives:accountSettings': (p) => {
    obj(p);
    const out = { accountId: id({ id: p.accountId }) };
    if (has(p, 'ordered')) out.ordered = bool(p.ordered, 'ordered');
    if (has(p, 'max')) out.max = p.max === null ? null : intIn(p.max, MAX_OPEN_MIN, MAX_OPEN_MAX, 'limite');
    return out;
  },
  // global: limite de lives abertas no app e intervalo para reconferir as encerradas
  'lives:settings': (p) => {
    obj(p);
    const out = {};
    if (has(p, 'maxOpen')) out.maxOpen = intIn(p.maxOpen, MAX_OPEN_MIN, MAX_OPEN_MAX, 'limite');
    if (has(p, 'recheckMin')) out.recheckMin = intIn(p.recheckMin, RECHECK_MIN, RECHECK_MAX, 'intervalo');
    return out;
  },
  'lives:copyTo': (p) => {
    obj(p);
    if (!Array.isArray(p.targets) || p.targets.length < 1 || p.targets.length > MAX_ACCOUNTS) fail('escolha as contas');
    return { accountId: id({ id: p.accountId }), targets: [...new Set(p.targets.map((t) => id({ id: t })))] };
  },
  // migração: canais de uma conta "Live (Kick)" antiga entram como lives da Kick desta conta
  'lives:importLegacy': (p) => {
    obj(p);
    return { accountId: id({ id: p.accountId }), fromId: id({ id: p.fromId }) };
  },
  // live mostrada na área principal (null = nenhuma) e o retângulo dela (null = escondida, ex.: diálogo aberto)
  'lives:select': (p) => {
    obj(p);
    if (p.accountId === null) return { accountId: null };
    return liveRef(p);
  },
  'lives:bounds': (p) => {
    if (p === null) return null;
    return rect(p);
  },
};

export const LIVES_CHANNELS = Object.freeze(Object.keys(LIVES_VALIDATORS));

export function validate(channel, payload) {
  const v = VALIDATORS[channel];
  if (!v) fail(`canal desconhecido: ${channel}`);
  return v(payload);
}

/** Só a página principal da UI pode chamar o main. */
export function isTrustedSender(event, uiContents) {
  return Boolean(uiContents) && event.sender === uiContents && event.senderFrame === uiContents.mainFrame;
}

/**
 * Registra os handlers. `handlers` tem uma função por canal de CHANNELS.
 * Erros de validação voltam como { ok:false, error } em vez de exceção crua.
 */
export function registerIpc(ipcMain, getUiContents, handlers, validators = VALIDATORS) {
  for (const channel of Object.keys(validators)) {
    if (typeof handlers[channel] !== 'function') throw new Error(`handler ausente: ${channel}`);
    ipcMain.handle(channel, async (event, payload) => {
      if (!isTrustedSender(event, getUiContents())) return { ok: false, error: 'remetente não autorizado' };
      try {
        const value = await handlers[channel](validators[channel](payload));
        return { ok: true, value };
      } catch (err) {
        return { ok: false, error: err instanceof IpcError ? err.message : 'erro interno' };
      }
    });
  }
}
