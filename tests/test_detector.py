import numpy as np
from marsquake.detector import DetectionConfig, classic_sta_lta, make_demo, load_waveform


def test_demo_waveform_loads(tmp_path):
    path = tmp_path / "demo.csv"
    make_demo(path)
    x, fs, source = load_waveform(path)
    assert len(x) > 100
    assert abs(fs - 20.0) < 1e-6
    assert source == "CSV"


def test_sta_lta_shape_and_finite():
    fs = 20.0
    x = np.random.default_rng(2).normal(size=int(fs * 30))
    cf = classic_sta_lta(x, fs, 1.0, 10.0)
    assert cf.shape == x.shape
    assert np.isfinite(cf).all()
