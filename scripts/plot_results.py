#!/usr/bin/env python3
"""Crta grafove iz CSV rezultata benchmarka (results/*.csv -> results/figures/*.png).

Upotreba:  python3 scripts/plot_results.py [results_dir]
Potrebno:  pip install matplotlib pandas
"""
import math
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import pandas as pd  # noqa: E402

RESULTS = Path(sys.argv[1] if len(sys.argv) > 1 else "results")
FIG = RESULTS / "figures"
FIG.mkdir(parents=True, exist_ok=True)

# Paleta: jedna boja po familiji filtera (fiksan redoslijed, provjerena na
# daltonizam), varijante unutar familije razlikuju se oblikom linije/markera.
COLOR = {"Bloom": "#2a78d6", "Cuckoo": "#eb6834", "Xor": "#1baf7a"}
INK, INK2, GRID = "#0b0b0b", "#52514e", "#e4e3df"
STYLE = {  # konfiguracija -> (familija, stil linije, marker)
    "Bloom10": ("Bloom", "-", "o"), "Bloom16": ("Bloom", "--", "s"),
    "Cuckoo8": ("Cuckoo", ":", "^"), "Cuckoo12": ("Cuckoo", "-", "o"), "Cuckoo16": ("Cuckoo", "--", "s"),
    "Xor8": ("Xor", "-", "o"), "Xor16": ("Xor", "--", "s"),
}

plt.rcParams.update({
    "figure.dpi": 150, "savefig.dpi": 150, "font.size": 9.5,
    "axes.edgecolor": INK2, "axes.labelcolor": INK, "axes.titlesize": 11, "axes.titleweight": "bold",
    "axes.spines.top": False, "axes.axisbelow": True, "axes.spines.right": False, "axes.grid": True,
    "grid.color": GRID, "grid.linewidth": 0.8, "xtick.color": INK2, "ytick.color": INK2,
    "legend.frameon": False, "lines.linewidth": 2, "lines.markersize": 6,
    "figure.facecolor": "white", "axes.facecolor": "white",
})


def save(fig, name):
    fig.tight_layout()
    fig.savefig(FIG / name, bbox_inches="tight")
    plt.close(fig)
    print("  ", FIG / name)


def fmt_n(n):
    return f"{n / 1e6:g}M" if n >= 1e6 else f"{n / 1e3:g}K"


# 1. FPR vs memorija -----------------------------------------------------------
def plot_fpr():
    df = pd.read_csv(RESULTS / "fpr_vs_bits.csv")
    fig, ax = plt.subplots(figsize=(7.5, 4.8))
    bmax = df.bits_per_key.max() + 1
    xs = [x / 10 for x in range(10, int(bmax * 10))]
    ax.plot(xs, [2 ** -x for x in xs], color=INK2, ls=(0, (1, 2)), lw=1.3,
            label="donja granica  ε = 2$^{-b}$")
    for fam in ["Bloom", "Cuckoo", "Xor"]:
        d = df[df.family == fam].sort_values("bits_per_key")
        d = d[d.fpr > 0]
        ax.plot(d.bits_per_key, d.fpr_theory, color=COLOR[fam], lw=1.2, ls="--", alpha=0.8)
        ax.plot(d.bits_per_key, d.fpr, color=COLOR[fam], marker="o", lw=0, label=f"{fam} (izmjereno)")
        last = d.iloc[-1]
        ax.annotate(fam, (last.bits_per_key, last.fpr), xytext=(6, 0), textcoords="offset points",
                    color=INK, fontsize=9, va="center", fontweight="bold")
    ax.set_yscale("log")
    ax.set_xlabel("memorija [bita po ključu]")
    ax.set_ylabel("stopa lažno pozitivnih ε (log)")
    ax.set_title("Stopa lažno pozitivnih u zavisnosti od memorije (n = 1M)")
    ax.plot([], [], color=INK2, ls="--", lw=1.2, label="teorijska formula")
    ax.legend(loc="lower left")
    save(fig, "fpr_vs_bits.png")


# 2. Brzina u zavisnosti od n -------------------------------------------------
def plot_speed():
    df = pd.read_csv(RESULTS / "speed_vs_n.csv")
    cols = [("build_ns_per_key", "Izgradnja [ns po ključu]"),
            ("query_pos_ns", "Upit, ključ u skupu [ns]"),
            ("query_neg_ns", "Upit, ključ van skupa [ns]")]
    fig, axes = plt.subplots(1, 3, figsize=(13, 4.2))
    for ax, (col, title) in zip(axes, cols):
        for name, (fam, ls, mk) in STYLE.items():
            d = df[df["filter"] == name].sort_values("n")
            ax.plot(d.n, d[col], color=COLOR[fam], ls=ls, marker=mk, label=name)
        ax.set_xscale("log")
        ax.set_xticks(sorted(df.n.unique()))
        ax.set_xticklabels([fmt_n(n) for n in sorted(df.n.unique())])
        ax.minorticks_off()
        ax.set_ylim(bottom=0)
        ax.set_xlabel("broj ključeva n")
        ax.set_title(title)
    axes[0].legend(ncol=2, fontsize=8.5)
    save(fig, "speed_vs_n.png")


# 3. Kompromis memorija / brzina upita (n = 1M) ------------------------------
def plot_tradeoff():
    df = pd.read_csv(RESULTS / "speed_vs_n.csv")
    d = df[df["n"] == 1_000_000]
    fig, ax = plt.subplots(figsize=(7.5, 4.6))
    for _, r in d.iterrows():
        fam = STYLE[r["filter"]][0]
        ax.scatter(r.bits_per_key, r.fpr, s=40 + 12 * r.query_neg_ns, color=COLOR[fam],
                   edgecolor="white", linewidth=2, zorder=3)
        ax.annotate(f"{r['filter']}\n{r.query_neg_ns:.0f} ns", (r.bits_per_key, r.fpr), xytext=(9, 0),
                    textcoords="offset points", fontsize=8.5, va="center", color=INK)
    ax.set_yscale("log")
    ax.set_xlabel("memorija [bita po ključu]")
    ax.set_ylabel("stopa lažno pozitivnih (log)")
    ax.set_title("Kompromis: memorija, tačnost i brzina upita (n = 1M)")
    ax.text(0.99, 0.98, "veličina kruga ~ vrijeme upita van skupa", transform=ax.transAxes,
            ha="right", va="top", fontsize=8.5, color=INK2)
    for fam in COLOR:
        ax.scatter([], [], color=COLOR[fam], label=fam)
    ax.legend(loc="lower left")
    ax.set_xlim(right=d.bits_per_key.max() + 3)
    save(fig, "tradeoff.png")


# 4. Bloom: broj hash funkcija k ----------------------------------------------
def plot_bloom_k():
    df = pd.read_csv(RESULTS / "bloom_k.csv")
    shades = {8.0: "#8db8ea", 12.0: "#2a78d6", 16.0: "#0f3f78"}  # jedna nijansa, svijetlo -> tamno
    fig, axes = plt.subplots(1, 2, figsize=(11.5, 4.2))
    for bpk, d in df.groupby("bits_per_key"):
        c = shades.get(bpk, COLOR["Bloom"])
        axes[0].plot(d.k, d.fpr_theory, color=c, lw=1.2, ls="--")
        axes[0].plot(d.k, d.fpr, color=c, marker="o", lw=0, label=f"{bpk:g} bita/ključ")
        kopt = max(1, round(bpk * math.log(2)))
        best = d[d.k == kopt].iloc[0]
        axes[0].annotate(f"k* = {kopt}", (kopt, best.fpr), xytext=(0, 7), textcoords="offset points",
                         ha="center", fontsize=8.5, color=INK)
        axes[1].plot(d.k, d.query_pos_ns, color=c, marker="o", label=f"{bpk:g} bita/ključ")
    axes[0].set_yscale("log")
    axes[0].set_xlabel("broj hash funkcija k")
    axes[0].set_ylabel("stopa lažno pozitivnih (log)")
    axes[0].set_title("Bloom: tačnost vs. k (isprekidano = teorija)")
    axes[0].legend()
    axes[1].set_xlabel("broj hash funkcija k")
    axes[1].set_ylabel("ns po upitu (ključ u skupu)")
    axes[1].set_title("Bloom: cijena upita raste linearno s k")
    axes[1].set_ylim(bottom=0)
    save(fig, "bloom_k.png")


# 5. Cuckoo: cijena umetanja vs. popunjenost -----------------------------------
def plot_cuckoo_load():
    df = pd.read_csv(RESULTS / "cuckoo_load.csv")
    fig, axes = plt.subplots(1, 2, figsize=(11.5, 4.0))
    axes[0].plot(df.load_pct, df.ns_per_insert, color=COLOR["Cuckoo"])
    axes[0].set_ylabel("ns po umetanju (log)")
    axes[0].set_yscale("log")
    axes[0].set_title("Cuckoo12: vrijeme umetanja")
    axes[1].plot(df.load_pct, df.kicks_per_insert, color=COLOR["Cuckoo"])
    axes[1].set_ylabel("prosječan broj izbacivanja (log)")
    axes[1].set_yscale("log")
    axes[1].set_title("Cuckoo12: izbacivanja po umetanju")
    full = df.load_pct.max()
    for ax in axes:
        ax.set_xlabel("popunjenost tabele [%]")
        ax.axvline(95, color=INK2, lw=1, ls=":")
        ax.text(94, ax.get_ylim()[1], "95%", ha="right", va="top", fontsize=8.5, color=INK2)
    axes[1].text(0.02, 0.95, f"filter pun pri ~{full - 1}%", transform=axes[1].transAxes, va="top",
                 fontsize=8.5, color=INK2)
    save(fig, "cuckoo_load.png")


# 6. Xor: prag uspješnosti ljuštenja --------------------------------------------
def plot_xor_peeling():
    df = pd.read_csv(RESULTS / "xor_peeling.csv")
    shades = ["#8fdcbf", "#1baf7a", "#0b5e40"]
    fig, ax = plt.subplots(figsize=(7.5, 4.2))
    for (n, d), c in zip(df.groupby("n"), shades):
        ax.plot(d.capacity_factor, 100 * d.success_rate, color=c, marker="o", label=f"n = {fmt_n(n)}")
    ax.axvline(1.222, color=INK2, lw=1, ls=":")
    ax.text(1.218, 50, "teorijski prag\nc/n ≈ 1.222", ha="right", fontsize=8.5, color=INK2)
    ax.axvline(1.23, color=INK, lw=1, ls="--")
    ax.text(1.233, 50, "korišteno\nc/n = 1.23", ha="left", fontsize=8.5, color=INK)
    ax.set_xlabel("veličina niza c / n")
    ax.set_ylabel("uspješne izgradnje iz 1. pokušaja [%]")
    ax.set_title("Xor filter: fazni prelaz ljuštenja hipergrafa")
    ax.legend(loc="center right")
    save(fig, "xor_peeling.png")


# 7. Poređenje sa referentnim implementacijama --------------------------------
def plot_reference():
    df = pd.read_csv(RESULTS / "reference_comparison.csv")
    pairs = [p for p in df.pair.unique() if (df.pair == p).sum() == 2]
    metrics = [("bits_per_key", "bita po ključu", False), ("fpr", "stopa lažno pozitivnih (log)", True),
               ("build_ns_per_key", "izgradnja [ns/ključ]", False), ("query_neg_ns", "upit van skupa [ns]", False)]
    impl_color = {"nasa": "#2a78d6", "referentna": "#eb6834"}
    fig, axes = plt.subplots(1, 4, figsize=(15, 3.9))
    w = 0.38
    for ax, (col, title, logy) in zip(axes, metrics):
        for j, impl in enumerate(["nasa", "referentna"]):
            vals = [df[(df.pair == p) & (df.impl == impl)][col].iloc[0] for p in pairs]
            xs = [i + (j - 0.5) * (w + 0.02) for i in range(len(pairs))]
            ax.bar(xs, vals, width=w, color=impl_color[impl], label="naša" if impl == "nasa" else "referentna")
        ax.set_xticks(range(len(pairs)))
        ax.set_xticklabels(pairs, rotation=30, ha="right")
        ax.set_title(title)
        ax.grid(axis="x", visible=False)
        if logy:
            ax.set_yscale("log")
    axes[0].legend()
    fig.suptitle("Naše implementacije vs. referentne implementacije autora (n = 985K)", fontweight="bold")
    save(fig, "reference_comparison.png")


# 8. Stvarni podaci: rječnik ---------------------------------------------------
def plot_words():
    df = pd.read_csv(RESULTS / "words.csv")
    fig, ax = plt.subplots(figsize=(7.5, 4.0))
    colors = [COLOR[STYLE[f][0]] for f in df["filter"]]
    ax.bar(df["filter"], 100 * df.fpr, color=colors, width=0.6)
    for i, r in df.iterrows():
        ax.text(i, 100 * r.fpr * 1.15, f"{100 * r.fpr:.3g}%\n{r.bits_per_key:.1f} b/k", ha="center",
                va="bottom", fontsize=8, color=INK)
    ax.set_yscale("log")
    ax.set_ylim(top=100 * df.fpr.max() * 12)
    ax.set_ylabel("lažno pozitivni [% upita] (log)")
    ax.set_title(f"Rječnik engleskih riječi: S = {df.set_size.iloc[0]:,} riječi".replace(",", "."))
    ax.grid(axis="x", visible=False)
    save(fig, "words.png")


if __name__ == "__main__":
    print("Grafovi:")
    for fn, csv in [(plot_fpr, "fpr_vs_bits"), (plot_speed, "speed_vs_n"), (plot_tradeoff, "speed_vs_n"),
                    (plot_bloom_k, "bloom_k"), (plot_cuckoo_load, "cuckoo_load"),
                    (plot_xor_peeling, "xor_peeling"), (plot_reference, "reference_comparison"),
                    (plot_words, "words")]:
        if (RESULTS / f"{csv}.csv").exists():
            fn()
        else:
            print(f"   (preskačem {fn.__name__}: nema {csv}.csv)")
