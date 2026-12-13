"""The URLs of the test project: the admin API of Benchdog Migrate."""

from django.urls import include, path

urlpatterns = [path("benchdog/api/migrate/", include("benchdog_migrate.django.urls"))]
