import { dietDays } from "../../../lib/diet-plan"
import { NextResponse } from "next/server"
import Groq from "groq-sdk"
import { createClient } from "@supabase/supabase-js"
import { groqJson } from "../../../lib/groq-json"

export const runtime = "nodejs"

function getGroqClient() {
  const apiKey = process.env.GROQ_API_KEY
  if (!apiKey) throw new Error("GROQ_API_KEY is missing")
  return new Groq({ apiKey })
}

function getSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error("Supabase env vars missing")
  return createClient(url, key)
}

export async function POST(req: Request) {
  try {
    const { userId } = await req.json()
    if (!userId) {
      return NextResponse.json({ error: "userId required" }, { status: 400 })
    }

    const supabase = getSupabase()
    const groq = getGroqClient()

    // Verify the caller is the user they claim to be
    const authHeader = req.headers.get("Authorization")
    if (!authHeader?.startsWith("Bearer ")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    const token = authHeader.slice(7)
    const { data: { user: authUser }, error: authError } = await supabase.auth.getUser(token)
    if (authError || !authUser || authUser.id !== userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { data: planRow } = await supabase
      .from("workout_plans")
      .select("plan")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()

    if (!planRow?.plan) {
      return NextResponse.json(
        { error: "No plan found. Generate a fitness plan first." },
        { status: 404 }
      )
    }

    let dietPlan: unknown = null
    try {
      const parsed =
        typeof planRow.plan === "string" ? JSON.parse(planRow.plan) : planRow.plan
      dietPlan = (parsed as Record<string, unknown>)?.diet_plan ?? null
    } catch {
      return NextResponse.json({ error: "Invalid plan format" }, { status: 400 })
    }

    if (!dietPlan) {
      return NextResponse.json(
        { error: "No diet plan found in your current plan." },
        { status: 404 }
      )
    }

    // One line per meal per day: compact, and covers a weekly menu where every
    // day differs (older plans repeat one day, which dietDays expands to 7).
    const week = dietDays({ diet_plan: dietPlan })
      .map((d) => `${d.day}: ${d.meals.map((m) => `${m.name} = ${(m.items ?? []).map((i) => i.food).join(" + ") || "-"}`).join("; ")}`)
      .join("\n")

    const prompt = `You are a nutritionist. Based on the following 7-day meal plan, generate a smart weekly grocery list.

Meal plan (Monday to Sunday):
${week}

Rules:
- Organize items by category: Proteins, Vegetables, Fruits, Grains & Carbs, Dairy & Eggs, Nuts & Seeds, Pantry & Condiments
- Consolidate duplicate ingredients that appear across meals
- Estimate weekly quantities for exactly the meals listed (recipes: infer their main ingredients)
- Be specific and practical with quantities (e.g. "500g", "1 dozen", "2 cups", "1 bottle")
- Only include categories that have items

Return ONLY a valid JSON object with this exact structure, no extra text:
{
  "groceries": [
    {
      "category": "Proteins",
      "items": [
        { "name": "Chicken breast", "qty": "700g" },
        { "name": "Eggs", "qty": "12 pcs" }
      ]
    }
  ]
}`

    const content =
      (await groqJson(groq, {
        messages: [{ role: "user", content: prompt }],
        temperature: 0.3,
        maxTokens: 4000,
      })) || "{}"

    let result: { groceries?: unknown[] }
    try {
      result = JSON.parse(content)
    } catch {
      return NextResponse.json(
        { error: "Failed to parse grocery list from AI" },
        { status: 500 }
      )
    }

    if (!result.groceries) {
      return NextResponse.json(
        { error: "Unexpected AI response format" },
        { status: 500 }
      )
    }

    return NextResponse.json(result)
  } catch (err: unknown) {
    // Log the provider error; never show raw API payloads to the user.
    console.error("GROCERY LIST ERROR:", err)
    return NextResponse.json(
      { error: "Couldn't build your grocery list right now. Please try again." },
      { status: 500 }
    )
  }
}
