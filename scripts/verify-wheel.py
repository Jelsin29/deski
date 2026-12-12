"""Inspect and exercise the installed artifact, never a source-tree import."""

import asyncio
import sys
from pathlib import Path
from zipfile import ZipFile

import httpx

import app
from app.main import app as application

REQUIRED_MEMBERS = (
    "app/main.py",
    "app/api/v1/contracts.py",
    "app/api/v1/dependencies.py",
)


def require(condition: bool, message: str) -> None:
    if not condition:
        raise SystemExit(f"Wheel verification failed: {message}")


def check_installed_location(installed: Path, source: Path) -> None:
    require(not installed.is_relative_to(source), f"imports from source: {installed}")
    require("site-packages" in installed.parts, f"not in site-packages: {installed}")


def check_wheel_contents(wheel: Path, source: Path) -> None:
    with ZipFile(wheel) as archive:
        names = archive.namelist()
    for member in REQUIRED_MEMBERS:
        require(member in names, f"missing {member}")
    unexpected = [
        name
        for name in names
        if not (
            (name.startswith("app/") and name.endswith(".py"))
            or name.startswith("deski_backend-0.1.0.dist-info/")
        )
        or "__pycache__" in name
        or name.endswith((".pyc", ".env"))
    ]
    require(not unexpected, f"unexpected members {unexpected}")
    expected = {
        file.relative_to(source).as_posix() for file in (source / "app").rglob("*.py")
    }
    require(
        expected == {name for name in names if name.endswith(".py")},
        "Python modules differ from the source tree",
    )


async def check_installed_app() -> None:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=application), base_url="http://test"
    ) as client:
        response = await client.get("/api/v1/health")
        require(response.status_code == 200, f"health returned {response.status_code}")
        require(response.json() == {"status": "ok"}, f"health body {response.json()}")
        # ASGITransport does not run the app lifespan, so no profile database is
        # opened and Settings is unavailable: the installed app answers 503.
        response = await client.get("/api/v1/settings")
        require(
            response.status_code == 503, f"settings returned {response.status_code}"
        )
        require(
            response.json() == {"detail": "Settings service unavailable"},
            f"settings body {response.json()}",
        )


def main() -> None:
    wheel = Path(sys.argv[1])
    source = Path(sys.argv[2]).resolve()
    installed = Path(app.__file__).resolve()
    check_installed_location(installed, source)
    check_wheel_contents(wheel, source)
    asyncio.run(check_installed_app())
    print(f"Installed app: {installed}")
    print("Installed wheel health verified: 200; settings without lifespan: 503")


main()
