const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const Record = require('../models/recordModel');
const { runJob, saveVitals, writeBundles } = require('./workerService');

// Short leases speed failover on responsive deployments. Keep the conservative
// default for CPU-bound inference and renew every third of the lease.
const leaseMs = Number(process.env.OCR_LEASE_MS ?? 15000);
if (!Number.isSafeInteger(leaseMs) || leaseMs < 3000 || leaseMs > 120000) {
    throw new RangeError('OCR_LEASE_MS must be an integer from 3000 to 120000');
}
const maxAttempts = 3;

// A new token on every claim fences late writes from a worker that lost its lease.
function claimJob() {
    return Record.findOneAndUpdate({
        $or: [
            { status: 'pending' },
            { status: 'processing', leaseExpiresAt: { $lte: new Date() } },
            { status: 'processing', leaseExpiresAt: null } // Pre-lease records
        ]
    }, {
        $set: { status: 'processing', leaseToken: randomUUID(), leaseExpiresAt: new Date(Date.now() + leaseMs) },
        $inc: { attempts: 1 }
    }, {
        sort: { createdAt: 1, _id: 1 }, new: true, writeConcern: { w: 'majority' }
    }).select('jobId userId patientName filePath +sourceBytes +sourceExtension +attempts +leaseToken');
}

function owner(job) {
    return { _id: job._id, status: 'processing', leaseToken: job.leaseToken };
}

async function finishJob(job, result) {
    const write = await Record.updateOne(owner(job), {
        $set: result,
        $unset: { sourceBytes: '', sourceExtension: '', leaseToken: '', leaseExpiresAt: '' }
    }, { writeConcern: { w: 'majority' } });
    return write.modifiedCount === 1;
}

async function processNext() {
    const job = await claimJob();
    if (!job) return false;

    let stopped = false;
    let timer;
    const renew = async () => {
        try {
            const write = await Record.updateOne(owner(job), {
                $set: { leaseExpiresAt: new Date(Date.now() + leaseMs) }
            });
            if (!write.matchedCount) return;
        } catch (err) {
            console.error('[Worker] Could not renew scan lease:', err.name);
        }
        if (!stopped) timer = setTimeout(renew, leaseMs / 3);
    };
    timer = setTimeout(renew, leaseMs / 3);
    try {
        let result;
        if (job.attempts > maxAttempts) {
            result = { status: 'failed', errorCode: 'RETRIES_EXHAUSTED', error: 'Scan interrupted repeatedly. Please upload it again.' };
        } else {
            try {
                result = await runJob(job);
            } catch (err) {
                result = { status: 'failed', error: err.message };
            }
        }

        // Persistence failures leave the source recoverable for the next lease owner.
        const committed = await finishJob(job, result);
        if (committed && result.status === 'completed') {
            await saveVitals(job.userId, result.uiData);
            if (process.env.OCR_EXPORT_BUNDLES === 'true') await writeBundles(job.jobId, result);
        }
        return true;
    } finally {
        stopped = true;
        clearTimeout(timer);
    }
}

// Each process works through one scan at a time. Capacity grows with replica count.
async function startWorker() {
    for (;;) {
        try {
            if (await processNext()) continue;
        } catch (err) {
            console.error('[Worker] Queue operation failed:', err.name);
        }
        await delay(500);
    }
}

module.exports = { startWorker, claimJob, finishJob };
