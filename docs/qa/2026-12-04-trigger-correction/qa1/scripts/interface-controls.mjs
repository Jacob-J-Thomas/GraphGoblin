import {readFile,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const checkout=resolve(process.argv[2]),scratch=resolve(process.argv[3]),require=createRequire(join(checkout,'packages/api-client/package.json')),ts=require('typescript');
const {VoiceTranscriptionSchema,ScheduledTaskInvocationSchema}=await import(pathToFileURL(join(checkout,'packages/contracts/src/index.ts')).href);
const hash=b=>createHash('sha256').update(b).digest('hex'),comparisons=[];
for(const file of ['openapi.json','src/generated/schema.ts']){const committed=await readFile(join(checkout,'packages/api-client',file)),generated=await readFile(join(scratch,'generated',file));comparisons.push({file,committedSha256:hash(committed),regeneratedSha256:hash(generated),identical:committed.equals(generated)});}
const id='01ARZ3NDEKTSV4RRFFQ69G5FAV',task={task:{id,instructions:'Read current fixture invoices.',inputs:{customer:'Fixture'},contextReferences:['source','prior-result','preferences','session-history'].map(kind=>({kind,reference:'explicit:'+kind}))},resultDestination:{kind:'conversation',conversationId:id},provenance:{conversationId:id}};
const cases=[];function check(name,schema,value,expected){const actual=schema.safeParse(value).success;cases.push({name,expected,actual,passed:actual===expected});}
check('local transcript',VoiceTranscriptionSchema,{route:'local',text:'Fixture transcript'},true);
check('cloud transcript',VoiceTranscriptionSchema,{route:'cloud',cloudProvider:'OpenAI',text:'Fixture transcript'},true);
for(const value of [{route:'local',text:''},{route:'local',text:'   '},{route:'cloud',text:'Fixture'},{route:'local',text:'Fixture',path:'private-path'},{route:'cloud',cloudProvider:'other',text:'Fixture'}])check('reject transcript '+JSON.stringify(value),VoiceTranscriptionSchema,value,false);
check('explicit saved task and separate result routing',ScheduledTaskInvocationSchema,task,true);
for(const value of [{...task,providerSessionId:'implicit-session'},{...task,history:[]},{...task,task:{...task.task,instructions:' '}},{...task,task:{...task.task,id:17}},{...task,task:{...task.task,contextReferences:[{kind:'implicit-history',reference:'origin'}]}}])check('reject task '+JSON.stringify(value),ScheduledTaskInvocationSchema,value,false);
const consumer=`import type {components, paths} from './generated/src/generated/schema.js';
type InCron=Extract<Extract<components['schemas']['LoopDefinitionInput']['nodes'][number],{kind:'trigger'}>['config'],{type:'cron'}>;
type OutCron=Extract<Extract<components['schemas']['LoopDefinition']['nodes'][number],{kind:'trigger'}>['config'],{type:'cron'}>;
type Task=NonNullable<InCron['scheduledTask']>;
const task:Task=${JSON.stringify(task)};
const configured:InCron={type:'cron',expression:'0 9 * * *',scheduledTask:task};
const inactive:InCron={type:'cron',enabled:false};
const output:OutCron={type:'cron',enabled:true,expression:'0 9 * * *',timezone:'UTC',missedFirePolicy:'skip',scheduledTask:task};
const invocation:components['schemas']['ContextThread']['invocation']['scheduledTask']=task;
const local:components['schemas']['VoiceTranscription']={route:'local',text:'Fixture'};
const cloud:components['schemas']['VoiceTranscriptionInput']={route:'cloud',cloudProvider:'OpenAI',text:'Fixture'};
const response:paths['/chat/audio/transcribe']['post']['responses'][200]['content']['application/json']=local;
// @ts-expect-error Stable task IDs are strings.
const badId:Task={task:{id:3,instructions:'Fixture',inputs:{},contextReferences:[]}};
// @ts-expect-error The saved task requires its instructions.
const missingMeaning:Task={task:{id:'fixture',inputs:{},contextReferences:[]}};
// @ts-expect-error Context selection must use an explicit supported reference kind.
const badContext:Task={task:{id:'fixture',instructions:'Fixture',inputs:{},contextReferences:[{kind:'implicit-history',reference:'origin'}]}};
// @ts-expect-error Routing metadata does not accept a provider session.
const implicitSession:Task={...task,providerSessionId:'origin'};
// @ts-expect-error Cloud transcription requires the provider discriminator.
const missingProvider:components['schemas']['VoiceTranscription']={route:'cloud',text:'Fixture'};
// @ts-expect-error Transcription does not carry a private path.
const leakedPath:components['schemas']['VoiceTranscriptionInput']={route:'local',text:'Fixture',path:'private-path'};
`;
const file=join(scratch,'client-contract-controls.ts');await writeFile(file,consumer);
const program=ts.createProgram([file],{noEmit:true,strict:true,exactOptionalPropertyTypes:true,skipLibCheck:true,types:[],target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.NodeNext,moduleResolution:ts.ModuleResolutionKind.NodeNext});
const diagnostics=ts.getPreEmitDiagnostics(program).map(d=>({code:d.code,message:ts.flattenDiagnosticMessageText(d.messageText,' ')}));
const document=JSON.parse(await readFile(join(scratch,'generated/openapi.json'),'utf8')),scheduled=[];
function visit(value){if(!value||typeof value!=='object')return;if(value.properties?.scheduledTask)scheduled.push(value.properties.scheduledTask);for(const child of Object.values(value))if(Array.isArray(child))child.forEach(visit);else visit(child);}visit(document);
const structure={transcriptionResponseRef:document.paths['/chat/audio/transcribe'].post.responses[200].content['application/json'].schema.$ref,scheduledTaskCount:scheduled.length,strictTaskContainers:scheduled.every(s=>s.additionalProperties===false&&s.properties.task.additionalProperties===false),requiredTaskMeaning:scheduled.every(s=>['id','instructions','inputs','contextReferences'].every(key=>s.properties.task.required.includes(key)))};
const result={schemaVersion:1,comparisons,cases,typeScript:{diagnostics,positiveConsumerAssignments:7,negativeExpectErrorControls:6,passed:diagnostics.length===0},structure,passed:comparisons.every(c=>c.identical)&&cases.every(c=>c.passed)&&diagnostics.length===0&&structure.scheduledTaskCount===6&&structure.strictTaskContainers&&structure.requiredTaskMeaning};
await writeFile(join(scratch,'interface-controls.json'),JSON.stringify(result,null,2));await writeFile(join(scratch,'client-contract-controls.ts.txt'),consumer);console.log(JSON.stringify(result));if(!result.passed)process.exitCode=1;
