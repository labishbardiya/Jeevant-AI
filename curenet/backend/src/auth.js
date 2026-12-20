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
    next();
};
