"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const STORAGE_KEY = "agentic-routine-tasks@v1";
const LOG_LIMIT = 24;
const REMINDER_INTERVAL = 45_000;

const DEFAULT_TASKS = () => {
  const now = new Date();

  const nextAt = (hours, minutes) => {
    const target = new Date(now);
    target.setHours(hours, minutes, 0, 0);
    if (target < now) {
      target.setDate(target.getDate() + 1);
    }

    return target.toISOString();
  };

  return [
    {
      id: "deep-work",
      title: "Deep work sprint",
      due: nextAt(9, 30),
      notes: "90-minute focus block for priority project.",
      frequency: "daily",
      completed: false,
    },
    {
      id: "standup",
      title: "Morning standup",
      due: nextAt(11, 0),
      notes: "Join the daily sync and share blockers.",
      frequency: "weekdays",
      completed: false,
    },
    {
      id: "movement",
      title: "Movement + recharge",
      due: nextAt(17, 30),
      notes: "30-minute workout or walk to reset energy.",
      frequency: "daily",
      completed: false,
    },
  ];
};

const friendlyTime = (iso) => {
  if (!iso) {
    return "Someday";
  }

  const due = new Date(iso);
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  tomorrow.setHours(0, 0, 0, 0);

  const formatter = new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });

  const diffMs = due.getTime() - now.getTime();
  const diffMinutes = Math.round(diffMs / 60000);

  let prefix = formatter.format(due);

  if (due.toDateString() === now.toDateString()) {
    prefix = `Today · ${due.toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    })}`;
  } else if (due.toDateString() === tomorrow.toDateString()) {
    prefix = `Tomorrow · ${due.toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    })}`;
  }

  if (diffMinutes < 0) {
    return `${prefix} (overdue by ${Math.abs(diffMinutes)} min)`;
  }

  if (diffMinutes <= 60) {
    return `${prefix} (in ${diffMinutes} min)`;
  }

  const diffHours = Math.round(diffMinutes / 60);
  if (diffHours <= 24) {
    return `${prefix} (in ${diffHours} hr)`;
  }

  return prefix;
};

const selectFocusTask = (tasks) => {
  const pending = tasks.filter((task) => !task.completed);
  if (!pending.length) {
    return null;
  }

  const sortedByUrgency = [...pending].sort((a, b) => {
    const dueA = a.due ? new Date(a.due).getTime() : Infinity;
    const dueB = b.due ? new Date(b.due).getTime() : Infinity;
    return dueA - dueB;
  });

  return sortedByUrgency[0];
};

const buildDailyPlan = (tasks) => {
  const plan = {
    morning: [],
    midday: [],
    evening: [],
    unscheduled: [],
  };

  const bucketByHour = (task) => {
    if (!task.due) {
      return "unscheduled";
    }
    const hour = new Date(task.due).getHours();
    if (hour < 12) return "morning";
    if (hour < 17) return "midday";
    if (hour <= 23) return "evening";
    return "unscheduled";
  };

  tasks.forEach((task) => {
    if (!task.completed) {
      plan[bucketByHour(task)].push(task);
    }
  });

  return plan;
};

const assistantSummary = (tasks) => {
  if (!tasks.length) {
    return "Your dashboard is clear. Add a task to get a plan in motion.";
  }

  const focus = selectFocusTask(tasks);
  const overdue = tasks.filter(
    (task) =>
      !task.completed &&
      task.due &&
      new Date(task.due).getTime() < Date.now()
  );

  const upcoming = tasks
    .filter(
      (task) =>
        !task.completed &&
        task.due &&
        new Date(task.due).getTime() >= Date.now()
    )
    .sort((a, b) => new Date(a.due) - new Date(b.due))
    .slice(0, 3);

  const lines = [];
  if (focus) {
    lines.push(
      `Priority focus: ${focus.title} (${friendlyTime(focus.due)}). Let's lock it in.`
    );
  }

  if (overdue.length) {
    lines.push(
      `${overdue.length === 1 ? "One task is" : `${overdue.length} tasks are`} running behind. I'll keep nudging until they're wrapped.`
    );
  }

  if (upcoming.length) {
    const previews = upcoming
      .map((task) => `${task.title} (${friendlyTime(task.due)})`)
      .join(", ");
    lines.push(`Upcoming: ${previews}.`);
  }

  if (!overdue.length && !upcoming.length) {
    lines.push("Nothing urgent is queued. Consider scheduling something meaningful.");
  }

  return lines.join(" ");
};

const safeId = () => {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `id-${Math.random().toString(16).slice(2)}`;
};

const createLogEntry = (text, tone = "neutral") => ({
  id: safeId(),
  ts: new Date().toISOString(),
  text,
  tone,
});

const REMINDER_RULES = [
  {
    label: "critical",
    predicate: (minutesUntilDue) => minutesUntilDue < -5,
    throttleMs: 120_000,
    formatter: (task, diff) =>
      `We're ${Math.abs(Math.round(diff))} minutes late on ${task.title}. Need your action now.`,
  },
  {
    label: "due",
    predicate: (minutesUntilDue) => minutesUntilDue >= -5 && minutesUntilDue <= 1,
    throttleMs: 180_000,
    formatter: (task) =>
      `It's time for ${task.title}. Let's mark it complete as soon as you're done.`,
  },
  {
    label: "soon",
    predicate: (minutesUntilDue) => minutesUntilDue > 1 && minutesUntilDue <= 20,
    throttleMs: 420_000,
    formatter: (task, diff) =>
      `${task.title} starts in ${Math.max(2, Math.round(diff))} minutes. Prep anything you need now.`,
  },
];

const speakOut = (text) => {
  if (typeof window === "undefined") return;
  if (!("speechSynthesis" in window)) return;

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.pitch = 1.05;
  utterance.rate = 1.02;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance);
};

export default function Home() {
  const [tasks, setTasks] = useState(() => DEFAULT_TASKS());
  const [hydrated, setHydrated] = useState(false);
  const [assistantLog, setAssistantLog] = useState(() => [
    {
      id: "boot",
      ts: new Date().toISOString(),
      text: "Jarvis-lite online. I'm syncing your day and will keep nudging until it all ships.",
      tone: "neutral",
    },
  ]);
  const [autoVoice, setAutoVoice] = useState(true);
  const [activeReminder, setActiveReminder] = useState(null);
  const reminderTracker = useRef({});
  const [draftTask, setDraftTask] = useState({
    title: "",
    due: "",
    notes: "",
    frequency: "once",
  });

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          setTasks(parsed);
        }
      } catch (error) {
        console.warn("Failed to parse stored tasks", error);
      }
    }

    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated || typeof window === "undefined") {
      return;
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
  }, [tasks, hydrated]);

  const ensureLogEntry = useCallback(
    (entry) => {
      setAssistantLog((prev) => [entry, ...prev].slice(0, LOG_LIMIT));
      if (autoVoice) {
        speakOut(entry.text);
      }
    },
    [autoVoice]
  );

  const handleAddTask = (event) => {
    event.preventDefault();
    if (!draftTask.title.trim()) {
      return;
    }

    const dueIso = draftTask.due
      ? new Date(draftTask.due).toISOString()
      : undefined;

    const newTask = {
      id: crypto.randomUUID(),
      title: draftTask.title.trim(),
      due: dueIso,
      notes: draftTask.notes.trim(),
      frequency: draftTask.frequency,
      completed: false,
      createdAt: new Date().toISOString(),
    };

    setTasks((prev) => [...prev, newTask]);
    ensureLogEntry(
      createLogEntry(
        `Added ${newTask.title}${dueIso ? ` for ${friendlyTime(dueIso)}` : ""}. I'll keep it on your radar.`,
        "positive"
      )
    );

    setDraftTask({
      title: "",
      due: "",
      notes: "",
      frequency: draftTask.frequency,
    });
  };

  const handleToggleTask = (taskId) => {
    let message = null;
    let tone = "positive";

    setTasks((prev) =>
      prev.map((task) => {
        if (task.id !== taskId) {
          return task;
        }

        const completed = !task.completed;

        if (!completed) {
          delete reminderTracker.current[taskId];
          message = `Reset ${task.title}. Back on the list.`;
          tone = "neutral";
          return { ...task, completed };
        }

        if (task.frequency === "daily" || task.frequency === "weekdays") {
          const nextDue = task.due ? new Date(task.due) : new Date();
          // For weekday cadence, skip weekends.
          do {
            nextDue.setDate(nextDue.getDate() + 1);
          } while (
            task.frequency === "weekdays" &&
            (nextDue.getDay() === 0 || nextDue.getDay() === 6)
          );

          message = `Marked ${task.title} complete. Queued the next occurrence automatically.`;
          tone = "positive";

          reminderTracker.current[taskId] = Date.now();

          return {
            ...task,
            completed: false,
            due: nextDue.toISOString(),
            lastCompleted: new Date().toISOString(),
          };
        }

        message = `Marked ${task.title} complete. Great job.`;
        tone = "positive";
        reminderTracker.current[taskId] = Date.now();

        return {
          ...task,
          completed,
          lastCompleted: new Date().toISOString(),
        };
      })
    );

    if (message) {
      ensureLogEntry(createLogEntry(message, tone));
    }
  };

  const handleSnooze = (taskId, minutes = 15) => {
    setTasks((prev) =>
      prev.map((task) => {
        if (task.id !== taskId) return task;
        const due = task.due ? new Date(task.due) : new Date();
        due.setMinutes(due.getMinutes() + minutes);
        reminderTracker.current[taskId] = Date.now();
        return { ...task, due: due.toISOString() };
      })
    );

    const task = tasks.find((item) => item.id === taskId);
    if (task) {
      ensureLogEntry(
        createLogEntry(
          `Snoozed ${task.title} for ${minutes} minutes. I'll ping you again.`,
          "neutral"
        )
      );
    }
  };

  const pendingTasks = useMemo(
    () => tasks.filter((task) => !task.completed),
    [tasks]
  );

  const completedToday = useMemo(() => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return tasks.filter(
      (task) =>
        task.completed &&
        task.lastCompleted &&
        new Date(task.lastCompleted).getTime() >= start.getTime()
    );
  }, [tasks]);

  const pendingCount = pendingTasks.length;

  useEffect(() => {
    if (pendingCount === 0) {
      ensureLogEntry(
        createLogEntry(
          "All tasks are clear. Take a breath or queue something energising.",
          "positive"
        )
      );
    }
  }, [pendingCount, ensureLogEntry]);

  useEffect(() => {
    if (!pendingTasks.length) {
      setActiveReminder(null);
      return;
    }

    const evaluateReminders = () => {
      const now = Date.now();
      let triggered = null;

      pendingTasks.forEach((task) => {
        if (!task.due) {
          return;
        }

        const diffMinutes = (new Date(task.due).getTime() - now) / 60000;
        const rule = REMINDER_RULES.find((candidate) =>
          candidate.predicate(diffMinutes)
        );

        if (!rule) {
          return;
        }

        const last = reminderTracker.current[task.id];
        if (last && now - last < rule.throttleMs) {
          return;
        }

        reminderTracker.current[task.id] = now;
        const text = rule.formatter(task, diffMinutes);
        triggered = { taskId: task.id, text, tone: rule.label };
      });

      if (triggered) {
        setActiveReminder(triggered);
        ensureLogEntry(createLogEntry(triggered.text, triggered.tone));
      }
    };

    evaluateReminders();
    const interval = setInterval(evaluateReminders, REMINDER_INTERVAL);
    return () => clearInterval(interval);
  }, [pendingTasks, ensureLogEntry]);

  const plan = useMemo(() => buildDailyPlan(tasks), [tasks]);
  const focusTask = useMemo(() => selectFocusTask(tasks), [tasks]);
  const dashboardSummary = useMemo(() => assistantSummary(tasks), [tasks]);

  return (
    <div className="layout">
      <div className="column column--primary">
        <header className="hero">
          <div>
            <p className="hero__eyebrow">Agentic control · Always-on reminders</p>
            <h1>Jarvis-lite daily operator</h1>
            <p className="hero__subtitle">{dashboardSummary}</p>
          </div>
          <div className="controls">
            <label className="toggle">
              <input
                type="checkbox"
                checked={autoVoice}
                onChange={(event) => setAutoVoice(event.target.checked)}
              />
              <span>Voice nudges</span>
            </label>
          </div>
        </header>

        {focusTask && (
          <section className="focus-card">
            <div className="focus-card__header">
              <h2>Current focus</h2>
              <span className="focus-card__time">
                {friendlyTime(focusTask.due)}
              </span>
            </div>
            <p className="focus-card__title">{focusTask.title}</p>
            {focusTask.notes && (
              <p className="focus-card__notes">{focusTask.notes}</p>
            )}
            <div className="focus-card__actions">
              <button onClick={() => handleToggleTask(focusTask.id)}>
                {focusTask.completed ? "Reset" : "Mark done"}
              </button>
              <button onClick={() => handleSnooze(focusTask.id, 10)}>
                Snooze 10m
              </button>
            </div>
          </section>
        )}

        <section className="planner">
          <h2>Today's flow</h2>
          <div className="planner__grid">
            {["morning", "midday", "evening", "unscheduled"].map((slot) => (
              <div key={slot} className="planner__column">
                <h3>{slot === "unscheduled" ? "Backlog" : slot}</h3>
                <ul>
                  {plan[slot].length === 0 && (
                    <li className="empty">No tasks here yet.</li>
                  )}
                  {plan[slot].map((task) => (
                    <li key={task.id} className="task-card">
                      <div className="task-card__main">
                        <div className="task-card__title">{task.title}</div>
                        <div className="task-card__meta">
                          {friendlyTime(task.due)} · {task.frequency}
                        </div>
                        {task.notes && (
                          <p className="task-card__notes">{task.notes}</p>
                        )}
                      </div>
                      <div className="task-card__actions">
                        <button onClick={() => handleToggleTask(task.id)}>
                          Done
                        </button>
                        <button onClick={() => handleSnooze(task.id)}>
                          Snooze
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        <section className="new-task">
          <h2>Queue new task</h2>
          <form onSubmit={handleAddTask}>
            <div className="field">
              <label>What needs attention?</label>
              <input
                type="text"
                value={draftTask.title}
                onChange={(event) =>
                  setDraftTask((prev) => ({
                    ...prev,
                    title: event.target.value,
                  }))
                }
                placeholder="Write proposal outline"
                required
              />
            </div>
            <div className="field-row">
              <div className="field">
                <label>Due time</label>
                <input
                  type="datetime-local"
                  value={draftTask.due}
                  onChange={(event) =>
                    setDraftTask((prev) => ({
                      ...prev,
                      due: event.target.value,
                    }))
                  }
                />
              </div>
              <div className="field">
                <label>Cadence</label>
                <select
                  value={draftTask.frequency}
                  onChange={(event) =>
                    setDraftTask((prev) => ({
                      ...prev,
                      frequency: event.target.value,
                    }))
                  }
                >
                  <option value="once">One-off</option>
                  <option value="daily">Daily</option>
                  <option value="weekdays">Weekdays</option>
                </select>
              </div>
            </div>
            <div className="field">
              <label>Notes</label>
              <textarea
                value={draftTask.notes}
                onChange={(event) =>
                  setDraftTask((prev) => ({
                    ...prev,
                    notes: event.target.value,
                  }))
                }
                placeholder="Context, location, meeting link..."
                rows={3}
              />
            </div>
            <button type="submit" className="submit">
              Add to routine
            </button>
          </form>
        </section>
      </div>

      <aside className="column column--assistant">
        <section className="assistant-panel">
          <header>
            <h2>Assistant feed</h2>
            <p>I track tasks, announce reminders, and keep score.</p>
          </header>
          <ul className="assistant-log">
            {assistantLog.map((entry) => (
              <li key={entry.id} className={`assistant-log__item ${entry.tone}`}>
                <time>
                  {new Date(entry.ts).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </time>
                <p>{entry.text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="progress">
          <header>
            <h2>Momentum</h2>
            <p>{completedToday.length} tasks closed today.</p>
          </header>
          <ul>
            {completedToday.map((task) => (
              <li key={task.id}>
                <span>{task.title}</span>
                <time>
                  {task.lastCompleted
                    ? new Date(task.lastCompleted).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })
                    : "—"}
                </time>
              </li>
            ))}
            {completedToday.length === 0 && (
              <li className="empty">No wins logged yet. Let's change that.</li>
            )}
          </ul>
        </section>

        {activeReminder && (
          <div className={`reminder ${activeReminder.tone}`}>
            <p>{activeReminder.text}</p>
            <div className="reminder__actions">
              <button onClick={() => handleToggleTask(activeReminder.taskId)}>
                Mark done
              </button>
              <button onClick={() => handleSnooze(activeReminder.taskId, 15)}>
                Snooze 15m
              </button>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
