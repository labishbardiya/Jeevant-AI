const fs = require('fs');
const path = require('path');
const Record = require('../models/recordModel');
const { parsePrescriptionText } = require('./ocr/parserService');
const { extractWithVisionLlm } = require('./ocr/visionLlmService');
const { processDocument } = require('./documentProcessor');
const { generateEmbedding } = require('./embeddingService');
const { convertPdfToImages } = require('./pdfService');
const EventEmitter = require('events');
const Vital = require('../models/Vital');

class JobQueue extends EventEmitter {}
const eventQueue = new JobQueue();

const runJob = async (jobRecord) => {
    let tempFiles = [];

    try {
        console.log(`[Worker] Starting Hybrid OCR pipeline for Job: ${jobRecord.jobId}`);
        let _filePath = jobRecord.filePath;
        tempFiles.push(_filePath);

        // 1. PDF Detection — convert to image before Vision LLM
        const ext = path.extname(_filePath).toLowerCase();
        if (process.env.ALLOW_EXTERNAL_AI==='1' && ext === '.pdf') {
            console.log('[Worker] PDF detected. Converting to image(s) via pdf2pic...');
            try {
                const imagePaths = await convertPdfToImages(_filePath);
                if (imagePaths && imagePaths.length > 0) {
                    // Use the first page for OCR (most lab reports are single-page)
                    _filePath = imagePaths[0];
                    // Track all generated images for cleanup
                    tempFiles.push(...imagePaths);
                    console.log(`[Worker] PDF converted: ${imagePaths.length} page(s). Using: ${_filePath}`);
                } else {
                    throw new Error('PDF conversion produced no images.');
                }
            } catch (pdfErr) {
                console.error(`[Worker] PDF conversion failed: ${pdfErr.message}`);
                throw new Error(`Could not process this PDF: ${pdfErr.message}. Try uploading a screenshot or photo instead.`);
            }
        }
        
        // 2. Preprocessing
        const processedImagePath = _filePath; 

        // 3. PRIMARY PATH: Vision LLM (Production Path)
        const visionData = process.env.ALLOW_EXTERNAL_AI==='1' && await extractWithVisionLlm(processedImagePath, jobRecord.patientName);
        
        if (visionData && visionData.error) {
            console.log(`[Worker] Pre-classification rejected document: ${visionData.error} - ${visionData.message}`);
            jobRecord.status = 'failed';
            jobRecord.error = visionData.message;
            jobRecord.errorCode = visionData.error;
            await jobRecord.save();
            eventQueue.emit('jobFailed', jobRecord);
            return;
        }

        let structuredData;
        let raw_text;

        if (visionData) {
            structuredData = visionData;
            raw_text = JSON.stringify(visionData); // Use structured data as source of truth
            console.log('[Worker] Successfully extracted data using primary Vision LLM API.');
        } else {
            // FALLBACK PATH: Local OCR (only if API fails)
            console.warn('[Worker] Vision LLM API failed or skipped. Falling back to local OCR...');
            raw_text = await require('./localText')(await fs.promises.readFile(processedImagePath));
            const labs = [];
            for (const line of raw_text.split('\n')) {
                const m = line.trim().match(/^([a-zA-Z][a-zA-Z ()-]*?)\s+([+-]?\d+(?:\.\d+)?)\s+([a-zA-Z%µ/0-9]+)$/);
                if (m && !/^(mg|ml|mcg|tablets?|caps?)$/i.test(m[3])) {
                    labs.push({test_name:m[1],value:m[2],unit:m[3]});
                }
            }
            if (labs.length) structuredData={lab_results:labs,medications:[]};
            else if (/\d\s*(mg|mcg|ml|tablets?)\b/i.test(raw_text)) structuredData=await parsePrescriptionText(raw_text);
            else throw new Error('No supported numeric results or prescription detected');
        }

        // 3. Unified Document Processing (Classify → FHIR → UI → Validate)
        console.log('[Worker] Running Unified Document Processor (Classify → FHIR → UI → Validate)...');
        const { fhir_bundle, ui_data } = processDocument(structuredData, raw_text);

        if (ui_data.document_type === 'other') {
            throw new Error('Not a valid prescription or lab report. Please scan a clear medical document.');
        }

        jobRecord.warnings = ['Machine extraction requires verification'];
        // 6. Generate Clinical Atoms for AI Context
        const clinicalAtoms = [];
        if (ui_data.document_type === 'prescription') {
            ui_data.medications.forEach(m => {
                clinicalAtoms.push({
                    type: 'medication',
                    name: m.name,
                    value: m.dosage,
                    date: ui_data.summary.date,
                    metadata: { frequency: m.frequency, duration: m.duration }
                });
            });
        }
        if (ui_data.document_type === 'lab_report') {
            ui_data.lab_results.forEach(l => {
                clinicalAtoms.push({
                    type: 'observation',
                    name: l.test_name,
                    value: l.value,
                    unit: l.unit,
                    date: ui_data.summary.date,
                    metadata: { reference_range: l.reference_range }
                });
            });
        }

        // Save to job record
        jobRecord.raw_text = raw_text;
        jobRecord.confidence_score = null;
        jobRecord.status = 'completed';
        jobRecord.fhirBundle = fhir_bundle;
        jobRecord.uiData = ui_data;
        jobRecord.clinical_atoms = clinicalAtoms;

        // 7. SEMANTIC OPTIMIZATION: Generate Vector Embedding
        const semanticText = `${ui_data.document_type} from ${ui_data.summary.doctor || 'Unknown'}. ${raw_text.substring(0, 500)}`;
        if (process.env.ALLOW_EXTERNAL_AI==='1') jobRecord.vector_embedding = await generateEmbedding(semanticText);

        // ABDM context for quick UI access
        jobRecord.abdmContext = {
            patientName: structuredData.patient_name,
            doctorName: structuredData.doctor_name,
            documentType: ui_data.document_type,
            medicationCount: ui_data.medications.length,
            labResultCount: ui_data.lab_results.length,
            isReliable: false
        };

        await jobRecord.save();
        
        // 8. OPTIMIZATION: Extract Time-Series Vitals
        if (ui_data.document_type === 'prescription' && ui_data.vitals) {
            const vitalsToSave = [];
            const dateStr = ui_data.summary.date ? new Date(ui_data.summary.date) : new Date();
            if (ui_data.vitals.bp) {
                vitalsToSave.push({ userId: jobRecord.userId, type: 'bp', value: ui_data.vitals.bp, date: dateStr });
            }
            if (ui_data.vitals.pulse) {
                vitalsToSave.push({ userId: jobRecord.userId, type: 'pulse', value: ui_data.vitals.pulse, date: dateStr });
            }
            if (ui_data.vitals.temperature) {
                vitalsToSave.push({ userId: jobRecord.userId, type: 'temperature', value: ui_data.vitals.temperature, date: dateStr });
            }
            if (ui_data.vitals.weight) {
                vitalsToSave.push({ userId: jobRecord.userId, type: 'weight', value: ui_data.vitals.weight, date: dateStr });
            }
            
            if (vitalsToSave.length > 0) {
                try {
                    await Vital.insertMany(vitalsToSave);
                    console.log(`[Worker] Saved ${vitalsToSave.length} time-series vitals to MongoDB.`);
                } catch (vErr) {
                    console.error('[Worker] Failed to save time-series vitals:', vErr.message);
                }
            }
        }

        eventQueue.emit('jobCompleted', jobRecord);

    } catch (err) {
        console.error(`[Worker] Pipeline failed for Job: ${jobRecord.jobId}. Error: ${err.message}`);
        jobRecord.status = 'failed';
        jobRecord.error = err.message;
        await jobRecord.save();
        eventQueue.emit('jobFailed', jobRecord);
    } finally {
        // Cleanup local generated temp files
        tempFiles.forEach(file => {
            if (fs.existsSync(file)) {
                try { fs.unlinkSync(file); } catch (e) { /* ignore */ }
            }
        });
    }
};

eventQueue.on('newJob', async (jobRecordReceived) => {
    try {
        let jobRecord = jobRecordReceived;
        // If jobRecordReceived is a string (jobId), fetch from DB
        if (typeof jobRecordReceived === 'string') {
            jobRecord = await Record.findOne({ jobId: jobRecordReceived });
        }
        if (jobRecord && jobRecord.status === 'pending') {
            jobRecord.status = 'processing';
            await jobRecord.save();
            await runJob(jobRecord);
        }
    } catch (err) {
        console.error('[Worker Queue] Error processing new job:', err.message);
    }
});

module.exports = { runJob, eventQueue };
