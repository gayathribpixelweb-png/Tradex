CREATE TABLE IF NOT EXISTS visual_guides (
    guide_id VARCHAR(80) PRIMARY KEY
        CHECK (guide_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    title TEXT NOT NULL CHECK (length(btrim(title)) > 0),
    route TEXT NOT NULL CHECK (length(btrim(route)) > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_visual_guides_route
    ON visual_guides(route);

CREATE TABLE IF NOT EXISTS visual_guide_versions (
    id BIGSERIAL PRIMARY KEY,
    guide_id VARCHAR(80) NOT NULL
        REFERENCES visual_guides(guide_id) ON DELETE CASCADE,
    version INTEGER NOT NULL CHECK (version > 0),
    filename VARCHAR(255) NOT NULL CHECK (length(btrim(filename)) > 0),
    mime_type VARCHAR(100) NOT NULL CHECK (mime_type = 'image/png'),
    sha256 VARCHAR(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    image_data BYTEA NOT NULL CHECK (octet_length(image_data) > 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (guide_id, version)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_visual_guide_versions_one_active
    ON visual_guide_versions(guide_id)
    WHERE is_active;

CREATE TABLE IF NOT EXISTS visual_guide_steps (
    id BIGSERIAL PRIMARY KEY,
    version_id BIGINT NOT NULL
        REFERENCES visual_guide_versions(id) ON DELETE CASCADE,
    step_order INTEGER NOT NULL CHECK (step_order > 0),
    instruction TEXT NOT NULL CHECK (length(btrim(instruction)) > 0),
    highlight_x NUMERIC(10, 8),
    highlight_y NUMERIC(10, 8),
    highlight_width NUMERIC(10, 8),
    highlight_height NUMERIC(10, 8),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (version_id, step_order),
    CHECK (
        (
            highlight_x IS NULL
            AND highlight_y IS NULL
            AND highlight_width IS NULL
            AND highlight_height IS NULL
        )
        OR
        (
            highlight_x IS NOT NULL
            AND highlight_y IS NOT NULL
            AND highlight_width IS NOT NULL
            AND highlight_height IS NOT NULL
            AND highlight_x BETWEEN 0 AND 1
            AND highlight_y BETWEEN 0 AND 1
            AND highlight_width > 0
            AND highlight_width <= 1
            AND highlight_height > 0
            AND highlight_height <= 1
            AND highlight_x + highlight_width <= 1
            AND highlight_y + highlight_height <= 1
        )
    )
);

CREATE INDEX IF NOT EXISTS idx_visual_guide_steps_version_order
    ON visual_guide_steps(version_id, step_order);
