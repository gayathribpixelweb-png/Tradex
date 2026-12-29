#!/usr/bin/env python3
"""Upload the TradeX screenshot guides directly to PostgreSQL."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from getpass import getpass
from hashlib import sha256
from io import BytesIO
import json
import math
from pathlib import Path
import re
import sys
from typing import Any

from PIL import Image


SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
MANIFEST_PATH = SCRIPT_DIR / "visual_guides_manifest.json"
SCREENSHOT_DIR = PROJECT_ROOT / "assets" / "tradex-guides" / "screenshots"

DB_HOST = "127.0.0.1"
DB_PORT = 5433
DB_NAME = "crypto_chatbot"
DB_USER = "crypto_app"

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
    "register",
    "login",
}
GUIDE_ID_PATTERN = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
HIGHLIGHT_FIELDS = (
    "highlight_x",
    "highlight_y",
    "highlight_width",
    "highlight_height",
)


class PreflightError(ValueError):
    """Raised when guide metadata or image files are invalid."""


class VersionConflict(ValueError):
    """Raised when a guide version already exists with different content."""


@dataclass(frozen=True)
class PreparedGuide:
    metadata: dict[str, Any]
    image_path: Path
    image_data: bytes
    image_sha256: str
    steps: list[tuple[int, str, float | None, float | None, float | None, float | None]]


def _validated_steps(guide: dict[str, Any]) -> list[tuple]:
    instructions = guide.get("instructions")
    if not isinstance(instructions, list) or not instructions:
        raise PreflightError(
            f"Guide {guide.get('guide_id')!r} must have at least one instruction."
        )

    steps = []
    for step_order, step in enumerate(instructions, start=1):
        if not isinstance(step, dict):
            raise PreflightError(
                f"Guide {guide.get('guide_id')!r} has a non-object instruction."
            )
        instruction = step.get("instruction")
        if not isinstance(instruction, str) or not instruction.strip():
            raise PreflightError(
                f"Guide {guide.get('guide_id')!r} has an empty instruction."
            )

        raw_coordinates = [step.get(field) for field in HIGHLIGHT_FIELDS]
        supplied_coordinates = [field in step for field in HIGHLIGHT_FIELDS]
        if any(supplied_coordinates) and not all(supplied_coordinates):
            raise PreflightError(
                f"Guide {guide.get('guide_id')!r} must provide all four "
                "highlight coordinates together."
            )
        if not any(supplied_coordinates):
            coordinates = (None, None, None, None)
        else:
            if any(
                isinstance(value, bool) or not isinstance(value, (int, float))
                for value in raw_coordinates
            ):
                raise PreflightError(
                    f"Guide {guide.get('guide_id')!r} has invalid highlight coordinates."
                )
            coordinates = tuple(float(value) for value in raw_coordinates)
            x, y, width, height = coordinates
            if (
                not all(math.isfinite(value) for value in coordinates)
                or min(coordinates) < 0
                or max(coordinates) > 1
                or width == 0
                or height == 0
                or x + width > 1
                or y + height > 1
            ):
                raise PreflightError(
                    f"Guide {guide.get('guide_id')!r} has out-of-range "
                    "highlight coordinates."
                )

        steps.append((step_order, instruction.strip(), *coordinates))
    return steps


def load_and_validate_manifest(
    guide_ids: set[str] | None = None,
) -> list[PreparedGuide]:
    try:
        manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise PreflightError(f"Could not read manifest: {error}") from error

    if guide_ids is not None:
        if not guide_ids:
            raise PreflightError("At least one guide ID must be requested.")
        unexpected_requested_ids = sorted(guide_ids - EXPECTED_GUIDE_IDS)
        if unexpected_requested_ids:
            raise PreflightError(
                "Unknown requested guide IDs: "
                + ", ".join(unexpected_requested_ids)
            )

    guides = manifest.get("guides") if isinstance(manifest, dict) else None
    if not isinstance(guides, list) or len(guides) != len(EXPECTED_GUIDE_IDS):
        raise PreflightError(
            f"Manifest must contain exactly {len(EXPECTED_GUIDE_IDS)} guide entries."
        )

    errors: list[str] = []
    seen_ids: set[str] = set()
    seen_filenames: set[str] = set()
    prepared: list[PreparedGuide] = []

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
            len(guide_id) > 80
            or not GUIDE_ID_PATTERN.fullmatch(guide_id)
            or not isinstance(guide.get("title"), str)
            or not guide["title"].strip()
            or not isinstance(guide.get("route"), str)
            or not guide["route"].strip()
            or type(guide.get("version")) is not int
            or guide["version"] <= 0
        ):
            errors.append(f"Invalid guide metadata for guide: {guide_id}")
            continue
        if (
            Path(filename).name != filename
            or "\\" in filename
            or len(filename) > 255
            or not filename.lower().endswith(".png")
        ):
            errors.append(f"Invalid PNG filename in manifest: {filename}")
            continue

        try:
            steps = _validated_steps(guide)
        except PreflightError as error:
            errors.append(str(error))
            continue

        if guide_ids is not None and guide_id not in guide_ids:
            continue

        image_path = SCREENSHOT_DIR / filename
        try:
            image_data = image_path.read_bytes()
            with Image.open(BytesIO(image_data)) as image:
                if image.format != "PNG":
                    raise PreflightError(f"Screenshot is not a PNG: {image_path}")
                image.verify()
        except (
            OSError,
            ValueError,
            SyntaxError,
            Image.DecompressionBombError,
        ) as error:
            errors.append(f"Could not validate screenshot {image_path}: {error}")
            continue

        if not image_data:
            errors.append(f"Screenshot is empty: {image_path}")
            continue

        prepared.append(
            PreparedGuide(
                metadata=guide,
                image_path=image_path,
                image_data=image_data,
                image_sha256=sha256(image_data).hexdigest(),
                steps=steps,
            )
        )

    missing_ids = sorted(EXPECTED_GUIDE_IDS - seen_ids)
    unexpected_ids = sorted(seen_ids - EXPECTED_GUIDE_IDS)
    if missing_ids:
        errors.append(f"Manifest is missing guide IDs: {', '.join(missing_ids)}")
    if unexpected_ids:
        errors.append(f"Manifest has unexpected guide IDs: {', '.join(unexpected_ids)}")
    if errors:
        raise PreflightError("\n".join(errors))

    return prepared


def _insert_steps(
    cursor: psycopg.Cursor,
    version_id: int,
    steps: list[tuple],
) -> None:
    cursor.executemany(
        """
        INSERT INTO visual_guide_steps (
            version_id,
            step_order,
            instruction,
            highlight_x,
            highlight_y,
            highlight_width,
            highlight_height
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s);
        """,
        [
            (version_id, step_order, instruction, x, y, width, height)
            for step_order, instruction, x, y, width, height in steps
        ],
    )


def _canonical_steps(rows: list[tuple]) -> list[tuple]:
    return [
        (
            row[0],
            row[1],
            *(
                None if value is None else round(float(value), 8)
                for value in row[2:]
            ),
        )
        for row in rows
    ]


def _save_guide(cursor: psycopg.Cursor, guide: PreparedGuide) -> tuple[str, str, int, bool]:
    metadata = guide.metadata
    guide_id = metadata["guide_id"]
    version = metadata["version"]
    cursor.execute(
        """
        INSERT INTO visual_guides (guide_id, title, route)
        VALUES (%s, %s, %s)
        ON CONFLICT (guide_id) DO UPDATE
        SET title = EXCLUDED.title,
            route = EXCLUDED.route,
            updated_at = NOW()
        WHERE visual_guides.title IS DISTINCT FROM EXCLUDED.title
           OR visual_guides.route IS DISTINCT FROM EXCLUDED.route;
        """,
        (guide_id, metadata["title"], metadata["route"]),
    )
    cursor.execute(
        "SELECT guide_id FROM visual_guides WHERE guide_id = %s FOR UPDATE;",
        (guide_id,),
    )
    cursor.fetchone()

    cursor.execute(
        """
        SELECT id, filename, mime_type, sha256, image_data
        FROM visual_guide_versions
        WHERE guide_id = %s AND version = %s;
        """,
        (guide_id, version),
    )
    existing = cursor.fetchone()
    expected_steps = _canonical_steps(guide.steps)

    if existing:
        cursor.execute(
            """
            SELECT step_order, instruction, highlight_x, highlight_y,
                   highlight_width, highlight_height
            FROM visual_guide_steps
            WHERE version_id = %s
            ORDER BY step_order;
            """,
            (existing[0],),
        )
        existing_steps = _canonical_steps(cursor.fetchall())
        if (
            existing[1] != metadata["filename"]
            or existing[2] != "image/png"
            or existing[3] != guide.image_sha256
            or bytes(existing[4]) != guide.image_data
            or existing_steps != expected_steps
        ):
            raise VersionConflict(
                f"Guide {guide_id!r} version {version} already exists "
                "with different content."
            )
        return guide_id, metadata["filename"], len(bytes(existing[4])), False

    cursor.execute(
        """
        SELECT version
        FROM visual_guide_versions
        WHERE guide_id = %s AND is_active
        FOR UPDATE;
        """,
        (guide_id,),
    )
    active_version = cursor.fetchone()
    if active_version and version <= active_version[0]:
        raise VersionConflict(
            f"Guide {guide_id!r} version {version} must be greater than "
            f"the active version {active_version[0]}."
        )

    cursor.execute(
        """
        UPDATE visual_guide_versions
        SET is_active = FALSE
        WHERE guide_id = %s AND is_active;
        """,
        (guide_id,),
    )
    cursor.execute(
        """
        INSERT INTO visual_guide_versions (
            guide_id,
            version,
            filename,
            mime_type,
            sha256,
            image_data,
            is_active
        )
        VALUES (%s, %s, %s, %s, %s, %s, TRUE)
        RETURNING id;
        """,
        (
            guide_id,
            version,
            metadata["filename"],
            "image/png",
            guide.image_sha256,
            guide.image_data,
        ),
    )
    version_id = cursor.fetchone()[0]
    _insert_steps(cursor, version_id, guide.steps)
    return guide_id, metadata["filename"], len(guide.image_data), True


def upload_guides(
    guides: list[PreparedGuide],
    password: str,
) -> list[tuple[str, str, int, bool]]:
    import psycopg

    stored = []
    with psycopg.connect(
        host=DB_HOST,
        port=DB_PORT,
        dbname=DB_NAME,
        user=DB_USER,
        password=password,
        connect_timeout=10,
    ) as connection:
        with connection.cursor() as cursor:
            for guide in guides:
                stored.append(_save_guide(cursor, guide))
    return stored


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Store the TradeX visual guides directly in PostgreSQL."
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate selected manifest entries and PNG files without connecting.",
    )
    parser.add_argument(
        "--guide-ids",
        nargs="+",
        metavar="GUIDE_ID",
        help="Process only these guide IDs instead of all manifest entries.",
    )
    args = parser.parse_args()

    try:
        requested_guide_ids = (
            set(args.guide_ids) if args.guide_ids is not None else None
        )
        if (
            args.guide_ids is not None
            and len(requested_guide_ids) != len(args.guide_ids)
        ):
            raise PreflightError("Requested guide IDs must not contain duplicates.")
        guides = load_and_validate_manifest(requested_guide_ids)
    except PreflightError as error:
        print(f"PRECHECK FAILED:\n{error}", file=sys.stderr)
        return 2

    if args.dry_run:
        print(f"DRY RUN: validated {len(guides)} guides; no database changes made.")
        for guide in guides:
            metadata = guide.metadata
            print(
                f"VALID {metadata['guide_id']} v{metadata['version']}: "
                f"{guide.image_path.name}, {len(guide.image_data)} bytes"
            )
        return 0

    try:
        import psycopg
    except ImportError as error:
        print(f"UPLOAD FAILED: psycopg is unavailable: {error}", file=sys.stderr)
        return 1

    try:
        password = getpass(f"PostgreSQL password for {DB_USER}: ")
        stored = upload_guides(guides, password)
    except (VersionConflict, psycopg.Error, OSError, ValueError) as error:
        print(f"UPLOAD FAILED: {error}", file=sys.stderr)
        return 1

    for guide_id, filename, image_size, created in stored:
        status = "inserted" if created else "already present"
        print(
            f"{guide_id}: {filename} - {image_size} bytes stored ({status})"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
