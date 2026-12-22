#!/usr/bin/env python3
"""Decide which release step is due from the upstream and registry state.

Prints the decision as JSON and appends key=value lines to GITHUB_OUTPUT
when that variable is set.

Outputs:
  action   update  - upstream gstatic versions changed since the recorded ones
           publish - the current package version is not on the registry yet
           none    - nothing to release
  bump     true when the package version is already published and must be
           bumped before publishing the regenerated assets
"""
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

REGISTRY = "https://registry.npmjs.org"


def published(name: str, version: str, registry: str) -> bool:
    url = (
        registry.rstrip("/")
        + "/"
        + urllib.parse.quote(name, safe="@")
        + "/"
        + urllib.parse.quote(version, safe="")
    )
    request = urllib.request.Request(url, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.status == 200
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return False
        raise


def decide(package_path: str, recorded_path: str, upstream_path: str, registry: str) -> dict:
    package = json.loads(Path(package_path).read_text())
    recorded = json.loads(Path(recorded_path).read_text())
    upstream = json.loads(Path(upstream_path).read_text())
    changed = recorded != upstream
    is_published = published(package["name"], package["version"], registry)
    if changed:
        action = "update"
    elif not is_published:
        action = "publish"
    else:
        action = "none"
    return {
        "action": action,
        "bump": str(changed and is_published).lower(),
    }


def main() -> None:
    if len(sys.argv) < 4 or sys.argv[1] in ("-h", "--help"):
        print(__doc__.strip())
        print(
            "Usage: release-state.py <package.json> <recorded-versions.json> "
            "<upstream-versions.json> [registry]"
        )
        raise SystemExit(0 if len(sys.argv) > 1 else 2)
    registry = sys.argv[4] if len(sys.argv) > 4 else REGISTRY
    outputs = decide(sys.argv[1], sys.argv[2], sys.argv[3], registry)
    github_output = os.environ.get("GITHUB_OUTPUT")
    if github_output:
        with open(github_output, "a", encoding="utf-8") as file:
            for key, value in outputs.items():
                file.write(f"{key}={value}\n")
    print(json.dumps(outputs))


if __name__ == "__main__":
    main()
