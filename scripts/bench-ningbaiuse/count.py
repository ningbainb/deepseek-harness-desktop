"""Count uncached, minimal DeepSeek V3.2 tool turns from the collected synthetic workload."""
import argparse
import ast
import hashlib
import json
from pathlib import Path

from tokenizers import Tokenizer, __version__


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("directory", type=Path, help="capture and trace directory")
parser.add_argument("assets", type=Path, help="verified public assets from bench-nbfast-search")
parser.add_argument("--grounding", type=Path, help="goal observations written by grounding.mjs")
args = parser.parse_args()
if __version__ != "0.22.1":
    raise ValueError("Use tokenizers==0.22.1")
tokenizer_path = args.assets / "deepseek-v32-tokenizer.json"
reference_path = args.assets / "official-encoding-reference.txt"
for path, expected in [(tokenizer_path, "cd050be35cae877f8f0aa847f45aa87e23835a56ca32b29b28545597852784e5"),
                       (reference_path, "5e068c2ba2a6e5ebe37a49bb005650c507e7935d77a32f3f7c11ee071498b370")]:
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError(f"Unexpected model asset: {path}")
model = Tokenizer.from_file(str(tokenizer_path))
module = ast.parse(reference_path.read_bytes())
header = next(ast.literal_eval(stmt.value) for stmt in module.body if isinstance(stmt, ast.Assign)
              and getattr(stmt.targets[0], "id", "") == "TOOLS_SYSTEM_TEMPLATE")
trace = json.loads((args.directory / "observation-traces.json").read_text(encoding="utf-8"))
dsml = "｜DSML｜"


def tokens(text):
    return len(model.encode(text, add_special_tokens=False).ids)


def native_call(name, parameters):
    fields = []
    for key, value in parameters.items():
        string = isinstance(value, str)
        encoded = value if string else json.dumps(value, ensure_ascii=False)
        fields.append(f'<{dsml}parameter name="{key}" string="{str(string).lower()}">{encoded}</{dsml}parameter>')
    body = "\n".join(fields)
    return f'\n\n<{dsml}function_calls>\n<{dsml}invoke name="{name}">\n{body}\n</{dsml}invoke>\n</{dsml}function_calls><｜end▁of▁sentence｜>'


def tool_prefix(names):
    schemas = "\n".join(json.dumps(trace["schemas"][name], ensure_ascii=False) for name in names)
    system = header.format(tool_schemas=schemas, dsml_token=dsml,
                           thinking_start_token="<think>", thinking_end_token="</think>")
    return "<｜begin▁of▁sentence｜>" + system


def trajectory(prompt, names, steps, final_names=None):
    prefix = tool_prefix(names)
    context = f"<｜User｜>{prompt}<｜Assistant｜></think>"
    inputs, outputs = [tokens(prefix + context)], []
    for index, (name, params, result) in enumerate(steps):
        call = native_call(name, params)
        outputs.append(tokens(call))
        context += call + "\n\n<function_results>\n<result>" + result + "</result>\n</function_results>\n\n</think>"
        if index == len(steps) - 1 and final_names is not None:
            prefix = tool_prefix(final_names)
        inputs.append(tokens(prefix + context))
    return {"inputs": inputs, "generatedCalls": outputs, "total": sum(inputs + outputs)}


if args.grounding:
    counts = []
    for sample in json.loads(args.grounding.read_text(encoding="utf-8")):
        name = sample["native"]
        full = trajectory(sample["goal"], [name], [(name, sample["args"], sample["full"])])
        actual = trajectory(sample["goal"], sample["initialTools"], [(name, sample["args"], sample["view"])],
                            final_names=sample["finalTools"])
        counts.append({"id": sample["id"], "nativeOnly": full, "actual": actual,
                       "initialTools": sample["initialTools"], "finalTools": sample["finalTools"]})
    output = args.grounding.with_name(args.grounding.stem + "-tokens.json")
    output.write_text(json.dumps(counts, indent=2) + "\n", encoding="utf-8")
    print([(r["id"], r["nativeOnly"]["total"], r["actual"]["total"]) for r in counts])
    raise SystemExit(0)


results = []
for row in trace["rows"]:
    name, prompt = row["native"], row["prompt"]
    args_native = row["nativeArgs"]
    # The helper's actual hint is recorded by the registered production tool.
    suggested = json.JSONDecoder().raw_decode(row["hint"].split(" with ", 1)[1])[0]
    direct = [(name, args_native, row["source"])]
    prepared = [("ningbaiuse", row["helperArgs"], row["hint"]),
                (name, {**args_native, **suggested}, row["output"])]
    catalog = [name, "ningbaiuse"]
    base = trajectory(prompt, [name], direct)
    direct_installed = trajectory(prompt, catalog, [(name, args_native, row["direct"])])
    prepared_total = trajectory(prompt, catalog, prepared)
    source_tokens, direct_tokens, view_tokens = tokens(row["source"]), tokens(row["direct"]), tokens(row["output"])
    delta = direct_installed["total"] - prepared_total["total"]
    if row["id"] in ("browser-overview", "browser-target", "browser-missing") and prepared_total["total"] >= base["total"]:
        raise ValueError(f'{row["id"]}: preparation exceeds the single native tool baseline')
    result = {"id": row["id"], "nativeTokens": source_tokens, "installedDirectTokens": direct_tokens, "viewTokens": view_tokens,
              "nativeBytes": row["nativeBytes"], "viewBytes": row["outputBytes"], "projectionMs": row["projectionMs"],
              "directBaseline": base, "directWithHelperAvailable": direct_installed, "prepared": prepared_total,
              "savedVsInstalled": delta, "preparationOverheadTokens": direct_tokens - view_tokens - delta}
    results.append(result)
    print(row["id"], source_tokens, view_tokens, direct_installed["total"], prepared_total["total"], delta)
full = next(row for row in trace["rows"] if row["id"] == "window-overview")
filtered = next(row for row in trace["rows"] if row["id"] == "window-native-search")
win_name = full["native"]
native_paths = {}
for label, names in [("nativeOnly", [win_name]), ("helperAlsoVisible", [win_name, "ningbaiuse"])]:
    native_paths[label] = {}
    for path, row in [("full", full), ("filtered", filtered)]:
        content = row["source"] if label == "nativeOnly" else row["direct"]
        native_paths[label][path] = trajectory(filtered["prompt"], names, [(win_name, row["nativeArgs"], content)])
print("Windows Save, one native call", {mode: {key: value["total"] for key, value in paths.items()}
                                        for mode, paths in native_paths.items()})
report = {"model": "deepseek-ai/DeepSeek-V3.2", "revision": "a7e62ac04ecb2c0a54d736dc46601c5606cf10a6",
          "tokenizers": __version__, "rows": results, "nativeWindowsSave": native_paths,
          "nativeWindowStructuredContent": trace["nativeWindows"]}
(args.directory / "token-results.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
