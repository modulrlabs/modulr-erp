from django.contrib import admin

from .models import (
    GRN,
    GRNItem,
    Supplier,
    SupplierLedgerEntry,
    SupplierPayment,
    SupplierPaymentAllocation,
    SupplierReturn,
    SupplierReturnItem,
)

admin.site.register(Supplier)
admin.site.register(GRN)
admin.site.register(GRNItem)
admin.site.register(SupplierPayment)
admin.site.register(SupplierPaymentAllocation)
admin.site.register(SupplierReturn)
admin.site.register(SupplierReturnItem)
admin.site.register(SupplierLedgerEntry)
