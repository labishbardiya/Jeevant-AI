const { createHash } = require('node:crypto');

// Each token is provisioned for a single facility and record owner.
// Store only digests in JEEVANT_PRINCIPALS, never issue keys in client builds.
module.exports = function authorize(req, res, next) {
    res.set('Cache-Control', 'no-store');
    const match = /^Bearer ([a-zA-Z0-9_-]{43,128})$/.exec(req.get('authorization') || '');
    if (!match) return res.sendStatus(401);
    let principals;
    try {
        principals = JSON.parse(process.env.JEEVANT_PRINCIPALS || '{}');
    } catch {
        return res.sendStatus(503);
    }
    const digest = createHash('sha256').update(match[1]).digest('hex');
    const identity = principals?.[digest];
    const valid = value => typeof value === 'string' && /^[\w-]{1,80}$/.test(value);
    if (!valid(identity?.facility) || !valid(identity?.owner)) return res.sendStatus(401);
    req.owner = 'v1:' + identity.facility + ':' + identity.owner;
    const {facility,owner,role='patient',actor=owner,paidUntil} = identity;
    if (!valid(actor) || !['patient','reviewer','doctor'].includes(role)) return res.sendStatus(401);
    if (role==='reviewer' && !identity.actor) return res.sendStatus(403);
    req.identity = {facility,owner,role,actor,paidUntil};
    if (role==='doctor') {
        if (!identity.actor) return res.sendStatus(403);
        if (req.method==='POST' && req.path==='/access/request') return next();
        if (req.method==='GET' && /^\/access\/status\/[\w-]+$/.test(req.path)) return next();
        if (req.method!=='GET' || req.path!=='/records/all') return res.sendStatus(403);
        const requestId = req.get('X-Access-Request');
        if (!requestId) return res.sendStatus(403);
        return require('./models/AccessRequest').exists({
            requestId,patientUserId:req.owner,doctorActor:actor,status:'approved',expiresAt:{$gt:new Date()}
        }).then(grant=>grant?next():res.sendStatus(403)).catch(next);
    }
    if (role==='reviewer') {
        const session = req.method==='GET' && req.path==='/workspace/session';
        const history = req.method==='GET' && req.path==='/records/all';
        const write = req.method==='POST' && ['/workspace/extract','/workspace/reports'].includes(req.path);
        if (!session && !history && !write) return res.sendStatus(403);
        if (Date.parse(paidUntil)>Date.now()) return next();
        const now = new Date();
        return require('./models/Payment').findOne({
            facility, startsAt:{$lte:now}, endsAt:{$gt:now}
        }).sort({endsAt:-1}).lean().then(payment=>{
            if (!payment) return res.sendStatus(402);
            req.identity.paidUntil=payment.endsAt.toISOString();
            next();
        }).catch(next);
    }
    next();
};
