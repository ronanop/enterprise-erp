"""Build a tight 3-slide iConnect Plus launch PowerPoint."""

from __future__ import annotations

from pathlib import Path

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Inches, Pt

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(__file__).resolve().parent / "iConnect-Plus-Launch-Day.pptx"
LOGO = ROOT / "apps" / "web" / "public" / "brand" / "iconnect-plus-logo.png"

PRIMARY = RGBColor(0x1F, 0x5A, 0x66)
ACCENT = RGBColor(0x2A, 0x9B, 0x9B)
DARK = RGBColor(0x14, 0x20, 0x2C)
FG = RGBColor(0x14, 0x20, 0x2C)
MUTED = RGBColor(0x5B, 0x65, 0x70)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)
LIGHT = RGBColor(0xF4, 0xF7, 0xF9)
CARD = RGBColor(0xFF, 0xFF, 0xFF)
BORDER = RGBColor(0xD5, 0xDE, 0xE5)
SOFT_DARK = RGBColor(0x1F, 0x3A, 0x48)
ACCENT_BLOCK = RGBColor(0x17, 0x34, 0x3F)

W = Inches(13.333)
H = Inches(7.5)


def set_run(run, *, size=18, bold=False, color=FG):
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = color
    run.font.name = "Calibri"


def add_text(slide, left, top, width, height, text, *, size=18, bold=False, color=FG, align=PP_ALIGN.LEFT):
    box = slide.shapes.add_textbox(left, top, width, height)
    tf = box.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    p.alignment = align
    run = p.add_run()
    run.text = text
    set_run(run, size=size, bold=bold, color=color)
    return box


def fill(shape, color: RGBColor):
    shape.fill.solid()
    shape.fill.fore_color.rgb = color
    shape.line.fill.background()


def round_rect(slide, left, top, width, height, color, *, line=None, adj=0.1):
    shape = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, left, top, width, height)
    fill(shape, color)
    if line is None:
        shape.line.fill.background()
    else:
        shape.line.color.rgb = line
        shape.line.width = Pt(1)
    try:
        shape.adjustments[0] = adj
    except Exception:
        pass
    return shape


def send_back(slide, shape):
    spTree = slide.shapes._spTree
    sp = shape._element
    spTree.remove(sp)
    spTree.insert(2, sp)


def paint_light(slide):
    bg = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, 0, 0, W, H)
    fill(bg, LIGHT)
    send_back(slide, bg)


def paint_dark(slide):
    bg = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, 0, 0, W, H)
    fill(bg, DARK)
    accent = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(10.1), 0, Inches(3.233), H)
    fill(accent, ACCENT_BLOCK)
    send_back(slide, accent)
    send_back(slide, bg)


def logo(slide, left, top, size=0.38):
    if LOGO.exists():
        slide.shapes.add_picture(str(LOGO), left, top, Inches(size), Inches(size))


def brand(slide, *, dark=False):
    logo(slide, Inches(0.55), Inches(0.34), 0.38)
    add_text(
        slide,
        Inches(1.05),
        Inches(0.38),
        Inches(4),
        Inches(0.32),
        "iConnect Plus",
        size=14,
        bold=True,
        color=WHITE if dark else PRIMARY,
    )


def build():
    prs = Presentation()
    prs.slide_width = W
    prs.slide_height = H
    blank = prs.slide_layouts[6]

    # ---------- 1. Title ----------
    s = prs.slides.add_slide(blank)
    paint_dark(s)
    brand(s, dark=True)
    add_text(s, Inches(8.8), Inches(0.4), Inches(4), Inches(0.3), "Cache Digitech · Launch Day", size=12, color=RGBColor(0x9A, 0xA8, 0xB2), align=PP_ALIGN.RIGHT)
    add_text(s, Inches(0.55), Inches(2.05), Inches(9), Inches(0.3), "PLATFORM LAUNCH", size=12, bold=True, color=ACCENT)
    add_text(s, Inches(0.55), Inches(2.45), Inches(10), Inches(2.2), "One platform.\nFive modules.\nLive today.", size=48, bold=True, color=WHITE)
    add_text(
        s,
        Inches(0.55),
        Inches(4.85),
        Inches(9),
        Inches(0.55),
        "CRM, SCM, Asset, HRMS, and Employee App — connected operations for Cache Digitech.",
        size=16,
        color=RGBColor(0xC5, 0xD0, 0xD6),
    )
    for i, label in enumerate(["Enterprise ERP", "Secure & role-based", "Built to scale"]):
        x = Inches(0.55 + i * 2.35)
        round_rect(s, x, Inches(5.7), Inches(2.2), Inches(0.42), SOFT_DARK, adj=0.5)
        add_text(s, x, Inches(5.76), Inches(2.2), Inches(0.3), label, size=12, bold=True, color=WHITE, align=PP_ALIGN.CENTER)
    add_text(s, Inches(0.55), Inches(6.95), Inches(6), Inches(0.28), "Confidential · Internal launch", size=11, color=RGBColor(0x8A, 0x98, 0xA2))
    add_text(s, Inches(9.5), Inches(6.95), Inches(3.3), Inches(0.28), "01 Dec 2026", size=11, color=RGBColor(0x8A, 0x98, 0xA2), align=PP_ALIGN.RIGHT)

    # ---------- 2. Modules ----------
    s = prs.slides.add_slide(blank)
    paint_light(s)
    brand(s)
    add_text(s, Inches(10.4), Inches(0.4), Inches(2.4), Inches(0.3), "What’s live", size=12, color=MUTED, align=PP_ALIGN.RIGHT)
    add_text(s, Inches(0.55), Inches(1.05), Inches(10), Inches(0.55), "Launch modules", size=34, bold=True, color=DARK)
    add_text(
        s,
        Inches(0.55),
        Inches(1.65),
        Inches(11),
        Inches(0.4),
        "Everything teams need today — sales to supply, people to assets — in one place.",
        size=15,
        color=MUTED,
    )

    modules = [
        ("01", "CRM", "Leads, opportunities, quotes, and clean commercial handoff."),
        ("02", "SCM", "OVF queue, purchase orders, receipts, and delivery tracking."),
        ("03", "Asset", "Register, assign, transfer, maintain, and retire company assets."),
        ("04", "HRMS", "Employment, leave, attendance, and separation — people as system of record."),
        ("05", "Employee App", "Self-service leave, attendance, and workplace actions for every employee."),
    ]
    card_w = Inches(2.35)
    gap = Inches(0.16)
    start_x = Inches(0.55)
    top = Inches(2.35)
    for i, (idx, title, desc) in enumerate(modules):
        x = start_x + i * (card_w + gap)
        round_rect(s, x, top, card_w, Inches(3.85), CARD, line=BORDER, adj=0.08)
        bar = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, x, top, Inches(0.08), Inches(3.85))
        fill(bar, ACCENT)
        add_text(s, x + Inches(0.22), top + Inches(0.35), card_w - Inches(0.35), Inches(0.28), idx, size=11, bold=True, color=ACCENT)
        add_text(s, x + Inches(0.22), top + Inches(0.75), card_w - Inches(0.35), Inches(0.9), title, size=22, bold=True, color=DARK)
        add_text(s, x + Inches(0.22), top + Inches(1.9), card_w - Inches(0.35), Inches(1.6), desc, size=13, color=MUTED)

    add_text(s, Inches(0.55), Inches(6.95), Inches(6), Inches(0.28), "Launch wave 1", size=11, color=MUTED)
    add_text(s, Inches(9.5), Inches(6.95), Inches(3.3), Inches(0.28), "iConnect Plus", size=11, color=MUTED, align=PP_ALIGN.RIGHT)

    # ---------- 3. Close ----------
    s = prs.slides.add_slide(blank)
    paint_dark(s)
    brand(s, dark=True)
    add_text(s, Inches(10.6), Inches(0.4), Inches(2.2), Inches(0.3), "Go live", size=12, color=RGBColor(0x9A, 0xA8, 0xB2), align=PP_ALIGN.RIGHT)
    add_text(s, Inches(0.55), Inches(1.9), Inches(10), Inches(0.3), "THE SHIFT STARTS NOW", size=12, bold=True, color=ACCENT)
    add_text(s, Inches(0.55), Inches(2.35), Inches(11), Inches(1.6), "Stop chasing work.\nStart running it.", size=44, bold=True, color=WHITE)
    add_text(
        s,
        Inches(0.55),
        Inches(4.2),
        Inches(10),
        Inches(0.55),
        "One login. One source of truth. Five modules ready for your team today.",
        size=18,
        color=RGBColor(0xC5, 0xD0, 0xD6),
    )
    cta = round_rect(s, Inches(0.55), Inches(5.05), Inches(2.35), Inches(0.5), ACCENT, adj=0.5)
    add_text(s, Inches(0.55), Inches(5.14), Inches(2.35), Inches(0.32), "LET’S GO LIVE  →", size=13, bold=True, color=DARK, align=PP_ALIGN.CENTER)
    for i, label in enumerate(["CRM", "SCM", "Asset", "HRMS", "Employee App"]):
        x = Inches(0.55 + i * 2.15)
        round_rect(s, x, Inches(5.85), Inches(2.0), Inches(0.4), SOFT_DARK, adj=0.5)
        add_text(s, x, Inches(5.9), Inches(2.0), Inches(0.3), label, size=12, bold=True, color=WHITE, align=PP_ALIGN.CENTER)
    add_text(s, Inches(0.55), Inches(6.95), Inches(6), Inches(0.28), "Cache Digitech · iConnect Plus", size=11, color=RGBColor(0x8A, 0x98, 0xA2))
    add_text(s, Inches(9.0), Inches(6.95), Inches(3.8), Inches(0.28), "Questions welcome", size=11, color=RGBColor(0x8A, 0x98, 0xA2), align=PP_ALIGN.RIGHT)

    prs.save(OUT)
    print(f"Wrote {OUT} ({len(prs.slides)} slides)")


if __name__ == "__main__":
    build()
