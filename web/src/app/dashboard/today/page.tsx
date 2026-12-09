"use client"

import { mealsForDate } from "../../../lib/diet-plan"
import { useEffect, useState, useCallback, useRef } from "react"
import { useRouter } from "next/navigation"
import { supabase } from "../../../lib/supabase/client"
import { currentStreak, daysAgoStr, localDateStr } from "../../../lib/dates"
import { mealTypeFromName } from "../../../lib/meal-type"
import { isRestDay as isRestPlanDay } from "../../../lib/plan-structure"
import { waterGoalMl as waterGoalFor } from "../../../lib/water"
import {
  Dumbbell,
  Utensils,
  Droplets,
  Smile,
  CheckCircle2,
  Circle,
  ChevronRight,
  Flame,
  Plus,
  Minus,
  Loader2,
  Trophy,
  Sun,
  Moon,
  Sunset,
} from "lucide-react"

const MOODS = [
  { emoji: "😴", label: "Tired", value: 1 },
  { emoji: "😕", label: "Meh", value: 2 },
  { emoji: "😊", label: "Good", value: 3 },
  { emoji: "💪", label: "Strong", value: 4 },
  { emoji: "🔥", label: "Fired Up", value: 5 },
]

function todayStr() {
  return localDateStr()
}

function getGreeting() {
  const hour = new Date().getHours()
  if (hour < 12) return { text: "Good morning", icon: Sun }
  if (hour < 18) return { text: "Good afternoon", icon: Sunset }
  return { text: "Good evening", icon: Moon }
}

type Exercise = {
  name: string
  sets?: number | null
  reps?: number | null
  duration?: string | null
}

type PlanDay = {
  day?: string
  type?: string | null
  exercises?: Exercise[]
  estimated_calories_burned?: number | null
}

type PlanMeal = {
  name?: string
  items?: { food?: string; name?: string; calories?: number | null; protein?: number | null }[]
  total_calories?: number | null
}

function mealFoods(meal: PlanMeal): string {
  return (meal.items ?? [])
    .map((item) => item.food ?? item.name)
    .filter(Boolean)
    .join(", ")
}

export default function TodayPage() {
  const router = useRouter()
  const today = todayStr()
  const greeting = getGreeting()
  const GreetingIcon = greeting.icon

  const [loading, setLoading] = useState(true)
  const [userId, setUserId] = useState<string | null>(null)
  const [username, setUsername] = useState("User")

  // Workout state
  const [todayWorkout, setTodayWorkout] = useState<PlanDay | null>(null)
  const [completedExercises, setCompletedExercises] = useState<Set<string>>(new Set())

  // Meal state
  const [meals, setMeals] = useState<PlanMeal[]>([])
  const [eatenMeals, setEatenMeals] = useState<Set<string>>(new Set())

  // Water state
  const STEP_ML = 250
  // Same weight-based goal as Home (lib/water.ts), so the two pages agree.
  const [weightKg, setWeightKg] = useState<number | null>(null)
  const waterGoalMl = waterGoalFor(weightKg)
  const [waterMl, setWaterMl] = useState(0)

  // Mood state
  const [mood, setMood] = useState<number | null>(null)
  const [moodSaved, setMoodSaved] = useState(false)

  // Streak
  const [streak, setStreak] = useState(0)

  // Workout-log writes run one at a time so quick taps can't create duplicates.
  const logQueue = useRef<Promise<void>>(Promise.resolve())

  useEffect(() => {
    const load = async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { router.replace("/login"); return }

      setUserId(user.id)
      const { data: profile } = await supabase
        .from("profiles")
        .select("full_name, weight")
        .eq("id", user.id)
        .maybeSingle()
      // Latest logged weight first, then the onboarding weight (as on Home).
      const { data: latestWeight } = await supabase
        .from("weight_logs")
        .select("weight")
        .eq("user_id", user.id)
        .order("date", { ascending: false })
        .limit(1)
        .maybeSingle()
      const profileWeight = Number(profile?.weight)
      setWeightKg(
        latestWeight?.weight != null
          ? Number(latestWeight.weight)
          : Number.isFinite(profileWeight) && profileWeight > 0 ? profileWeight : null
      )
      const displayName = (profile?.full_name || "").trim().split(/\s+/)[0]
      setUsername(displayName || user.email?.split("@")[0] || "there")

      // Fetch everything in parallel
      const thirtyDaysAgo = daysAgoStr(30)
      const [planRes, executionRes, mealExecRes, waterRes, moodRes, workoutLogsRes] = await Promise.all([
        supabase.from("workout_plans").select("plan").eq("user_id", user.id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
        supabase.from("workout_execution").select("exercise_name, done").eq("user_id", user.id).eq("date", today),
        supabase.from("meal_execution").select("meal_name, eaten").eq("user_id", user.id).eq("date", today),
        supabase.from("water_logs").select("amount_ml").eq("user_id", user.id).eq("date", today).maybeSingle(),
        supabase.from("mood_logs").select("mood").eq("user_id", user.id).eq("date", today).maybeSingle(),
        supabase.from("workout_logs").select("date").eq("user_id", user.id).gte("date", thirtyDaysAgo).order("date", { ascending: false }),
      ])

      // Parse plan
      if (planRes.data?.plan) {
        let plan: any = planRes.data.plan
        if (typeof plan === "string") { try { plan = JSON.parse(plan) } catch {} }
        const workoutDays: PlanDay[] = plan?.workout_plan ?? []
        const dayIndex = new Date().getDay() === 0 ? 6 : new Date().getDay() - 1
        setTodayWorkout(workoutDays[dayIndex] ?? null)
        const planMeals = mealsForDate(plan, today) as PlanMeal[]
        setMeals(planMeals)
      }

      // Restore exercise completions
      if (executionRes.data) {
        setCompletedExercises(new Set(
          executionRes.data.filter((r: any) => r.done).map((r: any) => r.exercise_name)
        ))
      }

      // Restore meal completions
      if (mealExecRes.data) {
        setEatenMeals(new Set(
          mealExecRes.data.filter((r: any) => r.eaten).map((r: any) => r.meal_name)
        ))
      }

      // Water
      if (waterRes.data?.amount_ml != null) {
        setWaterMl(waterRes.data.amount_ml)
      } else {
        const saved = parseInt(localStorage.getItem(`water-ml-${today}`) ?? "0", 10)
        setWaterMl(Number.isFinite(saved) ? saved : 0)
      }

      // Mood
      if (moodRes.data?.mood) setMood(moodRes.data.mood)

      // Streak calculation
      if (workoutLogsRes.data) {
        setStreak(currentStreak(workoutLogsRes.data.map((r: any) => r.date), today))
      }

      setLoading(false)
    }
    load()
  }, [router, today])

  const toggleExercise = useCallback(async (name: string) => {
    if (!userId) return
    const newDone = !completedExercises.has(name)
    const nextSet = new Set(completedExercises)
    newDone ? nextSet.add(name) : nextSet.delete(name)
    setCompletedExercises(nextSet)

    const planned = (todayWorkout?.exercises ?? []).map((ex) => ex.name)
    const dayComplete = planned.length > 0 && planned.every((n) => nextSet.has(n))
    const dayCalories = todayWorkout?.estimated_calories_burned ?? 0

    // Per-exercise ticks live in workout_execution. A workout_logs row is the
    // finished session: it exists only while every planned exercise is ticked,
    // so partial progress no longer shows as "Already Completed" or counts as
    // an extra session.
    const write = async () => {
      await supabase.from("workout_execution").upsert(
        { user_id: userId, date: today, exercise_name: name, done: newDone },
        { onConflict: "user_id,date,exercise_name" }
      )

      const { data: existing } = await supabase
        .from("workout_logs")
        .select("id")
        .eq("user_id", userId)
        .eq("date", today)
        .eq("is_assigned", true)
        .order("created_at", { ascending: true })
      const ids = (existing ?? []).map((r: { id: string }) => r.id)

      if (!dayComplete) {
        // Unticking a finished day removes its session; ticks short of a full
        // day leave any session logged elsewhere (Progress tab) alone.
        if (!newDone && ids.length) await supabase.from("workout_logs").delete().in("id", ids)
        return
      }
      if (ids.length === 0) {
        await supabase.from("workout_logs").insert({
          user_id: userId,
          date: today,
          is_assigned: true,
          total_calories: dayCalories,
        })
        return
      }
      // Keep one session and remove duplicates left by older versions.
      await supabase.from("workout_logs").update({ total_calories: dayCalories }).eq("id", ids[0])
      if (ids.length > 1) await supabase.from("workout_logs").delete().in("id", ids.slice(1))
    }
    logQueue.current = logQueue.current.then(write, write)
    await logQueue.current
  }, [userId, today, completedExercises, todayWorkout])

  const toggleMeal = useCallback(async (name: string) => {
    if (!userId) return
    const newEaten = !eatenMeals.has(name)
    const nextSet = new Set(eatenMeals)
    newEaten ? nextSet.add(name) : nextSet.delete(name)
    setEatenMeals(nextSet)

    await supabase.from("meal_execution").upsert(
      { user_id: userId, date: today, meal_name: name, eaten: newEaten },
      { onConflict: "user_id,date,meal_name" }
    )

    // Sync to meal_logs so progress + home see calories/macros.
    const planMeal = meals.find((m) => m.name === name)
    const mealCalories = planMeal?.total_calories ?? 0
    const mealType = mealTypeFromName(name, meals.findIndex((m) => m.name === name))
    const planItems = planMeal?.items ?? []
    const mealProtein = planItems.reduce((s, item) => s + (Number(item.protein) || 0), 0)

    // meal_logs has no meal_name, source or items column. Filtering and
    // inserting on them made every one of these queries fail, so ticking a meal
    // never reached the table. is_assigned is the flag that marks a plan meal,
    // and meal_type identifies which one.
    if (newEaten) {
      // Idempotent: only insert if not already there
      const { data: existing } = await supabase
        .from("meal_logs")
        .select("id")
        .eq("user_id", userId)
        .eq("date", today)
        .eq("meal_type", mealType)
        .eq("is_assigned", true)
        .limit(1)
      if (!existing?.length) {
        const { data: logRow } = await supabase
          .from("meal_logs")
          .insert({
            user_id: userId,
            date: today,
            meal_type: mealType,
            total_calories: mealCalories,
            total_protein: Math.round(mealProtein),
            is_completed: true,
            is_assigned: true,
          })
          .select("id")
          .single()
        // The Diet tab totals meal_items, so write the foods too or the two
        // pages report different calories eaten.
        if (logRow?.id) {
          const rows = planItems.length > 0
            ? planItems.map((item) => ({
                meal_log_id: logRow.id,
                food_name: item.food ?? item.name ?? name,
                quantity: "1 serving",
                calories: Math.round(Number(item.calories) || 0),
                protein: Math.round(Number(item.protein) || 0),
              }))
            : [{ meal_log_id: logRow.id, food_name: name, quantity: "1 serving", calories: Math.round(mealCalories) }]
          await supabase.from("meal_items").insert(rows)
        }
      }
    } else {
      await supabase
        .from("meal_logs")
        .delete()
        .eq("user_id", userId)
        .eq("date", today)
        .eq("meal_type", mealType)
        .eq("is_assigned", true)
    }
  }, [userId, today, eatenMeals, meals])

  const addWater = useCallback((delta: number) => {
    setWaterMl(prev => {
      const next = Math.max(0, Math.min(waterGoalMl + 1000, prev + delta * STEP_ML))
      localStorage.setItem(`water-ml-${today}`, String(next))
      if (userId) {
        supabase.from("water_logs").upsert(
          { user_id: userId, date: today, amount_ml: next },
          { onConflict: "user_id,date" }
        ).then(() => {})
      }
      return next
    })
  }, [userId, today, waterGoalMl])

  const saveMood = useCallback(async (value: number) => {
    if (mood !== null) return
    setMood(value)
    if (userId) {
      await supabase.from("mood_logs").upsert(
        { user_id: userId, date: today, mood: value },
        { onConflict: "user_id,date" }
      )
      setMoodSaved(true)
    }
  }, [userId, today, mood])

  // Computed progress
  const exercises = todayWorkout?.exercises ?? []
  const isRestDay = todayWorkout != null && isRestPlanDay(todayWorkout)
  // Count only ticks that belong to today's plan. Older ticks (a previous
  // plan, or renamed items) stay in the table but must not inflate the totals
  // (they produced "4/3 meals" and a 133% nutrition score).
  const doneExerciseCount = exercises.filter((ex) => completedExercises.has(ex.name)).length
  const eatenMealCount = meals.filter((m) => eatenMeals.has(m.name ?? "")).length
  const workoutPct = exercises.length > 0
    ? Math.round((doneExerciseCount / exercises.length) * 100)
    : 0
  const mealPct = meals.length > 0
    ? Math.round((eatenMealCount / meals.length) * 100)
    : 0
  const waterPct = Math.min(Math.round((waterMl / waterGoalMl) * 100), 100)
  // Rest days (or days with no meals planned) have nothing to complete, so
  // they are left out of the average instead of counting as 0%.
  const parts = [
    ...(exercises.length > 0 && !isRestDay ? [workoutPct] : []),
    ...(meals.length > 0 ? [mealPct] : []),
    waterPct,
  ]
  const overallPct = Math.round(parts.reduce((s, v) => s + v, 0) / parts.length)

  const eatenCalories = meals
    .filter(m => eatenMeals.has(m.name ?? ""))
    .reduce((s, m) => s + (m.total_calories ?? 0), 0)
  const totalCalories = meals.reduce((s, m) => s + (m.total_calories ?? 0), 0)

  if (loading) {
    return (
      <div className="">
        <div className="mx-auto max-w-2xl space-y-4 animate-pulse">
          <div className="h-24 rounded-3xl bg-slate-200 dark:bg-slate-700" />
          <div className="h-48 rounded-3xl bg-slate-200 dark:bg-slate-700" />
          <div className="h-40 rounded-3xl bg-slate-200 dark:bg-slate-700" />
          <div className="h-32 rounded-3xl bg-slate-200 dark:bg-slate-700" />
        </div>
      </div>
    )
  }

  return (
    <div className="">
      <div className="mx-auto max-w-2xl space-y-5">

        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <GreetingIcon className="h-5 w-5 text-amber-500" />
              <span className="text-sm font-medium text-slate-500 dark:text-slate-400">{greeting.text}, {username}</span>
            </div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
              Today's Focus
            </h1>
            <p className="text-sm text-slate-400 mt-0.5">
              {new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}
            </p>
            {streak > 0 && (
              <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-orange-100 dark:bg-orange-900/30 px-3 py-1">
                <Flame className="h-3.5 w-3.5 text-orange-500" />
                <span className="text-xs font-bold text-orange-700 dark:text-orange-400">{streak}-day streak</span>
              </div>
            )}
          </div>
          {/* Overall ring */}
          <div className="relative h-16 w-16">
            <svg className="-rotate-90 h-16 w-16">
              <circle cx="32" cy="32" r="26" fill="none" stroke="currentColor" strokeWidth="5" className="text-slate-100 dark:text-slate-700" />
              <circle
                cx="32" cy="32" r="26" fill="none"
                stroke="url(#todayGrad)" strokeWidth="5" strokeLinecap="round"
                strokeDasharray={163}
                strokeDashoffset={163 * (1 - overallPct / 100)}
                style={{ transition: "stroke-dashoffset 0.5s ease" }}
              />
              <defs>
                <linearGradient id="todayGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#9333ea" />
                  <stop offset="100%" stopColor="#06b6d4" />
                </linearGradient>
              </defs>
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-sm font-bold text-slate-900 dark:text-white">{overallPct}%</span>
            </div>
          </div>
        </div>

        {/* Progress summary bar */}
        <div className="rounded-3xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 shadow-sm">
          <div className="grid grid-cols-3 gap-3">
            {[
              { label: "Workout", pct: workoutPct, color: "bg-purple-500" },
              { label: "Nutrition", pct: mealPct, color: "bg-cyan-500" },
              { label: "Hydration", pct: waterPct, color: "bg-blue-500" },
            ].map(({ label, pct, color }) => (
              <div key={label} className="text-center">
                <p className="text-xs text-slate-500 dark:text-slate-400 mb-1.5">{label}</p>
                <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-700">
                  <div className={`h-full rounded-full ${color} transition-all duration-500`} style={{ width: `${pct}%` }} />
                </div>
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mt-1">{pct}%</p>
              </div>
            ))}
          </div>
        </div>

        {/* Workout section */}
        <div className={`rounded-3xl border p-5 shadow-sm ${isRestDay ? "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800" : "border-purple-200 dark:border-purple-800 bg-gradient-to-br from-purple-50 to-indigo-50 dark:from-purple-900/20 dark:to-indigo-900/20"}`}>
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <div className={`flex h-9 w-9 items-center justify-center rounded-2xl ${isRestDay ? "bg-slate-100 dark:bg-slate-700" : "bg-purple-100 dark:bg-purple-900/50"}`}>
                <Dumbbell className={`h-4 w-4 ${isRestDay ? "text-slate-400" : "text-purple-600 dark:text-purple-400"}`} />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  {isRestDay ? "Rest Day" : todayWorkout ? `${todayWorkout.day ?? "Workout"} — ${todayWorkout.type ?? "Training"}` : "No Workout Planned"}
                </p>
                {!isRestDay && exercises.length > 0 && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">{doneExerciseCount}/{exercises.length} exercises done</p>
                )}
              </div>
            </div>
            {!isRestDay && exercises.length > 0 && (
              <span className={`text-sm font-bold ${workoutPct === 100 ? "text-emerald-600 dark:text-emerald-400" : "text-purple-600 dark:text-purple-400"}`}>
                {workoutPct === 100 ? "✓ Done!" : `${workoutPct}%`}
              </span>
            )}
          </div>

          {isRestDay ? (
            <p className="text-sm text-slate-500 dark:text-slate-400">Recovery day — stretch, walk, and sleep well.</p>
          ) : exercises.length === 0 ? (
            <button
              onClick={() => router.push("/dashboard/plan")}
              className="w-full flex items-center justify-center gap-2 rounded-2xl border border-dashed border-purple-300 dark:border-purple-700 py-3 text-sm text-purple-600 dark:text-purple-400 hover:bg-purple-50 dark:hover:bg-purple-900/20 transition"
            >
              Go to Plan <ChevronRight className="h-4 w-4" />
            </button>
          ) : (
            <div className="space-y-2">
              {exercises.map((ex) => {
                const done = completedExercises.has(ex.name)
                return (
                  <button
                    key={ex.name}
                    onClick={() => toggleExercise(ex.name)}
                    className={`w-full flex items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm transition-all ${
                      done
                        ? "bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800"
                        : "bg-white/70 dark:bg-slate-700/50 border border-slate-100 dark:border-slate-600 hover:border-purple-200 dark:hover:border-purple-700"
                    }`}
                  >
                    {done
                      ? <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                      : <Circle className="h-4 w-4 text-slate-300 dark:text-slate-500 shrink-0" />
                    }
                    <span className={`flex-1 font-medium ${done ? "text-emerald-700 dark:text-emerald-300 line-through opacity-70" : "text-slate-900 dark:text-white"}`}>
                      {ex.name}
                    </span>
                    {(ex.sets || ex.reps) && (
                      <span className="text-xs text-slate-400">
                        {ex.sets && ex.reps ? `${ex.sets}×${ex.reps}` : ex.sets ? `${ex.sets} sets` : ""}
                      </span>
                    )}
                  </button>
                )
              })}

              {workoutPct === 100 && (
                <div className="mt-3 rounded-2xl bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-700 px-4 py-3 text-center">
                  <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-300">🎉 Workout complete! Amazing work.</p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Meals section */}
        {meals.length > 0 && (
          <div className="rounded-3xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-5 shadow-sm">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-cyan-50 dark:bg-cyan-900/30">
                  <Utensils className="h-4 w-4 text-cyan-600 dark:text-cyan-400" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">Today's Meals</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {eatenCalories} / {totalCalories} kcal eaten
                  </p>
                </div>
              </div>
              <span className={`text-sm font-bold ${mealPct === 100 ? "text-emerald-600 dark:text-emerald-400" : "text-cyan-600 dark:text-cyan-400"}`}>
                {eatenMealCount}/{meals.length}
              </span>
            </div>

            {/* Calorie progress bar */}
            {totalCalories > 0 && (
              <div className="mb-3 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-700">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-blue-500 transition-all duration-300"
                  style={{ width: `${Math.min((eatenCalories / totalCalories) * 100, 100)}%` }}
                />
              </div>
            )}

            <div className="space-y-2">
              {meals.map((meal) => {
                const eaten = eatenMeals.has(meal.name ?? "")
                return (
                  <button
                    key={meal.name}
                    onClick={() => toggleMeal(meal.name ?? "")}
                    className={`w-full flex items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm transition-all ${
                      eaten
                        ? "bg-cyan-50 dark:bg-cyan-900/20 border border-cyan-200 dark:border-cyan-800"
                        : "bg-slate-50 dark:bg-slate-700/50 border border-slate-100 dark:border-slate-600 hover:border-cyan-200"
                    }`}
                  >
                    {eaten
                      ? <CheckCircle2 className="h-4 w-4 text-cyan-500 shrink-0" />
                      : <Circle className="h-4 w-4 text-slate-300 dark:text-slate-500 shrink-0" />
                    }
                    <span className={`flex-1 min-w-0 ${eaten ? "text-cyan-700 dark:text-cyan-300 opacity-70" : "text-slate-900 dark:text-white"}`}>
                      <span className="block font-medium">{mealFoods(meal) || meal.name || "Meal"}</span>
                      {mealFoods(meal) && meal.name && (
                        <span className="block text-xs text-slate-400">{meal.name}</span>
                      )}
                    </span>
                    {meal.total_calories != null && (
                      <span className="text-xs text-slate-400">{meal.total_calories} kcal</span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* Water tracker */}
        <div className="rounded-3xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-5 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-blue-50 dark:bg-blue-900/30">
                <Droplets className="h-4 w-4 text-blue-500" />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">Hydration</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">Goal: {(waterGoalMl / 1000).toFixed(1)}L</p>
              </div>
            </div>
            <span className={`text-sm font-bold tabular-nums ${waterMl >= waterGoalMl ? "text-blue-500" : "text-slate-700 dark:text-slate-300"}`}>
              {(waterMl / 1000).toFixed(2)}L
            </span>
          </div>

          <div className="mb-3 h-2 w-full rounded-full bg-slate-100 dark:bg-slate-700">
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue-400 to-cyan-500 transition-all duration-300"
              style={{ width: `${waterPct}%` }}
            />
          </div>

          <div className="flex gap-2">
            <button
              onClick={() => addWater(-1)}
              disabled={waterMl === 0}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-30 transition"
            >
              <Minus className="h-4 w-4" />
            </button>
            <button
              onClick={() => addWater(1)}
              className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-blue-500 to-cyan-500 py-2.5 text-sm font-semibold text-white hover:opacity-90 transition"
            >
              <Plus className="h-4 w-4" /> +250ml
            </button>
          </div>

          {waterMl >= waterGoalMl && (
            <p className="mt-3 text-center text-xs font-medium text-blue-600 dark:text-blue-400">
              🎉 Hydration goal reached!
            </p>
          )}
        </div>

        {/* Mood check-in */}
        <div className="rounded-3xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-5 shadow-sm">
          <div className="flex items-center gap-2 mb-4">
            <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-amber-50 dark:bg-amber-900/30">
              <Smile className="h-4 w-4 text-amber-500" />
            </div>
            <p className="text-sm font-semibold text-slate-900 dark:text-white">
              {mood ? "Today's Mood" : "How are you feeling?"}
            </p>
          </div>
          <div className="flex gap-2">
            {MOODS.map(({ emoji, label, value }) => (
              <button
                key={value}
                onClick={() => saveMood(value)}
                disabled={mood !== null && mood !== value}
                className={`flex flex-1 flex-col items-center gap-1 rounded-2xl border py-3 text-xs font-medium transition-all ${
                  mood === value
                    ? "border-amber-400 bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 scale-105"
                    : "border-slate-100 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:border-amber-300 disabled:opacity-30"
                }`}
              >
                <span className="text-xl">{emoji}</span>
                <span className="hidden sm:block">{label}</span>
              </button>
            ))}
          </div>
          {moodSaved && (
            <p className="mt-3 text-center text-xs font-medium text-emerald-600 dark:text-emerald-400">✓ Mood saved!</p>
          )}
        </div>

        {/* Completed state */}
        {overallPct === 100 && (
          <div className="rounded-3xl bg-gradient-to-r from-purple-600 via-indigo-600 to-cyan-500 p-6 shadow-lg text-center">
            <Trophy className="h-10 w-10 text-white mx-auto mb-3" />
            <h2 className="text-xl font-bold text-white">Perfect Day!</h2>
            <p className="mt-1 text-white/80 text-sm">You've completed every goal today. You're unstoppable!</p>
          </div>
        )}

        {/* Quick navigation */}
        <div className="grid grid-cols-2 gap-3">
          <button
            onClick={() => router.push("/dashboard/progress")}
            className="flex items-center gap-3 rounded-3xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 text-left hover:border-purple-300 hover:shadow-md transition"
          >
            <Flame className="h-5 w-5 text-orange-500" />
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-white">Log Progress</p>
              <p className="text-xs text-slate-400">Weight, workout, meals</p>
            </div>
          </button>
          <button
            onClick={() => router.push("/dashboard/plan")}
            className="flex items-center gap-3 rounded-3xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 text-left hover:border-cyan-300 hover:shadow-md transition"
          >
            <Dumbbell className="h-5 w-5 text-purple-500" />
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-white">Full Plan</p>
              <p className="text-xs text-slate-400">Week view & diet</p>
            </div>
          </button>
        </div>
      </div>
    </div>
  )
}
