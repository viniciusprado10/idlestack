// Ambiente comum dos e2e: pasta de dados própria e modo "quieto" (janelas fora da tela, sem roubar o foco de
// quem usa o PC enquanto a suíte roda). O modo só existe sem empacotar (src/main/quiet.js).
export function e2eEnv(userData, extra = {}) {
  return { ...process.env, MEU_DECK_USER_DATA: userData, MULTIDECK_E2E_HIDDEN: '1', ...extra };
}
