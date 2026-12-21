const mongoose = require('mongoose');

const RecordSchema = new mongoose.Schema({
    jobId: {
        type: String,
        required: true,
        index: true
    },
    userId: {
        type: String,
        default: 'anonymous',
        index: true
    },
    patientName: {
        type: String
    },
    error: {
        type: String
    },
    errorCode: {
        type: String
    },
    status: {
        type: String,
        enum: ['pending', 'processing', 'completed', 'failed'],
        default: 'pending'
    },
    recordId: {
        type: String
    },
    raw_text: {
        type: String
    },
    clean_text: {
        type: String
    },
    confidence_score: {
        type: Number
    },
    abdmContext: {
        isReadyForLink: { type: Boolean, default: false },
        hiType: { type: String, default: 'DiagnosticReport' }, 
        displayString: { type: String }
    },
    warnings: [{
        type: String
    }],
    // The source is stored with the pending job so a different host can retry it.
    sourceBytes: { type: Buffer, select: false },
    sourceExtension: { type: String, select: false },
    leaseToken: { type: String, select: false },
    leaseExpiresAt: { type: Date, select: false },
    attempts: { type: Number, select: false },
    filePath: {
        type: String
    },
    fhirBundle: {
        type: Object
    },
    uiData: {
        type: Object
    },
    clinical_atoms: [{
        type: { type: String }, // 'medication' | 'observation' | 'condition'
        name: String,
        value: String,
        unit: String,
        date: String,
        metadata: Object
    }],
    vector_embedding: {
        type: [Number], // Array of floats for Atlas Vector Search
        index: true
    }
}, { timestamps: true });

RecordSchema.index({ status: 1, createdAt: 1, _id: 1 });
RecordSchema.index({ status: 1, leaseExpiresAt: 1 });

module.exports = mongoose.model('Record', RecordSchema);
