import { NextResponse } from "next/server"
import { FatSecretError, fatsecretGet } from "../../../lib/fatsecret"

export const runtime = "nodejs"

// NORMALIZE INDIAN FOOD SEARCH
function normalizeQuery(food: string) {
  const map: Record<string, string> = {
    dosa: "masala dosa",
    idli: "idli",
    roti: "chapati",
    chapati: "chapati",
    paneer: "paneer curry",
    biryani: "chicken biryani",
    rice: "white rice",
    dal: "dal curry",
  }

  const lower = food.toLowerCase()

  for (const key in map) {
    if (lower.includes(key)) {
      return map[key]
    }
  }

  return food
}

// SMART MATCHING
function scoreFoodMatch(name: string, query: string) {
  const n = name.toLowerCase()
  const q = query.toLowerCase()

  if (n === q) return 100
  if (n.includes(q)) return 80
  if (q.split(" ").every((w) => n.includes(w))) return 60
  return 10
}

export async function POST(req: Request) {
  try {
    const { food } = await req.json()

    if (!food) {
      return NextResponse.json({ error: "Food required" }, { status: 400 })
    }

    // USE NORMALIZED QUERY
    const query = normalizeQuery(food)

    // SEARCH TOP RESULTS
    const searchData = await fatsecretGet("foods/search/v1", { search_expression: query, max_results: "10" })
    const rawFoods = searchData.foods?.food
    const foods = Array.isArray(rawFoods) ? rawFoods : rawFoods ? [rawFoods] : []

    if (!foods.length) {
      return NextResponse.json({ error: "Food not found" }, { status: 404 })
    }

    // PICK BEST MATCH (NOT RANDOM)
    const bestFood = foods.sort(
      (a: any, b: any) =>
        scoreFoodMatch(b.food_name, query) -
        scoreFoodMatch(a.food_name, query)
    )[0]

    // GET DETAILS
    const detailsData = await fatsecretGet("food/v5", { food_id: String(bestFood.food_id) })
    // FatSecret returns serving as array when multiple exist, or plain object when only one
    const rawServing = detailsData.food?.servings?.serving
    const serving = Array.isArray(rawServing) ? rawServing[0] : rawServing

    return NextResponse.json({
      food: bestFood.food_name,
      quantity: serving?.serving_description || "1 serving",
      calories: Number(serving?.calories) || 0,
      protein: Number(serving?.protein) || 0,
      carbs: Number(serving?.carbohydrate) || 0,
      fat: Number(serving?.fat) || 0,
      source: "database",
    })
  } catch (e: any) {
    // Logged loudly: code 21 means this server's IP is not whitelisted.
    console.error(`[food-db] ${e?.message ?? e}`)
    const status = e instanceof FatSecretError ? 502 : 500
    return NextResponse.json({ error: e?.message ?? "Lookup failed" }, { status })
  }
}