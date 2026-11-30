"""Tokenize Cache Digitech HR Word letter pack into public/hr-letter-templates."""

from __future__ import annotations

import re
import zipfile
import xml.etree.ElementTree as ET
from io import BytesIO
from pathlib import Path

SRC = Path(r"c:\Users\anil2\Downloads\Letter Templates - HR\Letter Templates - HR")
OUT = Path(__file__).resolve().parents[1] / "public" / "hr-letter-templates"
OUT.mkdir(parents=True, exist_ok=True)

JOIN_RE = re.compile(
    r"</w:t></w:r><w:r\b[^>]*>(?:<w:rPr>[\s\S]*?</w:rPr>)?<w:t\b[^>]*>"
)
PROOF_RE = re.compile(r"<w:proofErr\b[^/]*/>")
BOOKMARK_RE = re.compile(r"<w:bookmark(?:Start|End)\b[^/]*/>")
W_T = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}t"


def coalesce(xml: str) -> str:
    out = PROOF_RE.sub("", xml)
    out = BOOKMARK_RE.sub("", out)
    for _ in range(80):
        nxt = JOIN_RE.sub("", out)
        if nxt == out:
            break
        out = nxt
    return out


def replace_once(xml: str, pairs: list[tuple[str, str]]) -> str:
    for old, new in pairs:
        count = xml.count(old)
        if count:
            xml = xml.replace(old, new)
            print(f"  OK x{count}: {old!r} -> {new!r}")
        else:
            print(f"  MISS: {old!r}")
    return xml


# Only document body — avoid rewriting headers/footers repeatedly.
MAP: dict[str, list[tuple[str, str]]] = {
    "Appoint. Letter.docx": [
        ("Doc Date", "[Doc Date]"),
        ("Emp ID: XXXX", "Emp ID: [Employee Code]"),
        ("Dear Employee Name,", "Dear [Employee Name],"),
        ("Appointed as “Designation”", "Appointed as “[Designation]”"),
        ("Your salary is Salary in Words", "Your salary is [Salary in Words]"),
    ],
    "Appraisal Letter Format.docx": [
        ("Date: Doc Date", "Date: [Doc Date]"),
        ("To,Employee NameEmployee CodeDesignation", "To,[Employee Name] [Employee Code] [Designation]"),
        ("Dear XXXXX", "Dear [Employee Name]"),
        ("appraisal period 2025 to 2026", "appraisal period [Appraisal Period]"),
        ("effective August’26", "effective [Effective Date]"),
        ("revised annual CTC will be XXXXXX", "revised annual CTC will be [Revised CTC]"),
        ("an increment of XX ", "an increment of [Increment Percent] "),
        ("an increment of XX", "an increment of [Increment Percent]"),
    ],
    "Designation Change Format 1.docx": [
        ("Date: Doc Date", "Date: [Doc Date]"),
        ("Name – Employee Name -  Employee Code", "Name – [Employee Name]  Employee Code - [Employee Code]"),
        ("re-designated as “New Designation”", "re-designated as “[New Designation]”"),
    ],
    "Increment Letter.docx": [
        (">Employee Name<", ">[Employee Name]<"),
        (">Designation<", ">[Designation]<"),
        (">Employee Code<", ">[Employee Code]<"),
        ("Dear Employee Name,", "Dear [Employee Name],"),
        ("an increment of Rs. XXXXX P.A", "an increment of [Increment Amount] P.A"),
        ("restructured salary shall be Rs. XX L.P.A", "restructured salary shall be [Revised CTC]"),
        ("effective from June’24", "effective from [Effective Date]"),
    ],
    "Internship Comp Letter.docx": [
        ("Date: Doc date", "Date: [Doc Date]"),
        ("Dear Employee Name,", "Dear [Employee Name],"),
        # "To," and name are separate paragraphs in the Word file
        (">Employee Name<", ">[Employee Name]<"),
        ("as an Designation.", "as an [Designation]."),
        ("Position: XXXX", "Position: [Internship Position]"),
        ("Duration:  Joining date to LWD", "Duration:  [Internship Duration]"),
        ("Location: Sultanpur", "Location: [Location]"),
    ],
    "Internship Offer Letter.docx": [
        ("Date: Doc date", "Date: [Doc Date]"),
        ("Name XXXX", "Name [Employee Name]"),
        ("Dear Employee Name", "Dear [Employee Name]"),
        ("Offer of Employment - Designation", "Offer of Employment - [Designation]"),
        ("Joining Date: XXXX", "Joining Date: [Joining Date]"),
        ("Stipend: Rs.XXXXX", "Stipend: [Stipend]"),
    ],
    "Letter of Intent.docx": [
        ("Dear Employee name,", "Dear [Employee Name],"),
        ("position of “Designation”", "position of “[Designation]”"),
        ("interview on Interview Date", "interview on [Interview Date]"),
        ("offered to you CTC XXXXX", "offered to you [CTC]"),
        ("report to the HR Team on Joining Date.", "report to the HR Team on [Joining Date]."),
        ("Applicant’s Name", "Applicant's Name"),
        (">Employee Name<", ">[Employee Name]<"),
        ("Employee NameThis is a computer-generated", "[Employee Name]This is a computer-generated"),
        ("Shweta Gaba", "[HR Signatory]"),
        ("Head –Human Resource", "[HR Title]"),
        ("Head – Human Resource", "[HR Title]"),
        ("Compensation Sheet for Anup Kumar Mohanta", "Compensation Sheet for [Employee Name]"),
        ("Basic SalaryXXXXXXXX", "Basic Salary[CTC]"),
    ],
    "Relieving letter (2).docx": [
        ("Date: Doc Date", "Date: [Doc Date]"),
        ("Ms. Sheela Singh", "[Employee Name]"),
        ("worked as a “Designation”", "worked as a “[Designation]”"),
        (
            "period of Joining date to Last working Date",
            "period of [Joining Date] to [Last Working Date]",
        ),
    ],
    "Relieving letter Digitech.docx": [
        ("Emp Id-XXXXX", "Emp Id-[Employee Code]"),
        ("Date : Doc Date", "Date : [Doc Date]"),
        ("that Employee Name worked", "that [Employee Name] worked"),
        ("worked as an “Designation”", "worked as an “[Designation]”"),
        (
            "period of Joining date to Last working date",
            "period of [Joining Date] to [Last Working Date]",
        ),
    ],
}

OUT_NAME = {
    "Appoint. Letter.docx": "appointment.docx",
    "Appraisal Letter Format.docx": "appraisal.docx",
    "Designation Change Format 1.docx": "designation_change.docx",
    "Increment Letter.docx": "increment.docx",
    "Internship Comp Letter.docx": "internship_completion.docx",
    "Internship Offer Letter.docx": "internship_offer.docx",
    "Letter of Intent.docx": "letter_of_intent.docx",
    "Relieving letter (2).docx": "relieving.docx",
    "Relieving letter Digitech.docx": "relieving_digitech.docx",
}


def process_one(src_name: str, pairs: list[tuple[str, str]]) -> None:
    src = SRC / src_name
    out_name = OUT_NAME[src_name]
    print("=" * 60)
    print(f"{src_name} -> {out_name}")
    data = src.read_bytes()
    zin = zipfile.ZipFile(BytesIO(data))
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zout:
        for info in zin.infolist():
            raw = zin.read(info.filename)
            if info.filename == "word/document.xml":
                xml = coalesce(raw.decode("utf-8"))
                xml = replace_once(xml, pairs)
                raw = xml.encode("utf-8")
            zout.writestr(info, raw)
    zin.close()
    out_path = OUT / out_name
    out_path.write_bytes(buf.getvalue())
    print(f"Wrote {out_path} ({out_path.stat().st_size} bytes)")


def plain_text(path: Path) -> str:
    with zipfile.ZipFile(path) as z:
        xml = coalesce(z.read("word/document.xml").decode("utf-8"))
    root = ET.fromstring(xml)
    return "".join(t.text or "" for t in root.iter(W_T))


def verify() -> None:
    print("\n=== VERIFY TOKENS ===")
    wanted = {
        "appointment.docx": {"[Doc Date]", "[Employee Code]", "[Employee Name]", "[Designation]", "[Salary in Words]"},
        "appraisal.docx": {"[Doc Date]", "[Employee Name]", "[Employee Code]", "[Designation]", "[Appraisal Period]", "[Effective Date]", "[Revised CTC]", "[Increment Percent]"},
        "designation_change.docx": {"[Doc Date]", "[Employee Name]", "[Employee Code]", "[New Designation]"},
        "increment.docx": {"[Employee Name]", "[Designation]", "[Employee Code]", "[Increment Amount]", "[Revised CTC]", "[Effective Date]"},
        "internship_completion.docx": {"[Doc Date]", "[Employee Name]", "[Designation]", "[Internship Position]", "[Internship Duration]", "[Location]"},
        "internship_offer.docx": {"[Doc Date]", "[Employee Name]", "[Designation]", "[Joining Date]", "[Stipend]"},
        "letter_of_intent.docx": {"[Employee Name]", "[Designation]", "[Interview Date]", "[CTC]", "[Joining Date]"},
        "relieving.docx": {"[Doc Date]", "[Employee Name]", "[Designation]", "[Joining Date]", "[Last Working Date]"},
        "relieving_digitech.docx": {"[Employee Code]", "[Doc Date]", "[Employee Name]", "[Designation]", "[Joining Date]", "[Last Working Date]"},
    }
    ok_all = True
    for name, need in wanted.items():
        text = plain_text(OUT / name)
        found = set(re.findall(r"\[[A-Za-z][^\]]*\]", text))
        # Ignore legal bracket phrases that start with lowercase / digits by filtering known HR tokens only
        hr = {t for t in found if t in need or t.startswith("[Employee") or t.startswith("[Doc") or t.startswith("[Design") or t.startswith("[Join") or t.startswith("[Last") or t.startswith("[Interview") or t.startswith("[CTC") or t.startswith("[Stipend") or t.startswith("[Increment") or t.startswith("[Revised") or t.startswith("[Effective") or t.startswith("[Appraisal") or t.startswith("[Internship") or t.startswith("[Location") or t.startswith("[New") or t.startswith("[Salary")}
        missing = need - hr
        doubles = [t for t in re.findall(r"\[\[[^\]]+\]\]", text)]
        status = "OK" if not missing and not doubles else "FIX"
        if status != "OK":
            ok_all = False
        print(f"{status} {name}: found={sorted(hr)}")
        if missing:
            print(f"   missing={sorted(missing)}")
        if doubles:
            print(f"   doubles={doubles}")
        print(f"   sample={text[:180]!r}")
    print("ALL OK" if ok_all else "NEEDS FIX")


def main() -> None:
    for src_name, pairs in MAP.items():
        process_one(src_name, pairs)
    verify()


if __name__ == "__main__":
    main()
