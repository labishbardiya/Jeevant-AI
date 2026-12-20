const express = require('express');
const router = express.Router();
const { acceptScan } = require('../utils/fileHandler');
const ocrController = require('../controllers/ocrController');

router.post('/scan', acceptScan(ocrController.initiateScan));

// Job Status Fetching (Polling fallback)
router.get('/status/:jobId', ocrController.getScanStatus);

// Server-Sent Events (SSE) stream
router.get('/stream/:jobId', ocrController.streamScanStatus);

module.exports = router;
