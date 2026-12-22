"""Measure grounded answer generation after a tool result (streaming TTFT, tokens/s, invented numbers)."""
import json, re, sys, time, urllib.request
OLLAMA = "http://127.0.0.1:11434/api/chat"
TOOL_RESULT = {"cycle": {"status": "Active", "week": 2, "day": 9, "goal": "reduce-scrolling"},
  "today": [{"kind": "Practice", "title": "Spot the Difference: Market Stall", "family": "Visual Observation & Analysis", "minutes": 10, "status": "Due"},
            {"kind": "Routine", "title": "A 10-minute walk or some movement", "status": "Due"}],
  "weeklyReview": {"week": 1, "status": "Overdue"},
  "thisWeek": {"scheduled": 6, "completed": 2, "missed": 1}}
SYSTEM = ("You are Azm, DeepSprout's calm assistant. Answer in at most 3 short sentences. Use ONLY facts in tool results. "
          "Never invent numbers, dates or scores. If something is not in the data, say you don't have it.")
def run(model):
    msgs = [{"role": "system", "content": SYSTEM}, {"role": "user", "content": "What should I do next today?"},
            {"role": "assistant", "content": "", "tool_calls": [{"function": {"name": "get_today", "arguments": {}}}]},
            {"role": "tool", "tool_name": "get_today", "content": json.dumps(TOOL_RESULT)}]
    body = {"model": model, "stream": True, "think": False, "keep_alive": "10m", "options": {"temperature": 0.3, "num_ctx": 4096}, "messages": msgs}
    req = urllib.request.Request(OLLAMA, json.dumps(body).encode(), {"Content-Type": "application/json"})
    t = time.perf_counter(); first = None; text = ""; final = {}
    with urllib.request.urlopen(req, timeout=180) as r:
        for line in r:
            d = json.loads(line)
            piece = d.get("message", {}).get("content", "")
            if piece and first is None: first = time.perf_counter() - t
            text += piece
            if d.get("done"): final = d
    total = time.perf_counter() - t
    tps = final.get("eval_count", 0) / (final.get("eval_duration", 1) / 1e9)
    nums = set(re.findall(r"\d+", text)) - set(re.findall(r"\d+", json.dumps(TOOL_RESULT)))
    return first, total, tps, text.strip(), nums
for model in sys.argv[1:]:
    for i in range(3):
        first, total, tps, text, nums = run(model)
        print(f"{model} run{i}: TTFT {first:.2f}s total {total:.2f}s {tps:.0f} tok/s invented-numbers={sorted(nums)}\n   {text[:300]}")
