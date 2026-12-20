#!/usr/bin/env python3
"""Fetch the current Material Symbols fonts from Google Fonts.

Prints the upstream gstatic version per variant as JSON.
"""
import json
import re
import sys
import urllib.request
from pathlib import Path

VARIANTS = {
    "outlined": "Material+Symbols+Outlined",
    "rounded": "Material+Symbols+Rounded",
    "sharp": "Material+Symbols+Sharp",
}
AXES = "opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200"
# css2 serves woff2 only to a browser-like user agent.
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36"


def fetch(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(request) as response:
        return response.read()


def main(dst: Path) -> None:
    dst.mkdir(parents=True, exist_ok=True)
    versions = {}
    for variant, family in VARIANTS.items():
        css = fetch(f"https://fonts.googleapis.com/css2?family={family}:{AXES}").decode()
        url = re.search(r"https://fonts\.gstatic\.com/[^)]+", css).group(0)
        versions[variant] = re.search(r"/(v\d+)/", url).group(1)
        (dst / f"{variant}.woff2").write_bytes(fetch(url))
    print(json.dumps(versions))


if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] in ("-h", "--help"):
        print(__doc__.strip())
        print("Usage: fetch-upstream.py <output-dir>")
        raise SystemExit(0 if len(sys.argv) > 1 else 2)
    main(Path(sys.argv[1]))
