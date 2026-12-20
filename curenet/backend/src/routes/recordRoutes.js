const express = require('express');
const router = express.Router();
const Record = require('../models/recordModel');
const { generateEmbedding } = require('../services/embeddingService');

/**
 * @route GET /api/records/all
 * @desc Fetch all clinical records. Scoped by authenticated owner.
 */
router.get('/all', async (req, res) => {
    try {
        const filter = { status: 'completed' };
        filter.userId = req.owner;
        if (req.identity.role === 'reviewer') {
            filter.reviewKey = {$exists:true};
            const data = await Record.find(filter,'review uiData.lab_results').sort({createdAt:-1});
            return res.json({status:'success',results:data.length,data});
        }
        const records = await Record.find(filter).sort({ createdAt: -1 });
        res.status(200).json({
            status: 'success',
            results: records.length,
            data: records
        });
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch records: ' + err.message });
    }
});

/**
 * @route POST /api/records/search/semantic
 * @desc Perform semantic search across clinical records using vector embeddings.
 */
router.post('/search/semantic', async (req, res) => {
    const { query } = req.body;
    if (typeof query !== 'string' || !query.trim() || query.length > 256) return res.sendStatus(400);
    try {
        if(process.env.ALLOW_EXTERNAL_AI!=='1') throw new Error('Use local search');
        const queryVector = await generateEmbedding(query);
        
        // ATLAS VECTOR SEARCH (Aggregations)
        const results = await Record.aggregate([
            {
                "$vectorSearch": {
                    "index": "vector_index",
                    "path": "vector_embedding",
                    "queryVector": queryVector,
                    "numCandidates": 100,
                    "limit": 10,
                    "filter": { "userId": req.owner }
                }
            },
            {
                "$project": {
                    "uiData": 1,
                    "abdmContext": 1,
                    "score": { "$meta": "vectorSearchScore" }
                }
            }
        ]);

        res.status(200).json({
            status: 'success',
            results: results.length,
            data: results
        });
    } catch (err) {
        const userId = req.owner;
        const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const fallbackQuery = {
            $or: [
                { "uiData.summary.diagnosis": { $regex: literal, $options: 'i' } },
                { "clean_text": { $regex: literal, $options: 'i' } }
            ]
        };
        fallbackQuery.userId = userId;
        
        const fallbackResults = await Record.find(fallbackQuery).limit(10);
        
        res.status(200).json({
            status: 'success',
            results: fallbackResults.length,
            data: fallbackResults,
            isFallback: true
        });
    }
});

/**
 * @route GET /api/records/atoms
 * @desc Fetch all clinical atoms for longitudinal AI reasoning. Scoped by authenticated owner.
 */
router.get('/atoms', async (req, res) => {
    try {
        const filter = { status: 'completed' };
        filter.userId = req.owner;
        const records = await Record.find(filter, 'clinical_atoms');
        let allAtoms = [];
        records.forEach(r => {
            if (r.clinical_atoms && r.clinical_atoms.length > 0) {
                allAtoms = allAtoms.concat(r.clinical_atoms);
            }
        });
        res.status(200).json({
            status: 'success',
            results: allAtoms.length,
            data: allAtoms
        });
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch atoms: ' + err.message });
    }
});

/**
 * @route DELETE /api/records/:id
 * @desc Permanently delete a record and its vector embeddings.
 */
router.delete('/:id', async (req, res) => {
    try {
        const result = await Record.findOneAndDelete({ _id: req.params.id, userId: req.owner });
        if (!result) {
            return res.status(404).json({ error: 'Record not found' });
        }
        res.status(200).json({ status: 'success', message: 'Record deleted from cloud' });
    } catch (err) {
        res.status(500).json({ error: 'Failed to delete record: ' + err.message });
    }
});

module.exports = router;
