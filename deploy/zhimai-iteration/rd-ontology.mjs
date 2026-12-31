// Trusted host configuration only. No model-provided origin, secret or acceptance.
export async function syncRdOntology(env,view,send=fetch){
 const origin=env.PAPERCLIP_RD_ONTOLOGY_ORIGIN,secret=env.PAPERCLIP_RD_ONTOLOGY_SECRET;
 if(!origin&&!secret)return {state:'not_configured'};
 if(!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin??'')||!secret||secret.length<32)return {state:'invalid_config'};
 if(!view.accepted||view.state!=='done'||view.manualTransfer||!view.verified||view.test?.verdict!=='pass'||!view.release?.matched||view.release.health!=='pass')return {state:'not_ready'};
 const {companyId,projectId,caseId,issueId,rev,candidate,test,artifact,release,verified,accepted,history}=view;
 try{
  const response=await send(origin+'/v1/rd/receipt',{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},redirect:'error',
   signal:AbortSignal.timeout(8000),body:JSON.stringify({companyId,projectId,caseId,issueId,rev,candidate,test,artifact,release,verified,accepted,history,definitionVersion:'rd-iteration-v1'})});
  if(!response.ok)return {state:'pending',status:response.status};
  const receipt=await response.json();
  if(receipt.caseId!==caseId||receipt.rev!==rev||receipt.review!=='pending'||!(/^[a-f0-9]{64}$/.test(receipt.digest)))return {state:'pending'};
  return {state:'received',receipt};
 }catch{return {state:'pending'};}
}
