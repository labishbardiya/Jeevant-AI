const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const crypto = require('node:crypto');
const Record = require('../src/models/recordModel');

test('API uses authenticated scope for reads and deletes', async t => {
    const app = express();
    app.use('/api', require('../src/auth'), require('../src/routes/recordRoutes'));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await require('events').once(server, 'listening');
    const url = 'http://127.0.0.1:' + server.address().port + '/api/';
    const config = {};
    const keys = ['east','west'].map(facility => {
        const token = crypto.randomBytes(32).toString('base64url');
        config[crypto.createHash('sha256').update(token).digest('hex')] = {facility, owner:'alice'};
        return {Authorization: 'Bearer ' + token};
    });
    process.env.JEEVANT_PRINCIPALS = JSON.stringify(config);
    const records = [{userId:'v1:east:alice', _id:'one'}];
    t.mock.method(Record, 'find', filter => ({sort: () => records.filter(r => r.userId === filter.userId)}));
    t.mock.method(Record, 'findOneAndDelete', filter => records.find(r => r.userId === filter.userId && r._id === filter._id));
    assert.equal((await fetch(url+'all')).status,401);
    for (const [index,headers] of keys.entries()){
        const result = await (await fetch(url+'all?userId=v1:east:alice',{headers})).json();
        assert.equal(result.results,1-index);
        assert.equal((await fetch(url+'one',{headers,method:'DELETE'})).status,index ? 404 : 200);
    }
});
