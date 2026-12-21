const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const Record = require('../src/models/recordModel');
const ocrRoutes = require('../src/routes/ocrRoutes');

test('uploads enforce document type, size, file count, and admission limits before accepting a scan', async t => {
    const app = express();
    app.use('/api/ocr', ocrRoutes);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => { server.closeAllConnections(); server.close(); });
    await once(server, 'listening');
    let saves = 0;
    let release, atCapacity;
    const waitForDb = new Promise(resolve => { release = resolve; });
    const full = new Promise(resolve => { atCapacity = resolve; });
    t.mock.method(Record.prototype, 'save', async function () {
        assert.equal(this.sourceExtension, '.pdf');
        if (++saves === 4) atCapacity();
        await waitForDb;
    });
    const send = (...blobs) => {
        const body = new FormData();
        for (const blob of blobs) body.append('document', blob, 'scan');
        return fetch(`http://127.0.0.1:${server.address().port}/api/ocr/scan`, {
            method: 'POST', body, signal: AbortSignal.timeout(5000)
        });
    };
    const pdf = new Blob(['%PDF-1.7 fixture']);
    assert.equal((await send(new Blob(['unrecognized']))).status, 415);
    assert.equal((await send(pdf, pdf)).status, 400);
    assert.equal((await send(new Blob([Buffer.alloc(10 * 1024 * 1024 + 1)]))).status, 413);
    assert.equal(saves, 0);
    const uploads = Array.from({ length: 4 }, () => send(pdf));
    try {
        await full;
        const busy = await send(pdf);
        assert.equal(busy.status, 503);
        assert.equal(busy.headers.get('retry-after'), '1');
    } finally {
        release();
    }
    for (const res of await Promise.all(uploads)) assert.equal(res.status, 202);
    assert.equal((await send(pdf)).status, 202);
});
