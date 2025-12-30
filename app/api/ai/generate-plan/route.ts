import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { GoogleGenerativeAI } from "@google/generative-ai";

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

if (!GEMINI_API_KEY) {
  throw new Error("GEMINI_API_KEY is not set in environment variables.");
}

const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);

// Function to list available models via REST API
async function listAvailableModels(): Promise<string[]> {
  // Try v1 API first (stable), then v1beta as fallback
  const apiVersions = ["v1", "v1beta"];

  for (const version of apiVersions) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/${version}/models?key=${GEMINI_API_KEY}`
      );

      if (!response.ok) {
        console.warn(`[Gemini] ${version} API returned ${response.status}, trying next...`);
        continue;
      }

      const data = await response.json();

      if (data.models) {
        const availableModels = data.models
          .filter((m: any) =>
            m.supportedGenerationMethods?.includes("generateContent")
          )
          .map((m: any) => {
            // Extract model name (remove "models/" prefix if present)
            const name = m.name.replace(/^models\//, "");
            return name;
          });
        console.log(`[Gemini] Available models from ${version} API:`, availableModels);
        return availableModels;
      }
    } catch (error) {
      console.warn(`[Gemini] Failed to list models from ${version}:`, error);
      continue;
    }
  }

  console.warn("[Gemini] Could not list models from any API version");
  return [];
}

function validatePlan(plan: any) {
  if (!Array.isArray(plan)) return false;

  for (const day of plan) {
    if (typeof day.day !== "string") return false;
    if (!Array.isArray(day.tasks)) return false;

    for (const task of day.tasks) {
      if (
        typeof task.subject !== "string" ||
        typeof task.topic !== "string" ||
        typeof task.duration_minutes !== "number"
      ) {
        return false;
      }
    }
  }

  return true;
}

export async function POST(req: Request) {
  try {
    const { userId } = await req.json();

    if (!userId) {
      return NextResponse.json(
        { error: "Missing userId" },
        { status: 400 }
      );
    }

    // --------- Smart Regeneration Logic: Preserve completed tasks ---------
    // Check for existing study plan(s) - we'll reuse the plan if it exists
    const { data: existingPlans, error: findPlanError } = await supabaseAdmin
      .from("study_plans")
      .select("id")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1);

    if (findPlanError) {
      return NextResponse.json(
        { error: "Failed to check for existing study plan" },
        { status: 500 }
      );
    }

    let existingPlanId: string | null = null;
    let completedTasks: any[] = [];

    if (existingPlans && existingPlans.length > 0) {
      existingPlanId = existingPlans[0].id;

      // Fetch all existing tasks for this plan
      const { data: existingTasks, error: fetchTasksError } = await supabaseAdmin
        .from("tasks")
        .select("*")
        .eq("study_plan_id", existingPlanId);

      if (fetchTasksError) {
        return NextResponse.json(
          { error: "Failed to fetch existing tasks" },
          { status: 500 }
        );
      }

      // Separate completed and incomplete tasks
      if (existingTasks) {
        completedTasks = existingTasks.filter((task: any) => task.completed === true);
        const incompleteTaskIds = existingTasks
          .filter((task: any) => task.completed === false)
          .map((task: any) => task.id);

        // Delete only incomplete tasks (preserve completed ones)
        if (incompleteTaskIds.length > 0) {
          const { error: deleteTasksError } = await supabaseAdmin
            .from("tasks")
            .delete()
            .in("id", incompleteTaskIds);

          if (deleteTasksError) {
            return NextResponse.json(
              { error: "Failed to delete incomplete tasks" },
              { status: 500 }
            );
          }
        }
      }
    }
    // ------------- End smart regeneration logic -------------

    // 1. Fetch subjects (ADMIN client bypasses RLS)
    const { data: subjects, error } = await supabaseAdmin
      .from("subjects")
      .select("name, difficulty, exam_date")
      .eq("user_id", userId);

    if (error || !subjects || subjects.length === 0) {
      return NextResponse.json(
        { error: "No subjects found" },
        { status: 400 }
      );
    }

    // 2. Build prompt
    const prompt = `
You are an academic planner AI.

Generate a 7-day study plan in JSON format.

Subjects:
${subjects
  .map(
    (s) =>
      `- ${s.name} (${s.difficulty}), exam on ${s.exam_date ?? "N/A"}`
  )
  .join("\n")}

Rules:
- Balance workload
- Hard subjects get more time
- Include revision
- Avoid burnout

Return ONLY valid JSON:
{
  "plan": [
    {
      "day": "Monday",
      "tasks": [
        {
          "subject": "",
          "topic": "",
          "duration_minutes": 60
        }
      ]
    }
  ]
}
`;

    // 3. List available models and use the first one that works
    let text = null;
    let lastError: any = null;

    // Get list of available models
    const availableModels = await listAvailableModels();

    // Fallback to common model names if listing fails
    const modelsToTry = availableModels.length > 0
      ? availableModels
      : ["gemini-1.5-pro", "gemini-1.5-flash", "gemini-pro"];

    for (const modelName of modelsToTry) {
      try {
        const model = genAI.getGenerativeModel({ model: modelName });
        const result = await model.generateContent([prompt]);
        const response = result.response;
        text = response.text();
        console.log(`[Gemini] Successfully used model: ${modelName}`);
        break; // Success, exit loop
      } catch (genErr) {
        lastError = genErr;
        console.warn(`[Gemini] Model ${modelName} failed, trying next...`, (genErr as any)?.message);
        continue; // Try next model
      }
    }

    if (!text) {
      console.error("[Gemini] All models failed. Last error:", lastError);
      return NextResponse.json(
        { 
          error: "Gemini generateContent failed", 
          details: (lastError as any)?.message || lastError,
          triedModels: modelsToTry,
          availableModels: availableModels
        },
        { status: 502 }
      );
    }

    // 4. Try to safely parse as JSON (Gemini may return extra text)
    let planJson = null;
    try {
      // Extract the first valid JSON object in the string
      const match = text.match(/\{[\s\S]*\}/);
      if (match) {
        planJson = JSON.parse(match[0]);
      } else {
        throw new Error("No JSON object found in response.");
      }
    } catch (e) {
      // If can't parse, return the raw text
      console.error("[Gemini] Could not parse JSON:", e, "Raw text:", text);
      return NextResponse.json({
        error: "Gemini did not return valid JSON",
        raw: text,
      }, { status: 502 });
    }

    // 5. Validate the plan structure
    if (!planJson.plan || !validatePlan(planJson.plan)) {
      return NextResponse.json(
        { error: "Invalid plan structure returned from AI" },
        { status: 502 }
      );
    }

    // 6. Create or reuse study plan in database
    let planRow: any;
    
    if (existingPlanId) {
      // Reuse existing plan (smart regeneration)
      const { data: existingPlan, error: fetchPlanError } = await supabaseAdmin
        .from("study_plans")
        .select("*")
        .eq("id", existingPlanId)
        .single();

      if (fetchPlanError) {
        return NextResponse.json(
          { error: "Failed to fetch existing study plan" },
          { status: 500 }
        );
      }

      planRow = existingPlan;
    } else {
      // Create new plan (first time generation)
      const { data: newPlan, error: planError } = await supabaseAdmin
        .from("study_plans")
        .insert({ user_id: userId })
        .select()
        .single();

      if (planError) {
        return NextResponse.json(
          { error: "Failed to create study plan" },
          { status: 500 }
        );
      }

      planRow = newPlan;
    }

    // 7. Prepare tasks for insertion
    // Convert weekday strings (e.g., "Monday") to actual DATE values
    const today = new Date();
    const currentDayOfWeek = today.getDay();

    // Find next Monday (or today if Monday)
    const daysToMonday =
      currentDayOfWeek === 0 ? 1 :
      currentDayOfWeek === 1 ? 0 :
      8 - currentDayOfWeek;

    const mondayDate = new Date(today);
    mondayDate.setDate(today.getDate() + daysToMonday);

    const weekdayMap: Record<string, number> = {
      Sunday: 0,
      Monday: 1,
      Tuesday: 2,
      Wednesday: 3,
      Thursday: 4,
      Friday: 5,
      Saturday: 6,
    };

    // Generate new tasks from AI plan
    const newTaskRows = planJson.plan.flatMap((day: any) => {
      const normalizedWeekday = day.day.trim();
      const targetDayOfWeek = weekdayMap[normalizedWeekday];

      if (targetDayOfWeek === undefined) {
        throw new Error(`Invalid weekday: ${day.day}`);
      }

      const daysFromMonday =
        targetDayOfWeek === 0 ? 6 : targetDayOfWeek - 1;

      const targetDate = new Date(mondayDate);
      targetDate.setDate(mondayDate.getDate() + daysFromMonday);

      const dateValue = targetDate.toISOString().split("T")[0];

      return day.tasks.map((task: any) => ({
        study_plan_id: planRow.id,
        day: dateValue,
        subject: task.subject,
        topic: task.topic,
        duration_minutes: task.duration_minutes,
        completed: false,
      }));
    });

    // 8. Prevent duplicate tasks by checking against existing completed tasks
    // Create a set of existing task signatures (day + subject + topic) to avoid duplicates
    const existingTaskSignatures = new Set<string>();
    completedTasks.forEach((task: any) => {
      const dayStr = typeof task.day === "string"
        ? (task.day.length > 10 ? task.day.slice(0, 10) : task.day)
        : new Date(task.day).toISOString().split("T")[0];
      const signature = `${dayStr}|${task.subject}|${task.topic}`;
      existingTaskSignatures.add(signature);
    });

    // Filter out tasks that would duplicate existing completed tasks
    const tasksToInsert = newTaskRows.filter((task: any) => {
      const dayStr = typeof task.day === "string"
        ? (task.day.length > 10 ? task.day.slice(0, 10) : task.day)
        : new Date(task.day).toISOString().split("T")[0];
      const signature = `${dayStr}|${task.subject}|${task.topic}`;
      return !existingTaskSignatures.has(signature);
    });

    // 9. Insert new tasks into database (only if there are tasks to insert)
    if (tasksToInsert.length > 0) {
      const { error: taskError } = await supabaseAdmin
        .from("tasks")
        .insert(tasksToInsert);

      if (taskError) {
        return NextResponse.json(
          { error: "Failed to save tasks" },
          { status: 500 }
        );
      }
    }

    // 10. Return the plan (format unchanged for API compatibility)
    // Note: This returns the newly generated plan structure, but the database
    // now contains both preserved completed tasks and newly generated tasks
    return NextResponse.json({
      planId: planRow.id,
      plan: planJson.plan,
    });
  } catch (err) {
    console.error("AI GENERATE ERROR:", err);
    return NextResponse.json(
      { error: "Failed to generate study plan" },
      { status: 500 }
    );
  }
}
