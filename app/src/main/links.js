// Links e chave fixos do projeto. A UI nunca manda URL: só pede "abrir feedback" e o main abre ESTE endereço.
export const REPO_URL = 'https://github.com/viniciusprado10/idlestack';
export const FEEDBACK_URL = `${REPO_URL}/issues/new/choose`;
// Aviso de versão nova (app-update.js): o botão abre SEMPRE esta página fixa, nunca uma URL da resposta.
export const RELEASES_URL = `${REPO_URL}/releases/latest`;
export const PIX_CHAVE = '54146155000160'; // CNPJ (empresa do autor, serviços de TI)
// Pix copia e cola (BR Code do QR em src/assets/pix-qr.svg, o mesmo de site/index.html, testado com pagamento real).
// O main copia ESTE texto (app:copyPixCode); a UI nunca manda o código.
export const PIX_COPIA_E_COLA =
  '00020126360014br.gov.bcb.pix0114541461550001605204000053039865802BR5923VINICIUS A S PRADO LTDA6010UBERLANDIA62070503***630471FE';
