from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import numpy as np
import pandas as pd
from scipy.signal import butter, sosfiltfilt, detrend, windows, find_peaks


@dataclass
class DetectionConfig:
    sta_seconds: float = 1.0
    lta_seconds: float = 10.0
    on_threshold: float = 3.5
    off_threshold: float = 1.0
    low_hz: float | None = None
    high_hz: float | None = None


def load_waveform(path: str | Path) -> tuple[np.ndarray, float, str]:
    """Load CSV (time_s, amplitude) or the first trace of a MiniSEED file."""
    path = Path(path)
    if path.suffix.lower() == ".csv":
        frame = pd.read_csv(path)
        required = {"time_s", "amplitude"}
        if not required.issubset(frame.columns):
            raise ValueError(f"CSV must contain columns: {sorted(required)}")
        t = frame["time_s"].to_numpy(dtype=float)
        x = frame["amplitude"].to_numpy(dtype=float)
        if len(t) < 3 or not np.all(np.isfinite(t)) or not np.all(np.isfinite(x)):
            raise ValueError("Waveform must contain at least 3 finite samples")
        dt = np.diff(t)
        if np.any(dt <= 0):
            raise ValueError("time_s must be strictly increasing")
        if not np.allclose(dt, np.median(dt), rtol=1e-3, atol=1e-8):
            raise ValueError("CSV time_s must be regularly sampled")
        fs = 1.0 / float(np.median(dt))
        return x, fs, "CSV"
    try:
        from obspy import read
    except ImportError as exc:
        raise RuntimeError("ObsPy is required to read MiniSEED. Install requirements.txt") from exc
    stream = read(str(path))
    if len(stream) == 0:
        raise ValueError("No waveform traces found")
    trace = stream[0]
    return np.asarray(trace.data, dtype=float), float(trace.stats.sampling_rate), str(trace.id)


def preprocess(x: np.ndarray, fs: float, config: DetectionConfig) -> np.ndarray:
    if fs <= 0 or len(x) < 10:
        raise ValueError("Sampling rate must be positive and waveform must have >=10 samples")
    y = detrend(np.asarray(x, dtype=float), type="linear")
    # Cosine taper the edges, but cap the length (<=2 s, <=5% of the record,
    # and never more than half) so long records are not over-tapered into a
    # quiet zone that manufactures spurious early STA/LTA triggers.
    taper_len = min(len(y) // 2, max(2, int(min(0.05 * len(y), 2.0 * fs))))
    y[:taper_len] *= windows.tukey(2 * taper_len, alpha=1.0)[:taper_len]
    y[-taper_len:] *= windows.tukey(2 * taper_len, alpha=1.0)[-taper_len:]
    low, high = config.low_hz, config.high_hz
    if low is not None or high is not None:
        nyquist = fs / 2
        if low is None or high is None or not (0 < low < high < nyquist):
            raise ValueError("Bandpass requires 0 < low_hz < high_hz < Nyquist")
        sos = butter(4, [low, high], btype="bandpass", fs=fs, output="sos")
        y = sosfiltfilt(sos, y)
    return y


def classic_sta_lta(x: np.ndarray, fs: float, sta_seconds: float, lta_seconds: float) -> np.ndarray:
    nsta, nlta = int(round(sta_seconds * fs)), int(round(lta_seconds * fs))
    if nsta < 1 or nlta <= nsta or nlta >= len(x):
        raise ValueError("Require 0 < STA samples < LTA samples < waveform length")
    power = np.asarray(x, dtype=float) ** 2
    csum = np.concatenate(([0.0], np.cumsum(power)))
    sta = np.zeros(len(x))
    lta = np.zeros(len(x))
    # csum[w:] - csum[:-w] gives N-w+1 windowed sums; place each at the index
    # of the last sample in its window (i = w-1 .. N-1).
    sta[nsta - 1:] = (csum[nsta:] - csum[:-nsta]) / nsta
    lta[nlta - 1:] = (csum[nlta:] - csum[:-nlta]) / nlta
    eps = max(np.finfo(float).eps, np.nanmedian(lta[lta > 0]) * 1e-12 if np.any(lta > 0) else 1e-12)
    # Classic STA/LTA ratio of mean-squared amplitudes (no sqrt), so the
    # characteristic function ranges up to ~LTA/STA and the conventional
    # trigger thresholds (~3-5) are meaningful.
    ratio = sta / np.maximum(lta, eps)
    ratio[:nlta] = 0.0
    return np.nan_to_num(ratio, nan=0.0, posinf=0.0, neginf=0.0)


def detect_events(x: np.ndarray, fs: float, config: DetectionConfig) -> tuple[pd.DataFrame, np.ndarray]:
    characteristic = classic_sta_lta(x, fs, config.sta_seconds, config.lta_seconds)
    active = characteristic >= config.on_threshold
    events = []
    i = 0
    min_gap = max(1, int(0.5 * fs))
    while i < len(active):
        if not active[i]:
            i += 1
            continue
        start = i
        while i < len(active) and characteristic[i] >= config.off_threshold:
            i += 1
        end = max(start + 1, i)
        peak = start + int(np.argmax(characteristic[start:end]))
        events.append({
            "start_s": start / fs,
            "end_s": min(end, len(x)) / fs,
            "duration_s": (end - start) / fs,
            "peak_time_s": peak / fs,
            "peak_sta_lta": float(characteristic[peak]),
        })
        # Move forward; the threshold loop already consumed the event.
        if i < start + min_gap:
            i = min(len(active), start + min_gap)
    return pd.DataFrame(events, columns=["start_s", "end_s", "duration_s", "peak_time_s", "peak_sta_lta"]), characteristic


def analyze_file(input_path: str | Path, outdir: str | Path, config: DetectionConfig) -> pd.DataFrame:
    import json
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    x, fs, source = load_waveform(input_path)
    y = preprocess(x, fs, config)
    events, cf = detect_events(y, fs, config)
    outdir = Path(outdir)
    outdir.mkdir(parents=True, exist_ok=True)
    events.to_csv(outdir / "events.csv", index=False)

    t = np.arange(len(y)) / fs
    fig, axes = plt.subplots(2, 1, figsize=(12, 7), sharex=True)
    axes[0].plot(t, y, linewidth=0.65)
    axes[0].set_ylabel("Amplitude (input units)")
    axes[0].set_title(f"MARSQUAKE candidate event scan — {source}")
    axes[1].plot(t, cf, linewidth=0.7)
    axes[1].axhline(config.on_threshold, linestyle="--", label="trigger threshold")
    axes[1].axhline(config.off_threshold, linestyle=":", label="de-trigger threshold")
    axes[1].set_ylabel("STA/LTA")
    axes[1].set_xlabel("Elapsed time (s)")
    axes[1].legend()
    for row in events.itertuples():
        for ax in axes:
            ax.axvspan(row.start_s, row.end_s, alpha=0.18)
    fig.tight_layout()
    fig.savefig(outdir / "waveform.png", dpi=160)
    plt.close(fig)

    metadata = {
        "input": str(input_path),
        "trace_id": source,
        "sampling_rate_hz": fs,
        "sample_count": len(x),
        "duration_s": len(x) / fs,
        "candidate_event_count": len(events),
        "config": config.__dict__,
        "warning": "Candidate triggers are not confirmed marsquakes. Review instrument metadata, noise context and catalogue labels."
    }
    (outdir / "run_metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    return events


def make_demo(path: str | Path, seed: int = 7) -> None:
    """Create synthetic data solely to test the pipeline."""
    rng = np.random.default_rng(seed)
    fs = 20.0
    duration = 180.0
    t = np.arange(int(fs * duration)) / fs
    x = 0.12 * rng.normal(size=len(t))
    # Synthetic transient wave packets; these are not Mars data.
    for center, amplitude, frequency in [(55, 0.9, 2.2), (121, 0.65, 3.1)]:
        envelope = np.exp(-0.5 * ((t - center) / 1.8) ** 2)
        x += amplitude * envelope * np.sin(2 * np.pi * frequency * (t - center))
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    pd.DataFrame({"time_s": t, "amplitude": x}).to_csv(path, index=False)
