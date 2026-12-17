// Ponte mínima entre a UI e o processo principal (sandbox: só CommonJS e o módulo 'electron').
const { contextBridge, ipcRenderer } = require('electron');

async function call(channel, payload) {
  const res = await ipcRenderer.invoke(channel, payload);
  if (!res || !res.ok) throw new Error(res ? res.error : 'sem resposta');
  return res.value;
}

/** Assina um evento main → UI; devolve a função que cancela a assinatura. */
function subscribe(channel, cb) {
  const handler = (_event, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('deck', {
  getState: () => call('state:get'),
  // groupId é opcional: sem ele a conta nasce sem grupo
  addAccount: (name, url, groupId) => call('accounts:add', groupId === undefined ? { name, url } : { name, url, groupId }),
  // conta "Live (Kick)": só a lista de canais (o main monta https://kick.com/<canal>)
  addLiveAccount: (name, channels, groupId) =>
    call('accounts:add', groupId === undefined ? { name, kind: 'live', channels } : { name, kind: 'live', channels, groupId }),
  updateAccount: (patch) => call('accounts:update', patch),
  moveAccount: (id, index) => call('accounts:move', { id, index }),
  removeAccount: (id) => call('accounts:remove', { id }),
  reloadAccount: (id) => call('accounts:reload', { id }),
  focusAccount: (id) => call('accounts:focus', { id }),
  // mode: 'light' (sem recarregar) | 'full' (recria a página); → { mode, beforeMB, afterMB }
  optimizeAccount: (id, mode) => call('accounts:optimize', { id, mode }),
  confirmOptimize: (count) => call('accounts:confirmOptimize', { count }),
  setLayout: (layout) => call('layout:mode', { layout }),
  setBounds: (bounds) => call('layout:bounds', bounds),
  setViewGroup: (groupId) => call('layout:viewGroup', { groupId: groupId ?? null }), // null = todas
  addGroup: (name) => call('groups:add', { name }),
  updateGroup: (patch) => call('groups:update', patch),
  removeGroup: (id) => call('groups:remove', { id }),
  updateSettings: (patch) => call('settings:update', patch),
  // rodada 6: confirmação nativa no main → { cleared: boolean }
  clearAccountData: (id) => call('accounts:clearData', { id }),
  listEvents: (id) => call('events:list', { id }),
  copyEvents: (id) => call('events:copy', { id }),
  openEventsFolder: () => call('events:openFolder'),
  // backup sem credenciais; o main abre os diálogos de arquivo (a UI nunca manda caminho)
  // export → { saved: boolean }; import → { imported: boolean, accounts?, groups?, missing? }
  exportSettings: () => call('settings:export'),
  importSettings: () => call('settings:import'),
  // "Pausar tudo": fecha as páginas das contas sem desligá-las no config; "Retomar" religa as ligadas
  pauseAll: () => call('app:pause'),
  resumeAll: () => call('app:resume'),
  openFeedback: () => call('app:openFeedback'),
  copyPix: () => call('app:copyPix'), // → a chave copiada
  openRelease: () => call('app:openRelease'), // página fixa da versão nova (links.js)
  // rodada 9: baixa a versão que o main achou, confere e pergunta na caixa nativa (progresso vem no estado)
  installUpdate: () => call('app:installUpdate'),
  checkUpdate: () => call('app:checkUpdate'),
  copyPixCode: () => call('app:copyPixCode'), // Pix copia e cola (texto fixo no main)
  openLives: (accountId) => call('app:openLives', typeof accountId === 'string' ? { accountId } : undefined), // 1.3.5: a conta do contador 📺 // 1.2.0: janela "Lives" (Twitch/Kick por conta de jogo)
  setGameMode: (on) => call('app:gameMode', { on: on === true }), // 1.3.0: 🎮 Modo jogo
  // rodada 9: avisos no celular (ntfy)
  newNtfyTopic: () => call('ntfy:newTopic'), // → 'idlex-…'
  copyNtfyTopic: (topic) => call('ntfy:copyTopic', { topic }),
  testNtfy: (server, topic) => call('ntfy:test', { server, topic }),
  // extensões (fase 3). source: 'store' (input = link/ID) | 'file' | 'folder' (o main abre o diálogo nativo)
  analyzeExtension: (source, input) => call('extensions:analyze', source === 'store' ? { source, input } : { source }),
  // autoUpdate (só pasta): reinstalar sozinha quando a pasta mudar; desligado se não vier true
  installExtension: (token, confirmDanger, blockedHosts, autoUpdate) =>
    call('extensions:install', { token, confirmDanger: confirmDanger === true, blockedHosts, autoUpdate: autoUpdate === true }),
  discardExtension: (token) => call('extensions:discard', { token }),
  setExtensionEnabled: (id, accountId, enabled) => call('extensions:setEnabled', { id, accountId, enabled }),
  updateExtension: (patch) => call('extensions:update', patch),
  removeExtension: (id) => call('extensions:remove', { id }),
  openExtension: (id, accountId) => call('extensions:open', { id, accountId }),
  checkExtensionUpdates: () => call('extensions:checkUpdates'),
  applyExtensionUpdate: (id, confirmDanger) => call('extensions:applyUpdate', { id, confirmDanger: confirmDanger === true }),
  onState: (cb) => subscribe('state', cb),
  // { type: 'open-add' } | { type: 'edit-account', id }
  onCommand: (cb) => subscribe('command', cb),
  // a cada 2 s: { at, cores, app: { ramMB, cpu }, accounts: { [id]: { ramMB, cpu, limitMB, level } } }
  onMetrics: (cb) => subscribe('metrics', cb),
});
