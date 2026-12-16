"""Resolve settings and local data saved before the Rayfolio rename."""

import os
from pathlib import Path


def rayfolio_env(name: str) -> str | None:
    return os.getenv(f"RAYFOLIO_{name}") or os.getenv(f"RESEARCHMIND_{name}")


def data_directory(root: Path, kind: str) -> Path:
    paths = [root / f".{name}_{kind}" for name in ("rayfolio", "researchmind", "paperagent")]
    return next((path for path in paths if path.exists()), paths[0])
