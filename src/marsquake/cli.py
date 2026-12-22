from __future__ import annotations
import argparse
from .detector import DetectionConfig, analyze_file, make_demo


def main():
    parser = argparse.ArgumentParser(prog="marsquake", description="InSight waveform candidate-event explorer")
    sub = parser.add_subparsers(dest="command", required=True)

    detect = sub.add_parser("detect", help="Run preprocessing and STA/LTA candidate detection")
    detect.add_argument("input", help="CSV (time_s, amplitude) or MiniSEED waveform")
    detect.add_argument("--outdir", default="outputs/run")
    detect.add_argument("--low", type=float, default=None, help="Bandpass low corner in Hz")
    detect.add_argument("--high", type=float, default=None, help="Bandpass high corner in Hz")
    detect.add_argument("--sta", type=float, default=1.0, help="STA window in seconds")
    detect.add_argument("--lta", type=float, default=10.0, help="LTA window in seconds")
    detect.add_argument("--on", type=float, default=3.5, help="Trigger threshold")
    detect.add_argument("--off", type=float, default=1.0, help="De-trigger threshold")

    demo = sub.add_parser("make-demo", help="Generate a synthetic test waveform (not Mars data)")
    demo.add_argument("--out", default="data/demo/synthetic_waveform.csv")

    sim = sub.add_parser("simulate", help="Synthesise a marsquake waveform from physical parameters")
    sim.add_argument("--out", default="data/demo/simulated_marsquake.csv", help="Output CSV path")
    sim.add_argument("--mw", type=float, default=3.0, help="Moment magnitude")
    sim.add_argument("--distance", type=float, default=25.0, help="Epicentral distance (deg)")
    sim.add_argument("--depth", type=float, default=20.0, help="Focal depth (km)")
    sim.add_argument("--noise", type=float, default=0.04, help="Ambient noise level")
    sim.add_argument("--coda", type=float, default=0.6, help="Scattering-coda strength")
    sim.add_argument("--q", type=float, default=600.0, help="Attenuation quality factor")
    sim.add_argument("--seed", type=int, default=7, help="RNG seed")

    serve = sub.add_parser("serve", help="Launch the interactive web explorer")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8000)
    serve.add_argument("--no-browser", action="store_true", help="Do not open a browser window")

    args = parser.parse_args()
    if args.command == "make-demo":
        make_demo(args.out)
        print(f"Synthetic demo written to: {args.out}")
        return

    if args.command == "simulate":
        from .simulate import MarsModel, QuakeParams, simulate_to_csv
        params = QuakeParams(
            magnitude_mw=args.mw, distance_deg=args.distance, depth_km=args.depth,
            noise_level=args.noise, coda_strength=args.coda, seed=args.seed,
        )
        model = MarsModel(quality_factor_q=args.q)
        wf = simulate_to_csv(args.out, params=params, model=model)
        tt = wf["travel_times"]
        print(f"Synthetic marsquake written to: {args.out}")
        print(f"  Mw {args.mw} at {args.distance} deg, depth {args.depth} km")
        print(f"  P arrival ~ {wf['arrivals_abs_s']['P']:.1f} s, "
              f"S arrival ~ {wf['arrivals_abs_s']['S']:.1f} s, "
              f"S-P ~ {tt['S_minus_P_s']:.1f} s")
        print("Reminder: simplified teaching model, not validated Mars synthetics.")
        return

    if args.command == "serve":
        from .server import serve as run_server
        run_server(host=args.host, port=args.port, open_browser=not args.no_browser)
        return

    config = DetectionConfig(
        sta_seconds=args.sta, lta_seconds=args.lta,
        on_threshold=args.on, off_threshold=args.off,
        low_hz=args.low, high_hz=args.high,
    )
    events = analyze_file(args.input, args.outdir, config)
    print(f"Candidate events: {len(events)}")
    print(f"Outputs written to: {args.outdir}")
    print("Reminder: candidate triggers are not confirmed marsquakes.")


if __name__ == "__main__":
    main()
