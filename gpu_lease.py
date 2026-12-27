"""Process-local GPU ownership and deterministic child process containment.

One StudyOne server owns this lease. Do not run multiple GPU-serving servers.
"""
from contextlib import contextmanager
import ctypes
from ctypes import wintypes as w
import os
import signal
import subprocess
import threading
import time


class GpuBusy(RuntimeError):
    pass


class GpuLease:
    def __init__(self):
        self.condition = threading.Condition()
        self.state = "idle"
        self.users = 0
        self.drainers = []

    def register(self, callback):
        with self.condition:
            self.drainers.append(callback)

    def check_short(self):
        with self.condition:
            if self.state in ("draining_for_long", "long_active"):
                raise GpuBusy("课程转录正在占用或等待 GPU，请稍后使用短语音")

    @contextmanager
    def short(self):
        with self.condition:
            self.check_short()
            self.users += 1
            self.state = "short_active"
        try:
            yield
        finally:
            with self.condition:
                self.users -= 1
                if not self.users and self.state == "short_active":
                    self.state = "idle"
                self.condition.notify_all()

    @contextmanager
    def long(self, *, cancel=None, timeout=120):
        deadline = time.monotonic() + timeout
        with self.condition:
            if self.state in ("draining_for_long", "long_active"):
                raise GpuBusy("已有课程转录等待或占用 GPU")
            self.state = "draining_for_long"
        try:
            with self.condition:
                while self.users:
                    if cancel and cancel.is_set():
                        raise RuntimeError("课程转录已取消")
                    if time.monotonic() >= deadline:
                        raise TimeoutError("等待短语音排空超时")
                    self.condition.wait(.05)
                callbacks = list(self.drainers)
            # Never hold the lease lock while acquiring an ASR service lock.
            for callback in callbacks:
                callback()
            if cancel and cancel.is_set():
                raise RuntimeError("课程转录已取消")
            with self.condition:
                self.state = "long_active"
            yield
        finally:
            with self.condition:
                self.state = "short_active" if self.users else "idle"
                self.condition.notify_all()


GPU = GpuLease()


class ProcessTree:
    """Windows children start suspended, join kill-on-close Job, then resume."""
    def __init__(self, command, **kwargs):
        self.job = None
        self.proc = None
        if os.name == "nt":
            class Basic(ctypes.Structure):
                _fields_ = [("process_time", ctypes.c_int64), ("job_time", ctypes.c_int64),
                            ("flags", w.DWORD), ("min_ws", ctypes.c_size_t),
                            ("max_ws", ctypes.c_size_t), ("active", w.DWORD),
                            ("affinity", ctypes.c_size_t), ("priority", w.DWORD),
                            ("scheduling", w.DWORD)]

            class Extended(ctypes.Structure):
                _fields_ = [("basic", Basic), ("io", ctypes.c_uint64 * 6),
                            ("process_memory", ctypes.c_size_t), ("job_memory", ctypes.c_size_t),
                            ("peak_process", ctypes.c_size_t), ("peak_job", ctypes.c_size_t)]

            self.kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            self.kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, w.LPCWSTR]
            self.kernel.CreateJobObjectW.restype = w.HANDLE
            self.kernel.SetInformationJobObject.argtypes = [w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD]
            self.kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
            self.kernel.CloseHandle.argtypes = [w.HANDLE]
            self.job = self.kernel.CreateJobObjectW(None, None)
            info = Extended()
            info.basic.flags = 0x2000
            if not self.job or not self.kernel.SetInformationJobObject(self.job, 9, ctypes.byref(info), ctypes.sizeof(info)):
                self.close()
                raise ctypes.WinError(ctypes.get_last_error())
            kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW | 4
        else:
            kwargs["start_new_session"] = True
        try:
            self.proc = subprocess.Popen(command, **kwargs)
            if self.job:
                if not self.kernel.AssignProcessToJobObject(self.job, int(self.proc._handle)):
                    raise ctypes.WinError(ctypes.get_last_error())
                resume = ctypes.WinDLL("ntdll").NtResumeProcess
                resume.argtypes = [w.HANDLE]
                resume.restype = ctypes.c_long
                if resume(int(self.proc._handle)) != 0:
                    raise RuntimeError("无法恢复受控 Worker")
        except BaseException:
            self.close()
            raise

    def close(self):
        if self.job:
            self.kernel.CloseHandle(self.job)
            self.job = None
        elif self.proc is not None and os.name != "nt":
            try:
                os.killpg(self.proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        if self.proc is not None:
            if self.proc.poll() is None:
                self.proc.kill()
            self.proc.wait(timeout=5)
            for stream in (self.proc.stdin, self.proc.stdout, self.proc.stderr):
                if stream:
                    stream.close()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()
