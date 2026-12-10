// Lógica pura da UI de extensões (fase 3). Testada em test/ui-extensions.test.js.

const SOURCE_LABEL = {
  store: 'Chrome Web Store',
  crx: 'arquivo .crx',
  folder: 'pasta (modo desenvolvedor)',
};

export function sourceLabel(source) {
  return SOURCE_LABEL[source] ?? 'origem desconhecida';
}

/** Rótulo curto do botão da extensão na célula. */
export function shortLabel(name, max = 14) {
  const text = String(name ?? '').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Botões de extensão na célula da conta: extensões ligadas nesta conta que têm página para abrir.
 * → [{ id, label, title }]
 */
export function extensionButtons(config, info, accountId) {
  return (config?.extensions ?? [])
    .filter((e) => e.enabledAccounts?.includes(accountId) && info?.[e.id]?.page)
    .map((e) => {
      const i = info[e.id];
      const name = i.shortName || e.name;
      return { id: e.id, label: shortLabel(name), title: i.actionTitle || `Abrir ${name}` };
    });
}

/**
 * Opções de bloqueio de hosts mostradas no relatório/edição: cada host com `checked`.
 * `current` = lista bloqueada hoje (ou null na 1ª instalação → usa as sugestões marcadas).
 */
export function blockChoices({ suggested = [], offered = [], current = null }) {
  const checked = new Set(current ?? suggested);
  const all = [...new Set([...suggested, ...(current ?? []), ...offered])];
  return all.map((host) => ({ host, checked: checked.has(host), suggested: suggested.includes(host) }));
}

const HOST_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Texto digitado → hostname (aceita colar uma URL). null se inválido. */
export function parseHostInput(text) {
  let t = String(text ?? '').trim().toLowerCase();
  if (!t) return null;
  if (/^[a-z]+:\/\//.test(t)) {
    try {
      t = new URL(t).hostname;
    } catch {
      return null;
    }
  }
  t = t.replace(/\.$/, '');
  return HOST_RE.test(t) && !/^\d+(\.\d+){3}$/.test(t) ? t : null;
}

/** Linhas do relatório de permissões, em ordem de leitura. */
export function reportLines(report) {
  const perms = report?.permissions ?? [];
  const hosts = report?.hosts ?? [];
  return {
    permissions: perms.length ? perms : ['nenhuma'],
    hosts: hosts.length ? hosts : ['nenhum'],
    danger: report?.danger ?? [],
    warnings: report?.warnings ?? [],
  };
}

/** Texto do aviso depois de ligar/desligar: quais contas tiveram a página recarregada. */
export function reloadNotice(reloadedIds, accounts) {
  const names = (reloadedIds ?? []).map((id) => accounts.find((a) => a.id === id)?.name).filter(Boolean);
  if (!names.length) return 'Vale na próxima vez que a conta abrir.';
  return names.length === 1
    ? `A página de "${names[0]}" foi recarregada para aplicar.`
    : `As páginas de ${names.map((n) => `"${n}"`).join(', ')} foram recarregadas para aplicar.`;
}

/** "HH:MM" local. */
export function hhmm(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Aviso da pasta de origem: atualizada / sumiu / não passou na verificação. → { text, error } ou null */
export function folderNoteText(note) {
  if (!note) return null;
  if (note.kind === 'updated') return { text: `Atualizada de ${note.text} às ${hhmm(note.at)}.`, error: false };
  const msg = String(note.text ?? '');
  return { text: `${msg.charAt(0).toUpperCase()}${msg.slice(1)}.`, error: true };
}

/** Atualização pendente → título e o que a versão nova pede a mais. */
export function updateSummary(update) {
  if (!update) return null;
  const title = update.kind === 'folder'
    ? `Atualização pendente — revise (pasta, versão ${update.version})`
    : `Versão nova na Chrome Web Store: ${update.version}`;
  const lines = [
    ...update.permissions.map((p) => `permissão nova: ${p}`),
    ...update.hosts.map((h) => `site novo: ${h}`),
    ...(update.mainWorld ? ['passa a rodar junto com o código do jogo (world MAIN)'] : []),
    ...update.danger.map((d) => `perigo: ${d}`),
  ];
  if (!lines.length && !update.error) lines.push('Não pede acesso novo.');
  return { title, lines, error: update.error ?? null, needsConfirm: Boolean(update.needsConfirm) };
}

/** Quantas extensões têm atualização esperando o usuário (selo no botão 🧩). */
export function pendingUpdateCount(info) {
  return Object.values(info ?? {}).filter((i) => i?.update && !i.update.error).length;
}
