"""Narrow Win32 backend: only handles created by this object may be used.

No OpenProcess, PID attachment, process-name scan, shell or owner profile API.
"""
import ctypes as c
from ctypes import wintypes as w
from dataclasses import dataclass
from pathlib import Path
import json
import os
import subprocess
from watchdog import Identity, EnforcementError, CleanupUnconfirmed

CREATE_SUSPENDED=0x00000004
CREATE_NO_WINDOW=0x08000000
CREATE_NEW_PROCESS_GROUP=0x00000200
KILL_ON_JOB_CLOSE=0x00002000
BREAKAWAY_FLAGS=0x00000800|0x00001000
WAIT_OBJECT_0=0
TIMEOUT_EXIT=0xE720
SIZE_T=c.c_size_t

class STARTUPINFO(c.Structure):
    _fields_=[('cb',w.DWORD),('lpReserved',w.LPWSTR),('lpDesktop',w.LPWSTR),('lpTitle',w.LPWSTR),('dwX',w.DWORD),('dwY',w.DWORD),('dwXSize',w.DWORD),('dwYSize',w.DWORD),('dwXCountChars',w.DWORD),('dwYCountChars',w.DWORD),('dwFillAttribute',w.DWORD),('dwFlags',w.DWORD),('wShowWindow',w.WORD),('cbReserved2',w.WORD),('lpReserved2',c.POINTER(w.BYTE)),('hStdInput',w.HANDLE),('hStdOutput',w.HANDLE),('hStdError',w.HANDLE)]
class PROCESS_INFORMATION(c.Structure):
    _fields_=[('hProcess',w.HANDLE),('hThread',w.HANDLE),('dwProcessId',w.DWORD),('dwThreadId',w.DWORD)]
class BASIC_LIMIT(c.Structure):
    _fields_=[('PerProcessUserTimeLimit',c.c_longlong),('PerJobUserTimeLimit',c.c_longlong),('LimitFlags',w.DWORD),('MinimumWorkingSetSize',SIZE_T),('MaximumWorkingSetSize',SIZE_T),('ActiveProcessLimit',w.DWORD),('Affinity',SIZE_T),('PriorityClass',w.DWORD),('SchedulingClass',w.DWORD)]
class IO_COUNTERS(c.Structure):
    _fields_=[(name,c.c_ulonglong) for name in ['ReadOperationCount','WriteOperationCount','OtherOperationCount','ReadTransferCount','WriteTransferCount','OtherTransferCount']]
class EXTENDED_LIMIT(c.Structure):
    _fields_=[('BasicLimitInformation',BASIC_LIMIT),('IoInfo',IO_COUNTERS),('ProcessMemoryLimit',SIZE_T),('JobMemoryLimit',SIZE_T),('PeakProcessMemoryUsed',SIZE_T),('PeakJobMemoryUsed',SIZE_T)]
class ACCOUNTING(c.Structure):
    _fields_=[('TotalUserTime',c.c_longlong),('TotalKernelTime',c.c_longlong),('ThisPeriodTotalUserTime',c.c_longlong),('ThisPeriodTotalKernelTime',c.c_longlong),('TotalPageFaultCount',w.DWORD),('TotalProcesses',w.DWORD),('ActiveProcesses',w.DWORD),('TotalTerminatedProcesses',w.DWORD)]
@dataclass(frozen=True)
class CreatedProcess:
    process_handle:int
    thread_handle:int
    pid:int

class WindowsBackend:
    def __init__(self):
        if os.name!='nt':raise RuntimeError('Windows-only test facility.')
        self.k=c.WinDLL('kernel32',use_last_error=True)
        signatures={
          'CreateJobObjectW':([c.c_void_p,w.LPCWSTR],w.HANDLE),
          'SetInformationJobObject':([w.HANDLE,c.c_int,c.c_void_p,w.DWORD],w.BOOL),
          'QueryInformationJobObject':([w.HANDLE,c.c_int,c.c_void_p,w.DWORD,c.c_void_p],w.BOOL),
          'CreateProcessW':([w.LPCWSTR,w.LPWSTR,c.c_void_p,c.c_void_p,w.BOOL,w.DWORD,c.c_void_p,w.LPCWSTR,c.POINTER(STARTUPINFO),c.POINTER(PROCESS_INFORMATION)],w.BOOL),
          'GetProcessId':([w.HANDLE],w.DWORD),
          'GetProcessTimes':([w.HANDLE,c.POINTER(w.FILETIME),c.POINTER(w.FILETIME),c.POINTER(w.FILETIME),c.POINTER(w.FILETIME)],w.BOOL),
          'AssignProcessToJobObject':([w.HANDLE,w.HANDLE],w.BOOL),
          'IsProcessInJob':([w.HANDLE,w.HANDLE,c.POINTER(w.BOOL)],w.BOOL),
          'ResumeThread':([w.HANDLE],w.DWORD),
          'TerminateJobObject':([w.HANDLE,w.UINT],w.BOOL),
          'TerminateProcess':([w.HANDLE,w.UINT],w.BOOL),
          'WaitForSingleObject':([w.HANDLE,w.DWORD],w.DWORD),
          'GetExitCodeProcess':([w.HANDLE,c.POINTER(w.DWORD)],w.BOOL),
          'CloseHandle':([w.HANDLE],w.BOOL),
        }
        for name,(args,result) in signatures.items():fn=getattr(self.k,name);fn.argtypes=args;fn.restype=result
        self.jobs=set();self.created={};self.resumed=set();self._closed_created={}
    def check(self,result,code):
        if not result:raise EnforcementError(f'{code}-winerror-{c.get_last_error()}')
        return result
    def own_job(self,job):
        if job not in self.jobs:raise EnforcementError('unowned-job-refused')
    def own_process(self,process,*,require_open=True):
        if self.created.get(process.process_handle) is not process:raise EnforcementError('unowned-process-handle-refused')
        if require_open and 'process' in getattr(self,'_closed_created',{}).get(id(process),set()):raise EnforcementError('owned-process-handle-already-closed')
    def prepare_run(self,plan):
        directory=Path(plan.cwd);directory.mkdir(parents=True,exist_ok=False)
        (directory/'watchdog-owned-run.json').write_text(json.dumps({'nonce':plan.nonce,'kind':plan.kind,'deadline_ms':plan.deadline_ms}),encoding='utf-8')
        if plan.profile:Path(plan.profile).mkdir(exist_ok=False)
    def create_kill_on_close_job(self):
        if self.jobs or self.created:raise CleanupUnconfirmed('prior-owned-handle-cleanup-pending')
        handle=self.k.CreateJobObjectW(None,None);self.check(handle,'create-job')
        self.jobs.add(handle)
        limits=EXTENDED_LIMIT();limits.BasicLimitInformation.LimitFlags=KILL_ON_JOB_CLOSE
        try:self.check(self.k.SetInformationJobObject(handle,9,c.byref(limits),c.sizeof(limits)),'configure-job')
        except BaseException:
            try:self.close_job(handle)
            except BaseException as rollback_error:
                raise CleanupUnconfirmed('job-configuration-rollback-unconfirmed') from rollback_error
            raise
        return handle
    def kill_on_close_verified(self,job):
        self.own_job(job);limits=EXTENDED_LIMIT()
        self.check(self.k.QueryInformationJobObject(job,9,c.byref(limits),c.sizeof(limits),None),'read-job-limits')
        flags=limits.BasicLimitInformation.LimitFlags
        return bool(flags & KILL_ON_JOB_CLOSE) and not bool(flags & BREAKAWAY_FLAGS)
    def create_suspended(self,plan):
        if self.created:raise CleanupUnconfirmed('created-handle-cleanup-pending')
        startup=STARTUPINFO();startup.cb=c.sizeof(startup);info=PROCESS_INFORMATION()
        command=c.create_unicode_buffer(subprocess.list2cmdline([plan.executable,*plan.args]))
        flags=CREATE_SUSPENDED|CREATE_NEW_PROCESS_GROUP|(CREATE_NO_WINDOW if plan.kind.startswith('node-') else 0)
        self.check(self.k.CreateProcessW(plan.executable,command,None,None,False,flags,None,plan.cwd,c.byref(startup),c.byref(info)),'create-suspended')
        owned=CreatedProcess(info.hProcess,info.hThread,info.dwProcessId)
        self.created[owned.process_handle]=owned
        if not hasattr(self,'_closed_created'):self._closed_created={}
        self._closed_created[id(owned)]=set()
        return owned
    def identity(self,process):
        self.own_process(process)
        pid=self.k.GetProcessId(process.process_handle);self.check(pid,'read-created-pid')
        times=[w.FILETIME() for _ in range(4)]
        self.check(self.k.GetProcessTimes(process.process_handle,*[c.byref(x) for x in times]),'read-created-times')
        created=(times[0].dwHighDateTime<<32)|times[0].dwLowDateTime
        return Identity(pid,created)
    def assign(self,job,process):
        self.own_job(job);self.own_process(process)
        self.check(self.k.AssignProcessToJobObject(job,process.process_handle),'assign-owned-job')
    def contains(self,job,process):
        self.own_job(job);self.own_process(process);answer=w.BOOL()
        self.check(self.k.IsProcessInJob(process.process_handle,job,c.byref(answer)),'verify-owned-job')
        return bool(answer.value)
    def resume(self,process):
        self.own_process(process)
        if 'thread' in getattr(self,'_closed_created',{}).get(id(process),set()):raise EnforcementError('owned-thread-handle-already-closed')
        if self.k.ResumeThread(process.thread_handle)!=1:raise EnforcementError('unexpected-created-suspend-count')
        self.resumed.add(process.process_handle)
    def accounting(self,job):
        self.own_job(job);values=ACCOUNTING()
        self.check(self.k.QueryInformationJobObject(job,1,c.byref(values),c.sizeof(values),None),'read-owned-accounting')
        return {'active':int(values.ActiveProcesses),'total':int(values.TotalProcesses)}
    def terminate_job(self,job):
        self.own_job(job);self.check(self.k.TerminateJobObject(job,TIMEOUT_EXIT),'terminate-owned-job')
    def terminate_created_suspended(self,process):
        self.own_process(process)
        if process.process_handle in self.resumed:raise EnforcementError('uncontained-running-cleanup-refused')
        self.check(self.k.TerminateProcess(process.process_handle,TIMEOUT_EXIT),'terminate-created-suspended')
    def exited(self,process):
        self.own_process(process)
        answer=self.k.WaitForSingleObject(process.process_handle,0)
        if answer==0xFFFFFFFF:raise EnforcementError('wait-created-failed')
        return answer==WAIT_OBJECT_0
    def wait_created_exit(self,process,timeout_ms):
        self.own_process(process)
        return self.k.WaitForSingleObject(process.process_handle,timeout_ms)==WAIT_OBJECT_0
    def exit_code(self,process):
        self.own_process(process);code=w.DWORD()
        self.check(self.k.GetExitCodeProcess(process.process_handle,c.byref(code)),'read-created-exit')
        return int(code.value)
    def close_created(self,process):
        self.own_process(process,require_open=False)
        if not hasattr(self,'_closed_created'):self._closed_created={}
        closed=self._closed_created.setdefault(id(process),set())
        failures=[]
        for kind,handle in [('thread',process.thread_handle),('process',process.process_handle)]:
            if kind in closed:continue
            if self.k.CloseHandle(handle):closed.add(kind)
            else:failures.append(c.get_last_error())
        if len(closed)==2:
            del self.created[process.process_handle];self.resumed.discard(process.process_handle)
            del self._closed_created[id(process)]
        if failures:raise CleanupUnconfirmed('close-created-handles-unconfirmed')
    def close_job(self,job):
        self.own_job(job)
        self.check(self.k.CloseHandle(job),'close-owned-job')
        self.jobs.remove(job)
