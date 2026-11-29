from django.contrib import admin

from .models import GRN, GRNItem, Supplier, SupplierPayment

admin.site.register(Supplier)
admin.site.register(GRN)
admin.site.register(GRNItem)
admin.site.register(SupplierPayment)
