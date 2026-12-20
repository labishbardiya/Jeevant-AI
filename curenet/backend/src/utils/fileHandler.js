const multer = require('multer');

// Limit concurrent multipart parsing and MongoDB writes to bound resident upload bytes.
const parse = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 4, fieldSize: 4096 }
}).any();

let active = 0;

exports.acceptScan = (submit) => (req, res, next) => {
    if (active >= 4) {
        return res.set('Retry-After', '1').status(503).json({ error: 'Upload capacity reached. Retry shortly.' });
    }
    active++;
    parse(req, res, async (error) => {
        try {
            if (error) {
                const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
                return res.status(status).json({ error: 'Send one JPEG, PNG, or PDF up to 10 MiB.' });
            }
            await submit(req, res);
        } catch (err) {
            next(err);
        } finally {
            active--;
        }
    });
};

exports.sourceExtension = (bytes) => {
    if (bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) return '.pdf';
    if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return '.png';
    if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return '.jpg';
    return null;
};
