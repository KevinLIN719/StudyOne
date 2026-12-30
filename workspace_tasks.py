"""Bounded, workspace-fair execution of local background tasks."""
from collections import Counter, deque
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from dataclasses import dataclass, field
import json
import logging
import math
import re
from itertools import islice
import threading
import time
import uuid

from workspace_store import WORKSPACES, WorkspaceContext, atomic_json

ACTIVE_STATUSES = frozenset(("queued", "running"))
STATUSES = ACTIVE_STATUSES | {"completed", "failed", "cancelled", "interrupted"}
HISTORY_FIELDS = ("workspace", "kind", "doc_id", "doc_generation", "task_id",
                  "status", "created_at", "updated_at")
LOGGER = logging.getLogger(__name__)


class QueueFull(RuntimeError):
    pass


class Cancelled(RuntimeError):
    pass


@dataclass
class Task:
    workspace: str
    kind: str
    doc_id: str | None = None
    doc_generation: int | None = None
    task_id: str = field(default_factory=lambda: uuid.uuid4().hex)
    status: str = "queued"
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)
    error: str | None = None
    result: object = None
    deltas: list = field(default_factory=list)
    cancelled: threading.Event = field(default_factory=threading.Event)
    lock: threading.RLock = field(default_factory=threading.RLock)
    committed: bool = False

    def check(self):
        if self.cancelled.is_set():
            raise Cancelled("任务已取消")

    def emit(self, delta):
        with self.lock:
            self.check()
            if len(self.deltas) >= 16384:
                raise ValueError("任务输出过长")
            self.deltas.append(delta)

    def commit(self, operation):
        with self.lock:
            self.check()
            result = operation()
            self.committed = True
            return result

    def summary(self):
        return {k: getattr(self, k) for k in ("task_id", "workspace", "kind", "doc_id",
                 "status", "created_at", "updated_at")} | {
                     "progress": 1 if self.status == "completed" else 0,
                     "error": "任务失败" if self.status == "failed" else None}


@dataclass(slots=True)
class TaskHistory:
    """Only index metadata; payloads and execution primitives stay out of history."""
    workspace: str
    kind: str
    doc_id: str | None
    doc_generation: int | None
    task_id: str
    status: str
    created_at: float
    updated_at: float

    summary = Task.summary


class TaskPool:
    def __init__(self, workspace_root, *, queued=8, running=1, capacity=2, recover=True):
        # recover=False is a metadata snapshot for read-only summary requests.
        self.root = workspace_root
        self.queue_limit = queued
        self.running_limit = running
        self.capacity = capacity
        self.lock = threading.RLock()
        self.tasks = {}
        self.queues = {ws: deque() for ws in WORKSPACES}
        self.round_robin = deque(WORKSPACES)
        self.running = Counter()
        self.recovery_diagnostics = []
        for ws in WORKSPACES:
            directory = self.root / ws / "tasks"
            try:
                paths = sorted(WorkspaceContext.isolated(directory).glob("*.json"))
            except (OSError, ValueError) as error:
                self._diagnose(directory, error)
                continue
            for path, row, error in self._history_rows(paths, ws):
                if error is not None:
                    if isinstance(error, OSError):
                        self._diagnose(path, error)
                    else:
                        if recover:
                            self._quarantine(path, error)
                        else:
                            self._diagnose(path, error)
                    continue
                try:
                    if row["task_id"] in self.tasks:
                        raise ValueError("duplicate task ID")
                except ValueError as error:
                    if recover:
                        self._quarantine(path, error)
                    else:
                        self._diagnose(path, error)
                    continue
                if row["status"] in ACTIVE_STATUSES:
                    row["status"] = "interrupted"
                    row["updated_at"] = time.time()
                    try:
                        if recover:
                            atomic_json(WorkspaceContext.isolated(path), row)
                    except (OSError, ValueError) as error:
                        # Recovery is still valid in memory if the disk is read-only.
                        self._diagnose(path, error)
                self.tasks[row["task_id"]] = self._history(row)

    def _history_rows(self, paths, workspace):
        """Overlap slow file opens, with at most 64 decoded payloads in flight.

        Executor.map over the entire library would retain thousands of results.
        Batches keep startup memory bounded while preserving deterministic order.
        """
        if not paths:
            return
        def read(path):
            try:
                return path, self._read_history(path, workspace), None
            except (OSError, ValueError, RecursionError) as error:
                return path, None, error
        with ThreadPoolExecutor(max_workers=8, thread_name_prefix="task-history") as readers:
            for offset in range(0, len(paths), 64):
                yield from readers.map(read, paths[offset:offset + 64])

    @staticmethod
    def _history(row):
        return TaskHistory(**{key: row.get(key) for key in HISTORY_FIELDS})

    @staticmethod
    def _read_history(path, workspace):
        row = json.loads(WorkspaceContext.isolated(path).read_text(encoding="utf-8"))
        allowed = set(HISTORY_FIELDS) | {"error", "result", "deltas", "progress"}
        if not isinstance(row, dict) or row.keys() - allowed:
            raise ValueError("invalid task history fields")
        task_id = row.get("task_id")
        if (not isinstance(task_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", task_id)
                or task_id != path.stem or row.get("workspace") != workspace):
            raise ValueError("invalid task history identity")
        if (not isinstance(row.get("kind"), str) or not row["kind"]
                or not isinstance(row.get("status"), str) or row["status"] not in STATUSES):
            raise ValueError("invalid task history kind or status")
        for key in ("created_at", "updated_at"):
            value = row.get(key)
            # Integers have arbitrary precision; math.isfinite(huge_int) can overflow.
            if (type(value) not in (int, float) or value < 0
                    or (type(value) is float and not math.isfinite(value))
                    or value > 1e20):
                raise ValueError("invalid task history timestamp")
        for key in ("doc_id", "error"):
            if row.get(key) is not None and not isinstance(row[key], str):
                raise ValueError("invalid task history " + key)
        generation = row.get("doc_generation")
        if generation is not None and (type(generation) is not int or generation < 0):
            raise ValueError("invalid task history generation")
        if "deltas" in row and not isinstance(row["deltas"], list):
            raise ValueError("invalid task history deltas")
        return row

    def _diagnose(self, path, error, **extra):
        diagnostic = {"path": str(path), "error": f"{type(error).__name__}: {error}",
                      "quarantine_path": None, **extra}
        self.recovery_diagnostics.append(diagnostic)
        # Detailed paths stay in the local diagnostic object, never routine logs.
        LOGGER.warning("Task history recovery: code=%s", type(error).__name__)

    def _quarantine(self, path, error):
        try:
            directory = WorkspaceContext.isolated(path.parent / "quarantine")
            directory.mkdir(exist_ok=True)
            destination = directory / (path.name + "." + uuid.uuid4().hex + ".bad")
            path.rename(destination)
        except (OSError, ValueError) as quarantine_error:
            self._diagnose(path, error, quarantine_path=None,
                           quarantine_error=str(quarantine_error))
        else:
            self._diagnose(path, error, quarantine_path=str(destination))

    def _archive(self, task):
        # Called only after persistence succeeds, while holding the pool lock.
        self.tasks[task.task_id] = TaskHistory(**{key: getattr(task, key) for key in HISTORY_FIELDS})
        task.result = None
        task.deltas.clear()
        task.error = None

    def _persist(self, task):
        row = task.summary()
        row.pop("progress")
        row["result"] = task.result
        row["error"] = task.error
        row["doc_generation"] = task.doc_generation
        row["deltas"] = task.deltas
        path = WorkspaceContext.isolated(self.root / task.workspace / "tasks" / (task.task_id + ".json"))
        atomic_json(path, row)

    def submit(self, workspace, kind, operation, *, doc_id=None, doc_generation=None):
        task = Task(workspace, kind, doc_id, doc_generation)
        with self.lock:
            queue = self.queues[workspace]
            if len(queue) >= self.queue_limit:
                raise QueueFull("工作区任务队列已满")
            self._persist(task)
            self.tasks[task.task_id] = task
            queue.append((task, copy_context(), operation))
            self._dispatch()
        return task

    def _dispatch(self):
        while sum(self.running.values()) < self.capacity:
            for _ in WORKSPACES:
                ws = self.round_robin[0]
                self.round_robin.rotate(-1)
                if self.queues[ws] and self.running[ws] < self.running_limit:
                    break
            else:
                return
            task, context, operation = self.queues[ws].popleft()
            self.running[ws] += 1
            task.status = "running"
            threading.Thread(target=self._execute, args=(task, context, operation), daemon=True).start()

    def _execute(self, task, context, operation):
        try:
            task.check()
            result = context.run(operation, task)
            with task.lock:
                task.check()
                task.result = result
                task.status = "completed"
        except Exception as error:
            with task.lock:
                task.status = "cancelled" if task.cancelled.is_set() else "failed"
                task.error = None if task.status == "cancelled" else str(error)
        finally:
            with self.lock:
                task.updated_at = time.time()
                try:
                    self._persist(task)
                    self._archive(task)
                finally:
                    self.running[task.workspace] -= 1
                    self._dispatch()

    def cancel(self, task_id, workspace=None):
        with self.lock:
            task = self.get(task_id, workspace)
            if isinstance(task, TaskHistory):
                return task.summary()
            with task.lock:
                if task.status in ("queued", "running") and not task.committed:
                    task.cancelled.set()
                    if task.status == "queued":
                        queue = self.queues[task.workspace]
                        self.queues[task.workspace] = deque(entry for entry in queue if entry[0] is not task)
                        task.status = "cancelled"
                        task.updated_at = time.time()
                        self._persist(task)
                        self._archive(task)
                return task.summary()

    def get(self, task_id, workspace=None):
        with self.lock:
            task = self.tasks.get(task_id)
            if task is None or (workspace is not None and task.workspace != workspace):
                raise KeyError("任务不存在")
            return task

    def detail(self, task_id, cursor, workspace=None):
        if type(cursor) is not int or cursor < 0:
            raise ValueError("游标无效")
        with self.lock:
            task = self.get(task_id, workspace)
            if isinstance(task, TaskHistory):
                path = self.root / task.workspace / "tasks" / (task.task_id + ".json")
                try:
                    row = self._read_history(path, task.workspace)
                except OSError as error:
                    self._diagnose(path, error)
                    raise ValueError("任务历史暂时不可读") from error
                except (ValueError, RecursionError) as error:
                    self._quarantine(path, error)
                    del self.tasks[task_id]
                    raise ValueError("任务历史不可用") from error
                deltas = row.get("deltas", [])
                return {**task.summary(), "result": row.get("result"), "error": row.get("error"),
                        "cursor": len(deltas), "deltas": deltas[cursor:]}
            with task.lock:
                return {**task.summary(), "result": task.result, "error": task.error,
                        "cursor": len(task.deltas), "deltas": task.deltas[cursor:]}

    def summaries(self, workspace=None, *, offset=0, limit=None, active_only=False):
        """Legacy list by default; pagination constructs only the requested summaries.

        The HTTP caller owns response limits and aggregation across task providers.
        Archived records never load results/deltas for polling or workspace counts.
        """
        if (type(offset) is not int or offset < 0
                or (limit is not None and (type(limit) is not int or limit < 0))):
            raise ValueError("无效分页参数")
        with self.lock:
            tasks = (task for task in reversed(self.tasks.values())
                     if (workspace is None or task.workspace == workspace)
                     and (not active_only or task.status in ACTIVE_STATUSES))
            stop = None if limit is None else offset + limit
            return [task.summary() for task in islice(tasks, offset, stop)]
