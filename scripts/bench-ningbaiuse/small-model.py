"""Run the locked eight target-selection tasks on a local llama.cpp CPU server."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
import statistics
import subprocess
import sys
import time
import urllib.request

SELECT = """Choose the control named by the task. Reply with only its bracketed row number, without brackets. Examples:
[83] button: Print document {#print-5} -> 83
- [67] Button "Continue" [id=528930] -> 67
0/0 matching rows -> -1
Ignore other numbers, especially ids, totals and window_id. For repeated buttons read the Group above each one. If the required control is absent, answer -1."""
SEARCH = """You are choosing a substring for a UI search box. Reply with just ONE short search term, with no quotes or commas. Prefer the named item/group in the task (including its number) so the user can inspect all of that item's controls. For a generic action, copy its label from the preview when possible. Keep visible words in their original language.
Example: 需要看 Folder 25 的内容 -> Folder 25
Example: change theme in Workspace -> Workspace"""
MODEL_HASH = "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db"

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("observations", type=Path, help="output of grounding.mjs, or - for live controls")
parser.add_argument("weights", type=Path, help="official Qwen2.5-0.5B-Instruct Q4_K_M GGUF")
parser.add_argument("server", type=Path, help="llama-server executable (measured with b12864)")
parser.add_argument("output", type=Path)
parser.add_argument("--preview", type=Path, help="also measure preview -> model-chosen query, using this native capture directory")
parser.add_argument("--installer", type=Path, help="prior Host installer module for comparative runs")
args = parser.parse_args()
with args.weights.open("rb") as weights:
    digest = hashlib.sha256()
    for chunk in iter(lambda: weights.read(1024 * 1024), b""):
        digest.update(chunk)
    assert digest.hexdigest() == MODEL_HASH, "Unexpected model revision"
live = args.observations == Path("-")
if live and (os.name != "nt" or args.preview):
    parser.error("Live controls use a Windows UIA fixture and the direct route.")
if not live:
    tasks = [task for task in json.loads(args.observations.read_text(encoding="utf-8")) if task["expected"] is not None]
    assert len(tasks) == 8
with socket.socket() as listener:
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]
origin = f"http://127.0.0.1:{port}"
key = secrets.token_urlsafe(24)
client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0


def complete(system, user, limit):
    payload = {"messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
               "temperature": 0, "seed": 42, "max_tokens": limit, "cache_prompt": False}
    req = urllib.request.Request(origin + "/v1/chat/completions", data=json.dumps(payload).encode(),
                                 headers={"Content-Type": "application/json", "Authorization": "Bearer " + key})
    start = time.perf_counter()
    with client.open(req, timeout=150) as resp:
        result = json.load(resp)
    return {"reply": result["choices"][0]["message"]["content"].strip(), "usage": result["usage"],
            "seconds": round(time.perf_counter() - start, 3)}


def select(view, goal):
    return complete(SELECT, "Observation:\n" + view + "\n\nTask: " + goal + "\nRow number:", 12)


def lookup(task_id, query):
    script = Path(__file__).with_name("grounding.mjs")
    cmd = ["node", str(script), str(args.preview), "--lookup", str(args.installer or "-"), task_id]
    response = subprocess.run(cmd, check=True, input=json.dumps(query).encode(), capture_output=True, creationflags=flags)
    return json.loads(response.stdout)


run_args = [str(args.server.resolve()), "-m", str(args.weights.resolve()), "--host", "127.0.0.1", "--port", str(port),
            "--offline", "--no-cache-prompt", "--no-warmup", "--parallel", "1", "--ctx-size", "8192",
            "-ngl", "0", "-t", "4", "-tb", "6", "--api-key", key]
results = []
with args.output.with_suffix(".log").open("wb") as logs:
    server = subprocess.Popen(run_args, creationflags=flags, stdin=subprocess.DEVNULL, stdout=logs, stderr=logs)
    try:
        for attempt in range(200):
            if server.poll() is not None:
                raise RuntimeError("Server exited during startup")
            try:
                with client.open(origin + "/health", timeout=1):
                    break
            except OSError:
                time.sleep(.25)
        else:
            raise TimeoutError("Local model load timed out")
        if live:
            command = ["node", "--experimental-import-meta-resolve", str(Path(__file__).with_name("live-grounding.mjs")),
                       str(args.output.resolve())]
            if args.installer:
                command.append(str(args.installer.resolve()))
            settings = {"model": "Qwen2.5-0.5B-Instruct Q4_K_M", "modelSha256": MODEL_HASH,
                        "selectSystem": SELECT, "origin": origin, "key": key}
            measured = subprocess.run(command, input=json.dumps(settings).encode(), stdout=subprocess.PIPE,
                                      stderr=subprocess.STDOUT, creationflags=flags, timeout=420)
            sys.stdout.buffer.write(measured.stdout)
            measured.check_returncode()
            sys.exit(0)
        for task in tasks:
            goal = task["goal"]
            paths = {"direct": [select(task["view"], goal)]}
            if args.preview:
                preview = lookup(task["id"], "")
                search = complete(SEARCH, "Preview:\n" + preview + "\n\nTask: " + goal + "\nSearch box:", 24)
                paths["preview"] = [search, select(lookup(task["id"], search["reply"][:240]), goal)]
            for route, calls in paths.items():
                results.append({"id": task["id"], "route": route, "calls": calls,
                                "correct": calls[-1]["reply"] == str(task["expected"]),
                                "tokens": sum(call["usage"]["total_tokens"] for call in calls),
                                "seconds": sum(call["seconds"] for call in calls)})
    finally:
        server.terminate()
        try:
            server.wait(timeout=10)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait()
summary = {}
for route in sorted({row["route"] for row in results}):
    rows = [row for row in results if row["route"] == route]
    summary[route] = {"correct": sum(row["correct"] for row in rows), "total": len(rows),
                      "tokens": sum(row["tokens"] for row in rows),
                      "medianSeconds": statistics.median(row["seconds"] for row in rows)}
report = {"modelSha256": MODEL_HASH, "selectionPrompt": SELECT, "searchPrompt": SEARCH,
          "seed": 42, "temperature": 0, "cases": results, "summary": summary}
args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(json.dumps(summary))
