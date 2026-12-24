"""The URLs of the admin API of Benchdog Migrate. Include them at `benchdog/api/migrate/`::

    path("benchdog/api/migrate/", include("benchdog_migrate.django.urls"))

Put this line before the line of `benchdog_django.urls`, when the app has it.

- GET migrations
- GET migrations/<id>
- POST migrations/<id>/actions
"""

from django.urls import re_path

from . import admin_api

app_name = "benchdog_migrate"
urlpatterns = [
    # The view finds the route, so an unknown path gets the 404 problem of the API.
    re_path(r"^(?P<path>.*)$", admin_api.api, name="api"),
]
