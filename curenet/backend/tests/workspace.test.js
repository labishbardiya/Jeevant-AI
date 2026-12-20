const test = require('node:test');
const assert = require('node:assert/strict');
const {randomBytes,createHash} = require('node:crypto');
const {once} = require('node:events');
const mongoose = require('mongoose');
const {MongoMemoryServer} = require('mongodb-memory-server');
const app = require('../src/server');

test('review, persistence, patient retrieval, sharing and revocation', {timeout:120000}, async t => {
    const config={};
    function issue(role,actor,facility='east',paidUntil='2099-01-01'){
        const key=randomBytes(32).toString('base64url');
        config[createHash('sha256').update(key).digest('hex')]={facility,owner:'user_123456',role,actor,paidUntil};
        return key;
    }
    const reviewer=issue('reviewer','staff'),patient=issue('patient','patient');
    const outsider=issue('patient','patient','west'),doctor=issue('doctor','doc'),other=issue('doctor','other');
    const expired=issue('reviewer','staff','east','2020-01-01');
    const unpaid=issue('reviewer','staff','west','2020-01-01');
    process.env.JEEVANT_PRINCIPALS=JSON.stringify(config);
    const db=await MongoMemoryServer.create();
    t.after(async()=>{await mongoose.disconnect();await db.stop()});
    await mongoose.connect(db.getUri());
    await require('../src/models/recordModel').init();
    const server=app.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>server.close());
    const base='http://127.0.0.1:'+server.address().port;
    const call=(key,path,body,grant)=>fetch(base+'/api/'+path,{
        method:body?'POST':'GET',body:JSON.stringify(body),
        headers:{Authorization:'Bearer '+key,'Content-Type':'application/json','X-Access-Request':grant||''}
    });
    const report={owner:'user_123456',reference:'R1',reportDate:'2026-01-01',rows:[['Glucose','91','mg/dL']]};
    const save=(key,data=report)=>call(key,'workspace/reports',data);
    assert.equal((await save(patient)).status,403);
    assert.equal((await save(expired)).status,402);
    const pay=()=>require('node:util').promisify(require('node:child_process').execFile)(process.execPath,
        [require.resolve('../scripts/record-payment'),'east','TEST-0001','149900','2025-01-01','2099-01-01','testOperator'],
        {env:{...process.env,MONGO_URI:db.getUri()}});
    await pay();
    await assert.rejects(pay(),/Duplicate payment reference/);
    assert.equal((await call(expired,'workspace/session')).status,200);
    assert.equal((await call(unpaid,'workspace/session')).status,402);
    assert.equal((await save(reviewer,{...report,rows:[]})).status,400);
    assert.equal((await save(reviewer,{...report,owner:'wrong'})).status,403);
    assert.deepEqual((await Promise.all([save(reviewer),save(reviewer)])).map(r=>r.status).sort(),[201,409]);
    assert.equal((await (await call(outsider,'records/all?userId=user_123456')).json()).results,0);
    assert.equal((await (await call(patient,'records/atoms')).json()).data[0].value,'91');
    const {shareId}=await (await call(patient,'emergency/share',{name:'Demo'})).json();
    assert.ok(shareId);
    const {requestId}=await (await call(doctor,'access/request',{shareId})).json();
    assert.ok(requestId);
    const read=key=>call(key,'records/all',undefined,requestId);
    assert.equal((await read(doctor)).status,403);
    assert.equal((await call(patient,'access/respond',{requestId,action:'approved'})).status,200);
    assert.equal((await read(doctor)).status,200);
    assert.equal((await read(other)).status,403);
    assert.equal((await call(patient,'access/revoke/'+requestId,{})).status,200);
    assert.equal((await read(doctor)).status,403);
    if(process.env.BROWSER_TEST==='1'){
        const browser=await require('playwright').chromium.launch({channel:'chrome'});
        t.after(()=>browser.close());
        const page=await browser.newPage();
        page.setDefaultTimeout(8000);
        page.on('pageerror',console.error);
        page.on('dialog',d=>d.accept());
        const fixture=await browser.newPage();
        await fixture.setContent('<body style="font:32px Arial">Glucose 91 mg/dL<br>Sodium 139 mmol/L</body>');
        const pdf=await fixture.pdf(),png=await fixture.screenshot();
        await page.goto(base+'/workspace');
        await page.fill('#token',reviewer);
        await page.click('#connect');
        await page.waitForSelector('#history details');
        await page.setInputFiles('#file',[{name:'test.png',mimeType:'image/png',buffer:png},{name:'test.pdf',mimeType:'application/pdf',buffer:pdf}]);
        await page.waitForSelector('#inbox button:nth-child(2)');
        for(const item of await page.locator('#inbox button').all()){
            await item.click();
            assert.equal(await page.locator('#rows .row').count(),2);
        }
        await page.locator('[aria-label=Value]').first().fill('92');
        for(const c of await page.locator('[type=checkbox]').all())await c.check();
        await page.fill('#reference','R2');
        await page.fill('#patient',report.owner);
        await page.fill('#date',report.reportDate);
        await page.click('#publish');
        await page.waitForSelector('#history details:nth-child(2)');
        await page.reload();
        await page.fill('#token',reviewer);
        await page.click('#connect');
        await page.waitForSelector('#history details:nth-child(2)');
        assert.match(await page.locator('#history').textContent(),/92/);
        const records=await (await read(patient)).json();
        assert.equal(records.data[0].uiData.lab_results[0].value,'92');
        const portal=await browser.newPage();
        portal.setDefaultTimeout(12000);
        portal.on('pageerror',console.error);
        await portal.goto(base+'/portal/');
        await portal.fill('#doctor-key',doctor);
        await portal.fill('#share-id-input',shareId);
        await portal.click('button[onclick="handleManualInput()"]');
        await portal.waitForFunction(()=>document.querySelector('#waiting-request-id').textContent.length>20);
        const grant=await portal.textContent('#waiting-request-id');
        assert.equal((await call(patient,'access/respond',{requestId:grant,action:'approved'})).status,200);
        await portal.getByRole('button',{name:/Clinical Records/}).click();
        await portal.waitForSelector('#records-timeline .record-item');
        assert.match(await portal.innerText('#records-timeline'),/R2/);
        await portal.locator('.record-item').first().click();
        await portal.waitForSelector('#view-record-detail.active');
        assert.match(await portal.innerText('#record-detail-content'),/Glucose.*92/);
        await call(patient,'access/revoke/'+grant,{});
        await portal.waitForSelector('#view-revoked.active');
        assert.equal(await portal.textContent('#record-detail-content'),'');
        const form=new FormData();
        form.append('file',new Blob([pdf],{type:'application/pdf'}),'fixture.pdf');
        const upload=await fetch(base+'/api/ocr/scan',{method:'POST',headers:{Authorization:'Bearer '+patient},body:form});
        assert.equal(upload.status,202);
        const {data:{jobId}}=await upload.json();
        assert.equal((await call(outsider,'ocr/status/'+jobId)).status,404);
        await new Promise(resolve=>setTimeout(resolve,400));
        const stream=await call(patient,'ocr/stream/'+jobId);
        assert.match(await stream.text(),/Glucose/);
        if(process.env.FLUTTER_TEST==='1'){
            await require('node:util').promisify(require('node:child_process').execFile)(
                'flutter',['test','--no-pub','--dart-define=BACKEND_URL='+base,'test/workspace_test.dart'],
                {cwd:require('node:path').resolve(__dirname,'../..'),env:{...process.env,TEST_PATIENT_KEY:patient}}
            ).catch(err=>{console.error(err.stdout);throw err});
        }
    }
});
