'use strict';
/**
 * Adaptadores de entrega. A máquina de estados nunca sabe COMO a mensagem sai.
 * Contrato assíncrono: deliver(message) -> { accepted, status, ... }
 * accepted=true consome idempotência; accepted=false permite nova tentativa.
 * Segredos só vêm de variáveis de ambiente/configuração injetada e nunca são
 * devolvidos em status público, logs ou mensagens de erro.
 */

class SimulatedAdapter {
  constructor() { this.name = 'simulated'; this.label = 'Simulado (não envia nada)'; }
  async deliver() {
    return { accepted: true, status: 'simulated_sent', provider: 'simulated', simulated: true };
  }
  publicStatus() { return { configured: true, automatic: false }; }
}

class ManualWhatsAppAdapter {
  constructor() { this.name = 'manual'; this.label = 'Manual assistido (wa.me, recepção envia)'; }
  async deliver(message) {
    const actionUrl = `https://wa.me/${message.to}?text=${encodeURIComponent(message.body)}`;
    return { accepted: true, status: 'manual_pending', provider: 'manual_wa_me', actionUrl, simulated: false };
  }
  publicStatus() { return { configured: true, automatic: false }; }
}

const DEFAULT_TEMPLATE_MAP = {
  confirmacao: 'agenda_confirmacao',
  lembrete_dia: 'agenda_lembrete_dia',
  recuperacao_falta: 'agenda_recuperacao_falta',
  avaliacao: 'agenda_avaliacao',
  remarcacao_confirmada: 'agenda_remarcacao_confirmada',
  remarcacao_coleta: 'agenda_remarcacao_coleta',
  fora_horario: 'agenda_fora_horario',
  handoff: 'agenda_handoff',
  opt_out: 'agenda_opt_out'
};

function parseTemplateMap(raw) {
  if (!raw) return { ...DEFAULT_TEMPLATE_MAP };
  if (typeof raw === 'object') return { ...DEFAULT_TEMPLATE_MAP, ...raw };
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? { ...DEFAULT_TEMPLATE_MAP, ...parsed } : { ...DEFAULT_TEMPLATE_MAP };
  } catch {
    return { ...DEFAULT_TEMPLATE_MAP };
  }
}

function officialConfigFromEnv(env = process.env) {
  return {
    accessToken: env.WHATSAPP_ACCESS_TOKEN || '',
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID || '',
    apiVersion: env.WHATSAPP_API_VERSION || 'v22.0',
    graphBaseUrl: env.WHATSAPP_GRAPH_BASE_URL || 'https://graph.facebook.com',
    templateLanguage: env.WHATSAPP_TEMPLATE_LANGUAGE || 'pt_BR',
    templates: parseTemplateMap(env.WHATSAPP_TEMPLATES_JSON),
    webhookVerifyToken: env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '',
    appSecret: env.WHATSAPP_APP_SECRET || '',
    timeoutMs: Number(env.WHATSAPP_TIMEOUT_MS || 10000)
  };
}

function buttonComponents(buttons = []) {
  return buttons.slice(0, 3).map((button, index) => ({
    type: 'button',
    sub_type: 'quick_reply',
    index: String(index),
    parameters: [{ type: 'payload', payload: button.payload }]
  }));
}

/**
 * Meta WhatsApp Cloud API real, desligado por padrão.
 * Sem WHATSAPP_ACCESS_TOKEN + WHATSAPP_PHONE_NUMBER_ID, não chama rede.
 * Fora da janela de 24h a engine pede deliveryKind='template'; respostas
 * dentro da janela usam deliveryKind='text' ou 'interactive'.
 */
class OfficialWhatsAppAdapter {
  constructor(config = {}) {
    this.name = 'official';
    this.config = {
      apiVersion: 'v22.0',
      graphBaseUrl: 'https://graph.facebook.com',
      templateLanguage: 'pt_BR',
      timeoutMs: 10000,
      ...config,
      templates: parseTemplateMap(config.templates)
    };
    this.fetchImpl = config.fetchImpl || globalThis.fetch;
    this.label = this.isConfigured()
      ? 'Automático oficial Meta (configurado)'
      : 'Automático oficial Meta (não configurado)';
  }

  missingConfig() {
    const missing = [];
    if (!this.config.accessToken) missing.push('WHATSAPP_ACCESS_TOKEN');
    if (!this.config.phoneNumberId) missing.push('WHATSAPP_PHONE_NUMBER_ID');
    return missing;
  }

  isConfigured() { return this.missingConfig().length === 0; }

  publicStatus() {
    return {
      configured: this.isConfigured(),
      automatic: true,
      missing: this.missingConfig(),
      apiVersion: this.config.apiVersion,
      templateLanguage: this.config.templateLanguage,
      webhookVerifyConfigured: Boolean(this.config.webhookVerifyToken),
      webhookSignatureConfigured: Boolean(this.config.appSecret),
      phoneNumberIdLast4: this.config.phoneNumberId ? String(this.config.phoneNumberId).slice(-4) : null
    };
  }

  buildPayload(message) {
    const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to: String(message.to) };
    if (message.deliveryKind === 'text') {
      return { ...base, type: 'text', text: { preview_url: false, body: String(message.body || '').slice(0, 4096) } };
    }
    if (message.deliveryKind === 'interactive') {
      return {
        ...base,
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: String(message.body || '').slice(0, 1024) },
          action: {
            buttons: (message.buttons || []).slice(0, 3).map(button => ({
              type: 'reply',
              reply: { id: button.payload, title: String(button.title || button.payload).slice(0, 20) }
            }))
          }
        }
      };
    }
    const templateName = this.config.templates[message.templateName] || message.templateName;
    const parameters = (message.templateVariables || []).map(value => ({ type: 'text', text: String(value) }));
    const components = [];
    if (parameters.length) components.push({ type: 'body', parameters });
    components.push(...buttonComponents(message.buttons));
    return {
      ...base,
      type: 'template',
      template: {
        name: templateName,
        language: { code: this.config.templateLanguage },
        ...(components.length ? { components } : {})
      }
    };
  }

  async deliver(message) {
    if (!this.isConfigured()) {
      return {
        accepted: false,
        status: 'not_configured',
        provider: 'meta_cloud_api',
        reason: `Automático oficial desligado: configure ${this.missingConfig().join(' e ')} no servidor. Nenhuma mensagem foi enviada.`
      };
    }
    if (typeof this.fetchImpl !== 'function') {
      return { accepted: false, status: 'official_error', provider: 'meta_cloud_api', reason: 'fetch indisponível neste Node; use Node 18 ou superior.' };
    }

    const url = `${String(this.config.graphBaseUrl).replace(/\/$/, '')}/${this.config.apiVersion}/${encodeURIComponent(this.config.phoneNumberId)}/messages`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1, Number(this.config.timeoutMs) || 10000));
    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.config.accessToken}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify(this.buildPayload(message)),
        signal: controller.signal
      });
      let data = {};
      try { data = await response.json(); } catch { data = {}; }
      if (!response.ok) {
        const metaError = data && data.error ? data.error : {};
        return {
          accepted: false,
          status: 'official_error',
          provider: 'meta_cloud_api',
          httpStatus: response.status,
          errorCode: metaError.code || null,
          errorSubcode: metaError.error_subcode || null,
          retryable: response.status === 429 || response.status >= 500,
          reason: `Meta recusou o envio (HTTP ${response.status}${metaError.code ? `, código ${metaError.code}` : ''}). Confira template aprovado, janela de 24h, número e permissões.`
        };
      }
      const providerMessageId = data && Array.isArray(data.messages) && data.messages[0] ? data.messages[0].id : null;
      return {
        accepted: true,
        status: 'official_sent',
        provider: 'meta_cloud_api',
        providerMessageId,
        simulated: false
      };
    } catch (err) {
      const timedOut = err && err.name === 'AbortError';
      return {
        accepted: false,
        status: 'official_error',
        provider: 'meta_cloud_api',
        retryable: true,
        reason: timedOut ? 'Tempo esgotado ao chamar a Meta; nenhuma confirmação de envio foi recebida.' : 'Falha de rede ao chamar a Meta; nenhuma confirmação de envio foi recebida.'
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

function createAdapter(name, env = process.env) {
  if (name === 'manual') return new ManualWhatsAppAdapter();
  if (name === 'official') return new OfficialWhatsAppAdapter(officialConfigFromEnv(env));
  return new SimulatedAdapter();
}

module.exports = {
  SimulatedAdapter,
  ManualWhatsAppAdapter,
  OfficialWhatsAppAdapter,
  createAdapter,
  officialConfigFromEnv,
  DEFAULT_TEMPLATE_MAP
};
