const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const Record = require('../src/models/recordModel');

test('the server exits without claiming readiness when MongoDB cannot connect', () => {
    for (const uri of ['', 'invalid-mongodb-uri']) {
        const result = spawnSync(process.execPath, ['src/server.js'], {
            cwd: require('node:path').resolve(__dirname, '..'),
            env: { ...process.env, MONGO_URI: uri, PORT: '0' },
            encoding: 'utf8',
            timeout: 5000
        });
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /MongoDB connection failed/);
        assert.doesNotMatch(result.stdout, /Server running/);
    }
});

test('scan streams deliver saved results and live completions once', async (t) => {
    const { streamScanStatus, getScanStatus } = require('../src/controllers/ocrController');
    let liveStatus = 'processing';

    const done = new Record({ jobId: 'done', status: 'completed', fhirBundle: { resourceType: 'Bundle' } });
    const failed = new Record({ jobId: 'failed', status: 'failed', error: 'Fixture declined', errorCode: 'NOT_MEDICAL' });
    let lookupStarted;
    const inFlight = new Promise(resolve => { lookupStarted = resolve; });
    t.mock.method(Record, 'findOne', async ({ jobId }) => {
        if (jobId === 'done') return done;
        if (jobId === 'failed') return failed;
        if (jobId === 'live') {
            lookupStarted();
            return { jobId, status: liveStatus };
        }
        return null;
    });

    const app = express();
    app.get('/stream/:jobId', streamScanStatus);
    app.get('/status/:jobId', getScanStatus);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => {
        server.close();
        server.closeAllConnections();
    });
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    const responseFor = path => fetch(url + path, { signal: AbortSignal.timeout(4000) });
    const eventsFrom = async response => (await response.text()).trim().split('\n\n').filter(event => event.startsWith('data: '))
        .map(event => JSON.parse(event.slice('data: '.length)));

    const [connected, completed] = await eventsFrom(await responseFor('/stream/done'));
    assert.equal(connected.status, 'connected');
    assert.equal(completed.status, 'success');
    assert.equal(completed.data.fhir_bundle.resourceType, 'Bundle');

    const [, failedEvent] = await eventsFrom(await responseFor('/stream/failed'));
    assert.deepEqual(failedEvent, {
        status: 'error',
        data: { jobId: 'failed', state: 'failed', error: 'Fixture declined', error_code: 'NOT_MEDICAL' }
    });
    const { data } = await (await responseFor('/status/failed')).json();
    assert.equal(data.error, failedEvent.data.error);
    assert.equal(data.error_code, failedEvent.data.error_code);

    const [, missing] = await eventsFrom(await responseFor('/stream/missing'));
    assert.equal(missing.data.error, 'Job ID not found.');

    const pendingResponse = responseFor('/stream/live');
    await inFlight;
    liveStatus = 'completed';
    const events = await eventsFrom(await pendingResponse);
    assert.deepEqual(events.map(event => event.status), ['connected', 'success']);
});
