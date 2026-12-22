import numpy as np

from marsquake.detector import DetectionConfig, load_waveform
from marsquake.simulate import (
    MarsModel,
    QuakeParams,
    arc_length_km,
    seismic_moment_nm,
    travel_times,
    synth_waveform,
    simulate,
    simulate_to_csv,
)


def test_moment_increases_with_magnitude():
    assert seismic_moment_nm(4.0) > seismic_moment_nm(3.0)
    # One magnitude unit is ~31.6x in moment (10**1.5).
    ratio = seismic_moment_nm(4.0) / seismic_moment_nm(3.0)
    assert 30 < ratio < 33


def test_s_arrives_after_p_and_moveout_grows_with_distance():
    model = MarsModel()
    near = travel_times(QuakeParams(distance_deg=10), model)
    far = travel_times(QuakeParams(distance_deg=60), model)
    assert near["S_s"] > near["P_s"]
    assert far["S_minus_P_s"] > near["S_minus_P_s"]
    assert far["arc_length_km"] > near["arc_length_km"]


def test_arc_length_is_monotonic():
    assert arc_length_km(90) > arc_length_km(45) > 0


def test_synth_waveform_shape_and_finite():
    wf = synth_waveform(QuakeParams(), MarsModel(), fs=20.0)
    assert len(wf["t"]) == len(wf["amplitude"])
    assert np.all(np.isfinite(wf["amplitude"]))
    assert wf["arrivals_abs_s"]["S"] > wf["arrivals_abs_s"]["P"]
    assert wf["duration_s"] >= 60.0


def test_bigger_quake_has_larger_peak():
    small = synth_waveform(QuakeParams(magnitude_mw=2.5), MarsModel())
    big = synth_waveform(QuakeParams(magnitude_mw=5.0), MarsModel())
    assert big["peak_amplitude"] > small["peak_amplitude"]


def test_reproducible_with_seed():
    a = synth_waveform(QuakeParams(seed=42), MarsModel())
    b = synth_waveform(QuakeParams(seed=42), MarsModel())
    assert np.array_equal(a["amplitude"], b["amplitude"])


def test_simulate_runs_detector():
    result = simulate(QuakeParams(magnitude_mw=4.5, distance_deg=20, noise_level=0.02))
    # A clear event should produce at least one candidate trigger.
    assert len(result["events"]) >= 1
    assert result["characteristic_function"].shape == result["waveform"]["amplitude"].shape


def test_simulate_to_csv_roundtrips_through_loader(tmp_path):
    path = tmp_path / "sim.csv"
    simulate_to_csv(path, QuakeParams(), MarsModel())
    x, fs, source = load_waveform(path)
    assert abs(fs - 20.0) < 1e-6
    assert source == "CSV"
    assert len(x) > 100
