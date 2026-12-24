"""The backfill as a Celery task, when the app has Celery.

Each run has a time budget. A run that did not end puts the next run in the queue, so a deploy
or a restart does not stop the backfill.

    from benchdog_migrate.celery import backfill

    backfill.delay("split_customer_name")
"""

from celery import shared_task

from .django import backfill_runner

BUDGET_SECONDS = 50


@shared_task(
    name="benchdog_migrate.backfill",
    autoretry_for=(Exception,),
    retry_backoff=True,
    max_retries=5,
)
def backfill(id: str) -> str:
    outcome = backfill_runner(id).run(budget_seconds=BUDGET_SECONDS)
    if outcome == "budget":
        backfill.delay(id)
    return outcome
