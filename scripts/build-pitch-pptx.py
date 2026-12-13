"""
Build Ledgerly / Quill client pitch deck (.pptx) with live product screenshots
and PowerPoint slide transitions + entrance animations.
"""
from __future__ import annotations

import copy
from pathlib import Path

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.oxml.ns import qn
from pptx.oxml import parse_xml
from pptx.util import Inches, Pt, Emu
from lxml import etree

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "pitch-assets"
OUT = ROOT / "Ledgerly-Client-Pitch.pptx"

# Quill brand-ish palette
NAVY = RGBColor(0x0B, 0x1F, 0x3A)
INK = RGBColor(0x12, 0x1A, 0x26)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)
MUTED = RGBColor(0x9A, 0xA4, 0xB2)
ACCENT = RGBColor(0x2F, 0x6F, 0xED)  # blue
GOLD = RGBColor(0xD4, 0x8A, 0x3A)
SOFT = RGBColor(0xF4, 0xF7, 0xFB)
CARD = RGBColor(0x16, 0x2A, 0x45)
GREEN = RGBColor(0x1F, 0x8A, 0x5B)

W, H = Inches(13.333), Inches(7.5)  # widescreen 16:9


def set_slide_size(prs: Presentation):
    prs.slide_width = W
    prs.slide_height = H


def solid_bg(slide, color: RGBColor):
    fill = slide.background.fill
    fill.solid()
    fill.fore_color.rgb = color


def add_rect(slide, left, top, width, height, fill: RGBColor, line=None):
    shape = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, left, top, width, height)
    shape.fill.solid()
    shape.fill.fore_color.rgb = fill
    if line is None:
        shape.line.fill.background()
    else:
        shape.line.color.rgb = line
    return shape


def add_round(slide, left, top, width, height, fill: RGBColor):
    shape = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, left, top, width, height)
    shape.fill.solid()
    shape.fill.fore_color.rgb = fill
    shape.line.fill.background()
    # tighten corner a bit
    try:
        shape.adjustments[0] = 0.08
    except Exception:
        pass
    return shape


def set_run(run, size=18, bold=False, color=WHITE, font="Calibri"):
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = color
    run.font.name = font


def textbox(slide, left, top, width, height, text, *, size=18, bold=False, color=WHITE, align=PP_ALIGN.LEFT, font="Calibri"):
    box = slide.shapes.add_textbox(left, top, width, height)
    tf = box.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    p.alignment = align
    run = p.add_run()
    run.text = text
    set_run(run, size=size, bold=bold, color=color, font=font)
    return box


def multiline(slide, left, top, width, height, lines, *, size=16, color=WHITE, bold=False, gap_pt=6):
    box = slide.shapes.add_textbox(left, top, width, height)
    tf = box.text_frame
    tf.word_wrap = True
    for i, line in enumerate(lines):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.space_after = Pt(gap_pt)
        run = p.add_run()
        run.text = line
        set_run(run, size=size, bold=bold, color=color)
    return box


def add_image(slide, path: Path, left, top, width=None, height=None):
    if not path.exists():
        return None
    kwargs = {}
    if width is not None:
        kwargs["width"] = width
    if height is not None:
        kwargs["height"] = height
    return slide.shapes.add_picture(str(path), left, top, **kwargs)


def screenshot_frame(slide, path: Path, left, top, width, height):
    """Soft card behind a screenshot."""
    add_round(slide, left - Inches(0.08), top - Inches(0.08), width + Inches(0.16), height + Inches(0.16), CARD)
    pic = add_image(slide, path, left, top, width=width)
    if pic is None:
        textbox(slide, left, top + height / 2, width, Inches(0.4), f"Missing {path.name}", size=12, color=MUTED, align=PP_ALIGN.CENTER)
        return None
    # Scale to fit width; if taller than frame, clip visually by shrinking
    if pic.height > height:
        ratio = height / pic.height
        pic.height = height
        pic.width = int(pic.width * ratio)
        pic.left = int(left + (width - pic.width) / 2)
    return pic


# --- Transitions & animations (OOXML) ---------------------------------------

NSMAP = {
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}


def add_transition(slide, kind="fade", duration_ms=700):
    """Add a slide transition. kind: fade | push | wipe | cover | cut"""
    cSld = slide._element
    # remove existing transition
    for old in cSld.findall(qn("p:transition")):
        cSld.remove(old)
    # Insert transition after cSld child order: cSld, then clrMapOvr optional, transition, timing
    # Actually transition is sibling of cSld under sld
    sld = slide._element  # p:sld
    for old in sld.findall(qn("p:transition")):
        sld.remove(old)

    spd = "med"
    if duration_ms <= 400:
        spd = "fast"
    elif duration_ms >= 900:
        spd = "slow"

    if kind == "fade":
        inner = '<p:fade/>'
    elif kind == "push":
        inner = '<p:push dir="l"/>'
    elif kind == "wipe":
        inner = '<p:wipe dir="l"/>'
    elif kind == "cover":
        inner = '<p:cover dir="d"/>'
    else:
        inner = '<p:fade/>'

    xml = f'''
    <p:transition xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
                  spd="{spd}" advClick="1">
      {inner}
    </p:transition>
    '''
    sld.append(parse_xml(xml))


def add_entrance_anims(slide, shape_ids, effect="fade", delay_step=250):
    """
    Add sequential entrance animations for shape ids (cNvPr id).
    effect: fade | fly | wipe
    """
    if not shape_ids:
        return
    sld = slide._element
    for old in sld.findall(qn("p:timing")):
        sld.remove(old)

    def effect_node(spid: int, delay: int, idx: int) -> str:
        if effect == "fly":
            filter_xml = f'''
            <p:animEffect transition="in" filter="fade">
              <p:cBhvr>
                <p:cTn id="{10 + idx}" dur="500" fill="hold">
                  <p:stCondLst><p:cond delay="{delay}"/></p:stCondLst>
                </p:cTn>
                <p:tgtEl><p:spTgt spid="{spid}"/></p:tgtEl>
              </p:cBhvr>
            </p:animEffect>
            '''
            # fly from bottom via set + animMotion is heavy; use fade+wipe style
            return f'''
            <p:animEffect transition="in" filter="wipe(down)">
              <p:cBhvr>
                <p:cTn id="{10 + idx}" dur="550" fill="hold">
                  <p:stCondLst><p:cond delay="{delay}"/></p:stCondLst>
                </p:cTn>
                <p:tgtEl><p:spTgt spid="{spid}"/></p:tgtEl>
              </p:cBhvr>
            </p:animEffect>
            '''
        if effect == "wipe":
            filt = "wipe(right)"
        else:
            filt = "fade"
        return f'''
        <p:animEffect transition="in" filter="{filt}">
          <p:cBhvr>
            <p:cTn id="{10 + idx}" dur="500" fill="hold">
              <p:stCondLst><p:cond delay="{delay}"/></p:stCondLst>
            </p:cTn>
            <p:tgtEl><p:spTgt spid="{spid}"/></p:tgtEl>
          </p:cBhvr>
        </p:animEffect>
        '''

    children = []
    for i, spid in enumerate(shape_ids):
        delay = 0 if i == 0 else delay_step  # relative to previous in sequence via afterEffect
        # Use click-sequence style: first with delay 0 on click, rest after previous
        if i == 0:
            delay_attr = "0"
            node = f'''
            <p:par>
              <p:cTn id="{100 + i}" fill="hold">
                <p:stCondLst><p:cond delay="0"/></p:stCondLst>
                <p:childTnLst>
                  {effect_node(spid, 0, i)}
                </p:childTnLst>
              </p:cTn>
            </p:par>
            '''
        else:
            node = f'''
            <p:par>
              <p:cTn id="{100 + i}" fill="hold">
                <p:stCondLst>
                  <p:cond delay="{delay_step}" evt="onEnd" delay="0">
                    <p:tn val="{100 + i - 1}"/>
                  </p:cond>
                </p:stCondLst>
                <p:childTnLst>
                  {effect_node(spid, 0, i)}
                </p:childTnLst>
              </p:cTn>
            </p:par>
            '''
        children.append(node)

    # Simpler reliable approach: all auto-start with staggered delay from slide start
    auto_children = []
    for i, spid in enumerate(shape_ids):
        d = i * delay_step
        auto_children.append(f'''
        <p:par>
          <p:cTn id="{200 + i}" fill="hold">
            <p:stCondLst><p:cond delay="{d}"/></p:stCondLst>
            <p:childTnLst>
              {effect_node(spid, 0, i)}
            </p:childTnLst>
          </p:cTn>
        </p:par>
        ''')

    timing = f'''
    <p:timing xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
      <p:tnLst>
        <p:par>
          <p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot">
            <p:childTnLst>
              <p:seq concurrent="1" nextAc="seek">
                <p:cTn id="2" dur="indefinite" nodeType="mainSeq">
                  <p:childTnLst>
                    {''.join(auto_children)}
                  </p:childTnLst>
                </p:cTn>
              </p:seq>
            </p:childTnLst>
          </p:cTn>
        </p:par>
      </p:tnLst>
    </p:timing>
    '''
    sld.append(parse_xml(timing))


def shape_id(shape) -> int:
    return shape._element.nvSpPr.cNvPr.id if hasattr(shape._element, "nvSpPr") else shape._element.nvPicPr.cNvPr.id


def footer(slide, page: int, total: int, dark=True):
    color = MUTED if dark else RGBColor(0x6B, 0x74, 0x84)
    textbox(slide, Inches(0.5), Inches(7.1), Inches(8), Inches(0.3), "Quill · GST billing · stock · collections · books", size=11, color=color)
    textbox(slide, Inches(11.2), Inches(7.1), Inches(1.6), Inches(0.3), f"{page} / {total}", size=11, color=color, align=PP_ALIGN.RIGHT)


# --- Slides -----------------------------------------------------------------

def slide_cover(prs, total):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    solid_bg(s, NAVY)
    add_rect(s, Inches(0), Inches(0), Inches(0.18), H, ACCENT)
    ids = []
    t1 = textbox(s, Inches(0.7), Inches(1.6), Inches(8), Inches(0.4), "FOR TRADERS · WHOLESALERS · MANUFACTURERS", size=13, bold=True, color=GOLD)
    ids.append(shape_id(t1))
    t2 = textbox(s, Inches(0.7), Inches(2.2), Inches(9), Inches(1.4), "Bills that look like yours.\nMoney that arrives on time.", size=36, bold=True, color=WHITE, font="Georgia")
    ids.append(shape_id(t2))
    t3 = textbox(s, Inches(0.7), Inches(3.9), Inches(8.5), Inches(1.0), "Quill is the billing and cashflow OS for Indian MSMEs — GST invoices, delivery challans, stock, collections, and books in one place.", size=16, color=MUTED)
    ids.append(shape_id(t3))
    # right screenshot
    shot = screenshot_frame(s, ASSETS / "01-landing.png", Inches(7.6), Inches(1.3), Inches(5.2), Inches(3.4))
    if shot:
        ids.append(shape_id(shot))
    badges = [
        (Inches(0.7), "Live product"),
        (Inches(2.4), "GST-ready"),
        (Inches(4.1), "WhatsApp PDF"),
    ]
    for left, label in badges:
        card = add_round(s, left, Inches(5.2), Inches(1.55), Inches(0.45), CARD)
        ids.append(shape_id(card))
        textbox(s, left, Inches(5.28), Inches(1.55), Inches(0.35), label, size=12, bold=True, color=WHITE, align=PP_ALIGN.CENTER)
    footer(s, 1, total)
    add_transition(s, "fade")
    add_entrance_anims(s, ids, effect="fade", delay_step=200)
    return s


def slide_problem(prs, total, page):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    solid_bg(s, SOFT)
    add_rect(s, Inches(0), Inches(0), W, Inches(0.12), ACCENT)
    textbox(s, Inches(0.6), Inches(0.4), Inches(10), Inches(0.5), "The pain on the counter", size=28, bold=True, color=INK, font="Georgia")
    textbox(s, Inches(0.6), Inches(1.0), Inches(11), Inches(0.5), "Orders live in WhatsApp. Bills are typed twice. Stock is a guess. Dues sit in Excel.", size=15, color=RGBColor(0x55, 0x60, 0x70))
    cards = [
        ("Typed twice", "Same order into bill, then stock, then books — three places to go wrong."),
        ("Goods before invoice", "Delivery leaves with no controlled challan trail."),
        ("Paid? Maybe.", "A checkbox with no proof of cash, UPI, or bank."),
        ("Month-end scramble", "The CA asks for numbers nobody trusts."),
    ]
    ids = []
    for i, (title, body) in enumerate(cards):
        col = i % 2
        row = i // 2
        left = Inches(0.6) + col * Inches(6.2)
        top = Inches(1.8) + row * Inches(2.2)
        card = add_round(s, left, top, Inches(5.8), Inches(1.9), WHITE)
        ids.append(shape_id(card))
        textbox(s, left + Inches(0.3), top + Inches(0.35), Inches(5.2), Inches(0.4), title, size=18, bold=True, color=INK)
        textbox(s, left + Inches(0.3), top + Inches(0.85), Inches(5.2), Inches(0.8), body, size=14, color=RGBColor(0x55, 0x60, 0x70))
    footer(s, page, total, dark=False)
    add_transition(s, "push")
    add_entrance_anims(s, ids, effect="wipe", delay_step=180)
    return s


def slide_solution(prs, total, page):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    solid_bg(s, NAVY)
    textbox(s, Inches(0.6), Inches(0.4), Inches(11), Inches(0.5), "One system for the counter, godown, and money", size=26, bold=True, color=WHITE, font="Georgia")
    pillars = [
        ("Sales", "GST / cash-memo bills, quotes, challans, recurring, your letterhead"),
        ("Shop", "Items, purchases, godowns, returns — stock matches the shelf"),
        ("Money", "Collections, payments into cash/bank, books that balance"),
        ("GST", "Readiness cockpit, GSTR-1 JSON, IRN / e-way payloads"),
    ]
    ids = []
    for i, (title, body) in enumerate(pillars):
        left = Inches(0.5) + i * Inches(3.15)
        card = add_round(s, left, Inches(1.4), Inches(3.0), Inches(3.6), CARD)
        ids.append(shape_id(card))
        add_rect(s, left, Inches(1.4), Inches(3.0), Inches(0.12), ACCENT if i % 2 == 0 else GOLD)
        textbox(s, left + Inches(0.2), Inches(1.8), Inches(2.6), Inches(0.5), title, size=20, bold=True, color=WHITE)
        textbox(s, left + Inches(0.2), Inches(2.5), Inches(2.6), Inches(2.0), body, size=14, color=MUTED)
    textbox(s, Inches(0.6), Inches(5.4), Inches(12), Inches(0.8), "Pitch line: “WhatsApp order → bill that looks like yours → stock moves once → cash is chased until it lands.”", size=15, color=GOLD)
    footer(s, page, total)
    add_transition(s, "fade")
    add_entrance_anims(s, ids, effect="fade", delay_step=220)
    return s


def slide_shot(prs, total, page, title, subtitle, image, note=None, dark=True):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    solid_bg(s, NAVY if dark else SOFT)
    title_c = WHITE if dark else INK
    sub_c = MUTED if dark else RGBColor(0x55, 0x60, 0x70)
    textbox(s, Inches(0.5), Inches(0.25), Inches(12), Inches(0.45), title, size=24, bold=True, color=title_c, font="Georgia")
    textbox(s, Inches(0.5), Inches(0.7), Inches(12), Inches(0.35), subtitle, size=13, color=sub_c)
    ids = []
    pic = screenshot_frame(s, ASSETS / image, Inches(0.55), Inches(1.15), Inches(12.2), Inches(5.5))
    if pic:
        ids.append(shape_id(pic))
    if note:
        textbox(s, Inches(0.5), Inches(6.75), Inches(12), Inches(0.3), note, size=12, color=GOLD if dark else ACCENT)
    footer(s, page, total, dark=dark)
    add_transition(s, "cover" if page % 2 else "fade")
    add_entrance_anims(s, ids, effect="fade", delay_step=150)
    return s


def slide_flow(prs, total, page):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    solid_bg(s, SOFT)
    add_rect(s, Inches(0), Inches(0), W, Inches(0.12), GOLD)
    textbox(s, Inches(0.6), Inches(0.35), Inches(12), Inches(0.45), "Sales chain — Zoho-class, shop-floor simple", size=26, bold=True, color=INK, font="Georgia")
    steps = [
        ("1. Quote", "Price offer. Stock does not move.", ASSETS / "06-quotes.png"),
        ("2. Challan", "Goods leave. Partial return OK.", ASSETS / "07-challans.png"),
        ("3. Invoice", "Bill what they kept — no double deduct.", ASSETS / "05-invoices.png"),
    ]
    ids = []
    for i, (title, body, img) in enumerate(steps):
        left = Inches(0.45) + i * Inches(4.25)
        card = add_round(s, left, Inches(1.1), Inches(4.05), Inches(5.4), WHITE)
        ids.append(shape_id(card))
        textbox(s, left + Inches(0.2), Inches(1.25), Inches(3.6), Inches(0.4), title, size=18, bold=True, color=INK)
        textbox(s, left + Inches(0.2), Inches(1.65), Inches(3.6), Inches(0.55), body, size=12, color=RGBColor(0x55, 0x60, 0x70))
        screenshot_frame(s, img, left + Inches(0.15), Inches(2.35), Inches(3.75), Inches(3.85))
    footer(s, page, total, dark=False)
    add_transition(s, "wipe")
    add_entrance_anims(s, ids, effect="wipe", delay_step=250)
    return s


def slide_modules(prs, total, page):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    solid_bg(s, NAVY)
    textbox(s, Inches(0.6), Inches(0.35), Inches(12), Inches(0.45), "What is live in the product today", size=26, bold=True, color=WHITE, font="Georgia")
    rows = [
        ("Quick / GST bill + cash memo", "Live"),
        ("Custom bill design (your stationery)", "Live"),
        ("Quotes → order → delivery challan → invoice", "Live"),
        ("Inventory, purchases, godowns, returns", "Live"),
        ("Collections + WhatsApp reminders", "Live"),
        ("Payments into cash / UPI / bank / cheque", "Live"),
        ("Double-entry books + reports + events", "Live"),
        ("Time tracking → invoice", "Live"),
        ("GST readiness / GSTR-1 / IRN payloads", "Partial"),
        ("Razorpay auto-confirm + bank proof hardening", "In progress"),
    ]
    ids = []
    for i, (feat, status) in enumerate(rows):
        top = Inches(1.0) + i * Inches(0.52)
        bar = add_round(s, Inches(0.55), top, Inches(12.2), Inches(0.46), CARD)
        ids.append(shape_id(bar))
        textbox(s, Inches(0.8), top + Inches(0.08), Inches(9.5), Inches(0.35), feat, size=14, color=WHITE)
        st_color = GREEN if status == "Live" else (GOLD if status == "Partial" else MUTED)
        textbox(s, Inches(10.5), top + Inches(0.08), Inches(2.0), Inches(0.35), status, size=13, bold=True, color=st_color, align=PP_ALIGN.RIGHT)
    footer(s, page, total)
    add_transition(s, "fade")
    add_entrance_anims(s, ids[:6], effect="fade", delay_step=90)
    return s


def slide_vs(prs, total, page):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    solid_bg(s, SOFT)
    textbox(s, Inches(0.6), Inches(0.35), Inches(12), Inches(0.45), "How to position vs Zoho / Vyapar / Tally", size=26, bold=True, color=INK, font="Georgia")
    headers = ["Round", "Quill", "Typical rival"]
    data = [
        ["Bill looks like my old pad", "Win", "Their template only"],
        ["Quote → challan → bill", "Win", "Zoho yes · Vyapar thin"],
        ["Stock + purchases + returns", "Strong", "Marg / BUSY deeper"],
        ["Collections that chase cash", "Win path", "Generic reminders"],
        ["CA-grade deep accounting", "Honest: books + export", "Tally / BUSY win"],
        ["Price for MSME counter", "Must win", "Vyapar aggressive yearly"],
    ]
    # header row
    add_round(s, Inches(0.5), Inches(1.1), Inches(12.3), Inches(0.5), NAVY)
    for i, h in enumerate(headers):
        left = Inches(0.7) + i * Inches(4.0)
        textbox(s, left, Inches(1.18), Inches(3.8), Inches(0.35), h, size=14, bold=True, color=WHITE)
    ids = []
    for r, row in enumerate(data):
        top = Inches(1.75) + r * Inches(0.7)
        bg = WHITE if r % 2 == 0 else RGBColor(0xE8, 0xEE, 0xF5)
        bar = add_round(s, Inches(0.5), top, Inches(12.3), Inches(0.62), bg)
        ids.append(shape_id(bar))
        for c, cell in enumerate(row):
            left = Inches(0.7) + c * Inches(4.0)
            color = GREEN if cell == "Win" or cell == "Win path" else INK
            textbox(s, left, top + Inches(0.12), Inches(3.8), Inches(0.4), cell, size=13, bold=(c == 1), color=color)
    textbox(s, Inches(0.6), Inches(6.3), Inches(12), Inches(0.5), "Rule: don’t claim “better than Tally for CAs.” Claim “the counter finally uses one system — CA still gets clean numbers.”", size=13, color=ACCENT)
    footer(s, page, total, dark=False)
    add_transition(s, "push")
    add_entrance_anims(s, ids, effect="wipe", delay_step=100)
    return s


def slide_pricing(prs, total, page):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    solid_bg(s, NAVY)
    textbox(s, Inches(0.6), Inches(0.35), Inches(12), Inches(0.45), "Pricing you can say out loud", size=26, bold=True, color=WHITE, font="Georgia")
    plans = [
        ("Starter", "₹499", "/mo", "Solo shop · unlimited quick bills · WhatsApp PDF · GSTR-1 JSON", False),
        ("Growth", "₹1,499", "/mo", "Collections · CSV match · recurring · staff · e-invoice payloads", True),
        ("CA Desk", "₹3,999", "/mo", "Multi-client desk path · affiliate 20% year-1", False),
    ]
    ids = []
    for i, (name, price, per, blurb, hot) in enumerate(plans):
        left = Inches(0.55) + i * Inches(4.2)
        card = add_round(s, left, Inches(1.2), Inches(3.95), Inches(4.4), CARD if not hot else RGBColor(0x1A, 0x3A, 0x6B))
        ids.append(shape_id(card))
        if hot:
            add_rect(s, left, Inches(1.2), Inches(3.95), Inches(0.12), GOLD)
            textbox(s, left + Inches(0.25), Inches(1.45), Inches(3.4), Inches(0.3), "PUSH THIS", size=11, bold=True, color=GOLD)
        textbox(s, left + Inches(0.25), Inches(1.85), Inches(3.4), Inches(0.4), name, size=18, bold=True, color=WHITE)
        textbox(s, left + Inches(0.25), Inches(2.4), Inches(3.4), Inches(0.7), price, size=36, bold=True, color=WHITE, font="Georgia")
        textbox(s, left + Inches(0.25), Inches(3.15), Inches(3.4), Inches(0.3), per, size=14, color=MUTED)
        textbox(s, left + Inches(0.25), Inches(3.7), Inches(3.4), Inches(1.5), blurb, size=14, color=MUTED)
    # pricing screenshot strip
    screenshot_frame(s, ASSETS / "02-pricing.png", Inches(0.55), Inches(5.8), Inches(12.2), Inches(1.0))
    footer(s, page, total)
    add_transition(s, "fade")
    add_entrance_anims(s, ids, effect="fade", delay_step=200)
    return s


def slide_demo(prs, total, page):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    solid_bg(s, SOFT)
    textbox(s, Inches(0.6), Inches(0.35), Inches(12), Inches(0.45), "5-minute live demo script", size=26, bold=True, color=INK, font="Georgia")
    steps = [
        ("0–1 min", "New bill · pick item · qty", "“Price is per 1 kg. Qty does the math.”"),
        ("1–2 min", "Save · Print / share PDF", "“Looks like your pad — not our logo.”"),
        ("2–3 min", "Quote → Accept → Challan", "“Goods leave before tax invoice — controlled.”"),
        ("3–4 min", "Bill what they kept", "“Shelf and tax bill stay honest.”"),
        ("4–5 min", "Collections · record payment", "“You always know who still owes.”"),
    ]
    ids = []
    for i, (mins, do, say) in enumerate(steps):
        top = Inches(1.05) + i * Inches(1.05)
        bar = add_round(s, Inches(0.5), top, Inches(12.3), Inches(0.92), WHITE)
        ids.append(shape_id(bar))
        add_round(s, Inches(0.7), top + Inches(0.22), Inches(1.6), Inches(0.48), NAVY)
        textbox(s, Inches(0.7), top + Inches(0.3), Inches(1.6), Inches(0.35), mins, size=12, bold=True, color=WHITE, align=PP_ALIGN.CENTER)
        textbox(s, Inches(2.6), top + Inches(0.18), Inches(5.5), Inches(0.35), do, size=15, bold=True, color=INK)
        textbox(s, Inches(2.6), top + Inches(0.5), Inches(9.8), Inches(0.35), say, size=13, color=ACCENT)
    footer(s, page, total, dark=False)
    add_transition(s, "wipe")
    add_entrance_anims(s, ids, effect="wipe", delay_step=150)
    return s


def slide_ask(prs, total, page):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    solid_bg(s, NAVY)
    add_rect(s, Inches(0), Inches(0), Inches(0.18), H, GOLD)
    ids = []
    t1 = textbox(s, Inches(0.8), Inches(1.8), Inches(11), Inches(0.5), "The close", size=18, bold=True, color=GOLD)
    ids.append(shape_id(t1))
    t2 = textbox(s, Inches(0.8), Inches(2.4), Inches(11), Inches(1.6), "Start a 7-day pilot on your real bills.\nIf staff still prefer WhatsApp + Excel after one week — walk away.\nIf not: Growth plan, we set collections and stock in the first sitting.", size=24, bold=True, color=WHITE, font="Georgia")
    ids.append(shape_id(t2))
    for i, label in enumerate(["Pilot ₹999 / 7 days", "Growth ₹1,499/mo", "Onboarding on your stationery"]):
        left = Inches(0.8) + i * Inches(3.8)
        card = add_round(s, left, Inches(4.6), Inches(3.5), Inches(0.7), CARD)
        ids.append(shape_id(card))
        textbox(s, left, Inches(4.75), Inches(3.5), Inches(0.4), label, size=13, bold=True, color=WHITE, align=PP_ALIGN.CENTER)
    footer(s, page, total)
    add_transition(s, "fade")
    add_entrance_anims(s, ids, effect="fade", delay_step=250)
    return s


def main():
    prs = Presentation()
    set_slide_size(prs)
    # blank layout only
    total = 16

    slide_cover(prs, total)
    slide_problem(prs, total, 2)
    slide_solution(prs, total, 3)
    slide_shot(prs, total, 4, "Dashboard — one screen for sales, cash & GST risk", "Live product · Demo Packers", "03-dashboard.png", "Export for CA · GST readiness · period filters")
    slide_shot(prs, total, 5, "New bill — shop items, qty, GST totals", "Counter-ready quick bill", "04-new-bill.png")
    slide_flow(prs, total, 6)
    slide_shot(prs, total, 7, "Items & stock — price per 1 kg / 1 L / 1 pc", "Shop catalogue with live stock", "08-products.png")
    slide_shot(prs, total, 8, "Purchases & inventory — stock in, payables up", "Purchase bills post to shelf and books", "09-inventory.png")
    slide_shot(prs, total, 9, "Collections — who still owes you", "Ageing, reminders, promise-to-pay", "10-collections.png")
    slide_shot(prs, total, 10, "Payments received — money into named accounts", "Cash / UPI / bank / cheque recorded against bills", "11-payments.png")
    s = prs.slides.add_slide(prs.slide_layouts[6])
    solid_bg(s, NAVY)
    textbox(s, Inches(0.5), Inches(0.25), Inches(12), Inches(0.4), "Books · Reports · Time · Events", size=24, bold=True, color=WHITE, font="Georgia")
    textbox(s, Inches(0.5), Inches(0.7), Inches(12), Inches(0.3), "Debit = credit · sales/dues/GST · billable hours · full activity trail", size=13, color=MUTED)
    screenshot_frame(s, ASSETS / "12-books.png", Inches(0.4), Inches(1.15), Inches(6.1), Inches(2.7))
    screenshot_frame(s, ASSETS / "13-reports.png", Inches(6.7), Inches(1.15), Inches(6.1), Inches(2.7))
    screenshot_frame(s, ASSETS / "14-time.png", Inches(0.4), Inches(4.05), Inches(6.1), Inches(2.5))
    screenshot_frame(s, ASSETS / "15-events.png", Inches(6.7), Inches(4.05), Inches(6.1), Inches(2.5))
    footer(s, 11, total)
    add_transition(s, "cover")

    slide_modules(prs, total, 12)
    slide_vs(prs, total, 13)
    slide_pricing(prs, total, 14)
    slide_demo(prs, total, 15)
    slide_ask(prs, total, 16)

    n = len(prs.slides)
    prs.save(OUT)
    desktop = Path.home() / "OneDrive" / "Desktop" / "Ledgerly-Client-Pitch.pptx"
    try:
        desktop.write_bytes(OUT.read_bytes())
        print(f"Also copied to {desktop}")
    except Exception as e:
        print("Desktop copy skipped:", e)
    print(f"Saved {OUT} with {n} slides")
    print(f"Assets from {ASSETS}")


if __name__ == "__main__":
    main()
