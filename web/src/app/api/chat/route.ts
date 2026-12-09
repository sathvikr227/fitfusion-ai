import { NextResponse } from "next/server"
import Groq from "groq-sdk"
import { createClient } from "@supabase/supabase-js"
import { GROQ_MODEL } from "../../../lib/groq-model"
import { calculateWorkoutCalories, estimateExerciseDurationMinutes, type LoggedExercise } from "../../../lib/calories"
import { applyInjuryAdjustments, painGroupsFromText, type PlanDay } from "../../../lib/ml-service/injury-rules"
import { injuryListFromProfile } from "../../../lib/ml-service/profile"
import { isRestDay } from "../../../lib/plan-structure"

/**
 * The LLM edits exercises but copies the old burn figures, so "Modify with AI"
 * left the plan's calories stale. Recompute each day from its exercises (MET x
 * body weight x estimated minutes), and strip anything that loads an area the
 * profile lists as injured: the edit request must not bypass that constraint.
 */
type ChatPlan = {
  workout_plan?: PlanDay[]
  diet_plan?: { meals?: Array<{ total_calories?: unknown }>; [key: string]: unknown }
  [key: string]: unknown
}

function enforcePlanRules(plan: ChatPlan, profile: { weight?: unknown; injuries?: string | null } | null) {
  if (!plan || !Array.isArray(plan.workout_plan)) return plan
  const bodyWeight = Number(profile?.weight)
  const weightKg = bodyWeight > 0 ? bodyWeight : 70
  const groups = painGroupsFromText("", injuryListFromProfile(profile ?? {}))
  const stripped = applyInjuryAdjustments(plan.workout_plan, groups, { addRestDay: false }).workoutPlan
  const workout_plan = stripped.map((day) => {
    const exercises = Array.isArray(day?.exercises) ? day.exercises : []
    const burn = isRestDay(day)
      ? 0
      : exercises.reduce(
          (sum, ex) =>
            sum + calculateWorkoutCalories(weightKg, estimateExerciseDurationMinutes(ex as LoggedExercise), String(ex?.name ?? "")),
          0
        )
    return { ...day, estimated_calories_burned: Math.round(burn) }
  })

  return { ...plan, workout_plan, diet_plan: recomputeDiet(plan.diet_plan) }
}

type ChatMeal = { total_calories?: unknown; items?: Array<{ calories?: unknown }> }
type ChatDay = { day?: string; meals?: ChatMeal[]; daily_total_calories?: unknown }

function mealKcal(meal: ChatMeal) {
  const fromItems = (meal?.items ?? []).reduce((s, i) => s + (Number(i?.calories) || 0), 0)
  return fromItems > 0 ? fromItems : Number(meal?.total_calories) || 0
}

/** Meal and day totals from the items, so edited meals never keep stale numbers. */
function recomputeDiet(diet: ChatPlan["diet_plan"]) {
  if (!diet || typeof diet !== "object") return diet
  const fixMeals = (meals: ChatMeal[]) => meals.map((m) => ({ ...m, total_calories: Math.round(mealKcal(m)) }))
  const days = Array.isArray(diet.days) ? (diet.days as ChatDay[]).filter((d) => Array.isArray(d?.meals)) : []
  if (days.length > 0) {
    const fixedDays = days.map((d) => {
      const meals = fixMeals(d.meals ?? [])
      return { ...d, meals, daily_total_calories: meals.reduce((s, m) => s + m.total_calories, 0) }
    })
    return {
      ...diet,
      days: fixedDays,
      meals: fixedDays[0].meals,
      daily_total_calories: Math.round(fixedDays.reduce((s, d) => s + d.daily_total_calories, 0) / fixedDays.length),
    }
  }
  const meals = Array.isArray(diet.meals) ? fixMeals(diet.meals as ChatMeal[]) : null
  return meals ? { ...diet, meals, daily_total_calories: meals.reduce((s, m) => s + m.total_calories, 0) } : diet
}

/** What the LLM needs to edit: meals and workouts, without swap options or ML metadata. */
function editablePlan(plan: any) {
  const diet = plan?.diet_plan ?? {}
  const days = Array.isArray(diet.days) && diet.days.length > 0 ? diet.days : null
  return {
    diet_plan: days ? { days } : { meals: diet.meals ?? [] },
    workout_plan: plan?.workout_plan ?? [],
  }
}

/**
 * The LLM returns only meals and workouts; keep everything else the plan had
 * (metrics, ML metadata, preferences, swap options). If the plan had a weekly
 * menu and the LLM answered with a single day, that day applies to all 7.
 */
function mergeEdit(current: any, edited: any) {
  const base = current && typeof current === "object" ? current : {}
  const diet = edited?.diet_plan && typeof edited.diet_plan === "object" ? edited.diet_plan : {}
  const editedDays = Array.isArray(diet.days) && diet.days.length > 0 ? diet.days : null
  const editedMeals = Array.isArray(diet.meals) && diet.meals.length > 0 ? diet.meals : null
  const { days: _oldDays, meals: _oldMeals, ...dietRest } = base.diet_plan ?? {}
  // An item keeps its recipe_id only while it is still that recipe: the LLM
  // copies ids onto dishes it renamed, which would credit the wrong recipe in
  // the recommender's meal history.
  const recipeNames = new Map<number, string>()
  for (const list of Object.values((base.diet_plan?.options ?? {}) as Record<string, Array<{ recipe_id?: number; food?: string }>>)) {
    for (const o of list ?? []) if (o?.recipe_id) recipeNames.set(o.recipe_id, String(o.food ?? "").toLowerCase())
  }
  for (const d of base.diet_plan?.days ?? [{ meals: base.diet_plan?.meals ?? [] }]) {
    for (const m of d?.meals ?? []) for (const i of m?.items ?? []) if (i?.recipe_id) recipeNames.set(i.recipe_id, String(i.food ?? "").toLowerCase())
  }
  const checkIds = (meals: any[]) =>
    meals.map((m) => ({
      ...m,
      items: (m?.items ?? []).map((i: any) => {
        if (!i?.recipe_id || recipeNames.get(i.recipe_id) === String(i.food ?? "").toLowerCase()) return i
        const { recipe_id: _stale, ...rest } = i
        return rest
      }),
    }))
  const diet_plan = editedDays
    ? { ...dietRest, days: editedDays.map((d: any) => ({ ...d, meals: checkIds(d?.meals ?? []) })) }
    : editedMeals
      ? { ...dietRest, meals: checkIds(editedMeals) }
      : base.diet_plan
  return {
    ...base,
    workout_plan: Array.isArray(edited?.workout_plan) && edited.workout_plan.length > 0 ? edited.workout_plan : base.workout_plan,
    diet_plan,
  }
}

export const runtime = "nodejs"

function getGroqClient() {
  const apiKey = process.env.GROQ_API_KEY
  if (!apiKey) throw new Error("GROQ_API_KEY is missing")
  return new Groq({ apiKey })
}

function getSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error("Supabase environment variables are missing")
  return createClient(url, key)
}

function extractJson(text: string) {
  const cleaned = text
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")

  const firstBrace = cleaned.indexOf("{")
  const lastBrace = cleaned.lastIndexOf("}")

  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error("AI response does not contain valid JSON")
  }

  const jsonText = cleaned.slice(firstBrace, lastBrace + 1)
  try {
    return JSON.parse(jsonText)
  } catch {
    throw new Error("AI response JSON could not be parsed")
  }
}

export async function POST(req: Request) {
  try {
    const groq = getGroqClient()
    const supabase = getSupabase()

    const { message, currentPlan, sessionId } = await req.json()

    if (!message || !currentPlan) {
      return NextResponse.json({ error: "Missing fields" }, { status: 400 })
    }

    // Verify caller is authenticated
    const authHeader = req.headers.get("Authorization")
    if (!authHeader?.startsWith("Bearer ")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    const token = authHeader.replace("Bearer ", "")
    const { data: { user: authUser }, error: authError } = await supabase.auth.getUser(token)
    if (authError || !authUser) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const validSessionId = sessionId || null

    let history: Array<{ role: "user" | "assistant" | "system"; content: string }> =
      []
    let userId: string | null = null

    if (validSessionId) {
      const { data: session, error: sessionError } = await supabase
        .from("chat_sessions")
        .select("id, user_id")
        .eq("id", validSessionId)
        .maybeSingle()

      // A session id alone must not expose another user's chat history.
      if (sessionError || !session || session.user_id !== authUser.id) {
        return NextResponse.json(
          { error: "Chat session not found" },
          { status: 404 }
        )
      }

      userId = session.user_id

      const { data: historyData, error: historyError } = await supabase
        .from("chat_messages")
        .select("role, content")
        .eq("session_id", validSessionId)
        .order("created_at", { ascending: true })

      if (historyError) {
        console.warn("Chat history fetch warning:", historyError)
      }

      // Only the user's recent requests: assistant turns are whole plan JSONs,
      // and the current plan is sent anyway. Sending every past plan grew the
      // prompt without bound until Groq rejected it.
      history = (historyData || [])
        .filter((msg: any) => msg.role === "user")
        .slice(-6)
        .map((msg: any) => ({ role: "user" as const, content: String(msg.content ?? "") }))
    }

    const messages: Array<{
      role: "user" | "assistant" | "system"
      content: string
    }> = [
      {
        role: "system",
        content: `
You are a professional AI fitness coach.
You must modify the existing plan based on the user's request.
Return STRICT JSON ONLY, no markdown, no explanation, no extra text.
Change only what the user asked for; copy everything else unchanged.
If the current plan's diet_plan has "days" (a different menu for each weekday), return diet_plan.days with all 7 days and apply the change to every day it concerns; otherwise return diet_plan.meals.
Keep every workout day's exercise count unless the user asks to add or remove exercises.
Use exactly this structure:
{
  "diet_plan": {
    "meals": [
      {
        "name": "Breakfast",
        "items": [
          { "food": "Eggs", "calories": 200, "protein": 20 }
        ],
        "total_calories": 300
      }
    ],
    "daily_total_calories": 1800
  },
  "workout_plan": [
    {
      "day": "Monday",
      "type": "Chest",
      "exercises": [
        { "name": "Bench Press", "sets": 3, "reps": 10 }
      ],
      "estimated_calories_burned": 350
    }
  ]
}
        `.trim(),
      },
      {
        role: "user",
        content: `CURRENT PLAN:\n${JSON.stringify(editablePlan(currentPlan))}`,
      },
      ...history,
      {
        role: "user",
        content: message,
      },
    ]

    const completion = await groq.chat.completions.create({
      model: GROQ_MODEL,
      messages: messages as any,
      temperature: 0.5,
      max_tokens: 12000,
      response_format: { type: "json_object" },
    })

    const raw = completion.choices[0]?.message?.content?.trim()

    if (!raw) {
      throw new Error("No response from AI")
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("weight, injuries")
      .eq("id", authUser.id)
      .maybeSingle()
    const plan = enforcePlanRules(mergeEdit(currentPlan, extractJson(raw)), profile)

    // Note: plan persistence to workout_plans is handled by the client (dashboard)
    // to avoid double writes. We only persist the chat messages here.

    if (validSessionId) {
      const { error: saveChatError } = await supabase
        .from("chat_messages")
        .insert([
          {
            session_id: validSessionId,
            role: "user",
            content: message,
          },
          {
            session_id: validSessionId,
            role: "assistant",
            content: JSON.stringify(plan),
          },
        ])

      if (saveChatError) {
        console.warn("Chat save warning:", saveChatError)
      }
    }

    return NextResponse.json({ plan, sessionId: validSessionId })
  } catch (error: any) {
    console.error("CHAT ERROR:", error)
    return NextResponse.json(
      { error: error.message || "Failed to process chat" },
      { status: 500 }
    )
  }
}