// Única interação da página: copiar a chave Pix.
document.getElementById('copiar').addEventListener('click', async () => {
  const aviso = document.getElementById('copiado');
  try {
    await navigator.clipboard.writeText(document.getElementById('pix').textContent.trim());
    aviso.textContent = 'Chave copiada! Cole no app do seu banco, em Pix → Pagar com chave. Valeu demais!';
  } catch {
    aviso.textContent = 'Não deu para copiar automaticamente; selecione a chave e copie à mão.';
  }
});

// Pix copia e cola (código fixo do QR acima)
document.getElementById('copiar-cc').addEventListener('click', async (ev) => {
  const aviso = document.getElementById('copiado');
  try {
    await navigator.clipboard.writeText(ev.currentTarget.dataset.cc);
    aviso.textContent = 'Código copiado! No app do banco: Pix → Pix copia e cola. Valeu demais!';
  } catch {
    aviso.textContent = 'Não deu para copiar automaticamente; use o QR code ou a chave.';
  }
});
