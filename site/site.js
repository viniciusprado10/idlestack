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
