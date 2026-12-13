"""
Build Ledgerly platform system overview PDF (A4).
Saves to Desktop as ledgerly.pdf — no role titles in the document.
"""
from __future__ import annotations

from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_JUSTIFY, TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import (
    Image,
    KeepTogether,
    ListFlowable,
    ListItem,
    PageBreak,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
    HRFlowable,
)

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "pitch-assets"
DESKTOP = Path.home() / "OneDrive" / "Desktop" / "ledgerly.pdf"
ALT_DESKTOP = Path.home() / "Desktop" / "ledgerly.pdf"
OUT_PROJECT = ROOT / "ledgerly.pdf"

# Palette
NAVY = colors.HexColor("#0B1F3A")
INK = colors.HexColor("#121A26")
MUTED = colors.HexColor("#5C6675")
LINE = colors.HexColor("#D8DEE8")
SOFT = colors.HexColor("#F4F7FB")
ACCENT = colors.HexColor("#2F6FED")
GOLD = colors.HexColor("#C47B2D")
GREEN = colors.HexColor("#1F8A5B")
WHITE = colors.white


def styles():
    base = getSampleStyleSheet()
    s = {
        "cover_title": ParagraphStyle(
            "cover_title",
            parent=base["Normal"],
            fontName="Times-Bold",
            fontSize=32,
            leading=38,
            textColor=WHITE,
            alignment=TA_LEFT,
            spaceAfter=8,
        ),
        "cover_sub": ParagraphStyle(
            "cover_sub",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=12,
            leading=18,
            textColor=colors.HexColor("#C5CEDA"),
            spaceAfter=6,
        ),
        "h1": ParagraphStyle(
            "h1",
            parent=base["Normal"],
            fontName="Times-Bold",
            fontSize=18,
            leading=22,
            textColor=NAVY,
            spaceBefore=4,
            spaceAfter=10,
        ),
        "h2": ParagraphStyle(
            "h2",
            parent=base["Normal"],
            fontName="Helvetica-Bold",
            fontSize=12,
            leading=16,
            textColor=NAVY,
            spaceBefore=12,
            spaceAfter=6,
        ),
        "h3": ParagraphStyle(
            "h3",
            parent=base["Normal"],
            fontName="Helvetica-Bold",
            fontSize=10.5,
            leading=14,
            textColor=INK,
            spaceBefore=8,
            spaceAfter=4,
        ),
        "body": ParagraphStyle(
            "body",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=9.5,
            leading=13.5,
            textColor=INK,
            alignment=TA_JUSTIFY,
            spaceAfter=6,
        ),
        "body_left": ParagraphStyle(
            "body_left",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=9.5,
            leading=13.5,
            textColor=INK,
            alignment=TA_LEFT,
            spaceAfter=4,
        ),
        "small": ParagraphStyle(
            "small",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=8.5,
            leading=11.5,
            textColor=MUTED,
            spaceAfter=3,
        ),
        "caption": ParagraphStyle(
            "caption",
            parent=base["Normal"],
            fontName="Helvetica-Oblique",
            fontSize=8,
            leading=10,
            textColor=MUTED,
            alignment=TA_CENTER,
            spaceBefore=3,
            spaceAfter=10,
        ),
        "bullet": ParagraphStyle(
            "bullet",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=9.2,
            leading=12.5,
            textColor=INK,
            leftIndent=2,
        ),
        "cell": ParagraphStyle(
            "cell",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=8.2,
            leading=11,
            textColor=INK,
        ),
        "cell_h": ParagraphStyle(
            "cell_h",
            parent=base["Normal"],
            fontName="Helvetica-Bold",
            fontSize=8.2,
            leading=11,
            textColor=WHITE,
        ),
        "toc": ParagraphStyle(
            "toc",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=10,
            leading=16,
            textColor=INK,
            spaceAfter=2,
        ),
        "footer": ParagraphStyle(
            "footer",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=8,
            textColor=MUTED,
        ),
        "callout": ParagraphStyle(
            "callout",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=9,
            leading=12.5,
            textColor=INK,
        ),
    }
    return s


PAGE_W, PAGE_H = A4
MARGIN = 16 * mm


def add_header_footer(canvas, doc):
    canvas.saveState()
    if doc.page > 1:
        canvas.setStrokeColor(LINE)
        canvas.setLineWidth(0.5)
        canvas.line(MARGIN, PAGE_H - 12 * mm, PAGE_W - MARGIN, PAGE_H - 12 * mm)
        canvas.setFont("Helvetica", 8)
        canvas.setFillColor(MUTED)
        canvas.drawString(MARGIN, PAGE_H - 10 * mm, "Ledgerly · Platform system overview")
        canvas.drawRightString(PAGE_W - MARGIN, PAGE_H - 10 * mm, "Confidential")
        canvas.line(MARGIN, 12 * mm, PAGE_W - MARGIN, 12 * mm)
        canvas.drawString(MARGIN, 8 * mm, "Internal product brief")
        canvas.drawRightString(PAGE_W - MARGIN, 8 * mm, f"{doc.page}")
    canvas.restoreState()


def hr():
    return HRFlowable(width="100%", thickness=0.6, color=LINE, spaceBefore=4, spaceAfter=10)


def bullets(items, sty):
    return ListFlowable(
        [ListItem(Paragraph(x, sty["bullet"]), leftIndent=8, bulletColor=ACCENT) for x in items],
        bulletType="bullet",
        start="•",
        leftIndent=12,
        spaceBefore=2,
        spaceAfter=6,
    )


def section_table(headers, rows, col_widths):
    data = [[Paragraph(h, styles()["cell_h"]) for h in headers]]
    for row in rows:
        data.append([Paragraph(str(c), styles()["cell"]) for c in row])
    t = Table(data, colWidths=col_widths, repeatRows=1)
    t.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), NAVY),
                ("TEXTCOLOR", (0, 0), (-1, 0), WHITE),
                ("BACKGROUND", (0, 1), (-1, -1), WHITE),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [WHITE, SOFT]),
                ("GRID", (0, 0), (-1, -1), 0.4, LINE),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    return t


def callout_box(text, sty):
    inner = Paragraph(text, sty["callout"])
    t = Table([[inner]], colWidths=[PAGE_W - 2 * MARGIN - 4])
    t.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), SOFT),
                ("BOX", (0, 0), (-1, -1), 1, ACCENT),
                ("LEFTPADDING", (0, 0), (-1, -1), 10),
                ("RIGHTPADDING", (0, 0), (-1, -1), 10),
                ("TOPPADDING", (0, 0), (-1, -1), 8),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
            ]
        )
    )
    return t


def maybe_image(name, width=170 * mm, caption=None, sty=None):
    path = ASSETS / name
    flows = []
    if path.exists():
        img = Image(str(path), width=width, height=width * 0.55, kind="proportional")
        # constrain height
        max_h = 78 * mm
        if img.imageHeight > max_h:
            ratio = max_h / img.imageHeight
            img.drawWidth = img.drawWidth * ratio
            img.drawHeight = max_h
        img.hAlign = "CENTER"
        flows.append(img)
        if caption and sty:
            flows.append(Paragraph(caption, sty["caption"]))
    return flows


def cover_page(sty, story):
    # Dark cover via full-width table
    title = Paragraph("Ledgerly", sty["cover_title"])
    sub = Paragraph(
        "Platform system overview<br/>Modules · data flows · how the shop runs end to end",
        sty["cover_sub"],
    )
    meta = Paragraph(
        "Indian GST billing · inventory · collections · books<br/>Internal product documentation · 2026",
        sty["cover_sub"],
    )
    cover = Table(
        [[title], [Spacer(1, 6)], [sub], [Spacer(1, 18)], [meta]],
        colWidths=[PAGE_W - 2 * MARGIN],
    )
    cover.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), NAVY),
                ("LEFTPADDING", (0, 0), (-1, -1), 18),
                ("RIGHTPADDING", (0, 0), (-1, -1), 18),
                ("TOPPADDING", (0, 0), (0, 0), 36),
                ("BOTTOMPADDING", (0, -1), (-1, -1), 36),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ]
        )
    )
    story.append(Spacer(1, 30 * mm))
    story.append(cover)
    story.append(Spacer(1, 14 * mm))
    story.append(
        Paragraph(
            "This brief explains what Ledgerly is, which modules exist today, "
            "how they connect, and how money, stock, and GST stay consistent across the platform.",
            sty["body"],
        )
    )
    story.append(PageBreak())


def build():
    sty = styles()
    story = []

    cover_page(sty, story)

    # TOC
    story.append(Paragraph("Contents", sty["h1"]))
    story.append(hr())
    for line in [
        "1. What Ledgerly is",
        "2. Who it serves",
        "3. Platform map — modules at a glance",
        "4. How modules link (end-to-end flows)",
        "5. Sales module in depth",
        "6. Shop & inventory in depth",
        "7. Money, collections & books",
        "8. GST & compliance",
        "9. Time, reports & activity",
        "10. Access, settings & architecture",
        "11. Current readiness & honest boundaries",
        "12. Suggested walkthrough path",
    ]:
        story.append(Paragraph(line, sty["toc"]))
    story.append(PageBreak())

    # 1
    story.append(Paragraph("1. What Ledgerly is", sty["h1"]))
    story.append(hr())
    story.append(
        Paragraph(
            "Ledgerly is a cloud product for Indian traders, wholesalers, and small manufacturers. "
            "It replaces the scattered mix of WhatsApp orders, Excel dues, and disconnected billing tools "
            "with one system that raises GST (or cash-memo) bills, moves stock correctly, chases money owed, "
            "and keeps double-entry books that balance.",
            sty["body"],
        )
    )
    story.append(
        Paragraph(
            "The product UI is branded <b>Quill</b> in the live application. The codebase and this overview "
            "refer to the platform as <b>Ledgerly</b>. Same product.",
            sty["body"],
        )
    )
    story.append(callout_box(
        "<b>One-line definition:</b> Billing and cashflow OS for the Indian MSME counter — "
        "letterhead that looks like theirs, stock that matches the shelf, money that is never a mystery.",
        sty,
    ))
    story.append(Spacer(1, 4 * mm))
    story.extend(maybe_image("01-landing.png", caption="Figure 1 — Public landing / product positioning", sty=sty))
    story.append(PageBreak())

    # 2
    story.append(Paragraph("2. Who it serves", sty["h1"]))
    story.append(hr())
    story.append(
        section_table(
            ["Segment", "Primary pain", "What Ledgerly gives"],
            [
                ["Distributors / wholesalers", "Many WhatsApp orders; slow collections", "Quick bills, challans, collections"],
                ["Small manufacturers", "Advances, stock, supplier payables", "Purchases + stock + books"],
                ["Traders (IndiaMART / local)", "Bills that don’t match stationery", "Custom bill design + PDF share"],
                ["Service / job work", "Hours unbilled", "Time tracking → invoice"],
                ["CA desks (later)", "Messy client registers", "Export / books / GSTR-1 JSON"],
            ],
            [38 * mm, 55 * mm, 72 * mm],
        )
    )
    story.append(Spacer(1, 4 * mm))
    story.append(Paragraph("Commercial plans (list prices in product)", sty["h2"]))
    story.append(
        section_table(
            ["Plan", "Price", "Focus"],
            [
                ["Starter", "₹499 / mo", "Solo shop · quick bills · WhatsApp PDF · GSTR-1 JSON"],
                ["Growth", "₹1,499 / mo", "Collections · CSV match · recurring · staff · e-invoice payloads"],
                ["CA Desk", "₹3,999 / mo", "Multi-client path · affiliate option"],
                ["Pilot", "₹999 / 7 days", "Onboarding on real stationery and rates"],
            ],
            [35 * mm, 35 * mm, 95 * mm],
        )
    )
    story.append(PageBreak())

    # 3 Platform map
    story.append(Paragraph("3. Platform map — modules at a glance", sty["h1"]))
    story.append(hr())
    story.append(
        Paragraph(
            "Navigation is grouped into six areas. Everything under one business (owner) login. "
            "Staff logins see a reduced Sales surface only.",
            sty["body"],
        )
    )
    story.append(
        section_table(
            ["Area", "Screens / modules", "Job"],
            [
                ["Home", "Dashboard", "Sales, cash, GST risk on one screen; Export for CA"],
                [
                    "Sales",
                    "New bill · All invoices · Quotes · Delivery challans · Time · Recurring · Bill design",
                    "Create and manage outward documents",
                ],
                [
                    "Shop",
                    "Items & stock · Purchase bills · Godowns · Sales returns · Customers",
                    "Catalogue, inbound stock, parties",
                ],
                [
                    "Money",
                    "Collections · Payments received · Books · Reports · All events",
                    "Dues, receipts, accounting, audit",
                ],
                ["GST", "Compliance hub", "Readiness for GSTR / e-invoice / e-way"],
                ["Business", "Grow · Settings", "Insights from past bills; GSTIN & profile"],
            ],
            [28 * mm, 72 * mm, 65 * mm],
        )
    )
    story.append(Spacer(1, 3 * mm))
    story.append(Paragraph("Supporting surfaces (not always in the main nav)", sty["h2"]))
    story.append(
        bullets(
            [
                "<b>Share / Print PDF</b> — customer-facing bill and document PDFs",
                "<b>Pilot / Pricing / Register / Login</b> — acquisition and access",
                "<b>Smart invoice design editor</b> — rebuild letterhead geometry",
                "<b>Pay Safe / Trust</b> — related trust / advance-risk surfaces in the wider product family",
            ],
            sty,
        )
    )
    story.extend(maybe_image("03-dashboard.png", caption="Figure 2 — Dashboard (Home)", sty=sty))
    story.append(PageBreak())

    # 4 Linkage
    story.append(Paragraph("4. How modules link (end-to-end flows)", sty["h1"]))
    story.append(hr())
    story.append(
        Paragraph(
            "Ledgerly is not a set of isolated screens. Documents, stock, and money share one owner-scoped database. "
            "The important rule: <b>stock moves when goods move; money moves when a payment is recorded; "
            "books are derived from those facts.</b>",
            sty["body"],
        )
    )

    story.append(Paragraph("4.1 Goods sales chain", sty["h2"]))
    story.append(
        callout_box(
            "<b>Quote</b> → <b>Sales order</b> → <b>Delivery challan</b> → <b>Tax invoice</b><br/>"
            "• Quote: price offer only — stock does not move.<br/>"
            "• Order: commercial commitment; can reserve intent.<br/>"
            "• Challan: goods leave; marking delivered deducts stock once.<br/>"
            "• Invoice from challan (“bill what they kept”): no second stock deduction. "
            "Partial returns put quantity back before billing.",
            sty,
        )
    )
    story.append(Spacer(1, 3 * mm))
    story.append(Paragraph("4.2 Counter bill (shortcut path)", sty["h2"]))
    story.append(
        Paragraph(
            "New bill / Quick bill creates an invoice directly from catalogue items. "
            "On non-draft save, sold lines deduct stock. Optional “money received” at create time "
            "records that cash was taken at the counter. PDF / WhatsApp share follows.",
            sty["body"],
        )
    )
    story.append(Paragraph("4.3 Purchase → shelf → payable", sty["h2"]))
    story.append(
        Paragraph(
            "A posted purchase bill increases warehouse stock (FIFO cost layers), increases what is owed to the supplier, "
            "and later supplier payments reduce that balance from a named cash or bank account. "
            "Sales returns reverse shelf stock and apply credit against the related invoice where linked.",
            sty["body"],
        )
    )
    story.append(Paragraph("4.4 Money chain", sty["h2"]))
    story.append(
        Paragraph(
            "Open invoices appear in Collections (still due). Recording a customer payment posts into a money account "
            "(cash / bank) and updates amount received on the bill. Books rebuild journals: sales, COGS, AR/AP, "
            "customer payments, supplier payments, credit notes, challan cost. Reports summarise sales, dues, GST, "
            "and unbilled time for a period. All events consolidates an activity trail.",
            sty["body"],
        )
    )
    story.append(Paragraph("4.5 Service / time path", sty["h2"]))
    story.append(
        Paragraph(
            "Projects and tasks collect hours. “Invoice project” creates a normal sales invoice from unbilled time "
            "(hourly groups or fixed price) without touching shelf stock. That invoice then joins Collections and Books "
            "like any other bill.",
            sty["body"],
        )
    )
    story.append(Spacer(1, 2 * mm))
    story.append(
        section_table(
            ["From", "To", "Link"],
            [
                ["Catalogue item", "Invoice / quote / challan line", "Rate, unit, GST%, stock track flag"],
                ["Customer", "Invoice / quote / collections", "Autofill name, GSTIN, phone, history"],
                ["Challan", "Invoice", "Bill remaining qty; stock already moved"],
                ["Invoice", "Collections / payments", "Due = total − received"],
                ["Invoice", "Books", "AR, sales, tax, cash, COGS journals"],
                ["Purchase bill", "Stock + supplier balance", "Posted bill adds qty & payable"],
                ["Supplier payment", "Books + supplier balance", "Cash/bank out; AP down"],
                ["Time entries", "Invoice", "Billable hours become lines"],
                ["Any mutation", "Events", "Audit summary with actor"],
            ],
            [40 * mm, 45 * mm, 80 * mm],
        )
    )
    story.append(PageBreak())

    # 5 Sales
    story.append(Paragraph("5. Sales module in depth", sty["h1"]))
    story.append(hr())
    story.append(Paragraph("5.1 New bill / All invoices", sty["h2"]))
    story.append(
        bullets(
            [
                "Pick shop items; quantity scales from price per 1 kg / 1 L / 1 pc.",
                "GST split follows place of supply; HSN and rates from catalogue / last use.",
                "Statuses: draft → sent → paid / overdue / cancelled.",
                "Print / share PDF; duplicate; make recurring; promise-to-pay on the bill.",
                "Staff can raise bills within scoped permissions.",
            ],
            sty,
        )
    )
    story.extend(maybe_image("04-new-bill.png", caption="Figure 3 — New bill", sty=sty))
    story.append(Paragraph("5.2 Quotes & delivery challans", sty["h2"]))
    story.append(
        bullets(
            [
                "Quotes: draft → sent → accepted / declined. No stock movement.",
                "Accepted quote can become a sales order; order can become a challan.",
                "Challan purposes (sale / job work / etc.); draft then Mark delivered.",
                "Partial return of goods; then invoice only what remained with the customer.",
                "Print PDFs clearly labelled as not a tax invoice where appropriate.",
            ],
            sty,
        )
    )
    story.extend(maybe_image("06-quotes.png", width=160 * mm, caption="Figure 4 — Quotes", sty=sty))
    story.append(Paragraph("5.3 Recurring bills & bill design", sty["h2"]))
    story.append(
        Paragraph(
            "Recurring schedules prepare draft invoices for approval so stock is not deducted until approved. "
            "Bill design (Smart invoice) rebuilds the business letterhead so prints match existing stationery — "
            "a core differentiator versus template-locked competitors.",
            sty["body"],
        )
    )
    story.append(PageBreak())

    # 6 Shop
    story.append(Paragraph("6. Shop & inventory in depth", sty["h1"]))
    story.append(hr())
    story.append(
        bullets(
            [
                "<b>Items and stock</b> — catalogue with sale/purchase rates, GST%, units, track flag, warehouse qty.",
                "<b>Purchase bills</b> — vendor, lines, post → stock in + cost layers (oldest cost first on sale) + payable.",
                "<b>Godowns and counts</b> — warehouses, transfers, damage / theft / count adjustments with history.",
                "<b>Sales returns</b> — returned qty back on shelf; credit applied against the invoice.",
                "<b>Customers</b> — party master for autofill on the next bill.",
                "<b>Money accounts</b> — cash box and bank accounts used by payments and supplier pays.",
            ],
            sty,
        )
    )
    story.extend(maybe_image("08-products.png", caption="Figure 5 — Items and stock", sty=sty))
    story.extend(maybe_image("09-inventory.png", caption="Figure 6 — Purchase / inventory", sty=sty))
    story.append(PageBreak())

    # 7 Money
    story.append(Paragraph("7. Money, collections & books", sty["h1"]))
    story.append(hr())
    story.append(Paragraph("7.1 Collections", sty["h2"]))
    story.append(
        Paragraph(
            "Lists invoices that still have a balance. Supports reminders (WhatsApp-oriented), promise-to-pay dates, "
            "and bank/UPI CSV assist to suggest which statement lines match which open bills. "
            "This is the daily cash-chase cockpit.",
            sty["body"],
        )
    )
    story.extend(maybe_image("10-collections.png", caption="Figure 7 — Collections", sty=sty))
    story.append(Paragraph("7.2 Payments received", sty["h2"]))
    story.append(
        Paragraph(
            "Records customer receipts into a named money account with mode (cash / UPI / bank / cheque). "
            "Statement lines can be typed and matched to payments so the shop can confirm money actually landed. "
            "A fuller payment-proof model (split cash+online, gateway webhook confirmation, fee-aware bank match) "
            "is on the product path; recording and books already run on payment lines.",
            sty["body"],
        )
    )
    story.append(Paragraph("7.3 Books", sty["h2"]))
    story.append(
        Paragraph(
            "Period journals rebuild from operational documents. Debit always equals credit for the period view. "
            "Document kinds include sales bills, credit notes, purchase bills, supplier payments, customer payments, "
            "delivery challan cost movements, and stock adjustments. Account names include Sales, Inventory, "
            "Accounts Receivable / Payable, Output/Input GST, Cash / bank account names, COGS, etc.",
            sty["body"],
        )
    )
    story.extend(maybe_image("12-books.png", caption="Figure 8 — Books", sty=sty))
    story.append(PageBreak())

    # 8 GST
    story.append(Paragraph("8. GST & compliance", sty["h1"]))
    story.append(hr())
    story.append(
        bullets(
            [
                "GSTIN checksum validation on parties.",
                "Automatic CGST/SGST vs IGST based on place of supply.",
                "HSN/SAC on lines; taxable / tax / total stored on invoices.",
                "GSTR-1 oriented exports / sales register for the CA.",
                "Compliance hub shows readiness score and next habits to lock in.",
                "e-Invoice IRN and e-Way bill payloads can be prepared; live NIC filing uses per-business encrypted credentials when connected — treat live government filing as environment-dependent.",
            ],
            sty,
        )
    )
    story.append(
        callout_box(
            "<b>Operating stance:</b> Always keep books and bills truthful locally. "
            "Government API submission is an add-on of credentials and readiness — not a substitute for correct invoices.",
            sty,
        )
    )
    story.append(PageBreak())

    # 9 Time reports events
    story.append(Paragraph("9. Time, reports & activity", sty["h1"]))
    story.append(hr())
    story.append(Paragraph("9.1 Time tracking", sty["h2"]))
    story.append(
        Paragraph(
            "Work projects (hourly or fixed), tasks, time entries (capped sensibly per entry). "
            "Unbilled hours convert to an invoice. Useful for job work / professional services alongside goods trade.",
            sty["body"],
        )
    )
    story.append(Paragraph("9.2 Reports", sty["h2"]))
    story.append(
        Paragraph(
            "Period views (week / month / quarter / year): billed totals, open dues, supplier balances, "
            "output vs input GST snapshot, money received by account, unbilled time value.",
            sty["body"],
        )
    )
    story.append(Paragraph("9.3 All events", sty["h2"]))
    story.append(
        Paragraph(
            "Unified timeline from explicit activity events plus document creations (invoices, purchases, quotes, challans). "
            "Answers “what changed, and who did it?” for operational trust.",
            sty["body"],
        )
    )
    story.extend(maybe_image("13-reports.png", caption="Figure 9 — Reports", sty=sty))
    story.append(PageBreak())

    # 10 Architecture
    story.append(Paragraph("10. Access, settings & architecture", sty["h1"]))
    story.append(hr())
    story.append(Paragraph("10.1 Access model", sty["h2"]))
    story.append(
        section_table(
            ["Role surface", "Typical access"],
            [
                ["Owner / business login", "Full menus: Sales, Shop, Money, GST, Business, Dashboard"],
                ["Staff login", "Sales only — create and list invoices (scoped)"],
            ],
            [55 * mm, 110 * mm],
        )
    )
    story.append(Paragraph("10.2 Settings & Grow", sty["h2"]))
    story.append(
        Paragraph(
            "Business name, GSTIN, address, logo, GST API credentials (encrypted at rest with a platform key). "
            "Grow surfaces ideas derived from bills already raised.",
            sty["body"],
        )
    )
    story.append(Paragraph("10.3 Technical stack (for orientation)", sty["h2"]))
    story.append(
        bullets(
            [
                "<b>App:</b> Next.js (App Router) · React · TypeScript · Tailwind",
                "<b>Data:</b> PostgreSQL (Neon) via <font face='Courier'>pg</font>; SQL migrations + stored procedures for invoices",
                "<b>Auth:</b> JWT session cookie; permission checks on API routes",
                "<b>PDFs:</b> Playwright/Chromium render of print HTML",
                "<b>Secrets:</b> AES-GCM seal/open for per-tenant API credentials",
                "<b>Multi-tenant:</b> every business row is scoped by <font face='Courier'>owner_id</font>",
            ],
            sty,
        )
    )
    story.append(Paragraph("10.4 Core data objects (simplified)", sty["h2"]))
    story.append(
        section_table(
            ["Object", "Purpose"],
            [
                ["owners / users", "Tenant and logins"],
                ["invoices + lines", "Tax / cash-memo bills"],
                ["sales_quotes / orders / delivery_challans", "Pre-invoice sales documents"],
                ["catalog_items / warehouses / stock_moves / cost_layers", "Shop & costing"],
                ["suppliers / purchase_bills / supplier_payments", "Inbound procurement"],
                ["customers", "Buyer master"],
                ["money_accounts / customer_payments / bank_lines", "Cash & bank reality"],
                ["work_projects / time_entries", "Billable time"],
                ["activity_events", "Audit trail"],
            ],
            [75 * mm, 90 * mm],
        )
    )
    story.append(PageBreak())

    # 11 Readiness
    story.append(Paragraph("11. Current readiness & honest boundaries", sty["h1"]))
    story.append(hr())
    story.append(
        section_table(
            ["Capability", "Status", "Note"],
            [
                ["GST / cash-memo billing + PDF share", "Live", "Core counter path"],
                ["Custom bill design", "Live", "Stationery rebuild"],
                ["Quotes → challan → invoice", "Live", "Stock rules enforced"],
                ["Inventory & purchases", "Live", "FIFO cost layers"],
                ["Collections & payment recording", "Live", "Cash/UPI/bank/cheque"],
                ["Books & reports & events", "Live", "Debit = credit view"],
                ["Time → invoice", "Live", "Service path"],
                ["GST compliance cockpit / payloads", "Partial", "Live NIC filing needs credentials"],
                ["Razorpay auto-confirm + advanced bank proof", "In progress", "Design & migration started"],
                ["Deep CA multi-client desk", "Roadmap", "CA Desk plan positions this"],
            ],
            [58 * mm, 28 * mm, 79 * mm],
        )
    )
    story.append(Spacer(1, 4 * mm))
    story.append(
        Paragraph(
            "When presenting the platform externally, sell what is Live. Describe Partial and In progress as "
            "near-term depth — not as already shipping behaviour.",
            sty["body"],
        )
    )
    story.append(PageBreak())

    # 12 Walkthrough
    story.append(Paragraph("12. Suggested walkthrough path", sty["h1"]))
    story.append(hr())
    story.append(
        Paragraph(
            "A practical order to learn the live system (demo business is fine):",
            sty["body"],
        )
    )
    story.append(
        section_table(
            ["Step", "Open", "What to notice"],
            [
                ["1", "Dashboard", "Period filters, GST readiness, Export for CA"],
                ["2", "Items and stock", "Units priced per 1 kg / L / pc"],
                ["3", "New bill → save → print", "Totals, PDF, stock drop on send"],
                ["4", "Quotes → challan → deliver → bill kept", "No double stock hit"],
                ["5", "Purchase bill → post", "Stock up, supplier balance up"],
                ["6", "Collections → record payment", "Due shrinks; account named"],
                ["7", "Books + Reports", "Journals balance; period truth"],
                ["8", "Time → invoice project", "Service bill without shelf move"],
                ["9", "Events + Settings", "Audit trail; GSTIN / profile"],
            ],
            [18 * mm, 48 * mm, 99 * mm],
        )
    )
    story.append(Spacer(1, 6 * mm))
    story.append(Paragraph("Closing picture", sty["h2"]))
    story.append(
        callout_box(
            "Ledgerly is one loop: <b>catalogue → document → stock → due → payment → books</b>, "
            "with GST readiness and an audit trail around it. "
            "Sales documents (quote/challan/invoice) and Shop documents (purchase/return) feed Money. "
            "Money and stock facts feed Books and Reports. Nothing important should exist in only one screen.",
            sty,
        )
    )
    story.append(Spacer(1, 8 * mm))
    story.append(Paragraph("— End of overview —", sty["caption"]))

    # Write
    targets = []
    for p in (DESKTOP, ALT_DESKTOP, OUT_PROJECT):
        try:
            p.parent.mkdir(parents=True, exist_ok=True)
            targets.append(p)
        except Exception:
            pass
    # Prefer OneDrive Desktop
    primary = DESKTOP if DESKTOP.parent.exists() else (ALT_DESKTOP if ALT_DESKTOP.parent.exists() else OUT_PROJECT)

    doc = SimpleDocTemplate(
        str(primary),
        pagesize=A4,
        leftMargin=MARGIN,
        rightMargin=MARGIN,
        topMargin=18 * mm,
        bottomMargin=16 * mm,
        title="Ledgerly — Platform system overview",
        author="Ledgerly",
    )
    doc.build(story, onFirstPage=add_header_footer, onLaterPages=add_header_footer)

    # Mirror copies
    data = primary.read_bytes()
    for t in (OUT_PROJECT, DESKTOP, ALT_DESKTOP):
        if t == primary:
            continue
        try:
            if t.parent.exists():
                t.write_bytes(data)
        except Exception:
            pass

    print(f"Saved: {primary}")
    print(f"Bytes: {primary.stat().st_size}")


if __name__ == "__main__":
    build()
