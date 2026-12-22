"""Calibrate Azm's semantic search threshold with qwen3-embedding on sample catalog texts."""
import json, math, time, urllib.request
def embed(texts):
    req = urllib.request.Request("http://127.0.0.1:11434/api/embed", json.dumps({"model": "qwen3-embedding:0.6b", "input": texts}).encode(), {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r: return json.load(r)["embeddings"]
def cos(a, b): return sum(x*y for x, y in zip(a, b)) / math.sqrt(sum(x*x for x in a) * sum(y*y for y in b))
docs = {
 "Dibeen camp": "Dibeen Forest Conservation and Field-Learning Camp. Camp. Green Horizons. Jerash. outdoor in person",
 "Responsible AI": "Responsible AI and bias assessment. Applied AI Bootcamp. Nebras Academy. Online",
 "Azure deploy": "Deployment to Azure App Service. Applied AI Bootcamp. Nebras Academy. Online",
 "Data mapping": "Data analysis and mapping workshop. Field data course. Green Horizons. InPerson",
 "Pre-camp": "Pre-camp briefing and equipment check. Dibeen camp. Green Horizons. InPerson",
 "Mock interviews": "Mock technical interviews. Applied AI Bootcamp. Nebras Academy. Online",
}
queries = ["something outdoors like hiking", "nature", "online workshops about programming", "photography", "career help", "being outside with friends", "cooking class"]
t = time.perf_counter(); dv = embed(list(docs.values())); print(f"doc embed {time.perf_counter()-t:.2f}s")
for q in queries:
    t = time.perf_counter(); qv = embed([f"Instruct: Find community opportunities that match this request\nQuery: {q}"])[0]; dt = time.perf_counter()-t
    scores = sorted(((cos(qv, v), k) for k, v in zip(docs, dv)), reverse=True)
    print(f"{q!r:40} {dt:.2f}s  " + "  ".join(f"{k}={s:.3f}" for s, k in scores))
