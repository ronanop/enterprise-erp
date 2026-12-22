"""Server-side payslip PDF for queued email (same locked field set as View)."""

from __future__ import annotations

from decimal import Decimal
from typing import Any


def _d(value: Any) -> Decimal:
    try:
        return Decimal(str(value if value is not None else 0))
    except Exception:
        return Decimal("0")


def _inr_group(n: Decimal) -> str:
    sign = "-" if n < 0 else ""
    q = abs(n).quantize(Decimal("0.01"))
    whole, frac = f"{q:.2f}".split(".")
    if len(whole) <= 3:
        grouped = whole
    else:
        head, tail = whole[:-3], whole[-3:]
        parts: list[str] = []
        while len(head) > 2:
            parts.append(head[-2:])
            head = head[:-2]
        if head:
            parts.append(head)
        grouped = ",".join(reversed(parts)) + "," + tail
    return f"{sign}Rs {grouped}.{frac}"


def _esc(text: str) -> str:
    return (
        (text or "")
        .replace("\\", "\\\\")
        .replace("(", "\\(")
        .replace(")", "\\)")
        .encode("latin-1", "replace")
        .decode("latin-1")
    )


def _dash(value: Any) -> str:
    text = str(value or "").strip()
    return text if text else "-"


def _day(value: Any) -> str:
    n = float(_d(value))
    if n == int(n):
        return str(int(n))
    return f"{n:.1f}"


class _Pdf:
    def __init__(self) -> None:
        self.pages: list[list[str]] = [[]]
        self.y = 800.0

    def _page(self) -> list[str]:
        return self.pages[-1]

    def ensure(self, need: float = 16) -> None:
        if self.y < 48 + need:
            self.pages.append([])
            self.y = 800.0

    def text(self, x: float, y: float, value: str, size: float = 9, bold: bool = False) -> None:
        font = "F2" if bold else "F1"
        self._page().append(
            f"BT /{font} {size:.1f} Tf {x:.1f} {y:.1f} Td ({_esc(value)}) Tj ET"
        )

    def line(self, x1: float, y1: float, x2: float, y2: float) -> None:
        self._page().append(f"0.75 w {x1:.1f} {y1:.1f} m {x2:.1f} {y2:.1f} l S")

    def build(self) -> bytes:
        objects: list[bytes] = []

        def add(obj: bytes) -> int:
            objects.append(obj)
            return len(objects)

        font1 = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
        font2 = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>")
        page_ids: list[int] = []
        content_ids: list[int] = []
        for ops in self.pages:
            stream = "\n".join(ops).encode("latin-1", "replace")
            content_ids.append(
                add(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")
            )
            page_ids.append(0)
        pages_id = len(objects) + len(self.pages) + 1
        for i, content_id in enumerate(content_ids):
            page_ids[i] = add(
                (
                    f"<< /Type /Page /Parent {pages_id} 0 R /MediaBox [0 0 595 842] "
                    f"/Resources << /Font << /F1 {font1} 0 R /F2 {font2} 0 R >> >> "
                    f"/Contents {content_id} 0 R >>"
                ).encode("ascii")
            )
        kids = " ".join(f"{pid} 0 R" for pid in page_ids)
        add(f"<< /Type /Pages /Kids [{kids}] /Count {len(page_ids)} >>".encode("ascii"))
        catalog = add(f"<< /Type /Catalog /Pages {pages_id} 0 R >>".encode("ascii"))

        out = bytearray(b"%PDF-1.4\n")
        offsets = [0]
        for i, obj in enumerate(objects, start=1):
            offsets.append(len(out))
            out.extend(f"{i} 0 obj\n".encode("ascii"))
            out.extend(obj)
            out.extend(b"\nendobj\n")
        xref = len(out)
        out.extend(f"xref\n0 {len(objects) + 1}\n".encode("ascii"))
        out.extend(b"0000000000 65535 f \n")
        for off in offsets[1:]:
            out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
        out.extend(
            f"trailer << /Size {len(objects) + 1} /Root {catalog} 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode(
                "ascii"
            )
        )
        return bytes(out)


def build_payslip_pdf_bytes(
    *,
    slip: Any,
    month_label: str,
    company: dict[str, Any],
    employee: dict[str, Any],
    fy_summary: dict[str, Any] | None = None,
) -> bytes:
    meta = slip.payslip_json if isinstance(getattr(slip, "payslip_json", None), dict) else {}
    att = meta.get("attendance") if isinstance(meta.get("attendance"), dict) else {}
    summary = meta.get("summary") if isinstance(meta.get("summary"), dict) else {}
    earnings = list(meta.get("earnings") or [])
    deductions = [
        row
        for row in (meta.get("deductions") or [])
        if isinstance(row, dict) and row.get("code") != "pf_total"
    ]
    gross = _d(getattr(slip, "gross_salary", None) or summary.get("gross"))
    deductions_total = _d(getattr(slip, "total_deductions", None) or summary.get("total_deductions"))
    net = _d(getattr(slip, "net_salary", None) or summary.get("net_pay"))
    employer = _d(summary.get("employer_contribution"))
    fy = fy_summary or {}
    ytd = fy.get("ytd") if isinstance(fy.get("ytd"), dict) else {}
    proj = fy.get("projection") if isinstance(fy.get("projection"), dict) else {}

    pdf = _Pdf()
    y = 800.0
    pdf.text(40, y, _dash(company.get("name")), 13, True)
    y -= 14
    for line in company.get("address") or []:
        pdf.text(40, y, str(line), 8)
        y -= 11
    pdf.text(40, y, f"PAN {_dash(company.get('pan'))}   TAN {_dash(company.get('tan'))}", 8)
    pdf.text(400, 800, "Payslip For the Month", 8)
    pdf.text(400, 786, _dash(month_label), 12, True)
    pdf.text(400, 772, _dash(getattr(slip, "document_number", "")), 8)
    y = min(y, 760) - 10
    pdf.line(40, y, 555, y)
    y -= 18

    pdf.text(40, y, "Employee Summary", 8, True)
    pdf.text(400, y, "Employee Net Pay", 8, True)
    y -= 14
    pdf.text(400, y, _inr_group(net), 12, True)
    rows = [
        ("Payslip No.", _dash(getattr(slip, "document_number", ""))),
        ("Employee Name", _dash(employee.get("name"))),
        ("Employee Code", _dash(employee.get("code"))),
        ("Designation", _dash(employee.get("designation"))),
        ("Department", _dash(employee.get("department"))),
        ("Employment Type", _dash(employee.get("employment_type"))),
        ("Location", _dash(employee.get("location"))),
        ("Date Of Joining", _dash(employee.get("joining_date"))),
        ("UAN", _dash(employee.get("uan"))),
        ("PAN", _dash(employee.get("pan"))),
        ("Bank Account Number", _dash(employee.get("bank_account"))),
        ("Bank Name", _dash(employee.get("bank_name"))),
        ("IFSC", _dash(employee.get("ifsc"))),
        ("Late Count", _day(att.get("late_count"))),
        ("Total Working Days", _day(att.get("total_working_days") or att.get("scheduled_working"))),
        ("Present", _day(att.get("present"))),
        ("Net Payable Days", _day(att.get("net_payable_days") or att.get("payable_days") or att.get("paid_days"))),
        ("LOP Days", _day(att.get("lop_days"))),
    ]
    start_y = y
    for label, value in rows:
        pdf.ensure(14)
        pdf.text(40, y, label, 8)
        pdf.text(170, y, value, 8, True)
        y -= 12
    y = min(y, start_y - 40) - 8
    pdf.line(40, y, 555, y)
    y -= 16

    pdf.ensure(40)
    pdf.text(40, y, "EARNINGS (A)", 8, True)
    pdf.text(280, y, "MONTHLY", 8, True)
    pdf.text(360, y, "DEDUCTIONS (B)", 8, True)
    pdf.text(510, y, "MONTHLY", 8, True)
    y -= 13
    max_rows = max(len(earnings), len(deductions), 1)
    for i in range(max_rows):
        pdf.ensure(14)
        if i < len(earnings) and isinstance(earnings[i], dict):
            pdf.text(40, y, _dash(earnings[i].get("label")), 8)
            pdf.text(230, y, _inr_group(_d(earnings[i].get("amount"))), 8)
        if i < len(deductions) and isinstance(deductions[i], dict):
            pdf.text(360, y, _dash(deductions[i].get("label")), 8)
            pdf.text(500, y, _inr_group(_d(deductions[i].get("amount"))), 8)
        y -= 12
    pdf.ensure(16)
    pdf.text(40, y, "Total Earnings (A)", 8, True)
    pdf.text(230, y, _inr_group(gross), 8, True)
    pdf.text(360, y, "Total Deductions (B)", 8, True)
    pdf.text(500, y, _inr_group(deductions_total), 8, True)
    y -= 18
    pdf.line(40, y, 555, y)
    y -= 16
    pdf.ensure(40)
    pdf.text(40, y, "NET PAYABLE SALARY", 9, True)
    pdf.text(400, y, _inr_group(net), 11, True)
    y -= 12
    pdf.text(40, y, "Gross Earnings - Total Deductions", 8)
    y -= 16
    pdf.text(40, y, "Employer Contribution", 8, True)
    pdf.text(230, y, _inr_group(employer), 8, True)
    y -= 18

    pdf.ensure(70)
    pdf.text(40, y, f"Year To Date {('(' + str(fy.get('ytd_label') or fy.get('year_label') or '') + ')') if (fy.get('ytd_label') or fy.get('year_label')) else ''}".strip(), 8, True)
    y -= 13
    for label, key in (
        ("Total Earnings", "earnings"),
        ("Total Deductions", "deductions"),
        ("Net Salary Paid", "net"),
        ("Tax Deduction", "tds"),
        ("PF (Employee)", "pf_employee"),
        ("Professional Tax", "professional_tax"),
    ):
        pdf.text(40, y, label, 8)
        pdf.text(170, y, _inr_group(_d(ytd.get(key))) if ytd.get(key) is not None else "-", 8)
        y -= 12
    y -= 6
    pdf.ensure(60)
    pdf.text(40, y, f"Annual Projection {('(' + str(fy.get('projection_label') or fy.get('year_label') or '') + ')') if (fy.get('projection_label') or fy.get('year_label')) else ''}".strip(), 8, True)
    y -= 13
    for label, key in (
        ("Projected Earnings", "earnings"),
        ("Projected Deductions", "deductions"),
        ("Projected Net Salary", "net"),
        ("Projected TDS", "tds_year"),
    ):
        pdf.text(40, y, label, 8)
        pdf.text(170, y, _inr_group(_d(proj.get(key))) if proj.get(key) is not None else "-", 8)
        y -= 12
    y -= 10
    pdf.ensure(40)
    for note in (
        "This is a system generated payslip and does not require a signature.",
        "Salary is processed based on attendance and company policies.",
        "Tax calculations are based on current declarations and may change subject to actual investments.",
        "For any discrepancies, contact HR within 7 days.",
    ):
        pdf.ensure(12)
        pdf.text(40, y, note, 7)
        y -= 10
    pdf.y = y
    return pdf.build()
