'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AgendaCheia, parseCsvAgenda } = require('../src/engine');
const { SimulatedAdapter, ManualWhatsAppAdapter, OfficialWhatsAppAdapter } = require('../src/adapters');
const http = require('node:http');
const crypto = require('node:crypto');
const { saveEngine } = require('../src/store');

const clinic = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'clinic.json'), 'utf8'));
const agendaCsv = fs.readFileSync(path.join(__dirname, '..', 'data', 'agenda.csv'), 'utf8');
const make = adapter => new AgendaCheia({ clinic, appointments: parseCsvAgenda(agendaCsv), adapter });

test('simulated: confirmação entra na outbox sem enviar de verdade', async () => {
  const e = make(new SimulatedAdapter());
  const r = await e.sendConfirmation('apt-001');
  assert.equal(r.sent, true);
  assert.equal(r.message.status, 'simulated_sent');
  assert.equal(e.appointments[0].status, 'aguardando_confirmacao');
});

test('idempotência: segunda confirmação igual é bloqueada', async () => {
  const e = make(new SimulatedAdapter());
  await e.sendConfirmation('apt-001');
  const r = await e.sendConfirmation('apt-001');
  assert.equal(r.sent, false);
  assert.equal(r.reason, 'duplicate');
});

test('manual: gera link wa.me com texto pronto e status pendente', async () => {
  const e = make(new ManualWhatsAppAdapter());
  const r = await e.sendConfirmation('apt-001');
  assert.equal(r.sent, true);
  assert.equal(r.message.status, 'manual_pending');
  assert.match(r.message.actionUrl, /^https:\/\/wa\.me\/5531999990001\?text=/);
  assert.match(decodeURIComponent(r.message.actionUrl), /Você confirma\?/);
});

test('official sem credenciais: não envia, não consome idempotência e permite tentar depois', async () => {
  const e = make(new OfficialWhatsAppAdapter());
  const r1 = await e.sendConfirmation('apt-001');
  assert.equal(r1.sent, false);
  assert.equal(r1.reason, 'not_configured');
  e.setAdapter(new SimulatedAdapter());
  const r2 = await e.sendConfirmation('apt-001');
  assert.equal(r2.sent, true);
});

test('trocar adaptador não muda regra: paciente confirma com 1', async () => {
  const e = make(new ManualWhatsAppAdapter());
  await e.sendConfirmation('apt-001');
  const r = await e.handleInbound({ from: '5531999990001', text: '1', at: new Date('2026-12-21T10:00:00-03:00') });
  assert.equal(r.action, 'confirmado');
  assert.equal(e.appointments[0].status, 'confirmado');
  assert.ok(r.actionUrl.startsWith('https://wa.me/'));
});

test('caso sensível passa para humano sem orientação clínica', async () => {
  const e = make(new SimulatedAdapter());
  const r = await e.handleInbound({ from: '5531999990001', text: 'estou com dor forte', at: new Date('2026-12-21T10:00:00-03:00') });
  assert.equal(r.action, 'handoff_sensivel');
  assert.match(r.reply, /equipe/);
});

test('pausa bloqueia envio e retomada libera', async () => {
  const e = make(new SimulatedAdapter());
  e.pause();
  assert.equal((await e.sendConfirmation('apt-001')).reason, 'paused');
  e.resume();
  assert.equal((await e.sendConfirmation('apt-001')).sent, true);
});

test('CSV inválido é recusado na construção', async () => {
  const bad = parseCsvAgenda('id;nome;telefone;profissional;data_hora;status;opt_in_marketing\nx;Teste;123;Dra;2026-12-21T10:00:00-03:00;agendado;sim');
  assert.throws(() => new AgendaCheia({ clinic, appointments: bad }), /telefone inválido/);
});

test('persistência JSON preserva outbox e idempotência', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenda-cheia-'));
  const file = path.join(dir, 'state.json');
  const e = make(new ManualWhatsAppAdapter());
  await e.sendConfirmation('apt-001');
  saveEngine(e, file);
  const loaded = AgendaCheia.loadState(file, new ManualWhatsAppAdapter());
  assert.equal(loaded.outbox.length, 1);
  assert.equal((await loaded.sendConfirmation('apt-001')).reason, 'duplicate');
});

test('relatório conta outbox por status', async () => {
  const e = make(new ManualWhatsAppAdapter());
  await e.sendConfirmation('apt-001');
  const r = e.monthlyReport();
  assert.equal(r.mensagensManuaisPendentes, 1);
  assert.equal(r.confirmacoesEnviadas, 1);
});

test('servidor local responde health e state', async () => {
  process.env.AGENDA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agenda-cheia-server-'));
  // copia sementes para o diretório temporário
  for (const f of ['clinic.json', 'agenda.csv']) {
    fs.copyFileSync(path.join(__dirname, '..', 'data', f), path.join(process.env.AGENDA_DATA_DIR, f));
  }
  delete require.cache[require.resolve('../server')];
  const { createServer } = require('../server');
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
    assert.equal(health.ok, true);
    const state = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
    assert.equal(state.appointments.length, 5);
    const action = await (await fetch(`http://127.0.0.1:${port}/api/actions/confirmacao`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'apt-001' })
    })).json();
    assert.equal(action.result.sent, true);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

const { validateCsvAgenda, validateBackup, CSV_TEMPLATE } = require('../src/engine');

test('CSV: relatório de erros por linha e campo', async () => {
  const csv = [
    'id;nome;telefone;profissional;data_hora;status;opt_in_marketing',
    'a1;Maria;123;Dra. Ana;2026-12-21T14:00:00-03:00;agendado;talvez',
    'a1;;5531999990002;;data-errada;inventado;sim',
    'a3;Curto;5531999990003'
  ].join('\n');
  const { errors } = validateCsvAgenda(csv);
  assert.ok(errors.some(e => e.line === 2 && e.field === 'telefone'));
  assert.ok(errors.some(e => e.line === 2 && e.field === 'opt_in_marketing'));
  assert.ok(errors.some(e => e.line === 3 && e.field === 'id'));
  assert.ok(errors.some(e => e.line === 3 && e.field === 'status'));
  assert.ok(errors.some(e => e.line === 4 && /colunas/.test(e.message)));
  assert.equal(validateCsvAgenda(CSV_TEMPLATE).errors.length, 0);
});

test('backup: exporta com checksum, restaura e recusa adulteração', async () => {
  const e = make(new SimulatedAdapter());
  await e.sendConfirmation('apt-001');
  const backup = e.exportBackup();
  assert.equal(validateBackup(backup).length, 0);
  const restored = AgendaCheia.fromBackup(structuredClone(backup), new SimulatedAdapter());
  assert.equal(restored.outbox.length, 1);
  assert.equal((await restored.sendConfirmation('apt-001')).reason, 'duplicate');
  const tampered = structuredClone(backup);
  tampered.state.appointments[0].patientName = 'Alterado';
  assert.ok(validateBackup(tampered).some(m => /checksum/.test(m)));
  assert.throws(() => AgendaCheia.fromBackup(tampered, new SimulatedAdapter()), /checksum/);
});

test('métricas do piloto: recuperado, pendências e tempo manual com premissa', async () => {
  const e = make(new ManualWhatsAppAdapter());
  await e.sendConfirmation('apt-001');
  e.markNoShow('apt-005');
  await e.sendNoShowRecovery('apt-005');
  const accepted = await e.handleInbound({ from: '5531999990005', text: 'sim, quero remarcar', at: new Date('2026-12-21T10:00:00-03:00') });
  assert.equal(accepted.action, 'recuperacao_aceita');
  const r = e.monthlyReport();
  assert.equal(r.faltas, 1);
  assert.equal(r.recuperacoesEnviadas, 1);
  assert.equal(r.recuperados, 1);
  assert.ok(r.pendencias >= 1);
  assert.ok(r.tempoManualEstimadoMin > 0);
  assert.match(r.tempoManualPremissa, /não economia comprovada/);
});

test('cancelamento e pendência assumida pela equipe', async () => {
  const e = make(new SimulatedAdapter());
  const first = e.appointments[0];
  e.markCancelled(first.id);
  assert.equal(first.status, 'cancelado');
  assert.equal(e.monthlyReport().cancelados, 1);
  await e.handleInbound({ from: first.phone, text: 'estou com dor forte', at: new Date('2026-12-21T10:00:00-03:00') });
  const pending = e.pendingRequests[e.pendingRequests.length - 1];
  assert.equal(pending.kind, 'sensivel');
  const resolved = e.resolvePendingRequest(pending);
  assert.equal(resolved.ok, true);
  assert.equal(e.pendingRequests.some(p => p.at === pending.at && p.kind === 'sensivel'), false);
  assert.equal(e.resolvePendingRequest(pending).ok, false);
});

test('painel: constantes maiúsculas usadas estão definidas e MSG_STATUS cobre adaptadores', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
  const referenced = new Set([...scripts.matchAll(/\b([A-Z][A-Z0-9_]{2,})\s*(?:\[|\.)/g)].map(m => m[1]));
  const defined = new Set([...scripts.matchAll(/\b(?:const|let|var)\s+([A-Z][A-Z0-9_]{2,})\b/g)].map(m => m[1]));
  const allowedGlobals = new Set(['JSON']);
  assert.deepEqual([...referenced].filter(name => !defined.has(name) && !allowedGlobals.has(name)), []);

  const adapters = fs.readFileSync(path.join(__dirname, '..', 'src', 'adapters.js'), 'utf8');
  const adapterStatuses = [...adapters.matchAll(/status:\s*'([^']+)'/g)].map(m => m[1]);
  const msgStatusBlock = html.match(/const MSG_STATUS=\{([\s\S]*?)\n\};/);
  assert.ok(msgStatusBlock, 'MSG_STATUS precisa estar definido no painel');
  for (const status of adapterStatuses) {
    assert.match(msgStatusBlock[1], new RegExp(`\\b${status}\\s*:`), `MSG_STATUS sem rótulo para ${status}`);
  }
});


test('official Meta falso: template com botões, texto 24h, erro sem vazar token', async () => {
  const calls = [];
  const fakeMeta = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      calls.push({ url: req.url, authorization: req.headers.authorization, body: JSON.parse(body) });
      if (calls.length === 3) {
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { code: 132000, message: 'template problem' } }));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ messages: [{ id: `wamid.fake-${calls.length}` }] }));
    });
  });
  await new Promise(resolve => fakeMeta.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = fakeMeta.address();
    const adapter = new OfficialWhatsAppAdapter({
      accessToken: 'token-falso-de-teste',
      phoneNumberId: '1234567890',
      graphBaseUrl: `http://127.0.0.1:${port}`,
      apiVersion: 'v22.0'
    });
    const e = make(adapter);
    const first = e.appointments[0];
    const sent = await e.sendConfirmation(first.id);
    assert.equal(sent.sent, true);
    assert.equal(sent.message.status, 'official_sent');
    assert.equal(sent.message.providerMessageId, 'wamid.fake-1');
    assert.equal(calls[0].url, '/v22.0/1234567890/messages');
    assert.equal(calls[0].authorization, 'Bearer token-falso-de-teste');
    assert.equal(calls[0].body.type, 'template');
    assert.equal(calls[0].body.template.name, 'agenda_confirmacao');
    assert.ok(calls[0].body.template.components.some(c => c.type === 'button' && c.parameters[0].payload === 'CONFIRM'));

    const reply = await e.handleInbound({ from: first.phone, payload: 'CONFIRM', at: new Date(first.startsAt) });
    assert.equal(reply.action, 'confirmado');
    assert.equal(calls[1].body.type, 'text');
    assert.match(calls[1].body.text.body, /confirmada/);

    const failed = await adapter.deliver({ to: first.phone, templateName: 'confirmacao', body: 'x', deliveryKind: 'template', templateVariables: [] });
    assert.equal(failed.accepted, false);
    assert.equal(failed.status, 'official_error');
    assert.doesNotMatch(JSON.stringify(failed), /token-falso/);
    assert.doesNotMatch(JSON.stringify(adapter.publicStatus()), /token-falso/);
  } finally {
    await new Promise(resolve => fakeMeta.close(resolve));
  }
});

test('webhook Meta: botão confirma, status entrega, duplicado ignora e humano pausa conversa', async () => {
  const e = make(new SimulatedAdapter());
  const first = e.appointments[0];
  await e.sendConfirmation(first.id);
  e.outbox[0].providerMessageId = 'wamid.status-1';
  const payload = {
    entry: [{ changes: [{ value: {
      statuses: [{ id: 'wamid.status-1', status: 'delivered', timestamp: '1766314800' }],
      messages: [{
        id: 'wamid.in-1', from: first.phone, timestamp: '1766314800', type: 'interactive',
        interactive: { type: 'button_reply', button_reply: { id: 'CONFIRM', title: 'Confirmo' } }
      }]
    } }] }]
  };
  const summary = await e.handleWhatsAppWebhook(payload);
  assert.equal(summary.statuses, 1);
  assert.equal(e.outbox[0].deliveryStatus, 'delivered');
  assert.equal(first.status, 'confirmado');
  const duplicate = await e.handleWhatsAppWebhook(payload);
  assert.equal(duplicate.duplicates, 1);

  const sensitive = await e.handleInbound({ from: first.phone, text: 'estou com dor forte', externalMessageId: 'wamid.in-2', at: new Date(first.startsAt) });
  assert.equal(sensitive.action, 'handoff_sensivel');
  assert.equal(e.pausedConversations.has(first.phone), true);
  const whilePaused = await e.handleInbound({ from: first.phone, text: '1', externalMessageId: 'wamid.in-3', at: new Date(first.startsAt) });
  assert.equal(whilePaused.action, 'conversa_pausada_humano');
  assert.equal(whilePaused.reply, null);
});

test('scheduler oficial: confirma, lembra, falta/recupera e avalia com relógio injetável', async () => {
  const adapter = new OfficialWhatsAppAdapter({
    accessToken: 'token-falso',
    phoneNumberId: '123',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.${Math.random()}` }] }) })
  });
  const e = make(adapter);
  const first = e.appointments[0];
  const starts = Date.parse(first.startsAt);
  let result = await e.runAutomation(new Date(starts - 24 * 3600000));
  assert.equal(result.ok, true);
  assert.ok(result.actions.some(a => a.kind === 'confirmacao' && a.appointmentId === first.id && a.result.sent));
  assert.equal(first.status, 'aguardando_confirmacao');

  result = await e.runAutomation(new Date(starts - 2 * 3600000));
  assert.ok(result.actions.some(a => a.kind === 'lembrete' && a.appointmentId === first.id && a.result.sent));

  result = await e.runAutomation(new Date(starts + 31 * 60000), { autoMarkNoShow: true });
  assert.equal(first.status, 'recuperacao_enviada');
  assert.ok(result.actions.some(a => a.kind === 'marcar_falta' && a.appointmentId === first.id));
  assert.ok(result.actions.some(a => a.kind === 'recuperacao' && a.appointmentId === first.id && a.result.sent));

  const second = e.appointments[1];
  second.optInMarketing = true;
  e.markCompleted(second.id, new Date(starts));
  result = await e.runAutomation(new Date(starts + 3 * 3600000));
  assert.ok(result.actions.some(a => a.kind === 'avaliacao' && a.appointmentId === second.id && a.result.sent));
  assert.equal(second.status, 'avaliacao_solicitada');
});

test('webhook HTTP: verificação GET e assinatura HMAC POST', async () => {
  const oldVerify = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
  const oldSecret = process.env.WHATSAPP_APP_SECRET;
  process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = 'verify-falso';
  process.env.WHATSAPP_APP_SECRET = 'secret-falso';
  process.env.AGENDA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agenda-cheia-webhook-'));
  for (const f of ['clinic.json', 'agenda.csv']) {
    fs.copyFileSync(path.join(__dirname, '..', 'data', f), path.join(process.env.AGENDA_DATA_DIR, f));
  }
  delete require.cache[require.resolve('../server')];
  const { createServer } = require('../server');
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const challenge = await (await fetch(`http://127.0.0.1:${port}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-falso&hub.challenge=abc123`)).text();
    assert.equal(challenge, 'abc123');
    const payload = JSON.stringify({ entry: [] });
    const signature = 'sha256=' + crypto.createHmac('sha256', 'secret-falso').update(payload).digest('hex');
    const ok = await fetch(`http://127.0.0.1:${port}/webhooks/whatsapp`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature }, body: payload
    });
    assert.equal(ok.status, 200);
    const bad = await fetch(`http://127.0.0.1:${port}/webhooks/whatsapp`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=errada' }, body: payload
    });
    assert.equal(bad.status, 401);
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (oldVerify === undefined) delete process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN; else process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = oldVerify;
    if (oldSecret === undefined) delete process.env.WHATSAPP_APP_SECRET; else process.env.WHATSAPP_APP_SECRET = oldSecret;
  }
});

test('recepção premium: progresso, tranquilidade e erro junto do campo', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(html, /task-progress/);
  assert.match(html, /Sem pressa/);
  assert.match(html, /rescheduleError/);
  assert.match(html, /Algo está errado/);
  assert.match(html, /Não sei o que fazer/);
});
