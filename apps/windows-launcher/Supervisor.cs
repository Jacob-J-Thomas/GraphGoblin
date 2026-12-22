// Per-user watchdog for an explicitly enrolled Windows launcher. This executable ends only an
// integration adapter it started that outlives its deadline. It has no authority to kill any
// other process, open a browser or delete a store lock.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Net;
using System.Net.Sockets;
using System.Diagnostics;
using System.Management;
using System.Threading;
using System.Globalization;
using System.Web.Script.Serialization;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace GraphGoblin.Desktop
{
    public sealed class Settings {
        public int interval=15, misses=3, startup=120, limit=5, window=900, timeout=4;
        public int[] delays={5,15,30,60,120};
        public string launcher, python, adapter;
        public bool notify;
        // The startup allowance is the enrolled launcher's StartupTimeoutSeconds, so it shares that range.
        public void Validate() {
            if (interval<1||interval>300||misses<1||misses>20||startup<1||startup>300||limit<1||limit>10||
                window<30||window>86400||timeout<1||timeout>15||delays==null||delays.Length<1||delays.Any(x=>x<1||x>900))
                throw new InvalidDataException();
        }
    }
    public sealed class Sample {
        public string code,store="unknown",worker="unknown",integration="unknown",phase="unknown";
        public int pid,waiting,paused,active,uncertain,queued,pending;
        public bool safe;
        public string build;
        public Sample() {}
        public Sample(string result){code=result;}
    }
    // Runs the owner's adapter with a deadline. Its output is read while it runs and kept only up to
    // the cap, its error output is discarded, and at the deadline the watcher ends the process it
    // started. One that has not exited stays recorded, and no new call starts until it has.
    public static class AdapterProcess {
        public const int Cap=2048;
        public sealed class Result {public string outcome,output;public int exit=-1;}
        public static Result Run(ProcessStartInfo info,string input,int timeout,ref Process lingering) {
            if(lingering!=null) {
                if(!lingering.HasExited)return new Result{outcome="busy"};
                lingering.Dispose();lingering=null;
            }
            info.UseShellExecute=false;info.CreateNoWindow=true;
            info.RedirectStandardInput=info.RedirectStandardOutput=info.RedirectStandardError=true;
            var proc=Process.Start(info);
            var text=new StringBuilder();
            bool overflow=false;
            var reader=new Thread(()=>{
                var buffer=new char[1024];
                try {
                    for(int n;(n=proc.StandardOutput.Read(buffer,0,buffer.Length))>0;)
                        lock(text){if(text.Length+n>Cap)overflow=true;else if(!overflow)text.Append(buffer,0,n);}
                } catch(Exception) {}
            }){IsBackground=true};
            reader.Start();
            proc.ErrorDataReceived+=(s,e)=>{};proc.BeginErrorReadLine();
            var clock=Stopwatch.StartNew();
            try {
                if(input!=null)proc.StandardInput.WriteLine(input);
                proc.StandardInput.Close();
            } catch(IOException) {}
            if(!proc.WaitForExit(Math.Max(0,timeout-(int)clock.ElapsedMilliseconds))) {
                try {proc.Kill();} catch(Exception) {}
                if(proc.WaitForExit(2000))proc.Dispose();else lingering=proc;
                return new Result{outcome="timeout"};
            }
            // A descendant that keeps the output open cannot hold the watcher past the deadline.
            bool read=reader.Join(Math.Max(1000,timeout-(int)clock.ElapsedMilliseconds));
            var result=new Result{exit=proc.ExitCode};
            proc.Dispose();
            lock(text) {
                result.outcome=!read?"timeout":overflow?"overflow":"exited";
                if(result.outcome=="exited")result.output=text.ToString();
            }
            return result;
        }
    }
    public sealed class Incident {
        public string id,code,startedAt,updatedAt,resolvedAt,impact,guidance,delivery;
        public int attempts;
        public long durationSeconds;
        public bool actionable,fallback;
        public long retryAt;
        public int observedAttempts,retries;
    }
    public sealed class Health {
        public int version=1,misses;
        public string state="Waiting",code="starting",checkedAt,lastReadyAt,startedAt;
        public long last,next,started;
        public List<long> attempts=new List<long>();
        public Sample gateway;
        public string adapter="not-configured",repairedBuild;
        public Incident current,external;
        public List<Incident> history=new List<Incident>();
        public static string Iso(long ms) {return new DateTime(ms*TimeSpan.TicksPerMillisecond,DateTimeKind.Utc).ToString("o");}
        public static long Time() {return DateTime.UtcNow.Ticks/TimeSpan.TicksPerMillisecond;}
        public static string Guide(string code) {
            switch(code) {
                case "foreign-listener":return "Check the enrolled port and its owner. Leave the other service running.";
                case "upgrade-required":return "Rebuild and run the coordinated launcher update. Keep the same store.";
                case "store-held": case "owner-uncertain":return "Check the registered store owner and port. Do not remove or overwrite locks.";
                case "store-error":return "Check disk health, storage space and access. Preserve the store and backups.";
                case "retry-limit":return "Check launcher.log and gateway.log. Automatic recovery is rate limited.";
                case "drain-failed":return "Inspect active work and the shutdown state before choosing a recovery action.";
                case "web-stale":case "web-unavailable":return "Check the built app and its scripts and styles. Complete a coordinated build before restarting.";
                case "hung":return "Check the verified gateway and active work. Use a managed drain when safe.";
                case "control-invalid":return "Check the local supervision settings and stop record before resuming.";
                case "adapter":return "Check the configured integration and its durable work records.";
                case "disabled":return "Automatic startup is disabled. A manual start is still available.";
                case "maintenance":return "Finish the coordinated update before resuming.";
                case "stopped":return "Start the gateway manually or sign in again.";
                default:return "Check System Health, the installed configuration and local logs.";
            }
        }
        // One outage remains one incident across retries, wake, and watcher restarts.
        public Incident Track(Incident existing,string reason,bool actionable,long now,bool outside) {
            if(reason==null && existing==null)return null;
            var rec=existing??new Incident{id=Guid.NewGuid().ToString("N"),startedAt=Iso(now),code=reason,
                impact=outside?"Integration admission is held.":"Gateway work may be unavailable.",delivery="pending"};
            rec.updatedAt=Iso(now);
            rec.durationSeconds=Math.Max(0,(now-DateTime.Parse(rec.startedAt,null,DateTimeStyles.RoundtripKind).Ticks/10000)/1000);
            if(reason==null) {
                rec.resolvedAt=Iso(now);history.Add(rec);
                while(history.Count>32)history.RemoveAt(0);
                return null;
            }
            if (!outside)rec.code=reason;
            rec.guidance=Guide(outside?"adapter":reason);
            rec.actionable=actionable;
            return rec;
        }
        // Delivery receipts and native presentation are independent. Recovery is
        // an outbox operation, even when the primary create was never acknowledged.
        public List<Incident> closures=new List<Incident>();
        public void Reconcile(string status,string reason,bool action,long now,Action save,
            Func<Incident,bool,bool> deliver,Action<Incident> fallback) {
            adapter=status;
            if(status=="Blocked"||status=="Degraded"&&state=="Healthy")state=status;
            else if((status=="Waiting"||status=="Healthy")&&gateway!=null&&
                (gateway.code=="ready"||gateway.code=="busy"||gateway.code=="dependency"))
                state=gateway.code=="dependency"?"Degraded":"Healthy";
            bool resolved=status=="Healthy"||status=="Waiting";
            if(resolved&&external!=null) {
                if(closures.Count>=24) {
                    // Preserve the pending resolution even after display history rolls over.
                    state="Blocked";
                } else {
                    var entry=external;
                    external=Track(entry,null,false,Math.Max(now,Timestamp(entry.updatedAt)+1),true);
                    entry.observedAttempts=entry.attempts;entry.retries=0;entry.delivery="resolving";entry.retryAt=0;
                    closures.Add(entry);
                    save();
                }
            }
            if(status=="Blocked"&&action) {
                if(external==null)external=Track(null,reason,true,now,true);
                if(reason!=external.code) {
                    external.code=reason;
                    external.delivery="pending";
                    external.updatedAt=Iso(Math.Max(now,Timestamp(external.updatedAt)+1));
                    external.retryAt=0;external.retries=0;external.observedAttempts=external.attempts;
                }
                var rec=external;
                rec.durationSeconds=Math.Max(0,(now-Timestamp(rec.startedAt))/1000);
                if(rec.delivery!="primary"&&now>=rec.retryAt) {
                    Reserve(rec,now);
                    save();
                    if(deliver(rec,false)) rec.delivery="primary";
                    else if(!rec.fallback){
                        rec.fallback=true;
                        save();
                        fallback(rec);
                    }
                    save();
                }
            }
            // At most one outstanding resolution per cycle. Retry even if the
            // adapter's observation endpoint is down. Never reopen on an old reply.
            var pending=closures.FirstOrDefault(r=>r.retryAt<=now);
            if(pending!=null) {
                Reserve(pending,now);save();
                if(deliver(pending,true)) {
                    closures.Remove(pending);
                    foreach(var item in history.Where(x=>x.id==pending.id))item.delivery="resolved";
                }
                save();
            }
        }
        static long Timestamp(string value){return DateTime.Parse(value,null,DateTimeStyles.RoundtripKind).Ticks/10000;}
        static void Reserve(Incident entry,long now) {
            entry.attempts=Math.Min(entry.attempts+1,1000000);
            // Preserve event time across retries so a lost acknowledgement
            // can match the original durable receipt. Transport attempts stay local.
            entry.retryAt=now+Math.Min(900000,60000L<<Math.Min(4,entry.retries++));
        }
        // In memory only: consecutive actionable Blocked integration observations by this process.
        int blocked;
        // A watcher start reconfirms every outage before it notifies or opens an incident, so a
        // record written before this process started never acts on its own.
        public void Begin(){misses=0;blocked=0;}
        public bool Confirmed(Settings p){return misses>=p.misses;}
        public void Integration(Settings p,string status,string reason,bool action,long now,Action save,
            Func<Incident,bool,bool> deliver,Action<Incident> fallback) {
            bool block=status=="Blocked"&&action;
            blocked=block?Math.Min(blocked+1,p.misses):0;
            if(block&&blocked<p.misses){status="Degraded";action=false;}
            Reconcile(status,reason,action,now,save,deliver,fallback);
        }
        // In memory only. A shutdown that this watcher did not request is the operator's, even
        // when the gateway could not write its stop record: once it is gone, hold it stopped.
        bool stopSeen,repairing;
        public void Repairing(){repairing=true;}
        public void EndRepair(){repairing=false;}
        // A repair is the watcher's own from before its request, so a drain whose reply is lost is
        // not read as an operator stop. One that was refused, or never sent, is not a repair.
        public static bool Repair(Health health,Func<Action,bool> drain) {
            bool posted=false,returned=false,accepted=false;
            health.Repairing();
            try {accepted=drain(()=>posted=true);returned=true;return accepted;}
            finally {if(!accepted&&(returned||!posted))health.EndRepair();}
        }
        public bool OperatorStop(Sample observation) {
            string c=observation.code;
            if(c=="ready"||c=="busy"||c=="dependency"||c=="auth-required"){stopSeen=repairing=false;return false;}
            if((c=="draining"||c=="drain-failed")&&!repairing)stopSeen=true;
            return stopSeen&&c=="absent";
        }
        public string Advance(Settings p,Sample observation,long now) {
            string action=Observe(p,observation,now);
            // A faster gateway sample cannot clear the slower adapter observation.
            if(state!="Stopped" && adapter=="Blocked")state="Blocked";
            if(state=="Healthy" && (adapter=="Degraded"||adapter=="unknown"))state="Degraded";
            return action;
        }
        string Observe(Settings p,Sample observation,long now) {
            reservation=null;
            bool back=last>0 && now<last;
            bool gap=back || last>0 && now-last>Math.Max(90,p.interval*4)*1000L;
            if(back) {
                // A clock that moved back must not leave restarts waiting for it to catch up: times
                // recorded on the later clock count from now.
                for(int i=0;i<attempts.Count;i++)attempts[i]=Math.Min(attempts[i],now);
                next=Math.Min(next,now);
                if(current!=null&&Timestamp(current.startedAt)>now)current.startedAt=Iso(now);
            }
            last=now;checkedAt=Iso(now);gateway=observation;code=observation.code;
            if (started==0){started=now;startedAt=checkedAt;}
            attempts.RemoveAll(t=>now-t>=p.window*1000L);
            if(gap){misses=0;next=Math.Max(next,now+p.interval*1000L);}
            bool ready=code=="ready"||code=="dependency"||code=="busy"||code=="auth-required";
            bool stopped=code=="maintenance"||code=="stopped"||code=="disabled";
            if(ready||stopped||code=="draining"||code=="starting") {
                misses=0;
                if(ready){lastReadyAt=checkedAt;repairedBuild=null;}
                state=stopped?"Stopped":code=="ready"||code=="busy"?"Healthy":code=="dependency"||code=="auth-required"?"Degraded":"Waiting";
                if(ready||stopped) current=Track(current,null,false,now,false);
                return "observe";
            }
            misses=Math.Min(misses+1,p.misses);
            if(gap || misses<p.misses) {state="Waiting";return "observe";}
            bool canStart=code=="absent";
            bool repair=code=="web-stale"&&observation.safe&&observation.worker=="idle"&&
                observation.build!=null&&observation.build!=repairedBuild;
            if(code=="web-stale"&&(!observation.safe||observation.worker!="idle")){
                current=Track(current,code,false,now,false);state="Waiting";return "observe";
            }
            // Never drain into a rate limit. A deliberate repair needs room for
            // both the conditional drain and its subsequent cold launch.
            bool exhausted=attempts.Count+(repair?1:0)>=p.limit;
            bool startup=code=="web-unavailable"||code=="store-held"||code=="hung"||code=="owner-uncertain";
            if (startup && (current==null||current.durationSeconds<p.startup)) {
                current=Track(current,code,false,now,false);state="Waiting";return "observe";
            }
            if(exhausted && (canStart||repair))code="retry-limit";
            bool alert=exhausted||(!canStart&&!repair);
            current=Track(current,code,alert,now,false);
            state=alert?"Blocked":"Recovering";
            if(alert||now<next)return "observe";
            reservation=new Reservation{next=next,repairedBuild=repairedBuild,incident=current};
            attempts.Add(now);current.attempts++;
            next=now+1000L*p.delays[Math.Min(attempts.Count-1,p.delays.Length-1)];
            if(repair)repairedBuild=observation.build;
            return repair?"drain":"start";
        }
        // In memory only: what the last start or drain reservation replaced, so a check that cannot
        // persist it gives the attempt back instead of spending the launch budget on a full disk.
        sealed class Reservation {public long next;public string repairedBuild;public Incident incident;}
        Reservation reservation;
        public void Defer() {
            var held=reservation;reservation=null;
            if(held==null||attempts.Count==0)return;
            attempts.RemoveAt(attempts.Count-1);
            next=held.next;repairedBuild=held.repairedBuild;
            if(held.incident!=null)held.incident.attempts=Math.Max(0,held.incident.attempts-1);
            state="Waiting";
        }
    }

    // A single raw IPv4 connection binds PID proof, both token reads and drain.
    // No proxy, redirects, connection pool, chunked payloads or implicit retries.
    sealed class Local : IDisposable {
        readonly TcpClient client;
        readonly NetworkStream stream;
        readonly int port;
        readonly int timeout;
        public readonly Dictionary<string,string> headers=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        public int status;
        public Local(int number,int seconds) {
            port=number;timeout=seconds*1000;
            client=new TcpClient(AddressFamily.InterNetwork);
            try {
                client.Client.IOControl(unchecked((int)0x98000011),new byte[]{255,255,254,0},null);
            } catch(Exception) {}
            try {
                var pending=client.BeginConnect(IPAddress.Loopback,port,null,null);
                using(var signal=pending.AsyncWaitHandle) if(!signal.WaitOne(timeout))throw new TimeoutException();
                client.EndConnect(pending);
                stream=client.GetStream();stream.ReadTimeout=stream.WriteTimeout=timeout;
            } catch {client.Close();throw;}
        }
        public void Dispose(){client.Close();}
        public string Request(string path,string token=null,bool idleOnly=false,bool head=false) {
            var timer=Stopwatch.StartNew();
            string body=token==null?"":idleOnly?"{\"action\":\"drain\",\"idleOnly\":true}":"{\"action\":\"drain\"}";
            if(token!=null&&(token.Length>512 || token.Length<1 || token.Any(x=>x<33||x>126)))throw new InvalidDataException();
            string text=(head?"HEAD ":token==null?"GET ":"POST ")+path+" HTTP/1.1\r\nHost: 127.0.0.1:"+port+"\r\nConnection: keep-alive\r\n"+
                (token==null?"":"Content-Type: application/json\r\nContent-Length: "+body.Length+"\r\nx-graphgoblin-shutdown-token: "+token+"\r\n")+"\r\n"+body;
            var bytes=Encoding.ASCII.GetBytes(text);
            stream.Write(bytes,0,bytes.Length);
            var line=new StringBuilder();
            headers.Clear();status=0;
            for(int i=0;i<16384;i++) {
                if(timer.ElapsedMilliseconds>timeout)throw new TimeoutException();
                int c=stream.ReadByte();if(c<0)throw new EndOfStreamException();
                if(c!=10){if(c!=13)line.Append((char)c);continue;}
                if(line.Length==0)break;
                string row=line.ToString();line.Length=0;
                if(status==0) {if(!row.StartsWith("HTTP/1."))throw new InvalidDataException();status=int.Parse(row.Split(' ')[1]);}
                else {int x=row.IndexOf(':');if(x<=0)throw new InvalidDataException();string name=row.Substring(0,x);
                    if(!name.Equals("set-cookie",StringComparison.OrdinalIgnoreCase)) headers.Add(name,row.Substring(x+1).Trim());}
                if(i>=16382)throw new InvalidDataException();
            }
            int length;
            if(headers.ContainsKey("Transfer-Encoding")||!headers.ContainsKey("Content-Length")||
                !int.TryParse(headers["Content-Length"],out length)||length<0||length>(head?33554432:1048576))throw new InvalidDataException();
            if(head)return "";
            byte[] payload=new byte[length];int read=0;
            while(read<length) {
                if(timer.ElapsedMilliseconds>timeout)throw new TimeoutException();
                int count=stream.Read(payload,read,length-read);if(count<=0)throw new EndOfStreamException();read+=count;
            }
            return Encoding.UTF8.GetString(payload);
        }
        public string Header(string k){string v;return headers.TryGetValue(k,out v)?v:"";}
        public int Owner() {
            int size=0; Table(IntPtr.Zero,ref size,true,2,5,0);
            if(size<=0||size>16777216)throw new IOException();
            IntPtr rows=Marshal.AllocHGlobal(size);
            try {
                if(Table(rows,ref size,true,2,5,0)!=0)throw new IOException();
                int count=Marshal.ReadInt32(rows);
                int localPort=((IPEndPoint)client.Client.LocalEndPoint).Port;
                for(int i=0;i<count&&4+(i+1)*24<=size;i++){
                    int off=4+i*24;
                    if(Marshal.ReadInt32(rows,off)==5&&Marshal.ReadInt32(rows,off+4)==16777343&&
                       Port(rows,off+8)==port&&Port(rows,off+16)==localPort&&Marshal.ReadInt32(rows,off+12)==16777343)
                        return Marshal.ReadInt32(rows,off+20);
                }
                return -1;
            } finally {Marshal.FreeHGlobal(rows);}
        }
        static int Port(IntPtr p,int offset){return 256*Marshal.ReadByte(p,offset)+Marshal.ReadByte(p,offset+1);}
        [DllImport("iphlpapi.dll",EntryPoint="GetExtendedTcpTable")]
        static extern uint Table(IntPtr rows,ref int bytes,bool sort,int family,int table,int reserved);
    }

    public sealed class Guard
    {
        internal static readonly JavaScriptSerializer Json=new JavaScriptSerializer { MaxJsonLength=1048576,RecursionLimit=32 };
        readonly Settings settings;
        readonly string root,path;
        readonly Health health;
        readonly Configuration config;
        readonly ConfigurationFile snapshot;
        readonly int pid=Process.GetCurrentProcess().Id;
        bool saveFailing,stopHeld;
        string lastFailure;
        // A small rotating record, so a watcher that stops can be explained afterwards. Event
        // names, codes, exception types and HRESULTs only: never messages, paths, settings or tokens.
        internal static void Note(string folder,int process,string text) {
            try {
                string file=Path.Combine(folder,"watcher.log");
                var info=new FileInfo(file);
                if(info.Exists) {
                    if((info.Attributes&FileAttributes.ReparsePoint)!=0)return;
                    if(info.Length>=262144) {
                        string old=file+".1";
                        if(File.Exists(old))File.Delete(old);
                        File.Move(file,old);
                    }
                }
                using(var output=new FileStream(file,FileMode.Append,FileAccess.Write,FileShare.Read|FileShare.Delete))
                using(var writer=new StreamWriter(output,new UTF8Encoding(false)))
                    writer.WriteLine(DateTime.UtcNow.ToString("o",CultureInfo.InvariantCulture)+" "+process.ToString(CultureInfo.InvariantCulture)+" "+text);
            } catch {}
        }
        void Log(string text){Note(root,pid,text);}
        internal static string Fault(Exception ex){return ex.GetType().Name+" 0x"+ex.HResult.ToString("X8",CultureInfo.InvariantCulture);}
        internal static T Parse<T>(string json){return Json.Deserialize<T>(json);}
        internal static Dictionary<string,object> Decode(string json){return Parse<Dictionary<string,object>>(json);}
        internal static void Check(bool ok){if(!ok)throw new InvalidDataException();}
        static string EnumText(object value,params string[] allowed) {
            string raw=value as string;return allowed.Contains(raw)?raw:"unknown";
        }
        public Guard(string folder,bool watching=false) {
            root=Path.GetFullPath(folder);
            settings=Parse<Settings>(LifecycleGate.Read(Path.Combine(root,"settings.json")));settings.Validate();
            path=settings.launcher+".json";
            Check(string.Equals(LifecycleGate.DirectoryFor(path),root,StringComparison.OrdinalIgnoreCase));
            snapshot=ConfigurationFile.Read(path);config=snapshot.Parse();config.Validate(true);config.ValidateEnrollment();
            health=Restore(Path.Combine(root,"health.json"),watching);
        }
        // health.json is a status record, not authority. A redirected file is still refused, but
        // unreadable or invalid content never prevents supervision: the watcher keeps it aside as
        // health.json.invalid and starts a fresh record. Durable budgets and receipts restart empty.
        Health Restore(string file,bool watching) {
            if(File.Exists(file)&&(File.GetAttributes(file)&FileAttributes.ReparsePoint)!=0)throw new IOException();
            try {
                string stored=LifecycleGate.Read(file);
                if(stored==null)return new Health();
                var restored=Parse<Health>(stored);
                Check(restored!=null&&restored.version==1&&restored.history!=null&&restored.attempts!=null&&restored.closures!=null&&
                    restored.history.Count<=32&&restored.attempts.Count<=10&&restored.closures.Count<=24&&!restored.history.Contains(null)&&
                    !restored.closures.Contains(null));
                foreach(var record in restored.closures.Concat(new[]{restored.current,restored.external}).Where(r=>r!=null)) {
                    DateTime.Parse(record.startedAt,null,DateTimeStyles.RoundtripKind);
                    DateTime.Parse(record.updatedAt,null,DateTimeStyles.RoundtripKind);
                }
                return restored;
            } catch(Exception ex) {
                if(!watching)return new Health();
                Log("health-replaced "+Fault(ex));
                try {
                    string aside=file+".invalid";
                    if(File.Exists(aside))File.Delete(aside);
                    File.Move(file,aside);
                } catch(Exception moved) {Log("health-aside-failed "+Fault(moved));}
                return new Health();
            }
        }
        string[] Leases() {
            var e=config.Enrollment;
            Check(e.Database=="file"&&Gateway.ResolvesTo(config.DataDir,e.DataDir)&&Gateway.ResolvesTo(e.Lookup,e.Target));
            return new[]{Path.Combine(config.DataDir,"graphgoblin.lock"),e.Target+".graphgoblin.lock"};
        }
        internal static string OwnerRecord(string value,int pid) {
            var row=Decode(value);
            Check((int)row["pid"]==pid&&((string)row["token"]).Length>0);
            return (string)row["windowsCreationTime"];
        }
        static long Birth(Process proc){return proc.StartTime.ToUniversalTime().ToFileTimeUtc()/10*10;}
        string[] Proof(Local conn,int pid,bool detailed) {
            Check(pid>0&&conn.Owner()==pid);
            string[] raw=Leases().Select(LifecycleGate.Read).ToArray();
            using(var proc=Process.GetProcessById(pid)) {
                string birth=Birth(proc).ToString(CultureInfo.InvariantCulture);
                Check(raw.All(q=>OwnerRecord(q,pid)==birth));
                Check(string.Equals(proc.MainModule.FileName,config.Node,StringComparison.OrdinalIgnoreCase));
                if(detailed) {
                    using(var search=new ManagementObjectSearcher("SELECT CommandLine, CreationDate FROM Win32_Process WHERE ProcessId="+pid))
                    using(var rows=search.Get()) {
                        Check(rows.Count==1);
                        foreach(ManagementObject row in rows) {
                            string command=((string)row["CommandLine"]).Trim();
                            string entry=Path.Combine(config.Repo,@"apps\api\dist\main.js");
                            Check(new[]{Program.Quote(config.Node),config.Node}.Any(node=>
                                new[]{Program.Quote(entry),entry,Program.Quote("apps/api/dist/main.js"),"apps/api/dist/main.js",@".\apps\api\dist\main.js"}.Any(arg=>
                                command.Replace('/','\\').Equals((node+" "+arg).Replace('/','\\'),StringComparison.OrdinalIgnoreCase))));
                            string dmtf=(string)row["CreationDate"];
                            var wall=DateTime.ParseExact(dmtf.Substring(0,21),"yyyyMMddHHmmss.ffffff",CultureInfo.InvariantCulture);
                            long utc=DateTime.SpecifyKind(wall.AddMinutes(-int.Parse(dmtf.Substring(21),CultureInfo.InvariantCulture)),DateTimeKind.Utc).ToFileTimeUtc();
                            Check(utc.ToString(CultureInfo.InvariantCulture)==birth);
                        }
                    }
                }
                Check(!proc.HasExited);
            }
            return raw;
        }
        string Vacant() {
            // The launcher's contained ownership helper and the API lock acquisition
            // remain authoritative. We never delete a stale or inaccessible record.
            try {
                foreach(string lease in Leases()){
                    string raw=LifecycleGate.Read(lease);
                    if(raw==null)continue;
                    int pid=(int)Decode(raw)["pid"];Check(pid>0);
                    string stamp=OwnerRecord(raw,pid);long creation;
                    Check(long.TryParse(stamp,out creation)&&creation>0);
                    try { using(var process=Process.GetProcessById(pid))if(Birth(process)==creation&&!process.HasExited)return "store-held"; }
                    catch(ArgumentException){} // PID is absent. Recheck in the launcher.
                }
                return "absent";
            }catch{return "owner-uncertain";}
        }
        // The browser needs the actual entries. A 200 HTML response alone
        // cannot establish readiness after an in-place web build.
        static string[] Entries(string html) {
            Check(!string.IsNullOrEmpty(html)&&html.Length<=65536);
            var matches=System.Text.RegularExpressions.Regex.Matches(html,
                "(?:src|href)=[\"'](/app/assets/[^\"']+\\.(?:js|css))[\"']");
            string[] names=matches.Cast<System.Text.RegularExpressions.Match>().Select(m=>m.Groups[1].Value).Distinct().ToArray();
            Check(names.Length>0 && names.Length<=48 && names.Any(n=>n.EndsWith(".js")) &&
                names.All(n=>System.Text.RegularExpressions.Regex.IsMatch(n,@"^/app/assets/[A-Za-z0-9_-]{1,160}\.(js|css)\z")));
            return names;
        }
        string Build() {
            try {
                string root=Path.Combine(config.Repo,"apps","web","dist");
                foreach(string pathName in new[]{root,Path.Combine(root,"assets")})
                    Check((File.GetAttributes(pathName)&FileAttributes.ReparsePoint)==0);
                string html=LifecycleGate.Read(Path.Combine(root,"index.html"));
                var identity=new StringBuilder(html);
                foreach(string name in Entries(html)){
                    var item=new FileInfo(Path.Combine(root,"assets",Path.GetFileName(name)));
                    Check(item.Exists && (item.Attributes&FileAttributes.ReparsePoint)==0 && item.Length>0 && item.Length<=33554432);
                    identity.Append('|').Append(item.Length).Append('|').Append(item.LastWriteTimeUtc.Ticks);
                }
                using(var hash=System.Security.Cryptography.SHA256.Create())
                    return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(identity.ToString()))).Replace("-","");
            }catch{return null;}
        }
        string App(Local connection) {
            string html=connection.Request("/app/");
            if(connection.status!=200)return connection.status==404||connection.status==410?"web-stale":"web-unavailable";
            string[] assets;
            try{assets=Entries(html);}catch{return "web-unavailable";}
            foreach(var pathName in assets) {
                connection.Request(pathName,null,false,true);
                if(connection.status==404||connection.status==410)return "web-stale";
                string type=connection.Header("Content-Type").Split(';')[0];
                if(connection.status!=200 || int.Parse(connection.Header("Content-Length"))<=0 ||
                  (pathName.EndsWith(".js")?type!="application/javascript"&&type!="text/javascript":type!="text/css"))
                    return "web-unavailable";
            }
            return null;
        }
        public Sample Probe() {
            bool connected=false;
            try {
                try{snapshot.Recheck(path);}catch{return new Sample("upgrade-required");}
                using(var connection=new Local(config.Port,settings.timeout)){
                    connected=true;
                    connection.Request("/healthz");
                    if(connection.status!=200)return new Sample("hung");
                    if(connection.Header(Gateway.LaunchHeader)!=config.Enrollment.Launch)
                        return new Sample(connection.Header(Gateway.LaunchHeader).StartsWith("v1:")?"upgrade-required":"foreign-listener");
                    int pid=int.Parse(connection.Header("X-GraphGoblin-Pid"));
                    try {Proof(connection,pid,false);}catch{return new Sample("owner-uncertain");}
                    var sample=new Sample("draining"){pid=pid,phase=EnumText(connection.Header("X-GraphGoblin-Phase"),
                        "running","draining","exiting","ready","stopped","awaiting-choice","drain-failed","force-failed","forcing")};
                    if(sample.phase!="running") {
                        if(new[]{"unknown","awaiting-choice","drain-failed","force-failed"}.Contains(sample.phase))sample.code="drain-failed";
                        return sample;
                    }
                    string app=App(connection);
                    string response=connection.Request("/system/health");
                    if(connection.status==401||connection.status==403){sample.code="auth-required";return sample;}
                    if(connection.status!=200){sample.code="upgrade-required";return sample;}
                    var status=Decode(response);
                    var work=(Dictionary<string,object>)status["work"];
                    var integrations=(Dictionary<string,object>)status["integrations"];
                    sample.active=(int)work["running"];sample.waiting=(int)work["waiting"];sample.queued=(int)work["queued"];
                    sample.uncertain=(int)work["uncertain"];sample.paused=(int)work["paused"];
                    sample.store=EnumText(status["store"],"ok","error");
                    sample.worker=EnumText(status["worker"],"idle","busy","draining","unknown");
                    sample.integration=EnumText(integrations["ollama"],"off","refreshing","ready","idle","error");
                    sample.pending=(int)integrations["pendingEvents"]+(int)integrations["pendingWebhooks"];
                    sample.safe=(bool)status["safeToDrain"]&&sample.active+sample.queued+sample.uncertain==0&&sample.store=="ok";
                    sample.code=(string)status["phase"]!="running"?"draining":sample.store!="ok"?"store-error":
                        sample.worker=="unknown"?"worker-error":sample.integration=="error"||sample.uncertain>0||(string)status["state"]=="Degraded"?"dependency":
                        sample.worker=="busy"?"busy":"ready";
                    if(app!=null&&sample.store=="ok"&&sample.phase=="running"&&sample.code!="draining") {
                        sample.build=Build();
                        sample.code=sample.build==null?"web-unavailable":app;
                    }
                    return sample;
                }
            } catch(SocketException ex){return new Sample(!connected&&ex.SocketErrorCode==SocketError.ConnectionRefused?Vacant():"hung");}
            catch(TimeoutException){return new Sample("hung");}
            catch(IOException){return new Sample("hung");}
            catch{return new Sample("owner-uncertain");}
        }
        string ShutdownToken(Local conn) {
            var view=Decode(conn.Request("/system/shutdown"));
            Check(conn.status==200&&(string)view["phase"]=="running"&&((System.Collections.IList)view["activeRunIds"]).Count==0&&((System.Collections.IList)view["unconfirmedRunIds"]).Count==0);
            return (string)view["controlToken"];
        }
        public bool Drain(bool maintenance, Sample authorized=null, Action posting=null) {
            var sample=Probe();
            if(!sample.safe||sample.pid<=0)return false;
            if(authorized!=null) {
                Check(sample.code=="web-stale"&&sample.pid==authorized.pid&&sample.build!=null&&sample.build==authorized.build);
                config.ValidateStartup();
                Check(LifecycleGate.Hold(config,path,true)==null);
            }
            var fresh=Gateway.ReadEnrollment(config,HelperProcess.WorkDeadline.Start(HelperProcess.ConfiguredAllowance(config.StartupTimeoutSeconds)));
            Check(fresh.Matches(config.Enrollment));
            using(var conn=new Local(config.Port,settings.timeout)) {
                var pid=sample.pid;
                Action identity=()=>{
                    conn.Request("/healthz");
                    Check(conn.status==200&&conn.Header("X-GraphGoblin-Instance")==fresh.Instance&&conn.Header("X-GraphGoblin-Phase")=="running"&&
                        conn.Header(Gateway.LaunchHeader)==fresh.Launch&&int.Parse(conn.Header("X-GraphGoblin-Pid"))==pid);
                };
                identity();
                var before=Proof(conn,pid,true);
                string token=ShutdownToken(conn);
                var view=Decode(conn.Request("/system/health"));
                Check(conn.status==200&&(bool)view["safeToDrain"]);
                identity();snapshot.Recheck(path);
                Check(before.SequenceEqual(Proof(conn,pid,true))&&ShutdownToken(conn)==token);
                if(authorized!=null)Check(App(conn)=="web-stale"&&Build()==authorized.build&&LifecycleGate.Hold(config,path,true)==null);
                Func<int> post=()=>{
                    if(posting!=null)posting();
                    conn.Request("/system/shutdown",token,true);return conn.status;
                };
                return maintenance?post()==202:Stopping(root,post);
            }
        }
        // Preserve an explicit stop even if the accepted request loses its reply. A definite refusal
        // leaves the stop record as it was, so a gateway that keeps running is not held stopped.
        public static bool Stopping(string root,Func<int> post) {
            string file=Path.Combine(root,"stopped");
            string prior=LifecycleGate.Read(file);
            LifecycleGate.Mark(root,"stopped",DateTime.UtcNow);
            if(post()==202)return true;
            if(prior==null)File.Delete(file);else LifecycleGate.Atomic(file,prior);
            return false;
        }
        // The next save rewrites the complete record, so a failed write is retried at every check.
        bool Save() {
            try {
                LifecycleGate.Atomic(Path.Combine(root,"health.json"),Json.Serialize(health));
                if(saveFailing){saveFailing=false;Log("save-recovered");}
                return true;
            } catch(Exception ex) {
                if(!saveFailing){saveFailing=true;Log("save-failed "+Fault(ex));}
                return false;
            }
        }
        void Launch() {
            var start=new ProcessStartInfo(settings.launcher,"--supervised-start"){
                CreateNoWindow=true,UseShellExecute=false,WorkingDirectory=Path.GetDirectoryName(settings.launcher)
            };
            Process started;
            try {started=Process.Start(start);}
            catch(Exception ex) {
                health.code="launch-failed";
                health.next=Math.Max(health.next,Health.Time()+settings.delays[Math.Min(settings.delays.Length-1,Math.Max(0,health.attempts.Count-1))]*1000L);
                Log("launch-failed "+Fault(ex));
                Save();
                return;
            }
            using(var p=started) {
                // Startup includes independent enrollment and lease deadlines. No
                // timeout ever kills an unconfirmed process or launches a second one.
                var wait=Stopwatch.StartNew();
                while(!p.WaitForExit(1000)) {
                    if(wait.Elapsed.TotalSeconds>=settings.startup*3+30) {
                        health.code="hung";
                        health.next=Math.Max(health.next,Health.Time()+settings.startup*1000L);
                        health.current=health.Track(health.current,"hung",true,Health.Time(),false);
                        health.state="Blocked";
                        return;
                    }
                    if (File.Exists(Path.Combine(root,"retire")))return;
                }
                Log("launch-exit "+p.ExitCode.ToString(CultureInfo.InvariantCulture));
                if(p.ExitCode!=0) {
                    health.code="launch-failed";
                    health.next=Math.Max(health.next,Health.Time()+settings.delays[Math.Min(settings.delays.Length-1,health.attempts.Count-1)]*1000L);
                    Save();
                }
            }
        }

        Dictionary<string,object> Adapter(Incident incident,bool resolved) {
            if(string.IsNullOrEmpty(settings.adapter)||string.IsNullOrEmpty(settings.python))return null;
            var info=new ProcessStartInfo(settings.python,"-I -B "+Program.Quote(settings.adapter)+(incident==null?" --status":"")) {
                WorkingDirectory=Path.GetDirectoryName(settings.adapter)
            };
            string input=incident==null?null:Json.Serialize(new {id=incident.id,code=incident.code,startedAt=incident.startedAt,
                updatedAt=incident.updatedAt,attempts=incident.observedAttempts,state=resolved?"Healthy":"Blocked",actionable=!resolved});
            AdapterProcess.Result run;
            try {run=AdapterProcess.Run(info,input,incident==null?10000:55000,ref adapterRun);}
            catch(Exception ex) {AdapterNote("adapter-failed "+Fault(ex));return null;}
            if(run.outcome!="exited") {
                AdapterNote("adapter-"+run.outcome+(adapterRun!=null&&run.outcome=="timeout"?" lingering":""));
                return null;
            }
            AdapterNote(null);
            if(incident!=null&&run.exit!=0)return null;
            try {return Decode(run.output);} catch(Exception) {return null;}
        }
        // An adapter that outlived its deadline and could not be ended. No new call starts until it exits.
        Process adapterRun;
        // Logs a failed adapter call once until a call completes or fails differently.
        string adapterNote;
        void AdapterNote(string note) {
            if(note==adapterNote)return;
            adapterNote=note;
            Log(note??"adapter-recovered");
        }
        void Native(Incident record) {
            if(!settings.notify||record.delivery!="pending")return;
            record.fallback=true;Save();
            Log("notice "+record.code);
            try {
                using(var tip=new NotifyIcon()){
                    tip.Icon=System.Drawing.SystemIcons.Warning;
                    tip.Visible=true;
                    tip.ShowBalloonTip(5000,"GraphGoblin needs attention",record.guidance,ToolTipIcon.Warning);
                    Thread.Sleep(5000);
                }
            } catch(Exception ex) {Log("notice-failed "+Fault(ex));}
        }
        bool Deliver(Incident record,bool resolved) {
            var result=Adapter(record,resolved);
            return result!=null&&result.ContainsKey("ok")&&true.Equals(result["ok"]);
        }
        void Integrations(long now) {
            if(string.IsNullOrEmpty(settings.adapter))return;
            var result=Adapter(null,false);
            string status="Degraded",code="unknown";
            bool action=false;
            if(result!=null&&result.ContainsKey("state")&&result.ContainsKey("actionable")&&result.ContainsKey("code")&&result.ContainsKey("ok")) {
                string observed=result["code"] as string;
                if(!string.IsNullOrEmpty(observed)&&observed.Length<=56&&observed.All(c=>c>='a'&&c<='z'||c=='-')) {
                    action=true.Equals(result["actionable"]);
                    if(action&&"Blocked".Equals(result["state"])) {status="Blocked";code=observed;}
                    if(false.Equals(result["actionable"])&&true.Equals(result["ok"]))
                        status=EnumText(result["state"],"Healthy","Waiting","Degraded");
                }
            }
            string before=health.adapter;
            health.Integration(settings,status,code,action,now,()=>Save(),Deliver,Native);
            if(health.adapter!=before)Log("integration "+health.adapter+" "+code);
        }
        public void Tick() {
            string hold;
            try {hold=LifecycleGate.Hold(config,path,true);}
            catch {hold="control-invalid";}
            Sample seen=hold==null?Probe():new Sample(hold);
            if(health.OperatorStop(seen)) {
                if(!stopHeld) {
                    stopHeld=true;
                    try {LifecycleGate.Mark(root,"stopped",DateTime.UtcNow);Log("operator-stop");}
                    catch(Exception ex){Log("operator-stop unrecorded "+Fault(ex));}
                }
                seen=new Sample("stopped");
            } else if(seen.code!="absent")stopHeld=false;
            if(seen.code=="absent"&&Build()==null)seen.code="web-unavailable";
            long now=Health.Time();
            string before=health.state+" "+health.code;
            string action=health.Advance(settings,seen,now);
            // A crash after this point consumes the reservation. An action needs a durable reservation;
            // one that cannot be written is given back and the action waits for the next check.
            if(!Save()&&action!="observe"){Log("deferred "+action);health.Defer();action="observe";}
            if(action=="start"){Log("start");Launch();}
            else if(action=="drain") {
                Log("drain");
                try {if(Health.Repair(health,posting=>Drain(true,seen,posting)))health.code="draining";}
                catch(Exception ex){health.code="owner-uncertain";Log("drain-refused "+Fault(ex));}
            }
            if(health.state+" "+health.code!=before)Log("state "+health.state+" "+health.code);
            if(health.current!=null&&health.current.actionable&&!health.current.fallback&&health.Confirmed(settings))Native(health.current);
            if(hold==null && (seen.code=="ready"||seen.code=="busy"||seen.code=="dependency")&&
                (adapterChecked==0||now-adapterChecked>=Math.Min(60,settings.interval*4)*1000L)){
                adapterChecked=now;Integrations(now);
            }
            Save();
        }
        long adapterChecked;
        public void Watch() {
            using(var mutex=new Mutex(false,@"Local\GraphGoblin.Supervisor."+config.GatewayInputsDigest())) {
                bool held;
                try{held=mutex.WaitOne(0);}catch(AbandonedMutexException){held=true;}
                if(!held)return;
                string retire=Path.Combine(root,"retire");
                try {
                    // The task relaunches a retired watcher every minute. It exits here without a record.
                    if(File.Exists(retire))return;
                    Log("watch-start");
                    health.Begin();
                    while(!File.Exists(retire)) {
                        // No single failed check ends supervision. Record it and check again next interval.
                        try {
                            Tick();
                            if(lastFailure!=null){Log("check-recovered");lastFailure=null;}
                        } catch(Exception ex) {
                            string fault=Fault(ex);
                            if(fault!=lastFailure){Log("check-failed "+fault);lastFailure=fault;}
                        }
                        long delay=settings.interval;
                        if(health.state=="Recovering")delay=Math.Min(delay,Math.Max(1,(health.next-Health.Time()+999)/1000));
                        for(int i=0;i<delay&&!File.Exists(retire);i++)Thread.Sleep(1000);
                    }
                    Log("watch-retired");
                } finally {mutex.ReleaseMutex();}
            }
        }
        public void Command(string action) {
            if(action=="watch"){Watch();return;}
            if(action=="status"){
                string hold=LifecycleGate.Hold(config,path,true);
                Sample current=Probe();
                bool recent=Health.Time()-health.last<Math.Max(90,settings.interval*4)*1000L;
                Console.WriteLine(Json.Serialize(new {state=hold!=null?"Stopped":!recent?"Degraded":health.state,hold=hold,
                    checkedAt=health.checkedAt,watcherRecent=recent,live=current,record=health}));return;
            }
            if(action=="probe"){Console.WriteLine(Json.Serialize(Probe()));return;}
            if(action=="stop"||action=="drain"){
                if(Probe().code=="absent"&&action=="stop")LifecycleGate.Mark(root,"stopped",DateTime.UtcNow);
                else Check(Drain(action=="drain"));return;
            }
            if(action=="start"){using(var manual=Process.Start(new ProcessStartInfo(settings.launcher,"--ensure-gateway"){UseShellExecute=false,CreateNoWindow=true})){
                    manual.WaitForExit();Check(manual.ExitCode==0);
                }return;}
            if(action=="disable"||action=="maintenance"||action=="retire"){
                LifecycleGate.Mark(root,action=="disable"?"disabled":action,DateTime.UtcNow);return;
            }
            if(action=="enable"||action=="resume"){
                File.Delete(Path.Combine(root,action=="enable"?"disabled":"maintenance"));return;
            }
            throw new InvalidDataException();
        }
        [STAThread]
        public static int Main(string[] args) {
            Console.SetOut(new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true});
            try {
                Check(args.Length==1);
                var instance=new Guard(Path.GetDirectoryName(Application.ExecutablePath),args[0]=="watch");
                instance.Command(args[0]);
                return 0;
            }
            catch(Exception ex) {
                if(args.Length==1&&args[0]=="watch")
                    Note(Path.GetDirectoryName(Application.ExecutablePath),Process.GetCurrentProcess().Id,"watch-refused "+Fault(ex));
                Console.WriteLine(Json.Serialize(new {state="Blocked",code=ex is ConfigurationRefusal?"upgrade-required":"control-refused",
                    guidance="Verify launcher enrollment, supervisor settings, the store owner and active work. No forced action was taken."}));
                return 1;
            }
        }
    }
}
