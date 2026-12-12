"""The tables of the Django store. They are the same as the Prisma models of
``packages/prisma``, plus the approval requests. ``data`` holds JSON text."""

from django.db import models


class Flag(models.Model):
    environment = models.CharField(max_length=191)
    key = models.CharField(max_length=191)
    data = models.TextField()

    class Meta:
        db_table = "benchdog_flags"
        constraints = (
            models.UniqueConstraint(fields=["environment", "key"], name="benchdog_flag_key"),
        )


class Segment(models.Model):
    environment = models.CharField(max_length=191)
    name = models.CharField(max_length=191)
    data = models.TextField()

    class Meta:
        db_table = "benchdog_segments"
        constraints = (
            models.UniqueConstraint(fields=["environment", "name"], name="benchdog_segment_name"),
        )


class AuditEntry(models.Model):
    environment = models.CharField(max_length=191)
    seq = models.PositiveIntegerField()
    data = models.TextField()

    class Meta:
        db_table = "benchdog_audit_entries"
        # Two writers cannot take the same seq: the second one gets an IntegrityError.
        constraints = (
            models.UniqueConstraint(fields=["environment", "seq"], name="benchdog_audit_seq"),
        )


class Approval(models.Model):
    environment = models.CharField(max_length=191)
    uid = models.CharField(max_length=64)
    state = models.CharField(max_length=16)
    requested_at = models.CharField(max_length=32)
    # The time of the decision. Null for a pending request and for a request decided before 0002.
    decided_at = models.CharField(max_length=32, null=True)
    data = models.TextField()

    class Meta:
        db_table = "benchdog_approvals"
        constraints = (
            models.UniqueConstraint(fields=["environment", "uid"], name="benchdog_approval_uid"),
        )
