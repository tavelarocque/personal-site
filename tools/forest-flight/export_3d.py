"""Export real forest-flight flights for the 3D replay on the project page (viewer3d.js).

    ~/CODE/forest-flight/.venv/bin/python tools/forest-flight/export_3d.py

Each flight is re-flown by forest-flight's scripts/renders.py recipes inside its FlightRecorder, which
checks the flight against the committed results file before anything is written. The world is read
from the MJCF the simulator was built from; the vehicle state is sampled at 30 Hz from the 500 Hz
physics. Writes projects/forest-flight/flights3d.json.
"""
from __future__ import annotations

import json
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np

FF_ROOT = Path("/Users/tavelarocque/CODE/forest-flight")
SITE_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(FF_ROOT))
sys.path.insert(0, str(FF_ROOT / "scripts"))

import renders as R  # noqa: E402

from forest_flight.model import QuadParams  # noqa: E402

HZ = 30
P = QuadParams()


def world(xml: str) -> list[dict]:
    root = ET.fromstring(xml)
    out = []
    for g in root.find("worldbody").findall("geom"):
        name = g.get("name", "")
        if name == "ground":
            continue
        kind = "tree" if name.startswith("tree") else name.split("_")[0]
        item = {"k": kind, "t": g.get("type", "sphere"), "s": [round(float(v), 4) for v in g.get("size", "0").split()]}
        for key, short in (("pos", "p"), ("fromto", "ft"), ("euler", "e")):
            if g.get(key):
                item[short] = [round(float(v), 4) for v in g.get(key).split()]
        out.append(item)
    return out


def frames(f, marks=()) -> dict:
    ts = np.arange(0.0, f.duration + 1e-9, 1.0 / HZ)
    idx = [f.at(t) for t in ts]
    hover = P.hover_thrust
    out = {
        "t": [round(float(f.t[i]), 3) for i in idx],
        "p": [[round(float(v), 3) for v in f.qpos[i, :3]] for i in idx],
        "q": [[round(float(v), 4) for v in f.qpos[i, 3:7]] for i in idx],
        "r": [[round(float(v), 2) for v in f.ranges[i, :P.n_beams]] for i in idx],
        "m": [round(float(f.ctrl[i].mean() / hover), 2) for i in idx],
    }
    for name, conv in marks:
        out[name] = [conv(f.mark(name, float(f.t[i]), None)) for i in idx]
    return out


def flight_entry(key, fn, meta, marks=(), **kw) -> dict:
    f = R.record(fn, **kw)
    row = f.marks["_row"][0][1]
    goals = [[round(float(v), 3) for v in g] for _, g in f.goals] or None
    entry = {"key": key, **meta, "result": row, "world": world(f.xml), "goal": goals[-1] if goals else None,
             "frames": frames(f, marks)}
    print(f"{key}: {row['outcome']}, {f.duration:.2f} s, {len(entry['frames']['t'])} frames, {len(entry['world'])} geoms")
    return entry


def flight_m45(rec, mixer: str):
    """Milestone 45: the gap pilot at a full 40% tank with the true mass, orchard course 49,000,000, plain or priority mixer."""
    import m45_mixer as m
    from forest_flight.env import ForestFlightEnv
    orig_spray, orig_payload = m.spray_on, ForestFlightEnv.set_payload

    def spray_on(*a, **k):
        on = orig_spray(*a, **k)
        rec.mark("spray", bool(on))
        return on

    def set_payload(env, fraction):
        orig_payload(env, fraction)
        rec.mark("payload", float(fraction))

    m.spray_on, ForestFlightEnv.set_payload = spray_on, set_payload
    try:
        row = m.fly_gap("orchard", 49_000_000, 0.4, False, "oracle", mixer)
    finally:
        m.spray_on, ForestFlightEnv.set_payload = orig_spray, orig_payload
    want = R._committed("results/m45_mixer/flights.jsonl",
                        dict(kind="row", pilot="gap", crop="orchard", seed=49_000_000, cond=f"payload0.40_full_oracle_{mixer}"))
    return row, want


def main() -> None:
    ff_commit = subprocess.run(["git", "-C", str(FF_ROOT), "rev-parse", "--short", "HEAD"], capture_output=True,
                               text=True).stdout.strip()
    payload = lambda p: (lambda v: None if v is None else round(float(v) / p, 3))  # noqa: E731
    flights = [
        flight_entry("forest", R.flight_forest, dict(
            title="Learned stack through an unseen forest",
            sub="PPO policy on the lagged vehicle, 0.30 trees per square metre, seed 46,100,040 (milestone 42).",
            milestone="M42")),
        flight_entry("orchard", R.flight_orchard, dict(
            title="Supervisor hands over at the headland",
            sub="Learned stack down the alley, gap pilot for the last leg, 1.0 m route offset, seed 46,200,000 (milestone 42).",
            milestone="M42"), marks=(("pilot", lambda v: 1 if v == "gap" else 0),)),
        flight_entry("spray", R.flight_spray, dict(
            title="Spraying with an unknown 40% tank",
            sub="Learned stack with the onboard mass estimate, vineyard, seed 48,100,000 (milestone 44).",
            milestone="M44"), marks=(("spray", lambda v: 1 if v else 0), ("payload", payload(0.4)))),
        flight_entry("gap40", flight_m45, dict(
            title="Where it broke: the gap pilot at a full 40% tank",
            sub="Plain mixer, true mass, orchard, seed 49,000,000 (milestone 45): motors saturate in the first headland turn and it sinks below the floor.",
            milestone="M45", pilot="gap"), marks=(("spray", lambda v: 1 if v else 0), ("payload", payload(0.4))), mixer="plain"),
        flight_entry("gap40fix", flight_m45, dict(
            title="The fix: thrust first, yaw last",
            sub="Same course and tank with the priority mixer (milestone 45): it gives up yaw first and flies the whole mission.",
            milestone="M45", pilot="gap"), marks=(("spray", lambda v: 1 if v else 0), ("payload", payload(0.4))), mixer="priority"),
    ]
    doc = {"meta": {"forest_flight_commit": ff_commit, "hz": HZ, "beam_angles": list(P.beam_angles[:P.n_beams]),
                    "beam_range": P.beam_range, "rotor_xy": P.rotor_xy.tolist(), "rotor_spin": P.rotor_spin.tolist()},
           "flights": flights}
    out = SITE_ROOT / "projects" / "forest-flight" / "flights3d.json"
    out.write_text(json.dumps(doc, separators=(",", ":")))
    print(f"wrote {out} ({out.stat().st_size / 1e3:.0f} kB)")


if __name__ == "__main__":
    main()
