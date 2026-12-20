const {spawn}=require('node:child_process');
const path=require('node:path');
let active=0;
module.exports = async function extract(data){
    if (active>=3) throw Object.assign(new Error('Busy'),{status:503});
    active++;
    try {
        return await new Promise((resolve,reject)=>{
            const child=spawn('python3',[path.resolve(__dirname,'../../../pilot/server.py'),'--extract'],
                {timeout:45000,stdio:['pipe','pipe','ignore'],env:{PATH:process.env.PATH,LANG:'C.UTF-8'}});
            let text='';
            child.stdout.setEncoding('utf8');
            child.stdout.on('data',chunk=>{text+=chunk});
            child.once('error',reject);
            child.stdin.on('error',()=>{});
            child.once('close',code=>{
                if(code || !text.trim()) reject(new Error('Unable to read document'));
                else resolve(text);
            });
            child.stdin.end(data);
        });
    } finally { active--; }
};
