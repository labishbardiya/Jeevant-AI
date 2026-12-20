const express = require('express');
const { randomUUID, createHash } = require('node:crypto');
const extract=require('../services/localText');
const Record = require('../models/recordModel');
const router = express.Router();

router.get('/session', (req,res) => res.json(req.identity));
router.use((req,res,next) => {
    if (req.identity.role !== 'reviewer') return res.sendStatus(403);
    if (Date.parse(req.identity.paidUntil) <= Date.now()) return res.sendStatus(402);
    next();
});

router.post('/extract', express.raw({type:'*/*',limit:8000000}), async (req,res) => {
    if (!Buffer.isBuffer(req.body)) return res.sendStatus(400);
    try {
        res.type('text/plain').send(await extract(req.body));
    } catch(err){ res.sendStatus(err.status || 422); }
});

router.post('/reports', async (req,res,next) => {
    const {owner,rows,reportDate,reference} = req.body || {};
    if (owner !== req.identity.owner) return res.sendStatus(403);
    if (typeof reference !== 'string' || !/^[\w.-]{1,64}$/.test(reference) ||
        typeof reportDate !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(reportDate) ||
        !Number.isFinite(Date.parse(reportDate)) || new Date(reportDate).toISOString().slice(0,10)!==reportDate ||
        !Array.isArray(rows) || !rows.length || rows.length>200) return res.sendStatus(400);
    const results = [];
    for (const row of rows) {
        if (!Array.isArray(row) || row.length!==3 ||
            !row.every(v => typeof v==='string' && v.trim() && v.length<=100 && !/[<>\x00-\x1f]/.test(v))) return res.sendStatus(400);
        const [test_name,value,unit] = row.map(v=>v.trim());
        results.push({test_name,value,unit});
    }
    const key = createHash('sha256').update(JSON.stringify([req.owner,reference])).digest('hex');
    try {
        const record = await Record.create({
            userId:req.owner, jobId:randomUUID(), status:'completed', reviewKey:key,
            review:{reference,reportDate,actor:req.identity.actor},
            uiData:{document_type:'lab_report',lab_results:results,
                    summary:{diagnosis:'Reviewed lab report ' + reference}},
            clinical_atoms:results.map(r=>({type:'observation',name:r.test_name,value:r.value,unit:r.unit,date:reportDate}))
        });
        res.status(201).json({id:record.id});
    } catch (err) {
        if (err.code===11000) return res.sendStatus(409);
        next(err);
    }
});
module.exports = router;
