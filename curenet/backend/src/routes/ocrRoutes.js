const express = require('express');
const router = express.Router();
const upload = require('../utils/fileHandler');
const ocrController = require('../controllers/ocrController');

// The Flutter client sends a single file.
router.post('/scan', upload.single('file'), ocrController.initiateScan);

// Job Status Fetching (Polling fallback)
router.get('/status/:jobId', ocrController.getScanStatus);

// Server-Sent Events (SSE) stream for zero-latency push updates
router.get('/stream/:jobId', ocrController.streamScanStatus);

module.exports = router;
