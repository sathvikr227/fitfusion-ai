// Turns per-meal recipe recommendations into a 7-day menu.
//
// Two goals, both deterministic:
//   1. Variety — within a meal slot, no dish word ("pancakes", "lasagna")
//      appears on more than two days when the options allow it.
//   2. Even days — every day lands close to the calorie target. Recipes fit a
//      ±25-50% band per meal, so naive rotation gave days 15-20% apart; here
//      the biggest recipe of each slot goes to the day furthest under target.

export type MenuOption = { food: string; calories: number; protein?: number | null; recipe_id?: number; minutes?: number | null }
export type MenuSlot = { label: string; kcalTarget: number; options: MenuOption[] }
export type MenuMeal = { name: string; items: MenuOption[]; total_calories: number }

const DAYS = 7
const MAX_PER_WORD = 2
const GENERIC = new Set([
  "easy", "best", "simple", "basic", "quick", "homemade", "style", "recipe", "healthy", "light",
  "minute", "minutes", "the", "and", "with", "from", "for", "low", "fat", "free", "classic", "super",
  "favorite", "perfect", "ultimate", "awesome", "yummy", "delicious", "copycat", "mom", "moms", "grandma",
  "baked", "fried", "grilled", "fresh", "spicy", "sweet", "hot", "cold", "crock", "pot", "serving", "servings",
])

/** Significant, singular words of a dish name: "Gram Edna's Fluffy Pancakes" -> fluffy, pancake. */
export function dishWords(name: string): string[] {
  return Array.from(
    new Set(
      String(name ?? "")
        .toLowerCase()
        .replace(/'s\b/g, "")
        .split(/[^a-z]+/)
        .filter((w) => w.length >= 4 && !GENERIC.has(w))
        .map((w) => w.replace(/(ies)$/, "y").replace(/(oes|ches|shes|sses)$/, (m) => m.slice(0, -2)).replace(/s$/, ""))
        // Spelling variants of one dish count as the same word.
        .map((w) => ({ omelette: "omelet", parantha: "paratha", dosai: "dosa", idly: "idli", dhal: "dal", dahl: "dal" })[w] ?? w)
    )
  )
}

/** Up to 7 options for one slot, in rank order, limiting repeated dish words. */
export function pickVaried(options: MenuOption[], count = DAYS): MenuOption[] {
  const picks: MenuOption[] = []
  const skipped: MenuOption[] = []
  const used = new Map<string, number>()
  for (const option of options) {
    if (picks.length >= count) break
    const words = dishWords(option.food)
    if (words.some((w) => (used.get(w) ?? 0) >= MAX_PER_WORD)) {
      skipped.push(option)
      continue
    }
    picks.push(option)
    for (const w of words) used.set(w, (used.get(w) ?? 0) + 1)
  }
  // Too few distinct dishes: fall back to the skipped ones, then repeat.
  for (const option of skipped) if (picks.length < count) picks.push(option)
  const base = picks.length
  for (let i = 0; base > 0 && picks.length < count; i++) picks.push(picks[i % base])
  return picks
}

/**
 * Seven days of meals, in slot order. Slots with no options are left out of
 * every day. Returns the days' meal lists (Monday first).
 */
export function buildWeeklyMenu(slots: MenuSlot[]): MenuMeal[][] {
  const active = slots.map((s, index) => ({ ...s, index })).filter((s) => s.options.length > 0)
  const days: Array<Array<MenuMeal & { index: number }>> = Array.from({ length: DAYS }, () => [])
  const totals = new Array(DAYS).fill(0)
  let assignedTarget = 0

  // Largest meals first: they move the day total most.
  for (const slot of [...active].sort((a, b) => b.kcalTarget - a.kcalTarget)) {
    assignedTarget += slot.kcalTarget
    const picks = pickVaried(slot.options).sort((a, b) => b.calories - a.calories)
    // Day furthest below the running target gets the biggest recipe. Ties keep
    // weekday order, so the result is deterministic.
    const order = Array.from({ length: DAYS }, (_, d) => d).sort(
      (a, b) => assignedTarget - totals[b] - (assignedTarget - totals[a]) || a - b
    )
    const remaining = [...picks]
    order.forEach((d) => {
      // Biggest recipe that shares no dish word with the day's other meals
      // (no lasagna lunch and lasagna dinner); the biggest one if all clash.
      const dayWords = new Set(days[d].flatMap((m) => dishWords(m.items[0]?.food ?? "")))
      let at = remaining.findIndex((p) => !dishWords(p.food).some((w) => dayWords.has(w)))
      if (at < 0) at = 0
      const [item] = remaining.splice(at, 1)
      totals[d] += item.calories
      days[d].push({ index: slot.index, name: slot.label, items: [item], total_calories: item.calories })
    })

    // Greedy can leave the last day only a clashing recipe: swap this slot's
    // meal with another day's when that clears the clash on both days.
    const wordsOf = (d: number, exclude: MenuMeal) =>
      new Set(days[d].filter((m) => m !== exclude).flatMap((m) => dishWords(m.items[0]?.food ?? "")))
    const clashes = (d: number, meal: MenuMeal) => dishWords(meal.items[0].food).some((w) => wordsOf(d, meal).has(w))
    for (let d = 0; d < DAYS; d++) {
      const mine = days[d][days[d].length - 1]
      if (!clashes(d, mine)) continue
      for (let o = 0; o < DAYS; o++) {
        if (o === d) continue
        const theirs = days[o][days[o].length - 1]
        days[d][days[d].length - 1] = theirs
        days[o][days[o].length - 1] = mine
        if (!clashes(d, theirs) && !clashes(o, mine)) {
          totals[d] += theirs.total_calories - mine.total_calories
          totals[o] += mine.total_calories - theirs.total_calories
          break
        }
        days[d][days[d].length - 1] = mine
        days[o][days[o].length - 1] = theirs
      }
    }
  }

  return days.map((meals) => meals.sort((a, b) => a.index - b.index).map(({ index: _index, ...meal }) => meal))
}

/** "gram edna s fluffy pancakes" -> "Gram Edna's Fluffy Pancakes" (Food.com strips apostrophes). */
// Food.com titles are user-submitted: "terry s honey curry chicken",
// "charishma s very tasty bhindi masala", "spiced sour surprise onion n
// yogurt". The plan shows the dish, not the uploader or the sales pitch.
const POSSESSIVE_LEAD = /^(?:[a-z]+ ){0,2}[a-z]+ s (?=[a-z])/
const FILLER =
  /\b(?:(?:my )?(?:mom|mum|mommy|mummy|grandma|granny|nani|dadi) s (?:version|favou?rite|recipe|special)|my version|we love|everyone loves|oh my god|these are|easy and delicious|quick (?:and|n) easy|easy peasy|very tasty|mouth watering|most excellent|the best|best ever|out of this world|to die for|perfect|surprise|homemade|home made|copycat|restaurant style|delicious|yummy|tasty|fabulous|awesome|amazing|super easy|easiest|easy|quick)\b/g

/** A clean dish name from a Food.com title; the original if cleaning leaves too little. */
export function cleanRecipeName(name: string): string {
  const raw = String(name ?? "").toLowerCase().replace(/\s+/g, " ").trim()
  const cleaned = raw
    .replace(POSSESSIVE_LEAD, "")
    .replace(FILLER, " ")
    .replace(/\bn\b/g, "and")
    .replace(/\bwhole foods\b/g, " ")
    // "kali dal dahl dhal daal": one spelling is enough.
    .replace(/\b(dal|dahl|dhal|daal)(?: (?:dal|dahl|dhal|daal))+\b/g, "$1")
    .replace(/\bs\b/g, " ")
    .replace(/ (?:in|on|from) (?:the |a |your )?(?:oven|crock ?pot|slow cooker|microwave|pressure cooker|instant pot|cosmos|world)$/, "")
    .replace(/\s+/g, " ")
    .replace(/^(?:and|with|in|of|the) |(?: and| with| in| of| the)$/g, "")
    .trim()
  return cleaned.length >= 3 ? cleaned : raw
}

const SMALL_WORDS = new Set(["and", "with", "in", "of", "on", "or", "the", "a", "an", "for", "ka", "ki", "ke"])

export function recipeTitle(name: string): string {
  return cleanRecipeName(name)
    .replace(/\b([a-z]+) s\b/gi, "$1's")
    .replace(/(^|[\s(/-])([a-z]+)/g, (_m, pre: string, word: string) =>
      pre + (pre !== "" && SMALL_WORDS.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1))
    )
}
