"""Generate the visual files used by the Development showcase seed.

Writes PNG screenshots and diagrams, short WebM screen recordings and PPTX slide decks
to tools/showcase/assets. Text files (PDF reports, source code, ZIP archives) are
generated per student by ShowcaseSeed at seed time.

    python tools/showcase/generate_assets.py

Needs Pillow. The WebM recordings use Playwright's bundled ffmpeg
(%LOCALAPPDATA%/ms-playwright/ffmpeg-*/ffmpeg-win64.exe); they are skipped if it is missing.
"""
import glob
import os
import subprocess
import zipfile
from io import BytesIO

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "assets")
os.makedirs(OUT, exist_ok=True)

IVORY, SAGE, INK, MUTED, LINE = (250, 248, 241), (94, 124, 98), (33, 41, 36), (110, 118, 112), (221, 223, 214)
BLUE, AMBER, ROSE, TEAL = (66, 110, 170), (214, 152, 52), (190, 86, 86), (52, 140, 140)


def font(size, bold=False):
    for name in (["segoeuib.ttf", "arialbd.ttf"] if bold else ["segoeui.ttf", "arial.ttf"]):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()


def save(img, name):
    img.save(os.path.join(OUT, name), optimize=True)


def dashboard(name, title, accent, values, theme="light"):
    bg, card, ink = (IVORY, (255, 255, 255), INK) if theme == "light" else ((24, 28, 32), (36, 41, 46), (230, 232, 228))
    img = Image.new("RGB", (1280, 760), bg)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, 220, 760], fill=accent)
    d.text((24, 26), "OpsBoard", font=font(26, True), fill=(255, 255, 255))
    for i, item in enumerate(["Overview", "Orders", "Customers", "Inventory", "Reports", "Settings"]):
        d.text((28, 110 + i * 46), item, font=font(18, i == 0), fill=(255, 255, 255))
    d.text((250, 24), title, font=font(28, True), fill=ink)
    d.text((250, 62), "Last 30 days · data refreshed 09:42", font=font(15), fill=MUTED)
    labels = ["Revenue (JOD)", "Orders", "Avg. basket", "Return rate"]
    for i, (label, value) in enumerate(zip(labels, values[:4])):
        x = 250 + i * 252
        d.rounded_rectangle([x, 100, x + 232, 200], 14, fill=card, outline=LINE)
        d.text((x + 18, 116), label, font=font(15), fill=MUTED)
        d.text((x + 18, 142), value, font=font(30, True), fill=ink)
    d.rounded_rectangle([250, 222, 870, 520], 14, fill=card, outline=LINE)
    d.text((270, 238), "Weekly orders", font=font(18, True), fill=ink)
    bars = values[4]
    for i, height in enumerate(bars):
        x = 290 + i * 64
        d.rectangle([x, 500 - height, x + 38, 500], fill=accent)
        d.text((x + 6, 504), f"W{i + 1}", font=font(12), fill=MUTED)
    d.rounded_rectangle([890, 222, 1258, 520], 14, fill=card, outline=LINE)
    d.text((910, 238), "Top categories", font=font(18, True), fill=ink)
    for i, (cat, pct) in enumerate([("Electronics", 38), ("Books", 24), ("Home", 21), ("Outdoor", 17)]):
        y = 284 + i * 56
        d.text((910, y), cat, font=font(15), fill=ink)
        d.rectangle([910, y + 24, 910 + pct * 8, y + 36], fill=[accent, AMBER, TEAL, ROSE][i])
        d.text((1230 - 30, y), f"{pct}%", font=font(15), fill=MUTED)
    d.rounded_rectangle([250, 540, 1258, 740], 14, fill=card, outline=LINE)
    d.text((270, 556), "Recent orders", font=font(18, True), fill=ink)
    rows = [("#10482", "Hala Q.", "Delivered", "84.50"), ("#10481", "Omar S.", "Processing", "129.00"),
            ("#10479", "Dana R.", "Delivered", "42.75"), ("#10478", "Laith A.", "Refunded", "18.20")]
    for i, row in enumerate(rows):
        y = 596 + i * 34
        for j, cell in enumerate(row):
            d.text((270 + j * 240, y), cell, font=font(15), fill=ink)
    save(img, name)


def mobile_dashboard(name, accent):
    img = Image.new("RGB", (430, 900), IVORY)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, 430, 80], fill=accent)
    d.text((22, 24), "OpsBoard", font=font(24, True), fill=(255, 255, 255))
    d.text((360, 26), "≡", font=font(28, True), fill=(255, 255, 255))
    for i, (label, value) in enumerate([("Revenue", "18,420"), ("Orders", "1,284"), ("Avg. basket", "14.3"), ("Returns", "2.1%")]):
        y = 100 + i * 112
        d.rounded_rectangle([20, y, 410, y + 96], 14, fill=(255, 255, 255), outline=LINE)
        d.text((40, y + 16), label, font=font(16), fill=MUTED)
        d.text((40, y + 42), value, font=font(30, True), fill=INK)
    d.rounded_rectangle([20, 560, 410, 870], 14, fill=(255, 255, 255), outline=LINE)
    d.text((40, 576), "Weekly orders", font=font(18, True), fill=INK)
    for i, height in enumerate([120, 160, 140, 190, 170, 210]):
        x = 46 + i * 58
        d.rectangle([x, 850 - height, x + 34, 850], fill=accent)
    save(img, name)


def erd(name, variant):
    img = Image.new("RGB", (1280, 800), (255, 255, 255))
    d = ImageDraw.Draw(img)
    d.text((40, 24), f"Bookstore database — normalized ERD ({variant})", font=font(26, True), fill=INK)
    tables = {
        "Customer": (60, 100, ["PK CustomerId", "FullName", "Email (UQ)", "Phone", "CreatedAt"]),
        "Address": (60, 420, ["PK AddressId", "FK CustomerId", "City", "Street", "IsDefault"]),
        "Order": (470, 100, ["PK OrderId", "FK CustomerId", "FK AddressId", "Status", "PlacedAt"]),
        "OrderLine": (470, 420, ["PK OrderId, LineNo", "FK BookId", "Quantity", "UnitPrice"]),
        "Book": (880, 100, ["PK BookId", "ISBN (UQ)", "Title", "FK PublisherId", "Price"]),
        "BookAuthor": (880, 420, ["PK BookId, AuthorId", "FK AuthorId", "AuthorOrder"]),
        "Author": (880, 620, ["PK AuthorId", "FullName"]) if variant != "draft" else None,
    }
    for title, spec in tables.items():
        if spec is None:
            continue
        x, y, cols = spec
        h = 44 + 28 * len(cols)
        d.rounded_rectangle([x, y, x + 330, y + h], 10, outline=SAGE, width=2, fill=(248, 250, 246))
        d.rectangle([x, y, x + 330, y + 40], fill=SAGE)
        d.text((x + 14, y + 8), title, font=font(19, True), fill=(255, 255, 255))
        for i, col in enumerate(cols):
            d.text((x + 14, y + 48 + i * 28), col, font=font(16, col.startswith("PK")), fill=INK)
    links = [((390, 160), (470, 160)), ((225, 300), (225, 420)), ((635, 300), (635, 420)), ((800, 470), (880, 160)), ((1045, 300), (1045, 420))]
    if variant != "draft":
        links.append(((1045, 540), (1045, 620)))
    for a, b in links:
        d.line([a, b], fill=MUTED, width=3)
    d.text((40, 760), "Crow's-foot notation · 3NF · surrogate keys except junction tables", font=font(15), fill=MUTED)
    save(img, name)


def architecture(name, title, boxes, arrows):
    img = Image.new("RGB", (1280, 720), (255, 255, 255))
    d = ImageDraw.Draw(img)
    d.text((40, 24), title, font=font(26, True), fill=INK)
    for label, (x, y, w, h, color) in boxes.items():
        d.rounded_rectangle([x, y, x + w, y + h], 14, fill=color, outline=INK, width=2)
        lines = label.split("\n")
        for i, line in enumerate(lines):
            d.text((x + 16, y + 14 + i * 24), line, font=font(18, i == 0), fill=INK)
    for (x1, y1), (x2, y2), text in arrows:
        d.line([(x1, y1), (x2, y2)], fill=SAGE, width=4)
        d.polygon([(x2, y2), (x2 - 12, y2 - 7), (x2 - 12, y2 + 7)] if x2 > x1 else [(x2, y2), (x2 - 7, y2 - 12), (x2 + 7, y2 - 12)], fill=SAGE)
        if text:
            d.text(((x1 + x2) // 2 - 40, (y1 + y2) // 2 - 26), text, font=font(14), fill=MUTED)
    save(img, name)


def breakpoints(name):
    img = Image.new("RGB", (1280, 520), (255, 255, 255))
    d = ImageDraw.Draw(img)
    d.text((40, 24), "Responsive layout breakpoints", font=font(26, True), fill=INK)
    for i, (label, width, cols) in enumerate([("Mobile < 600px", 240, 1), ("Tablet 600–1023px", 380, 2), ("Desktop ≥ 1024px", 560, 3)]):
        x = 40 + sum([0, 280, 700][i:i + 1])
        d.rounded_rectangle([x, 90, x + width, 470], 16, outline=SAGE, width=3)
        d.text((x + 14, 100), label, font=font(17, True), fill=INK)
        gap = 12
        col_w = (width - 28 - gap * (cols - 1)) // cols
        for c in range(cols):
            for r in range(3):
                cx = x + 14 + c * (col_w + gap)
                cy = 140 + r * 104
                d.rounded_rectangle([cx, cy, cx + col_w, cy + 88], 10, fill=(236, 241, 234))
    save(img, name)


def site_map(name):
    img = Image.new("RGB", (1280, 860), (232, 240, 226))
    d = ImageDraw.Draw(img)
    d.text((40, 24), "Dibeen Forest Reserve — field study zones", font=font(26, True), fill=INK)
    d.polygon([(120, 160), (560, 110), (900, 210), (1120, 420), (980, 760), (430, 800), (150, 560)], fill=(176, 205, 160), outline=SAGE)
    d.line([(150, 700), (420, 560), (690, 520), (1040, 380)], fill=(160, 120, 80), width=6)
    d.text((170, 716), "Main trail", font=font(16), fill=INK)
    for label, (x, y), color in [("Zone A · Aleppo pine stand", (330, 260), BLUE), ("Zone B · Oak regeneration plots", (680, 330), AMBER),
                                 ("Zone C · Wadi stream sampling", (560, 600), TEAL), ("Meeting point · Visitor centre", (190, 640), ROSE)]:
        d.ellipse([x - 14, y - 14, x + 14, y + 14], fill=color, outline=INK)
        d.text((x + 22, y - 12), label, font=font(17, True), fill=INK)
    d.rectangle([40, 790, 360, 830], fill=(255, 255, 255))
    d.text((52, 798), "Scale 1:10,000 · North ↑", font=font(16), fill=INK)
    save(img, name)


def field_photo(name, title, caption, palette):
    img = Image.new("RGB", (1200, 800), palette[0])
    d = ImageDraw.Draw(img)
    for i in range(14):
        x = 40 + i * 86
        d.polygon([(x, 640), (x + 40, 260 + (i * 37) % 160), (x + 80, 640)], fill=palette[1 + i % 2])
    d.rectangle([0, 640, 1200, 800], fill=palette[3])
    d.rectangle([30, 30, 760, 120], fill=(255, 255, 255))
    d.text((48, 40), title, font=font(26, True), fill=INK)
    d.text((48, 82), caption, font=font(17), fill=MUTED)
    save(img, name)


def note_photo(name):
    img = Image.new("RGB", (900, 1200), (210, 206, 196))
    d = ImageDraw.Draw(img)
    d.polygon([(90, 80), (820, 120), (800, 1130), (70, 1100)], fill=(252, 251, 247))
    d.text((150, 170), "Al-Bashir Hospital — Outpatient Clinic", font=font(26, True), fill=INK)
    d.text((150, 230), "Medical attendance note", font=font(22), fill=INK)
    lines = ["This is to confirm that the patient attended the clinic", "on the stated date and was advised to rest for", "24 hours following an acute viral infection.",
             "", "Date of visit: 30 November 2026", "Ref: OPD-2026-118734", "", "Dr. R. Haddadin, General Practice"]
    for i, line in enumerate(lines):
        d.text((150, 330 + i * 46), line, font=font(21), fill=INK)
    d.ellipse([560, 820, 760, 1020], outline=(60, 80, 150), width=6)
    d.text((598, 905), "STAMP", font=font(24, True), fill=(60, 80, 150))
    save(img, name)


def ffmpeg_path():
    root = os.path.join(os.environ.get("LOCALAPPDATA", ""), "ms-playwright")
    found = glob.glob(os.path.join(root, "ffmpeg-*", "ffmpeg-win64.exe"))
    return found[0] if found else None


def demo_video(name, title, accent, steps):
    exe = ffmpeg_path()
    if not exe:
        print("skip", name, "(Playwright ffmpeg not found)")
        return
    frames = []
    for step_no, caption in enumerate(steps):
        for t in range(16):
            buf = BytesIO()
            dashboard_frame(title, accent, caption, step_no, t / 15).save(buf, format="JPEG", quality=88)
            frames.append(buf.getvalue())
    cmd = [exe, "-y", "-f", "image2pipe", "-framerate", "8", "-c:v", "mjpeg", "-i", "pipe:0", "-c:v", "libvpx-vp9", "-b:v", "400k",
           "-deadline", "realtime", "-pix_fmt", "yuv420p", os.path.join(OUT, name)]
    subprocess.run(cmd, input=b"".join(frames), check=True, capture_output=True)


def dashboard_frame(title, accent, caption, step, progress):
    img = Image.new("RGB", (960, 540), IVORY)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, 960, 44], fill=(40, 44, 48))
    d.text((16, 10), f"● ● ●   localhost:5173 — {title}", font=font(16), fill=(220, 220, 220))
    d.rectangle([0, 44, 160, 540], fill=accent)
    for i, item in enumerate(["Overview", "Orders", "Customers", "Reports"]):
        d.text((18, 70 + i * 40), item, font=font(16, i == step % 4), fill=(255, 255, 255))
    for i in range(4):
        x = 184 + i * 190
        d.rounded_rectangle([x, 70, x + 172, 150], 10, fill=(255, 255, 255), outline=LINE)
        d.text((x + 12, 82), ["Revenue", "Orders", "Basket", "Returns"][i], font=font(14), fill=MUTED)
        d.text((x + 12, 106), ["18,420", "1,284", "14.3", "2.1%"][i], font=font(24, True), fill=INK)
    grow = min(1.0, progress * 1.4)
    for i, h in enumerate([90, 140, 120, 180, 160, 200, 170]):
        x = 200 + i * 70
        hh = int(h * (grow if step == 1 else 1))
        d.rectangle([x, 440 - hh, x + 40, 440], fill=accent)
    if step >= 2:
        d.rounded_rectangle([640, 180, 930, 440], 10, fill=(255, 255, 255), outline=LINE)
        d.text((656, 192), "Filter: last 30 days", font=font(15, True), fill=INK)
        for i in range(4):
            d.text((656, 230 + i * 44), ["Electronics 38%", "Books 24%", "Home 21%", "Outdoor 17%"][i], font=font(15), fill=INK)
    d.rectangle([0, 488, 960, 540], fill=(0, 0, 0))
    d.text((20, 500), caption, font=font(19, True), fill=(255, 255, 255))
    return img


def pptx(name, title, subtitle, slides):
    def slide_xml(heading, bullets):
        paras = "".join(f'<a:p><a:pPr marL="285750" indent="-285750"><a:buChar char="•"/></a:pPr><a:r><a:rPr lang="en-US" sz="2000"/>'
                        f'<a:t>{escape(b)}</a:t></a:r></a:p>' for b in bullets)
        return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
                'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
                '<p:grpSpPr/>' + shape(2, "Title", 457200, 274638, 8229600, 1143000, f'<a:p><a:r><a:rPr lang="en-US" sz="3200" b="1"/><a:t>{escape(heading)}</a:t></a:r></a:p>') +
                shape(3, "Body", 457200, 1600200, 8229600, 4525963, paras) + '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>')

    def shape(id_, nm, x, y, cx, cy, body):
        return (f'<p:sp><p:nvSpPr><p:cNvPr id="{id_}" name="{nm}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{x}" y="{y}"/>'
                f'<a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>{body}</p:txBody></p:sp>')

    all_slides = [(title, [subtitle])] + slides
    ns_r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    with zipfile.ZipFile(os.path.join(OUT, name), "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                   '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
                   '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
                   '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>'
                   '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>'
                   '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
                   "".join(f'<Override PartName="/ppt/slides/slide{i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' for i in range(len(all_slides))) +
                   '</Types>')
        z.writestr("_rels/.rels", f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   f'<Relationship Id="rId1" Type="{ns_r}/officeDocument" Target="ppt/presentation.xml"/></Relationships>')
        z.writestr("ppt/presentation.xml", f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="{ns_r}" '
                   'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>' +
                   "".join(f'<p:sldId id="{256 + i}" r:id="rId{i + 2}"/>' for i in range(len(all_slides))) +
                   '</p:sldIdLst><p:sldSz cx="9144000" cy="6858000" type="screen4x3"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>')
        z.writestr("ppt/_rels/presentation.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   f'<Relationship Id="rId1" Type="{ns_r}/slideMaster" Target="slideMasters/slideMaster1.xml"/>' +
                   "".join(f'<Relationship Id="rId{i + 2}" Type="{ns_r}/slide" Target="slides/slide{i + 1}.xml"/>' for i in range(len(all_slides))) +
                   f'<Relationship Id="rId{len(all_slides) + 2}" Type="{ns_r}/theme" Target="theme/theme1.xml"/></Relationships>')
        tree = '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>'
        z.writestr("ppt/slideMasters/slideMaster1.xml", f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
                   f'xmlns:r="{ns_r}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">{tree}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" '
                   'accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>')
        z.writestr("ppt/slideMasters/_rels/slideMaster1.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   f'<Relationship Id="rId1" Type="{ns_r}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="{ns_r}/theme" Target="../theme/theme1.xml"/></Relationships>')
        z.writestr("ppt/slideLayouts/slideLayout1.xml", f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
                   f'xmlns:r="{ns_r}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">{tree}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>')
        z.writestr("ppt/slideLayouts/_rels/slideLayout1.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   f'<Relationship Id="rId1" Type="{ns_r}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>')
        z.writestr("ppt/theme/theme1.xml", THEME)
        for i, (heading, bullets) in enumerate(all_slides):
            z.writestr(f"ppt/slides/slide{i + 1}.xml", slide_xml(heading, bullets))
            z.writestr(f"ppt/slides/_rels/slide{i + 1}.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                       f'<Relationship Id="rId1" Type="{ns_r}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>')


def escape(text):
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def clr(name, value):
    return f'<a:{name}><a:srgbClr val="{value}"/></a:{name}>'


THEME = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Sage">'
         '<a:themeElements><a:clrScheme name="Sage"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>' +
         clr("dk2", "212924") + clr("lt2", "FAF8F1") + clr("accent1", "5E7C62") + clr("accent2", "D69834") + clr("accent3", "426EAA") +
         clr("accent4", "348C8C") + clr("accent5", "BE5656") + clr("accent6", "6E7670") + clr("hlink", "426EAA") + clr("folHlink", "6E7670") +
         '</a:clrScheme><a:fontScheme name="Sage"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>'
         '<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Sage">'
         '<a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>'
         '<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>'
         '<a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle>'
         '<a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
         '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>')


if __name__ == "__main__":
    dashboard("dashboard-desktop-sage.png", "Operations overview", SAGE, ["18,420", "1,284", "14.3", "2.1%", [120, 180, 150, 220, 200, 240, 210, 260]])
    dashboard("dashboard-desktop-blue.png", "Sales performance", BLUE, ["22,905", "1,512", "15.1", "1.8%", [140, 160, 190, 170, 230, 210, 250, 270]])
    dashboard("dashboard-desktop-dark.png", "Store analytics", TEAL, ["16,880", "1,190", "14.2", "2.6%", [110, 150, 130, 170, 160, 200, 190, 230]], theme="dark")
    dashboard("dashboard-desktop-amber.png", "Inventory health", AMBER, ["9,760", "842", "11.6", "3.4%", [90, 120, 100, 140, 150, 130, 170, 160]])
    mobile_dashboard("dashboard-mobile-sage.png", SAGE)
    mobile_dashboard("dashboard-mobile-blue.png", BLUE)
    erd("erd-bookstore-final.png", "final")
    erd("erd-bookstore-revised.png", "revised")
    erd("erd-bookstore-draft.png", "draft")
    breakpoints("responsive-breakpoints-reference.png")
    architecture("rag-architecture-diagram.png", "Retrieval-augmented generation — reference architecture", {
        "Documents\nPDF · DOCX · HTML": (40, 120, 230, 90, (236, 241, 234)),
        "Chunker\n512 tokens · overlap 64": (320, 120, 260, 90, (236, 241, 234)),
        "Embedding model\nmultilingual-e5": (630, 120, 260, 90, (236, 241, 234)),
        "Vector index\npgvector / FAISS": (940, 120, 280, 90, (236, 241, 234)),
        "User question": (40, 420, 230, 70, (250, 240, 220)),
        "Retriever\ntop-k = 5 · MMR": (630, 400, 260, 90, (250, 240, 220)),
        "LLM answer\nwith citations": (940, 400, 280, 90, (250, 240, 220)),
    }, [((270, 165), (320, 165), ""), ((580, 165), (630, 165), ""), ((890, 165), (940, 165), "upsert"), ((270, 455), (630, 445), "embed query"),
        ((1080, 210), (1080, 400), "similar chunks"), ((890, 445), (940, 445), "context")])
    architecture("rag-architecture-student.png", "Course-policy assistant — system design", {
        "Policy PDFs\n42 documents": (40, 140, 230, 90, (236, 241, 234)),
        "Ingestion job\nclean · split · tag": (320, 140, 260, 90, (236, 241, 234)),
        "FAISS index\n3,918 chunks": (640, 140, 250, 90, (236, 241, 234)),
        "FastAPI /ask": (40, 420, 230, 70, (250, 240, 220)),
        "Re-ranker\ncross-encoder": (640, 400, 250, 90, (250, 240, 220)),
        "Answer + sources": (950, 400, 270, 90, (250, 240, 220)),
    }, [((270, 185), (320, 185), ""), ((580, 185), (640, 185), ""), ((270, 455), (640, 445), "top-20"), ((765, 230), (765, 400), ""),
        ((890, 445), (950, 445), "top-5")])
    architecture("api-architecture-diagram.png", "Secure REST API — request pipeline", {
        "Client\nReact SPA": (40, 280, 200, 90, (236, 241, 234)),
        "HTTPS + CORS\nrate limiting": (290, 280, 230, 90, (250, 240, 220)),
        "JWT bearer\nauth + policies": (570, 280, 230, 90, (250, 240, 220)),
        "Controllers\nDTO validation": (850, 160, 230, 90, (236, 241, 234)),
        "EF Core\nSQL Server": (850, 400, 230, 90, (236, 241, 234)),
    }, [((240, 325), (290, 325), ""), ((520, 325), (570, 325), ""), ((800, 310), (850, 210), ""), ((965, 250), (965, 400), "parameterized")])
    site_map("dibeen-forest-site-map.png")
    field_photo("field-transect-plot-b.png", "Transect B — oak regeneration plot", "Quadrat 4 of 10 · canopy cover estimate 62%", [(226, 236, 214), (88, 120, 80), (110, 140, 96), (150, 124, 90)])
    field_photo("field-stream-sampling.png", "Wadi stream — sampling point C2", "Water temp 14.8°C · pH 7.6 · turbidity low", [(214, 230, 236), (92, 128, 110), (118, 150, 120), (120, 140, 150)])
    field_photo("field-reforestation-planting.png", "Reforestation — native seedling planting", "Quercus calliprinos · 120 seedlings planted by Team 2", [(232, 228, 210), (96, 126, 84), (126, 150, 98), (156, 128, 96)])
    note_photo("medical-note-photo.png")
    demo_video("dashboard-demo-walkthrough.webm", "OpsBoard dashboard", SAGE,
               ["1. Signed in as an operations manager", "2. KPI cards and weekly orders load from the API", "3. Category filter updates the breakdown", "4. Layout adapts down to mobile widths"])
    demo_video("rag-assistant-demo.webm", "Policy assistant", BLUE,
               ["1. Uploading 42 policy PDFs to the index", "2. Asking: how many absences are allowed?", "3. Answer cites two source passages", "4. Unknown question → 'not in the documents'"])
    demo_video("capstone-demo-recording.webm", "Capstone project", TEAL,
               ["1. Architecture overview", "2. Create, edit and delete an order", "3. Role-based access: staff vs admin", "4. Automated tests passing in CI"])
    pptx("module-4-retrieval-slides.pptx", "Module 4 — Retrieval-Augmented Generation", "Applied Artificial Intelligence · Nebras Academy", [
        ("Why retrieval?", ["LLMs do not know your private documents", "Retrieval grounds answers in cited sources", "Cheaper and fresher than fine-tuning for most tasks"]),
        ("Chunking strategy", ["Split on headings first, then by tokens", "512 tokens with 64-token overlap is a sensible start", "Keep document, page and section as metadata"]),
        ("Evaluating a RAG system", ["Retrieval: recall@k and MRR on a labelled question set", "Answers: faithfulness and citation accuracy", "Always test questions the documents cannot answer"]),
        ("Assignment brief", ["Index at least 30 documents", "Expose a /ask endpoint with sources", "Report evaluation on 25 labelled questions"])])
    pptx("rag-project-presentation.pptx", "Course-Policy Assistant", "Final milestone presentation", [
        ("Problem", ["Students ask the same policy questions repeatedly", "Answers are scattered across 42 PDF documents"]),
        ("Solution", ["FAISS index with multilingual embeddings", "Cross-encoder re-ranking of the top 20 chunks", "Answers always cite the source page"]),
        ("Results", ["Recall@5: 0.88 on 25 labelled questions", "Faithfulness: 23 of 25 answers fully supported", "Refuses 4 of 4 out-of-scope questions"]),
        ("Next steps", ["Arabic query support", "Feedback button to flag wrong answers"])])
    pptx("conservation-findings-briefing.pptx", "Dibeen Field Study — Findings", "Green Horizons Environmental Society", [
        ("Survey scope", ["3 zones · 10 quadrats per transect", "Species richness and canopy cover recorded"]),
        ("Key findings", ["Oak regeneration strongest in Zone B", "Litter hotspots near the main trail", "Stream pH stable at 7.4–7.7"]),
        ("Recommendations", ["Two additional waste stations on the trail", "Protect seedlings in Zone B with fencing", "Quarterly water monitoring by volunteers"])])
    print("assets written to", OUT)
    for f in sorted(os.listdir(OUT)):
        print(f"  {f}  {os.path.getsize(os.path.join(OUT, f)) // 1024} KB")
