"""Claim strategies for background job queues.

Shared by the deletion worker and the directory archive worker: both claim
jobs from tables with the same queue shape (``status``/``locked_by``/
``locked_until``/``attempts``/``scheduled_at``), differing only in the model
class and, optionally, in extra field values written on claim.
"""

from abc import ABC, abstractmethod
from collections.abc import Callable
from datetime import timedelta

from django.conf import settings
from django.db import models, transaction
from django.utils.timezone import now

from polyfile.apps.storage.models import BackgroundJob


class JobClaimStrategy(ABC):
    """Claims one pending job from a queue table bound at construction time."""

    def __init__(self, job_model: type[BackgroundJob], on_claimed: Callable | None = None) -> None:
        self.job_model = job_model
        # Extra field values persisted with the claim, called after the base
        # fields are written; ``None`` means no extras (the archive worker
        # stamps ``started_at`` here).
        self.on_claimed = on_claimed or (lambda _job: None)

    @abstractmethod
    def claim_job(self, hostname: str, lock_timeout: int) -> BackgroundJob | None:
        """Claim the next due pending job, or return ``None`` if none is available."""


class RelationalClaimStrategy(JobClaimStrategy):
    """PostgreSQL and MySQL queue claiming (SELECT FOR UPDATE SKIP LOCKED)."""

    def claim_job(self, hostname: str, lock_timeout: int) -> BackgroundJob | None:
        with transaction.atomic():
            job = (
                self.job_model.objects.select_for_update(skip_locked=True)
                .filter(
                    status=self.job_model.Status.PENDING,
                    scheduled_at__lte=now(),
                )
                .order_by("scheduled_at")
                .first()
            )

            if job is None:
                return None

            extra = self.on_claimed(job) or {}
            for field, value in extra.items():
                setattr(job, field, value)
            job.status = self.job_model.Status.RUNNING
            job.locked_by = hostname
            job.locked_until = now() + timedelta(seconds=lock_timeout)
            job.attempts += 1
            job.save(update_fields=("status", "locked_by", "locked_until", "attempts", *extra))
            return job


class SQLiteClaimStrategy(JobClaimStrategy):
    """SQLite queue claiming (a single conditional UPDATE; skip_locked is unavailable)."""

    def claim_job(self, hostname: str, lock_timeout: int) -> BackgroundJob | None:
        # Look up a candidate id first, then attempt an atomic conditional
        # update. If another worker won the race, zero rows are updated.
        job_id = (
            self.job_model.objects.filter(
                status=self.job_model.Status.PENDING,
                scheduled_at__lte=now(),
            )
            .order_by("scheduled_at")
            .values("id")
            .first()
        )

        if job_id:
            updated_count = (
                self.job_model.objects.filter(
                    id=job_id["id"],
                    status=self.job_model.Status.PENDING,
                ).update(
                    status=self.job_model.Status.RUNNING,
                    locked_by=hostname,
                    locked_until=now() + timedelta(seconds=lock_timeout),
                    attempts=models.F("attempts") + 1,
                )
            )

            if updated_count == 1:
                # The conditional UPDATE already secured the claim, so extra
                # fields can be applied on a refetched row without racing.
                job = self.job_model.objects.get(id=job_id["id"])
                extra = self.on_claimed(job) or {}
                for field, value in extra.items():
                    setattr(job, field, value)
                if extra:
                    job.save(update_fields=(*extra,))
                return job

        return None


class JobStrategyFactory:
    """Select the claim strategy based on the configured database engine."""

    @staticmethod
    def get_strategy(
        job_model: type[BackgroundJob],
        on_claimed: Callable | None = None,
    ) -> JobClaimStrategy:
        if settings.DATABASES["default"]["ENGINE"] in ("django.db.backends.sqlite3",):
            return SQLiteClaimStrategy(job_model, on_claimed=on_claimed)
        return RelationalClaimStrategy(job_model, on_claimed=on_claimed)