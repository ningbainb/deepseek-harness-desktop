"""Offline token count for measured nbfast transcripts with public V3.2 chat formatting."""
import ast
import argparse
import hashlib
import json
import statistics
import sys
from functools import lru_cache
from pathlib import Path
from urllib.request import urlopen

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--out", required=True, type=Path, help="external evidence directory used by collect.mjs")
parser.add_argument("--fetch-assets", action="store_true", help="fetch pinned public data and exit")
options = parser.parse_args()
directory = options.out.resolve()
if directory.is_relative_to(Path(__file__).resolve().parents[2]):
    parser.error("--out must be outside the repository")
directory.mkdir(parents=True, exist_ok=True)

revision = "a7e62ac04ecb2c0a54d736dc46601c5606cf10a6"
assets = {
    "deepseek-v32-tokenizer.json": "cd050be35cae877f8f0aa847f45aa87e23835a56ca32b29b28545597852784e5",
    "official-encoding-reference.txt": "5e068c2ba2a6e5ebe37a49bb005650c507e7935d77a32f3f7c11ee071498b370",
    "deepseek-v32-LICENSE": "f2c6c602815669d292889e5be8c802f2ed950653b77999b1584e8e6aed25d040",
}
remote_paths = {
    "deepseek-v32-tokenizer.json": "tokenizer.json",
    "official-encoding-reference.txt": "encoding/encoding_dsv32.py",
    "deepseek-v32-LICENSE": "LICENSE",
}
for name, want in assets.items():
    path = directory / name
    if options.fetch_assets and not path.exists():
        url = f"https://huggingface.co/deepseek-ai/DeepSeek-V3.2/resolve/{revision}/{remote_paths[name]}"
        with urlopen(url, timeout=60) as response:
            content = response.read(8 * 1024 * 1024 + 1)
        if hashlib.sha256(content).hexdigest() != want:
            raise ValueError(f"Unexpected SHA-256 for {url}")
        path.write_bytes(content)
    if hashlib.sha256(path.read_bytes()).hexdigest() != want:
        raise ValueError(f"Unexpected SHA-256 for {path}")
if options.fetch_assets:
    print("Pinned public model assets verified.")
    sys.exit(0)
sys.path.insert(0, str(directory / "vendor"))
import tokenizers
from tokenizers import Tokenizer

if tokenizers.__version__ != "0.22.1":
    raise ValueError("The fixture requires tokenizers==0.22.1")
tok = Tokenizer.from_file(str(directory / "deepseek-v32-tokenizer.json"))

# Import only a single static public prompt string. No downloaded Python is executed.
reference = ast.parse((directory / "official-encoding-reference.txt").read_bytes())
static_header = next(ast.literal_eval(statement.value) for statement in reference.body
                     if isinstance(statement, ast.Assign)
                     and getattr(statement.targets[0], "id", "") == "TOOLS_SYSTEM_TEMPLATE")
dsml = "｜DSML｜"

@lru_cache(maxsize=2048)
def tokens(text):
    return len(tok.encode(text, add_special_tokens=False).ids)

def canonical(value):
    return json.dumps(value, ensure_ascii=False)

def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))

@lru_cache(maxsize=32)
def catalog(version, names):
    schemas = "\n".join(canonical(traces["registry"][version]["specs"][name]) for name in names)
    return static_header.format(tool_schemas=schemas, dsml_token=dsml,
                                thinking_start_token="<think>", thinking_end_token="</think>"), tokens(schemas)

def generated_call(step):
    parameters = []
    for name, value in step["args"].items():
        string = isinstance(value, str)
        text = value if string else canonical(value)
        parameters.append(f'<{dsml}parameter name="{name}" string="{str(string).lower()}">{text}</{dsml}parameter>')
    rendered = "\n".join(parameters)
    return (f'\n\n<{dsml}function_calls>\n<{dsml}invoke name="{step["name"]}">\n'
            f'{rendered}\n</{dsml}invoke>\n</{dsml}function_calls><｜end▁of▁sentence｜>')

def measure(version, task, sample):
    body = f'<｜User｜>{task["prompt"]}<｜Assistant｜></think>'
    rounds = []
    for index, step in enumerate([*sample["steps"], {"visible": sample["finalVisible"]}]):
        names = tuple(step["visible"])
        header, schema_count = catalog(version, names)
        prompt = "<｜begin▁of▁sentence｜>" + traces["registry"][version]["guide"] + "\n\n" + header + body
        row = {"request": index + 1, "visible": names, "schemaTokens": schema_count, "inputTokens": tokens(prompt)}
        rounds.append(row)
        if "name" not in step:
            break
        completion = generated_call(step)
        row.update({
            "tool": step["name"], "argumentTokens": tokens(compact(step["args"])),
            "outputCallTokens": tokens(completion), "resultTokens": tokens(step["content"]),
        })
        body += (completion + "\n\n<function_results>\n<result>" + step["content"]
                 + "</result>\n</function_results>\n\n</think>")
    inputs = sum(r["inputTokens"] for r in rounds)
    outputs = sum(r.get("outputCallTokens", 0) for r in rounds)
    return {
        "input": inputs, "generatedCalls": outputs, "total": inputs + outputs,
        "terminalContext": rounds[-1]["inputTokens"],
        "results": sum(r.get("resultTokens", 0) for r in rounds),
        "args": sum(r.get("argumentTokens", 0) for r in rounds),
        "toolCalls": len(rounds) - 1,
        "hostMillis": round(sum(s["elapsedMs"] for s in sample["steps"]), 2),
        "rounds": rounds,
    }

traces = json.loads((directory / "wire-traces.json").read_text(encoding="utf-8"))
all_results = {
    "model": "deepseek-ai/DeepSeek-V3.2", "revision": revision, "tokenizers": tokenizers.__version__,
    "assetSha256": assets, "baseline": traces["baseline"], "currentHead": traces["currentHead"],
    "currentHashes": traces["currentHashes"], "baselineBundleSha256": traces["baselineBundleSha256"],
    "samplesPerRoute": traces["reps"], "node": traces["node"], "scenarios": {},
}
for task_name, task in traces["scenarios"].items():
    routes = {}
    summary = {
        "prompt": task["prompt"], "routes": routes, "verified": task["traces"]["baseline/resident"][0]["verified"],
    }
    for route, samples in task["traces"].items():
        version = route.split("/")[0]
        measures = [measure(version, task, sample) for sample in samples]
        keys = [key for key in measures[0] if key != "rounds"]
        medians = {key: statistics.median(s[key] for s in measures) for key in keys}
        primary = min(measures, key=lambda m: abs(m["total"] - medians["total"]))
        base = routes.get("baseline/resident", {}).get("median", medians)
        routes[route] = {
            "median": medians,
            "range": {key: [min(m[key] for m in measures), max(m[key] for m in measures)] for key in keys},
            "relativeTotalSavingsPct": round((1 - medians["total"] / base["total"]) * 100, 2),
            "relativeResultSavingsPct": round((1 - medians["results"] / base["results"]) * 100, 2),
            "medianTotalSampleRounds": primary["rounds"], "allTotals": [m["total"] for m in measures],
        }
        print(task_name, route, medians["results"], medians["total"], routes[route]["relativeTotalSavingsPct"])
    all_results["scenarios"][task_name] = summary

# Require non-regression on the broad workloads, including the earlier two-call shortcut.
comparisons = [
    ("inventory", "baseline/resident", "current/resident-find"),
    ("deep", "baseline/resident", "current/resident-find"),
    ("deep", "baseline/resident-window", "current/resident-find-window"),
    ("project", "baseline/resident", "current/resident-find"),
]
checks = []
for task, previous, updated in comparisons:
    routes = all_results["scenarios"][task]["routes"]
    before = routes[previous]["median"]["total"]
    after = routes[updated]["median"]["total"]
    checks.append({
        "task": task, "baseline": previous, "current": updated, "previousTokens": before,
        "currentTokens": after, "savingPct": round((1 - after / before) * 100, 2), "passed": after <= before,
    })
all_results["broadRegressionChecks"] = checks
(directory / "token-results.json").write_text(json.dumps(all_results, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
if any(not check["passed"] for check in checks):
    sys.exit("Broad retrieval regressed. See broadRegressionChecks in token-results.json.")
