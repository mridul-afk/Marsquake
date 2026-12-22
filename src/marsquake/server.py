"""A tiny dependency-free web server for the interactive marsquake explorer.

Uses only the Python standard library (``http.server``). It serves the static
single-page UI from ``marsquake/web`` and a JSON endpoint, ``/api/simulate``,
backed by :mod:`marsquake.simulate`. The Python simulator is the single source
of truth for the physics; the browser only draws and animates what it returns.
"""

from __future__ import annotations

import json
import math
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

import numpy as np

from .detector import DetectionConfig
from .simulate import MarsModel, QuakeParams, simulate, synth_waveform

WEB_DIR = Path(__file__).parent / "web"

_CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
}

# Plotting resolution: arrays are decimated to this many points for transport.
_MAX_PLOT_POINTS = 2000


def _f(params: dict, key: str, default: float) -> float:
    try:
        return float(params.get(key, [default])[0])
    except (TypeError, ValueError):
        return default


def _quake_params(query: dict) -> QuakeParams:
    return QuakeParams(
        magnitude_mw=_f(query, "mw", 3.0),
        distance_deg=_f(query, "distance", 25.0),
        depth_km=_f(query, "depth", 20.0),
        origin_time_s=_f(query, "origin", 30.0),
        noise_level=_f(query, "noise", 0.04),
        coda_strength=_f(query, "coda", 0.6),
        seed=int(_f(query, "seed", 7)),
    )


def waveform_csv(query: dict) -> bytes:
    """Full-resolution synthetic waveform as CSV bytes (time_s, amplitude)."""
    params = _quake_params(query)
    model = MarsModel(quality_factor_q=_f(query, "q", 600.0))
    wf = synth_waveform(params, model)
    lines = ["time_s,amplitude"]
    for ti, xi in zip(wf["t"], wf["amplitude"]):
        lines.append(f"{ti:.4f},{xi:.6f}")
    return ("\n".join(lines) + "\n").encode("utf-8")


def _decimate(arr: np.ndarray, max_points: int = _MAX_PLOT_POINTS) -> np.ndarray:
    if len(arr) <= max_points:
        return arr
    step = int(math.ceil(len(arr) / max_points))
    return arr[::step]


def run_simulation(query: dict) -> dict:
    """Build parameter objects from a parsed query string and simulate."""
    params = _quake_params(query)
    model = MarsModel(quality_factor_q=_f(query, "q", 600.0))
    low = query.get("low", [None])[0]
    high = query.get("high", [None])[0]
    config = DetectionConfig(
        sta_seconds=_f(query, "sta", 1.0),
        lta_seconds=_f(query, "lta", 10.0),
        on_threshold=_f(query, "on", 3.5),
        off_threshold=_f(query, "off", 1.0),
        low_hz=float(low) if low not in (None, "", "null") else None,
        high_hz=float(high) if high not in (None, "", "null") else None,
    )

    result = simulate(params=params, model=model, config=config)
    wf = result["waveform"]

    t = _decimate(wf["t"])
    amp = _decimate(wf["processed"])
    cf = _decimate(result["characteristic_function"])
    # Keep the three arrays the same length after decimation.
    n = min(len(t), len(amp), len(cf))

    events = result["events"].to_dict(orient="records")

    return {
        "params": result["params"],
        "model": result["model"],
        "config": result["config"],
        "duration_s": wf["duration_s"],
        "fs": wf["fs"],
        "mars_radius_km": 3389.5,
        "arrivals": wf["arrivals_abs_s"],
        "travel_times": wf["travel_times"],
        "seismic_moment_nm": wf["seismic_moment_nm"],
        "peak_amplitude": wf["peak_amplitude"],
        "rms_amplitude": wf["rms_amplitude"],
        "snr_db": wf["snr_db"],
        "series": {
            "t": [round(v, 4) for v in t[:n].tolist()],
            "amplitude": [round(v, 6) for v in amp[:n].tolist()],
            "cf": [round(v, 4) for v in cf[:n].tolist()],
        },
        "events": events,
    }


class _Handler(BaseHTTPRequestHandler):
    server_version = "MarsquakeExplorer/1.0"

    def log_message(self, fmt, *args):  # quieter console
        return

    def _send(self, status: int, body: bytes, content_type: str):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/simulate":
            try:
                query = parse_qs(parsed.query)
                payload = run_simulation(query)
                body = json.dumps(payload).encode("utf-8")
                self._send(200, body, _CONTENT_TYPES[".json"])
            except Exception as exc:  # report the error to the UI, don't crash
                body = json.dumps({"error": str(exc)}).encode("utf-8")
                self._send(400, body, _CONTENT_TYPES[".json"])
            return

        if path == "/api/waveform.csv":
            try:
                query = parse_qs(parsed.query)
                body = waveform_csv(query)
                self.send_response(200)
                self.send_header("Content-Type", "text/csv; charset=utf-8")
                self.send_header("Content-Disposition",
                                 'attachment; filename="marsquake_synthetic.csv"')
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(body)
            except Exception as exc:
                self._send(400, str(exc).encode("utf-8"), "text/plain; charset=utf-8")
            return

        # Static files (default to index.html).
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        target = (WEB_DIR / rel).resolve()
        if not str(target).startswith(str(WEB_DIR.resolve())) or not target.is_file():
            self._send(404, b"Not found", "text/plain; charset=utf-8")
            return
        ctype = _CONTENT_TYPES.get(target.suffix, "application/octet-stream")
        self._send(200, target.read_bytes(), ctype)


def serve(host: str = "127.0.0.1", port: int = 8000, open_browser: bool = True) -> None:
    httpd = ThreadingHTTPServer((host, port), _Handler)
    url = f"http://{host}:{port}/"
    print(f"MARSQUAKE interactive explorer running at {url}")
    print("Press Ctrl+C to stop.")
    if open_browser:
        try:
            import webbrowser
            webbrowser.open(url)
        except Exception:
            pass
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.")
    finally:
        httpd.server_close()
