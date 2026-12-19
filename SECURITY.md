# Segurança

- Nunca commite token Meta, app secret, verify token, `.env`, `state.json`, backups ou dados reais de pacientes.
- O painel em `app/` não tem login e não deve ser publicado como está.
- Segredos vivem só em variáveis de ambiente do servidor.
- Se um segredo aparecer em print, chat ou commit, gere um novo e descarte o antigo.
- Antes de paciente real: autenticação, HTTPS, banco, backup testado, retenção/exclusão e revisão LGPD.
