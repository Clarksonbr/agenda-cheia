# Agenda Cheia no WhatsApp

Site institucional e painel de confirmação, remarcação assistida e recuperação de faltas para pequenas clínicas. Humano só quando solicitado, em caso sensível ou fora do roteiro.

## Estrutura

- `docs/index.html` — site estático, pronto para GitHub Pages.
- `app/` — painel local Node.js sem dependências externas, com modos simulado, manual assistido e oficial Meta configurável e desligado por padrão.
- `.github/workflows/test.yml` — testes automáticos a cada push/pull request.

## Rodar o painel localmente

Requer Node.js 18+.

```powershell
cd app
npm.cmd test
npm.cmd start
```

Abra `http://127.0.0.1:3210`.

> **Não publique o painel como está.** Ele não tem login, usa JSON local e foi feito para demo/pré-piloto em `127.0.0.1`. Publicar sem autenticação, HTTPS, banco, backup e revisão LGPD expõe dados de pacientes.

## Publicar só o site no GitHub Pages

1. Crie um repositório vazio no GitHub, sem README, sem `.gitignore` e sem licença.
2. Faça o primeiro push com os comandos abaixo.
3. No repositório: **Settings → Pages → Build and deployment → Source: Deploy from a branch**.
4. Branch `main`, pasta `/docs`, **Save**.
5. O site fica em `https://SEU-USUARIO.github.io/NOME-DO-REPO/`.

GitHub Pages é só para o site estático. Não hospeda o painel Node nem recebe webhook.

## Primeiro push pelo PowerShell

Na pasta raiz deste projeto:

```powershell
git init
git add .
git status
git commit -m "Agenda Cheia: site e painel inicial"
git branch -M main
git remote add origin https://github.com/SEU-USUARIO/NOME-DO-REPO.git
git push -u origin main
```

Antes do commit, confira no `git status` que não entram `.env`, `state.json`, backups ou dados reais de pacientes.

## Atualizar depois, sem ZIP

```powershell
git pull
# edite os arquivos
cd app
npm.cmd test
cd ..
git add .
git commit -m "Descreva a mudança"
git push
```

O GitHub Actions roda os testes e o GitHub Pages atualiza o site da pasta `docs/`.

## Hospedar o painel privado depois

Só com cliente pagante e revisão de segurança/LGPD. Opções a avaliar na época, conferindo preço e limites atuais:

| Opção | Uso | Observação |
|---|---|---|
| Render / Railway / Fly.io | App Node com HTTPS | Precisa autenticação, volume/banco e backup; plano gratuito pode dormir ou mudar |
| VPS pequeno | Controle total | Você cuida de atualização, firewall, HTTPS, backup e monitoramento |
| Cloudflare Tunnel + Access | Acesso privado temporário | Bom para teste controlado, não substitui hospedagem de produção |

Requisitos mínimos antes de paciente real: login forte, HTTPS, banco com backup automático testado, segredos fora do Git, logs sem dados sensíveis, retenção/exclusão definidas, contrato e canal oficial WhatsApp.

## Segredos

Nunca commite token Meta, app secret, verify token, `.env`, estado real ou backup. Use variáveis de ambiente no servidor. Veja `SECURITY.md`.
