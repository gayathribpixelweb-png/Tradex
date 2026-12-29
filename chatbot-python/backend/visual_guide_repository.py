from typing import Any

from backend.crypto_vector_store import get_connection


class VisualGuideVersionConflict(ValueError):
    """Raised when an existing guide/version is retried with different data."""


def _step_values(steps: list[dict[str, Any]]) -> list[tuple]:
    values = []
    for step_order, step in enumerate(steps, start=1):
        instruction = str(step["instruction"]).strip()
        if not instruction:
            raise ValueError("Guide instructions cannot be blank.")

        coordinates = (
            step.get("highlight_x"),
            step.get("highlight_y"),
            step.get("highlight_width"),
            step.get("highlight_height"),
        )
        if any(value is None for value in coordinates) and not all(
            value is None for value in coordinates
        ):
            raise ValueError("All highlight coordinates must be supplied together.")

        if all(value is not None for value in coordinates):
            x, y, width, height = (float(value) for value in coordinates)
            if (
                min(x, y, width, height) < 0
                or max(x, y, width, height) > 1
                or x + width > 1
                or y + height > 1
            ):
                raise ValueError("Highlight coordinates must be normalized to 0..1.")
            coordinates = (x, y, width, height)

        values.append((step_order, instruction, *coordinates))
    return values


def _insert_steps(cursor, version_id: int, step_values: list[tuple]) -> None:
    if not step_values:
        return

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
            for step_order, instruction, x, y, width, height in step_values
        ],
    )


def upsert_guide(guide_id: str, title: str, route: str) -> None:
    """Create or update guide metadata."""
    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO visual_guides (guide_id, title, route)
                VALUES (%s, %s, %s)
                ON CONFLICT (guide_id) DO UPDATE
                SET title = EXCLUDED.title,
                    route = EXCLUDED.route,
                    updated_at = NOW();
                """,
                (guide_id, title, route),
            )


def insert_visual_guide_steps(version_id: int, steps: list[dict[str, Any]]) -> None:
    """Insert ordered instructions and optional normalized highlight boxes."""
    step_values = _step_values(steps)
    with get_connection() as connection:
        with connection.cursor() as cursor:
            _insert_steps(cursor, version_id, step_values)


def save_visual_guide_version(
    *,
    guide_id: str,
    title: str,
    route: str,
    version: int,
    filename: str,
    mime_type: str,
    sha256: str,
    image_data: bytes,
    steps: list[dict[str, Any]],
) -> dict[str, Any]:
    """Atomically upsert guide metadata, a screenshot version, and its steps.

    Repeating the same guide/version payload is idempotent. Reusing a version
    number for different screenshot or instruction data is rejected.
    """
    step_values = _step_values(steps)

    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO visual_guides (guide_id, title, route)
                VALUES (%s, %s, %s)
                ON CONFLICT (guide_id) DO UPDATE
                SET title = EXCLUDED.title,
                    route = EXCLUDED.route,
                    updated_at = NOW();
                """,
                (guide_id, title, route),
            )
            cursor.execute(
                """
                SELECT guide_id
                FROM visual_guides
                WHERE guide_id = %s
                FOR UPDATE;
                """,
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
                existing_steps = [
                    (
                        row[0],
                        row[1],
                        *(
                            None if value is None else round(float(value), 8)
                            for value in row[2:]
                        ),
                    )
                    for row in cursor.fetchall()
                ]
                comparable_steps = [
                    (
                        step_order,
                        instruction,
                        *(
                            None if value is None else round(float(value), 8)
                            for value in (x, y, width, height)
                        ),
                    )
                    for step_order, instruction, x, y, width, height in step_values
                ]
                if (
                    existing[1] != filename
                    or existing[2] != mime_type
                    or existing[3] != sha256
                    or bytes(existing[4]) != image_data
                    or existing_steps != comparable_steps
                ):
                    raise VisualGuideVersionConflict(
                        "This guide version already exists with different content."
                    )
                return {"version_id": existing[0], "created": False}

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
                raise VisualGuideVersionConflict(
                    "A new guide version must be greater than the active version."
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
                (guide_id, version, filename, mime_type, sha256, image_data),
            )
            version_id = cursor.fetchone()[0]
            _insert_steps(cursor, version_id, step_values)

    return {"version_id": version_id, "created": True}


def get_guide_metadata(guide_id: str) -> dict[str, Any] | None:
    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT guide_id, title, route, created_at, updated_at
                FROM visual_guides
                WHERE guide_id = %s;
                """,
                (guide_id,),
            )
            row = cursor.fetchone()

    if row is None:
        return None
    return dict(zip(("guide_id", "title", "route", "created_at", "updated_at"), row))


def get_active_screenshot(guide_id: str) -> dict[str, Any] | None:
    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT id, version, filename, mime_type, sha256, image_data, created_at
                FROM visual_guide_versions
                WHERE guide_id = %s AND is_active;
                """,
                (guide_id,),
            )
            row = cursor.fetchone()

    if row is None:
        return None
    return dict(
        zip(
            (
                "version_id",
                "version",
                "filename",
                "mime_type",
                "sha256",
                "image_data",
                "created_at",
            ),
            row,
        )
    )


def get_guide_steps(
    guide_id: str,
    version: int | None = None,
) -> list[dict[str, Any]]:
    version_filter = "AND v.is_active" if version is None else "AND v.version = %s"
    parameters: tuple[Any, ...] = (guide_id,) if version is None else (guide_id, version)
    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT s.step_order, s.instruction, s.highlight_x, s.highlight_y,
                       s.highlight_width, s.highlight_height
                FROM visual_guide_steps AS s
                JOIN visual_guide_versions AS v ON v.id = s.version_id
                WHERE v.guide_id = %s {version_filter}
                ORDER BY s.step_order;
                """,
                parameters,
            )
            rows = cursor.fetchall()

    columns = (
        "step_order",
        "instruction",
        "highlight_x",
        "highlight_y",
        "highlight_width",
        "highlight_height",
    )
    return [dict(zip(columns, row)) for row in rows]


def get_visual_guide(guide_id: str) -> dict[str, Any] | None:
    """Retrieve metadata, active screenshot bytes, and active-version steps."""
    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT
                    g.guide_id,
                    g.title,
                    g.route,
                    g.created_at,
                    g.updated_at,
                    v.id,
                    v.version,
                    v.filename,
                    v.mime_type,
                    v.sha256,
                    v.image_data,
                    v.created_at,
                    COALESCE(
                        (
                            SELECT jsonb_agg(
                                jsonb_build_object(
                                    'step_order', s.step_order,
                                    'instruction', s.instruction,
                                    'highlight_x', s.highlight_x,
                                    'highlight_y', s.highlight_y,
                                    'highlight_width', s.highlight_width,
                                    'highlight_height', s.highlight_height
                                )
                                ORDER BY s.step_order
                            )
                            FROM visual_guide_steps AS s
                            WHERE s.version_id = v.id
                        ),
                        '[]'::jsonb
                    ) AS steps
                FROM visual_guides AS g
                LEFT JOIN visual_guide_versions AS v
                    ON v.guide_id = g.guide_id AND v.is_active
                WHERE g.guide_id = %s;
                """,
                (guide_id,),
            )
            row = cursor.fetchone()

    if row is None:
        return None

    screenshot = None
    if row[5] is not None:
        screenshot = dict(
            zip(
                (
                    "version_id",
                    "version",
                    "filename",
                    "mime_type",
                    "sha256",
                    "image_data",
                    "created_at",
                ),
                row[5:12],
            )
        )
    return {
        "guide_id": row[0],
        "title": row[1],
        "route": row[2],
        "created_at": row[3],
        "updated_at": row[4],
        "screenshot": screenshot,
        "steps": row[12] or [],
    }
