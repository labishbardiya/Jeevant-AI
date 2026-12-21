const mongoose = require('mongoose');

const connectDB = async () => {
    const uri = process.env.MONGO_URI?.trim();
    if (!uri) {
        throw new Error('MONGO_URI is required.');
    }

    await mongoose.connect(uri);
    console.log('[Database] MongoDB connected.');
};

module.exports = connectDB;
