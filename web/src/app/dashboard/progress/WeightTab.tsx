"use client"

import { useEffect, useMemo, useState } from "react"
import { supabase } from "../../../lib/supabase/client"
import { RANGES, rangeError } from "../../../lib/validation"
import { localDateStr } from "../../../lib/dates"
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"

type WeightLog = {
  id: string
  user_id: string
  weight: number | null
  date: string | null
  created_at: string | null
}

function todayDateString() {
  return localDateStr()
}

function parseLocal(value: string) {
  // "2026-11-16" is a calendar date; new Date() would read it as UTC midnight
  // and show the previous day anywhere west of Greenwich.
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value)
}

function formatDate(value: string | null | undefined) {
  if (!value) return "Unknown date"
  const d = parseLocal(value)
  if (Number.isNaN(d.getTime())) return "Unknown date"
  return d.toLocaleDateString()
}

function toNumber(value: string) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

export default function WeightTab() {
  const [weight, setWeight] = useState("")
  const [logs, setLogs] = useState<WeightLog[]>([])
  const [userId, setUserId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [statusMessage, setStatusMessage] = useState("")
  const [statusIsError, setStatusIsError] = useState(false)
  const [showAll, setShowAll] = useState(false)

  // Oldest first for the chart; one point per logged entry.
  const chartData = useMemo(
    () =>
      [...logs]
        .filter((l) => typeof l.weight === "number")
        .reverse()
        .map((l) => {
          const d = parseLocal(String(l.date ?? l.created_at ?? ""))
          return { label: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }), weight: Number(l.weight) }
        }),
    [logs]
  )
  const change = chartData.length > 1 ? chartData[chartData.length - 1].weight - chartData[0].weight : null
  const last30 = useMemo(() => {
    if (logs.length === 0) return null
    // 30 days back from the latest entry (render must stay pure: no Date.now()).
    const cutoff = parseLocal(String(logs[0].date ?? logs[0].created_at ?? "")).getTime() - 30 * 86400000
    const recent = logs.filter((l) => parseLocal(String(l.date ?? l.created_at ?? "")).getTime() >= cutoff && typeof l.weight === "number")
    return recent.length > 1 ? Number(recent[0].weight) - Number(recent[recent.length - 1].weight) : null
  }, [logs])

  const latestWeight = useMemo(() => {
    if (logs.length === 0) return null
    return logs[0].weight
  }, [logs])

  useEffect(() => {
    loadData()
  }, [])

  const loadData = async () => {
    setLoading(true)
    setStatusMessage("")

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError) {
      setStatusMessage("Could not read current user.")
      setLoading(false)
      return
    }

    if (!user) {
      setStatusMessage("Please log in to track your weight.")
      setLoading(false)
      return
    }

    setUserId(user.id)

    const { data, error } = await supabase
      .from("weight_logs")
      .select("*")
      .eq("user_id", user.id)
      .order("date", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })

    if (error) {
      console.error("Error loading weight logs:", error.message)
      setStatusMessage("Could not load weight history.")
      setLogs([])
      setLoading(false)
      return
    }

    const normalized: WeightLog[] = (data ?? []).map((row: any) => ({
      id: String(row.id),
      user_id: String(row.user_id),
      weight: row.weight !== null && row.weight !== undefined ? Number(row.weight) : null,
      date: row.date ?? null,
      created_at: row.created_at ?? null,
    }))

    setLogs(normalized)
    setLoading(false)
  }

  const saveWeight = async () => {
    if (!userId) {
      setStatusMessage("Please log in first.")
      return
    }

    const weightValue = toNumber(weight)
    const weightError = !weightValue ? "Please enter a valid weight." : rangeError("weightKg", weightValue)
    if (weightError) {
      setStatusIsError(true)
      setStatusMessage(weightError)
      return
    }
    setStatusIsError(false)

    setSaving(true)
    setStatusMessage("")

    const { error } = await supabase.from("weight_logs").upsert(
      { user_id: userId, weight: weightValue, date: todayDateString() },
      { onConflict: "user_id,date" }
    )

    setSaving(false)

    if (error) {
      console.error("Error saving weight:", error.message)
      setStatusIsError(true)
      setStatusMessage("Could not save your weight. Please try again.")
      return
    }

    // Keep the profile's weight current: plan generation, calorie targets and
    // burn estimates read it, and it went stale after the first weigh-in.
    const { error: profileError } = await supabase.from("profiles").update({ weight: weightValue }).eq("id", userId)
    if (profileError) console.warn("Profile weight not updated:", profileError.message)

    setWeight("")
    await loadData()
    setStatusMessage("Weight saved successfully.")
  }

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-slate-800 p-6 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700 space-y-4">
        <div>
          <h2 className="text-lg font-semibold">Log Weight</h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Latest weight:{" "}
            <strong>{latestWeight !== null ? `${latestWeight} kg` : "No logs yet"}</strong>
          </p>
        </div>

        <input
          type="number"
          min={RANGES.weightKg.min}
          max={RANGES.weightKg.max}
          placeholder="Enter weight"
          value={weight}
          onChange={(e) => setWeight(e.target.value)}
          className="w-full border border-slate-200 px-4 py-3 rounded-xl outline-none focus:ring-2 focus:ring-purple-500"
          step="0.1"
        />

        <button
          onClick={saveWeight}
          disabled={saving}
          className="w-full mt-1 py-3 bg-purple-600 text-white rounded-xl font-medium hover:bg-purple-700 transition disabled:opacity-60"
        >
          {saving ? "Saving..." : "Save Weight"}
        </button>
      </div>

      {statusMessage && (
        <div
          role={statusIsError ? "alert" : "status"}
          className={
            statusIsError
              ? "bg-rose-50 border border-rose-200 text-rose-700 px-4 py-3 rounded-xl dark:bg-rose-900/30 dark:border-rose-800 dark:text-rose-300"
              : "bg-blue-50 border border-blue-100 text-blue-700 px-4 py-3 rounded-xl"
          }
        >
          {statusMessage}
        </div>
      )}

      <div className="bg-white dark:bg-slate-800 p-6 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700">
        <div className="flex items-center justify-between gap-4 mb-4">
          <h2 className="font-semibold text-lg">Weight History</h2>
          <button onClick={loadData} className="text-sm text-purple-600 hover:underline">
            Refresh
          </button>
        </div>

        {loading ? (
          <div className="text-slate-500 dark:text-slate-400">Loading weight history...</div>
        ) : logs.length === 0 ? (
          <div className="text-slate-500 dark:text-slate-400">No weight logs yet. Log your first weigh-in above.</div>
        ) : (
          <>
            {chartData.length > 1 && (
              <>
                <div className="mb-4 grid grid-cols-3 gap-3 text-center">
                  {[
                    { label: "Current", value: `${latestWeight} kg` },
                    { label: "Last 30 days", value: last30 === null ? "—" : `${last30 > 0 ? "+" : ""}${last30.toFixed(1)} kg` },
                    { label: "All time", value: change === null ? "—" : `${change > 0 ? "+" : ""}${change.toFixed(1)} kg` },
                  ].map((s) => (
                    <div key={s.label} className="rounded-xl bg-slate-50 px-3 py-2.5 dark:bg-slate-700/50">
                      <p className="text-[11px] uppercase tracking-wide text-slate-400">{s.label}</p>
                      <p className="mt-0.5 text-base font-semibold">{s.value}</p>
                    </div>
                  ))}
                </div>
                <div className="mb-5 h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chartData} margin={{ top: 5, right: 8, left: -18, bottom: 0 }}>
                      <defs>
                        <linearGradient id="weightFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#7c3aed" stopOpacity={0.25} />
                          <stop offset="100%" stopColor="#7c3aed" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} vertical={false} />
                      <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#94a3b8" }} tickLine={false} axisLine={false} minTickGap={24} />
                      <YAxis domain={["dataMin - 1", "dataMax + 1"]} tick={{ fontSize: 11, fill: "#94a3b8" }} tickLine={false} axisLine={false} width={48} tickFormatter={(v: number) => v.toFixed(0)} />
                      <Tooltip formatter={(v) => [`${v} kg`, "Weight"]} contentStyle={{ borderRadius: 12, fontSize: 12 }} />
                      <Area type="monotone" dataKey="weight" stroke="#7c3aed" strokeWidth={2} fill="url(#weightFill)" dot={false} activeDot={{ r: 4 }} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </>
            )}
            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-700 dark:border-slate-700">
              {(showAll ? logs : logs.slice(0, 6)).map((log, i, shown) => {
                const prev = shown[i + 1] ?? logs[i + 1]
                const delta = prev && typeof prev.weight === "number" && typeof log.weight === "number" ? log.weight - prev.weight : null
                return (
                  <div key={log.id} className="flex items-center justify-between px-4 py-2.5 text-sm">
                    <span className="text-slate-600 dark:text-slate-300">{formatDate(log.date ?? log.created_at)}</span>
                    <span className="flex items-center gap-3">
                      {delta !== null && delta !== 0 && (
                        <span className={`text-xs ${delta < 0 ? "text-emerald-600" : "text-amber-600"}`}>
                          {delta > 0 ? "+" : ""}
                          {delta.toFixed(1)}
                        </span>
                      )}
                      <span className="font-semibold">{log.weight} kg</span>
                    </span>
                  </div>
                )
              })}
            </div>
            {logs.length > 6 && (
              <button onClick={() => setShowAll((v) => !v)} className="mt-3 text-sm font-medium text-purple-600 hover:underline">
                {showAll ? "Show less" : `Show all ${logs.length} entries`}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}