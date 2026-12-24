# Django

```bash
pip install "benchdog-migrate[django]"
```

```python
INSTALLED_APPS = [
    # ...
    "benchdog_migrate.django",
]

BENCHDOG_MIGRATE = {"SERVICE": "web", "BUILD": os.environ.get("GIT_SHA", "dev")}
```

```bash
python manage.py migrate benchdog_migrate
```

The app loads each manifest in `benchdog/migrate/`. It adds the dual write to the model of each
manifest with signals, and it guards `QuerySet.update`, `bulk_create` and `bulk_update`.

## Read the field

```python
from benchdog_migrate.django import read

value = read(
    "normalize_email",
    key=user.pk,
    old=lambda: user.email.strip().lower(),
    new=lambda: user.email_normalized,
)
```

## The backfill

```python
from benchdog_migrate.celery import backfill

backfill.delay("normalize_email")
```

```bash
python manage.py benchdog_migrate backfill normalize_email
```

## Deploy

```bash
python manage.py benchdog_deploy --phase pre
python manage.py benchdog_deploy --phase post
```

## The dashboard

```python
urlpatterns = [
    path("benchdog/api/migrate/", include("benchdog_migrate.django.urls")),
]
```

Set `AUTHENTICATE` and `ROLE_FOR` in `BENCHDOG_MIGRATE`. Each one is a callable or a dotted path.
