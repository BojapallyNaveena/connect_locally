import { WorkflowEvent } from '../models/index.js';
import { queryRAG } from '../rag/ragChain.js';
import { getN8nConfigSummary } from '../services/n8nService.js';

/**
 * GET /api/n8n/status
 * Reports non-sensitive n8n integration status.
 */
export const n8nStatus = async (req, res) => {
  try {
    const summary = getN8nConfigSummary();
    res.status(200).json({ ok: true, ...summary });
  } catch (error) {
    res.status(500).json({ ok: false, message: 'Failed to inspect n8n status' });
  }
};

/**
 * GET /api/n8n/events
 * Returns recent sanitized workflow audit records for the signed-in user.
 */
export const listWorkflowEvents = async (req, res) => {
  try {
    const events = await WorkflowEvent.findAll({
      where: { recipientEmail: req.user.email },
      attributes: ['id', 'idempotencyKey', 'eventType', 'status', 'attempts', 'processedAt', 'createdAt'],
      order: [['createdAt', 'DESC']],
      limit: 25
    });
    res.status(200).json({ events });
  } catch (error) {
    res.status(500).json({ message: 'Failed to fetch workflow events' });
  }
};

/**
 * POST /api/n8n/audit-callback
 * Allows n8n workflows to report execution results back to WorkflowEvents.
 */
export const auditCallback = async (req, res) => {
  try {
    const { idempotencyKey, status, errorMessage } = req.body;
    if (!idempotencyKey || !['sent', 'failed', 'skipped'].includes(status)) {
      return res.status(400).json({ message: 'Valid idempotencyKey and status (sent|failed|skipped) are required' });
    }

    const event = await WorkflowEvent.findOne({ where: { idempotencyKey } });
    if (!event) {
      return res.status(404).json({ message: 'Workflow event not found' });
    }

    event.status = status;
    if (status === 'sent') {
      event.processedAt = new Date();
      event.lastError = null;
    } else if (errorMessage) {
      event.lastError = String(errorMessage).slice(0, 500);
    }
    await event.save();

    return res.status(200).json({ ok: true, idempotencyKey, status: event.status });
  } catch (error) {
    console.error('[n8n] Audit callback error:', error.message);
    return res.status(500).json({ message: 'Failed to record audit callback' });
  }
};

/**
 * POST /api/n8n/rag-digest
 * Lets a scheduled n8n workflow invoke the existing NOVARA AI RAG engine without replacing it.
 */
export const ragDigest = async (req, res) => {
  try {
    const query = req.body?.query?.trim() || 'Summarize open high urgency local jobs';
    const result = await queryRAG(query);
    return res.status(200).json({
      ok: true,
      query,
      answer: result.answer,
      sourcesCount: result.sources?.length || 0,
      sources: result.sources || []
    });
  } catch (error) {
    console.error('[n8n] RAG digest error:', error.message);
    return res.status(500).json({ ok: false, message: 'RAG digest failed' });
  }
};
