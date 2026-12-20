const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lmS8AAAAASUVORK5CYII=', 'base64');

async function startReplica(t, root, uri, ollama) {
    await fs.cp(path.resolve(__dirname, '../src'), path.join(root, 'src'), { recursive: true });
    const reservation = net.createServer().listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    const port = reservation.address().port;
    await new Promise(resolve => reservation.close(resolve));

    const child = spawn(process.execPath, ['src/server.js'], {
        cwd: root,
        env: {
            PATH: process.env.PATH, NODE_PATH: path.resolve(__dirname, '../node_modules'),
            MONGO_URI: uri, OLLAMA_URL: ollama, PORT: String(port), NODE_ENV: 'test',
            TMPDIR: root, OCR_LEASE_MS: "3000"
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    const stopped = once(child, 'exit');
    let log = '';
    child.stdout.on('data', data => { log += data; });
    child.stderr.on('data', data => { log += data; });
    const kill = async () => {
        child.kill('SIGKILL');
        await stopped;
    };
    t.after(kill);
    const url = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 100; i++) {
        const ready = await fetch(url).then(r => r.ok, () => false);
        if (ready) return { url, kill };
        if (child.exitCode !== null) break;
        await delay(50);
    }
    throw new Error('Replica failed to start: ' + log);
}

async function upload(url) {
    const body = new FormData();
    body.set('userId', 'synthetic-test');
    body.set('file', new Blob([png], { type: 'image/png' }), 'fixture.png');
    const response = await fetch(url + '/api/ocr/scan', { method: 'POST', body });
    assert.equal(response.status, 202);
    return (await response.json()).data.jobId;
}

async function events(response) {
    return (await response.text()).split('\n').filter(line => line.startsWith('data: '))
        .map(line => JSON.parse(line.slice(6)));
}

test('another replica finishes an accepted scan after the worker dies and streams its result', { timeout: 90000 }, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'curenet-test-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const mongo = await MongoMemoryServer.create();
    t.after(() => mongo.stop());
    const db = await mongoose.createConnection(mongo.getUri()).asPromise();
    t.after(() => db.close());

    let calls = 0;
    let active = 0;
    let peak = 0;
    let received;
    const firstAttempt = new Promise(resolve => { received = resolve; });
    const provider = http.createServer(async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/api/tags') return res.end('{}');
        let body = '';
        for await (const chunk of req) body += chunk;
        const image = JSON.parse(body).messages[0].content[1].image_url.url;
        if (image !== 'data:image/png;base64,' + png.toString('base64')) {
            res.writeHead(400).end('{}');
            return;
        }
        if (++calls === 1) {
            received(); // Hold the first worker inside inference until the test kills it.
            return;
        }
        active++;
        peak = Math.max(peak, active);
        // The recovered job must renew its lease before the mock returns.
        await delay(calls === 2 ? 4200 : 250);
        active--;
        const result = { patient_name: 'Synthetic Fixture', medications: [{ name: 'Fixture A' }] };
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }));
    }).listen(0, '127.0.0.1');
    await once(provider, 'listening');
    t.after(() => { provider.closeAllConnections(); provider.close(); });
    const ollama = 'http://127.0.0.1:' + provider.address().port;
    const a = await startReplica(t, path.join(root, 'a'), mongo.getUri(), ollama);
    const jobId = await upload(a.url);
    await firstAttempt;
    const b = await startReplica(t, path.join(root, 'b'), mongo.getUri(), ollama);
    const streamUrl = b.url + '/api/ocr/stream/' + jobId;
    const stream = await fetch(streamUrl, { signal: AbortSignal.timeout(35000) });
    await a.kill();

    const observer = await startReplica(t, path.join(root, 'observer'), mongo.getUri(), ollama);
    const messages = await events(stream);
    await observer.kill();
    assert.deepEqual(messages.map(m => m.status), ['connected', 'success']);
    const result = messages[1].data;
    assert.equal(result.jobId, jobId);
    assert.equal(result.fhir_bundle.resourceType, 'Bundle');
    assert.equal(result.ui_data.summary.patient, 'Synthetic Fixture');
    assert.equal(calls, 2);

    const replay = await events(await fetch(streamUrl, { signal: AbortSignal.timeout(3000) }));
    assert.deepEqual(replay[1].data, result);
    const poll = await (await fetch(b.url + '/api/ocr/status/' + jobId)).json();
    assert.deepEqual(poll.data, result);
    const persisted = await db.collection('records').findOne({ jobId });
    assert.equal(persisted.sourceBytes, undefined);
    assert.equal(persisted.leaseToken, undefined);

    await t.test('two replicas process eight simultaneous uploads within their concurrency bound', async () => {
        const c = await startReplica(t, path.join(root, 'c'), mongo.getUri(), ollama);
        const replicas = [b.url, c.url];
        const ids = await Promise.all(Array.from({ length: 8 }, (_, i) => upload(replicas[i % 2])));
        assert.equal(new Set(ids).size, ids.length);
        const statuses = await Promise.all(ids.map(async id => {
            const res = await fetch(b.url + '/api/ocr/stream/' + id, { signal: AbortSignal.timeout(10000) });
            return (await events(res)).at(-1).status;
        }));
        assert.ok(statuses.every(status => status === 'success'));
        assert.equal(calls, 10);
        assert.equal(peak, 2);
    });

    await t.test('older path-based jobs recover, and exhausted attempts become a clear failure', async () => {
        const filePath = path.join(root, 'legacy.png');
        await fs.writeFile(filePath, png);
        await db.collection('records').insertMany([
            { jobId: 'legacy', status: 'processing', filePath },
            { jobId: 'exhausted', status: 'processing', sourceBytes: png, attempts: 3, leaseExpiresAt: new Date(0) }
        ]);
        for (const [id, status] of [['legacy', 'success'], ['exhausted', 'error']]) {
            const res = await fetch(b.url + '/api/ocr/stream/' + id, { signal: AbortSignal.timeout(10000) });
            const terminal = (await events(res)).at(-1);
            assert.equal(terminal.status, status);
            if (id === 'exhausted') assert.equal(terminal.data.error_code, 'RETRIES_EXHAUSTED');
        }
        assert.equal((await db.collection('records').findOne({ jobId: 'exhausted' })).sourceBytes, undefined);
    });
});
