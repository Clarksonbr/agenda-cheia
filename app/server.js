'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { AgendaCheia, validateCsvAgenda, validateBackup, CSV_TEMPLATE } = require('./src/engine');
const { createAdapter } = require('./src/adapters');
const { loadOrSeed, saveEngine } = require('./src/store');
const { startScheduler } = require('./src/scheduler');

const ROOT = __dirname;
const DATA_DIR = process.env.AGENDA_DATA_DIR || path.join(ROOT, 'data');
const PORT = Number(process.env.PORT || 3210);
const HOST = process.env.HOST || '127.0.0.1'; // só local por padrão: não expor na rede
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
if (!LOOPBACK_HOSTS.has(HOST) && process.env.AGENDA_ALLOW_NONLOCAL !== '1') {
  throw new Error(`HOST=${HOST} recusado: este painel local não tem login nem HTTPS. Use 127.0.0.1. Só defina AGENDA_ALLOW_NONLOCAL=1 após revisão de segurança.`);
}

let { engine, stateFile } = loadOrSeed({ dataDir: DATA_DIR, adapterName: process.env.AGENDA_ADAPTER || 'simulated' });
const persist = () => saveEngine(engine, stateFile);
const scheduler = startScheduler({ getEngine: () => engine, persist });

const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'"
};
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS });
  res.end(body);
}
function isAllowedLocalPost(req) {
  const contentType = String(req.headers['content-type'] || '');
  if (!contentType.toLowerCase().startsWith('application/json')) return false;
  const origin = req.headers.origin;
  if (!origin) return true; // curl/testes locais; navegador sempre manda Origin em POST
  try {
    const parsed = new URL(origin);
    return LOOPBACK_HOSTS.has(parsed.hostname) && parsed.host === req.headers.host;
  } catch { return false; }
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    let rejected = false;
    req.on('data', chunk => {
      data += chunk;
      if (!rejected && data.length > 2_000_000) { rejected = true; reject(new Error('Corpo grande demais (limite local: 2 MB)')); req.destroy(); }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch { reject(new Error('JSON inválido')); }
    });
    req.on('error', reject);
  });
}
function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 2_000_000) { reject(new Error('Corpo grande demais (limite: 2 MB)')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function validWebhookSignature(req, rawBody) {
  const secret = process.env.WHATSAPP_APP_SECRET || '';
  if (!secret) return true; // tarefa: validar quando app secret estiver configurado
  const provided = String(req.headers['x-hub-signature-256'] || '');
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function publicState() {
  return {
    clinic: { id: engine.clinic.id, name: engine.clinic.name, city: engine.clinic.city, paused: engine.clinic.paused, pausedFlows: engine.clinic.pausedFlows || [] },
    adapter: {
      name: engine.adapter.name,
      label: engine.adapter.label,
      ...(typeof engine.adapter.publicStatus === 'function' ? engine.adapter.publicStatus() : {})
    },
    automation: scheduler.publicStatus(engine),
    appointments: engine.appointments,
    reception: engine.receptionList(),
    outbox: engine.outbox.slice(-100).reverse(),
    pendingRequests: engine.pendingRequests,
    logs: engine.logs.slice(-100).reverse(),
    report: engine.monthlyReport()
  };
}

const ACTIONS = {
  confirmacao: id => engine.sendConfirmation(id),
  lembrete: id => engine.sendDayReminder(id),
  faltou: id => ({ ok: true, appointment: engine.markNoShow(id) }),
  recuperacao: id => engine.sendNoShowRecovery(id),
  concluido: id => ({ ok: true, appointment: engine.markCompleted(id) }),
  avaliacao: id => engine.sendReviewRequest(id),
  cancelado: id => ({ ok: true, appointment: engine.markCancelled(id) })
};

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname === '/webhooks/whatsapp' && req.method === 'GET') {
      const mode = url.searchParams.get('hub.mode');
      const token = url.searchParams.get('hub.verify_token');
      const challenge = url.searchParams.get('hub.challenge') || '';
      const expected = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '';
      if (mode === 'subscribe' && expected && token === expected) {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
        return res.end(challenge);
      }
      return sendJson(res, 403, { error: 'Verificação do webhook recusada.' });
    }
    if (url.pathname === '/webhooks/whatsapp' && req.method === 'POST') {
      const rawBody = await readRawBody(req);
      if (!validWebhookSignature(req, rawBody)) {
        return sendJson(res, 401, { error: 'Assinatura do webhook inválida.' });
      }
      let payload;
      try { payload = JSON.parse(rawBody.toString('utf8') || '{}'); }
      catch { return sendJson(res, 400, { error: 'JSON inválido no webhook.' }); }
      const summary = await engine.handleWhatsAppWebhook(payload);
      persist();
      return sendJson(res, 200, { ok: true, summary });
    }
    if (req.method === 'POST' && !isAllowedLocalPost(req)) {
      return sendJson(res, 403, { error: 'POST recusado: use o painel local em 127.0.0.1 com JSON. Proteção básica contra páginas externas chamando este servidor.' });
    }
    if (req.method === 'GET' && url.pathname === '/') {
      const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS });
      return res.end(html);
    }
    if (req.method === 'GET' && url.pathname === '/api/state') return sendJson(res, 200, publicState());
    if (req.method === 'GET' && url.pathname === '/api/report') return sendJson(res, 200, engine.monthlyReport());
    if (req.method === 'GET' && url.pathname === '/api/health') return sendJson(res, 200, { ok: true, adapter: engine.adapter.name });

    if (req.method === 'GET' && url.pathname === '/api/template.csv') {
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="modelo-agenda.csv"', ...SECURITY_HEADERS });
      return res.end('\uFEFF' + CSV_TEMPLATE);
    }
    if (req.method === 'GET' && url.pathname === '/api/backup') {
      const backup = engine.exportBackup();
      const stamp = backup.exportedAt.replace(/[:.]/g, '-');
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="agenda-cheia-backup-${stamp}.json"`, ...SECURITY_HEADERS });
      return res.end(JSON.stringify(backup, null, 2));
    }
    if (req.method === 'POST' && url.pathname === '/api/validate-csv') {
      const { csv } = await readBody(req);
      const result = validateCsvAgenda(csv || '');
      return sendJson(res, result.errors.length ? 422 : 200, { ok: !result.errors.length, total: result.appointments.length, errors: result.errors });
    }
    if (req.method === 'POST' && url.pathname === '/api/restore') {
      const { backup, confirm } = await readBody(req);
      if (confirm !== true) return sendJson(res, 400, { error: 'Restauração exige confirm=true. Ela substitui o estado atual após salvar uma cópia de segurança local.' });
      const errors = validateBackup(backup);
      if (errors.length) return sendJson(res, 422, { error: 'Backup inválido; nada foi restaurado', errors });
      const safetyDir = path.join(DATA_DIR, 'backups');
      fs.mkdirSync(safetyDir, { recursive: true });
      const safetyFile = path.join(safetyDir, `antes-da-restauracao-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
      fs.writeFileSync(safetyFile, JSON.stringify(engine.exportBackup(), null, 2), { mode: 0o600 });
      engine = AgendaCheia.fromBackup(backup, engine.adapter);
      engine.log('backup_restored', { exportedAt: backup.exportedAt });
      persist();
      return sendJson(res, 200, { ok: true, restoredExportedAt: backup.exportedAt, safetyBackup: path.basename(safetyFile), state: publicState() });
    }
    if (req.method === 'POST' && url.pathname === '/api/import-csv') {
      const { csv } = await readBody(req);
      if (!csv) return sendJson(res, 400, { error: 'Envie { csv } com cabeçalho id;nome;telefone;profissional;data_hora;status;opt_in_marketing' });
      const { appointments, errors } = validateCsvAgenda(csv);
      if (errors.length) return sendJson(res, 422, { error: 'Agenda inválida; nada foi importado', errors });
      engine.appointments = appointments;
      engine.log('agenda_imported', { total: appointments.length });
      persist();
      return sendJson(res, 200, { ok: true, total: appointments.length, state: publicState() });
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/actions/')) {
      const action = url.pathname.split('/').pop();
      const fn = ACTIONS[action];
      if (!fn) return sendJson(res, 404, { error: `Ação desconhecida: ${action}` });
      const { id } = await readBody(req);
      const result = await fn(id);
      persist();
      return sendJson(res, 200, { ok: true, result, state: publicState() });
    }
    if (req.method === 'POST' && url.pathname === '/api/pending/resolve') {
      const result = engine.resolvePendingRequest(await readBody(req));
      persist();
      return sendJson(res, result.ok ? 200 : 404, { ...result, state: publicState() });
    }
    if (req.method === 'POST' && url.pathname === '/api/reschedule') {
      const { id, newStartsAt } = await readBody(req);
      const result = await engine.receptionReschedule(id, newStartsAt);
      persist();
      return sendJson(res, result.ok ? 200 : 409, { ...result, state: publicState() });
    }
    if (req.method === 'POST' && url.pathname === '/api/inbound') {
      const body = await readBody(req);
      const result = await engine.handleInbound(body);
      persist();
      return sendJson(res, 200, { ok: true, result, state: publicState() });
    }
    if (req.method === 'POST' && (url.pathname === '/api/pause' || url.pathname === '/api/resume')) {
      const { flow } = await readBody(req);
      if (url.pathname === '/api/pause') engine.pause(flow || null); else engine.resume(flow || null);
      persist();
      return sendJson(res, 200, { ok: true, state: publicState() });
    }
    if (req.method === 'POST' && url.pathname === '/api/automation/run') {
      const result = await scheduler.tick();
      if (result.ok) persist();
      return sendJson(res, result.ok ? 200 : 409, { ...result, state: publicState() });
    }
    if (req.method === 'POST' && url.pathname === '/api/adapter') {
      const { name } = await readBody(req);
      if (!['simulated', 'manual', 'official'].includes(name)) return sendJson(res, 400, { error: 'Adaptador deve ser simulated, manual ou official' });
      engine.setAdapter(createAdapter(name));
      persist();
      return sendJson(res, 200, { ok: true, adapter: engine.adapter.name, warning: name === 'official' && !engine.adapter.isConfigured() ? 'Automático oficial desligado: configure WHATSAPP_ACCESS_TOKEN e WHATSAPP_PHONE_NUMBER_ID no servidor. Nenhuma mensagem será enviada.' : null, state: publicState() });
    }
    if (req.method === 'POST' && url.pathname === '/api/reset-demo') {
      const state = path.join(DATA_DIR, 'state.json');
      if (fs.existsSync(state)) fs.unlinkSync(state);
      ({ engine, stateFile } = loadOrSeed({ dataDir: DATA_DIR, adapterName: engine.adapter.name }));
      return sendJson(res, 200, { ok: true, state: publicState() });
    }
    return sendJson(res, 404, { error: 'Rota não encontrada' });
  } catch (err) {
    return sendJson(res, 500, { error: err.message });
  }
}

function createServer() {
  return http.createServer(handle);
}

if (require.main === module) {
  createServer().listen(PORT, HOST, () => {
    console.log(`Agenda Cheia local em http://${HOST}:${PORT} (adaptador: ${engine.adapter.name})`);
    console.log('Modos: simulated não envia; manual gera wa.me; official só envia com token/número Meta configurados no servidor.');
    console.log(`Scheduler automático: ${scheduler.enabled ? 'ligado' : 'desligado (AGENDA_SCHEDULER_ENABLED=1 para ligar)'}.`);
    console.log('AVISO: painel local sem login. Não exponha na internet nem na rede sem autenticação, HTTPS e revisão de segurança.');
  });
}

module.exports = { createServer, scheduler };
