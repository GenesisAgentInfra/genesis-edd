"""Build an allowlisted Railway/Docker context from the monorepo. Destination must be new."""
from pathlib import Path
import shutil
import sys

here = Path(__file__).resolve().parent
assets = here.parents[1] / "skills/write-eval/assets"


def stage(dest):
    dest.mkdir(parents=True, exist_ok=False)
    for name in ("Dockerfile", "requirements.lock"):
        shutil.copy2(here / name, dest / name)
    (dest / "twins").mkdir()
    for path in sorted((here / "twins").iterdir()):
        if path.suffix in (".py", ".sql"):
            shutil.copy2(path, dest / "twins" / path.name)
    (dest / "assets/standins").mkdir(parents=True)
    shutil.copy2(assets / "standin.py", dest / "assets")
    shutil.copy2(assets / "hosted.json", dest / "assets")
    (dest / "assets/protocols").mkdir()
    for path in sorted((assets / "protocols").glob("*.py")):
        shutil.copy2(path, dest / "assets/protocols")
    from twins.catalog import provider_names
    for name in provider_names(assets):
        shutil.copy2(assets / "standins" / (name + ".json"), dest / "assets/standins")


if __name__ == "__main__":
    stage(Path(sys.argv[1]))
