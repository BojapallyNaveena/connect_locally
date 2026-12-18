import crypto from 'crypto';
import { Op } from 'sequelize';
import { User, WorkflowEvent } from '../models/index.js';

const EVENT_ENV_MAP = {
  'user.registered': {
    envKey: 'N8N_WEBHOOK_USER_REGISTERED',
    defaultSlug: 'connect-locally-user-registered'
  },
  'user.verified': {
    envKey: 'N8N_WEBHOOK_USER_VERIFIED',
    defaultSlug: 'connect-locally-user-verified'
  },
  'job.created': {
    envKey: 'N8N_WEBHOOK_JOB_CREATED',
    defaultSlug: 'connect-locally-job-created'
  },
  'application.created': {
    envKey: 'N8N_WEBHOOK_APPLICATION_CREATED',
    defaultSlug: 'connect-locally-application-created'
  },
  'rag.automation': {
    envKey: 'N8N_WEBHOOK_RAG_AUTOMATION',
    defaultSlug: 'connect-locally-rag-automation'
  }
};

const SENSITIVE_KEYS = new Set([
  'password',
  'otp',
  'token',
  'accesstoken',
  'refreshtoken',
  'aadharnumber',
  'secret',
  'jwt'
]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const sanitizePayload = (value) => {
  if (Array.isArray(value)) {
    return value.map(sanitizePayload);
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) continue;
      out[k] = sanitizePayload(v);
    }
    return out;
  }
  return value;
};

export const resolveWebhookUrl = (eventType) => {
  const cfg = EVENT_ENV_MAP[eventType];
  if (!cfg) return null;
  const direct = process.env[cfg.envKey]?.trim();
  if (direct) return direct;
  const base = process.env.N8N_WEBHOOK_BASE_URL?.trim().replace(/\/+$/, '');
  return base ? `${base}/${cfg.defaultSlug}` : null;
};

export const getN8nConfigSummary = () => {
  const workflows = {};
  for (const eventType of Object.keys(EVENT_ENV_MAP)) {
    workflows[eventType] = Boolean(resolveWebhookUrl(eventType));
  }
  return {
    configured: Object.values(workflows).some(Boolean),
    webhookSecretConfigured: Boolean(process.env.N8N_WEBHOOK_SECRET),
    workflows
  };
};

/**
 * Dispatches a deduplicated, HMAC-signed webhook event to n8n with exponential backoff retries.
 */
export const dispatchN8nEvent = async ({
  eventType,
  idempotencyKey,
  entityId = null,
  recipientEmail = null,
  payload = {},
  maxAttempts = 3
}) => {
  const safePayload = sanitizePayload(payload);
  let record;

  try {
    const [row] = await WorkflowEvent.findOrCreate({
      where: { idempotencyKey },
      defaults: {
        idempotencyKey,
        eventType,
        entityId,
        recipientEmail,
        status: 'pending',
        attempts: 0,
        metadata: safePayload
      }
    });
    record = row;

    if (record.status === 'sent') {
      return {
        dispatched: false,
        skipped: true,
        reason: 'duplicate',
        eventId: record.id
      };
    }
  } catch (dbErr) {
    console.error(`[n8n] Audit record error for ${eventType}:`, dbErr.message);
    return {
      dispatched: false,
      skipped: false,
      error: dbErr.message
    };
  }

  const webhookUrl = resolveWebhookUrl(eventType);
  if (!webhookUrl) {
    await record.update({
      status: 'skipped',
      lastError: 'N8N webhook URL is not configured'
    });
    return {
      dispatched: false,
      skipped: true,
      reason: 'unconfigured',
      eventId: record.id
    };
  }

  const bodyObject = {
    eventType,
    idempotencyKey,
    timestamp: new Date().toISOString(),
    data: safePayload
  };
  const bodyString = JSON.stringify(bodyObject);

  const headers = {
    'Content-Type': 'application/json',
    'x-idempotency-key': idempotencyKey,
    'x-connect-locally-event': eventType
  };

  if (process.env.N8N_WEBHOOK_SECRET) {
    const hmac = crypto
      .createHmac('sha256', process.env.N8N_WEBHOOK_SECRET)
      .update(bodyString)
      .digest('hex');
    headers['x-n8n-webhook-secret'] = process.env.N8N_WEBHOOK_SECRET;
    headers['x-n8n-signature'] = `sha256=${hmac}`;
  }

  let lastError = null;
  let attempts = record.attempts || 0;

  for (let i = 0; i < maxAttempts; i++) {
    attempts += 1;
    try {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers,
        body: bodyString,
        signal: AbortSignal.timeout(6000)
      });

      if (response.ok) {
        await record.update({
          status: 'sent',
          attempts,
          lastError: null,
          processedAt: new Date()
        });
        return {
          dispatched: true,
          skipped: false,
          attempts,
          eventId: record.id
        };
      }

      const errText = await response.text().catch(() => '');
      lastError = `HTTP ${response.status}${errText ? `: ${errText.slice(0, 180)}` : ''}`;

      // Do not retry non-transient 4xx errors other than 429
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        break;
      }
    } catch (err) {
      lastError = err.message || 'Network request failed';
    }

    if (i < maxAttempts - 1) {
      await sleep(400 * (i + 1) ** 2);
    }
  }

  await record.update({
    status: 'failed',
    attempts,
    lastError
  });

  console.error(`[n8n] Failed ${eventType} (${idempotencyKey}) after ${attempts} attempts: ${lastError}`);
  return {
    dispatched: false,
    skipped: false,
    attempts,
    error: lastError,
    eventId: record.id
  };
};

/**
 * Finds verified workers matching a newly published job without exposing sensitive attributes.
 */
export const findMatchingWorkersForJob = async (job, excludeUserId) => {
  try {
    const workers = await User.findAll({
      where: {
        isEmailVerified: true,
        availability: true,
        role: { [Op.in]: ['worker', 'student'] },
        ...(excludeUserId ? { id: { [Op.ne]: excludeUserId } } : {})
      },
      attributes: ['id', 'name', 'email', 'role', 'skills', 'address', 'bio', 'lat', 'lng'],
      limit: 100
    });

    const jobText = `${job.title || ''} ${job.category || ''} ${job.description || ''} ${job.address || ''}`.toLowerCase();
    const jobTokens = jobText
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length > 2);

    const matched = [];
    for (const w of workers) {
      const worker = w.toJSON();
      const skillsArr = Array.isArray(worker.skills) ? worker.skills : [];
      const workerText = `${skillsArr.join(' ')} ${worker.bio || ''} ${worker.address || ''}`.toLowerCase();

      const skillHit = skillsArr.some((skill) => {
        const s = String(skill).trim().toLowerCase();
        return s.length > 1 && jobText.includes(s);
      });
      const tokenHit = jobTokens.some((tok) => workerText.includes(tok));

      if (skillHit || tokenHit || skillsArr.length === 0) {
        matched.push({
          id: worker.id,
          name: worker.name,
          email: worker.email,
          skills: skillsArr,
          address: worker.address || null
        });
      }
    }

    return matched.slice(0, 25);
  } catch (err) {
    console.error('[n8n] Worker matching error:', err.message);
    return [];
  }
};
