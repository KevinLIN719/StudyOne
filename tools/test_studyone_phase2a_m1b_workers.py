"""GPU drain, inherited handles and deterministic worker cancellation."""
from pathlib import Path
import os
import sys
import subprocess
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from course_capture_worker import run_worker
from gpu_lease import GpuBusy, GpuLease


class WorkerTests(unittest.TestCase):
    @unittest.skipUnless(os.name == "nt", "Windows Job Object lifecycle")
    def test_parent_exit_kills_job(self):
        import ctypes
        from ctypes import wintypes
        from gpu_lease import __file__ as module_file
        with tempfile.TemporaryDirectory() as tmp:
            pidfile = Path(tmp) / "pid"
            child = "import os,time; from pathlib import Path; Path(" + repr(str(pidfile)) + ").write_text(str(os.getpid())); time.sleep(60)"
            code = (
                "import os,sys,time; from pathlib import Path; from gpu_lease import ProcessTree; "
                "t=ProcessTree([sys.executable,'-c'," + repr(child) + "]); "
                "p=Path(" + repr(str(pidfile)) + ")\n"
                "while not p.exists(): time.sleep(.01)\n"
                "os._exit(0)\n")
            subprocess.run([sys.executable, "-B", "-c", code],
                           cwd=Path(module_file).parent, timeout=10, check=True)
            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            kernel.OpenProcess.restype = wintypes.HANDLE
            kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
            kernel.CloseHandle.argtypes = [wintypes.HANDLE]
            handle = kernel.OpenProcess(0x100000, False, int(pidfile.read_text()))
            if handle:
                try:
                    self.assertEqual(kernel.WaitForSingleObject(handle, 3000), 0)
                finally:
                    kernel.CloseHandle(handle)

    def test_drain_blocks_new_short_and_waits_for_current(self):
        lease = GpuLease()
        entered, release, active = threading.Event(), threading.Event(), threading.Event()
        order = []
        lease.register(lambda: order.append("unloaded"))

        def short():
            with lease.short():
                entered.set()
                release.wait(5)

        def long():
            with lease.long():
                order.append("long")
                active.set()

        first = threading.Thread(target=short)
        second = threading.Thread(target=long)
        first.start()
        self.assertTrue(entered.wait(2))
        second.start()
        for _ in range(100):
            if lease.state == "draining_for_long":
                break
            time.sleep(.01)
        with self.assertRaises(GpuBusy):
            with lease.short():
                self.fail("must reject")
        self.assertFalse(active.is_set())
        release.set()
        first.join(5)
        second.join(5)
        self.assertEqual(order, ["unloaded", "long"])
        self.assertEqual(lease.state, "idle")

    def test_cancel_and_drain_failure_release_lease(self):
        lease = GpuLease()
        cancel = threading.Event()
        cancel.set()
        with self.assertRaises(RuntimeError):
            with lease.long(cancel=cancel):
                self.fail("cancelled")
        self.assertEqual(lease.state, "idle")
        lease.register(lambda: (_ for _ in ()).throw(RuntimeError("unload failed")))
        with self.assertRaisesRegex(RuntimeError, "unload failed"):
            with lease.long():
                self.fail("unsafe")
        self.assertEqual(lease.state, "idle")

    def test_same_handle_and_temp_environment(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "source.bin"
            source.write_bytes(b"original")
            script = root / "worker.py"
            script.write_text(
                "import os,json,sys\n"
                "h=int(sys.argv[-1])\n"
                "if os.name=='nt':\n import msvcrt\n h=msvcrt.open_osfhandle(h,os.O_RDONLY|os.O_BINARY)\n"
                "with os.fdopen(h,'rb') as f: value=f.read().decode()\n"
                "print(json.dumps({'ok':True,'value':value,'cwd':os.getcwd(),"
                "'temp':os.environ['TEMP'],'offline':os.environ['HF_HUB_OFFLINE']}))\n",
                encoding="utf-8")
            with source.open("rb") as file:
                result = run_worker(file, {}, script=script, python=sys.executable)
            self.assertEqual(result["value"], "original")
            self.assertEqual(result["cwd"], result["temp"])
            self.assertEqual(result["offline"], "1")
            self.assertFalse(Path(result["cwd"]).exists())
            self.assertEqual(source.read_bytes(), b"original")

    def test_timeout_and_cancel(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "source.bin"
            source.write_bytes(b"original")
            script = root / "sleep.py"
            script.write_text("import time\ntime.sleep(60)\n", encoding="utf-8")
            with source.open("rb") as file:
                with self.assertRaises(TimeoutError):
                    run_worker(file, {}, script=script, python=sys.executable, timeout=.2)
                cancel = threading.Event()
                timer = threading.Timer(.2, cancel.set)
                timer.start()
                try:
                    with self.assertRaisesRegex(RuntimeError, "取消"):
                        run_worker(file, {}, script=script, python=sys.executable, cancel=cancel)
                finally:
                    timer.join()

    def test_writable_rejected_and_capture_bounds(self):
        from course_capture_worker import capture
        with tempfile.TemporaryFile() as file:
            with self.assertRaises(ValueError):
                run_worker(file, {}, python=sys.executable)
        with patch.dict(sys.modules, {"av": object()}):
            for times in ([float("nan")], [-1], [True], list(range(9))):
                with self.assertRaises(ValueError):
                    capture(None, {"timestamps": times})

    @unittest.skipUnless(Path(r"D:\Projects\LecturePipeline\.venv\Scripts\python.exe").is_file(),
                         "optional local media environment")
    def test_real_pyav_same_handle_capture(self):
        from course_capture_worker import EXTERNAL
        python = EXTERNAL / ".venv/Scripts/python.exe"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video = root / "test.mp4"
            code = (
                "import av,sys\nfrom PIL import Image\n"
                "with av.open(sys.argv[1],'w') as c:\n"
                " s=c.add_stream('mpeg4',rate=2); s.width=64; s.height=64; s.pix_fmt='yuv420p'\n"
                " for i in range(4):\n"
                "  f=av.VideoFrame.from_image(Image.new('RGB',(64,64),'red'))\n"
                "  for p in s.encode(f): c.mux(p)\n"
                " for p in s.encode(): c.mux(p)\n")
            subprocess.run([str(python), "-B", "-c", code, str(video)],
                           cwd=root, check=True, capture_output=True, timeout=30)
            before = video.read_bytes()
            with video.open("rb") as file:
                result = run_worker(file, {"timestamps": [0, .5]}, timeout=30)
            self.assertEqual(len(result["frames"]), 2)
            self.assertEqual(result["width"], 64)
            self.assertTrue(result["frames"][0]["png_base64"].startswith("iVBOR"))
            self.assertEqual(video.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
