"""The model of the plan django_normalize_email."""

from django.db import models


class User(models.Model):
    email = models.CharField(max_length=320)
    display_name = models.TextField(null=True)
    locale = models.CharField(max_length=16, default="en")
    email_normalized = models.CharField(max_length=320, null=True)
