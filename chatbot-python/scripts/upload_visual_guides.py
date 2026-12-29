#!/usr/bin/env python3
"""Upload the initial TradeX screenshot guide set to the chatbot API."""

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any

import httpx
from dotenv import dotenv_values


SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
MANIFEST_PATH = SCRIPT_DIR / "visual_guides_manifest.json"
SCREENSHOT_DIR = Path(
    "/home/pixel-php/Desktop/Tradex-nextjs/frontend-next/public/guides/screenshots"
)
ENV_FILE = PROJECT_ROOT / ".env"
API_URL = "http://127.0.0.1:8000/guides/ingest"
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_RETRIES = 3
RETRYABLE_STATUS_CODES = {408, 425, 429, 500, 502, 503, 504}
EXPECTED_GUIDE_IDS = {
    "dashboard",
    "markets",
    "spot-trading",
    "wallet",
    "deposit",
    "withdrawal",
    "kyc",
    "orders",
    "profile",
}


class PreflightError(Exception):
    """Raised when the manifest or any screenshot fails pre-upload checks."""


def load_and_validate_manifest() -> list[tuple[dict[str, Any], Path, int]]:
    try:
        manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise PreflightError(f"Could not read manifest: {error}") from error

    guides = manifest.get("guides") if isinstance(manifest, dict) else None
    if not isinstance(guides, list) or len(guides) != len(EXPECTED_GUIDE_IDS):
        raise PreflightError("Manifest must contain exactly nine guide entries.")

    errors: list[str] = []
    seen_ids: set[str] = set()
    seen_filenames: set[str] = set()
    prepared: list[tuple[dict[str, Any], Path, int]] = []

    for guide in guides:
        if not isinstance(guide, dict):
            errors.append("Manifest contains a non-object guide entry.")
            continue

        guide_id = guide.get("guide_id")
        filename = guide.get("filename")
        if not isinstance(guide_id, str) or not isinstance(filename, str):
            errors.append("Each guide needs string guide_id and filename values.")
            continue
        if guide_id in seen_ids:
            errors.append(f"Duplicate guide_id in manifest: {guide_id}")
        if filename in seen_filenames:
            errors.append(f"Duplicate screenshot filename in manifest: {filename}")
        seen_ids.add(guide_id)
        seen_filenames.add(filename)

        if (
            Path(filename).name != filename
            or "\\" in filename
            or not filename.lower().endswith(".png")
        ):
            errors.append(f"Invalid PNG filename in manifest: {filename}")
            continue
        if (
            not isinstance(guide.get("title"), str)
            or not guide["title"].strip()
            or not isinstance(guide.get("route"), str)
            or not guide["route"].startswith("/")
            or type(guide.get("version")) is not int
            or guide["version"] != 1
            or not isinstance(guide.get("instructions"), list)
            or not guide["instructions"]
        ):
            errors.append(f"Invalid metadata or instructions for guide: {guide_id}")
            continue
        if any(
            not isinstance(step, dict)
            or not isinstance(step.get("instruction"), str)
            or not step["instruction"].strip()
            for step in guide["instructions"]
        ):
            errors.append(f"Invalid instruction entry for guide: {guide_id}")
            continue

        image_path = SCREENSHOT_DIR / filename
        if not image_path.is_file():
            errors.append(f"Missing screenshot: {image_path}")
            continue

        image_size = image_path.stat().st_size
        if image_size <= 0:
            errors.append(f"Screenshot is empty: {image_path}")
            continue
        if image_size > MAX_IMAGE_BYTES:
            errors.append(
                f"Screenshot exceeds the API's 10 MiB limit: {image_path}"
            )
            continue

        prepared.append((guide, image_path, image_size))

    if seen_ids != EXPECTED_GUIDE_IDS:
        missing_ids = sorted(EXPECTED_GUIDE_IDS - seen_ids)
        unexpected_ids = sorted(seen_ids - EXPECTED_GUIDE_IDS)
        if missing_ids:
            errors.append(f"Manifest is missing guide IDs: {', '.join(missing_ids)}")
        if unexpected_ids:
            errors.append(
                f"Manifest has unexpected guide IDs: {', '.join(unexpected_ids)}"
            )

    if errors:
        raise PreflightError("\n".join(errors))
    return prepared


def load_ingest_key() -> str:
    if not ENV_FILE.is_file():
        raise PreflightError(f"Backend environment file not found: {ENV_FILE}")

    try:
        configured = dotenv_values(ENV_FILE).get("GUIDE_INGEST_API_KEY")
    except (OSError, ValueError) as error:
        raise PreflightError("Could not read GUIDE_INGEST_API_KEY from .env.") from error

    if not isinstance(configured, str) or not configured.strip():
        raise PreflightError(
            "GUIDE_INGEST_API_KEY is missing or empty in the backend .env file."
        )
    return configured


def retry_delay(response: httpx.Response | None, attempt: int) -> float:
    if response is not None:
        retry_after = response.headers.get("Retry-After")
        if retry_after:
            try:
                return min(max(float(retry_after), 0.0), 60.0)
            except ValueError:
                pass
    return float(min(2**attempt, 8))


def upload_guide(
    client: httpx.Client,
    guide: dict[str, Any],
    image_path: Path,
    api_key: str,
) -> bool:
    form_data = {
        "guide_id": guide["guide_id"],
        "title": guide["title"],
        "route": guide["route"],
        "version": str(guide["version"]),
        "instructions": json.dumps(
            guide["instructions"],
            ensure_ascii=False,
            separators=(",", ":"),
        ),
    }
    headers = {"X-Guide-Ingest-Key": api_key}

    for attempt in range(MAX_RETRIES + 1):
        try:
            with image_path.open("rb") as image_file:
                response = client.post(
                    API_URL,
                    headers=headers,
                    data=form_data,
                    files={
                        "image": (
                            image_path.name,
                            image_file,
                            "image/png",
                        )
                    },
                )
        except httpx.RequestError as error:
            if attempt < MAX_RETRIES:
                time.sleep(retry_delay(None, attempt))
                continue
            print(
                f"FAILURE {guide['guide_id']}: network error "
                f"({type(error).__name__})",
                file=sys.stderr,
            )
            return False
        except OSError as error:
            print(
                f"FAILURE {guide['guide_id']}: could not read screenshot "
                f"({error})",
                file=sys.stderr,
            )
            return False

        if response.is_success:
            status = response.status_code
            print(f"SUCCESS {guide['guide_id']} v{guide['version']} (HTTP {status})")
            return True

        if response.status_code in RETRYABLE_STATUS_CODES and attempt < MAX_RETRIES:
            time.sleep(retry_delay(response, attempt))
            continue

        try:
            detail = response.json().get("detail")
        except (ValueError, AttributeError):
            detail = None
        suffix = f": {detail}" if isinstance(detail, str) and detail else ""
        print(
            f"FAILURE {guide['guide_id']}: HTTP {response.status_code}{suffix}",
            file=sys.stderr,
        )
        return False

    return False


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Upload the nine initial TradeX visual guides."
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate all screenshots and print the upload plan without networking.",
    )
    args = parser.parse_args()

    try:
        prepared = load_and_validate_manifest()
    except PreflightError as error:
        print(f"PRECHECK FAILED:\n{error}", file=sys.stderr)
        return 2

    if args.dry_run:
        print(f"DRY RUN: validated {len(prepared)} screenshots for {API_URL}")
        for guide, image_path, image_size in prepared:
            print(
                f"WOULD UPLOAD {guide['guide_id']} v{guide['version']}: "
                f"{guide['title']} ({guide['route']}) - "
                f"{image_path.name}, {image_size} bytes"
            )
            for step in guide["instructions"]:
                print(f"  - {step['instruction']}")
        return 0

    try:
        api_key = load_ingest_key()
    except PreflightError as error:
        print(f"PRECHECK FAILED: {error}", file=sys.stderr)
        return 2

    success_count = 0
    with httpx.Client(timeout=httpx.Timeout(30.0)) as client:
        for guide, image_path, _image_size in prepared:
            if upload_guide(client, guide, image_path, api_key):
                success_count += 1

    failure_count = len(prepared) - success_count
    print(f"Upload summary: {success_count} succeeded, {failure_count} failed.")
    return 0 if failure_count == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
