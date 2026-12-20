const mongoose = require('mongoose');

const connectDB = async () => {
    const uri = process.env.MONGO_URI;

    if (!uri) {
        console.error('[Database] FATAL: MONGO_URI environment variable is required.');
        process.exit(1);
    }

    try {
        await mongoose.connect(uri);
        console.log(`[Database] MongoDB Connected to cluster.`);
    } catch (err) {
        console.error(`[Database Error] ${err.message}`);
        console.error('[Database] Exiting due to connection failure.');
        process.exit(1);
    }
};

module.exports = connectDB;
