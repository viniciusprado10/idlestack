# Segurança

O IdleStack guarda logins de jogos e de contas Google no seu computador. Levamos falhas de segurança a sério.

## Como avisar uma falha

**Não abra uma Issue pública** para falhas de segurança. Use o canal privado do GitHub:

1. Vá em **Security → Report a vulnerability** neste repositório
   ([link direto](https://github.com/viniciusprado10/idlestack/security/advisories/new)).
2. Descreva o problema, como reproduzir e o impacto (por exemplo: uma conta lê a sessão de outra, uma extensão
   acessa o login do Google, o app envia dados para fora).

Só os mantenedores veem o relato. Respondemos assim que possível, corrigimos, publicamos uma versão nova e damos o
crédito a quem avisou (se quiser).

## O que conta como falha

- Qualquer dado da conta (cookies, sessão, senha, token) saindo do computador ou de uma conta para outra.
- Extensão, site ou jogo conseguindo executar código fora da própria página, ou acessar as páginas de login do Google.
- Instalador ou atualização que não venha do código deste repositório.

## Conferir o instalador

A partir da versão 1.0.1, o `IdleStack-Setup.exe` das releases é gerado pelo GitHub Actions a partir do código público
([workflow](.github/workflows/release.yml)), com prova de origem assinada. Para conferir que o arquivo que você
baixou saiu deste código:

```
gh attestation verify IdleStack-Setup.exe --repo viniciusprado10/idlestack
```

Cada release também traz o SHA-256 do instalador. Baixe só pela página de
[Releases](https://github.com/viniciusprado10/idlestack/releases) ou pelo
[site oficial](https://viniciusprado10.github.io/idlestack/). Qualquer outro lugar não é oficial.

## Versões com suporte

Só a versão mais recente recebe correções.
