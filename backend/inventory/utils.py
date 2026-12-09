"""
Internal EAN-13 barcode generation and validation helpers for in-store products.

Prefix "20" is reserved under GS1 standards for restricted internal/in-store circulation.
"""


def calculate_ean13_check_digit(twelve_digits: str) -> str:
    """
    Computes the GS1 Modulo-10 EAN-13 check digit for a 12-digit numeric string.
    """
    if len(twelve_digits) != 12 or not twelve_digits.isdigit():
        raise ValueError("EAN-13 base payload must be exactly 12 digits.")

    weighted_sum = sum(
        int(digit) * (3 if idx % 2 else 1)
        for idx, digit in enumerate(twelve_digits)
    )
    return str((10 - (weighted_sum % 10)) % 10)


def is_valid_ean13(barcode: str) -> bool:
    """
    Validates that `barcode` is a 13-digit numeric string with a matching Modulo-10 check digit.
    """
    if not barcode or len(barcode) != 13 or not barcode.isdigit():
        return False
    return calculate_ean13_check_digit(barcode[:12]) == barcode[12]


def format_internal_ean13(shop_id: int, sequence: int) -> str:
    """
    Builds a 13-digit internal EAN-13 starting with GS1 in-store prefix '20'.
    Structure: '20' (2 digits) + shop_id mod 10000 (4 digits) + sequence mod 1000000 (6 digits) + check (1 digit).
    """
    shop_part = f"{int(shop_id) % 10000:04d}"
    seq_part = f"{int(sequence) % 1_000_000:06d}"
    base = f"20{shop_part}{seq_part}"
    return f"{base}{calculate_ean13_check_digit(base)}"
