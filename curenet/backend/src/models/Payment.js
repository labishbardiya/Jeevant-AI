const mongoose = require('mongoose');

// Offline reconciliation only. A reference must be independently verified
// against the merchant's statement before a trusted operator records it.
const payment = new mongoose.Schema({
    facility: {type:String,required:true,match:/^[\w-]{1,80}$/},
    reference: {type:String,required:true,unique:true,match:/^[\w.-]{4,100}$/},
    amountPaise: {type:Number,required:true,min:1,validate:Number.isSafeInteger},
    startsAt: {type:Date,required:true},
    endsAt: {type:Date,required:true,validate:function(end){return end>this.startsAt}},
    recordedBy: {type:String,required:true,match:/^[\w-]{1,80}$/}
},{timestamps:true});
payment.index({facility:1,endsAt:-1});
module.exports=mongoose.model('Payment',payment);
