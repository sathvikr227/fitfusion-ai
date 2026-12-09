"use client"

// Workouts and Meals as separate tabs, each with a Monday-Sunday day picker.
// Before this, both lists were stacked side by side and the meal list showed a
// single day that repeated all week.

import { useMemo, useState } from "react"
import { WEEKDAYS, dietDays, macrosOf, mealTotal, weekdayIndex, type DietItem, type DietMeal } from "../../../lib/diet-plan"
import { isRestDay } from "../../../lib/plan-structure"

export type PlanExercise = { name: string; sets?: number | null; reps?: number | null }
export type PlanWorkoutDay = {
  day: string
  type?: string | null
  exercises: PlanExercise[]
  estimated_calories_burned?: number | null
}
export type MealOption = DietItem

type Props = {
  plan: unknown
  workoutDays: PlanWorkoutDay[]
  mealOptions: Record<string, MealOption[]>
  doneExercises: Record<string, boolean>
  eatenMeals: Record<string, boolean>
  busyKey: string | null
  onToggleExercise: (name: string) => void
  onToggleMeal: (name: string) => void
  onSwapMeal: (dayIndex: number, mealName: string) => void
  getExerciseTip: (name: string) => string
}

const SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

function workoutForIndex(days: PlanWorkoutDay[], index: number): PlanWorkoutDay | null {
  const name = WEEKDAYS[index].toLowerCase()
  return days.find((d) => String(d.day ?? "").trim().toLowerCase() === name) ?? days[index] ?? null
}

function minutesFor(ex: PlanExercise) {
  const sets = Number(ex.sets) || 0
  return sets > 0 ? sets * 3 : 5
}

export default function PlanTabs(props: Props) {
  const { plan, workoutDays, mealOptions, doneExercises, eatenMeals, busyKey } = props
  const todayIndex = weekdayIndex()
  const [tab, setTab] = useState<"workouts" | "meals">("workouts")
  const [dayIndex, setDayIndex] = useState(todayIndex)
  const [expanded, setExpanded] = useState<string | null>(null)

  const week = useMemo(() => dietDays(plan), [plan])
  const workout = workoutForIndex(workoutDays, dayIndex)
  const rest = !workout || isRestDay(workout)
  const meals: DietMeal[] = week[dayIndex]?.meals ?? []
  const dayKcal = meals.reduce((s, m) => s + mealTotal(m), 0)
  const dayMacros = macrosOf(meals)
  const [openItem, setOpenItem] = useState<string | null>(null)
  const isToday = dayIndex === todayIndex
  const sessionMinutes = (workout?.exercises ?? []).reduce((s, ex) => s + minutesFor(ex), 0)

  return (
    <div className="rounded-3xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-sm">
      {/* Tabs */}
      <div className="flex border-b border-slate-200 dark:border-slate-700" role="tablist">
        {(["workouts", "meals"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`flex-1 px-4 py-4 text-sm font-semibold transition ${
              tab === t
                ? "border-b-2 border-purple-600 text-purple-700 dark:text-purple-300"
                : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white"
            }`}
          >
            {t === "workouts" ? "🏋️ Workouts" : "🥗 Meals"}
          </button>
        ))}
      </div>

      <div className="p-4 sm:p-6">
        {/* Day picker */}
        <div className="mb-5 grid grid-cols-7 gap-1.5">
          {WEEKDAYS.map((name, i) => {
            const w = workoutForIndex(workoutDays, i)
            const restDay = !w || isRestDay(w)
            return (
              <button
                key={name}
                onClick={() => setDayIndex(i)}
                aria-label={name}
                className={`rounded-xl px-1 py-2 text-center text-xs font-medium transition ${
                  i === dayIndex
                    ? "bg-gradient-to-br from-purple-600 to-cyan-500 text-white shadow"
                    : "bg-slate-50 text-slate-700 hover:bg-slate-100 dark:bg-slate-700/50 dark:text-slate-200 dark:hover:bg-slate-700"
                }`}
              >
                <span className="block">{SHORT[i]}</span>
                <span className={`mt-0.5 block text-[10px] ${i === dayIndex ? "text-white/80" : "text-slate-400"}`}>
                  {tab === "workouts" ? (restDay ? "Rest" : `${w?.exercises?.length ?? 0} ex`) : `${week[i]?.meals.length ?? 0} meals`}
                </span>
                {i === todayIndex && <span className={`mx-auto mt-1 block h-1 w-1 rounded-full ${i === dayIndex ? "bg-white" : "bg-purple-500"}`} />}
              </button>
            )
          })}
        </div>

        {tab === "workouts" ? (
          <div>
            <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
              <div>
                <p className="text-lg font-semibold">
                  {WEEKDAYS[dayIndex]}
                  {workout?.type ? ` — ${workout.type}` : ""}
                  {isToday && <span className="ml-2 rounded-full bg-purple-100 px-2 py-0.5 text-xs text-purple-700 dark:bg-purple-900/40 dark:text-purple-300">Today</span>}
                </p>
                {!rest && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {workout!.exercises.length} exercises · ~{sessionMinutes} min · {Number(workout!.estimated_calories_burned) || 0} kcal
                  </p>
                )}
              </div>
              {isToday && !rest && (
                <p className="text-xs font-medium text-purple-700 dark:text-purple-300">
                  {workout!.exercises.filter((e) => doneExercises[e.name]).length}/{workout!.exercises.length} done
                </p>
              )}
            </div>

            {rest ? (
              <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-400">
                😴 Rest day — recovery is part of the plan. A light walk or stretching is fine.
              </div>
            ) : (
              <ol className="space-y-2">
                {workout!.exercises.map((ex, i) => {
                  const key = `${dayIndex}-${ex.name}`
                  const done = isToday && doneExercises[ex.name]
                  return (
                    <li key={`${ex.name}-${i}`} className="rounded-xl bg-slate-50 px-3 py-2.5 text-sm dark:bg-slate-700/60">
                      <div className="flex items-center gap-3">
                        {isToday ? (
                          <button
                            onClick={() => props.onToggleExercise(ex.name)}
                            disabled={busyKey === `ex:${ex.name}`}
                            aria-label={done ? `Mark ${ex.name} not done` : `Mark ${ex.name} done`}
                            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 text-xs transition ${
                              done ? "border-emerald-500 bg-emerald-500 text-white" : "border-slate-300 hover:border-emerald-400 dark:border-slate-500"
                            }`}
                          >
                            {done ? "✓" : ""}
                          </button>
                        ) : (
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white text-xs font-semibold text-slate-500 dark:bg-slate-800">
                            {i + 1}
                          </span>
                        )}
                        <button
                          onClick={() => setExpanded(expanded === key ? null : key)}
                          className={`flex-1 text-left font-medium transition hover:text-purple-600 dark:hover:text-purple-400 ${done ? "text-slate-400 line-through" : ""}`}
                        >
                          {ex.name}
                          <span className="ml-1 text-xs font-normal text-slate-400">{expanded === key ? "▲" : "▼"}</span>
                        </button>
                        <span className="shrink-0 text-slate-500 dark:text-slate-400">
                          {ex.sets ? `${ex.sets} × ${ex.reps ?? "—"}` : ex.reps ? `${ex.reps}` : "--"}
                        </span>
                      </div>
                      {expanded === key && (
                        <p className="mt-2 rounded-xl bg-purple-50 px-3 py-2 text-xs leading-relaxed text-purple-700 dark:bg-purple-900/30 dark:text-purple-300">
                          💡 {props.getExerciseTip(ex.name)}
                        </p>
                      )}
                    </li>
                  )
                })}
              </ol>
            )}
          </div>
        ) : (
          <div>
            <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
              <div>
                <p className="text-lg font-semibold">
                  {WEEKDAYS[dayIndex]}
                  {isToday && <span className="ml-2 rounded-full bg-purple-100 px-2 py-0.5 text-xs text-purple-700 dark:bg-purple-900/40 dark:text-purple-300">Today</span>}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {meals.length} meals · {dayKcal} kcal
                </p>
              </div>
              {isToday && meals.length > 0 && (
                <p className="text-xs font-medium text-purple-700 dark:text-purple-300">
                  {meals.filter((m) => eatenMeals[m.name]).length}/{meals.length} eaten
                </p>
              )}
            </div>

            {meals.length > 0 && <MacroSummary macros={dayMacros} />}

            {meals.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-400">
                No meals planned for this day. Regenerate the plan to get a weekly menu.
              </div>
            ) : (
              <div className="space-y-3">
                {meals.map((meal, i) => {
                  const eaten = isToday && eatenMeals[meal.name]
                  const canSwap = (mealOptions[meal.name]?.length ?? 0) > 1
                  return (
                    <div key={`${meal.name}-${i}`} className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-700/40">
                      <div className="mb-2 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          {isToday && (
                            <button
                              onClick={() => props.onToggleMeal(meal.name)}
                              disabled={busyKey === `meal:${meal.name}`}
                              aria-label={eaten ? `Mark ${meal.name} not eaten` : `Mark ${meal.name} eaten`}
                              className={`flex h-6 w-6 items-center justify-center rounded-full border-2 text-xs transition ${
                                eaten ? "border-emerald-500 bg-emerald-500 text-white" : "border-slate-300 hover:border-emerald-400 dark:border-slate-500"
                              }`}
                            >
                              {eaten ? "✓" : ""}
                            </button>
                          )}
                          <p className="font-semibold">{meal.name}</p>
                        </div>
                        <div className="flex items-center gap-2">
                          {canSwap && (
                            <button
                              onClick={() => props.onSwapMeal(dayIndex, meal.name)}
                              disabled={busyKey === `swap:${dayIndex}:${meal.name}`}
                              className="rounded-full border border-purple-200 px-2.5 py-0.5 text-xs font-medium text-purple-700 transition hover:bg-purple-50 disabled:opacity-50 dark:border-purple-700 dark:text-purple-300 dark:hover:bg-purple-900/30"
                              title="Replace with another recommended recipe"
                            >
                              {busyKey === `swap:${dayIndex}:${meal.name}` ? "…" : "⇄ Swap"}
                            </button>
                          )}
                          <span className="rounded-full bg-purple-100 px-2.5 py-0.5 text-xs font-semibold text-purple-800 dark:bg-purple-900/40 dark:text-purple-200">
                            {mealTotal(meal)} kcal
                          </span>
                        </div>
                      </div>
                      <ul className="space-y-1.5">
                        {(meal.items ?? []).map((item, j) => {
                          const key = `${dayIndex}-${meal.name}-${j}`
                          const hasIngredients = (item.ingredients?.length ?? 0) > 0
                          return (
                            <li key={`${item.food}-${j}`} className="rounded-xl bg-white px-3 py-2 text-sm dark:bg-slate-800">
                              <div className="flex items-start justify-between gap-3">
                                <button
                                  type="button"
                                  onClick={() => hasIngredients && setOpenItem(openItem === key ? null : key)}
                                  className={`text-left font-medium ${eaten ? "text-slate-400 line-through" : ""} ${hasIngredients ? "hover:text-purple-600 dark:hover:text-purple-400" : "cursor-default"}`}
                                  aria-expanded={hasIngredients ? openItem === key : undefined}
                                >
                                  {item.role === "side" && (
                                    <span className="mr-1.5 rounded bg-cyan-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-cyan-700 dark:bg-cyan-900/40 dark:text-cyan-300">Side</span>
                                  )}
                                  {item.food}
                                  {item.minutes ? <span className="ml-2 text-xs font-normal text-slate-400">⏱ {item.minutes} min</span> : null}
                                  {hasIngredients && <span className="ml-1 text-xs font-normal text-slate-400">{openItem === key ? "▲" : "▼"}</span>}
                                </button>
                                <span className="shrink-0 text-xs font-semibold text-slate-700 dark:text-slate-200">{Number(item.calories) || 0} kcal</span>
                              </div>
                              <MacroChips item={item} />
                              {openItem === key && hasIngredients && (
                                <div className="mt-2 rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-700/50">
                                  <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                                    Ingredients ({item.ingredients!.length})
                                  </p>
                                  <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">{item.ingredients!.join(", ")}</p>
                                  {(item.sugar != null || item.sodium_mg != null) && (
                                    <p className="mt-1.5 text-[11px] text-slate-400">
                                      {item.sugar != null ? `Sugar ${item.sugar} g` : ""}
                                      {item.sugar != null && item.sodium_mg != null ? " · " : ""}
                                      {item.sodium_mg != null ? `Sodium ${Math.round(item.sodium_mg)} mg` : ""}
                                    </p>
                                  )}
                                </div>
                              )}
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const MACRO_COLORS = { protein: "bg-purple-500", carbs: "bg-cyan-500", fat: "bg-amber-400" }

/** Day totals: grams and share of calories for protein, carbs and fat. */
function MacroSummary({ macros }: { macros: { protein: number; carbs: number; fat: number; known: boolean } }) {
  const kcal = { protein: macros.protein * 4, carbs: macros.carbs * 4, fat: macros.fat * 9 }
  const total = kcal.protein + kcal.carbs + kcal.fat
  if (!macros.known || total === 0) {
    return macros.protein > 0 ? (
      <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">{macros.protein} g protein (carbs and fat not available for this plan — regenerate to get them)</p>
    ) : null
  }
  const rows = (["protein", "carbs", "fat"] as const).map((k) => ({ k, g: macros[k], pct: Math.round((kcal[k] / total) * 100) }))
  return (
    <div className="mb-4 rounded-2xl border border-slate-200 p-3 dark:border-slate-700">
      <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700" role="img" aria-label={rows.map((r) => `${r.k} ${r.pct}%`).join(", ")}>
        {rows.map((r) => <div key={r.k} className={MACRO_COLORS[r.k]} style={{ width: `${r.pct}%` }} />)}
      </div>
      <div className="mt-2.5 grid grid-cols-3 gap-2 text-center">
        {rows.map((r) => (
          <div key={r.k}>
            <p className="flex items-center justify-center gap-1.5 text-[11px] uppercase tracking-wide text-slate-400">
              <span className={`h-2 w-2 rounded-full ${MACRO_COLORS[r.k]}`} />
              {r.k}
            </p>
            <p className="text-sm font-semibold">{r.g} g <span className="text-xs font-normal text-slate-400">{r.pct}%</span></p>
          </div>
        ))}
      </div>
    </div>
  )
}

function MacroChips({ item }: { item: DietItem }) {
  const parts = [
    item.protein != null ? `P ${Math.round(Number(item.protein))} g` : null,
    item.carbs != null ? `C ${Math.round(Number(item.carbs))} g` : null,
    item.fat != null ? `F ${Math.round(Number(item.fat))} g` : null,
  ].filter(Boolean)
  if (parts.length === 0) return null
  return <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{parts.join(" · ")}</p>
}
