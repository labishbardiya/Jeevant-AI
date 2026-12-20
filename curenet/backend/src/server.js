require('dotenv').config();
const express = require('express');

const path = require('path');
const connectDB = require('./config/db');

// Explicitly require the worker service to boot up the internal polling queue
require('./services/workerService'); 

const ocrRoutes = require('./routes/ocrRoutes');
const recordRoutes = require('./routes/recordRoutes');
const emergencyRoutes = require('./routes/emergencyRoutes');
const accessRoutes = require('./routes/accessRoutes');

const app = express();

// Middleware
app.use('/api', require('./auth'));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Doctor's Portal — Static Files
app.get('/vendor/qr.js',(req,res)=>res.sendFile(path.resolve(__dirname,'../node_modules/html5-qrcode/html5-qrcode.min.js')));
app.use('/portal', express.static(path.join(__dirname, '..', 'public')));

// Database initialization
app.get('/workspace.js', (req,res) => res.sendFile(path.resolve(__dirname,'../../pilot/workspace.js')));
app.get('/workspace', (req,res) => {
    res.set('Content-Security-Policy', "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src blob:; frame-ancestors 'none'");
    res.sendFile(path.resolve(__dirname,'../../pilot/index.html'));
});
app.use('/api/workspace',require('./routes/workspace'));

// API Routing
app.use('/api/ocr', ocrRoutes);
app.use('/api/records', recordRoutes);
app.use('/api/emergency', emergencyRoutes);
app.use('/api/access', accessRoutes);

app.get('/', (req, res) => {
    const ready = require('mongoose').connection.readyState===1;
    res.status(ready?200:503).json({status:ready?'ok':'unavailable'});
});

app.use((err,req,res,next) => {
    if (res.headersSent) return next(err);
    res.sendStatus(err.status === 413 ? 413 : err.status === 400 ? 400 : 500);
});
module.exports = app;
if (require.main === module) {
    connectDB().then(async () => {
        await require('./models/recordModel').init();
        app.listen(process.env.PORT || 3000, process.env.HOST || '127.0.0.1');
    });
}
