'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { SimulatedAdapter } = require('./adapters');

const SENSITIVE = ['dor', 'urgência', 'urgencia', 'emergência', 'emergencia', 'sangramento', 'febre', 'exame', 'receita', 'remédio', 'remedio', 'sintoma', 'inchaço', 'inchaco'];
const HUMAN = ['humano', 'recepção', 'recepcao', 'atendente', 'falar com a clínica', 'falar com a clinica'];

function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '');
}
function validatePhone(phone) {
  const d = normalizePhone(phone);
  // Brasil: 55 + DDD (11-99) + 9 + 8 dígitos (celular) OU 55+DDD+8 (fixo)
  return /^55[1-9][0-9](9\d{8}|\d{8})$/.test(d);
}
function fmtDate(iso) {
  const d = new Date(iso);
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
}
function fmtTime(iso) {
  const d = new Date(iso);
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
}
function renderTemplate(text, vars) {
  return String(text).replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (!(key in vars)) throw new Error(`Variável ausente no template: ${key}`);
    return String(vars[key]);
  });
}
const CSV_COLUMNS = ['id', 'nome', 'telefone', 'profissional', 'data_hora', 'status', 'opt_in_marketing'];
const CSV_TEMPLATE = [
  CSV_COLUMNS.join(';'),
  'apt-001;Maria Exemplo;5531999990001;Dra. Ana Modelo;2026-12-21T14:00:00-03:00;agendado;sim',
  'apt-002;João Exemplo;5531999990002;Dra. Ana Modelo;2026-12-21T15:00:00-03:00;agendado;nao'
].join('\n') + '\n';
const ALLOWED_STATUSES = ['agendado', 'aguardando_confirmacao', 'confirmado', 'remarcar_solicitado', 'reagendado', 'faltou', 'recuperacao_enviada', 'concluido', 'avaliacao_solicitada', 'handoff', 'cancelado'];

function parseCsvAgenda(csv) {
  return validateCsvAgenda(csv).appointments;
}

/**
 * Valida CSV linha a linha sem importar nada.
 * Retorna appointments (linhas estruturalmente legíveis) e errors [{line, field, message}].
 * Linha 1 é o cabeçalho; primeira consulta é a linha 2.
 */
function validateCsvAgenda(csv) {
  const errors = [];
  const appointments = [];
  if (typeof csv !== 'string' || !csv.trim()) {
    return { appointments, errors: [{ line: 1, field: null, message: 'CSV vazio. Baixe o modelo e preencha uma consulta por linha.' }] };
  }
  const rawLines = csv.replace(/^\uFEFF/, '').split(/\r?\n/);
  const cols = (rawLines[0] || '').split(';').map(s => s.trim());
  if (cols.join(';') !== CSV_COLUMNS.join(';')) {
    errors.push({ line: 1, field: 'cabecalho', message: `Cabeçalho deve ser exatamente: ${CSV_COLUMNS.join(';')}` });
    return { appointments, errors };
  }
  const seenIds = new Map();
  const seenPatientSlot = new Map();
  const seenProfessionalSlot = new Map();
  let dataRows = 0;
  rawLines.slice(1).forEach((line, index) => {
    const lineNumber = index + 2;
    if (!line.trim()) return;
    dataRows += 1;
    const vals = line.split(';');
    if (vals.length !== CSV_COLUMNS.length) {
      errors.push({ line: lineNumber, field: null, message: `Esperadas ${CSV_COLUMNS.length} colunas separadas por ponto e vírgula; encontradas ${vals.length}.` });
      return;
    }
    const row = Object.fromEntries(cols.map((c, i) => [c, (vals[i] || '').trim()]));
    const optRaw = (row.opt_in_marketing || '').toLowerCase();
    const optInMarketing = ['sim', 'true', '1'].includes(optRaw);
    if (!['sim', 'true', '1', 'nao', 'não', 'false', '0', ''].includes(optRaw)) {
      errors.push({ line: lineNumber, field: 'opt_in_marketing', message: `Valor inválido "${row.opt_in_marketing}"; use sim ou nao.` });
    }
    const appointment = {
      id: row.id, patientName: row.nome, phone: row.telefone, professional: row.profissional,
      startsAt: row.data_hora, status: row.status || 'agendado', optInMarketing
    };
    appointments.push(appointment);
    if (!appointment.id) errors.push({ line: lineNumber, field: 'id', message: 'ID ausente.' });
    else if (seenIds.has(appointment.id)) errors.push({ line: lineNumber, field: 'id', message: `ID duplicado "${appointment.id}" (já usado na linha ${seenIds.get(appointment.id)}).` });
    else seenIds.set(appointment.id, lineNumber);
    if (!appointment.patientName) errors.push({ line: lineNumber, field: 'nome', message: 'Nome ausente.' });
    if (!validatePhone(appointment.phone)) errors.push({ line: lineNumber, field: 'telefone', message: `Telefone inválido "${appointment.phone}"; use 55 + DDD + número, só dígitos.` });
    if (!appointment.professional) errors.push({ line: lineNumber, field: 'profissional', message: 'Profissional ausente.' });
    if (Number.isNaN(Date.parse(appointment.startsAt))) errors.push({ line: lineNumber, field: 'data_hora', message: `Data/hora inválida "${appointment.startsAt}"; exemplo: 2026-12-21T14:00:00-03:00.` });
    if (!ALLOWED_STATUSES.includes(appointment.status)) errors.push({ line: lineNumber, field: 'status', message: `Status inválido "${appointment.status}"; permitidos: ${ALLOWED_STATUSES.join(', ')}.` });
    const patientKey = `${normalizePhone(appointment.phone)}|${appointment.startsAt}`;
    if (seenPatientSlot.has(patientKey)) errors.push({ line: lineNumber, field: 'telefone', message: `Mesmo paciente e horário da linha ${seenPatientSlot.get(patientKey)}.` });
    else seenPatientSlot.set(patientKey, lineNumber);
    const professionalKey = `${appointment.professional.toLowerCase()}|${appointment.startsAt}`;
    if (appointment.professional && seenProfessionalSlot.has(professionalKey)) errors.push({ line: lineNumber, field: 'profissional', message: `Profissional com dois pacientes no mesmo horário da linha ${seenProfessionalSlot.get(professionalKey)}.` });
    else if (appointment.professional) seenProfessionalSlot.set(professionalKey, lineNumber);
  });
  if (!dataRows) errors.push({ line: 2, field: null, message: 'Nenhuma consulta encontrada abaixo do cabeçalho.' });
  return { appointments, errors };
}
function validateAppointments(appointments) {
  const errors = [];
  const seenPatientSlot = new Set();
  const seenProfessionalSlot = new Set();
  const seenIds = new Set();
  for (const a of appointments) {
    if (!a.id || seenIds.has(a.id)) errors.push(`ID duplicado ou ausente: ${a.id || '(sem id)'}`);
    seenIds.add(a.id);
    if (!a.patientName) errors.push(`${a.id}: nome ausente`);
    if (!a.professional) errors.push(`${a.id}: profissional ausente`);
    if (!ALLOWED_STATUSES.includes(a.status || 'agendado')) errors.push(`${a.id}: status inválido ${a.status}`);
    if (!validatePhone(a.phone)) errors.push(`${a.id}: telefone inválido ${a.phone}`);
    if (Number.isNaN(Date.parse(a.startsAt))) errors.push(`${a.id}: data inválida ${a.startsAt}`);
    const pKey = `${normalizePhone(a.phone)}|${a.startsAt}`;
    if (seenPatientSlot.has(pKey)) errors.push(`${a.id}: paciente duplicado no mesmo horário`);
    seenPatientSlot.add(pKey);
    const profKey = `${a.professional}|${a.startsAt}`;
    if (seenProfessionalSlot.has(profKey)) errors.push(`${a.id}: profissional com dois pacientes no mesmo horário`);
    seenProfessionalSlot.add(profKey);
  }
  return errors;
}


function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}
function backupChecksum(payload) {
  const { checksumSha256, ...unsigned } = payload;
  return crypto.createHash('sha256').update(stableStringify(unsigned)).digest('hex');
}
function validateBackupState(state) {
  const errors = [];
  if (!state || typeof state !== 'object' || Array.isArray(state)) return ['state ausente ou não é objeto'];
  if (!state.clinic || typeof state.clinic !== 'object') errors.push('clinic ausente');
  else {
    if (!state.clinic.id) errors.push('clinic.id ausente');
    if (!state.clinic.name) errors.push('clinic.name ausente');
    if (!state.clinic.templates || typeof state.clinic.templates !== 'object') errors.push('clinic.templates ausente');
    if (!state.clinic.businessHours || !Array.isArray(state.clinic.businessHours.days)) errors.push('clinic.businessHours inválido');
  }
  if (!Array.isArray(state.appointments)) errors.push('appointments deve ser uma lista');
  else errors.push(...validateAppointments(state.appointments));
  for (const field of ['sentKeys', 'outbox', 'logs', 'pendingRequests', 'processedInboundIds', 'pausedConversations']) {
    if (state[field] !== undefined && !Array.isArray(state[field])) errors.push(`${field} deve ser uma lista`);
  }
  if (state.unknownAttempts !== undefined && (typeof state.unknownAttempts !== 'object' || Array.isArray(state.unknownAttempts))) {
    errors.push('unknownAttempts deve ser um objeto');
  }
  return errors;
}
function validateBackup(backup) {
  const errors = [];
  if (!backup || typeof backup !== 'object' || Array.isArray(backup)) return ['backup não é um objeto JSON'];
  if (backup.app !== 'agenda-cheia-app') errors.push('app deve ser "agenda-cheia-app"');
  if (backup.schemaVersion !== 1) errors.push('schemaVersion não suportada (esperada: 1)');
  if (!backup.exportedAt || Number.isNaN(Date.parse(backup.exportedAt))) errors.push('exportedAt inválido');
  if (!backup.checksumSha256) errors.push('checksumSha256 ausente');
  else if (backup.checksumSha256 !== backupChecksum(backup)) errors.push('checksumSha256 não confere: arquivo alterado ou corrompido');
  errors.push(...validateBackupState(backup.state));
  return errors;
}

class AgendaCheia {
  constructor({ clinic, appointments, adapter }) {
    const errors = validateAppointments(appointments);
    if (errors.length) throw new Error('Agenda inválida:\n- ' + errors.join('\n- '));
    this.clinic = structuredClone(clinic);
    this.appointments = structuredClone(appointments);
    this.adapter = adapter || new SimulatedAdapter();
    this.sentKeys = new Set();
    this.outbox = [];       // fila de saída: simulada, manual pendente ou oficial futura
    this.logs = [];         // auditoria sem conteúdo sensível
    this.pendingRequests = []; // pedidos fora de horário / handoff
    this.unknownAttempts = new Map();
    this.processedInboundIds = new Set(); // dedupe de webhook Meta
    this.pausedConversations = new Set(); // humano assumiu: automação cala
    this.lastAutomationRun = null;
  }
  setAdapter(adapter) {
    this.adapter = adapter;
    this.log('adapter_changed', { adapter: adapter.name });
  }
  async dispatch(message) {
    const result = await this.adapter.deliver(message);
    const entry = {
      ...message,
      adapter: this.adapter.name,
      status: result.status,
      provider: result.provider || this.adapter.name,
      providerMessageId: result.providerMessageId || null,
      deliveryStatus: result.status === 'official_sent' ? 'sent' : null,
      errorCode: result.errorCode || null,
      actionUrl: result.actionUrl || null,
      simulated: Boolean(result.simulated),
      queuedAt: new Date().toISOString()
    };
    this.outbox.push(entry);
    this.log('message_dispatched', { templateName: message.templateName, flow: message.flow, adapter: this.adapter.name, status: result.status });
    return { ...result, message: entry };
  }
  log(type, detail = {}) {
    this.logs.push({ at: new Date().toISOString(), type, ...detail });
  }
  varsFor(a) {
    return {
      nome: a.patientName.split(' ')[0], clinica: this.clinic.name,
      data: fmtDate(a.startsAt), hora: fmtTime(a.startsAt),
      profissional: a.professional, linkAvaliacao: this.clinic.googleReviewUrl
    };
  }
  findByPhone(phone) {
    const d = normalizePhone(phone);
    return this.appointments.filter(a => normalizePhone(a.phone) === d)
      .sort((x, y) => Date.parse(x.startsAt) - Date.parse(y.startsAt));
  }
  nextAppointment(phone) {
    const list = this.findByPhone(phone);
    return list.find(a => ['agendado', 'aguardando_confirmacao', 'confirmado', 'remarcar_solicitado', 'faltou', 'recuperacao_enviada'].includes(a.status)) || list[0] || null;
  }
  isPaused(flow) {
    return this.clinic.paused || (this.clinic.pausedFlows || []).includes(flow);
  }
  pause(flow) {
    if (!flow) { this.clinic.paused = true; this.log('clinic_paused'); }
    else { this.clinic.pausedFlows = [...new Set([...(this.clinic.pausedFlows || []), flow])]; this.log('flow_paused', { flow }); }
  }
  resume(flow) {
    if (!flow) { this.clinic.paused = false; this.log('clinic_resumed'); }
    else { this.clinic.pausedFlows = (this.clinic.pausedFlows || []).filter(f => f !== flow); this.log('flow_resumed', { flow }); }
  }
  /**
   * Envia (simula) template com idempotência.
   * key padrão: clinica|agendamento|template|dataConsulta -> disparo repetido é bloqueado.
   */
  async sendTemplate(appointment, templateName, flow, opts = {}) {
    if (this.isPaused(flow)) {
      this.log('send_blocked_paused', { appointmentId: appointment.id, templateName, flow });
      return { sent: false, reason: 'paused', flow };
    }
    const key = opts.idempotencyKey || `${this.clinic.id}|${appointment.id}|${templateName}|${appointment.startsAt}`;
    if (this.sentKeys.has(key)) {
      this.log('duplicate_blocked', { appointmentId: appointment.id, templateName });
      return { sent: false, reason: 'duplicate', idempotencyKey: key };
    }
    const tpl = this.clinic.templates[templateName];
    if (!tpl) throw new Error(`Template inexistente: ${templateName}`);
    const vars = this.varsFor(appointment);
    const body = renderTemplate(tpl, vars);
    const buttons = {
      confirmacao: [
        { payload: 'CONFIRM', title: 'Confirmo' },
        { payload: 'RESCHEDULE', title: 'Remarcar' },
        { payload: 'HUMAN', title: 'Falar com a clínica' }
      ],
      recuperacao_falta: [
        { payload: 'RESCHEDULE', title: 'Quero remarcar' },
        { payload: 'HUMAN', title: 'Falar com a clínica' }
      ]
    }[templateName] || [];
    const msg = {
      to: normalizePhone(appointment.phone), appointmentId: appointment.id, templateName, flow, body,
      idempotencyKey: key, deliveryKind: 'template', buttons,
      templateVariables: [vars.nome, vars.clinica, vars.data, vars.hora, vars.profissional].filter(v => v !== undefined)
    };
    const result = await this.dispatch(msg);
    if (!result.accepted) {
      this.log('send_not_accepted', { appointmentId: appointment.id, templateName, status: result.status });
      return { sent: false, reason: result.status, detail: result.reason || null, message: result.message };
    }
    this.sentKeys.add(key);
    return { sent: true, message: result.message };
  }
  async sendConfirmation(id) {
    const a = this.mustFind(id);
    const r = await this.sendTemplate(a, 'confirmacao', 'confirmacao');
    if (r.sent && a.status === 'agendado') a.status = 'aguardando_confirmacao';
    return r;
  }
  async sendDayReminder(id) {
    const a = this.mustFind(id);
    return this.sendTemplate(a, 'lembrete_dia', 'lembrete');
  }
  markNoShow(id) {
    const a = this.mustFind(id);
    a.status = 'faltou';
    this.log('marked_no_show', { appointmentId: id });
    return a;
  }
  async sendNoShowRecovery(id) {
    const a = this.mustFind(id);
    if (a.status !== 'faltou') return { sent: false, reason: 'not_no_show', status: a.status };
    const r = await this.sendTemplate(a, 'recuperacao_falta', 'recuperacao');
    if (r.sent) a.status = 'recuperacao_enviada';
    return r;
  }
  markCancelled(id) {
    const a = this.mustFind(id);
    a.status = 'cancelado';
    this.log('marked_cancelled', { appointmentId: id });
    return a;
  }
  /** Recepção/equipe assumiu uma pendência (humano, sensível, fora do horário). */
  resolvePendingRequest({ phone, kind, at, appointmentId } = {}) {
    const idx = this.pendingRequests.findIndex(p =>
      p.phone === phone && p.kind === kind && p.at === at &&
      (p.appointmentId || null) === (appointmentId || null));
    if (idx < 0) return { ok: false, reason: 'not_found' };
    const [removed] = this.pendingRequests.splice(idx, 1);
    if (!this.pendingRequests.some(p => p.phone === removed.phone && ['humano', 'sensivel', 'desconhecido'].includes(p.kind))) {
      this.pausedConversations.delete(removed.phone);
    }
    this.log('pending_resolved', { appointmentId: removed.appointmentId, kind: removed.kind });
    return { ok: true, resolved: removed };
  }
  markCompleted(id, now = new Date()) {
    const a = this.mustFind(id);
    a.status = 'concluido';
    a.completedAt = new Date(now).toISOString();
    this.log('marked_completed', { appointmentId: id });
    return a;
  }
  async sendReviewRequest(id) {
    const a = this.mustFind(id);
    if (a.status !== 'concluido') return { sent: false, reason: 'not_completed', status: a.status };
    if (!a.optInMarketing) { this.log('review_blocked_no_optin', { appointmentId: id }); return { sent: false, reason: 'no_optin' }; }
    const r = await this.sendTemplate(a, 'avaliacao', 'avaliacao');
    if (r.sent) a.status = 'avaliacao_solicitada';
    return r;
  }
  mustFind(id) {
    const a = this.appointments.find(x => x.id === id);
    if (!a) throw new Error(`Agendamento não encontrado: ${id}`);
    return a;
  }
  isBusinessHours(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(date);
    const weekday = parts.find(p => p.type === 'weekday').value;
    const hour = Number(parts.find(p => p.type === 'hour').value) % 24;
    const dayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const { open, close, days } = this.clinic.businessHours;
    return days.includes(dayMap[weekday]) && hour >= open && hour < close;
  }
  /**
   * Simula webhook de mensagem recebida (botão ou texto).
   * payload: { from, type:'button'|'text', payload?, text?, at? }
   */
  async handleInbound({ from, type = 'text', payload = '', text = '', at = new Date(), externalMessageId = null }) {
    const phone = normalizePhone(from);
    const a = this.nextAppointment(phone);
    const raw = String(payload || text || '').trim();
    const lower = raw.toLowerCase();
    if (externalMessageId && this.processedInboundIds.has(externalMessageId)) {
      return { action: 'duplicado_ignorado', reply: null, appointmentId: a ? a.id : null, duplicate: true };
    }
    if (externalMessageId) this.processedInboundIds.add(externalMessageId);
    const reply = async (body, action, extra = {}) => {
      const msg = { to: phone, appointmentId: a ? a.id : null, templateName: 'resposta', flow: action, body, idempotencyKey: null, deliveryKind: 'text' };
      const dispatched = await this.dispatch(msg);
      this.log('inbound_handled', { appointmentId: a ? a.id : null, action });
      return { action, reply: body, appointmentId: a ? a.id : null, deliveryStatus: dispatched.status, actionUrl: dispatched.actionUrl || null, ...extra };
    };
    if (lower === 'sair' || lower === 'parar') {
      if (a) a.optInMarketing = false;
      const body = renderTemplate(this.clinic.templates.opt_out, a ? this.varsFor(a) : { clinica: this.clinic.name });
      return reply(body, 'opt_out');
    }
    if (this.pausedConversations.has(phone)) {
      this.log('inbound_while_human_paused', { appointmentId: a ? a.id : null });
      return { action: 'conversa_pausada_humano', reply: null, appointmentId: a ? a.id : null, paused: true };
    }
    // Caso sensível vem antes de tudo: nunca orientar clinicamente.
    if (SENSITIVE.some(k => lower.includes(k))) {
      if (a) a.status = 'handoff';
      this.pausedConversations.add(phone); this.pendingRequests.push({ phone, kind: 'sensivel', at: new Date(at).toISOString(), appointmentId: a ? a.id : null });
      const body = renderTemplate(this.clinic.templates.handoff, a ? this.varsFor(a) : { clinica: this.clinic.name });
      return reply(body, 'handoff_sensivel');
    }
    if (HUMAN.some(k => lower.includes(k)) || raw === '3' || payload === 'HUMAN') {
      if (a) a.status = 'handoff';
      this.pausedConversations.add(phone); this.pendingRequests.push({ phone, kind: 'humano', at: new Date(at).toISOString(), appointmentId: a ? a.id : null });
      const body = renderTemplate(this.clinic.templates.handoff, a ? this.varsFor(a) : { clinica: this.clinic.name });
      return reply(body, 'handoff_humano');
    }
    if (!this.isBusinessHours(new Date(at)) && !(raw === '1' || payload === 'CONFIRM' || raw === '2' || payload === 'RESCHEDULE')) {
      this.pendingRequests.push({ phone, kind: 'fora_horario', at: new Date(at).toISOString(), appointmentId: a ? a.id : null });
      const body = renderTemplate(this.clinic.templates.fora_horario, a ? this.varsFor(a) : { clinica: this.clinic.name });
      return reply(body, 'fora_horario');
    }
    if (raw === '1' || payload === 'CONFIRM' || lower.startsWith('confirm')) {
      if (!a) return reply('Não encontrei uma consulta para confirmar neste número. Vou passar para a equipe verificar.', 'sem_agendamento');
      a.status = 'confirmado';
      return reply(`Perfeito, ${a.patientName.split(' ')[0]}. Sua consulta está confirmada para ${fmtDate(a.startsAt)} às ${fmtTime(a.startsAt)}. Se precisar mudar, responda por aqui.`, 'confirmado');
    }
    if (a && (a.status === 'recuperacao_enviada' || a.status === 'faltou') && ['sim', 'quero', 'pode'].some(k => lower.includes(k))) {
      a.recoveredFromNoShow = true;
      a.status = 'remarcar_solicitado';
      const body = renderTemplate(this.clinic.templates.remarcacao_coleta, this.varsFor(a));
      return reply(body, 'recuperacao_aceita');
    }
    if (raw === '2' || payload === 'RESCHEDULE' || lower.includes('remarcar')) {
      if (!a) return reply('Não encontrei uma consulta para remarcar neste número. Vou passar para a equipe verificar.', 'sem_agendamento');
      a.status = 'remarcar_solicitado';
      const body = renderTemplate(this.clinic.templates.remarcacao_coleta, this.varsFor(a));
      return reply(body, 'remarcar_solicitado');
    }
    if (a && a.status === 'remarcar_solicitado' && raw) {
      a.reschedulePreference = raw;
      this.pendingRequests.push({ phone, kind: 'preferencia_remarcacao', at: new Date(at).toISOString(), appointmentId: a.id });
      return reply('Obrigado. Registrei sua preferência e a recepção confirma o horário disponível por aqui no horário de atendimento.', 'preferencia_registrada');
    }
    // Texto livre desconhecido: esclarece 1x, depois handoff.
    const attempts = (this.unknownAttempts.get(phone) || 0) + 1;
    this.unknownAttempts.set(phone, attempts);
    if (attempts >= 2) {
      if (a) a.status = 'handoff';
      this.pausedConversations.add(phone); this.pendingRequests.push({ phone, kind: 'desconhecido', at: new Date(at).toISOString(), appointmentId: a ? a.id : null });
      const body = renderTemplate(this.clinic.templates.handoff, a ? this.varsFor(a) : { clinica: this.clinic.name });
      return reply(body, 'handoff_desconhecido');
    }
    return reply('Consigo te ajudar com confirmar ou remarcar sua consulta. Responda 1 para confirmar, 2 para remarcar ou 3 para falar com a clínica.', 'esclarecimento');
  }
  /** Recepção confirma remarcação real, validando conflito. */
  async receptionReschedule(id, newStartsAt) {
    const a = this.mustFind(id);
    if (Number.isNaN(Date.parse(newStartsAt))) throw new Error('Nova data inválida');
    const conflict = this.appointments.some(x => x.id !== id && x.professional === a.professional && x.startsAt === newStartsAt && !['faltou', 'concluido', 'cancelado'].includes(x.status));
    if (conflict) return { ok: false, reason: 'slot_conflict' };
    if (['faltou', 'recuperacao_enviada'].includes(a.status)) a.recoveredFromNoShow = true;
    a.startsAt = newStartsAt;
    a.status = 'reagendado';
    // Nova data = nova chave de idempotência para confirmação.
    const r = await this.sendTemplate(a, 'remarcacao_confirmada', 'remarcacao');
    this.log('rescheduled_by_reception', { appointmentId: id });
    return { ok: true, appointment: a, message: r };
  }

  automationQueue(now = new Date(), config = {}) {
    const at = new Date(now);
    const cfg = {
      confirmLeadHours: 48,
      reminderLeadHours: 6,
      noShowGraceMinutes: 30,
      recoveryDelayMinutes: 30,
      reviewDelayHours: 2,
      autoMarkNoShow: false,
      ...config
    };
    const queue = [];
    for (const a of this.appointments) {
      const starts = Date.parse(a.startsAt);
      const minutesUntil = (starts - at.getTime()) / 60000;
      const keyFor = template => `${this.clinic.id}|${a.id}|${template}|${a.startsAt}`;
      if (a.status === 'agendado' && minutesUntil > 0 && minutesUntil <= cfg.confirmLeadHours * 60 && !this.sentKeys.has(keyFor('confirmacao'))) {
        queue.push({ kind: 'confirmacao', appointmentId: a.id, patientName: a.patientName, startsAt: a.startsAt, dueAt: new Date(starts - cfg.confirmLeadHours * 3600000).toISOString() });
      }
      if (['aguardando_confirmacao', 'confirmado', 'reagendado'].includes(a.status) && minutesUntil > 0 && minutesUntil <= cfg.reminderLeadHours * 60 && !this.sentKeys.has(keyFor('lembrete_dia'))) {
        queue.push({ kind: 'lembrete', appointmentId: a.id, patientName: a.patientName, startsAt: a.startsAt, dueAt: new Date(starts - cfg.reminderLeadHours * 3600000).toISOString() });
      }
      const minutesAfter = -minutesUntil;
      if (cfg.autoMarkNoShow && ['agendado', 'aguardando_confirmacao', 'confirmado'].includes(a.status) && minutesAfter >= cfg.noShowGraceMinutes) {
        queue.push({ kind: 'marcar_falta', appointmentId: a.id, patientName: a.patientName, startsAt: a.startsAt, dueAt: new Date(starts + cfg.noShowGraceMinutes * 60000).toISOString() });
      }
      if (a.status === 'faltou' && minutesAfter >= cfg.recoveryDelayMinutes && !this.sentKeys.has(keyFor('recuperacao_falta'))) {
        queue.push({ kind: 'recuperacao', appointmentId: a.id, patientName: a.patientName, startsAt: a.startsAt, dueAt: new Date(starts + cfg.recoveryDelayMinutes * 60000).toISOString() });
      }
      if (a.status === 'concluido' && a.optInMarketing && !this.sentKeys.has(keyFor('avaliacao'))) {
        const completed = Date.parse(a.completedAt || a.startsAt);
        if (at.getTime() >= completed + cfg.reviewDelayHours * 3600000) {
          queue.push({ kind: 'avaliacao', appointmentId: a.id, patientName: a.patientName, startsAt: a.startsAt, dueAt: new Date(completed + cfg.reviewDelayHours * 3600000).toISOString() });
        }
      }
    }
    return queue.sort((x, y) => Date.parse(x.dueAt) - Date.parse(y.dueAt));
  }

  async runAutomation(now = new Date(), config = {}) {
    const at = new Date(now);
    if (this.adapter.name !== 'official' && !config.allowNonOfficial) {
      return { ok: false, reason: 'adapter_not_official', adapter: this.adapter.name, actions: [] };
    }
    if (this.adapter.name === 'official' && typeof this.adapter.isConfigured === 'function' && !this.adapter.isConfigured()) {
      return { ok: false, reason: 'not_configured', missing: this.adapter.missingConfig(), actions: [] };
    }
    const actions = [];
    // Duas passadas: marcar falta pode liberar recuperação na mesma rodada.
    for (let pass = 0; pass < 2; pass += 1) {
      for (const item of this.automationQueue(at, config)) {
        let result;
        if (item.kind === 'confirmacao') result = await this.sendConfirmation(item.appointmentId);
        else if (item.kind === 'lembrete') result = await this.sendDayReminder(item.appointmentId);
        else if (item.kind === 'marcar_falta') { this.markNoShow(item.appointmentId); result = { sent: false, marked: true }; }
        else if (item.kind === 'recuperacao') result = await this.sendNoShowRecovery(item.appointmentId);
        else if (item.kind === 'avaliacao') result = await this.sendReviewRequest(item.appointmentId);
        actions.push({ ...item, result: { sent: Boolean(result && result.sent), marked: Boolean(result && result.marked), reason: result && result.reason ? result.reason : null } });
      }
    }
    this.lastAutomationRun = { at: at.toISOString(), actions: actions.length };
    this.log('automation_run', { actions: actions.length, adapter: this.adapter.name });
    return { ok: true, at: at.toISOString(), actions, queue: this.automationQueue(at, config) };
  }

  applyDeliveryStatus(status) {
    const providerMessageId = status && status.id;
    const deliveryStatus = status && status.status;
    if (!providerMessageId || !deliveryStatus) return { ok: false, reason: 'invalid_status' };
    const entry = [...this.outbox].reverse().find(m => m.providerMessageId === providerMessageId);
    if (!entry) return { ok: false, reason: 'message_not_found', providerMessageId };
    entry.deliveryStatus = deliveryStatus;
    entry.deliveryStatusAt = status.timestamp ? new Date(Number(status.timestamp) * 1000).toISOString() : new Date().toISOString();
    if (Array.isArray(status.errors) && status.errors[0]) entry.errorCode = status.errors[0].code || null;
    this.log('delivery_status', { appointmentId: entry.appointmentId, status: deliveryStatus });
    return { ok: true, appointmentId: entry.appointmentId, deliveryStatus };
  }

  async handleWhatsAppWebhook(payload) {
    const summary = { messages: 0, duplicates: 0, statuses: 0, actions: [] };
    const entries = payload && Array.isArray(payload.entry) ? payload.entry : [];
    for (const entry of entries) {
      for (const change of entry.changes || []) {
        const value = change.value || {};
        for (const status of value.statuses || []) {
          const applied = this.applyDeliveryStatus(status);
          summary.statuses += 1;
          summary.actions.push({ type: 'status', ...applied });
        }
        for (const message of value.messages || []) {
          summary.messages += 1;
          let text = '';
          let payloadValue = '';
          if (message.type === 'text') text = message.text && message.text.body || '';
          else if (message.type === 'button') payloadValue = message.button && (message.button.payload || message.button.text) || '';
          else if (message.type === 'interactive') {
            const reply = message.interactive && (message.interactive.button_reply || message.interactive.list_reply);
            payloadValue = reply && reply.id || '';
            text = reply && reply.title || '';
          }
          const result = await this.handleInbound({
            from: message.from,
            type: message.type || 'text',
            payload: payloadValue,
            text,
            at: message.timestamp ? new Date(Number(message.timestamp) * 1000) : new Date(),
            externalMessageId: message.id || null
          });
          if (result.duplicate) summary.duplicates += 1;
          summary.actions.push({ type: 'message', action: result.action, appointmentId: result.appointmentId, duplicate: Boolean(result.duplicate) });
        }
      }
    }
    return summary;
  }

  receptionList() {
    const groups = { confirmados: [], aguardando: [], remarcar: [], faltosos: [], handoff: [], pendencias: this.pendingRequests };
    for (const a of this.appointments) {
      const item = { id: a.id, nome: a.patientName, telefone: a.phone, profissional: a.professional, quando: `${fmtDate(a.startsAt)} ${fmtTime(a.startsAt)}`, status: a.status };
      if (a.status === 'confirmado' || a.status === 'reagendado') groups.confirmados.push(item);
      else if (a.status === 'remarcar_solicitado') groups.remarcar.push(item);
      else if (a.status === 'faltou' || a.status === 'recuperacao_enviada') groups.faltosos.push(item);
      else if (a.status === 'handoff') groups.handoff.push(item);
      else groups.aguardando.push(item);
    }
    return groups;
  }
  monthlyReport() {
    const count = s => this.appointments.filter(a => a.status === s).length;
    const sent = t => this.outbox.filter(m => m.templateName === t).length;
    const manualPending = this.outbox.filter(m => m.status === 'manual_pending').length;
    const recovered = this.appointments.filter(a => a.recoveredFromNoShow).length;
    const pendingTotal = this.pendingRequests.length + count('remarcar_solicitado') + count('handoff');
    // Estimativa operacional transparente, não resultado prometido:
    // 3 min por mensagem manual pendente (abrir, conferir, enviar, registrar).
    const manualMinutesPerMessage = 3;
    return {
      clinica: this.clinic.name,
      consultasNaAgenda: this.appointments.length,
      confirmacoesEnviadas: sent('confirmacao'),
      aguardandoConfirmacao: count('aguardando_confirmacao'),
      confirmados: count('confirmado') + count('reagendado'),
      remarcacoesSolicitadas: this.logs.filter(l => l.type === 'inbound_handled' && l.action === 'remarcar_solicitado').length,
      remarcacoesPendentes: count('remarcar_solicitado'),
      remarcados: count('reagendado'),
      faltas: this.logs.filter(l => l.type === 'marked_no_show').length,
      faltososAtuais: count('faltou') + count('recuperacao_enviada'),
      cancelados: count('cancelado'),
      recuperacoesEnviadas: sent('recuperacao_falta'),
      recuperados: recovered,
      pendencias: pendingTotal,
      pedidosForaHorario: this.pendingRequests.filter(p => p.kind === 'fora_horario').length,
      handoffs: this.pendingRequests.filter(p => ['humano', 'sensivel', 'desconhecido'].includes(p.kind)).length,
      avaliacoesSolicitadas: sent('avaliacao'),
      duplicadosBloqueados: this.logs.filter(l => l.type === 'duplicate_blocked').length,
      mensagensNaOutbox: this.outbox.length,
      mensagensSimuladas: this.outbox.filter(m => m.status === 'simulated_sent').length,
      mensagensManuaisPendentes: manualPending,
      mensagensNaoConfiguradas: this.outbox.filter(m => m.status === 'not_configured').length,
      mensagensOficiaisEnviadas: this.outbox.filter(m => m.status === 'official_sent').length,
      mensagensOficiaisEntregues: this.outbox.filter(m => m.deliveryStatus === 'delivered').length,
      mensagensOficiaisLidas: this.outbox.filter(m => m.deliveryStatus === 'read').length,
      conversasPausadasHumano: this.pausedConversations.size,
      tempoManualEstimadoMin: manualPending * manualMinutesPerMessage,
      tempoManualPremissa: `${manualMinutesPerMessage} min por mensagem manual pendente (abrir, conferir, enviar e registrar). Estimativa de carga da recepção, não economia comprovada.`,
      leitura: 'Contagens vêm só dos registros deste aplicativo. Recuperado = faltoso que aceitou remarcar ou foi reagendado pela recepção. Sem API oficial, envio manual e resposta do paciente dependem de registro humano.'
    };
  }
  exportState() {
    return {
      clinic: structuredClone(this.clinic),
      appointments: structuredClone(this.appointments),
      sentKeys: [...this.sentKeys],
      outbox: structuredClone(this.outbox),
      logs: structuredClone(this.logs),
      pendingRequests: structuredClone(this.pendingRequests),
      unknownAttempts: Object.fromEntries(this.unknownAttempts),
      processedInboundIds: [...this.processedInboundIds],
      pausedConversations: [...this.pausedConversations],
      lastAutomationRun: this.lastAutomationRun
    };
  }
  exportBackup() {
    const payload = {
      app: 'agenda-cheia-app',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      warning: 'Backup local. Pode conter dados de pacientes em uso real: guarde em local privado, não envie por canais públicos e não exponha na internet.',
      state: this.exportState()
    };
    payload.checksumSha256 = backupChecksum(payload);
    return payload;
  }
  saveState(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(this.exportState(), null, 2), { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch { /* Windows pode ignorar permissões POSIX */ }
    return file;
  }
  static fromState(state, adapter) {
    const validation = validateBackupState(state);
    if (validation.length) throw new Error('Estado inválido:\n- ' + validation.join('\n- '));
    const engine = new AgendaCheia({ clinic: state.clinic, appointments: state.appointments, adapter });
    engine.sentKeys = new Set(state.sentKeys || []);
    engine.outbox = structuredClone(state.outbox || []);
    engine.logs = structuredClone(state.logs || []);
    engine.pendingRequests = structuredClone(state.pendingRequests || []);
    engine.unknownAttempts = new Map(Object.entries(state.unknownAttempts || {}));
    engine.processedInboundIds = new Set(state.processedInboundIds || []);
    engine.pausedConversations = new Set(state.pausedConversations || []);
    engine.lastAutomationRun = state.lastAutomationRun || null;
    return engine;
  }
  static fromBackup(backup, adapter) {
    const validation = validateBackup(backup);
    if (validation.length) throw new Error('Backup inválido:\n- ' + validation.join('\n- '));
    return AgendaCheia.fromState(backup.state, adapter);
  }
  static loadState(file, adapter) {
    return AgendaCheia.fromState(JSON.parse(fs.readFileSync(file, 'utf8')), adapter);
  }

}

module.exports = { AgendaCheia, validatePhone, normalizePhone, validateAppointments, parseCsvAgenda, validateCsvAgenda, validateBackup, validateBackupState, backupChecksum, renderTemplate, CSV_COLUMNS, CSV_TEMPLATE, ALLOWED_STATUSES };
