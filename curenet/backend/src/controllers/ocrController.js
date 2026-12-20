const { sourceExtension } = require('../utils/fileHandler');
const Record = require('../models/recordModel');
const { generateId } = require('../utils/idGenerator');
const statusFields = 'jobId status error errorCode confidence_score abdmContext fhirBundle uiData';

function completedData(record) {
    return {
        jobId: record.jobId,
        status: record.status,
        confidence_score: record.confidence_score,
        abdmContext: record.abdmContext,
        fhir_bundle: record.fhirBundle,
        ui_data: record.uiData
    };
}

exports.initiateScan = async (req, res) => {
    const file = req.files?.[0];
    if (!file) return res.status(400).json({ error: 'Please upload an image or PDF file.' });
    const extension = sourceExtension(file.buffer);
    if (!extension) return res.status(415).json({ error: 'Only JPEG, PNG, and PDF are supported.' });

    const jobId = generateId();
    const userId = req.body.userId || req.query.userId || 'anonymous';
    const patientName = req.body.patientName || req.query.patientName || '';
    try {
        const job = new Record({
            jobId, userId, patientName, status: 'pending',
            sourceBytes: file.buffer, sourceExtension: extension
        });
        await job.save({ w: 'majority', j: true });
        res.status(202).json({
            status: 'success',
            message: 'Scan job submitted to background worker.',
            data: { jobId, userId, status: 'pending' }
        });
    } catch (err) {
        res.status(503).json({ error: 'Could not persist the scan. Please try again.' });
    }
};

/**
 * Allows the frontend (or ABDM modules) to poll for the OCR outcome using the Job ID.
 *
 * Returns the unified output format:
 *   - fhir_bundle:  ABDM-compliant FHIR R4 Document Bundle
 *   - ui_data:      Flat, UI-optimized structured output
 *   - abdmContext:   Quick-access metadata
 */
exports.getScanStatus = async (req, res) => {
    try {
        const { jobId } = req.params;

        const record = await Record.findOne({ jobId }, statusFields);

        if (!record) {
            return res.status(404).json({ error: 'Job ID not found.' });
        }

        if (record.status !== 'completed') {
            return res.status(200).json({
                status: 'success',
                data: {
                    jobId: record.jobId,
                    state: record.status,
                    error: record.error,
                    error_code: record.errorCode
                }
            });
        }

        // Job completed — return unified output
        res.status(200).json({
            status: 'success',
            data: completedData(record)
        });
    } catch (err) {
        res.status(500).json({ error: 'Internal Server Error: ' + err.message });
    }
};

// Read persisted state so reconnects and subscriptions on other replicas work.
exports.streamScanStatus = (req, res) => {
    const { jobId } = req.params;
    res.set({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no'
    });
    res.write(`data: ${JSON.stringify({ status: 'connected', jobId })}\n\n`);

    let timer;
    res.once('close', () => clearTimeout(timer));
    const finish = payload => res.end(`data: ${JSON.stringify(payload)}\n\n`);
    const failure = (error, error_code) => finish({
        status: 'error', data: { jobId, state: 'failed', error, error_code }
    });

    const poll = async () => {
        try {
            const record = await Record.findOne({ jobId }, statusFields);
            if (res.destroyed || res.writableEnded) return;
            if (!record) return failure('Job ID not found.');
            if (record.status === 'completed') {
                return finish({ status: 'success', data: completedData(record) });
            }
            if (record.status === 'failed') return failure(record.error || 'Scan processing failed.', record.errorCode);
            res.write(': pending\n\n');
            timer = setTimeout(poll, 1000);
        } catch (err) {
            if (!res.destroyed && !res.writableEnded) failure('Could not load scan status. Please try again.');
        }
    };
    poll();
};
