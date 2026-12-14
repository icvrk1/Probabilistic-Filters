#!/usr/bin/env python3
"""Izvoz rezultata benchmark-a za vizualizaciju (visualizer/).

Čita results/*.csv i logove i piše visualizer/data/benchmarks.js kao
`window.BENCH = {...}`. Koristi se JS datoteka (a ne fetch() JSON-a) da bi
stranica radila i otvorena direktno sa diska (file://), bez servera.

Upotreba:  python3 scripts/export_visualizer_data.py   (samo standardna biblioteka)
Pokrenuti ponovo nakon svakog novog ./build/benchmark, ./build/demo ili
./build/compare_reference.
"""
import csv
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RESULTS = ROOT / "results"
OUT = ROOT / "visualizer" / "data" / "benchmarks.js"


def number(value):
    """CSV polje -> int ili float (ostavlja tekst kakav jeste)."""
    try:
        as_float = float(value)
    except ValueError:
        return value
    return int(as_float) if as_float.is_integer() and "." not in value and "e" not in value.lower() else as_float


def read_csv(name):
    with open(RESULTS / name, newline="", encoding="utf-8") as f:
        return [{k: number(v) for k, v in row.items()} for row in csv.DictReader(f)]


def read_text(name):
    path = RESULTS / name
    return path.read_text(encoding="utf-8") if path.exists() else ""


def parse_demo_log(text):
    """Primjeri lažno pozitivnih riječi i veličina egzaktne strukture iz demo_log.txt."""
    examples = {}
    for line in text.splitlines():
        m = re.match(r"^(\w+)\s+[\d.]+ KB\s+[\d.]+\s+\d+\s+\d+\s+[\d.]+%\s+(.*)$", line)
        if m:
            examples[m.group(1)] = [w.strip() for w in m.group(2).split(",") if w.strip()]
    exact = re.search(r"sirovi tekst ([\d.]+) KB, std::unordered_set ≈ ([\d.]+) KB", text)
    words = re.search(r"Rječnik: (\d+) riječi", text)
    return {
        "examples": examples,
        "raw_text_kb": float(exact.group(1)) if exact else None,
        "unordered_set_kb": float(exact.group(2)) if exact else None,
        "dictionary_words": int(words.group(1)) if words else None,
    }


def parse_benchmark_log(text):
    full = re.search(r"filter pun pri popunjenosti ([\d.]+)%", text)
    return {"cuckoo_full_load_pct": float(full.group(1)) if full else None}


def main():
    data = {
        "source": "results/ (Intel Xeon 2.1 GHz, g++ -O3 -march=native)",
        "fpr_vs_bits": read_csv("fpr_vs_bits.csv"),
        "speed_vs_n": read_csv("speed_vs_n.csv"),
        "bloom_k": read_csv("bloom_k.csv"),
        "cuckoo_load": read_csv("cuckoo_load.csv"),
        "xor_peeling": read_csv("xor_peeling.csv"),
        "reference": read_csv("reference_comparison.csv"),
        "words": read_csv("words.csv"),
        "demo": parse_demo_log(read_text("demo_log.txt")),
        "log": parse_benchmark_log(read_text("benchmark_log.txt")),
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    body = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    OUT.write_text(
        "// Generisano skriptom scripts/export_visualizer_data.py iz results/ — ne mijenjati ručno.\n"
        f"window.BENCH = {body};\n",
        encoding="utf-8",
    )
    print(f"{OUT.relative_to(ROOT)}: {OUT.stat().st_size / 1024:.1f} KB")


if __name__ == "__main__":
    main()
