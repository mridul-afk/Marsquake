"""Physically-motivated marsquake *simulator*.

This module synthesises an educational Martian seismogram from a small set of
source and structure parameters, so the detection pipeline can be exercised and
explored interactively without real NASA data.

IMPORTANT SCIENTIFIC HONESTY
----------------------------
This is a deliberately simplified, teaching-oriented forward model. It is NOT a
validated Mars synthetic-seismogram code and must not be presented as one. In
particular it uses:

- a crude layered travel-time approximation (average velocities along the
  surface arc length), not full ray tracing through a radial Mars model;
- schematic P / S / surface wave packets with empirical envelopes;
- a simple geometric-spreading + anelastic-attenuation amplitude law;
- a stochastic scattering coda added purely for visual realism.

Use it to understand and stress-test the STA/LTA detector, to teach the
relationship between magnitude / distance / depth and a recorded waveform, and
to generate reproducible synthetic inputs. Do not use its outputs as physical
measurements or as training labels for scientific claims.
"""

from __future__ import annotations

from dataclasses import dataclass, asdict, field
from pathlib import Path
import math

import numpy as np
import pandas as pd

from .detector import DetectionConfig, preprocess, detect_events


# --- Mars reference constants (approximate, for teaching) --------------------
MARS_RADIUS_KM = 3389.5


@dataclass
class MarsModel:
    """A very simplified radial velocity / attenuation model for Mars.

    Velocities are rough averages only. They exist so that travel-time
    *relationships* (e.g. the S-minus-P moveout with distance) behave sensibly,
    not so that absolute times match any published Mars model.
    """

    crust_thickness_km: float = 50.0
    vp_crust_km_s: float = 5.0
    vp_mantle_km_s: float = 7.9
    vp_vs_ratio: float = 1.75
    surface_wave_km_s: float = 3.0
    quality_factor_q: float = 600.0  # anelastic attenuation (dimensionless)

    @property
    def vs_mantle_km_s(self) -> float:
        return self.vp_mantle_km_s / self.vp_vs_ratio


@dataclass
class QuakeParams:
    """Source description for one simulated event."""

    magnitude_mw: float = 3.0          # moment magnitude
    distance_deg: float = 25.0         # epicentral (angular) distance station->source
    depth_km: float = 20.0             # focal depth below surface
    origin_time_s: float = 30.0        # onset time inside the record (pre-event noise)
    noise_level: float = 0.04          # ambient-noise standard deviation (proxy units)
    coda_strength: float = 0.6         # 0..1, scattered-coda prominence (Mars-like)
    seed: int = 7                      # RNG seed (reproducibility)


# --- Derived physical quantities ---------------------------------------------
def arc_length_km(distance_deg: float) -> float:
    """Great-circle surface distance for an angular separation in degrees."""
    return math.radians(distance_deg) * MARS_RADIUS_KM


def seismic_moment_nm(magnitude_mw: float) -> float:
    """Scalar seismic moment M0 (N.m) from moment magnitude (Hanks & Kanamori)."""
    return 10.0 ** (1.5 * magnitude_mw + 9.1)


def travel_times(params: QuakeParams, model: MarsModel) -> dict:
    """Approximate P, S and surface-wave travel times (seconds).

    Simplification: the body-wave path is treated as the surface arc travelled
    at an effective velocity that blends a short crustal leg (down and up
    through the crust) with propagation through the mantle. This reproduces the
    qualitative moveout of arrivals with distance; it is not ray tracing.
    """
    arc = arc_length_km(params.distance_deg)

    # Two short crustal legs (source down to the crust base region and back up),
    # bounded by the available crustal thickness, plus a mantle horizontal leg.
    crust_leg = 2.0 * min(params.depth_km + model.crust_thickness_km,
                          2.0 * model.crust_thickness_km)
    mantle_path = max(arc - crust_leg, 0.0)

    t_p = crust_leg / model.vp_crust_km_s + mantle_path / model.vp_mantle_km_s
    t_s = crust_leg / (model.vp_crust_km_s / model.vp_vs_ratio) \
        + mantle_path / model.vs_mantle_km_s
    t_surface = arc / model.surface_wave_km_s

    return {
        "P_s": float(t_p),
        "S_s": float(t_s),
        "surface_s": float(t_surface),
        "S_minus_P_s": float(t_s - t_p),
        "arc_length_km": float(arc),
    }


# --- Waveform synthesis ------------------------------------------------------
def _berlage_wavelet(t: np.ndarray, onset: float, f0: float,
                     amp: float, rise_s: float) -> np.ndarray:
    """An emergent (one-sided) wave packet: Berlage-like envelope x sinusoid."""
    dt = t - onset
    env = np.zeros_like(t)
    active = dt >= 0
    # (dt/rise) * exp(1 - dt/rise) peaks at dt = rise, value 1.0
    scaled = dt[active] / max(rise_s, 1e-6)
    env[active] = scaled * np.exp(1.0 - scaled)
    return amp * env * np.sin(2.0 * np.pi * f0 * dt)


def _attenuation(f0: float, travel_s: float, q: float) -> float:
    """Anelastic attenuation factor exp(-pi f t / Q)."""
    return float(np.exp(-np.pi * f0 * travel_s / max(q, 1e-6)))


def synth_waveform(params: QuakeParams, model: MarsModel,
                   fs: float = 20.0, duration_s: float | None = None
                   ) -> dict:
    """Synthesise a single vertical-component seismogram (proxy units).

    Returns a dict with the time vector, amplitude, absolute arrival times and
    derived quantities. Amplitudes are dimensionless "ground-velocity proxy"
    values scaled so the detector behaves across the magnitude range.
    """
    if fs <= 0:
        raise ValueError("fs must be positive")

    tt = travel_times(params, model)
    p_abs = params.origin_time_s + tt["P_s"]
    s_abs = params.origin_time_s + tt["S_s"]
    surf_abs = params.origin_time_s + tt["surface_s"]

    # Auto window: long enough to include the coda after the latest arrival.
    coda_len = 40.0 + 0.25 * tt["S_s"]
    if duration_s is None:
        duration_s = surf_abs + coda_len + 30.0
    duration_s = float(min(max(duration_s, 60.0), 3600.0))  # safety clamp

    n = int(round(fs * duration_s))
    t = np.arange(n) / fs

    arc = tt["arc_length_km"]
    # Amplitude law: grows ~1 magnitude unit -> ~10x, falls with geometric
    # spreading (1/r). Normalised so an Mw 3 at ~1500 km gives O(1) peak.
    moment_term = 10.0 ** (0.5 * (params.magnitude_mw - 3.0))
    spreading = 1500.0 / max(arc, 50.0)
    base_amp = moment_term * spreading

    rng = np.random.default_rng(params.seed)

    x = np.zeros(n)

    # P wave: higher frequency, smaller amplitude, impulsive onset.
    f_p = 1.4
    amp_p = base_amp * 0.5 * _attenuation(f_p, tt["P_s"], model.quality_factor_q)
    x += _berlage_wavelet(t, p_abs, f_p, amp_p, rise_s=0.35)

    # S wave: lower frequency, larger amplitude (dominant body phase).
    f_s = 0.9
    amp_s = base_amp * 1.0 * _attenuation(f_s, tt["S_s"], model.quality_factor_q)
    x += _berlage_wavelet(t, s_abs, f_s, amp_s, rise_s=0.6)

    # Surface wave: low frequency, long duration, only matters at larger ranges.
    f_surf = 0.35
    amp_surf = base_amp * 0.7 * _attenuation(f_surf, tt["surface_s"],
                                             model.quality_factor_q * 1.5)
    if params.distance_deg >= 8.0:
        x += _berlage_wavelet(t, surf_abs, f_surf, amp_surf, rise_s=8.0)

    # Scattering coda after S (Mars seismograms show prolonged scattered energy).
    coda_mask = t >= s_abs
    if np.any(coda_mask) and params.coda_strength > 0:
        decay = np.exp(-(t[coda_mask] - s_abs) / (0.5 * coda_len))
        scatter = rng.normal(size=int(np.count_nonzero(coda_mask)))
        # mild low-pass of the scatter so it reads as wave energy, not hiss
        scatter = np.convolve(scatter, np.ones(5) / 5.0, mode="same")
        x[coda_mask] += params.coda_strength * amp_s * 0.35 * decay * scatter

    # Ambient Martian-style noise: white + a reddish (random-walk) component.
    white = rng.normal(size=n)
    red = np.cumsum(rng.normal(size=n))
    red = red / (np.std(red) + 1e-12)
    noise = params.noise_level * (0.8 * white + 0.2 * red)
    x = x + noise

    peak = float(np.max(np.abs(x))) if n else 0.0
    rms = float(np.sqrt(np.mean(x ** 2))) if n else 0.0
    snr_db = float(20.0 * np.log10((peak + 1e-12) /
                                   (params.noise_level + 1e-12)))

    return {
        "t": t,
        "amplitude": x,
        "fs": float(fs),
        "duration_s": duration_s,
        "arrivals_abs_s": {
            "P": float(p_abs),
            "S": float(s_abs),
            "surface": float(surf_abs),
        },
        "travel_times": tt,
        "seismic_moment_nm": seismic_moment_nm(params.magnitude_mw),
        "peak_amplitude": peak,
        "rms_amplitude": rms,
        "snr_db": snr_db,
    }


def simulate(params: QuakeParams | None = None,
             model: MarsModel | None = None,
             config: DetectionConfig | None = None,
             fs: float = 20.0,
             duration_s: float | None = None) -> dict:
    """Synthesise a waveform and run the STA/LTA detector on it.

    Returns everything needed to display the event and the detector response.
    """
    params = params or QuakeParams()
    model = model or MarsModel()
    config = config or DetectionConfig()

    wf = synth_waveform(params, model, fs=fs, duration_s=duration_s)
    x, fs = wf["amplitude"], wf["fs"]

    # Preprocess (detrend, taper, optional bandpass) exactly as ``detect`` does,
    # then run the detector on the result. This makes the interactive view and
    # the CLI agree, and makes the bandpass control actually take effect.
    y = preprocess(x, fs, config)
    events, cf = detect_events(y, fs, config)
    wf["processed"] = y

    return {
        "params": asdict(params),
        "model": asdict(model),
        "config": asdict(config),
        "waveform": wf,
        "characteristic_function": cf,
        "events": events,
    }


def simulate_to_csv(path: str | Path,
                    params: QuakeParams | None = None,
                    model: MarsModel | None = None,
                    fs: float = 20.0,
                    duration_s: float | None = None) -> dict:
    """Write a synthetic waveform as CSV (time_s, amplitude).

    The CSV is compatible with ``marsquake detect`` and ``load_waveform``.
    Returns the waveform metadata dict.
    """
    params = params or QuakeParams()
    model = model or MarsModel()
    wf = synth_waveform(params, model, fs=fs, duration_s=duration_s)
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    pd.DataFrame({"time_s": wf["t"], "amplitude": wf["amplitude"]}).to_csv(
        path, index=False)
    return wf
