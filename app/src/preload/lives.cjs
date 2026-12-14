// Ponte mínima entre a janela "Lives" e o processo principal (sandbox: só CommonJS e o módulo 'electron').
// Só os canais lives:* (allowlist LIVES_VALIDATORS no main, que também confere que o pedido veio desta janela).
const { contextBridge, ipcRenderer } = require('electron');

async function call(channel, payload) {
  const res = await ipcRenderer.invoke(channel, payload);
  if (!res || !res.ok) throw new Error(res ? res.error : 'sem resposta');
  return res.value;
}

const ref = (accountId, platform, channel) => ({ accountId, platform, channel });

contextBridge.exposeInMainWorld('lives', {
  getState: () => call('lives:state'),
  // canal: só o nome (já validado aqui e de novo no main); a URL é montada no main
  add: (accountId, platform, channel) => call('lives:add', ref(accountId, platform, channel)),
  remove: (accountId, platform, channel) => call('lives:remove', ref(accountId, platform, channel)),
  reload: (accountId, platform, channel) => call('lives:reload', ref(accountId, platform, channel)),
  openInBrowser: (accountId, platform, channel) => call('lives:openBrowser', ref(accountId, platform, channel)),
  setEnabled: (accountId, platform, channel, enabled) => call('lives:setEnabled', { ...ref(accountId, platform, channel), enabled: enabled === true }),
  setMuted: (accountId, platform, channel, muted) => call('lives:setMuted', { ...ref(accountId, platform, channel), muted: muted === true }),
  move: (accountId, platform, channel, index) => call('lives:move', { ...ref(accountId, platform, channel), index }),
  setAll: (accountId, platform, enabled) => call('lives:setAll', { accountId, platform, enabled: enabled === true }),
  login: (accountId, platform) => call('lives:login', { accountId, platform }),
  accountSettings: (patch) => call('lives:accountSettings', patch),
  settings: (patch) => call('lives:settings', patch),
  copyTo: (accountId, targets) => call('lives:copyTo', { accountId, targets }),
  importLegacy: (accountId, fromId) => call('lives:importLegacy', { accountId, fromId }),
  select: (accountId, platform, channel) => call('lives:select', accountId ? ref(accountId, platform, channel) : { accountId: null }),
  setBounds: (rect) => call('lives:bounds', rect ?? null),
  // 1.3.1: live clicada num jogo → mostrar esta conta/plataforma/live e o aviso
  onFocus: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('lives-focus', handler);
    return () => ipcRenderer.removeListener('lives-focus', handler);
  },
  onState: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('lives-state', handler);
    return () => ipcRenderer.removeListener('lives-state', handler);
  },
});
