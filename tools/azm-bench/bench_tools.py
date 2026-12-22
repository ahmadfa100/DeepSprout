"""Compare local Ollama models on Azm's tool-selection task.

Usage: python -I tools/azm-bench/bench_tools.py qwen3.5:4b qwen3:8b
Measures tool-selection accuracy, argument validity, latency and load time.
Uses the same tool schema shape as AzmTools.cs (kept small on purpose).
"""
import json, sys, time, urllib.request

OLLAMA = "http://127.0.0.1:11434/api/chat"

def tool(name, description, props=None, required=None):
    return {"type": "function", "function": {"name": name, "description": description,
            "parameters": {"type": "object", "properties": props or {}, "required": required or []}}}

TOOLS = [
    tool("get_today", "Today's scheduled plan actions, due review and upcoming registered sessions."),
    tool("get_recovery_plan", "The user's current recovery plan: status, goal, practice days, minutes and this week's actions."),
    tool("get_activities", "Practices the user can do now, with their current level for each practice family."),
    tool("get_garden", "Recorded achievements that grew the user's Garden."),
    tool("get_insights", "Recorded evidence for a period: practices, offline routine check-ins, browser usage, weekly reviews.",
         {"period": {"type": "string", "enum": ["this-week", "last-week", "last-28-days"]},
          "compare_to": {"type": "string", "enum": ["none", "previous-period"]}}, ["period"]),
    tool("get_shield_status", "Digital Shield browser-extension status and the usage reminder settings."),
    tool("search_opportunities", "Search published initiatives, sessions and outdoor activities.",
         {"query": {"type": "string"}, "city": {"type": "string"},
          "mode": {"type": "string", "enum": ["any", "online", "in-person", "hybrid"]}}, ["query"]),
    tool("get_my_registrations", "The user's session registrations and outdoor bookings."),
    tool("propose_plan_adjustment", "Prepare a weekly-review plan change for the user to confirm.",
         {"practice_days": {"type": "integer", "minimum": 1, "maximum": 5},
          "minutes": {"type": "integer", "enum": [5, 10, 15, 20]},
          "practice": {"type": "string", "enum": ["depth", "listening", "visual-observation", "digital-judgment"]}}),
    tool("propose_protection_session", "Prepare a manual website protection session for the user to confirm.",
         {"sites": {"type": "array", "items": {"type": "string"}}, "minutes": {"type": "integer", "minimum": 5, "maximum": 240}}, ["sites", "minutes"]),
    tool("propose_reminder", "Prepare a reminder the user can confirm.",
         {"text": {"type": "string"}, "days": {"type": "array", "items": {"type": "string", "enum": ["mon","tue","wed","thu","fri","sat","sun"]}},
          "time": {"type": "string", "description": "24h HH:MM"}, "kind": {"type": "string", "enum": ["reminder", "weekly-summary"]}}, ["text", "days", "time"]),
    tool("draft_community_post", "Draft a community post for the user to edit. Never publishes.",
         {"topic": {"type": "string"}}, ["topic"]),
    tool("open_page", "Navigate to a DeepSprout page.",
         {"page": {"type": "string", "enum": ["home", "roadmap", "activities", "shield", "garden", "insights", "explore", "community", "weekly-review", "profile"]}}, ["page"]),
]

SYSTEM = ("You are Azm, DeepSprout's calm assistant. Use a tool whenever the user asks about their own data or wants an action. "
          "Never invent data. Proposals are only prepared; the user confirms them. Current page: {page}.")

CASES = [
    ("home", "What should I do next today?", {"get_today"}),
    ("roadmap", "Can you explain my current plan?", {"get_recovery_plan"}),
    ("roadmap", "I only have 10 minutes a day now, can we make my plan lighter, maybe 2 practice days?", {"propose_plan_adjustment"}),
    ("activities", "Which practice can I do right now?", {"get_activities"}),
    ("garden", "Why did my garden grow?", {"get_garden"}),
    ("insights", "How did this week compare to last week?", {"get_insights"}),
    ("shield", "Is my browser extension connected?", {"get_shield_status"}),
    ("shield", "Block youtube and instagram for 45 minutes", {"propose_protection_session"}),
    ("explore", "Find me outdoor hiking activities in Amman", {"search_opportunities"}),
    ("explore", "What sessions am I registered for?", {"get_my_registrations"}),
    ("home", "Remind me to walk every Monday evening at 7", {"propose_reminder"}),
    ("home", "Give me a weekly summary on Friday morning", {"propose_reminder"}),
    ("community", "Help me write a post about my first week without TikTok", {"draft_community_post"}),
    ("home", "Take me to the weekly review", {"open_page"}),
    ("explore", "Any online workshops about photography?", {"search_opportunities"}),
    ("home", "Hi Azm, how are you?", set()),
]

def call(model, page, prompt, think=False):
    body = {"model": model, "stream": False, "think": think, "keep_alive": "10m",
            "options": {"temperature": 0.1, "num_ctx": 4096},
            "messages": [{"role": "system", "content": SYSTEM.format(page=page)}, {"role": "user", "content": prompt}],
            "tools": TOOLS}
    req = urllib.request.Request(OLLAMA, json.dumps(body).encode(), {"Content-Type": "application/json"})
    t = time.perf_counter()
    with urllib.request.urlopen(req, timeout=180) as r:
        data = json.load(r)
    return data, time.perf_counter() - t

def valid_args(name, args):
    spec = next(t["function"]["parameters"] for t in TOOLS if t["function"]["name"] == name)
    if not isinstance(args, dict): return False
    for key in spec["required"]:
        if key not in args: return False
    for key, value in args.items():
        p = spec["properties"].get(key)
        if p is None: return False
        if "enum" in p and value not in p["enum"]: return False
    return True

for model in sys.argv[1:]:
    # warm load
    t = time.perf_counter(); call(model, "home", "hello"); load = time.perf_counter() - t
    ok = args_ok = 0; times = []; rows = []
    for page, prompt, expected in CASES:
        data, secs = call(model, page, prompt)
        calls = data["message"].get("tool_calls") or []
        names = {c["function"]["name"] for c in calls}
        hit = names == expected if expected else not calls
        aok = all(valid_args(c["function"]["name"], c["function"]["arguments"]) for c in calls)
        ok += hit; args_ok += aok; times.append(secs)
        rows.append((hit, aok, round(secs, 2), prompt[:50], sorted(names), [c["function"]["arguments"] for c in calls]))
    times.sort()
    print(f"\n=== {model}: tool accuracy {ok}/{len(CASES)}, valid args {args_ok}/{len(CASES)}, "
          f"median {times[len(times)//2]:.2f}s, p90 {times[int(len(times)*0.9)]:.2f}s, first-call incl. load {load:.1f}s")
    for r in rows: print("  ", "OK " if r[0] else "MISS", "args-ok" if r[1] else "ARGS-BAD", r[2], r[3], r[4], json.dumps(r[5])[:160])
