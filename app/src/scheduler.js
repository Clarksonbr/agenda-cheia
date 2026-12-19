'use strict';

function automationConfigFromEnv(env = process.env) {
  const number = (value, fallback) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
  };
  return {
    confirmLeadHours: number(env.AGENDA_CONFIRM_LEAD_HOURS, 48),
    reminderLeadHours: number(env.AGENDA_REMINDER_LEAD_HOURS, 6),
    noShowGraceMinutes: number(env.AGENDA_NO_SHOW_GRACE_MINUTES, 30),
    recoveryDelayMinutes: number(env.AGENDA_RECOVERY_DELAY_MINUTES, 30),
    reviewDelayHours: number(env.AGENDA_REVIEW_DELAY_HOURS, 2),
    autoMarkNoShow: env.AGENDA_AUTO_MARK_NO_SHOW === '1',
    intervalSeconds: Math.max(15, number(env.AGENDA_SCHEDULER_INTERVAL_SECONDS, 60))
  };
}

function startScheduler({ getEngine, persist, env = process.env, now = () => new Date(), logger = console }) {
  const enabled = env.AGENDA_SCHEDULER_ENABLED === '1';
  const config = automationConfigFromEnv(env);
  let timer = null;
  let running = false;

  async function tick() {
    if (running) return { ok: false, reason: 'already_running' };
    running = true;
    try {
      const engine = getEngine();
      const result = await engine.runAutomation(now(), config);
      if (result.ok && result.actions.length) persist();
      return result;
    } catch (err) {
      logger.error(`Agenda Cheia scheduler: ${err.message}`);
      return { ok: false, reason: 'scheduler_error' };
    } finally {
      running = false;
    }
  }

  if (enabled) {
    timer = setInterval(() => { void tick(); }, config.intervalSeconds * 1000);
    if (typeof timer.unref === 'function') timer.unref();
    void tick();
  }

  return {
    enabled,
    config,
    tick,
    stop() { if (timer) clearInterval(timer); timer = null; },
    publicStatus(engine) {
      return {
        enabled,
        intervalSeconds: config.intervalSeconds,
        autoMarkNoShow: config.autoMarkNoShow,
        confirmLeadHours: config.confirmLeadHours,
        reminderLeadHours: config.reminderLeadHours,
        lastRun: engine.lastAutomationRun || null,
        queue: engine.automationQueue(now(), config),
        humanPending: engine.pendingRequests.filter(p => ['humano', 'sensivel', 'desconhecido', 'preferencia_remarcacao', 'fora_horario'].includes(p.kind)).length,
        pausedConversations: engine.pausedConversations.size
      };
    }
  };
}

module.exports = { automationConfigFromEnv, startScheduler };
