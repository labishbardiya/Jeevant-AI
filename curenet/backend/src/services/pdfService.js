// The scan pipeline uses the first rendered page. Hosts without PDF rendering
// send the original PDF to the vision provider, as before.
exports.prepareVisionInput = async (bytes, extension) => {
    let mimeType = extension === '.png' ? 'image/png' : 'image/jpeg';
    if (extension === '.pdf') {
        try {
            const sharp = require('sharp');
            bytes = await sharp(bytes, { page: 0, density: 300 }).png().toBuffer();
            mimeType = 'image/png';
        } catch (err) {
            mimeType = 'application/pdf';
        }
    }
    return { base64: bytes.toString('base64'), mimeType };
};
