"""The model of the plan django_split_customer_name."""

from django.db import models


class Customer(models.Model):
    name = models.TextField(null=True)
    first_name = models.TextField(null=True)
    last_name = models.TextField(null=True)
