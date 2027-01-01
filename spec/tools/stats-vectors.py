"""Writes vectors/stats/*.json: the experiment statistics (OBSERVE.md section 10).

The expected values come from Python's math module here, not from @benchdog-ts/stats. The
chi-square survival function uses the closed forms for 1, 2 and 3 degrees of freedom, so it is
not the series that the TypeScript code uses.

    python3.11 spec/tools/stats-vectors.py   (Python 3.11 or later)
"""

import json
import math
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "vectors" / "stats"


def write(name: str, doc: dict) -> None:
    (OUT / name).write_text(json.dumps(doc, indent=2) + "\n")


def mean(xs):
    return sum(xs) / len(xs)


def var(xs):
    m = mean(xs)
    return sum((x - m) ** 2 for x in xs) / (len(xs) - 1)


# ---- mSPRT (section 10.1) ----


def msprt(control, treatment, tau2, alpha):
    nc, nt = len(control), len(treatment)
    d = mean(treatment) - mean(control)
    v = var(treatment) / nt + var(control) / nc
    lam = math.sqrt(v / (v + tau2)) * math.exp(tau2 * d * d / (2 * v * (v + tau2)))
    half = math.sqrt(v * (v + tau2) / tau2 * (math.log((v + tau2) / v) - 2 * math.log(alpha)))
    return {
        "effect": d,
        "variance": v,
        "p": min(1.0, 1 / lam),
        "interval": [d - half, d + half],
    }


A = [12.0, 15.0, 9.0, 11.0, 14.0, 10.0, 13.0, 12.0]
B = [14.0, 17.0, 13.0, 15.0, 16.0, 12.0, 18.0, 15.0]
C = [0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0]
D = [1.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0]
msprt_cases = [
    ("a clear effect", A, B, 1.0, 0.05),
    ("no effect", A, list(A), 1.0, 0.05),
    ("a small mixture variance", A, B, 0.01, 0.05),
    ("conversion rates", C, D, 0.01, 0.1),
    ("a negative effect", B, A, 4.0, 0.05),
]
write(
    "msprt.json",
    {
        "description": "msprt(control, treatment, tau2, alpha) (OBSERVE.md section 10.1).",
        "cases": [
            {
                "name": name,
                "control": c,
                "treatment": t,
                "tau2": tau2,
                "alpha": alpha,
                "expect": msprt(c, t, tau2, alpha),
            }
            for name, c, t, tau2, alpha in msprt_cases
        ],
    },
)


# ---- CUPED (section 10.2) ----


def cuped(units):
    ys = [u["y"] for u in units]
    xs = [u["x"] for u in units]
    my, mx = mean(ys), mean(xs)
    vx = sum((x - mx) ** 2 for x in xs)
    cov = sum((x - mx) * (y - my) for x, y in zip(xs, ys, strict=True))
    theta = 0.0 if vx == 0 else cov / vx
    return {"theta": theta, "adjusted": [y - theta * (x - mx) for x, y in zip(xs, ys, strict=True)]}


cuped_cases = [
    ("a strong covariate", [{"y": y, "x": y - 1 + (i % 3)} for i, y in enumerate(A + B)]),
    ("no covariate variance", [{"y": y, "x": 5.0} for y in A]),
    ("a weak covariate", [{"y": y, "x": float(i % 2)} for i, y in enumerate(B)]),
]
write(
    "cuped.json",
    {
        "description": "cuped(units) (OBSERVE.md section 10.2).",
        "cases": [{"name": n, "units": u, "expect": cuped(u)} for n, u in cuped_cases],
    },
)


# ---- Sample ratio mismatch (section 10.3) ----


def chi2_sf(x, k):
    if k == 1:
        return math.erfc(math.sqrt(x / 2))
    if k == 2:
        return math.exp(-x / 2)
    if k == 3:
        return math.erfc(math.sqrt(x / 2)) + math.sqrt(2 * x / math.pi) * math.exp(-x / 2)
    raise ValueError(k)


def srm(counts, weights):
    total = sum(counts)
    wsum = sum(weights)
    stat = sum((c - total * w / wsum) ** 2 / (total * w / wsum) for c, w in zip(counts, weights, strict=True))
    return {"statistic": stat, "p": chi2_sf(stat, len(counts) - 1)}


srm_cases = [
    ("an even split", [5012, 4988], [50, 50]),
    ("a mismatch", [5400, 4600], [50, 50]),
    ("an uneven plan", [2010, 7990], [20, 80]),
    ("three arms", [3300, 3350, 3350], [1, 1, 1]),
    ("three arms with a mismatch", [3000, 3500, 3500], [1, 1, 1]),
]
write(
    "srm.json",
    {
        "description": "srm(counts, weights): the sample ratio check (OBSERVE.md section 10.3).",
        "cases": [
            {"name": n, "counts": c, "weights": w, "expect": srm(c, w)}
            for n, c, w in srm_cases
        ],
    },
)
