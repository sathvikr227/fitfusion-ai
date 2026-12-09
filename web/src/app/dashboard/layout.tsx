"use client"

import React from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useTheme } from "next-themes"
import {
  LayoutDashboard,
  Bot,
  ClipboardList,
  LineChart,
  CircleHelp,
  UserCog,
  Menu,
  X,
  ScanLine,
  Sun,
  Moon,
  Timer,
  Calculator,
  CheckSquare,
  Trophy,
  Heart,
  Pill,
  AlertTriangle,
  MessageCircle,
  Dumbbell,
  CalendarCheck,
} from "lucide-react"
import VoiceAssistant from "../../components/VoiceAssistant"

function ThemeToggle({
  mounted,
  isDark,
  onToggle,
}: {
  mounted: boolean
  isDark: boolean
  onToggle: () => void
}) {
  return (
    <button
      onClick={onToggle}
      aria-label={mounted && isDark ? "Switch to light theme" : "Switch to dark theme"}
      className="flex h-9 w-9 items-center justify-center rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition-all"
      title="Toggle theme"
    >
      {mounted && isDark
        ? <Sun className="h-4 w-4" />
        : <Moon className="h-4 w-4" />}
    </button>
  )
}

function NavLink({
  href,
  name,
  icon: Icon,
  active,
  onNavigate,
}: {
  href: string
  name: string
  icon: React.ElementType
  active: boolean
  onNavigate: () => void
}) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition-colors duration-150 ${
        active
          ? "bg-gradient-to-r from-purple-600 to-cyan-500 text-white shadow-md shadow-purple-500/20"
          : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white"
      }`}
    >
      <Icon className="h-[18px] w-[18px] shrink-0" />
      <span className="flex-1">{name}</span>
    </Link>
  )
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const pathname = usePathname()
  const { theme, setTheme } = useTheme()
  const [mobileOpen, setMobileOpen] = React.useState(false)
  const [mounted, setMounted] = React.useState(false)

  React.useEffect(() => setMounted(true), [])

  // Grouped so sixteen destinations scan quickly instead of one long list.
  const navGroups = [
    {
      label: null,
      items: [
        { name: "Home", href: "/dashboard/home", icon: LayoutDashboard },
        { name: "Today", href: "/dashboard/today", icon: CalendarCheck },
        { name: "My Plan", href: "/dashboard/plan", icon: Bot },
        { name: "AI Coach", href: "/dashboard/assistant", icon: MessageCircle },
      ],
    },
    {
      label: "Track",
      items: [
        { name: "Progress", href: "/dashboard/progress", icon: ClipboardList },
        { name: "Analytics", href: "/dashboard/analytics", icon: LineChart },
        { name: "Habits", href: "/dashboard/habits", icon: CheckSquare },
        { name: "Vitals", href: "/dashboard/vitals", icon: Heart },
        { name: "Injuries", href: "/dashboard/injuries", icon: AlertTriangle },
        { name: "Supplements", href: "/dashboard/supplements", icon: Pill },
        { name: "Achievements", href: "/dashboard/achievements", icon: Trophy },
      ],
    },
    {
      label: "Train",
      items: [
        { name: "Pose Tracker", href: "/dashboard/pose", icon: ScanLine },
        { name: "Timer", href: "/dashboard/timer", icon: Timer },
        { name: "Tools", href: "/dashboard/tools", icon: Calculator },
        { name: "Help & Recipes", href: "/dashboard/help", icon: CircleHelp },
      ],
    },
  ]
  const navItems = [...navGroups.flatMap((g) => g.items), { name: "Profile", href: "/dashboard/profile", icon: UserCog }]

  const isActive = (href: string) => {
    return pathname === href || pathname.startsWith(`${href}/`)
  }

  const navLink = (item: { href: string; name: string; icon: React.ElementType }) => (
    <NavLink key={item.href} {...item} active={isActive(item.href)} onNavigate={() => setMobileOpen(false)} />
  )

  return (
    <div className="min-h-screen bg-gradient-to-br from-white via-slate-50 to-blue-50 dark:from-slate-950 dark:via-slate-900 dark:to-slate-950 text-slate-900 dark:text-slate-100">

      {/* MOBILE HEADER */}
      <div className="sticky top-0 z-40 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 backdrop-blur-xl md:hidden">
        <div className="flex items-center justify-between px-4 py-3">
          <Link
            href="/dashboard/home"
            aria-label="FitFusion home"
            className="flex items-center gap-3"
          >
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-r from-purple-600 via-indigo-600 to-cyan-500 text-lg font-bold text-white">
              F
            </div>
            <div className="text-left">
              <h1 className="text-base font-bold">FitFusion</h1>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">AI fitness companion</p>
            </div>
          </Link>

          <div className="flex items-center gap-2">
            <ThemeToggle
              mounted={mounted}
              isDark={theme === "dark"}
              onToggle={() => setTheme(theme === "dark" ? "light" : "dark")}
            />
            <button
              onClick={() => setMobileOpen((v) => !v)}
              aria-label={mobileOpen ? "Close menu" : "Open menu"}
              aria-expanded={mobileOpen}
              className="inline-flex h-11 w-11 items-center justify-center rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
            >
              {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {mobileOpen && (
          <div className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-4">
            <nav className="space-y-1">
              {navItems.map(navLink)}
            </nav>
          </div>
        )}
      </div>

      <div className="flex min-h-screen">

        {/* SIDEBAR — sticky, so it stays put while long pages scroll */}
        <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-slate-900/85 backdrop-blur-xl md:flex">
          <div className="flex items-center justify-between px-4 pb-4 pt-5">
            <Link href="/dashboard/home" aria-label="FitFusion home" className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-purple-600 to-cyan-500 text-base font-bold text-white">
                F
              </div>
              <span className="text-lg font-extrabold tracking-tight">FitFusion</span>
            </Link>
            <ThemeToggle
              mounted={mounted}
              isDark={theme === "dark"}
              onToggle={() => setTheme(theme === "dark" ? "light" : "dark")}
            />
          </div>

          <nav className="flex-1 space-y-5 overflow-y-auto px-3 pb-4">
            {navGroups.map((group, gi) => (
              <div key={gi}>
                {group.label && (
                  <p className="mb-1.5 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                    {group.label}
                  </p>
                )}
                <div className="space-y-0.5">
                  {group.items.map(navLink)}
                </div>
              </div>
            ))}
          </nav>

          <div className="border-t border-slate-200 p-3 dark:border-slate-800">
            {navLink({ href: "/dashboard/profile", name: "Profile", icon: UserCog })}
          </div>
        </aside>

        {/* CONTENT */}
        <main className="flex-1 overflow-y-auto px-4 py-6 pb-20 md:pb-8 md:px-10 md:py-8">
          {children}
        </main>
      </div>

      {/* MOBILE BOTTOM NAVIGATION BAR */}
      <nav className="fixed bottom-0 left-0 right-0 z-50 border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl md:hidden safe-area-pb">
        <div className="grid grid-cols-5 h-16">
          {[
            { href: "/dashboard/home", icon: LayoutDashboard, label: "Home" },
            { href: "/dashboard/plan", icon: Dumbbell, label: "Plan" },
            { href: "/dashboard/today", icon: CalendarCheck, label: "Today", featured: true },
            { href: "/dashboard/assistant", icon: MessageCircle, label: "Coach" },
            { href: "/dashboard/profile", icon: UserCog, label: "Profile" },
          ].map(({ href, icon: Icon, label, featured }) => {
            const active = pathname === href || pathname.startsWith(`${href}/`)
            if (featured) {
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className="flex flex-col items-center justify-center gap-1 -mt-4"
                >
                  <div className={`flex h-12 w-12 items-center justify-center rounded-2xl shadow-lg transition-all ${active ? "bg-gradient-to-br from-purple-600 via-indigo-600 to-cyan-500 shadow-purple-500/30" : "bg-gradient-to-br from-purple-600 to-cyan-500 shadow-purple-500/20 hover:shadow-purple-500/30"}`}>
                    <Icon className="h-5 w-5 text-white" />
                  </div>
                  <span className={`text-[10px] font-medium ${active ? "text-purple-600 dark:text-purple-400" : "text-slate-400 dark:text-slate-500"}`}>{label}</span>
                </Link>
              )
            }
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={`relative flex flex-col items-center justify-center gap-1 transition-colors ${
                  active
                    ? "text-purple-600 dark:text-purple-400"
                    : "text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
                }`}
              >
                <Icon className="h-5 w-5" />
                <span className="text-[10px] font-medium">{label}</span>
                {active && (
                  <span className="absolute bottom-0 mb-1 h-0.5 w-6 rounded-full bg-gradient-to-r from-purple-600 to-cyan-500" />
                )}
              </Link>
            )
          })}
        </div>
      </nav>

      <VoiceAssistant />
    </div>
  )
}
