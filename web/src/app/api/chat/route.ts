import { NextResponse } from "next/server"
import Groq from "groq-sdk"
import { createClient } from "@supabase/supabase-js"
import { GROQ_MODEL } from "../../../lib/groq-model"
import { groqJson, reasoningOptions } from "../../../lib/groq-json"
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

/**
 * What the LLM needs to edit, and nothing more: dish names with calories and
 * macros, and exercises with sets and reps. Ingredients, sugar, sodium, recipe
 * ids, swap options and ML metadata stay on the server and are restored by
 * mergeEdit.
 *
 * Until 2026-12-09 the whole weekly menu went to Groq with every ingredient
 * list (~14k characters for the menu alone), and "Modify with AI" failed with
 * 413 "Request too large ... Limit 8000, Requested 9368" on the free tier.
 */
function editablePlan(plan: any) {
  const diet = plan?.diet_plan ?? {}
  const days = Array.isArray(diet.days) && diet.days.length > 0 ? diet.days : null
  const compactMeals = (meals: any[]) =>
    (meals ?? []).map((m: any) => ({
      name: m?.name,
      items: (m?.items ?? []).map((i: any) => ({
        food: i?.food,
        calories: i?.calories,
        protein: i?.protein,
        ...(i?.carbs != null ? { carbs: i.carbs } : {}),
        ...(i?.fat != null ? { fat: i.fat } : {}),
      })),
    }))
  return {
    diet_plan: days
      ? { days: days.map((d: any) => ({ day: d?.day, meals: compactMeals(d?.meals) })) }
      : { meals: compactMeals(diet.meals ?? []) },
    workout_plan: (plan?.workout_plan ?? []).map((d: any) => ({
      day: d?.day,
      type: d?.type,
      exercises: (d?.exercises ?? []).map((e: any) => ({ name: e?.name, sets: e?.sets, reps: e?.reps })),
    })),
  }
}

const foodKey = (value: unknown) => String(value ?? "").trim().toLowerCase()

/** An edited item keeps the original dish's details (ingredients, recipe id, ...) when it is still that dish. */
function restoreItemDetails(base: any, meals: any[]) {
  const originals = new Map<string, any>()
  for (const d of base?.diet_plan?.days ?? [{ meals: base?.diet_plan?.meals ?? [] }]) {
    for (const m of d?.meals ?? []) for (const i of m?.items ?? []) if (i?.food) originals.set(foodKey(i.food), i)
  }
  return meals.map((m: any) => ({
    ...m,
    items: (m?.items ?? []).map((i: any) => {
      const original = originals.get(foodKey(i?.food))
      return original ? { ...original, ...i } : i
    }),
  }))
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
  // Meal by meal: a meal the LLM returned replaces the meal of the same name,
  // a new name is added, and every meal it left out stays as it was. Until
  // 2026-12-09 a returned day replaced the whole day, so "add ragi mudde"
  // (the LLM sent back breakfast only) deleted every lunch and dinner.
  const mergeMeals = (original: any[], edits: any[]) => {
    const fixed = checkIds(restoreItemDetails(base, edits))
    const byName = new Map(fixed.map((m: any) => [foodKey(m?.name), m]))
    const out = (original ?? []).map((m: any) => byName.get(foodKey(m?.name)) ?? m)
    for (const m of fixed) if (!(original ?? []).some((o: any) => foodKey(o?.name) === foodKey(m?.name))) out.push(m)
    return out
  }
  const baseDays: any[] = Array.isArray(base.diet_plan?.days) ? base.diet_plan.days : []
  const diet_plan = editedDays && baseDays.length > 0
    ? {
        ...dietRest,
        days: baseDays.map((d: any, idx: number) => {
          const edit = editedDays.find((e: any) => foodKey(e?.day) === foodKey(d?.day)) ?? (editedDays.length === baseDays.length ? editedDays[idx] : null)
          return edit ? { ...d, meals: mergeMeals(d?.meals ?? [], edit?.meals ?? []) } : d
        }),
      }
    : editedDays
      ? { ...dietRest, days: editedDays.map((d: any) => ({ ...d, meals: checkIds(restoreItemDetails(base, d?.meals ?? [])) })) }
      : editedMeals
        ? { ...dietRest, meals: mergeMeals(base.diet_plan?.meals ?? [], editedMeals) }
        : base.diet_plan
  // Exercises keep any extra fields they had, matched by name within the day.
  const editedWorkout = Array.isArray(edited?.workout_plan) && edited.workout_plan.length > 0 ? edited.workout_plan : null
  const workout_plan = editedWorkout
    ? editedWorkout.map((d: any, idx: number) => {
        const old = (base.workout_plan ?? [])[idx]
        const byName = new Map<string, any>((old?.exercises ?? []).map((e: any) => [foodKey(e?.name), e]))
        return {
          ...(old ?? {}),
          ...d,
          exercises: (d?.exercises ?? []).map((e: any) => ({ ...(byName.get(foodKey(e?.name)) ?? {}), ...e })),
        }
      })
    : base.workout_plan
  return {
    ...base,
    workout_plan,
    diet_plan,
  }
}

/**
 * Items the LLM added without numbers ("Ragi Mudde 0 kcal") get one estimate
 * per dish from a small JSON call, scaled to the portion in the name. Items
 * that already have calories are left alone. Never throws.
 */
async function fillMissingNutrition(groq: Groq, plan: any) {
  const days: any[] = Array.isArray(plan?.diet_plan?.days) ? plan.diet_plan.days : [{ meals: plan?.diet_plan?.meals ?? [] }]
  const missing = new Map<string, any[]>()
  for (const d of days) for (const m of d?.meals ?? []) for (const i of m?.items ?? []) {
    if (i?.food && !(Number(i?.calories) > 0)) missing.set(foodKey(i.food), [...(missing.get(foodKey(i.food)) ?? []), i])
  }
  if (missing.size === 0) return
  try {
    const foods = Array.from(missing.values()).map((items) => String(items[0].food)).slice(0, 12)
    const raw = await groqJson(groq, {
      maxTokens: 800,
      temperature: 0.2,
      messages: [
        {
          role: "user",
          content:
            "Estimate nutrition for each food for the portion in its name (a typical single Indian serving if none is given). " +
            'Return JSON {"items": [{"food": "<exact name as given>", "calories": n, "protein": n, "carbs": n, "fat": n}]}, grams for macros.\n' +
            foods.map((f) => `- ${f}`).join("\n"),
        },
      ],
    })
    const estimates: any[] = extractJson(raw)?.items ?? []
    for (const e of estimates) {
      for (const item of missing.get(foodKey(e?.food)) ?? []) {
        for (const k of ["calories", "protein", "carbs", "fat"]) {
          const v = Math.round(Number(e?.[k]))
          if (Number.isFinite(v) && v >= 0) item[k] = v
        }
        item.notes = "AI estimate"
      }
    }
  } catch (err: any) {
    console.warn(`[chat] nutrition estimate failed: ${String(err?.message ?? err).slice(0, 200)}`)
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
Change only what the user asked for.
Return ONLY the top-level keys you change: "workout_plan" for workout edits, "diet_plan" for meal edits, both only if both change. Omitted keys stay as they are.
When you return workout_plan, return every day, unchanged days copied as they are.
When you return diet_plan and the current plan has "days" (a different menu for each weekday), return diet_plan.days with all 7 days and apply the change to every day it concerns; otherwise return diet_plan.meals. You may return only the meals you change in each day; meals you leave out stay as they are. Keep each dish's exact name unless you replace the dish.
Every food item you add or change must have realistic numbers for its portion: calories, protein, carbs and fat (grams), never 0. Put the portion in the name, e.g. "Ragi Mudde (2 balls)". Prefer foods easily available in India.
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

    let completion
    try {
      completion = await groq.chat.completions.create({
        model: GROQ_MODEL,
        messages: messages as any,
        temperature: 0.5,
        max_tokens: 6000,
        response_format: { type: "json_object" },
        ...reasoningOptions(GROQ_MODEL),
      })
    } catch (err: any) {
      // Groq's free tier allows 8,000 tokens a minute; say so plainly instead
      // of showing the raw provider error.
      if (err?.status === 413 || err?.status === 429) {
        console.warn(`[chat] Groq limit: ${String(err?.message ?? err).slice(0, 200)}`)
        return NextResponse.json(
          { error: "The AI is busy right now (free-tier limit). Wait about a minute and try again." },
          { status: 429 }
        )
      }
      throw err
    }

    const raw = completion.choices[0]?.message?.content?.trim()

    if (!raw) {
      throw new Error("No response from AI")
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("weight, injuries")
      .eq("id", authUser.id)
      .maybeSingle()
    const merged = mergeEdit(currentPlan, extractJson(raw))
    await fillMissingNutrition(groq, merged)
    const plan = enforcePlanRules(merged, profile)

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