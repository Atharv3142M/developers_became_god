"""Create reproducible skills-only archives from the tracked plugin layout."""

import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / "plugins" / "developers-became-god"
VARIANTS = {
    "claude": [".claude-plugin/plugin.json"],
    "openai": ["plugin.json", ".codex-plugin/plugin.json"],
}


def package_plugins() -> None:
    manifest = json.loads((PLUGIN / "plugin.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    destination = ROOT / "dist"
    destination.mkdir(exist_ok=True)
    skills = sorted(
        file.relative_to(PLUGIN).as_posix()
        for file in (PLUGIN / "skills").rglob("*.md")
        if file.is_file() and not file.is_symlink()
    )
    if not any(path.endswith("/SKILL.md") for path in skills):
        raise ValueError("The package must contain a skill")

    for variant, manifests in VARIANTS.items():
        archive = destination / f"developers-became-god-{variant}-{version}.zip"
        with ZipFile(archive, "w") as bundle:
            for path in sorted(manifests + skills):
                source = PLUGIN / path
                if source.resolve() != source or not source.is_file():
                    raise ValueError(f"Expected a regular file in the plugin: {path}")
                info = ZipInfo(path)
                info.compress_type = ZIP_DEFLATED
                info.external_attr = 0o100644 << 16
                bundle.writestr(info, source.read_bytes())
        print(archive.relative_to(ROOT))


if __name__ == "__main__":
    package_plugins()
