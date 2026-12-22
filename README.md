# MARSQUAKE
### A reproducible AI-assisted seismic event explorer for NASA's InSight mission

MARSQUAKE is a starter research project for analysing real seismic recordings from the NASA InSight lander. The first milestone is deliberately modest: load a seismic waveform, preprocess it, detect candidate transient events, and create plots that make every detection inspectable.

**Scientific question:** Can a reproducible, uncertainty-aware detection pipeline help prioritize weak candidate seismic events in noisy Martian seismic recordings?

This repository is a research starter, not a validated Marsquake catalogue and not a claim of discovering new marsquakes.

## What is included

- Python package and command-line interface.
- MiniSEED waveform reader through ObsPy.
- CSV waveform reader for small test datasets.
- Detrending, tapering and optional bandpass filtering.
- Short-term average / long-term average (STA/LTA) candidate detector.
- Event CSV, waveform diagnostic plot and run metadata.
- A synthetic demo waveform so the pipeline can be tested immediately.
- Data provenance template and research roadmap.

**No real NASA waveform is bundled in this ZIP.** The included demo is synthetic and labelled as such. Use the official archive workflow below for scientific work.

## Quick start (Windows PowerShell)

Python 3.10 or newer is recommended.

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
pip install -e .

# Generate a clearly synthetic test waveform
python -m marsquake make-demo --out data/demo/synthetic_waveform.csv

# Run detection on the demo
python -m marsquake detect data/demo/synthetic_waveform.csv --outdir outputs/demo
```

Expected output:
- `outputs/demo/events.csv`
- `outputs/demo/waveform.png`
- `outputs/demo/run_metadata.json`

## Interactive explorer (new)

Launch a dependency-free, highly interactive web UI to *simulate* marsquakes
from physical parameters and watch the STA/LTA detector respond in real time:

```powershell
python -m marsquake serve
```

This starts a local server (default http://127.0.0.1:8000) and opens your
browser. The page lets you:

- drag sliders for **moment magnitude**, **epicentral distance**, **focal
  depth**, **ambient noise**, **scattering coda** and **attenuation Q**, and see
  the synthetic seismogram, the STA/LTA characteristic function and the detected
  candidates update live;
- tune the detector (STA/LTA windows, trigger/de-trigger thresholds, optional
  bandpass) and watch which arrivals trigger;
- **switch perspectives** between a rotating **3D Mars globe**, an **interior
  cross-section** showing the P/S ray paths from source to station through
  crust/mantle/core, and a top-down **map** with epicentral-distance rings —
  and **zoom** any view (scroll wheel or the +/−/⟲ buttons);
- **play** an animation of P and S wavefronts expanding to the InSight station,
  with the predicted P / S / surface arrivals marked on the seismogram;
- read out predicted arrival times, S−P time, seismic moment, peak amplitude and
  SNR;
- download the exact synthetic waveform as CSV for use with `detect`.

The Python simulator is the single source of truth for the physics; the browser
only draws and animates what the server returns. No extra Python packages are
needed — the server uses only the standard library. The 3D globe uses
[Three.js](https://threejs.org/) (r128), vendored locally at
`src/marsquake/web/vendor/three.min.js`, so the explorer runs fully offline. If
WebGL is unavailable the page still works; only the globe is skipped.

## Simulate a marsquake (CLI)

Generate a synthetic marsquake waveform from physical parameters and write it as
a `detect`-compatible CSV:

```powershell
python -m marsquake simulate --mw 4.0 --distance 30 --depth 20 --out data/demo/simulated_marsquake.csv
python -m marsquake detect data/demo/simulated_marsquake.csv --outdir outputs/sim
```

Parameters: `--mw` (moment magnitude), `--distance` (epicentral distance in
degrees), `--depth` (focal depth in km), `--noise`, `--coda`, `--q` (attenuation
quality factor), `--seed`.

### What the simulator does, and does not, claim

The simulator is a deliberately **simplified, teaching-oriented forward model**,
not validated Mars synthetics. It uses:

- a crude layered travel-time approximation (average velocities along the
  surface arc), not full ray tracing through a radial Mars model;
- schematic P / S / surface wave packets with empirical envelopes;
- a simple geometric-spreading plus anelastic-attenuation (`exp(-πft/Q)`)
  amplitude law;
- a stochastic scattering coda added for visual realism.

Use it to understand how magnitude, distance, depth and noise shape a recording
and how STA/LTA responds — **not** as physical measurements or as training
labels for scientific claims.

## Use your own data

### Option A: MiniSEED

```powershell
python -m marsquake detect path\to\waveform.mseed --outdir outputs/insight_run
```

The reader uses ObsPy. For multi-trace files, the starter currently analyses the first trace. Inspect the stream and choose the desired component explicitly before interpreting results.

### Option B: CSV

CSV must contain:
- `time_s`: elapsed time in seconds from the beginning of the segment
- `amplitude`: waveform sample values

```csv
time_s,amplitude
0.0,0.002
0.1,-0.001
0.2,0.003
```

For real data, preserve the original units, component, sample rate, time standard, quality flags and conversion history in your provenance notes. The CSV adapter does not infer units.

## Where to get real InSight seismic data

Start with the NASA Planetary Data System (PDS) Geosciences Node and the InSight archive:

- PDS Geosciences Node: https://pds-geosciences.wustl.edu/missions/insight/
- NASA PDS: https://pds.nasa.gov/
- InSight mission: https://science.nasa.gov/mission/insight/
- InSight seismic data DOI / archive landing information: locate the relevant SEIS data set through the PDS archive catalogue and cite the exact data set version used.

InSight's SEIS instrument produced seismic observations on Mars. Archive products and formats vary by data set and processing level. Read the dataset's bundle documentation, instrument documentation, label files and calibration notes before analysis. Do not assume all files share the same sample rate, units, component naming or timing conventions.

### Recommended first real-data workflow

1. Open the PDS Geosciences Node InSight archive.
2. Find the SEIS seismic data collection and its bundle documentation.
3. Select one short, documented waveform segment and one component.
4. Download the waveform and its associated label/metadata files.
5. Check sample rate, units, component, time system, quality flags and calibration status.
6. Run the MiniSEED reader if the downloaded product is MiniSEED. If it is another PDS format, convert it using the format-specific documented workflow before analysis.
7. Record the exact product identifier, version, URL, access date and processing steps in `docs/DATA_PROVENANCE_TEMPLATE.md`.
8. Compare candidate detections against the published InSight event catalogue and known noise/transient classifications.

**Important:** PDS may provide data in formats other than MiniSEED. The starter does not claim to parse every InSight archive product. Use the official labels and documentation to identify the correct reader/conversion route for the specific product you download.

## CLI

```powershell
python -m marsquake detect INPUT --outdir outputs/run1
```

Optional parameters:

```powershell
python -m marsquake detect INPUT --outdir outputs/run1 --low 0.5 --high 5.0 --sta 1.0 --lta 10.0 --on 3.5 --off 1.0
```

Parameters:
- `--low`, `--high`: bandpass corner frequencies in Hz; omit both to skip filtering.
- `--sta`, `--lta`: STA/LTA windows in seconds.
- `--on`, `--off`: trigger and de-trigger thresholds.

The selected frequency band and thresholds are starting values only. Tune them based on the specific component, sampling rate, instrument response, noise conditions and scientific question.

Other commands:

```powershell
python -m marsquake make-demo --out data/demo/synthetic_waveform.csv   # synthetic test waveform
python -m marsquake simulate --mw 4.0 --distance 30                    # physics-based synthetic marsquake
python -m marsquake serve                                              # interactive web explorer
```

## How the baseline works

1. Load one waveform trace.
2. Remove mean and linear trend; apply a taper.
3. Optionally apply a Butterworth bandpass.
4. Calculate classic STA/LTA characteristic function.
5. Mark threshold crossings as candidate transient events.
6. Export event start/end times and peak characteristic-function values.
7. Plot the waveform and candidate windows.

STA/LTA is a conventional signal-processing baseline, **not machine learning**. It provides a transparent benchmark before adding ML. It can miss weak events, trigger on lander/instrument noise, and is sensitive to parameter choices. Candidate detections require scientific review.

## Research novelty: a realistic path

Do not claim novelty just because a CNN is applied to Mars data. A stronger question is:

> Does a noise-aware, calibrated event-ranking model improve the prioritization of candidate seismic transients over transparent STA/LTA and published event labels?

Potential contribution:
- Build a curated, provenance-tracked benchmark of InSight waveform windows.
- Include labelled marsquakes, known noise/transient classes and quiet background windows where labels are available.
- Compare STA/LTA, spectral features + classical ML, and a compact 1D CNN.
- Calibrate confidence and quantify false alarms per unit observation time.
- Test generalization across sols, components, frequency bands and noise regimes.
- Explain candidate detections using waveform, spectrogram and feature evidence.

Avoid random splitting of adjacent windows from the same event across train/test sets. Split by event, sol, or recording period to reduce leakage.

## Roadmap

**Milestone 1 — Reproduce a waveform:** obtain one real SEIS segment, document it, plot it and verify units/time.

**Milestone 2 — Baseline detector:** run STA/LTA on multiple segments; inspect false positives and compare with catalogue annotations.

**Milestone 3 — Dataset:** create fixed-length windows with labels and provenance; document class imbalance and uncertain labels.

**Milestone 4 — ML:** test spectrogram-based features, gradient boosting and a small 1D CNN. Keep STA/LTA as a baseline.

**Milestone 5 — Research evaluation:** report precision/recall where labels support it, false alarms per hour/sol, detection delay, calibration and cross-period generalization.

**Milestone 6 — Product:** build a researcher-facing interface for waveform browsing, candidate review, annotation and reproducible exports.

## Limitations

- InSight data are historical mission observations, not a live Mars monitoring feed.
- A transient is not automatically a marsquake.
- Instrument/lander noise and environmental effects can resemble seismic events.
- Instrument response correction and physical units must be handled according to the product documentation.
- Published event catalogues are not necessarily complete ground truth.
- The current code does not deconvolve instrument response or implement a validated Mars-specific detector.

## Project structure

```text
marsquake/
├── data/demo/                 # synthetic demo only
├── docs/
│   └── DATA_PROVENANCE_TEMPLATE.md
├── outputs/                   # generated locally, git-ignored
├── src/marsquake/
│   ├── __init__.py
│   ├── __main__.py
│   ├── cli.py
│   ├── detector.py
│   ├── simulate.py            # physics-based marsquake forward model
│   ├── server.py              # stdlib web server + /api/simulate
│   └── web/                   # interactive single-page UI
│       ├── index.html
│       ├── style.css
│       ├── app.js             # controls, 2D plots, animation loop
│       ├── globe.js           # 3D Mars globe + wavefronts (WebGL)
│       └── vendor/
│           └── three.min.js   # vendored Three.js r128 (offline)
├── tests/
│   ├── test_detector.py
│   └── test_simulate.py
├── .gitignore
├── LICENSE
├── pyproject.toml
├── requirements.txt
└── README.md
```

## Citation

Cite the exact PDS InSight SEIS data set, version, product identifier and associated publications used in your analysis. Follow the archive's acknowledgement requirements. Cite software libraries and any catalogue used for labels.
