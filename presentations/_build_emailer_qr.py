from pathlib import Path

import pymupdf
from PIL import Image, ImageDraw, ImageFilter, ImageFont

root = Path(r"c:\Users\Deevenshu\OneDrive - CACHE DIGITECH\Desktop\erp2")
src_pdf = Path(
    r"c:\Users\Deevenshu\.cursor\projects\c-Users-Deevenshu-OneDrive-CACHE-DIGITECH-Desktop-erp2\attachments\043f0b04-d535-47cc-b3ee-3a57e089e554\I_connect_plus_launch_emailer_1.pdf"
)
out_pdf = root / "presentations" / "I_connect_plus_launch_emailer_with_qr.pdf"
out_preview = root / "presentations" / "emailer_with_qr_preview.png"
ios_qr_path = root / "presentations" / "iconnect-plus-ios-appstore-qr.png"
android_qr_path = root / "presentations" / "iconnect-plus-ess-web-qr.png"
cache_logo_path = root / "presentations" / "assets" / "Red ACHE Logo with Tagline.png"
vyuha_logo_path = root / "presentations" / "assets" / "banner.png"
banner_path = root / "presentations" / "emailer_go_live_banner_with_qr.png"
header_patch_path = root / "presentations" / "emailer_header_patch.png"

IOS_URL = "https://apps.apple.com/in/app/iconnect/id6838875125"
ANDROID_URL = "https://ess.iconnectplus.in"

PAGE = pymupdf.Rect(0, 0, 791.25, 1118.25)
BANNER = pymupdf.Rect(20, 915, 771.25, 1110)
# Cover old Vyuha + "A CACHE DIGITECH COMPANY" strip at top-left
OLD_HEADER = pymupdf.Rect(18, 12, 340, 100)
# Soft cover near top-right decorative/image edge if needed for clean corners
TOP_RIGHT_CLEAR = pymupdf.Rect(560, 12, 775, 70)

scale = 3
W = int(BANNER.width * scale)
H = int(BANNER.height * scale)


def load_font(size: int, bold: bool = False) -> ImageFont.ImageFont:
    candidates = [
        r"C:\Windows\Fonts\segoeuib.ttf" if bold else r"C:\Windows\Fonts\segoeui.ttf",
        r"C:\Windows\Fonts\arialbd.ttf" if bold else r"C:\Windows\Fonts\arial.ttf",
        r"C:\Windows\Fonts\calibrib.ttf" if bold else r"C:\Windows\Fonts\calibri.ttf",
    ]
    for path in candidates:
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def fit_height(im: Image.Image, target_h: int) -> Image.Image:
    ratio = target_h / im.height
    return im.resize((max(1, int(im.width * ratio)), target_h), Image.Resampling.LANCZOS)


def prepare_cache_logo(path: Path, target_h: int) -> Image.Image:
    im = Image.open(path).convert("RGBA")
    pixels = im.load()
    w, h = im.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = pixels[x, y]
            if r < 40 and g < 40 and b < 40:
                pixels[x, y] = (0, 0, 0, 0)
            elif a < 20:
                pixels[x, y] = (0, 0, 0, 0)
    return fit_height(im, target_h)


def prepare_vyuha_logo(path: Path, target_h: int) -> Image.Image:
    logo = Image.open(path).convert("RGBA")
    pixels = logo.load()
    w, h = logo.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = pixels[x, y]
            # Knock out light studio background so logo sits cleanly on page
            if r > 230 and g > 230 and b > 230:
                pixels[x, y] = (0, 0, 0, 0)
            elif a < 20:
                pixels[x, y] = (0, 0, 0, 0)
    return fit_height(logo, target_h)


def sample_bg_color(page: pymupdf.Page, rect: pymupdf.Rect) -> tuple[float, float, float]:
    """Sample a nearby light background pixel for seamless covers."""
    pix = page.get_pixmap(matrix=pymupdf.Matrix(1, 1), clip=rect, alpha=False)
    # average a few pixels
    samples = pix.samples
    n = pix.width * pix.height
    if n <= 0:
        return (0.95, 0.98, 0.98)
    rs = gs = bs = 0
    for i in range(0, len(samples), 3):
        rs += samples[i]
        gs += samples[i + 1]
        bs += samples[i + 2]
    return (rs / n / 255.0, gs / n / 255.0, bs / n / 255.0)


# --- Bottom QR banner: QRs + labels only (no brand logos) ---
font_label = load_font(int(20 * scale), bold=True)

img = Image.new("RGB", (W, H), "#0e3d45")
draw = ImageDraw.Draw(img)
for y in range(H):
    t = y / max(H - 1, 1)
    r = int(14 + (22 - 14) * t)
    g = int(61 + (90 - 61) * t)
    b = int(69 + (100 - 69) * t)
    draw.line([(0, y), (W, y)], fill=(r, g, b))

glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
gdraw = ImageDraw.Draw(glow)
gdraw.ellipse(
    [int(W * 0.55), int(H * 0.15), int(W * 1.15), int(H * 1.4)],
    fill=(61, 184, 176, 55),
)
glow = glow.filter(ImageFilter.GaussianBlur(48))
img = Image.alpha_composite(img.convert("RGBA"), glow)

pad = int(16 * scale)
qr_box = min(int(155 * scale), H - pad * 2)


def make_qr_card(qr_path: Path) -> Image.Image:
    qr = Image.open(qr_path).convert("RGB")
    card = Image.new("RGBA", (qr_box, qr_box), (0, 0, 0, 0))
    cd = ImageDraw.Draw(card)
    cd.rounded_rectangle(
        [0, 0, qr_box - 1, qr_box - 1],
        radius=int(14 * scale),
        fill=(255, 255, 255, 250),
    )
    inset = int(8 * scale)
    size = qr_box - inset * 2
    card.paste(qr.resize((size, size), Image.Resampling.LANCZOS), (inset, inset))
    return card


ios_card = make_qr_card(ios_qr_path)
android_card = make_qr_card(android_qr_path)

ios_label = "iOS"
android_label = "Android"
probe = ImageDraw.Draw(Image.new("RGB", (1, 1)))
ios_bbox = probe.textbbox((0, 0), ios_label, font=font_label)
android_bbox = probe.textbbox((0, 0), android_label, font=font_label)
ios_tw = ios_bbox[2] - ios_bbox[0]
android_tw = android_bbox[2] - android_bbox[0]
label_gap = int(14 * scale)
pair_gap = int(120 * scale)

block_w = ios_tw + label_gap + qr_box + pair_gap + qr_box + label_gap + android_tw
block_x = (W - block_w) // 2
qr_y = (H - qr_box) // 2

ios_text_x = block_x
ios_qr_x = ios_text_x + ios_tw + label_gap
android_qr_x = ios_qr_x + qr_box + pair_gap
android_text_x = android_qr_x + qr_box + label_gap

img.alpha_composite(ios_card, (ios_qr_x, qr_y))
img.alpha_composite(android_card, (android_qr_x, qr_y))

draw = ImageDraw.Draw(img)
ios_text_y = qr_y + (qr_box - (ios_bbox[3] - ios_bbox[1])) // 2
android_text_y = qr_y + (qr_box - (android_bbox[3] - android_bbox[1])) // 2
draw.text((ios_text_x, ios_text_y), ios_label, font=font_label, fill="white")
draw.text((android_text_x, android_text_y), android_label, font=font_label, fill="white")

mid_x = ios_qr_x + qr_box + pair_gap // 2
draw.line(
    [(mid_x, qr_y + int(12 * scale)), (mid_x, qr_y + qr_box - int(12 * scale))],
    fill=(255, 255, 255),
    width=max(2, scale // 2),
)
draw.rounded_rectangle(
    [2, 2, W - 3, H - 3],
    radius=int(18 * scale),
    outline=(220, 235, 240),
    width=max(2, scale // 2),
)
img.convert("RGB").save(banner_path, "PNG")
print("banner saved", banner_path, "qr_px", qr_box)

# --- Compose PDF ---
doc = pymupdf.open(src_pdf)
page = doc[0]

# Seamlessly erase old top-left Vyuha + "A CACHE DIGITECH COMPANY" using nearby bg
hi_res = 2
top_clip = pymupdf.Rect(0, 0, PAGE.x1, 130)
pix = page.get_pixmap(matrix=pymupdf.Matrix(hi_res, hi_res), clip=top_clip, alpha=False)
top_im = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
# Sample clean band below the old logo and stretch over it
clean = top_im.crop((40, 205, 640, 255))
cover = clean.resize((620 - 24, 195 - 18))
top_im.paste(cover, (24, 18))
top_im.save(header_patch_path)
page.insert_image(top_clip, filename=str(header_patch_path), keep_proportion=False, overlay=True)

# Place page-top logos
cache_h = 62
vyuha_h = 52
cache_logo = prepare_cache_logo(cache_logo_path, int(cache_h * 3))
vyuha_logo = prepare_vyuha_logo(vyuha_logo_path, int(vyuha_h * 3))

cache_tmp = root / "presentations" / "_tmp_cache_logo.png"
vyuha_tmp = root / "presentations" / "_tmp_vyuha_logo.png"
cache_logo.save(cache_tmp)
vyuha_logo.save(vyuha_tmp)

cache_w = cache_logo.width * (cache_h / cache_logo.height)
cache_rect = pymupdf.Rect(28, 22, 28 + cache_w, 22 + cache_h)

vyuha_w = vyuha_logo.width * (vyuha_h / vyuha_logo.height)
vyuha_rect = pymupdf.Rect(PAGE.x1 - 28 - vyuha_w, 24, PAGE.x1 - 28, 24 + vyuha_h)

page.insert_image(cache_rect, filename=str(cache_tmp), keep_proportion=True, overlay=True)
page.insert_image(vyuha_rect, filename=str(vyuha_tmp), keep_proportion=True, overlay=True)

# Bottom QR strip
page.draw_rect(BANNER, color=None, fill=(0.95, 0.97, 0.98), overlay=True)
page.insert_image(BANNER, filename=str(banner_path), keep_proportion=False, overlay=True)

pdf_pad = 16
pdf_qr = min(155, BANNER.height - pdf_pad * 2)
pdf_qr_y0 = BANNER.y0 + (BANNER.height - pdf_qr) / 2
pdf_qr_y1 = pdf_qr_y0 + pdf_qr
ios_tw_pt = 34
android_tw_pt = 84
label_gap_pt = 14
pair_gap_pt = 120
block_w_pt = ios_tw_pt + label_gap_pt + pdf_qr + pair_gap_pt + pdf_qr + label_gap_pt + android_tw_pt
block_x_pt = BANNER.x0 + (BANNER.width - block_w_pt) / 2
ios_qr_x0 = block_x_pt + ios_tw_pt + label_gap_pt
android_qr_x0 = ios_qr_x0 + pdf_qr + pair_gap_pt

page.insert_link(
    {
        "kind": pymupdf.LINK_URI,
        "from": pymupdf.Rect(ios_qr_x0, pdf_qr_y0, ios_qr_x0 + pdf_qr, pdf_qr_y1),
        "uri": IOS_URL,
    }
)
page.insert_link(
    {
        "kind": pymupdf.LINK_URI,
        "from": pymupdf.Rect(android_qr_x0, pdf_qr_y0, android_qr_x0 + pdf_qr, pdf_qr_y1),
        "uri": ANDROID_URL,
    }
)

doc.save(out_pdf)
doc.close()
print("pdf saved", out_pdf)

doc2 = pymupdf.open(out_pdf)
doc2[0].get_pixmap(matrix=pymupdf.Matrix(1.35, 1.35)).save(out_preview)
doc2[0].get_pixmap(matrix=pymupdf.Matrix(1.6, 1.6), clip=pymupdf.Rect(0, 0, 791.25, 120)).save(
    root / "presentations" / "emailer_top_final_crop.png"
)
doc2[0].get_pixmap(matrix=pymupdf.Matrix(1.6, 1.6), clip=BANNER).save(
    root / "presentations" / "emailer_banner_final_crop.png"
)
doc2.close()
print("preview saved")
