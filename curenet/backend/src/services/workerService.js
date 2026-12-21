const fs = require('node:fs/promises');
const path = require('node:path');
const { extractWithVisionLlm } = require('./ocr/visionLlmService');
const { processDocument } = require('./documentProcessor');
const { generateEmbedding } = require('./embeddingService');
const { prepareVisionInput } = require('./pdfService');
const Vital = require('../models/Vital');

// Compute the result first. The queue commits it only if this attempt still owns the job.
async function runJob(jobRecord) {
    let bytes = jobRecord.sourceBytes;
    let extension = jobRecord.sourceExtension;
    if (!bytes) {
        // Jobs accepted by older releases stored their input on this volume.
        if (!jobRecord.filePath) throw new Error('Scan source is unavailable. Please upload the document again.');
        try {
            bytes = await fs.readFile(jobRecord.filePath);
        } catch (err) {
            if (err.code !== 'ENOENT') throw err;
            throw new Error('Original scan file is unavailable. Please upload the document again.');
        }
        extension = path.extname(jobRecord.filePath).toLowerCase();
    }

    const input = await prepareVisionInput(bytes, extension);
    const structuredData = await extractWithVisionLlm(input, jobRecord.patientName);
    if (structuredData.error) {
        return { status: 'failed', error: structuredData.message, errorCode: structuredData.error };
    }
    const raw_text = JSON.stringify(structuredData);
    // 3. Unified Document Processing (Classify → FHIR → UI → Validate)
    console.log('[Worker] Running Unified Document Processor (Classify → FHIR → UI → Validate)...');
    const { fhir_bundle, ui_data } = processDocument(structuredData, raw_text);

    if (ui_data.document_type === 'other') {
        throw new Error('Not a valid prescription or lab report. Please scan a clear medical document.');
    }

    const ocrConfidence = 0.95; // High confidence for Vision LLM

    // Recalculate final confidence after potential fallback
    const finalMedConf = (structuredData.medications || []).map(m => m.confidence || 0.85);
    const finalLabConf = (structuredData.lab_results || []).map(() => 0.85);
    const finalAllConf = [...finalMedConf, ...finalLabConf];
    const finalConfidence = finalAllConf.length > 0
        ? (ocrConfidence + finalAllConf.reduce((a, b) => a + b, 0) / finalAllConf.length) / 2
        : ocrConfidence;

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

    const semanticText = `${ui_data.document_type} from ${ui_data.summary.doctor || 'Unknown'}. ${raw_text.substring(0, 500)}`;
    return {
        status: 'completed',
        raw_text,
        confidence_score: finalConfidence,
        fhirBundle: fhir_bundle,
        uiData: ui_data,
        clinical_atoms: clinicalAtoms,
        vector_embedding: await generateEmbedding(semanticText),
        abdmContext: {
            patientName: structuredData.patient_name, doctorName: structuredData.doctor_name,
            documentType: ui_data.document_type, medicationCount: ui_data.medications.length,
            labResultCount: ui_data.lab_results.length, isReliable: finalConfidence >= 0.75
        }
    };
}

async function writeBundles(jobId, { fhirBundle, uiData }) {
    const dir = path.join(__dirname, '../../output_bundles');
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(dir, `fhir_bundle_${jobId}.json`), JSON.stringify(fhirBundle, null, 2), { mode: 0o600 });
    await fs.writeFile(path.join(dir, `fhir_ui_output_${jobId}.json`),
        JSON.stringify({ fhir_bundle: fhirBundle, ui_data: uiData }, null, 2), { mode: 0o600 });
}

async function saveVitals(userId, uiData) {
    if (uiData.document_type !== 'prescription' || !uiData.vitals) return;
    const date = uiData.summary.date ? new Date(uiData.summary.date) : new Date();
    const vitals = ['bp', 'pulse', 'temperature', 'weight']
        .filter(type => uiData.vitals[type])
        .map(type => ({ userId, type, value: uiData.vitals[type], date }));
    if (vitals.length) await Vital.insertMany(vitals);
}

module.exports = { runJob, saveVitals, writeBundles };
