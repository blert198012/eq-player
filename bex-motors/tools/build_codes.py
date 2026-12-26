#!/usr/bin/env python3
"""Build the Bex Motors code, PID and VIN data files from downloaded sources.

Usage (run with -I; sources are data, never imported or executed):

  python3 -I build_codes.py \
      --obdex  /path/to/foerbsnavi__OBDex \
      --wal33d /path/to/Wal33D__dtc-database/data/dtc_codes.db \
      --compza /path/to/hf_compza/c.json \
      --vininfo /path/to/idlesign__vininfo \
      --out    /path/to/bex-motors/data

Writes, minified UTF-8 JSON, into --out:
  codes.json       OBDex generic code index (English)          [{c,t}]
  codes/XX.json    OBDex code details, one file per first two characters
                   {code:{d, s?, k?:[[cause,"high"|"medium"|"low"]], shop?, diff?}}
  pids.json        OBDex Mode 01 and Mode 09 PIDs (English)    [{id,n,u,f,min,max}]
  codes-make.json  Wal33D manufacturer codes (English)         [{c,m,d}]
  code-steps.json  Compza ordered diagnostic steps             {code:[steps]}
  vin.json         vininfo WMI table + model-year letters      {wmi:{..}, years:{..}}

Notes
- Nothing is invented. Values come from the source files; a missing field is omitted.
- Text is reduced to plain text (HTML tags and simple markdown removed).
- Model-year letters: years:{"A":[1980,2010]} lists every candidate year from 1980 to 2027
  that uses the letter (30-year cycle, letters I, O, Q, U, Z and 0 are not used).
  In Europe the 10th VIN character is not reliably the model year (many makers use it for
  other data), so treat the year as a suggestion and confirm it from the car or its papers.
- vininfo is read with ast (never imported). Class-call values such as Renault() are mapped
  to make names by name, not by running code.
"""

import argparse
import ast
import glob
import html
import json
import os
import re
import sqlite3
import sys
import unicodedata

import yaml

CODE_RE = re.compile(r"^[PBCU][0-9A-F]{4}$")
TAG_RE = re.compile(r"</?[A-Za-z][A-Za-z0-9]*(?:\s[^<>]*)?/?>")
PLACEHOLDERS = {"N/A", "NA", "NONE", "UNKNOWN", "TBD", "RESERVED", "UNDEFINED", "NOT USED", "-", "?"}

# Units in the OBDex PID files that are really data types, not units.
NOT_UNITS = {"bitmap", "encoded", "ascii", "hex", "count", "dtc"}

# Wal33D manufacturer labels -> canonical make names.
WAL_MAKES = {
    "ACURA": "Acura", "BMW": "BMW", "BUICK": "Buick", "CADILLAC": "Cadillac",
    "CHEVY": "Chevrolet", "CHRYSLER": "Chrysler", "DODGE": "Dodge", "FORD": "Ford",
    "GEO": "Geo", "GM": "General Motors", "GMC": "GMC", "HONDA": "Honda",
    "INFINITI": "Infiniti", "JAGUAR": "Jaguar", "JEEP": "Jeep", "KIA": "Kia",
    "LEXUS": "Lexus", "LINCOLN": "Lincoln", "MAZDA": "Mazda", "MERCEDES": "Mercedes-Benz",
    "MERCURY": "Mercury", "MITSUBISHI": "Mitsubishi", "NISSAN": "Nissan",
    "OLDSMOBILE": "Oldsmobile", "PLYMOUTH": "Plymouth", "PONTIAC": "Pontiac",
    "SATURN": "Saturn", "SUBARU": "Subaru", "SUZUKI": "Suzuki", "TOYOTA": "Toyota",
    "VOLKSWAGEN": "Volkswagen",
}

# vininfo make strings -> canonical ASCII make names (SPEC.md).
VIN_ALIASES = {
    "SEAT": "Seat", "Opel/Vauxhall": "Vauxhall/Opel", "Arbeitsgemeinschaft VW-MAN": "VW-MAN",
}
VIN_CANON = [
    "Volkswagen", "Audi", "Skoda", "Seat", "Cupra", "Ford", "Peugeot", "Citroen", "DS",
    "Renault", "Dacia", "Toyota", "Lexus", "Vauxhall/Opel", "Opel", "BMW", "Mini",
    "Mercedes-Benz", "Nissan", "Infiniti", "Honda", "Hyundai", "Kia", "Fiat", "Volvo",
    "Mazda", "Chevrolet", "Chrysler", "Dodge", "Jeep", "Ram", "Cadillac", "Buick", "GMC",
    "Pontiac", "Saturn", "Oldsmobile", "Lincoln", "Mercury", "Jaguar", "Land Rover",
    "Alfa Romeo", "Subaru", "Mitsubishi", "Suzuki", "Acura", "Geo",
]
# vininfo class calls: (class name, argument) -> make; class name alone -> make.
VIN_CALL_ARG = {
    ("Renault", "Renault Dacia"): "Dacia",
    ("Opel", "Opel/Vauxhall"): "Vauxhall/Opel",
    ("Nissan", "Infiniti"): "Infiniti",
    ("Toyota", "Lexus"): "Lexus",
    ("Lada", "AvtoVAZ"): "Lada",
    ("Mercedes", "Mercedes-Benz"): "Mercedes-Benz",
    ("FordAustralia", "Ford Australia"): "Ford",
}
VIN_CALL_CLASS = {
    "Ford": "Ford", "FordAustralia": "Ford", "Renault": "Renault", "Opel": "Vauxhall/Opel",
    "Toyota": "Toyota", "Nissan": "Nissan", "Mercedes": "Mercedes-Benz", "Lada": "Lada",
    "Bajaj": "Bajaj", "Dafra": "Dafra",
}

# Model-year letters: 1980-2009 use A..Y (no I O Q U Z), 2001-2009 use 1..9, cycle repeats.
YEAR_SEQ = "ABCDEFGHJKLMNPRSTVWXY123456789"
YEAR_FROM, YEAR_TO = 1980, 2027


def clean(text):
    """Plain text: no HTML tags, entities or simple markdown; whitespace collapsed."""
    if text is None:
        return ""
    s = str(text)
    s = html.unescape(TAG_RE.sub("", s))
    s = re.sub(r"\*\*(.+?)\*\*", r"\1", s)
    s = re.sub(r"`([^`]*)`", r"\1", s)
    s = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", s)
    s = re.sub(r"^\s*#+\s*", "", s, flags=re.M)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def en(value):
    """English text from an {en, de} mapping, or '' when absent."""
    if isinstance(value, dict):
        return clean(value.get("en"))
    return ""


def dump(path, obj):
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(obj, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write("\n")
    print(f"wrote {path}: {os.path.getsize(path)} bytes")


# ---------- OBDex: codes.json, pids.json ----------

LIKELIHOOD_RANK = {"high": 0, "medium": 1, "low": 2}


def load_obdex_codes(obdex_dir, report):
    """Return (index, details, titles).

    index:   [{c, t}] sorted by c (short English title).
    details: {code: {d, s?, k?, shop?, diff?}} with k = [[cause, level]] ordered high to low.
    titles:  {code: title} used by the Wal33D generic-text check.
    """
    files = sorted(glob.glob(os.path.join(obdex_dir, "data", "generic", "*_enriched.yaml")))
    if not files:
        sys.exit(f"no OBDex generic files under {obdex_dir}/data/generic")
    records = []
    for path in files:
        with open(path, encoding="utf-8") as fh:
            data = yaml.safe_load(fh)  # safe_load only
        records.extend(data)
        report["obdex_files"] = report.get("obdex_files", 0) + 1

    index = {}
    details = {}
    titles = {}
    for r in records:
        code = str(r.get("code", "")).strip().upper()
        if not CODE_RE.match(code):
            report["obdex_bad_code"] = report.get("obdex_bad_code", 0) + 1
            continue
        if code in details:
            report["obdex_dupes"] = report.get("obdex_dupes", 0) + 1
            continue
        title = en(r.get("title"))
        if not title:
            report["obdex_no_title"] = report.get("obdex_no_title", 0) + 1
        d = en(r.get("description"))
        if not d:
            d = title
            report["obdex_desc_fallback_title"] = report.get("obdex_desc_fallback_title", 0) + 1
        entry = {"d": d}
        symptoms = [en(x) for x in (r.get("symptoms") or []) if en(x)]
        if symptoms:
            entry["s"] = symptoms

        causes = []
        for c in r.get("common_causes") or []:
            label = en(c.get("label"))
            if not label:
                continue
            level = clean(c.get("likelihood")).lower()
            if level in LIKELIHOOD_RANK:
                causes.append((LIKELIHOOD_RANK[level], label, level))
            else:
                report["obdex_cause_bad_level"] = report.get("obdex_cause_bad_level", 0) + 1
                causes.append((3, label, None))
        causes.sort(key=lambda x: x[0])  # stable: source order kept within a level
        if causes:
            entry["k"] = [[label, level] if level else [label] for _, label, level in causes]

        repair = r.get("repair") or {}
        diff = clean(repair.get("difficulty"))
        if diff:
            entry["diff"] = diff
        if repair.get("diy_possible") is False:
            entry["shop"] = True  # source says not a DIY job; None or True: no flag

        details[code] = entry
        index[code] = {"c": code, "t": title} if title else {"c": code}
        titles[code] = title
    idx = [index[c] for c in sorted(index)]
    report["codes"] = len(idx)
    return idx, {c: details[c] for c in sorted(details)}, titles


def write_code_details(out_dir, details, report):
    """Write codes/XX.json, one file per first two characters of the code."""
    groups = {}
    for code, entry in details.items():
        groups.setdefault(code[:2], {})[code] = entry
    code_dir = os.path.join(out_dir, "codes")
    os.makedirs(code_dir, exist_ok=True)
    total = 0
    for prefix in sorted(groups):
        dump(os.path.join(code_dir, prefix + ".json"), groups[prefix])
        total += len(groups[prefix])
    report["detail_files"] = len(groups)
    report["detail_codes"] = total


def load_obdex_pids(obdex_dir, report):
    files = sorted(glob.glob(os.path.join(obdex_dir, "data", "pids", "mode*.yaml")))
    pids = {}
    for path in files:
        with open(path, encoding="utf-8") as fh:
            rows = yaml.safe_load(fh)  # safe_load only
        for r in rows:
            mode = str(r["mode"]).strip()
            pid = str(r["pid"]).strip().upper()
            pid_id = mode + pid
            if not re.fullmatch(r"[0-9A-F]{4}", pid_id):
                report["pid_bad_id"] = report.get("pid_bad_id", 0) + 1
                continue
            item = {"id": pid_id, "n": en(r.get("name"))}
            unit = clean(r.get("unit"))
            if unit and unit.lower() not in NOT_UNITS:
                item["u"] = unit
            if r.get("formula"):
                item["f"] = clean(r["formula"])
            rng = r.get("range")
            if isinstance(rng, list) and len(rng) == 2:
                item["min"], item["max"] = rng[0], rng[1]
            if not item["n"]:
                report["pid_no_name"] = report.get("pid_no_name", 0) + 1
            pids[pid_id] = item
    out = [pids[k] for k in sorted(pids)]
    report["pids"] = len(out)
    return out


# ---------- Wal33D: codes-make.json ----------

def norm_key(text):
    return re.sub(r"\s+", " ", text).strip().lower()


def load_wal33d(db_path, obdex_titles, report):
    uri = "file:" + os.path.abspath(db_path) + "?mode=ro"
    con = sqlite3.connect(uri, uri=True)
    rows = con.execute(
        "SELECT code, manufacturer, description, is_generic, locale FROM dtc_definitions"
    ).fetchall()
    con.close()

    # Generic text per code: Wal33D GENERIC rows (English) and the OBDex short English title.
    generic = {}
    for code, man, desc, is_gen, locale in rows:
        if locale == "en" and (is_gen == 1 or man == "GENERIC"):
            generic.setdefault(code, set()).add(norm_key(clean(desc)))
    for code, title in obdex_titles.items():
        if title:
            generic.setdefault(code, set()).add(norm_key(title))

    seen = set()
    out = []
    for code, man, desc, is_gen, locale in rows:
        code = (code or "").strip().upper()
        if locale != "en" or is_gen == 1 or man in ("GENERIC", "OTHER"):
            report["wal_skip_generic_or_other_or_locale"] = report.get(
                "wal_skip_generic_or_other_or_locale", 0) + 1
            continue
        make = WAL_MAKES.get((man or "").upper())
        if not make:
            report["wal_unknown_make"] = report.get("wal_unknown_make", 0) + 1
            continue
        if not CODE_RE.match(code):
            report["wal_bad_code"] = report.get("wal_bad_code", 0) + 1
            continue
        text = clean(desc)
        if (len(text) < 4 or not re.search(r"[A-Za-z]", text)
                or text.upper() in PLACEHOLDERS or text.upper() == code):
            report["wal_garbage"] = report.get("wal_garbage", 0) + 1
            continue
        if norm_key(text) in generic.get(code, set()):
            report["wal_repeats_generic"] = report.get("wal_repeats_generic", 0) + 1
            continue
        key = (code, make, text)
        if key in seen:
            report["wal_dupes"] = report.get("wal_dupes", 0) + 1
            continue
        seen.add(key)
        out.append({"c": code, "m": make, "d": text})
    out.sort(key=lambda r: (r["c"], r["m"], r["d"]))
    report["codes_make"] = len(out)
    return out


# ---------- Compza: code-steps.json ----------

def load_compza(path, report):
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)  # plain JSON data
    steps = {}
    for item in data:
        code = str(item.get("code", "")).strip().upper()
        if not CODE_RE.match(code):
            report["compza_bad_code"] = report.get("compza_bad_code", 0) + 1
            continue
        raw = clean(item.get("diagnostic_steps"))
        parts = [clean(p) for p in raw.split("|")] if raw else []
        parts = [p for p in parts if p]
        if parts:
            steps[code] = parts
    out = {c: steps[c] for c in sorted(steps)}
    report["code_steps"] = len(out)
    return out


# ---------- vininfo: vin.json (AST only, never imported) ----------

def literal_or_none(node):
    try:
        return ast.literal_eval(node)
    except (ValueError, SyntaxError):
        return None


def unpack_countries(mapping):
    """Replicates vininfo's range expansion for ISO 3780 WMI country codes (pure logic)."""
    seq = "ABCDEFGHJKLMNPRSTUVWXYZ1234567890"
    out = {}
    for code, title in mapping.items():
        first, _, span = code.partition("-")
        if span:
            ch_from, ch_till = span[0], span[1]
        else:
            ch_from, ch_till = "A", "0"
        for ch in seq[seq.index(ch_from): seq.index(ch_till) + 1]:
            out[first + ch] = title
    return out


def load_countries(path):
    with open(path, encoding="utf-8") as fh:
        tree = ast.parse(fh.read(), filename=path)
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
                isinstance(t, ast.Name) and t.id == "COUNTRIES" for t in node.targets):
            call = node.value
            if isinstance(call, ast.Call) and call.args and isinstance(call.args[0], ast.Dict):
                raw = literal_or_none(call.args[0])
                if isinstance(raw, dict):
                    return unpack_countries(raw)
    sys.exit(f"COUNTRIES table not found in {path}")


def ascii_name(text):
    """Drop diacritics so make names are plain ASCII (Škoda -> Skoda, Citroën -> Citroen)."""
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(ch for ch in decomposed if not unicodedata.combining(ch))


def make_from_vininfo(value):
    if isinstance(value, ast.Constant) and isinstance(value.value, str):
        raw = ascii_name(value.value.strip())
        raw = VIN_ALIASES.get(raw, raw)
        for canon in sorted(VIN_CANON, key=len, reverse=True):
            if raw == canon or raw.startswith(canon + " "):
                return canon
        return raw
    if isinstance(value, ast.Call) and isinstance(value.func, ast.Name):
        cls = value.func.id
        arg = None
        if value.args and isinstance(value.args[0], ast.Constant):
            arg = value.args[0].value
        if (cls, arg) in VIN_CALL_ARG:
            return VIN_CALL_ARG[(cls, arg)]
        if cls in VIN_CALL_CLASS:
            return VIN_CALL_CLASS[cls]
    return None


def load_vininfo(vininfo_dir, report):
    dicts_dir = os.path.join(vininfo_dir, "src", "vininfo", "dicts")
    wmi_path = os.path.join(dicts_dir, "wmi.py")
    with open(wmi_path, encoding="utf-8") as fh:
        tree = ast.parse(fh.read(), filename=wmi_path)
    table = None
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
                isinstance(t, ast.Name) and t.id == "WMI" for t in node.targets):
            table = node.value
            break
    if not isinstance(table, ast.Dict):
        sys.exit(f"WMI dict not found in {wmi_path}")

    countries = load_countries(os.path.join(dicts_dir, "countries.py"))
    wmi = {}
    for k, v in zip(table.keys, table.values):
        if not (isinstance(k, ast.Constant) and isinstance(k.value, str)):
            report["vin_bad_key"] = report.get("vin_bad_key", 0) + 1
            continue
        wmi_code = k.value.strip().upper()
        make = make_from_vininfo(v)
        if not make:
            report["vin_unresolved"] = report.get("vin_unresolved", 0) + 1
            continue
        item = {"m": make}
        co = countries.get(wmi_code[:2])
        if co:
            item["co"] = co
        wmi[wmi_code] = item
    report["vin_wmi"] = len(wmi)

    years = {}
    for y in range(YEAR_FROM, YEAR_TO + 1):
        letter = YEAR_SEQ[(y - 1980) % len(YEAR_SEQ)]
        years.setdefault(letter, []).append(y)
    report["vin_year_letters"] = len(years)
    return {"wmi": {k: wmi[k] for k in sorted(wmi)},
            "years": {k: years[k] for k in sorted(years)}}


# ---------- main ----------

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--obdex", required=True, help="OBDex repo root (data/generic, data/pids)")
    ap.add_argument("--wal33d", required=True, help="path to Wal33D dtc_codes.db")
    ap.add_argument("--compza", required=True, help="path to Compza c.json")
    ap.add_argument("--vininfo", required=True, help="vininfo repo root")
    ap.add_argument("--out", required=True, help="output data directory")
    args = ap.parse_args()

    os.makedirs(args.out, exist_ok=True)
    report = {}

    index, details, obdex_titles = load_obdex_codes(args.obdex, report)
    pids = load_obdex_pids(args.obdex, report)
    codes_make = load_wal33d(args.wal33d, obdex_titles, report)
    steps = load_compza(args.compza, report)
    vin = load_vininfo(args.vininfo, report)

    dump(os.path.join(args.out, "codes.json"), index)
    write_code_details(args.out, details, report)
    dump(os.path.join(args.out, "pids.json"), pids)
    dump(os.path.join(args.out, "codes-make.json"), codes_make)
    dump(os.path.join(args.out, "code-steps.json"), steps)
    dump(os.path.join(args.out, "vin.json"), vin)

    for k in sorted(report):
        print(f"{k}: {report[k]}")


if __name__ == "__main__":
    main()
