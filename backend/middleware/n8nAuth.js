import crypto from 'crypto';

/**
 * Validates inbound webhook calls from n8n using timing-safe secret comparison.
 */
export const verifyN8nWebhookSecret = (req, res, next) => {
  const configuredSecret = process.env.N8N_WEBHOOK_SECRET;
  if (!configuredSecret) {
    return res.status(503).json({ message: 'N8N_WEBHOOK_SECRET is not configured on the server' });
  }

  const provided = req.headers['x-n8n-webhook-secret'];
  if (typeof provided !== 'string' || !provided) {
    return res.status(401).json({ message: 'Missing x-n8n-webhook-secret header' });
  }

  const expectedBuf = Buffer.from(configuredSecret, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');

  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return res.status(401).json({ message: 'Invalid n8n webhook secret' });
  }

  return next();
};
