import json
import re
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

TARGET_LUFS = -17.8
CEILING_DBTP = -1.0
TOLERANCE = 0.3

directory = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent / "assets" / "sounds"


def measure(path: Path) -> tuple[float, float]:
    result = subprocess.run(
        ["ffmpeg", "-nostats", "-i", str(path), "-af", "apad=whole_dur=0.5,ebur128=peak=true", "-f", "null", "-"],
        capture_output=True,
        text=True,
        check=True,
    ).stderr
    momentary = [float(value) for value in re.findall(r"M:\s*(-?\d+(?:\.\d+)?)", result)]
    peaks = re.findall(r"Peak:\s*(-?\d+(?:\.\d+)?|-inf)\s*dBFS", result)
    return max(momentary), float(peaks[-1])


def stream(path: Path) -> dict:
    output = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=sample_rate,channels", "-of", "json", str(path)],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    return json.loads(output)["streams"][0]


def render(source: Path, destination: Path, gain: float, limit: bool) -> None:
    info = stream(source)
    filters = [f"volume={gain:.2f}dB"]
    if limit:
        filters.append("alimiter=limit=0.8:attack=1:release=40:level=disabled")
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y", "-i", str(source), "-af", ",".join(filters),
            "-ar", str(info["sample_rate"]), "-ac", str(info["channels"]), "-c:a", "pcm_s16le", str(destination),
        ],
        check=True,
    )


report = []
paths = sorted(directory.glob("*.wav"))
if not paths:
    raise SystemExit(f"No WAV files in {directory}")
if any(path.name.endswith(".source.wav") for path in paths):
    raise SystemExit("Previous normalization backup present. Preserve it and recover the original first.")

with TemporaryDirectory(dir=directory) as staging:
    for path in paths:
        before, peak = measure(path)
        candidate = Path(staging) / path.name
        gain = TARGET_LUFS - before
        limit = False
        for _ in range(4):
            render(path, candidate, gain, limit)
            after, peak_after = measure(candidate)
            if peak_after > CEILING_DBTP and not limit:
                limit = True
                continue
            if abs(after - TARGET_LUFS) <= TOLERANCE:
                break
            gain += TARGET_LUFS - after
        if peak_after > CEILING_DBTP:
            limit = False
            gain = min(gain, CEILING_DBTP - 0.1 - peak)
            render(path, candidate, gain, limit)
            after, peak_after = measure(candidate)
        if not (abs(after - TARGET_LUFS) <= TOLERANCE and peak_after <= CEILING_DBTP):
            raise SystemExit(f"{path.name} outside target: {after} LUFS, {peak_after} dBTP")
        candidate.chmod(path.stat().st_mode & 0o777)
        report.append({"file": path.name, "before": before, "after": after, "truePeak": peak_after, "limited": limit})

    for path in paths:
        (Path(staging) / path.name).replace(path)

print(json.dumps(report, indent=1))
