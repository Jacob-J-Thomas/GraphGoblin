const net=require('node:net');
const fs=require('node:fs');
const log=(kind,host,port)=>fs.appendFileSync(process.env.GG_QA_NETWORK_LOG,JSON.stringify({kind,host,port,pid:process.pid})+'\n');
const loopback=host=>['127.0.0.1','::1','localhost'].includes(host);
const listen=net.Server.prototype.listen;
net.Server.prototype.listen=function(...args){
 const first=args[0]; if(typeof first==='string'&&first.startsWith('\\\\.<LOCAL_PATH>')) return listen.apply(this,args);
 const options=typeof first==='object'?first:{port:first,host:args[1]};
 if(!loopback(options.host)||Number(options.port)!==0) throw new Error('Independent QA requires loopback port0 listeners');
 this.once('listening',()=>log('listen',options.host,this.address().port));
 this.once('close',()=>log('close',options.host,0));
 return listen.apply(this,args);
};
const connect=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args){
 const normalized=Array.isArray(args[0])?args[0]:args; const first=normalized[0];
 if(typeof first==='string'&&first.startsWith('\\\\.<LOCAL_PATH>')) return connect.apply(this,args);
 const options=typeof first==='object'?first:{port:first,host:normalized[1]};
 if(options.path&&String(options.path).startsWith('\\\\.<LOCAL_PATH>')) return connect.apply(this,args);
 const host=options.host??'localhost';
 if(!loopback(host)||[4747,4748].includes(Number(options.port))) {log('refused-connect',host,options.port);throw new Error('Independent QA refused external/default-port connection');}
 return connect.apply(this,args);
};
