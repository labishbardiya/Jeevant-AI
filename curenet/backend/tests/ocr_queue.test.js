const assert = require('node:assert/strict');
const { test } = require('node:test');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Record = require('../src/models/recordModel');
const { claimJob, finishJob } = require('../src/services/scanQueue');

test('competing claims and stale writes preserve one scan result', async t => {
    const mongo = await MongoMemoryServer.create();
    t.after(async () => { await mongoose.disconnect(); await mongo.stop(); });
    await mongoose.connect(mongo.getUri());
    await Record.init();
    const job = await Record.create({ jobId: 'fixture', sourceBytes: Buffer.from('fixture'), status: 'pending' });
    const claims = await Promise.all(Array.from({ length: 12 }, () => claimJob()));
    const owners = claims.filter(Boolean);
    assert.equal(owners.length, 1);
    assert.equal((await Record.findById(job._id)).sourceBytes, undefined);

    await Record.updateOne({ _id: job._id }, { $set: { leaseExpiresAt: new Date(0) } });
    const replacement = await claimJob();
    assert.notEqual(replacement.leaseToken, owners[0].leaseToken);
    assert.equal(replacement.attempts, 2);
    assert.equal(await finishJob(owners[0], { status: 'failed', error: 'late attempt' }), false);
    assert.equal(await finishJob(replacement, { status: 'completed' }), true);
    assert.equal(await finishJob(owners[0], { status: 'failed' }), false);
    const record = await Record.collection.findOne({ _id: job._id });
    assert.equal(record.status, 'completed');
    assert.equal(record.sourceBytes, undefined);
    assert.equal(record.error, undefined);
});
