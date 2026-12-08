"""Independently verify archived spreadsheet files and registered tool output."""

import csv
import gzip
import hashlib
import json
import math
import posixpath
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict
from pathlib import Path


NS = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
      "p": "http://schemas.openxmlformats.org/package/2006/relationships",
      "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships"}


def require(condition, label):
    if not condition:
        raise AssertionError(label)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def text_value(node):
    if node is None:
        return ""
    encoded = "".join(text.text or "" for text in node.findall(".//s:t", NS))
    return re.sub(r"_x([0-9a-f]{4})_", lambda match: chr(int(match[1], 16)), encoded, flags=re.I)


def part(parent, target):
    resolved = posixpath.normpath(target[1:] if target.startswith("/") else posixpath.join(parent, target))
    require(not resolved.startswith("../"), f"Relationship escaped the workbook: {target}")
    return resolved


def workbook(path):
    with zipfile.ZipFile(path) as package:
        require(package.testzip() is None and len(package.namelist()) == len(set(package.namelist())), "ZIP CRC or duplicate part")
        require("[Content_Types].xml" in package.namelist(), "Package content types missing")
        require(not any("externallink" in name.lower() or "vbaproject" in name.lower() for name in package.namelist()),
                "Workbook contains an external link or macro part")
        relationships = ET.fromstring(package.read("_rels/.rels"))
        office = [rel for rel in relationships if rel.get("Type", "").endswith("/officeDocument")]
        require(len(office) == 1, "Expected one workbook root relationship")
        workbook_path = part("", office[0].attrib["Target"])
        base = posixpath.dirname(workbook_path)
        info = ET.fromstring(package.read(workbook_path))
        rels_path = posixpath.join(base, "_rels", posixpath.basename(workbook_path) + ".rels")
        rels = ET.fromstring(package.read(rels_path))
        targets = {rel.attrib["Id"]: part(base, rel.attrib["Target"]) for rel in rels if rel.get("TargetMode") != "External"}
        shared = []
        for rel in rels:
            if rel.get("Type", "").endswith("/sharedStrings"):
                shared = [text_value(item) for item in ET.fromstring(package.read(targets[rel.attrib["Id"]]))]
        sheets = {}
        for sheet in info.findall("s:sheets/s:sheet", NS):
            root = ET.fromstring(package.read(targets[sheet.attrib[f"{{{NS['r']}}}id"]]))
            cells = {}
            for cell in root.findall("s:sheetData/s:row/s:c", NS):
                kind = cell.get("t", "n")
                formula = cell.findtext("s:f", namespaces=NS)
                cached = cell.findtext("s:v", namespaces=NS)
                require(kind != "e", f"Cell {cell.get('r')} contains a spreadsheet error")
                if kind == "inlineStr":
                    value = text_value(cell.find("s:is", NS))
                elif kind == "s":
                    value = shared[int(cached)]
                elif kind == "b":
                    value = bool(int(cached))
                elif cached is not None and cached != "" and kind == "n":
                    value = float(cached) if "." in cached or "e" in cached.lower() else int(cached)
                else:
                    value = cached if cached else None
                address = cell.attrib["r"]
                require(address not in cells, f"Duplicate cell {address}")
                cells[address] = (formula, value)
            rules = [(rule.get("sqref"), rule.findtext("s:formula1", namespaces=NS))
                     for rule in root.findall("s:dataValidations/s:dataValidation", NS)]
            sheets[sheet.attrib["name"]] = (sheet.get("state", "visible"), cells, rules)
        names = {name.attrib["name"]: name.text for name in info.findall("s:definedNames/s:definedName", NS)}
        calc = info.find("s:calcPr", NS)
        return sheets, names, calc.attrib if calc is not None else {}


def check_xlsx(path, draft, recalc):
    sheets, defined_names, calc = workbook(path)
    require(list(sheets) == ["Sheet1", "Dropdowns"], "Unexpected sheet names or order")
    state, cells, rules = sheets["Sheet1"]
    hidden, options, _ = sheets["Dropdowns"]
    require(state == "visible" and hidden == "hidden", "Dropdown worksheet visibility changed")
    validation = draft["validations"][0]
    require(rules == [(validation["range"], "Dropdown_1")], f"Saved validation changed: {rules}")
    require(defined_names.get("Dropdown_1", "").replace("'", "") == "Dropdowns!$A$1:$C$1", "Dropdown reference changed")
    require(list(options.values()) == [(None, text) for text in validation["choices"]], "Dropdown cell text changed")
    if not recalc:
        require(calc.get("fullCalcOnLoad") == "1", "Uncalculated workbook does not request calculation")
    total = sum(row[1]["number"] * row[2]["number"] for row in draft["rows"][1:])
    displayed = []
    formulas = 0
    boolean_constants = 0
    normalized_line_breaks = []
    addresses = set()
    for number, row in enumerate(draft["rows"], 1):
        shown = []
        for index, typed in enumerate(row):
            address = chr(65 + index) + str(number)
            addresses.add(address)
            actual = cells.get(address, (None, None))
            if "formula" in typed:
                expected = total if index == 7 else row[1]["number"] * row[2]["number"]
                require(actual == (typed["formula"][1:], expected if recalc else None), f"Formula or cache changed at {address}: {actual}")
                formulas += 1
            else:
                expected = next(iter(typed.values()), None)
                expected_formula = None
                if recalc and type(expected) is bool and actual[0] is not None:
                    expected_formula = "TRUE()" if expected else "FALSE()"
                    boolean_constants += 1
                if recalc and isinstance(expected, str) and "\r\n" in expected and actual[1] != expected:
                    expected = expected.replace("\r\n", "\n")
                    normalized_line_breaks.append(address)
                require(actual[0] == expected_formula and type(actual[1]) is type(expected) and actual[1] == expected,
                        f"Unexpected cell type, formula or value at {address}: {actual}")
            value = actual[1]
            if type(value) is bool:
                shown.append(str(value).upper())
            else:
                shown.append("" if value is None else str(value))
        displayed.append(shown)
    require(all(address in addresses or value == (None, None) for address, value in cells.items()), "Unexpected populated cell")
    return displayed[0], displayed[1:], {"sheets": list(sheets), "formulaCount": formulas, "independentTotal": total,
                                       "cachedTotal": cells["H2"][1], "booleanConstantFormulas": boolean_constants,
                                       "normalizedLineBreakCells": normalized_line_breaks}


def read_csv(path):
    with path.open(encoding="utf-8-sig", newline="") as file:
        headers, *rows = csv.reader(file, strict=True)
    require(all(len(row) == len(headers) for row in rows), "Unexpected CSV row width")
    return headers, rows


def column_stats(name, values):
    present = [text for text in values if text.strip()]
    numbers = [int(text) for text in present if re.fullmatch(r"[+-]?\d+", text)]
    return {"name": name, "count": len(present), "numericCount": len(numbers), "blankCount": len(values) - len(present),
            "invalidCount": len(present) - len(numbers), "sum": sum(numbers) if numbers else None,
            "min": min(numbers) if numbers else None, "max": max(numbers) if numbers else None,
            "avg": sum(numbers) / len(numbers) if numbers else None}


def check_columns(actual, expected, label):
    require(len(actual) == len(expected), f"Different number of metrics: {label}")
    for got, want in zip(actual, expected):
        avg = want["avg"]
        require(all(got[key] == value for key, value in want.items() if key != "avg"), f"Incorrect statistics: {label}: {got}")
        require(got["avg"] is None if avg is None else math.isclose(got["avg"], avg, rel_tol=1e-12, abs_tol=1e-12),
                f"Incorrect average: {label}")


def check_analysis(result, headers, rows, args):
    require(result["ok"] and result["sourceIsUntrusted"] is True, f"Analysis failed: {result}")
    require(result["totalRows"] == len(rows) and result["columnCount"] == len(headers) and result["headers"] == headers,
            "Analysis table shape or headers changed")
    require(result["head"] == rows[:args["head"]], f"Analysis preview changed: {result['head']}")
    metrics = [(name, headers.index(name)) for name in args["columns"]]
    expected = [column_stats(name, [row[index] for row in rows]) for name, index in metrics]
    check_columns(result["columns"], expected, "whole table")
    grouped = defaultdict(list)
    group_index = headers.index(args["groupBy"])
    for row in rows:
        grouped[row[group_index]].append(row)
    require(result["groupCount"] == len(grouped) and {group["value"] for group in result["groups"]} == set(grouped),
            "Group keys changed")
    for group in result["groups"]:
        matching = grouped[group["value"]]
        require(group["rows"] == len(matching), "Incorrect group row count")
        check_columns(group["columns"], [column_stats(name, [row[index] for row in matching]) for name, index in metrics], group["value"])
    return expected


def read_call(calls, name):
    step = next(calls)
    require(step["name"] == name and math.isfinite(step["elapsedMs"]) and step["elapsedMs"] >= 0, f"Missing registered call: {name}")
    return step["args"], json.loads(step["content"])


def check_tools(sample, role, requests, source_csv, raw_book, calc_book):
    nbfast = sample["nbfast"]
    steps = iter(nbfast["calls"])
    for name in ("fast_read_table", "fast_analyze_table"):
        args, value = read_call(steps, "fast_discover")
        require(args == {"query": f"select:{name}"} and name in value["activated"], "Tool was not disclosed")
    args, preview = read_call(steps, "fast_read_table")
    headers, rows = source_csv
    expected_rows = [dict(zip(headers, row)) for row in rows]
    require(args == requests["csvRead"] and preview["ok"] and preview["spilled"], "Expected a real CSV spill")
    require(preview["totalRows"] == len(rows) and preview["headers"] == headers, "Incorrect CSV preview metadata")
    ref = preview["ref"]["refId"]
    recovered = preview["rows"][:]
    cursor = len(recovered)
    require(preview["ref"]["totalItems"] == len(rows), "Spill omits underlying CSV rows")
    cursor_source = "tool" if "nextOffset" in preview else "preview-length"
    if cursor_source == "tool":
        require(preview["nextOffset"] == cursor, "Published spill cursor skips or duplicates rows")
    require(nbfast["cursorSource"] == cursor_source and nbfast["continuationStart"] == cursor, "Unexpected continuation request")
    require(cursor_source == ("tool" if role == "current" else "preview-length"), "Pinned cursor support changed")
    for i in range(nbfast["pages"]):
        args, page = read_call(steps, "fast_result")
        require(args == {"action": "page", "refId": ref, "offset": cursor, "limit": 512, "maxBytes": 65536}, "Incorrect paging arguments")
        require(page["ok"] and page["refId"] == ref and page["offset"] == cursor and page["totalFiltered"] == len(rows), "Incorrect page")
        require(0 < len(page["items"]) <= 512, "Invalid page length")
        recovered.extend(page["items"])
        cursor = len(recovered)
        last = i == nbfast["pages"] - 1
        require(page["complete"] is last and page["nextOffset"] == (None if last else cursor), "Invalid continuation cursor")
    require(recovered == expected_rows, "Structured read did not return every CSV record in source order")
    foreign_calls = nbfast["calls"][3 + nbfast["pages"]:5 + nbfast["pages"]]
    expected_actors = [{"sessionId": "foreign-session", "principalId": "owner"},
                       {"sessionId": "table-session", "principalId": "foreign-principal"}]
    require([step["actor"] for step in foreign_calls] == expected_actors, "Incorrect ownership controls")
    for _ in range(len(expected_actors)):
        _, denied = read_call(steps, "fast_result")
        require(denied == {"ok": False, "refId": ref, "error": "reference-not-found"}, "Foreign actor could read reference")
    args, tail = read_call(steps, "fast_read_table")
    require(args == requests["csvTail"] and tail["ok"] and not tail["spilled"] and tail["nextOffset"] is None, "Direct tail paging failed")
    require(tail["rows"] == [{name: row[name] for name in args["columns"]} for row in expected_rows[-3:]], "Wrong tail projection")
    args, analysis = read_call(steps, "fast_analyze_table")
    require(args == requests["csvAnalysis"], "CSV analysis request changed")
    csv_metrics = check_analysis(analysis, headers, rows, args)
    xlsx_metrics = []
    for book, filename in ((raw_book, sample["xlsx"]["filename"]), (calc_book, "recalculated.xlsx")):
        args, analysis = read_call(steps, "fast_analyze_table")
        require(args == {**requests["xlsxAnalysis"], "path": filename}, "Workbook analysis request changed")
        xlsx_metrics.append(check_analysis(analysis, book[0], book[1], args))
    _, unsupported_page = read_call(steps, "fast_read_table")
    _, unsupported_selector = read_call(steps, "fast_analyze_table")
    require(unsupported_page == {"ok": False, "error": "binary-file"}, f"Unexpected XLSX paging response: {unsupported_page}")
    require(unsupported_selector == {"ok": False, "error": "invalid-table-analysis-parameters"}, "Unexpected worksheet-selector response")
    require(next(steps, None) is None, "Unexpected additional tool call")
    return {"csvRows": len(recovered), "csvPages": nbfast["pages"], "continuationStart": nbfast["continuationStart"],
            "cursorSource": cursor_source, "csvMetrics": csv_metrics, "xlsxMetrics": xlsx_metrics,
            "unsupported": ["fast_read_table-xlsx", "nbfast-worksheet-selector"]}


def verify_sample(output, role, repetition, manifest, fixture_csv, draft):
    root = output / "samples" / f"{role}-{repetition}"
    compressed = (root / "observation.json.gz").read_bytes()
    sample = json.loads(gzip.decompress(compressed))
    require(sample["role"] == role and sample["repetition"] == repetition, "Wrong run identity")
    require(sample["inputSha256"] == manifest["cases"][0]["inputSha256"], "Wrong input digest")
    require(sample["sourceHashes"] == [entry["sha256"] for entry in manifest["sources"][role]["files"]], "Wrong executed source")
    xlsx = sample["xlsx"]
    require(xlsx["tool"] == "create_xlsx" and xlsx["filename"] == draft["title"] + ".xlsx", "Wrong producer tool or filename")
    require(xlsx["mime"] == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Wrong export MIME")
    expected_files = ["synthetic-ledger.csv", xlsx["filename"], "recalculated.xlsx"]
    require([record["name"] for record in sample["files"]] == expected_files, "Wrong export inventory")
    for entry in sample["files"]:
        data = (root / entry["name"]).read_bytes()
        require(digest(data) == entry["beforeSha256"] == entry["afterSha256"] and len(data) == entry["bytes"], "Source/export byte integrity")
    require((root / expected_files[0]).read_bytes() == (output / "inputs" / expected_files[0]).read_bytes(), "CSV differs from frozen input")
    raw_book = check_xlsx(root / xlsx["filename"], draft, False)
    calc_book = check_xlsx(root / "recalculated.xlsx", draft, True)
    csv_info = check_tools(sample, role, manifest["cases"][0]["requests"], fixture_csv, raw_book, calc_book)
    require(sample["office"]["backend"] == "native", "Native recalculation was not recorded")
    for number in (sample["workflowMs"], xlsx["createMs"], xlsx["exportMs"], sample["office"]["elapsedMs"]):
        require(math.isfinite(number) and number >= 0, "Invalid timing")
    rendered = sum(len(item["content"].encode()) for item in sample["nbfast"]["calls"])
    rendered += sum(len(block["text"].encode()) for block in xlsx["rendered"])
    return {"repetition": repetition, "artifactSha256": digest(compressed), "files": sample["files"],
            "gates": {"quality": True, "ownership": True, "privacy": True, "integrity": True},
            "metrics": {"workflowMs": sample["workflowMs"], "renderedBytes": rendered},
            "semantic": {**csv_info, "rawWorkbook": raw_book[2], "recalculatedWorkbook": calc_book[2]},
            "createMs": xlsx["createMs"], "exportMs": xlsx["exportMs"], "recalculateMs": sample["office"]["elapsedMs"]}


def main():
    output = Path(sys.argv[1])
    manifest = read_json(output / "manifest.json")
    fixture_csv = read_csv(output / "inputs" / "synthetic-ledger.csv")
    draft = read_json(output / "inputs" / "workbook.json")
    require(len(fixture_csv[1]) == 12003 and len(draft["rows"]) == 513, "Wrong fixture size")
    results = []
    for role in ("stable", "current"):
        samples = []
        for repetition in range(manifest["cases"][0]["repetitions"]):
            try:
                samples.append(verify_sample(output, role, repetition, manifest, fixture_csv, draft))
            except Exception as error:
                raise AssertionError(f"{role} sample {repetition + 1}: {error}") from error
        results.append({"id": role, "samples": samples})
    print(json.dumps(results, ensure_ascii=True))


if __name__ == "__main__":
    main()
