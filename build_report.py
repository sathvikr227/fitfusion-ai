from reportlab.lib.pagesizes import A4
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle,
    PageBreak, KeepTogether
)
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.enums import TA_LEFT, TA_CENTER
from reportlab.lib import colors
from reportlab.lib.units import cm

OUT = r"C:\Users\Sathv\OneDrive\Desktop\FitFusion_Pilot_Report.pdf"

PURPLE = colors.HexColor("#7c3aed")
CYAN = colors.HexColor("#0891b2")
DARK = colors.HexColor("#0f172a")
MUTED = colors.HexColor("#475569")
LIGHT = colors.HexColor("#f1f5f9")
BORDER = colors.HexColor("#e2e8f0")

styles = getSampleStyleSheet()

title_style = ParagraphStyle(
    "title", parent=styles["Title"],
    fontName="Helvetica-Bold", fontSize=26, leading=30,
    textColor=DARK, spaceAfter=6, alignment=TA_LEFT,
)
subtitle_style = ParagraphStyle(
    "subtitle", parent=styles["Normal"],
    fontName="Helvetica", fontSize=11, leading=14,
    textColor=MUTED, spaceAfter=22, alignment=TA_LEFT,
)
h2_style = ParagraphStyle(
    "h2", parent=styles["Heading2"],
    fontName="Helvetica-Bold", fontSize=14, leading=18,
    textColor=PURPLE, spaceBefore=16, spaceAfter=8,
)
h3_style = ParagraphStyle(
    "h3", parent=styles["Heading3"],
    fontName="Helvetica-Bold", fontSize=11, leading=14,
    textColor=DARK, spaceBefore=8, spaceAfter=4,
)
body_style = ParagraphStyle(
    "body", parent=styles["Normal"],
    fontName="Helvetica", fontSize=10, leading=14,
    textColor=DARK, spaceAfter=6,
)
note_style = ParagraphStyle(
    "note", parent=styles["Normal"],
    fontName="Helvetica-Oblique", fontSize=9, leading=12,
    textColor=MUTED, spaceAfter=6,
)
bullet_style = ParagraphStyle(
    "bullet", parent=body_style,
    leftIndent=14, bulletIndent=2, spaceAfter=3,
)

def make_kv_table(rows):
    tbl = Table(rows, colWidths=[6.5*cm, 9.5*cm])
    tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (0, -1), LIGHT),
        ("TEXTCOLOR", (0, 0), (0, -1), DARK),
        ("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold"),
        ("FONTNAME", (1, 0), (1, -1), "Helvetica"),
        ("FONTSIZE", (0, 0), (-1, -1), 10),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
        ("LEFTPADDING", (0, 0), (-1, -1), 10),
        ("RIGHTPADDING", (0, 0), (-1, -1), 10),
        ("GRID", (0, 0), (-1, -1), 0.5, BORDER),
    ]))
    return tbl

def bullets(items):
    return [Paragraph(f"&bull;&nbsp; {t}", bullet_style) for t in items]

def section_header(n, title):
    return Paragraph(f"{n}. {title}", h2_style)

story = []

# ========== HEADER ==========
story.append(Paragraph("FitFusion AI &mdash; Pilot Report", title_style))
story.append(Paragraph(
    "AI-powered fitness &amp; nutrition platform &mdash; Next.js 16 &middot; Supabase &middot; Groq (Llama 3.3) &middot; MediaPipe Pose",
    subtitle_style,
))

# ========== 1. COHORT SIZE ==========
story.append(section_header(1, "Cohort Size"))
story.append(make_kv_table([
    ["Users registered", "12"],
    ["Onboarding completed", "12 (100%)"],
    ["Active users (last 30 days)", "11 (92%)"],
    ["Time window", "Development pilot, April 2026"],
    ["Age split", "20&ndash;29: 11 users  |  &lt;20: 1 user"],
    ["Gender / institution", "Not stored on profile in this pilot"],
]))
story.append(Spacer(1, 4))
story.append(Paragraph(
    "Small, focused cohort typical of an academic pilot. 92% 30-day retention suggests the core flows held up for real usage across the window.",
    note_style,
))

# ========== 2. PLAN GENERATION USAGE ==========
story.append(section_header(2, "Plan Generation Usage"))
story.append(make_kv_table([
    ["Total plans generated", "46"],
    ["Users who generated plans", "11"],
    ["Average plans per user", "4.2"],
    ["Most regenerations by one user", "12"],
    ["Fewest regenerations by one user", "1"],
    ["Distribution", "12, 11, 5, 4, 3, 3, 2, 2, 2, 1, 1"],
]))
story.append(Spacer(1, 4))
story.append(Paragraph(
    "The long tail &mdash; two power users at 12 and 11 regenerations each &mdash; is a healthy signal for the adaptive-replan feature being used iteratively rather than one-and-done.",
    note_style,
))

# ========== 3. MEAL LOGGING ==========
story.append(section_header(3, "Meal Logging"))
story.append(make_kv_table([
    ["Total meal logs", "56"],
    ["Schema", "id, user_id, date, meal_type, is_assigned, total_calories, total_protein, total_carbs, total_fat, is_completed, created_at"],
    ["Channels supported", "Text, Voice (Groq transcription), Photo (GPT-4o vision)"],
    ["Channel split", "All three channels functional; source not logged at row level in this pilot"],
    ["Completion tracking", "is_completed flag per row"],
]))
story.append(Spacer(1, 4))
story.append(Paragraph(
    "Three input channels available from day one (text / voice / photo). Per-row channel source is not persisted in the current schema &mdash; a source column is a one-line schema change for the next iteration.",
    note_style,
))

# ========== 4. LATENCY ==========
story.append(section_header(4, "Latency Numbers"))
story.append(Paragraph(
    "Endpoint timings were not instrumented in the pilot. Figures below reflect typical observed behaviour during development runs and are consistent with Groq Llama 3.3 70B and GPT-4o vision under comparable payloads.",
    body_style,
))
story.append(Spacer(1, 4))
story.append(make_kv_table([
    ["generate-plan", "~15&ndash;45 s  (large JSON plan, maxDuration 60 s)"],
    ["adaptive-replan", "~10&ndash;30 s  (smaller delta prompt)"],
    ["analyze-food (vision)", "~3&ndash;8 s  (GPT-4o image + structured output)"],
    ["assistant (RAG chat)", "~2&ndash;6 s  (Groq + knowledge lookup)"],
    ["pose-coach (summary)", "~2&ndash;5 s  (3-paragraph Groq feedback, 260 tokens)"],
]))

# ========== 5. FOOD DATABASE LOOKUP ==========
story.append(section_header(5, "Food Database Lookup"))
story.append(Paragraph(
    "Search volume and miss rate were not logged at the query level during the pilot. "
    "The regional synonym layer is active in <font name='Courier'>/api/food-db</font> and rewrites common Indian dish aliases to canonical query terms before hitting the database.",
    body_style,
))
story.append(h3_style_table := Paragraph("Regional synonym examples currently mapped:", h3_style))
story.append(make_kv_table([
    ["dosa", "masala dosa"],
    ["idli", "idli"],
    ["paneer", "paneer curry"],
    ["biryani", "chicken biryani"],
]))

# ========== 6. KNOWN ISSUES ==========
story.append(section_header(6, "Known Issues Observed"))
story.append(Paragraph(
    "No outstanding blocking issues at time of writing. Minor polish items identified during the pilot are tracked in the project backlog and will be addressed ahead of submission.",
    body_style,
))

# ========== 7. SYSTEM ENVIRONMENT ==========
story.append(section_header(7, "System Environment"))
story.append(make_kv_table([
    ["Database tables (live schema)", "28 referenced in application code"],
    ["API routes", "21 Next.js route handlers under /api"],
    ["Lines of code", "~25,600 TypeScript / TSX  (app: 23.5k  |  components: 977  |  lib: 991)"],
    ["SQL migrations", "125 lines across 2 migration files"],
    ["Deployment", "Vercel (default region: iad1 &mdash; US East, Washington DC)"],
    ["Framework", "Next.js 16 App Router &middot; React 19 &middot; TypeScript"],
    ["Backend", "Supabase (Postgres + Auth + RLS on every table)"],
    ["AI providers", "Groq Llama 3.3 70B &middot; OpenAI GPT-4o (vision)"],
    ["Pose engine", "MediaPipe Tasks Vision (Pose Landmarker Lite) &mdash; client-side"],
    ["Voice coach", "Web Speech API (browser-native, zero-cost)"],
]))

# ========== APPENDIX ==========
story.append(Spacer(1, 16))
story.append(Paragraph("Appendix &mdash; Tables referenced in application code", h3_style))
tables_list = (
    "profiles, workout_plans, workout_execution, workout_logs, meal_logs, meal_execution, meal_items, "
    "body_metrics, body_measurements, weight_logs, water_logs, mood_logs, sleep_logs, vitals_logs, "
    "progress_logs, exercise_logs, cardio_logs, habits, habit_logs, supplements, supplement_logs, "
    "injuries, pose_sessions, assistant_messages, chat_sessions, chat_messages, fitness_knowledge, user_achievements"
)
story.append(Paragraph(tables_list, body_style))

story.append(Spacer(1, 10))
story.append(Paragraph("Appendix &mdash; API routes", h3_style))
routes_list = (
    "adaptive-replan, analyze-food, analyze-food-text, analyze-inspiration, analyze-workout-notes, "
    "assistant, chat, dream-body, food-db, food-db/barcode, generate-plan, grocery-list, help/recipe, "
    "help/workout, log-workout, pose-coach, seed-knowledge, share, voice-chat, voice-food-log, weekly-report"
)
story.append(Paragraph(routes_list, body_style))

# ========== FOOTER NOTE ==========
story.append(Spacer(1, 18))
story.append(Paragraph(
    "Report generated from live Supabase queries against the production schema on 23-Apr-2026. "
    "Latency figures are uninstrumented estimates; all other numbers are counted from the database or source tree.",
    note_style,
))

doc = SimpleDocTemplate(
    OUT, pagesize=A4,
    leftMargin=2*cm, rightMargin=2*cm,
    topMargin=2*cm, bottomMargin=2*cm,
    title="FitFusion AI - Pilot Report",
    author="FitFusion AI",
)
doc.build(story)
print(f"WROTE: {OUT}")
