// Credentials and pending reports stay in this tab only.
let bearer = ''
const remote = location.pathname.startsWith('/workspace')
function api(path,options={}) {
  return fetch('/api/'+path,{...options,headers:{...options.headers,Authorization:'Bearer '+bearer}})
}
async function historyList(){
  const r=await api('records/all')
  if(!r.ok)throw Error()
  $('history').replaceChildren()
  for(const report of (await r.json()).data){
    if(!report.review?.reference)continue
    const item=document.createElement('details'), title=document.createElement('summary')
    title.textContent=report.review.reportDate+' · '+report.review.reference+' · '+report.review.actor
    const lines=document.createElement('pre')
    lines.textContent=report.uiData.lab_results.map(r=>[r.test_name,r.value,r.unit].join('  ')).join('\n')
    item.append(title,lines)
    $('history').append(item)
  }
}
if(remote){
  $('login').hidden=false
  $('publish').hidden=false
  $('demo').hidden=true
  $('pick').disabled=true
  $('connect').onclick=async()=>{
    $('connect').disabled=true
    bearer=$('token').value.trim()
    $('token').value=''
    try{
      const r=await api('workspace/session')
      if(r.status===402){bearer='';$('status').textContent='No active facility subscription. Contact the billing administrator.';return}
      if(!r.ok)throw Error()
      const user=await r.json()
      if(user.role!=='reviewer'||Date.parse(user.paidUntil)<=Date.now())throw Error()
      await historyList()
      $('login').hidden=true
      $('account').textContent=user.facility+' / '+user.actor+' · Patient ID '+user.owner+' · Active until '+new Date(user.paidUntil).toLocaleDateString()
      $('pick').disabled=false
      $('status').textContent='Check the patient ID before importing.'
    }catch{
      bearer=''
      $('status').textContent='Could not connect. Check your reviewer key and subscription.'
    }finally{$('connect').disabled=false}
  }
  $('publish').onclick=async()=>{
    const job=current
    const data={owner:$('patient').value.trim(),reference:$('reference').value.trim(),reportDate:$('date').value,
      rows:Array.from(rows.children,d=>Array.from(d.children).slice(0,3).map(i=>i.value))}
    if(!data.owner||!data.reportDate||!data.reference){$('status').textContent='Enter patient ID, report reference and date.';return}
    if(!confirm('Save '+data.reference+' for patient '+data.owner+'?'))return
    $('publish').disabled=true
    try{
      const r=await api('workspace/reports',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
      if(!r.ok){
        $('status').textContent=({409:'Reference already saved. Check history.',403:'Patient ID does not match.',402:'Subscription expired.'})[r.status]||'Save failed. Check report fields and connection.'
        return
      }
      $('status').textContent='Saved '+data.reference+'.'
      try{await historyList()}catch{$('status').textContent='Saved. Reconnect to refresh history.'}
    }catch{$('status').textContent='Connection lost. Check history before retrying.'}
    finally{update()}
  }
}
