from types import SimpleNamespace

from modules.payroll.domain.payslip_pdf import build_payslip_pdf_bytes


def test_payslip_pdf_contains_locked_labels():
    slip = SimpleNamespace(
        document_number="PAYS-000013",
        gross_salary=100000,
        total_deductions=5000,
        net_salary=95000,
        payslip_json={
            "attendance": {
                "late_count": 0,
                "total_working_days": 22,
                "present": 22,
                "net_payable_days": 30,
                "lop_days": 0,
            },
            "earnings": [{"label": "Basic", "amount": 60000}],
            "deductions": [{"label": "Employee PF", "amount": 1800, "code": "pf_employee"}],
            "summary": {"gross": 100000, "total_deductions": 5000, "net_pay": 95000},
        },
    )
    pdf = build_payslip_pdf_bytes(
        slip=slip,
        month_label="December 2026",
        company={"name": "Vyuha.AI", "address": ["Pune"], "pan": "ABCDE1234F", "tan": "PNET12345A"},
        employee={
            "name": "Ada Lovelace",
            "code": "VPL5381",
            "designation": "Engineer",
            "department": "Tech",
            "employment_type": "permanent",
            "location": "Pune",
            "joining_date": "2024-01-01",
            "uan": "100000000000",
            "pan": "AAAAA0000A",
            "bank_account": "****1234",
            "bank_name": "HDFC",
            "ifsc": "HDFC0001",
        },
        fy_summary={
            "ytd_label": "FY 2026-27",
            "ytd": {"earnings": 100000, "deductions": 5000, "net": 95000, "tds": 0},
            "projection": {"earnings": 1200000, "deductions": 60000, "net": 1140000, "tds_year": 0},
        },
    )
    assert pdf.startswith(b"%PDF-1.4")
    text = pdf.decode("latin-1", "replace")
    for label in (
        "Payslip For the Month",
        "Employee Net Pay",
        "EARNINGS \\(A\\)",
        "DEDUCTIONS \\(B\\)",
        "NET PAYABLE SALARY",
        "Net Payable Days",
        "LOP Days",
        "VPL5381",
        "PAYS-000013",
    ):
        assert label in text
