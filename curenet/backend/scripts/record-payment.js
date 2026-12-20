require('dotenv').config();
const mongoose = require('mongoose');
const Payment = require('../src/models/Payment');

async function recordPayment() {
    const [facility,reference,amount,startsAt,endsAt,recordedBy] = process.argv.slice(2);
    if (!recordedBy || !/^\d+$/.test(amount)) {
        throw new Error('Expected facility, reference, integer paise, start, end, operator');
    }
    const payment=new Payment({facility,reference,amountPaise:Number(amount),startsAt,endsAt,recordedBy});
    await payment.validate();
    await mongoose.connect(process.env.MONGO_URI);
    await Payment.init();
    await payment.save();
    console.log('Payment recorded for',facility,'through',payment.endsAt.toISOString());
}
recordPayment().catch(err=>{
    console.error(err.code===11000?'Duplicate payment reference':'Payment not recorded. Check arguments and database configuration.');
    process.exitCode=1;
}).finally(()=>mongoose.disconnect());
