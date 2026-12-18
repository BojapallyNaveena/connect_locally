import express from 'express';
import { protect } from '../middleware/auth.js';
import { verifyN8nWebhookSecret } from '../middleware/n8nAuth.js';
import { n8nStatus, listWorkflowEvents, auditCallback, ragDigest } from '../controllers/n8nController.js';

const router = express.Router();

// Non-sensitive integration status
router.get('/status', n8nStatus);

// User-scoped workflow audit history (requires app JWT)
router.get('/events', protect, listWorkflowEvents);

// Inbound n8n callbacks and scheduled RAG triggers (secured by x-n8n-webhook-secret)
router.post('/audit-callback', verifyN8nWebhookSecret, auditCallback);
router.post('/rag-digest', verifyN8nWebhookSecret, ragDigest);

export default router;
