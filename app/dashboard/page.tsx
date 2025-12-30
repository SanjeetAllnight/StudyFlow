"use client";

import { useEffect, useState, useMemo } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
import CircularProgress from "@/components/ui/CircularProgress";

type Subject = {
  id: string;
  name: string;
  difficulty: string;
  exam_date: string | null;
};

type Task = {
  id: string;
  day: string;
  subject: string;
  topic: string;
  duration_minutes: number;
  completed?: boolean;
  created_at?: string;
};

type StudyPlan = {
  id: string;
  tasks: Task[];
};

function formatDate(str: string): string {
  // "YYYY-MM-DD" → "YYYY-MM-DD"
  return str.split("T")[0];
}

function todayDateStr() {
  return new Date().toISOString().split("T")[0];
}

function getDayDifference(a: string, b: string) {
  // a, b in "YYYY-MM-DD"
  const one = new Date(a);
  const two = new Date(b);
  // Ignore hours
  one.setHours(0, 0, 0, 0);
  two.setHours(0, 0, 0, 0);
  const diff = one.getTime() - two.getTime();
  return Math.round(diff / (1000 * 60 * 60 * 24));
}

export default function DashboardPage() {
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [userId, setUserId] = useState<string | null>(null);

  // form state
  const [name, setName] = useState("");
  const [difficulty, setDifficulty] = useState("medium");
  const [examDate, setExamDate] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [plan, setPlan] = useState<StudyPlan | null>(null);

  // study plan AI generation state
  const [generating, setGenerating] = useState(false);

  // Burnout/streak states
  const [taskTimestamps, setTaskTimestamps] = useState<{ [taskId: string]: string }>({});
  const [streak, setStreak] = useState(0);
  const [completedToday, setCompletedToday] = useState(false);
  const [burnoutStatus, setBurnoutStatus] = useState<null | "good" | "warning" | "burnout">(null);
  const [streakTooltip, setStreakTooltip] = useState("");

  /* ---------------- FETCH SUBJECTS ---------------- */
  const fetchSubjects = async () => {
    const { data, error } = await supabase
      .from("subjects")
      .select("id, name, difficulty, exam_date")
      .order("created_at", { ascending: false });

    if (!error && data) {
      setSubjects(data);
    }
  };

  /* ---------------- FETCH LATEST PLAN ---------------- */
  const fetchLatestPlan = async () => {
    // Need to include created_at for streak/burnout logic
    const { data, error } = await supabase
      .from("study_plans")
      .select(
        `
        id,
        tasks (
          id,
          day,
          subject,
          topic,
          duration_minutes,
          completed,
          created_at
        )
      `
      )
      .order("created_at", { ascending: false })
      .limit(1)
      .single();

    if (!error && data) {
      setPlan(data);
    }
  };

  /* ---------------- SESSION CHECK ---------------- */
  useEffect(() => {
    const checkSession = async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (!session) {
        router.push("/auth/login");
        return;
      }

      setUserId(session.user.id);
      await fetchSubjects();
      await fetchLatestPlan();
      setLoading(false);
    };

    checkSession();
  }, [router]);

  /* ---------------- ADD SUBJECT ---------------- */
  const handleAddSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);

    if (!userId) return;

    const { error } = await supabase.from("subjects").insert({
      user_id: userId,
      name,
      difficulty,
      exam_date: examDate || null,
    });

    if (error) {
      setMessage(error.message);
    } else {
      setMessage("✅ Subject added successfully");
      setName("");
      setDifficulty("medium");
      setExamDate("");
      await fetchSubjects();
    }
  };

  /* ---------------- GENERATE STUDY PLAN ---------------- */
  const handleGeneratePlan = async () => {
    if (!userId) {
      alert("No user session found.");
      return;
    }

    setGenerating(true);
    try {
      const response = await fetch("/api/ai/generate-plan", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ userId }),
      });

      if (!response.ok) {
        let msg = "Failed to generate study plan.";
        try {
          const data = await response.json();
          if (data?.error) msg = data.error;
        } catch {}
        alert(msg);
        setGenerating(false);
        return;
      }
      await fetchLatestPlan();
    } catch (err: any) {
      alert("An error occurred while generating the study plan.");
    } finally {
      setGenerating(false);
    }
  };

  /* ---------------- TASK COMPLETION HANDLER ---------------- */
  // Optimistic update: update UI immediately, then sync with database
  const handleToggleTask = async (taskId: string, completed: boolean) => {
    // Optimistically update local state
    if (plan) {
      setPlan({
        ...plan,
        tasks: plan.tasks.map((task) =>
          task.id === taskId ? { ...task, completed } : task
        ),
      });
    }

    // Sync with database in background
    try {
      const { error } = await supabase
        .from("tasks")
        .update({ completed })
        .eq("id", taskId);

      if (error) {
        // If update fails, revert optimistic update by refetching
        console.error("Failed to update task:", error);
        await fetchLatestPlan();
      }
    } catch (err) {
      console.error("Error updating task:", err);
      // Revert on error
      await fetchLatestPlan();
    }
  };

  /* ---------------- CALCULATE PROGRESS ---------------- */
  const progress = useMemo(() => {
    if (!plan?.tasks || plan.tasks.length === 0) return { percentage: 0, completed: 0, total: 0 };
    const total = plan.tasks.length;
    const completedCount = plan.tasks.filter((t) => !!t.completed).length;
    return {
      percentage: Math.round((completedCount / total) * 100),
      completed: completedCount,
      total: total,
    };
  }, [plan]);

  /* ---------------- CALCULATE PER-DAY PROGRESS ---------------- */
  const dayProgress = useMemo(() => {
    if (!plan?.tasks || plan.tasks.length === 0) return {};
    
    const dayMap: Record<string, { completed: number; total: number }> = {};
    
    for (const task of plan.tasks) {
      const dayStr = typeof task.day === "string"
        ? (task.day.length > 10 ? task.day.slice(0, 10) : task.day)
        : new Date(task.day).toISOString().split("T")[0];
      
      if (!dayMap[dayStr]) {
        dayMap[dayStr] = { completed: 0, total: 0 };
      }
      
      dayMap[dayStr].total++;
      if (task.completed) {
        dayMap[dayStr].completed++;
      }
    }
    
    // Convert to percentages
    const result: Record<string, number> = {};
    for (const [day, data] of Object.entries(dayMap)) {
      result[day] = data.total > 0 ? Math.round((data.completed / data.total) * 100) : 0;
    }
    
    return result;
  }, [plan]);

  /* ---------------- CALCULATE STUDY STREAK ---------------- */
  // Count consecutive days (including today) where at least one task was completed
  const studyStreak = useMemo(() => {
    if (!plan?.tasks || plan.tasks.length === 0) return 0;

    // Build a set of dates that have at least one completed task
    const completedDates = new Set<string>();
    for (const task of plan.tasks) {
      if (task.completed) {
        // Format day as YYYY-MM-DD
        const dayStr = typeof task.day === "string"
          ? (task.day.length > 10 ? task.day.slice(0, 10) : task.day)
          : new Date(task.day).toISOString().split("T")[0];
        completedDates.add(dayStr);
      }
    }

    if (completedDates.size === 0) return 0;

    const today = todayDateStr();
    let streak = 0;
    let currentDate = today;

    // Count consecutive days starting from today going backward
    // Check up to 365 days back (reasonable limit)
    for (let i = 0; i < 365; i++) {
      if (completedDates.has(currentDate)) {
        streak++;
        // Move to previous day
        const prevDate = new Date(currentDate);
        prevDate.setDate(prevDate.getDate() - 1);
        currentDate = prevDate.toISOString().split("T")[0];
      } else {
        // No completed task on this day - streak ends
        break;
      }
    }

    return streak;
  }, [plan]);

  /* ---------------- BURNOUT DETECTION ---------------- */
  // Calculate daily study minutes and detect burnout conditions
  const burnoutDetection = useMemo(() => {
    if (!plan?.tasks || plan.tasks.length === 0) {
      return { isBurnout: false, reason: null };
    }

    // Build day-by-day analysis: date -> { totalMinutes, subjectMinutes: { subject: minutes } }
    const dayAnalysis: Record<string, { totalMinutes: number; subjectMinutes: Record<string, number> }> = {};

    for (const task of plan.tasks) {
      // Format day as YYYY-MM-DD
      const dayStr = typeof task.day === "string"
        ? (task.day.length > 10 ? task.day.slice(0, 10) : task.day)
        : new Date(task.day).toISOString().split("T")[0];

      if (!dayAnalysis[dayStr]) {
        dayAnalysis[dayStr] = { totalMinutes: 0, subjectMinutes: {} };
      }

      // Add to daily total
      dayAnalysis[dayStr].totalMinutes += task.duration_minutes;

      // Track per-subject minutes
      if (!dayAnalysis[dayStr].subjectMinutes[task.subject]) {
        dayAnalysis[dayStr].subjectMinutes[task.subject] = 0;
      }
      dayAnalysis[dayStr].subjectMinutes[task.subject] += task.duration_minutes;
    }

    // Check burnout conditions
    const sortedDays = Object.keys(dayAnalysis).sort();

    // 1. Check if daily total > 300 minutes OR any single subject > 180 minutes
    for (const day of sortedDays) {
      const analysis = dayAnalysis[day];
      
      // Daily total exceeds 300 minutes
      if (analysis.totalMinutes > 300) {
        return {
          isBurnout: true,
          reason: `Daily study time (${analysis.totalMinutes} min) exceeds recommended limit`,
        };
      }

      // Any single subject exceeds 180 minutes
      for (const [subject, minutes] of Object.entries(analysis.subjectMinutes)) {
        if (minutes > 180) {
          return {
            isBurnout: true,
            reason: `${subject} has ${minutes} minutes scheduled, exceeding recommended limit`,
          };
        }
      }
    }

    // 2. Check for 3 consecutive heavy days (>240 minutes)
    let consecutiveHeavyDays = 0;
    for (const day of sortedDays) {
      const analysis = dayAnalysis[day];
      
      if (analysis.totalMinutes > 240) {
        consecutiveHeavyDays++;
        if (consecutiveHeavyDays >= 3) {
          return {
            isBurnout: true,
            reason: "3 consecutive days with heavy study load (>240 min/day)",
          };
        }
      } else {
        // Reset counter if day is not heavy
        consecutiveHeavyDays = 0;
      }
    }

    return { isBurnout: false, reason: null };
  }, [plan]);

  // ----- Burnout / Streak + Advanced Analysis -----
  const advancedStats = useMemo(() => {
    if (!plan?.tasks) return {
      streak: 0,
      completedToday: false,
      burnoutStatus: "good",
      completionRate: 0,
      unfinishedToday: 0,
      lastStreakDate: "", // for tooltip
    };
    const nowDay = todayDateStr();

    // Step 1: Build a date → bool map: did user complete a task on day X?
    // Also: create a list of all scheduled days as "YYYY-MM-DD"
    // Also: count the streak as consecutive days with at least one completion

    // For completed tasks, we want to know when they were completed. But since we only have .completed, 
    // and possibly no "completed_at" timestamp, so we just check if .completed true and check the task's scheduled day.

    // Map: datestring ("YYYY-MM-DD") → { scheduled: count, completed: count }
    const dayMap: Record<string, { scheduled: number, completed: number }> = {};

    for (const t of plan.tasks) {
      // day is a DATE, format as YYYY-MM-DD
      const dayStr = typeof t.day === "string" 
        ? (t.day.length > 10 ? t.day.slice(0, 10) : t.day)
        : new Date(t.day).toISOString().split("T")[0];
      if (!dayMap[dayStr]) dayMap[dayStr] = { scheduled: 0, completed: 0 };
      dayMap[dayStr].scheduled += 1;
      if (t.completed) {
        dayMap[dayStr].completed += 1;
      }
    }

    // Gather all scheduled days (plan range, sorted)
    const allDays = Object.keys(dayMap).sort(); // ascending (earliest...latest)
    // For streak, want most recent first
    const descDays = [...allDays].sort((a, b) => getDayDifference(b, a));

    // Calculate current streak: How many days up to today (going backward), did user keep at least 1 completion?
    let streak = 0;
    let foundToday = false;
    let lastCompletedDay: string = "";

    for (let i = descDays.indexOf(nowDay); i >= 0; i--) {
      const d = descDays[i];
      // Days must be contiguous backward starting from today (or last study day before today if today is future)
      if (
        i < descDays.length - 1 &&
        getDayDifference(descDays[i], descDays[i + 1]) !== -1
      ) {
        // Non-contiguous: streak breaks
        break;
      }
      if (dayMap[d].completed > 0) {
        streak++;
        if (!foundToday && d === nowDay) foundToday = true;
        if (i === descDays.indexOf(nowDay)) lastCompletedDay = d;
      } else {
        // No completed on that day: streak ends here unless it's today and we haven't had any tasks for today (e.g., a rest day)
        // But the rule states only consecutive *completed* days count in streak.
        break;
      }
    }

    // If no tasks scheduled for today at all, but yesterday had a streak, show yesterday's as last streak
    // But with current rules, streak is always the count of consecutive prior days.

    // Did user complete any task today?
    const completedToday = !!dayMap[nowDay]?.completed;

    // Plan completion %
    const total = plan.tasks.length;
    const finished = plan.tasks.filter((t) => !!t.completed).length;
    const completionRate = total === 0 ? 0 : Math.round((finished / total) * 100);

    // Unfinished tasks scheduled for today (today's scheduled - completed)
    const unfinishedToday = (dayMap[nowDay]?.scheduled || 0) - (dayMap[nowDay]?.completed || 0);

    // Burnout rules
    // 1) Plan completion < 40%
    const riskLowCompletion = completionRate < 40;
    // 2) >4 unfinished tasks today
    const riskTooManyTasksToday = unfinishedToday > 4;
    // 3) User had a streak (past few days at least one task done), but did not complete any today
    const riskStreakBroken = streak >= 1 && !completedToday;

    let burnoutStatus: "good" | "warning" | "burnout" = "good";
    if (riskLowCompletion || riskTooManyTasksToday || riskStreakBroken) {
      if (riskLowCompletion && (riskTooManyTasksToday || riskStreakBroken)) {
        burnoutStatus = "burnout";
      } else {
        burnoutStatus = "warning";
      }
    }

    return {
      streak,
      completedToday,
      burnoutStatus,
      completionRate,
      unfinishedToday,
      lastStreakDate: streak > 0 ? descDays[descDays.indexOf(nowDay) - (streak - 1)] || "" : "",
    };
  }, [plan]);

  // Track advanced stats for display and status banner
  const streakDisplay =
    advancedStats.streak > 0
      ? `🔥 ${advancedStats.streak}-day streak`
      : "No streak yet";

  let statusBannerText = "";
  let statusBannerColor = "";
  if (advancedStats.burnoutStatus === "good") {
    statusBannerText = "You're on track";
    statusBannerColor = "bg-green-500";
  } else if (advancedStats.burnoutStatus === "warning") {
    statusBannerText = "Take it easy today";
    statusBannerColor = "bg-yellow-400";
  } else if (advancedStats.burnoutStatus === "burnout") {
    statusBannerText = "Burnout risk detected";
    statusBannerColor = "bg-red-500";
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-[#fafafa] flex items-center justify-center">
        <p className="text-slate-600">Loading...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#fafafa] flex flex-col">
      <Header />
      <main className="flex-1 pt-24 pb-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4 }}
            className="mb-10"
          >
            <h1 className="text-5xl font-semibold text-slate-900 mb-3 tracking-tight leading-tight">Study Dashboard</h1>
            <p className="text-base text-slate-500 leading-relaxed">Plan your studies and track your progress</p>
          </motion.div>

          {/* Two-column layout: Main content + Sticky Progress Panel */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 lg:gap-8">
            {/* Left Column: Main Content */}
            <div className="lg:col-span-2 space-y-6">
              {/* ---------------- ADD SUBJECT FORM ---------------- */}
              <motion.section
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, delay: 0.1 }}
                className="bg-white rounded-xl shadow-sm border border-gray-100 p-7"
              >
                <h2 className="text-xl font-semibold text-slate-900 mb-6 pb-3 border-b border-gray-100 tracking-tight">
                  Add Subject
                </h2>
                <form onSubmit={handleAddSubject} className="space-y-5">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-2 leading-relaxed">
                      Subject Name
                    </label>
                    <input
                      type="text"
                      placeholder="e.g., Mathematics, History"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="w-full border border-gray-200 rounded-lg px-4 py-3 text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all text-base"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-2 leading-relaxed">
                      Difficulty Level
                    </label>
                    <select
                      value={difficulty}
                      onChange={(e) => setDifficulty(e.target.value)}
                      className="w-full border border-gray-200 rounded-lg px-4 py-3 text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all text-base"
                      aria-label="Select difficulty"
                    >
                      <option value="easy">Easy</option>
                      <option value="medium">Medium</option>
                      <option value="hard">Hard</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-2 leading-relaxed">
                      Exam Date <span className="text-slate-400 font-normal">(Optional)</span>
                    </label>
                    <input
                      type="date"
                      value={examDate}
                      onChange={(e) => setExamDate(e.target.value)}
                      className="w-full border border-gray-200 rounded-lg px-4 py-3 text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all text-base"
                      aria-label="Exam date"
                    />
                  </div>

                  <button
                    type="submit"
                    className="w-full bg-blue-600 hover:bg-blue-700 text-white font-semibold px-6 py-3.5 rounded-lg transition-all shadow-sm hover:shadow-md text-base"
                  >
                    Add Subject
                  </button>

                {message && (
                  <motion.p
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className={`text-sm text-center py-2 ${message.includes("✅") ? "text-green-600" : "text-red-600"}`}
                  >
                    {message}
                  </motion.p>
                )}
              </form>
            </motion.section>

            {/* ---------------- SUBJECT LIST ---------------- */}
            <motion.section
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, delay: 0.2 }}
              className="bg-white rounded-xl shadow-sm border border-gray-100 p-6"
            >
              <h2 className="text-xl font-semibold text-slate-900 mb-5 pb-3 border-b border-gray-100 tracking-tight">
                Your Subjects
              </h2>

              {subjects.length === 0 ? (
                <p className="text-sm text-slate-500 text-center py-8 leading-relaxed">No subjects added yet. Add your first subject above.</p>
              ) : (
                <ul className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {subjects.map((subject, index) => (
                    <motion.li
                      key={subject.id}
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.3, delay: 0.3 + index * 0.05 }}
                      whileHover={{ y: -2 }}
                      className="border border-gray-200 rounded-lg p-4 hover:shadow-md hover:border-blue-200 transition-all bg-white cursor-pointer"
                    >
                      <p className="font-semibold text-base text-slate-900 mb-2 leading-snug">{subject.name}</p>
                      <div className="space-y-1">
                        <p className="text-xs text-slate-600 leading-relaxed">
                          <span className="font-medium text-slate-700">Difficulty:</span>{" "}
                          <span className="capitalize">{subject.difficulty}</span>
                        </p>
                        {subject.exam_date && (
                          <p className="text-xs text-slate-600 leading-relaxed">
                            <span className="font-medium text-slate-700">Exam:</span> {subject.exam_date}
                          </p>
                        )}
                      </div>
                    </motion.li>
                  ))}
                </ul>
              )}
            </motion.section>

            {/* ---------------- GENERATE STUDY PLAN BUTTON ---------------- */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, delay: 0.3 }}
              className="flex justify-center"
            >
            <motion.button
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              className="bg-blue-600 hover:bg-blue-700 text-white px-10 py-4 rounded-lg font-semibold text-base transition-all shadow-md hover:shadow-lg disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:shadow-md"
              onClick={handleGeneratePlan}
              disabled={generating}
            >
              {generating ? "Generating study plan..." : "Generate Study Plan"}
            </motion.button>
            </motion.div>

            {/* ---------------- STUDY PLAN WITH PROGRESS + STATUS ---------------- */}
            {plan?.tasks && (
              <motion.section
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, delay: 0.4 }}
                className="bg-white rounded-xl shadow-sm border border-gray-100 p-6"
              >
                {/* ---- Status Banner ---- */}
                <div
                  className={`${statusBannerColor} text-white px-5 py-3 rounded-lg flex items-center justify-between mb-5 shadow-sm`}
                  role="status"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-sm">{statusBannerText}</span>
                  </div>
                  <span className="text-xs font-medium opacity-90">{streakDisplay}</span>
                </div>

                {/* ---- Study Streak Banner ---- */}
                <div className="mb-5 px-4 py-3 bg-blue-50 border border-blue-100 rounded-lg flex items-center justify-center">
                  <span className="text-sm font-medium text-blue-900">
                    {studyStreak > 0 ? (
                      <span>
                        🔥 <span className="font-semibold">{studyStreak}</span> day{studyStreak !== 1 ? "s" : ""} streak
                      </span>
                    ) : (
                      <span>Start today&apos;s streak</span>
                    )}
                  </span>
                </div>

                {/* ---- Burnout Warning Banner ---- */}
                {burnoutDetection.isBurnout && (
                  <div className="mb-5 px-4 py-3 bg-amber-50 border border-amber-100 rounded-lg flex items-center justify-center">
                    <span className="text-xs text-amber-800 text-center leading-relaxed">
                      ⚠️ You&apos;ve been studying intensely. Consider a lighter day or revision.
                    </span>
                  </div>
                )}

                <h2 className="text-xl font-semibold text-slate-900 mb-6 pb-3 border-b border-gray-100 tracking-tight">
                  Your Study Plan
                </h2>

                {/* Tasks grouped by date */}
                <div className="space-y-5">
                  {Object.entries(
                    plan.tasks.reduce((acc: any, task: Task) => {
                      // day is a DATE, format consistently
                      const dayKey = typeof task.day === "string"
                        ? (task.day.length > 10 ? task.day.slice(0, 10) : task.day)
                        : new Date(task.day).toISOString().split("T")[0];
                      acc[dayKey] = acc[dayKey] || [];
                      acc[dayKey].push(task);
                      return acc;
                    }, {})
                  ).map(([day, tasks]: any) => {
                    const dayProgressValue = dayProgress[day] || 0;
                    const dayTasks = tasks as Task[];
                    const dayCompleted = dayTasks.filter(t => t.completed).length;
                    const dayTotal = dayTasks.length;
                    
                    return (
                      <div key={day} className="border border-gray-200 rounded-xl p-6 bg-gray-50/30 shadow-sm">
                        <div className="mb-5">
                          <h3 className="font-semibold text-lg text-slate-900 mb-3 tracking-tight">
                            {new Date(day).toLocaleDateString("en-US", {
                              weekday: "long",
                              month: "long",
                              day: "numeric",
                            })}
                          </h3>
                          {/* Per-day progress bar */}
                          <div className="flex items-center gap-3 mb-4">
                            <div className="flex-1 h-2.5 rounded-full bg-gray-200 overflow-hidden">
                              <motion.div
                                initial={{ width: 0 }}
                                animate={{ width: `${dayProgressValue}%` }}
                                transition={{ duration: 0.5 }}
                                className="h-full rounded-full bg-blue-600"
                              ></motion.div>
                            </div>
                            <span className="text-xs font-semibold text-slate-600 whitespace-nowrap">
                              <span className="text-slate-900">{dayCompleted}</span> / {dayTotal}
                            </span>
                          </div>
                        </div>

                        <ul className="space-y-2.5">
                          {dayTasks.map((task: Task, i: number) => (
                            <li
                              key={task.id || i}
                              className={`flex items-center justify-between border rounded-lg p-4 transition-all ${
                                task.completed
                                  ? "bg-white/50 border-gray-200 opacity-70"
                                  : "bg-white border-gray-200 hover:border-blue-200 hover:shadow-sm"
                              }`}
                            >
                              <div className="flex items-center gap-4 w-full min-w-0">
                                <motion.input
                                  type="checkbox"
                                  checked={!!task.completed}
                                  onChange={async (e) =>
                                    await handleToggleTask(task.id, e.target.checked)
                                  }
                                  whileTap={{ scale: 0.9 }}
                                  className="w-5 h-5 cursor-pointer text-blue-600 focus:ring-2 focus:ring-blue-500 focus:ring-offset-1 rounded border-gray-300 flex-shrink-0 transition-all hover:scale-110 checked:bg-blue-600 checked:border-blue-600"
                                  aria-label={`Mark ${task.subject} - ${task.topic} as completed`}
                                />
                                <div className="flex flex-col w-full min-w-0">
                                  <p className={`font-semibold text-base leading-snug ${
                                    task.completed 
                                      ? "line-through text-slate-400" 
                                      : "text-slate-900"
                                  }`}>
                                    {task.subject}
                                  </p>
                                  <p className={`text-sm mt-1 leading-relaxed ${
                                    task.completed 
                                      ? "text-slate-400" 
                                      : "text-slate-600"
                                  }`}>
                                    {task.topic}
                                  </p>
                                </div>
                              </div>
                              <span className={`text-sm font-semibold ml-4 whitespace-nowrap flex-shrink-0 ${
                                task.completed 
                                  ? "text-slate-400" 
                                  : "text-blue-600"
                              }`}>
                                {task.duration_minutes} min
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              </motion.section>
            )}
            </div>

            {/* Right Column: Sticky Progress Overview Panel */}
          <div className="lg:col-span-1">
            <div className="lg:sticky lg:top-28">
              <motion.section
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.4, delay: 0.5 }}
                className="bg-white rounded-xl shadow-sm border border-gray-100 p-6"
              >
                <h2 className="text-xl font-semibold text-slate-900 mb-6 pb-3 border-b border-gray-100 tracking-tight">
                  Progress Overview
                </h2>
                
                {plan?.tasks && plan.tasks.length > 0 ? (
                  <div className="space-y-7">
                    {/* Overall Progress - Circular */}
                    <div className="flex flex-col items-center">
                      <div className="mb-2">
                        <p className="text-xs font-medium text-slate-500 text-center mb-4">Overall Progress</p>
                        <CircularProgress
                          percentage={progress.percentage}
                          size={140}
                          strokeWidth={10}
                          showLabel={true}
                        />
                      </div>
                      <p className="text-sm text-slate-600 mt-5 text-center leading-relaxed">
                        <span className="font-bold text-slate-900 text-base">{progress.completed}</span>{" "}
                        <span className="text-slate-500">of</span>{" "}
                        <span className="font-semibold text-slate-700">{progress.total}</span> tasks completed
                      </p>
                    </div>

                    {/* Study Streak */}
                    <div className="pt-6 border-t border-gray-100">
                      <div className="text-center">
                        <p className="text-xs font-medium text-slate-500 mb-3">Study Streak</p>
                        <motion.div
                          animate={{ scale: [1, 1.1, 1] }}
                          transition={{ duration: 2, repeat: Infinity, repeatDelay: 3 }}
                          className="text-4xl mb-3"
                        >
                          🔥
                        </motion.div>
                        <p className="text-base font-semibold text-slate-900 mb-1">
                          {studyStreak > 0 ? `${studyStreak} day${studyStreak !== 1 ? "s" : ""} streak` : "No streak yet"}
                        </p>
                        <p className="text-xs text-slate-500 mt-1 leading-relaxed">Keep going!</p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-slate-500 text-center py-8 leading-relaxed">
                    Generate a study plan to see your progress
                  </p>
                )}
              </motion.section>
            </div>
          </div>
        </div>
        </div>
      </main>
      <Footer />
    </div>
  );
}
