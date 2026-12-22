using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace GraphGoblin.Desktop {
    // Pure time, crash and transport fixtures, one temporary stop-record folder, and this executable
    // started again as the adapter child. No task registration or notification API.
    public class SupervisorTests {
        static int checks;
        static void Expect(bool condition,string name) {
            if(!condition)throw new Exception(name);
            checks++;
        }
        static Health Restart(Health original) {
            return Guard.Parse<Health>(Guard.Json.Serialize(original));
        }
        static void Recovery(long now) {
            var cfg=new Settings();
            cfg.Validate();
            var h=new Health();
            Expect(cfg.interval==15&&cfg.misses==3&&cfg.startup==120&&cfg.limit==5&&cfg.window==900,"initial policy");
            foreach(int allowance in new[]{1,300}) {new Settings{startup=allowance}.Validate();checks++;}
            foreach(int allowance in new[]{0,301}) {
                try {new Settings{startup=allowance}.Validate();Expect(false,"startup outside the enrollment range");}
                catch(System.IO.InvalidDataException) {checks++;}
            }
            for(int n=0;n<2;n++)
                Expect(h.Advance(cfg,new Sample("absent"),now+=15000)=="observe","consecutive misses");
            Expect(h.Advance(cfg,new Sample("absent"),now+=600000)=="observe"&&h.misses==1,"sleep");
            h.Advance(cfg,new Sample("absent"),now+=15000);
            string id=null;
            foreach(var delay in new[]{5,15,30,60,120}) {
                Expect(h.Advance(cfg,new Sample("absent"),now)=="start","bounded start");
                if(id==null)id=h.current.id;
                Expect(h.next==now+delay*1000&&id==h.current.id,"durable backoff");
                h=Restart(h);
                if(delay==120)h.Advance(cfg,new Sample("absent"),now+60000);
                Expect(h.Advance(cfg,new Sample("absent"),h.next-1)=="observe","early call");
                now=h.next;
            }
            Expect(h.Advance(cfg,new Sample("absent"),now)=="observe"&&h.current.actionable&&h.code=="retry-limit","rate limit");
            for(int n=0;n<44;n++)h.Advance(cfg,new Sample("absent"),now+=15000);
            Expect(h.attempts.Count==5&&h.current.id==id,"no incident storm");
            Expect(h.Advance(cfg,new Sample("absent"),now+=15000)=="start","reassess after 15m");
            h.Advance(cfg,new Sample("dependency"),now+=15000);
            Expect(h.state=="Degraded"&&h.current==null&&h.history.Single().id==id,"dependency without restart");
            foreach(var code in new[]{"control-invalid","foreign-listener","owner-uncertain","store-held","store-error","worker-error","drain-failed","hung","upgrade-required","web-unavailable"}) {
                h=new Health();
                for(int i=0;i<15;i++)Expect(h.Advance(cfg,new Sample(code),now+=15000)=="observe","unsafe action "+code);
                Expect(h.current.actionable&&h.attempts.Count==0,"no attempts "+code);
            }
            h=new Health();
            for(int i=0;i<8;i++)h.Advance(cfg,new Sample("store-held"),now+=15000);
            Expect(h.state=="Waiting"&&!h.current.actionable,"cold startup allowance");
            h.Advance(cfg,new Sample("ready"),now+=15000);
            foreach(var code in new[]{"draining","starting","dependency","busy","disabled","maintenance","stopped","auth-required"}) {
                for(int i=0;i<10;i++)Expect(h.Advance(cfg,new Sample(code),now+=15000)=="observe"&&h.current==null,"deliberate or unrelated "+code);
            }
            for(int i=0;i<2;i++)h.Advance(cfg,new Sample("worker-error"),now+=15000);
            var stale=new Sample("web-stale"){worker="idle",safe=true,build="candidate"};
            Expect(h.Advance(cfg,new Sample("web-stale"){worker="busy",build="candidate"},now+=15000)=="observe","busy worker");
            Expect(h.Advance(cfg,new Sample("web-stale"){worker="idle",safe=true},now+=15000)=="observe","missing disk build");
            Expect(h.Advance(cfg,stale,now+=15000)=="drain","verified stale web route and idle worker");
            h=Restart(h);
            Expect(h.Advance(cfg,stale,now+=15000)=="observe","cannot repeat same repair after restart");
            var limited=new Health{misses=3};
            limited.attempts.AddRange(Enumerable.Repeat(now,4));
            Expect(limited.Advance(cfg,stale,now+1000)=="observe"&&limited.code=="retry-limit","spare launch budget");
            var held=new Health{misses=3};
            var unsafeApp=new Sample("web-stale"){worker="idle",safe=false,build="valid",uncertain=1};
            Expect(held.Advance(cfg,unsafeApp,now+1000)=="observe"&&held.state=="Waiting"&&!held.current.actionable,"hold uncertain work without an alert");
            var stamp=DateTime.UtcNow;
            Expect(LifecycleGate.StoppedAfter(stamp,stamp.AddDays(-1),stamp.AddMinutes(-1)),"same session");
            Expect(!LifecycleGate.StoppedAfter(stamp,stamp.AddMinutes(1),stamp.AddMinutes(-1)),"fresh logon");
            Expect(!LifecycleGate.StoppedAfter(stamp,stamp.AddDays(-1),stamp.AddMinutes(1)),"manual start");
        }
        static void Messages(long now) {
            var h=new Health();
            int alerts=0,requests=0,writes=0;
            var service=new Dictionary<string,string>();
            string persisted=null;
            bool down=true,lost=false;
            Action save=()=>{persisted=Guard.Json.Serialize(h);};
            Action<Incident> local=record=>{alerts++;};
            Func<Incident,bool,bool> publish=(record,close)=>{
                requests++;
                if(down)return false;
                var result=close?"Done":"Blocked "+record.code;
                if(!service.ContainsKey(record.id)||service[record.id]!=result) {
                    writes++; service[record.id]=result;
                }
                return !lost;
            };
            Action<string> poll=reason=>{
                h.Reconcile(reason==null?"Waiting":reason==""?"Degraded":"Blocked",reason,!String.IsNullOrEmpty(reason),now,save,publish,local);
                save();
            };
            poll("aidlc-ledger");
            h.Advance(new Settings(),new Sample("ready"),now+15000);
            Expect(h.state=="Blocked","retain prior integration signal");
            Expect(alerts==1&&requests==1&&writes==0,"offline fallback");
            h=Guard.Parse<Health>(persisted);
            poll("aidlc-ledger");
            Expect(alerts==1&&requests==1,"no fallback storm");
            down=false;lost=true;now+=60000;poll("aidlc-ledger");
            Expect(service.Count==1&&h.external.delivery=="pending","lost receipt");
            h=Guard.Parse<Health>(persisted);lost=false;now+=120000;poll("aidlc-ledger");
            Expect(service.Count==1&&h.external.delivery=="primary"&&writes==1&&alerts==1,"idempotent readback");
            poll("aidlc-controller");
            Expect(service.Values.Single()=="Blocked aidlc-controller"&&writes==2,"change diagnosis in place");
            poll("");
            h.Advance(new Settings(),new Sample("ready"),now+15000);
            Expect(h.state=="Degraded","unconfirmed signal remains degraded");
            Expect(h.external!=null&&h.closures.Count==0,"outage cannot close");
            down=true;now+=60000;poll(null);
            Expect(h.closures.Count==1&&h.external==null,"retain pending resolution");
            for(int i=0;i<40;i++)h.Track(h.Track(null,"hung",true,now,false),null,false,now+1,false);
            h=Guard.Parse<Health>(Guard.Json.Serialize(h));
            Expect(h.history.Count==32&&h.closures.Count==1,"history rotation");
            down=false;now+=60000;poll(null);poll(null);
            Expect(service.Values.Single()=="Done"&&h.closures.Count==0&&alerts==1&&writes==3,"confirmed resolution once");
            lost=true;now+=60000;poll("aidlc-storage");
            h=Guard.Parse<Health>(persisted);
            lost=false;now+=60000;poll(null);
            Expect(alerts==2&&service.Count==2&&service.Values.All(s=>s=="Done"),"resolve lost create on restart");
        }
        static void OperatorStops() {
            var h=new Health();
            Expect(!h.OperatorStop(new Sample("ready"))&&!h.OperatorStop(new Sample("absent")),"a crash is not a stop");
            h.OperatorStop(new Sample("ready"));
            Expect(!h.OperatorStop(new Sample("draining"))&&h.OperatorStop(new Sample("absent"))&&h.OperatorStop(new Sample("absent")),"observed shutdown holds");
            Expect(!h.OperatorStop(new Sample("dependency"))&&!h.OperatorStop(new Sample("absent")),"a manual start clears the hold");
            h.OperatorStop(new Sample("drain-failed"));
            Expect(h.OperatorStop(new Sample("absent")),"a stuck drain that exits is a stop");
            h.OperatorStop(new Sample("busy"));
            h.Repairing();
            Expect(!h.OperatorStop(new Sample("draining"))&&!h.OperatorStop(new Sample("absent")),"own repair restarts");
            h.OperatorStop(new Sample("ready"));
            Expect(!h.OperatorStop(new Sample("draining"))&&h.OperatorStop(new Sample("absent")),"repair flag ends with recovery");
            h=Restart(h);
            Expect(!h.OperatorStop(new Sample("absent")),"in-memory only");
            Func<Func<Action,bool>,bool> repair=drain=>{
                var r=new Health();r.OperatorStop(new Sample("ready"));
                try {Health.Repair(r,drain);} catch(TimeoutException) {}
                return !r.OperatorStop(new Sample("draining"))&&r.OperatorStop(new Sample("absent"));
            };
            Expect(!repair(posting=>{posting();return true;}),"an accepted repair restarts");
            Expect(!repair(posting=>{posting();throw new TimeoutException();}),"a repair whose reply is lost restarts");
            Expect(repair(posting=>{posting();return false;}),"a refused repair is not the watcher's drain");
            Expect(repair(posting=>{throw new TimeoutException();}),"an unsent repair is not the watcher's drain");
            Expect(repair(posting=>false),"a repair that fails its checks is not the watcher's drain");
        }
        static void StartupObservation(long now) {
            var cfg=new Settings();
            var h=new Health();
            for(int i=0;i<3;i++)h.Advance(cfg,new Sample("foreign-listener"),now+=15000);
            Expect(h.current.actionable&&h.Confirmed(cfg),"confirmed outage");
            h=Restart(h);h.Begin();
            Expect(h.Advance(cfg,new Sample("foreign-listener"),now+=15000)=="observe"&&!h.Confirmed(cfg),"restored outage needs reconfirmation");
            h.Advance(cfg,new Sample("foreign-listener"),now+=15000);
            Expect(!h.Confirmed(cfg),"two observations are not enough");
            h.Advance(cfg,new Sample("foreign-listener"),now+=15000);
            Expect(h.Confirmed(cfg)&&h.current.actionable,"reconfirmed while running");
            int requests=0,alerts=0;
            Action save=()=>{};
            Func<Incident,bool,bool> deliver=(record,close)=>{requests++;return true;};
            Action<Incident> local=record=>{alerts++;};
            var g=new Health();
            g.Integration(cfg,"Blocked","aidlc-ledger",true,now+=60000,save,deliver,local);
            g.Integration(cfg,"Blocked","aidlc-ledger",true,now+=60000,save,deliver,local);
            Expect(g.external==null&&requests==0&&alerts==0&&g.adapter=="Degraded","unconfirmed integration signal");
            g.Integration(cfg,"Waiting",null,false,now+=60000,save,deliver,local);
            g.Integration(cfg,"Blocked","aidlc-ledger",true,now+=60000,save,deliver,local);
            g.Integration(cfg,"Blocked","aidlc-ledger",true,now+=60000,save,deliver,local);
            Expect(g.external==null&&requests==0,"an interruption restarts confirmation");
            g.Integration(cfg,"Blocked","aidlc-ledger",true,now+=60000,save,deliver,local);
            Expect(g.external!=null&&g.external.delivery=="primary"&&requests==1&&g.state=="Blocked","a persistent signal opens one incident");
            g.external.delivery="pending";g.external.retryAt=0;
            g=Restart(g);g.Begin();
            g.Integration(cfg,"Blocked","aidlc-ledger",true,now+=60000,save,deliver,local);
            Expect(requests==1&&alerts==0,"a restored incident is not redelivered on the first check");
            g.Integration(cfg,"Waiting",null,false,now+=60000,save,deliver,local);
            Expect(g.external==null&&requests==2,"a resolution observed after start is delivered");
        }
        static void Deferral(long now) {
            var cfg=new Settings();
            var h=new Health{misses=3};
            Expect(h.Advance(cfg,new Sample("absent"),now)=="start"&&h.attempts.Count==1,"reserve a start");
            h.Defer();
            Expect(h.attempts.Count==0&&h.next==0&&h.current.attempts==0&&h.state=="Waiting","an unwritten start keeps the budget");
            for(int i=0;i<20;i++){
                Expect(h.Advance(cfg,new Sample("absent"),now+=15000)=="start","retry the deferred start");
                h.Defer();
            }
            Expect(h.attempts.Count==0&&h.code!="retry-limit","a full disk does not exhaust the budget");
            h.Defer();
            Expect(h.attempts.Count==0,"nothing to give back twice");
            var stale=new Sample("web-stale"){worker="idle",safe=true,build="candidate"};
            var r=new Health{misses=3};
            Expect(r.Advance(cfg,stale,now)=="drain"&&r.repairedBuild=="candidate","reserve a repair");
            r.Defer();
            Expect(r.repairedBuild==null&&r.attempts.Count==0,"an unwritten repair can run again");
            Expect(r.Advance(cfg,stale,now+=15000)=="drain","repair after deferral");
            Expect(r.Advance(cfg,stale,now+=15000)=="observe","a written repair is not repeated");
            r.Defer();
            Expect(r.attempts.Count==1&&r.repairedBuild=="candidate","only the last check's reservation is given back");
        }
        static void ClockBack(long now) {
            var cfg=new Settings();
            var h=new Health{misses=3};
            Expect(h.Advance(cfg,new Sample("absent"),now)=="start","start on the later clock");
            long earlier=now-86400000L;
            Expect(h.Advance(cfg,new Sample("absent"),earlier)=="observe"&&h.misses==1,"a clock change is a gap");
            Expect(h.attempts.All(t=>t<=earlier)&&h.next<=earlier+cfg.interval*1000L,"no future reservations");
            string action="observe";
            for(int i=0;i<3&&action=="observe";i++)action=h.Advance(cfg,new Sample("absent"),earlier+=cfg.interval*1000L);
            Expect(action=="start"&&h.attempts.Count==2,"restart after the configured misses on the earlier clock");
            var w=new Health{misses=3};
            for(int i=0;i<2;i++)w.Advance(cfg,new Sample("hung"),now+=15000);
            w.Advance(cfg,new Sample("hung"),now-86400000L);
            Expect(DateTime.Parse(w.current.startedAt,null,System.Globalization.DateTimeStyles.RoundtripKind)<=DateTime.UtcNow.AddDays(-0.9),"an outage starts no later than the earlier clock");
        }
        // The only file fixture: an empty folder under the temporary path, removed afterwards.
        static void StopRecords() {
            string dir=Path.Combine(Path.GetTempPath(),"gg-stop-"+Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            string file=Path.Combine(dir,"stopped");
            DateTime recent=DateTime.UtcNow.AddMinutes(-1);
            try {
                Expect(!Guard.Stopping(dir,()=>409)&&!File.Exists(file),"a refused stop leaves no record");
                LifecycleGate.Mark(dir,"stopped",new DateTime(2026,1,2,0,0,0,DateTimeKind.Utc));
                string prior=LifecycleGate.Read(file);
                Expect(!Guard.Stopping(dir,()=>503)&&LifecycleGate.Read(file)==prior,"a refused stop restores the earlier record");
                bool first=false;
                Expect(Guard.Stopping(dir,()=>{first=LifecycleGate.Stamp(dir,"stopped")>recent;return 202;})&&first,"the record precedes the request");
                Expect(LifecycleGate.Stamp(dir,"stopped")>recent,"an accepted stop keeps its record");
                File.Delete(file);
                try {
                    Guard.Stopping(dir,()=>{throw new TimeoutException();});
                    Expect(false,"a lost reply reaches the caller");
                } catch(TimeoutException) {
                    Expect(LifecycleGate.Stamp(dir,"stopped")>recent,"a lost reply keeps the record");
                }
            } finally {
                if(File.Exists(file))File.Delete(file);
                Directory.Delete(dir);
            }
        }
        // The test executable is also the adapter fixture: started with a mode, it acts as the child.
        static int Child(string mode) {
            switch(mode) {
                case "echo":Console.Out.Write(Console.In.ReadLine());return 0;
                case "fail":Console.Out.Write("{}");return 3;
                case "flood":for(int i=0;i<1024;i++)Console.Out.Write(new string('x',1024));return 0;
                case "noise":for(int i=0;i<1024;i++)Console.Error.Write(new string('x',1024));Console.Out.Write("{}");return 0;
                case "sleep":System.Threading.Thread.Sleep(120000);return 0;
                default:return 64;
            }
        }
        static System.Diagnostics.ProcessStartInfo Fixture(string mode) {
            return new System.Diagnostics.ProcessStartInfo(System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName,mode);
        }
        static void AdapterRuns() {
            System.Diagnostics.Process lingering=null;
            var echo=AdapterProcess.Run(Fixture("echo"),"{\"id\":\"a\"}",10000,ref lingering);
            Expect(echo.outcome=="exited"&&echo.exit==0&&echo.output=="{\"id\":\"a\"}"&&lingering==null,"adapter reads its input and replies");
            var failed=AdapterProcess.Run(Fixture("fail"),null,10000,ref lingering);
            Expect(failed.outcome=="exited"&&failed.exit==3&&failed.output=="{}","adapter exit code is reported");
            var flood=AdapterProcess.Run(Fixture("flood"),null,10000,ref lingering);
            Expect(flood.outcome=="overflow"&&flood.output==null,"an oversized reply is refused without a deadlock");
            var noise=AdapterProcess.Run(Fixture("noise"),null,10000,ref lingering);
            Expect(noise.outcome=="exited"&&noise.output=="{}","error output is drained");
            var clock=System.Diagnostics.Stopwatch.StartNew();
            var slow=AdapterProcess.Run(Fixture("sleep"),null,1000,ref lingering);
            Expect(slow.outcome=="timeout"&&lingering==null&&clock.ElapsedMilliseconds<5000,"a late adapter is ended at its deadline");
            using(var live=System.Diagnostics.Process.Start(Fixture("sleep"))) {
                lingering=live;
                try {
                    Expect(AdapterProcess.Run(Fixture("echo"),"{}",10000,ref lingering).outcome=="busy"&&lingering==live,"no call while an adapter lives");
                } finally {live.Kill();live.WaitForExit();}
                var next=AdapterProcess.Run(Fixture("echo"),"{}",10000,ref lingering);
                Expect(next.outcome=="exited"&&lingering==null,"calls resume once it exits");
            }
        }
        // Concurrent clicks each record a manual start: every writer must publish, none may fail.
        static void ConcurrentMarks() {
            string dir=Path.Combine(Path.GetTempPath(),"gg-mark-"+Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            var failures=new System.Collections.Concurrent.ConcurrentBag<Exception>();
            var refused=new System.Collections.Concurrent.ConcurrentBag<Exception>();
            try {
                // A writer waiting for its turn has staged nothing yet.
                using(var turn=new System.Threading.Mutex(false,LifecycleGate.RecordLock(Path.Combine(dir,"started")))) {
                    Expect(turn.WaitOne(5000),"the test takes the record lock");
                    var waiting=new System.Threading.Thread(()=>LifecycleGate.Mark(dir,"started",DateTime.UtcNow));
                    try {
                        waiting.Start();
                        System.Threading.Thread.Sleep(300);
                        Expect(waiting.IsAlive&&Directory.GetFiles(dir).Length==0,"a waiting writer stages nothing");
                    } finally {turn.ReleaseMutex();}
                    Expect(waiting.Join(10000)&&Directory.GetFiles(dir).Length==1,"the waiting writer publishes once released");
                }
                // The watcher reads records while clicks write them, and a read never fails a write.
                // A read can still meet Windows' replace itself, as a sharing violation or a record
                // missing for that instant; it never sees part of a record.
                int done=0,whole=0,missed=0;
                // Sixty durable writes: enough to collide without the lock, and inside one writer's
                // ten-second wait even on a slow disk.
                var writers=Enumerable.Range(0,6).Select(_=>new System.Threading.Thread(()=>{
                    for(int i=0;i<10;i++) {
                        try {LifecycleGate.Mark(dir,"started",DateTime.UtcNow);}
                        catch(Exception ex) {failures.Add(ex);}
                    }
                })).ToList();
                var readers=Enumerable.Range(0,2).Select(_=>new System.Threading.Thread(()=>{
                    while(System.Threading.Volatile.Read(ref done)==0) {
                        try {
                            DateTime read=LifecycleGate.Stamp(dir,"started");
                            if(read==DateTime.MinValue)System.Threading.Interlocked.Increment(ref missed);
                            else if(read<DateTime.UtcNow.AddMinutes(-1))refused.Add(new InvalidDataException("stale record"));
                            else System.Threading.Interlocked.Increment(ref whole);
                        }
                        catch(IOException ex) {if((ex.HResult&0xFFFF)==32)System.Threading.Interlocked.Increment(ref missed);else refused.Add(ex);}
                        catch(Exception ex) {refused.Add(ex);}
                        System.Threading.Thread.Yield();
                    }
                })).ToList();
                readers.ForEach(t=>t.Start());
                writers.ForEach(t=>t.Start());
                writers.ForEach(t=>t.Join());
                System.Threading.Volatile.Write(ref done,1);
                readers.ForEach(t=>t.Join());
                Expect(failures.IsEmpty,"concurrent marks publish while read ("+failures.Count+" failed, first "+(failures.IsEmpty?"none":failures.First().GetType().Name+": "+failures.First().Message)+")");
                Expect(refused.IsEmpty&&whole>0,"concurrent reads see a whole record or meet the replace ("+refused.Count+" failed, first "+(refused.IsEmpty?"none":refused.First().GetType().Name+": "+refused.First().Message)+"; "+whole+" whole, "+missed+" met the replace)");
                Expect(LifecycleGate.Stamp(dir,"started")>DateTime.UtcNow.AddMinutes(-1),"the marker holds a recent time");
                Expect(Directory.GetFiles(dir).Length==1,"no staged copy is left behind: "+string.Join(",",Directory.GetFiles(dir).Select(Path.GetFileName)));
            } finally {
                foreach(var file in Directory.GetFiles(dir))File.Delete(file);
                Directory.Delete(dir);
            }
        }
        public static int Main(string[] args) {
            if(args.Length==1)return Child(args[0]);
            Recovery(Health.Time());Messages(Health.Time());OperatorStops();StartupObservation(Health.Time());
            StopRecords();ConcurrentMarks();AdapterRuns();
            Deferral(Health.Time());ClockBack(Health.Time());
            Console.WriteLine(Guard.Json.Serialize(new {checks=checks,notifications=false,disposable=true,passed=true}));
            return 0;
        }
    }
}
