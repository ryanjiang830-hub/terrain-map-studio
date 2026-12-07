"""Build a small real-data demo. Raw inputs and derived geodata stay local."""

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent
UPSTREAM = "https://raw.githubusercontent.com/zzhonglei/GeoCode-Release/main/"
DATA_PATH = "contributions/china-admin-boundaries/skill/data/"


def fetch(path, url, expected=None):
    if not path.exists():
        print(f"Downloading {path.name}", flush=True)
        with urlopen(Request(url, headers={"User-Agent": "TerrainMapStudio-demo/1.0"}), timeout=45) as response:
            raw = response.read()
    else:
        raw = path.read_bytes()
    if expected and hashlib.sha256(raw).hexdigest() != expected:
        raise ValueError(f"Unexpected source checksum for {path.name}. Check the upstream version and source manifest.")
    if not path.exists():
        path.write_bytes(raw)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--code", action="append", help="A six-digit region code. Default: 440300 (Shenzhen).")
    parser.add_argument("--source-dir", type=Path, default=ROOT / ".cache" / "geocode")
    parser.add_argument("--raster-cache", type=Path, default=ROOT / ".cache" / "raster")
    args = parser.parse_args()
    codes = args.code or ["440300"]
    if any(len(code) != 6 or not code.isascii() or not code.isdecimal() for code in codes):
        parser.error("Use six-digit administrative codes.")

    source = args.source_dir.resolve()
    manifest = json.loads((ROOT / "docs" / "source-snapshot.json").read_bytes())
    source.mkdir(parents=True, exist_ok=True)
    for name, info in manifest["files"].items():
        fetch(source / name, UPSTREAM + DATA_PATH + name, info["sha256"])
    fetch(source / "LICENSE.txt", UPSTREAM + "LICENSE")
    if not (source / "source.json").exists():
        (source / "source.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    build_dir = ROOT / "build"
    build_dir.mkdir(exist_ok=True)
    output = build_dir / ("demo-" + "-".join(sorted(set(codes))))
    shutil.copytree(ROOT / "studio", output, dirs_exist_ok=True)
    selection = [part for code in codes for part in ("--code", code)]
    commands = [
        ["prepare-national.py", "--source", str(source), "--workers", "1", *selection],
        ["bake-national.py", "--cache", str(args.raster_cache.resolve()), "--workers", "2"],
        ["apply-region-updates.py"],
    ]
    for command in commands:
        subprocess.run([sys.executable, "-X", "utf8", *command], cwd=output, check=True)
    relative = output.relative_to(ROOT).as_posix()
    print(f"Run: python -m http.server 8000 --bind 127.0.0.1 --directory {relative}")
    print(f"Open: http://127.0.0.1:8000/?city={codes[0]}")


if __name__ == "__main__":
    main()
