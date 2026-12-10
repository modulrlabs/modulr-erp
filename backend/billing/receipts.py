from __future__ import annotations

from django.utils import timezone

from .models import SubscriptionInvoice
from .providers import get_bank_transfer_details


def _escape_pdf_text(text: str) -> str:
    # Keep ASCII safe for built-in PDF Helvetica Type1 font & escape special PDF chars
    ascii_text = text.encode('ascii', 'replace').decode('ascii')
    return ascii_text.replace('\\', '\\\\').replace('(', '\\(').replace(')', '\\)')


def generate_subscription_invoice_pdf(invoice: SubscriptionInvoice) -> bytes:
    """
    Builds a crisp single-page A4 PDF receipt for an approved SubscriptionInvoice
    using standard PDF-1.4 objects (zero third-party native dependencies).
    """
    bank = get_bank_transfer_details()
    issued_local = timezone.localtime(invoice.issued_at).strftime('%Y-%m-%d %H:%M')
    start_str = timezone.localtime(invoice.period_start).strftime('%Y-%m-%d')
    end_str = timezone.localtime(invoice.period_end).strftime('%Y-%m-%d')
    period_label = 'Annual (12 Months)' if invoice.billing_period == 'ANNUAL' else 'Monthly (1 Month)'

    lines: list[tuple[int, int, str, int, int]] = [
        # (x, y, text, font_size, is_bold)
        (50, 780, 'MODULRLABS (PVT) LTD', 18, 1),
        (50, 762, 'Businezz ERP + POS Cloud Platform — Subscription Receipt', 10, 0),
        (50, 738, '------------------------------------------------------------------------------------', 10, 0),
        (50, 718, f"Receipt / Invoice #: {invoice.invoice_number}", 12, 1),
        (360, 718, f"Issued: {issued_local}", 10, 0),
        (50, 700, f"Tracking Reference: {invoice.reference_code or '-'}", 10, 0),
        (360, 700, f"Method: {invoice.payment_method}", 10, 0),
        (50, 672, 'BILLED TO:', 10, 1),
        (50, 656, f"Shop Name: {invoice.shop_name}", 11, 0),
        (50, 640, f"Phone: {invoice.shop_phone or '-'}", 10, 0),
        (50, 624, f"Address: {invoice.shop_address or 'Sri Lanka'}", 10, 0),
        (50, 594, '------------------------------------------------------------------------------------', 10, 0),
        (50, 574, 'PLAN & COVERAGE DETAILS', 10, 1),
        (50, 554, f"Plan: {invoice.plan_name} ({invoice.plan_code})", 11, 0),
        (50, 536, f"Billing Period: {period_label}", 10, 0),
        (50, 518, f"Coverage Dates: {start_str} to {end_str}", 10, 0),
    ]

    y = 490
    lines.append((50, y, '------------------------------------------------------------------------------------', 10, 0))
    y -= 22
    lines.append((50, y, "Subtotal:", 11, 0))
    lines.append((420, y, f"Rs. {invoice.subtotal_lkr:,.2f}", 11, 0))
    y -= 18

    if invoice.discount_lkr > 0:
        coupon_tag = f" ({invoice.coupon_code})" if invoice.coupon_code else ''
        lines.append((50, y, f"Promo Discount{coupon_tag}:", 11, 0))
        lines.append((420, y, f"- Rs. {invoice.discount_lkr:,.2f}", 11, 0))
        y -= 20

    lines.append((50, y, '------------------------------------------------------------------------------------', 10, 0))
    y -= 24
    lines.append((50, y, 'TOTAL PAID (LKR):', 13, 1))
    lines.append((410, y, f"Rs. {invoice.total_lkr:,.2f}", 13, 1))
    y -= 28
    lines.append((50, y, 'STATUS: PAID & VERIFIED', 11, 1))

    y -= 44
    support_msg = f"Support WhatsApp: {bank['whatsapp_display']} | Thank you for partnering with Modulr ERP!"
    lines.append((50, y, support_msg, 9, 0))

    stream_cmds = ['BT']
    for x, y_pos, txt, size, bold in lines:
        font_name = '/F2' if bold else '/F1'
        stream_cmds.append(f"{font_name} {size} Tf")
        stream_cmds.append(f"1 0 0 1 {x} {y_pos} Tm ({_escape_pdf_text(txt)}) Tj")
    stream_cmds.append('ET')
    content_bytes = '\n'.join(stream_cmds).encode('ascii')

    page_obj = (
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] "
        b"/Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>\nendobj\n"
    )
    objects: list[bytes] = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        page_obj,
        f"4 0 obj\n<< /Length {len(content_bytes)} >>\nstream\n".encode('ascii')
        + content_bytes
        + b"\nendstream\nendobj\n",
        b"5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        b"6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n",
    ]

    output = bytearray(b"%PDF-1.4\n")
    offsets: list[int] = [0]
    for obj in objects:
        offsets.append(len(output))
        output.extend(obj)

    xref_pos = len(output)
    output.extend(f"xref\n0 {len(objects) + 1}\n".encode('ascii'))
    output.extend(b"0000000000 65535 f \n")
    for offset in offsets[1:]:
        output.extend(f"{offset:010d} 00000 n \n".encode('ascii'))

    output.extend(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            'ascii'
        )
    )
    return bytes(output)
