"""Shared polling mechanics for background workers.

The deletion worker and the directory archive worker share the same loop
shape: signal handling, job claiming via a strategy, stale-job reanimation
and lease-kept polling. Subclasses implement ``_process_job`` (the domain
work) and may override the hooks below to customize queue maintenance,
stale recovery or error policy.
"""

import argparse
import os
import signal
import socket
import time
from datetime import datetime
from types import FrameType

from django.core.management.base import BaseCommand
from django.db import models
from django.utils.timezone import now

from polyfile.apps.storage.management.strategies import JobStrategyFactory
from polyfile.apps.storage.models import BackgroundJob


class WorkerBase(BaseCommand):
    """Polling loop shared by background management commands."""

    #: Queue model this worker claims jobs from.
    JOB_MODEL: type[BackgroundJob] | None = None
    #: Status written to a stale job that exhausted ``--max-attempts``.
    STALE_FAILED_STATUS: str | None = None
    #: Label in the startup banner, e.g. ``"deletion"``.
    WORKER_LABEL = "worker"

    def __init__(self, *args, lock_timeout: int = 300, max_attempts: int = 10, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        if self.JOB_MODEL is None:
            raise ValueError(f"{type(self).__name__} must define JOB_MODEL")
        self.keep_running = True
        self.lock_timeout = lock_timeout
        self.max_attempts = max_attempts
        # Extra field values persisted with each claim; see _on_claimed.
        self.strategy = JobStrategyFactory.get_strategy(self.JOB_MODEL, on_claimed=self._on_claimed)

    def add_arguments(self, parser: argparse.ArgumentParser) -> None:
        """Add the options shared by every worker; subclasses extend this."""
        parser.add_argument("--once", action="store_true", help="Run once and exit")
        parser.add_argument("--sleep", type=float, default=2.0, help="Sleep seconds when the queue is empty")
        parser.add_argument(
            "--lock-timeout",
            type=int,
            default=self.lock_timeout,
            help="Job lock lease in seconds; renewed while a job is processed",
        )
        parser.add_argument(
            "--max-attempts",
            type=int,
            default=self.max_attempts,
            help="Max attempts before a job is failed or timed out",
        )

    def _handle_signal(self, signum: int, frame: FrameType | None) -> None:
        """Handle OS signals for graceful exit."""
        if not self.keep_running:
            self.stdout.write("\nForce exiting immediately...\n")
            return os._exit(1)

        self.stdout.write(f"\nReceived signal {signum}. Setting exit flag...\n")
        self.keep_running = False

    def handle(self, *args, **options) -> None:
        """Main entry point: parse options, then poll until signalled to stop."""
        self._parse_options(options)
        worker_id = f"{socket.gethostname()}:{os.getpid()}"

        signal.signal(signal.SIGINT, self._handle_signal)
        signal.signal(signal.SIGTERM, self._handle_signal)

        self.stdout.write(self.style.SUCCESS(f"Starting {self.WORKER_LABEL} worker..."))

        while self.keep_running:
            self._reanimate_stale_jobs()
            self._loop_maintenance()
            job = self._claim_job(worker_id)
            if job is None:
                if self.once:
                    break
                time.sleep(self.sleep_seconds)
                continue
            try:
                self._process_job(job)
            except Exception as exc:  # noqa: BLE001 - one bad job must not kill the worker
                self._handle_job_failure(job, exc)
            # A claimed job may have produced deferred work; run maintenance
            # again before the next claim (also drains whatever --once left).
            self._loop_maintenance()
            if self.once:
                break

    def _parse_options(self, options: dict) -> None:
        """Read the shared command-line options. Subclasses parse their own extras."""
        self.once = options["once"]
        self.sleep_seconds = options["sleep"]
        self.lock_timeout = options["lock_timeout"]
        self.max_attempts = options["max_attempts"]

    def _claim_job(self, worker_id: str) -> BackgroundJob | None:
        """Claim the next pending job from the queue using the selected strategy."""
        return self.strategy.claim_job(worker_id, self.lock_timeout)

    def _process_job(self, job: BackgroundJob) -> None:
        """Do the domain work for one claimed job; subclasses must override."""
        raise NotImplementedError("Subclasses must implement _process_job")

    def _reanimate_stale_jobs(self) -> None:
        """Recover stale RUNNING jobs whose lease expired (or was never set)."""
        current_time = now()
        stale = (
            self.JOB_MODEL.objects.filter(status=self.JOB_MODEL.Status.RUNNING)
            .filter(models.Q(locked_until__lte=current_time) | models.Q(locked_until__isnull=True))
        )

        failed_ids = list(stale.filter(attempts__gte=self.max_attempts).values_list("pk", flat=True))
        if failed_ids:
            self._fail_stale_jobs(failed_ids, current_time)

        self._requeue_stale_jobs(stale.filter(attempts__lt=self.max_attempts))

    def _fail_stale_jobs(self, failed_pks: list, current_time: datetime) -> None:
        """Fail stale jobs that exhausted max attempts; override for side effects."""
        self.JOB_MODEL.objects.filter(pk__in=failed_pks).update(
            status=self.STALE_FAILED_STATUS,
            finished_at=current_time,
            locked_until=None,
            locked_by="",
        )

    def _requeue_stale_jobs(self, stale_qs: models.QuerySet) -> int:
        """Return stale jobs to the pending queue; returns the number requeued."""
        return stale_qs.update(
            status=self.JOB_MODEL.Status.PENDING,
            locked_until=None,
            locked_by="",
        )

    def _loop_maintenance(self) -> None:
        """Run per-loop side tasks (e.g. draining a job's outbox). No-op by default."""

    def _on_claimed(self, job: BackgroundJob) -> dict | None:
        """Extra field values written when a job is claimed. No-op by default."""
        return None

    def _handle_job_failure(self, job: BackgroundJob, exc: Exception) -> None:
        """React to an exception raised while processing a job; override per worker."""
        self.stdout.write(self.style.ERROR(f"Unexpected error occurred: {exc}"))