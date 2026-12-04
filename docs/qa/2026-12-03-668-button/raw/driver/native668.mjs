// #668 real uncertain-script fixture. Preparation only. No PID attachment or sweep.
import { spawn } from 'node:child_process';
import { open, readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(check,ms=60000){const end=Date.now()+ms;while(!await check()){if(Date.now()>end)throw Error('Bounded native fixture wait expired');await delay(50);}}
export async function uncertain668(binding,request) {
  if(!binding.nativeChildSpawnGranted||!binding.inheritedJobNoBreakawayVerified) throw Error('No fixed native-child/Job grant');
  const root=binding.nativeRoot, marker=join(root,'marker'), release=join(root,'release');
  const servers=[]; let callNo=0; let closed=false; let closePromise;
  const git=()=>Object.entries(process.env).filter(([k])=>k.toUpperCase().startsWith('GIT_')).map(([k,v])=>[k.toUpperCase(),v]).sort(([a],[b])=>a<b?-1:a>b?1:0);
  if(createHash('sha256').update(JSON.stringify(git())).digest('hex')!==process.env.QA668_GIT_CONTEXT_SHA256)throw Error('Native Git context differs');
  async function boot(label) {
    const out=await open(join(root,label+'.stdout.txt'),'wx'),err=await open(join(root,label+'.stderr.txt'),'wx');
    const receipt=join(root,label+'.startup.json');
    // Full inherited environment, explicit fixed non-Git overrides only. No allowlist/removals.
    const env={...process.env,GG_DATA_DIR:root,GG_DB_URL:'file:'+join(root,'graphgoblin.db'),GG_HOST:'127.0.0.1',GG_PORT:String(binding.nativePort),
      GG_REQUIRE_API_KEY:'false',GG_OLLAMA_ENABLED:'false',GG_JEV_API_KEY:'',JEV_API_KEY:'',OPENAI_API_KEY:'',ANTHROPIC_API_KEY:'',AZURE_OPENAI_API_KEY:'',
      GG_MASTER_KEY:Buffer.alloc(32,9).toString('base64'),GG_WEB_DIST:binding.webDist,QA668_CHILD_STARTUP:receipt,QA668_CHILD_API_SHA256:binding.apiSha256,QA668_CHILD_NONCE:binding.nonce};
    const child=spawn(binding.node,['--require',binding.childPreload,binding.apiEntry],{cwd:binding.apiRoot,env,stdio:['ignore',out.fd,err.fd],detached:false,windowsHide:true});
    const exit=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});
    const server={label,child,exit,out,err,receipt};servers.push(server);
    await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
    await until(async()=>{if(child.exitCode!==null||child.signalCode!==null)throw Error('Owned API exited during startup');try{return (await request.get(binding.nativeOrigin+'/loops')).ok();}catch{return false;}});
    const startup=JSON.parse(await readFile(receipt,'utf8'));
    if(startup.nonce!==binding.nonce||startup.pid!==child.pid||startup.parentPid!==process.pid||startup.apiSha256!==binding.apiSha256||startup.version!=='v22.23.4')throw Error('Owned API startup binding differs');
    await writeFile(join(root,label+'.owned.json'),JSON.stringify({label,pid:child.pid,spawnfile:child.spawnfile,spawnargs:child.spawnargs,startup,publicStartupProven:true,detached:false,jobPolicy:'inherited root Job: KILL_ON_JOB_CLOSE, no breakaway; root must independently record Job-zero closure'})+'\n',{flag:'wx'});
    return server;
  }
  async function call(method,path,data){
    callNo++;const response=await request[method](binding.nativeOrigin+path,data===undefined?undefined:{data});
    if(!response.ok())throw Error('Native disposable API refusal '+method+' '+path+' '+response.status());
    return response.json();
  }
  const count=async()=>{try{return (await readFile(marker,'utf8')).match(/effect\n/g)?.length??0;}catch{return 0;}};
  const inactive=async()=>!(await readdir(root)).filter(n=>n.startsWith('marker.active-')).some(n=>{const suffix=n.slice('marker.active-'.length);if(!/^\d+$/.test(suffix)||!Number.isSafeInteger(Number(suffix))||Number(suffix)<=0)throw Error('Malformed owned marker PID hint');try{process.kill(Number(suffix),0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}});
  let source;
  try {
    let server=await boot('api-first');
    const definition={schemaVersion:1,name:'QA668 real script',nodes:[{id:'start',kind:'trigger',label:'Start',config:{type:'manual'}},{id:'script',kind:'script',label:'Effect',config:{command:binding.node,args:[binding.markerScript,marker,release,'60000'],cwd:root}},{id:'done',kind:'exit',label:'Done',config:{}}],edges:[{id:'a',from:{node:'start',port:'out'},to:{node:'script'}},{id:'b',from:{node:'script',port:'out'},to:{node:'done'}}]};
    definition.schemaVersion=binding.definitionFormat;
    const {loop}=await call('post','/loops',{definition});await call('post','/loops/'+loop.id+'/publish');
    const {run}=await call('post','/loops/'+loop.id+'/runs',{});source=run.id;
    await until(async()=>await count()===1);
    // Node retains this exact created ChildProcess native handle. No caller PID/process lookup.
    if(!server.child.kill('SIGKILL'))throw Error('Owned first API termination refused');
    await server.exit;
    await writeFile(release,'done',{flag:'wx'});await until(inactive,10000);
    server=await boot('api-second');
    await until(async()=>{const r=await call('get','/runs/'+source);return r.failure?.code==='SCRIPT_OUTCOME_UNCERTAIN'&&!!r.recovery?.scriptConsent;});
    return {id:source,origin:binding.nativeOrigin,count,call,dispose:close,finish:async()=>{try{if(await count()!==2)throw Error('Expected one deliberate replay effect after cancelled review');await until(inactive,10000);}finally{await close();}}};
  } catch(error){try{await close();}catch(cleanup){throw new AggregateError([error,cleanup],'Native fixture and cleanup failed');}throw error;}
  function close(){
    if(closed)return Promise.resolve();
    return closePromise??=closeOwned();
  }
  async function closeOwned(){
    const errors=[];
    await writeFile(release,'done',{flag:'a'});
    for(const s of servers){
      try{
        if(s.child.exitCode===null&&s.child.signalCode===null&&!s.child.kill('SIGKILL'))throw Error('Owned API teardown refused');
        const result=await Promise.race([s.exit,delay(30000).then(()=>{throw Error('Owned API close deadline');})]);
        await writeFile(join(root,s.label+'.closed.json'),JSON.stringify({pid:s.child.pid,result,exactCreatedChildClosed:true})+'\n',{flag:'wx'});
      }catch(error){errors.push(error);}
      finally{for(const file of [s.out,s.err])try{await file.close();}catch(error){errors.push(error);}}
    }
    if(errors.length)throw new AggregateError(errors,'Owned child/file closure unconfirmed; root Job closure still mandatory');
    await until(inactive,10000);
    await writeFile(join(root,'fixture-complete.json'),JSON.stringify({source,publicCalls:callNo,markers:await count(),ownedChildrenClosed:true,requiresOuterJobZero:true,privateFilesRetained:true})+'\n',{flag:'wx'});
    closed=true;
  }
}

