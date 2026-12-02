"""Export MuJoCo + C++20 forest-flight replays for personal-site."""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import numpy as np

FF_ROOT = Path("/Users/tavelarocque/CODE/forest-flight")
SITE_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(FF_ROOT))

from forest_flight.env import Y_LIMIT, ForestFlightEnv  # noqa: E402
from forest_flight.native import (  # noqa: E402
    NativeAccelWindEstimator,
    NativeGapPilot,
    NativePolicy,
    NativeTiltWindEstimator,
    NativeUnifiedObsBuilder,
    NativeWindConsistencyMonitor,
    NativeWindEstimator,
)

WEIGHTS = FF_ROOT / "cpp" / "weights" / "unified_run_15000.bin"
STRIDE = 2


def r2(v: float) -> float:
    return round(float(v), 2)


def r3(v: float) -> float:
    return round(float(v), 3)


def make_env(density: float, wind: float, fault: str | None = None) -> ForestFlightEnv:
    return ForestFlightEnv(
        density=density,
        motor_lag=0.07,
        wind=wind,
        drag=0.25,
        fault=fault,
        action_history=8,
        velocity_history=8,
        wind_shown=True,
    )


def true_wind_body_norm(env: ForestFlightEnv, obs_env: np.ndarray) -> np.ndarray:
    return obs_env[-3:].astype(float)


def fly_unified(
    policy: NativePolicy,
    seed: int,
    density: float,
    wind: float,
    fault: str | None = None,
    wind_mode: str = "imu",
    flip_time: float = 1.5,
) -> dict:
    env = make_env(density, wind, fault)
    obs_env, _ = env.reset(seed=seed, options={"forest_seed": seed})
    rng = np.random.default_rng(seed + 1337)
    imu_bias = rng.normal(0.0, 0.2, size=3)

    acc = NativeAccelWindEstimator(motor_lag=0.07, smoothing=0.2)
    vel_est = NativeWindEstimator(motor_lag=0.07, smoothing=0.2)
    tilt_est = NativeTiltWindEstimator(motor_lag=0.07, smoothing=0.8)
    obs_builder = NativeUnifiedObsBuilder()
    mon = (
        NativeWindConsistencyMonitor(
            threshold=0.15,
            trip_steps=5,
            warmup_steps=10,
            latch=True,
            fallback="isolate",
            isolate_margin=0.12,
            isolate_max_err=0.13,
            isolate_steps=15,
            isolate_warmup=25,
            isolate_unlatch_err=0.20,
            isolate_unlatch_steps=15,
        )
        if wind_mode == "imu_flip_isolate"
        else None
    )

    angles_deg = [r2(a) for a in env.params.beam_angles[: env.params.n_beams]]
    fan_idx = [i for i, a in enumerate(angles_deg) if abs(a) <= 60.0]

    frames = []
    step = 0
    while True:
        t = step * 0.02
        rot = env.sim.rot
        vel_body = obs_env[0:3].astype(float) * 5.0
        ranges_norm = obs_env[13:40].astype(float)
        obs_cpp = obs_builder.build(
            vel_body, rot, env.sim.omega, env.sim.pos, env.goal, ranges_norm, np.zeros(3)
        )

        noisy_sf = env.specific_force + imu_bias + rng.normal(0.0, 0.3, size=3)
        w_pri = acc.update(obs_cpp, noisy_sf)
        w_ref = vel_est.update(obs_cpp)
        w_arb = tilt_est.update(obs_cpp)
        w_true = true_wind_body_norm(env, obs_env)

        if wind_mode == "blank":
            w_used = np.zeros(3)
            status = "wind blank"
        elif wind_mode == "imu":
            w_used = w_pri
            if fault == "blocked_left5":
                status = "left 5 blocked"
            elif fault == "centre5":
                status = "centre 5 dead"
            else:
                status = "IMU primary"
        elif wind_mode == "imu_flip":
            if t >= flip_time:
                w_pri = -w_pri
                status = "IMU flipped"
            else:
                status = "IMU primary"
            w_used = w_pri
        elif wind_mode == "imu_flip_isolate":
            if t >= flip_time:
                w_pri = -w_pri
            w_used = mon.check(w_pri, w_ref, w_arb)
            if not mon.tripped:
                status = "IMU primary"
            elif mon.isolated == "reference":
                status = "isolated: ref"
            elif mon.isolated == "primary":
                status = "isolated: IMU"
            else:
                status = "tripped: blank"
        else:
            raise ValueError(wind_mode)

        obs_cpp[-3:] = w_used
        yaw = float(np.arctan2(rot[1, 0], rot[0, 0]))
        speed = float(np.linalg.norm(env.sim.vel[:2]))
        tilt_deg = float(np.degrees(np.arccos(np.clip(rot[2, 2], -1.0, 1.0))))
        fan_r = [r2(ranges_norm[i] * 4.0) for i in fan_idx]

        if step % STRIDE == 0:
            frames.append({
                "t": r2(t), "x": r3(env.sim.pos[0]), "y": r3(env.sim.pos[1]),
                "yaw": r3(yaw), "v": r2(speed), "tilt": r2(tilt_deg), "st": status,
                "wt": [r3(w_true[0]), r3(w_true[1])],
                "wp": [r3(w_pri[0]), r3(w_pri[1])],
                "wr": [r3(w_ref[0]), r3(w_ref[1])],
                "wa": [r3(w_arb[0]), r3(w_arb[1])],
                "wu": [r3(w_used[0]), r3(w_used[1])],
                "r": fan_r,
            })

        act = policy(obs_cpp)
        obs_env, _, terminated, truncated, info = env.step(act)
        obs_builder.record_action(np.clip(act, -1.0, 1.0))
        step += 1
        if terminated or truncated:
            rot_end = env.sim.rot
            frames.append({
                "t": r2(info["time"]), "x": r3(env.sim.pos[0]), "y": r3(env.sim.pos[1]),
                "yaw": r3(float(np.arctan2(rot_end[1, 0], rot_end[0, 0]))),
                "v": r2(float(np.linalg.norm(env.sim.vel[:2]))),
                "tilt": r2(float(np.degrees(np.arccos(np.clip(rot_end[2, 2], -1.0, 1.0))))),
                "st": status,
                "wt": [r3(w_true[0]), r3(w_true[1])],
                "wp": [r3(w_pri[0]), r3(w_pri[1])],
                "wr": [r3(w_ref[0]), r3(w_ref[1])],
                "wa": [r3(w_arb[0]), r3(w_arb[1])],
                "wu": [r3(w_used[0]), r3(w_used[1])],
                "r": fan_r,
            })
            break

    outcome = (
        "goal" if info["is_success"]
        else "crashed" if info["crashed"]
        else "out of bounds" if info["out_of_bounds"]
        else "timed out"
    )
    trees = [[r3(tr.x), r3(tr.y), r3(tr.radius)] for tr in env.sim.trees]
    trip_s = r2(mon.trip_step * 0.02) if (mon is not None and mon.trip_step is not None) else None
    iso_s = r2(mon.isolate_step * 0.02) if (mon is not None and mon.isolate_step is not None) else None
    return {
        "ok": bool(info["is_success"]), "outcome": outcome, "time": r2(info["time"]),
        "trip_s": trip_s, "iso_s": iso_s, "iso": mon.isolated if mon is not None else None,
        "trees": trees, "goal": [r2(env.goal[0]), r2(env.goal[1])], "frames": frames,
    }


def fly_classical(seed: int, density: float, wind: float, fault: str | None = None) -> dict:
    env = make_env(density, wind, fault)
    obs_env, _ = env.reset(seed=seed, options={"forest_seed": seed})
    pilot = NativeGapPilot(env)
    pilot.reset()

    angles_deg = [r2(a) for a in env.params.beam_angles[: env.params.n_beams]]
    fan_idx = [i for i, a in enumerate(angles_deg) if abs(a) <= 60.0]

    frames = []
    step = 0
    while True:
        t = step * 0.02
        rot = env.sim.rot
        ranges_norm = obs_env[13:40].astype(float)
        fan_r = [r2(ranges_norm[i] * 4.0) for i in fan_idx]
        w_true = true_wind_body_norm(env, obs_env)
        status = "left 5 blocked" if fault == "blocked_left5" else "classical gap"

        if step % STRIDE == 0:
            frames.append({
                "t": r2(t), "x": r3(env.sim.pos[0]), "y": r3(env.sim.pos[1]),
                "yaw": r3(float(np.arctan2(rot[1, 0], rot[0, 0]))),
                "v": r2(float(np.linalg.norm(env.sim.vel[:2]))),
                "tilt": r2(float(np.degrees(np.arccos(np.clip(rot[2, 2], -1.0, 1.0))))),
                "st": status,
                "wt": [r3(w_true[0]), r3(w_true[1])],
                "wp": [0.0, 0.0], "wr": [0.0, 0.0], "wa": [0.0, 0.0], "wu": [0.0, 0.0],
                "r": fan_r,
            })

        obs_env, _, terminated, truncated, info = env.step_pilot(pilot)
        step += 1
        if terminated or truncated:
            rot_end = env.sim.rot
            frames.append({
                "t": r2(info["time"]), "x": r3(env.sim.pos[0]), "y": r3(env.sim.pos[1]),
                "yaw": r3(float(np.arctan2(rot_end[1, 0], rot_end[0, 0]))),
                "v": r2(float(np.linalg.norm(env.sim.vel[:2]))),
                "tilt": r2(float(np.degrees(np.arccos(np.clip(rot_end[2, 2], -1.0, 1.0))))),
                "st": status,
                "wt": [r3(w_true[0]), r3(w_true[1])],
                "wp": [0.0, 0.0], "wr": [0.0, 0.0], "wa": [0.0, 0.0], "wu": [0.0, 0.0],
                "r": fan_r,
            })
            break

    outcome = (
        "goal" if info["is_success"]
        else "crashed" if info["crashed"]
        else "out of bounds" if info["out_of_bounds"]
        else "timed out"
    )
    trees = [[r3(tr.x), r3(tr.y), r3(tr.radius)] for tr in env.sim.trees]
    return {
        "ok": bool(info["is_success"]), "outcome": outcome, "time": r2(info["time"]),
        "trip_s": None, "iso_s": None, "iso": None,
        "trees": trees, "goal": [r2(env.goal[0]), r2(env.goal[1])], "frames": frames,
    }


def strip_common(run: dict) -> dict:
    return {k: v for k, v in run.items() if k not in ("trees", "goal")}


def find_pairs(policy: NativePolicy) -> dict:
    scenarios = []

    s1_forests = []
    for seed in range(37_000_001, 37_000_060):
        left = fly_unified(policy, seed, 0.80, 0.20, fault=None, wind_mode="imu_flip", flip_time=1.5)
        right = fly_unified(policy, seed, 0.80, 0.20, fault=None, wind_mode="imu_flip_isolate", flip_time=1.5)
        if (not left["ok"]) and right["ok"] and right["iso"] == "reference" and left["time"] >= 1.7:
            s1_forests.append({
                "seed": seed, "trees": right["trees"], "goal": right["goal"],
                "left": strip_common(left), "right": strip_common(right),
            })
            print(f"[imu_flip] seed {seed}: unmon={left['outcome']} ({left['time']}s) | iso={right['outcome']} ({right['time']}s, trip={right['trip_s']}s, iso={right['iso_s']}s)")
            if len(s1_forests) >= 2:
                break
    scenarios.append({
        "id": "imu_flip", "tab": "IMU sign-flip",
        "title": "Mid-flight IMU sign-flip (M30 isolate_v2)",
        "subtitle": "Dense forest (0.80 trees/m^2), 20% wind, 70 ms lag, drag 0.25 s^-1. At t = 1.5 s the accelerometer wind estimate flips sign.",
        "left_label": "Unmonitored C++20 unified", "right_label": "C++20 unified + isolate_v2",
        "left_stat": "28.3% SR (M24) / 57.8% blank", "right_stat": "67.0% SR · 0.0% false trips",
        "fault_beams": [], "fault_kind": None, "flip_time": 1.5, "show_wind": True,
        "forests": s1_forests,
    })

    s2_forests = []
    for seed in range(37_000_000, 37_000_040):
        left = fly_classical(seed, 0.80, 0.00, fault=None)
        right = fly_unified(policy, seed, 0.80, 0.00, fault=None, wind_mode="imu")
        if (not left["ok"]) and right["ok"] and left["time"] >= 1.5:
            s2_forests.append({
                "seed": seed, "trees": right["trees"], "goal": right["goal"],
                "left": strip_common(left), "right": strip_common(right),
            })
            print(f"[dense_ood] seed {seed}: classical={left['outcome']} ({left['time']}s) | unified={right['outcome']} ({right['time']}s)")
            if len(s2_forests) >= 2:
                break
    scenarios.append({
        "id": "dense_ood", "tab": "4x dense OOD",
        "title": "Four times training density (0.80 trees/m^2, calm)",
        "subtitle": "Trained on 0 to 0.20 trees/m^2, tested at 0.80 with 70 ms motor lag and 0.25 s^-1 drag. Classical gap pilot vs C++20 unified policy.",
        "left_label": "Classical gap pilot (C++20)", "right_label": "C++20 unified stack",
        "left_stat": "25.0% ideal / <1% with lag", "right_stat": "85.3% SR across 10 runs",
        "fault_beams": [], "fault_kind": None, "flip_time": None, "show_wind": False,
        "forests": s2_forests,
    })

    s3_forests = []
    for seed in range(37_000_005, 37_000_060):
        left = fly_unified(policy, seed, 0.80, 0.20, fault=None, wind_mode="blank")
        right = fly_unified(policy, seed, 0.80, 0.20, fault=None, wind_mode="imu")
        if (not left["ok"]) and right["ok"] and left["time"] >= 1.4:
            s3_forests.append({
                "seed": seed, "trees": right["trees"], "goal": right["goal"],
                "left": strip_common(left), "right": strip_common(right),
            })
            print(f"[strong_wind] seed {seed}: blank={left['outcome']} ({left['time']}s) | imu={right['outcome']} ({right['time']}s)")
            if len(s3_forests) >= 2:
                break
    scenarios.append({
        "id": "strong_wind", "tab": "20% wind + IMU",
        "title": "Strong wind with body-frame IMU estimation (M25)",
        "subtitle": "Dense forest (0.80 trees/m^2), 20% weight wind, 70 ms lag, drag 0.25 s^-1. Same policy weights with wind input blank vs AccelWindEstimator.",
        "left_label": "C++20 unified (wind blank)", "right_label": "C++20 unified + IMU wind est.",
        "left_stat": "48.0% SR (blank floor)", "right_stat": "72.0% SR (+24.0 pts)",
        "fault_beams": [], "fault_kind": None, "flip_time": None, "show_wind": True,
        "forests": s3_forests,
    })

    s4_forests = []
    for seed in range(37_000_000, 37_000_040):
        left = fly_classical(seed, 0.15, 0.10, fault="blocked_left5")
        right = fly_unified(policy, seed, 0.15, 0.10, fault="blocked_left5", wind_mode="imu")
        if (not left["ok"]) and right["ok"]:
            s4_forests.append({
                "seed": seed, "trees": right["trees"], "goal": right["goal"],
                "left": strip_common(left), "right": strip_common(right),
            })
            print(f"[blocked_beams] seed {seed}: classical={left['outcome']} ({left['time']}s) | unified={right['outcome']} ({right['time']}s)")
            if len(s4_forests) >= 2:
                break
    scenarios.append({
        "id": "blocked_beams", "tab": "5 beams blocked",
        "title": "Left 5 range beams stuck at 0.15 m (M13 / M25)",
        "subtitle": "Sparse forest (0.15 trees/m^2), 10% wind, 70 ms lag. Five left-edge beams read a phantom wall 15 cm away for the entire flight.",
        "left_label": "Classical gap pilot (C++20)", "right_label": "C++20 unified stack",
        "left_stat": "0.0% SR under blocked beams", "right_stat": "99.1% SR · 10 of 10 runs >=90%",
        "fault_beams": [16, 17, 18, 19, 20], "fault_kind": "blocked", "flip_time": None, "show_wind": False,
        "forests": s4_forests,
    })

    s5_forests = []
    for seed in range(37_000_000, 37_000_060):
        left = fly_unified(policy, seed, 0.50, 0.10, fault=None, wind_mode="imu")
        right = fly_unified(policy, seed, 0.50, 0.10, fault="centre5", wind_mode="imu")
        if left["ok"] and (not right["ok"]) and right["outcome"] == "crashed" and right["time"] >= 1.2:
            s5_forests.append({
                "seed": seed, "trees": right["trees"], "goal": right["goal"],
                "left": strip_common(left), "right": strip_common(right),
            })
            print(f"[dead_beams] seed {seed}: healthy={left['outcome']} ({left['time']}s) | centre5_dead={right['outcome']} ({right['time']}s)")
            if len(s5_forests) >= 2:
                break
    scenarios.append({
        "id": "dead_beams", "tab": "Limit: dead beams",
        "title": "Where the guarantee ends: centre 5 beams dead (M29 / M31)",
        "subtitle": "Forest density 0.50, 10% wind, 70 ms lag. Five forward beams silently read 4.0 m open air. Unsolved for this memoryless MLP (29.4% SR).",
        "left_label": "C++20 unified (healthy beams)", "right_label": "C++20 unified (centre 5 dead)",
        "left_stat": "Healthy reference on same forest", "right_stat": "29.4% SR · blind spot unsolved",
        "fault_beams": [8, 9, 10, 11, 12], "fault_kind": "dead", "flip_time": None, "show_wind": False,
        "forests": s5_forests,
    })

    return {
        "meta": {
            "commit": "ead1654",
            "weights": "cpp/weights/unified_run_15000.bin",
            "dt_ms": 40,
            "y_limit": Y_LIMIT,
            "fan_angles": [round(-60 + 6 * i, 1) for i in range(21)],
        },
        "scenarios": scenarios,
    }


def write_thumbnail(data: dict, out_path: Path) -> None:
    f = data["scenarios"][0]["forests"][0]
    trees = f["trees"]
    goal = f["goal"]
    left_frames = f["left"]["frames"]
    right_frames = f["right"]["frames"]
    angles = data["meta"]["fan_angles"]

    W, H = 800, 500
    x_min, x_max = -1.0, 11.0
    y_min, y_max = -3.75, 3.75
    sx = lambda x: (x - x_min) / (x_max - x_min) * W
    sy = lambda y: (y_max - y) / (y_max - y_min) * H
    scale = W / (x_max - x_min)

    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}">',
        f'<rect width="{W}" height="{H}" fill="#0a0a0a"/>',
        '<defs><pattern id="dots" width="24" height="24" patternUnits="userSpaceOnUse">'
        '<circle cx="1" cy="1" r="0.8" fill="rgba(255,255,255,0.08)"/></pattern></defs>',
        f'<rect width="{W}" height="{H}" fill="url(#dots)"/>',
        f'<line x1="0" y1="{sy(3.0):.1f}" x2="{W}" y2="{sy(3.0):.1f}" stroke="rgba(255,255,255,0.10)" stroke-dasharray="4 6"/>',
        f'<line x1="0" y1="{sy(-3.0):.1f}" x2="{W}" y2="{sy(-3.0):.1f}" stroke="rgba(255,255,255,0.10)" stroke-dasharray="4 6"/>',
    ]

    for tx, ty, tr in trees:
        if x_min - 0.5 <= tx <= x_max + 0.5 and y_min - 0.5 <= ty <= y_max + 0.5:
            parts.append(
                f'<circle cx="{sx(tx):.1f}" cy="{sy(ty):.1f}" r="{tr * scale:.1f}" '
                f'fill="#1c1c1c" stroke="rgba(255,255,255,0.20)" stroke-width="1"/>'
            )

    parts.append(
        f'<circle cx="{sx(goal[0]):.1f}" cy="{sy(goal[1]):.1f}" r="{0.4 * scale:.1f}" '
        f'fill="rgba(255,197,61,0.12)" stroke="#ffc53d" stroke-width="1.5"/>'
    )

    mid_idx = min(len(right_frames) - 1, int(len(right_frames) * 0.52))
    mf = right_frames[mid_idx]
    for ang, rng_m in zip(angles, mf["r"]):
        rad = mf["yaw"] + math.radians(ang)
        ex = mf["x"] + rng_m * math.cos(rad)
        ey = mf["y"] + rng_m * math.sin(rad)
        parts.append(
            f'<line x1="{sx(mf["x"]):.1f}" y1="{sy(mf["y"]):.1f}" '
            f'x2="{sx(ex):.1f}" y2="{sy(ey):.1f}" '
            f'stroke="rgba(255,197,61,0.28)" stroke-width="1"/>'
        )

    l_pts = " ".join(f"{sx(fr['x']):.1f},{sy(fr['y']):.1f}" for fr in left_frames)
    parts.append(
        f'<polyline points="{l_pts}" fill="none" stroke="rgba(255,197,61,0.55)" '
        f'stroke-width="2" stroke-dasharray="5 4" stroke-linecap="round" stroke-linejoin="round"/>'
    )
    lc = left_frames[-1]
    parts.append(
        f'<g stroke="#ffc53d" stroke-width="2" stroke-linecap="round">'
        f'<line x1="{sx(lc["x"])-6:.1f}" y1="{sy(lc["y"])-6:.1f}" x2="{sx(lc["x"])+6:.1f}" y2="{sy(lc["y"])+6:.1f}"/>'
        f'<line x1="{sx(lc["x"])+6:.1f}" y1="{sy(lc["y"])-6:.1f}" x2="{sx(lc["x"])-6:.1f}" y2="{sy(lc["y"])+6:.1f}"/>'
        f'</g>'
    )

    r_pts = " ".join(f"{sx(fr['x']):.1f},{sy(fr['y']):.1f}" for fr in right_frames)
    parts.append(
        f'<polyline points="{r_pts}" fill="none" stroke="#ededed" '
        f'stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>'
    )
    parts.append(f'<circle cx="{sx(mf["x"]):.1f}" cy="{sy(mf["y"]):.1f}" r="4.5" fill="#ffc53d"/>')
    parts.append(f'<circle cx="{sx(0):.1f}" cy="{sy(0):.1f}" r="4" fill="#ededed"/>')

    parts.append(
        '<g font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="13" fill="#8a8a8a">'
        '<text x="24" y="34">SEED 37,000,001 · 0.80 TREES/M² · 20% WIND · IMU FLIP AT 1.5 S</text>'
        '<text x="24" y="476" fill="#ededed">─── C++20 unified + isolate_v2 (goal, 3.9 s)</text>'
        '<text x="410" y="476" fill="#ffc53d">- - - unmonitored (crash, 2.1 s)</text>'
        '</g>'
    )
    parts.append("</svg>\n")
    out_path.write_text("\n".join(parts))
    print(f"wrote {out_path} ({out_path.stat().st_size} bytes)")


def main() -> None:
    policy = NativePolicy(WEIGHTS)
    data = find_pairs(policy)
    out_dir = SITE_ROOT / "projects" / "forest-flight"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_json = out_dir / "flights.json"
    out_json.write_text(json.dumps(data, separators=(",", ":")))
    print(f"wrote {out_json} ({out_json.stat().st_size / 1024:.1f} KB)")
    write_thumbnail(data, SITE_ROOT / "thumbs" / "forest-flight.svg")


if __name__ == "__main__":
    main()
