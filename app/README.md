# Agenda Cheia — aplicativo próprio (sem investimento inicial)

Aplicativo local do Victor, evoluído da simulação `mvp-simulation`. Node.js sem dependências externas: não precisa `npm install`, conta, cartão nem servidor pago.

**O que ele é:** painel da recepção + máquina de estados da agenda + outbox de mensagens + adaptadores plugáveis de entrega.
**Automação oficial:** cliente Meta Cloud API pronto e desligado por padrão. Sem credenciais no servidor, nada envia; com credenciais e scheduler ligado, humano só entra quando solicitado ou caso sensível.

## Como rodar no Windows

Pré-requisito: Node.js 18 ou superior instalado no notebook.

No PowerShell, dentro desta pasta (use `npm.cmd` para não cair no bloqueio de scripts do PowerShell):

```powershell
npm.cmd test
npm.cmd start
```

Depois abra no navegador: `http://127.0.0.1:3210`

Para começar no modo manual assistido:

```powershell
$env:AGENDA_ADAPTER="manual"
npm.cmd start
```

## Como navegar no painel (uma tarefa por vez)

A recepção não precisa de treinamento: a tela inicial mostra **uma única tarefa** e guia em 3 passos.

- **🎯 Agora** — tela inicial “O que fazer agora”: um cartão grande com a tarefa mais importante, explicação em 1 frase e botão enorme. O fluxo é sempre o mesmo: **1) conferir** nome/dia/horário e o texto exato → **2) enviar** (no manual, abrir o WhatsApp da clínica; no treino, marcar como enviada) → **3) registrar a resposta** com botões grandes: ✅ Confirmou · 🔁 Quer remarcar · ✖ Cancelou · 🙋 Precisa de humano · ⏳ Ainda não respondeu. Embaixo ficam só as próximas tarefas, em lista curta. Caso sensível/humano aparece primeiro, em vermelho, com botão “A equipe já assumiu”. Errou? O aviso **Desfazer** volta o estado anterior; falta/cancelamento/recomeçar pedem confirmação antes.
- **📅 Agenda** — cada paciente com **um botão principal** (a ação mais provável); o resto fica recolhido em “Outras ações (raro)”.
- **💬 Mensagens** — mensagens preparadas em formato de conversa, com link de envio no modo manual, e teste rápido de resposta do paciente.
- **▶️ Demo · 📊 Relatório · ⚙️ Ajustes** — secundários, no canto superior: apresentação de 3 minutos, números do piloto e o que é técnico (modo de envio, planilha CSV, cópia de segurança).
- Botão fixo **❓ Não sei o que fazer** em todas as telas, com ajuda curta da tela atual e a regra de ouro: na dúvida, não enviar e chamar uma pessoa.

Fontes e botões maiores, alto contraste, ícones sempre com texto e estados vazios amigáveis (“🎉 Tudo feito por agora!”).


Para parar: `Ctrl+C`. O estado fica salvo em `data/state.json` (gerado na primeira execução; não versionar nem compartilhar, pois num uso real conteria dados da clínica).

## O que já funciona sem investimento

- Painel web local da recepção redesenhado (abas Hoje, Demo guiada, Agenda, Mensagens, Relatório e Configurações): fila de prioridades em linguagem humana, situação dos pacientes com cores, mensagens em formato de conversa e controles técnicos recolhidos em Configurações.
- Importação de agenda por CSV (`id;nome;telefone;profissional;data_hora;status;opt_in_marketing`), com modelo baixável no painel, validação sem importar e relatório de erros por linha/campo: cabeçalho, colunas, telefone brasileiro, data, status, opt-in, duplicidades e conflito de profissional. CSV inválido não importa nada.
- Fluxos: confirmação, lembrete do dia, remarcação assistida (recepção confirma horário real), recuperação de faltoso, fora do horário, handoff humano, caso sensível sem orientação clínica, avaliação só após conclusão e com opt-in, SAIR.
- Idempotência contra disparo duplicado, pausa total ou por fluxo, logs de auditoria, persistência local JSON com escrita atômica.
- Métricas do piloto: confirmações enviadas/aguardando/confirmados, remarcações pendentes/concluídas, faltas, recuperações enviadas, recuperados, pendências, mensagens manuais pendentes e tempo manual estimado com premissa explícita de 3 min/mensagem. É estimativa de carga, não economia comprovada nem promessa de resultado.
- Backup/restauração: exportação JSON com `schemaVersion` e checksum SHA-256; restauração valida app/versão/checksum/estado, exige confirmação e salva cópia do estado anterior em `data/backups/` antes de substituir.
- Demo guiada de 3 minutos no painel e folha de rotina da recepção (manhã/tarde/fechamento), tarefa única passo a passo com desfazer e ajuda contextual.
- Proteções locais básicas: escuta só em loopback por padrão, recusa `HOST` não local sem `AGENDA_ALLOW_NONLOCAL=1`, POST exige JSON e mesma origem local quando o navegador manda `Origin`, headers de segurança e limite de corpo de 2 MB.
- Testes automatizados: `npm test` (20 testes nesta versão).

## Os três adaptadores

| Adaptador | O que faz | Custo | Quando usar |
|---|---|---:|---|
| `simulated` | Registra a mensagem na outbox como `simulated_sent`. Não envia nada. | R$ 0 | Demo, validação, treinamento |
| `manual` | Gera link `wa.me` com texto pronto; a recepção clica e envia pelo WhatsApp Business oficial da clínica. Status `manual_pending`. | R$ 0 | Pré-piloto manual assistido, sem automação não oficial |
| `official` | Meta Cloud API real configurável por ambiente: template com botões, texto na janela de 24h, webhook assinado e scheduler. Sem token/número, retorna `not_configured`, não chama rede e não consome idempotência. | Mensagens Meta/provedor quando ligado | Teste com número Meta ou cliente pagante |

Trocar no painel ou por `AGENDA_ADAPTER`. As regras de negócio não mudam: a máquina de estados só chama `adapter.deliver(message)`.

## O que é manual assistido (e por que é legítimo)

No modo manual, o aplicativo prepara a mensagem certa, na hora certa, para a pessoa certa — mas quem envia é a recepção, tocando no link e confirmando no WhatsApp Business oficial da clínica. Isso não é automação não oficial, não usa QR Code de sessão simulada e não expõe o número a banimento. O custo é tempo da recepção; o ganho é validar processo, textos e métricas antes de pagar provedor.

Limite honesto: link `wa.me` abre conversa com texto preenchido; ele não confirma que a recepção realmente enviou, nem lê respostas automaticamente. Respostas do paciente precisam ser registradas no painel/simulação até existir webhook oficial.

## O que só liga com investimento ou cliente pagante

- Provedor oficial de WhatsApp Cloud API com coexistência (mesmo número no app da recepção) ou Meta direta como Tech Provider.
- WABA/portfólio Meta em nome da clínica, verificação do negócio, método de pagamento das mensagens.
- Templates aprovados pela Meta (confirmação/lembrete tendem a utilidade; recuperação/avaliação podem ser marketing).
- Webhook público com HTTPS, validação de assinatura, hospedagem 24h, banco gerenciado, backup e monitoramento.
- Contrato/LGPD revisados, enquadramento fiscal confirmado com contador.

Nada disso deve ser contratado antes da primeira venda paga. A implantação de R$ 997 financia essa etapa.

## Demo guiada de 3 minutos

Na aba **Demo guiada**, clique **Começar demo** e depois **Próximo passo**. A barra de progresso e os passos nomeados mostram onde você está; a fala sugerida fica em destaque. Roteiro: confirmação → paciente confirma → remarcação assistida → caso sensível para humano → faltoso/recuperação → relatório. O cronômetro ajuda Victor a treinar a apresentação sem prometer automação que ainda não existe: a demo usa dados fictícios e modo de treino.

## Folha de rotina da recepção

**Manhã:** conferir agenda de hoje/amanhã, enviar confirmações pendentes, no modo manual conferir nome/horário antes de enviar pelo WhatsApp da clínica e registrar respostas.
**Tarde:** revisar quem não respondeu, tratar remarcações só com horário real, passar dor/urgência/exame/receita para humano e não prometer preço, diagnóstico ou encaixe sem decisão da clínica.
**Fechamento:** marcar concluídos/faltosos, gerar recuperação, pedir avaliação só de quem concluiu e aceitou marketing, conferir pendências e exportar backup se houve mudança importante.

Regra de ouro: o sistema organiza e prepara; a clínica decide horário, preço e conduta clínica.

## Arquitetura para trocar o adaptador sem reescrever regras

```
agenda CSV / painel
        ↓
src/engine.js  (máquina de estados: confirma, remarca, falta, handoff, pausa, idempotência)
        ↓  adapter.deliver(message)
src/adapters.js
  ├─ SimulatedAdapter        → outbox simulated_sent
  ├─ ManualWhatsAppAdapter   → outbox manual_pending + link wa.me
  └─ OfficialWhatsAppAdapter → Meta Cloud API + webhook assinado + scheduler
        ↓
data/state.json (persistência local) + logs + relatório
```

O oficial já está implementado atrás de variáveis de ambiente e desligado sem credenciais. Templates, status, pausa, idempotência e relatório continuam os mesmos.

## API local

- `GET /` painel · `GET /api/state` · `GET /api/report` · `GET /api/health`
- `GET /api/template.csv` modelo de agenda baixável · `GET /api/backup` backup JSON com checksum
- `POST /api/validate-csv` `{ csv }` valida e devolve erros por linha sem importar
- `POST /api/import-csv` `{ csv }` importa só se estiver tudo válido
- `POST /api/restore` `{ backup, confirm: true }` restaura após validar e salvar cópia anterior
- `POST /api/actions/confirmacao|lembrete|faltou|recuperacao|concluido|avaliacao|cancelado` `{ id }`
- `POST /api/pending/resolve` `{ phone, kind, at, appointmentId }` equipe assumiu uma pendência
- `POST /api/reschedule` `{ id, newStartsAt }`
- `POST /api/inbound` `{ from, text }` (simula webhook)
- `POST /api/pause` / `POST /api/resume` `{ flow? }`
- `POST /api/adapter` `{ name: simulated|manual|official }`
- `POST /api/reset-demo`

Servidor escuta só em `127.0.0.1` por padrão e recusa host não local sem liberação explícita. **Não expor na rede/internet**: não há login, HTTPS, controle de acesso nem auditoria de usuário. As proteções locais reduzem acidente e chamada de página externa; não transformam isto em sistema de produção.

## Riscos e limites honestos

- Sem credenciais/webhook público HTTPS, o app não lê respostas reais do WhatsApp nem confirma envio manual.
- Persistência JSON local serve para demo e pré-piloto de uma clínica; não é multi-clínica, não tem login nem controle de acesso. Backup é manual pelo painel; arquivo de backup pode conter dados de pacientes em uso real e deve ficar em local privado.
- Dados reais de pacientes só devem entrar com contrato, LGPD, minimização e segurança revisados. Usar dados fictícios até lá.
- Aprovação de template, coexistência, qualidade do número e preços da Meta/provedor só se confirmam na etapa oficial.
- Nunca usar automação não oficial por QR Code no número de uma clínica.

## Próximos passos

1. Victor rodar `npm.cmd test` e `npm.cmd start` no Windows e operar o painel como recepção, começando pela tela Agora (uma tarefa por vez) e pela Demo guiada.
2. Validar textos/fluxos no modo simulated e manual com clínica fictícia.
3. Depois da primeira venda paga: due diligence do provedor oficial, testar com número do Victor, ligar credenciais/webhook oficial em ambiente seguro, migrar persistência para banco e hospedar com segurança.
4. Só então prometer automação de verdade para a clínica.
## Design premium (2026-12-19)

Painel redesenhado com design system próprio, sem dependências, CDN ou fontes externas: barra lateral verde-profunda no desktop (vira topo com abas roláveis no celular), ícones SVG inline consistentes no lugar de emojis, cartão da tarefa atual como foco absoluto, indicadores em cartões, demo com fala sugerida em painel escuro e microinterações discretas que respeitam `prefers-reduced-motion`. O fluxo da recepção não mudou: Agora com uma tarefa por vez, conferir → enviar → registrar, Agenda, Mensagens, Demo guiada, Relatório e Ajustes.


## Automação oficial Meta — pronta para ligar, desligada por padrão

O modo `official` agora é um cliente real da WhatsApp Cloud API. Sem credenciais no servidor ele **não chama a rede e não envia nada**. Com credenciais, confirmação/lembrete/recuperação/avaliação podem sair sozinhos pela fila automática; resposta comum atualiza a agenda; caso sensível, desconhecido ou pedido de humano cria pendência e **pausa aquela conversa** até a equipe assumir/resolver. Humano só entra quando solicitado ou quando o roteiro não sabe responder com segurança.

### Variáveis de ambiente (servidor, nunca no painel)

```powershell
$env:AGENDA_ADAPTER="official"
$env:WHATSAPP_ACCESS_TOKEN="<token Meta>"
$env:WHATSAPP_PHONE_NUMBER_ID="<phone_number_id>"
$env:WHATSAPP_API_VERSION="v22.0"
$env:WHATSAPP_TEMPLATE_LANGUAGE="pt_BR"
$env:WHATSAPP_WEBHOOK_VERIFY_TOKEN="<segredo escolhido por você>"
$env:WHATSAPP_APP_SECRET="<app secret Meta>"
$env:AGENDA_SCHEDULER_ENABLED="1"
npm.cmd start
```

Opcionais:

- `WHATSAPP_TEMPLATES_JSON`: mapa JSON dos nomes internos para templates aprovados. Padrões: `agenda_confirmacao`, `agenda_lembrete_dia`, `agenda_recuperacao_falta`, `agenda_avaliacao`, `agenda_remarcacao_confirmada`, `agenda_remarcacao_coleta`, `agenda_fora_horario`, `agenda_handoff`, `agenda_opt_out`.
- `WHATSAPP_GRAPH_BASE_URL`: só para teste com servidor falso/local; em uso real deixe o padrão `https://graph.facebook.com`.
- `WHATSAPP_TIMEOUT_MS`: padrão `10000`.
- `AGENDA_SCHEDULER_INTERVAL_SECONDS`: padrão `60`, mínimo `15`.
- `AGENDA_CONFIRM_LEAD_HOURS=48`, `AGENDA_REMINDER_LEAD_HOURS=6`, `AGENDA_NO_SHOW_GRACE_MINUTES=30`, `AGENDA_RECOVERY_DELAY_MINUTES=30`, `AGENDA_REVIEW_DELAY_HOURS=2`.
- `AGENDA_AUTO_MARK_NO_SHOW=1`: só ligue se a clínica aceitar marcar falta automaticamente após a tolerância. Padrão desligado: recuperação automática só para quem já está marcado como faltou.

Nunca coloque token/app secret no HTML, Git, ZIP, print ou mensagem. O painel mostra apenas configurado/não configurado, versão e últimos 4 dígitos do `phone_number_id`.

### Como a automação decide

- Consulta `agendado` dentro de 48h: envia template de confirmação com botões Confirmo / Remarcar / Falar com a clínica.
- Consulta aguardando/confirmada/reagendada dentro de 6h: envia lembrete.
- Falta marcada e tolerância vencida: envia recuperação. Com `AGENDA_AUTO_MARK_NO_SHOW=1`, marca falta antes de recuperar.
- Atendimento concluído, com opt-in e atraso configurado: pede avaliação.
- Botão/texto de confirmação: marca confirmado e responde texto na janela de 24h.
- Remarcação: coleta preferência e cria pendência para a recepção confirmar horário real; não inventa encaixe.
- Dor/urgência/exame/receita, pedido de humano ou texto desconhecido repetido: pendência humana, conversa pausada e nenhuma orientação clínica.
- `SAIR`: desliga marketing e responde confirmação.
- Webhook repetido com o mesmo `message.id` é ignorado. Status `sent/delivered/read/failed` atualiza a mensagem pelo ID da Meta.

### Webhook

Rotas implementadas:

- `GET /webhooks/whatsapp`: responde ao desafio `hub.challenge` somente se `hub.verify_token` bater com `WHATSAPP_WEBHOOK_VERIFY_TOKEN`.
- `POST /webhooks/whatsapp`: lê corpo bruto, valida `x-hub-signature-256` com HMAC SHA-256 quando `WHATSAPP_APP_SECRET` está configurado, processa mensagens/botões/status e deduplica por ID.
- `POST /api/automation/run`: roda a fila uma vez pelo painel local.
- `GET /api/state`: inclui `adapter.configured`, fila automática, última rodada, pendências humanas e conversas pausadas, sem segredos.

### Testar com número de teste da Meta

1. Crie/use o app e o número de teste no painel Meta for Developers, com WABA de teste e destinatário permitido. Não use número real de clínica/paciente no primeiro teste.
2. Aprove ou use templates de teste compatíveis com os nomes/variáveis/botões configurados. Template fora da janela de 24h precisa estar aprovado; texto livre é para resposta dentro da janela.
3. Configure as variáveis acima no PowerShell e rode `npm.cmd test` antes de `npm.cmd start`.
4. Para o webhook chegar no notebook, use um túnel HTTPS temporário somente de teste apontando para `http://127.0.0.1:3210`, cadastre `https://<tunel>/webhooks/whatsapp` na Meta e use o mesmo verify token. Não exponha o painel inteiro em produção por túnel.
5. Envie uma confirmação para o número de teste, toque Confirmo/Remarcar/Falar com a clínica e confira agenda, mensagens, pendências e status no painel.
6. Desligue o túnel e revogue/rotacione segredos de teste quando terminar.

### Aviso de produção

Isto deixa a automação pronta para ligar, mas não transforma o app local em produção multi-clínica. Antes de paciente real: hospedagem HTTPS 24h, login/controle de acesso, banco gerenciado, backup automático, monitoramento, WABA/número da clínica, coexistência confirmada por escrito se a recepção continuar no app, templates aprovados, contrato/LGPD, retenção/exclusão, incidente e formalização fiscal. Nunca use QR não oficial.
