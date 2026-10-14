-- Wirtschaftsportal: PostgreSQL schema (PostgreSQL 15+)
-- Public browsing; registration required for persistent formulas and dashboards.
-- Password hashing and access control are performed by the application backend.
BEGIN;

-- gen_random_uuid() is available without an extension in PostgreSQL 15+.

-- ---------------------------------------------------------------------------
-- 1. Accounts and authentication
-- ---------------------------------------------------------------------------
CREATE TABLE app_user (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    username          varchar(40) NOT NULL,
    email             varchar(320) NOT NULL,
    password_hash     text NOT NULL,
    display_name      varchar(120),
    role              text NOT NULL DEFAULT 'user'
                      CHECK (role IN ('user', 'admin')),
    account_status    text NOT NULL DEFAULT 'active'
                      CHECK (account_status IN ('active', 'disabled')),
    email_verified_at timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT app_user_username_format_chk
      CHECK (username ~ '^[A-Za-z0-9_-]{3,40}$'),
    CONSTRAINT app_user_password_hash_chk
      CHECK (length(password_hash) >= 20),
    CONSTRAINT app_user_email_format_chk
      CHECK (position('@' IN email) > 1)
);

CREATE UNIQUE INDEX app_user_username_ci_uq ON app_user (lower(username));
CREATE UNIQUE INDEX app_user_email_ci_uq    ON app_user (lower(email));

-- Store only SHA-256 digests of random, high-entropy session tokens.
CREATE TABLE auth_session (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
    token_hash   char(64) NOT NULL UNIQUE,
    created_at   timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz NOT NULL,
    last_used_at timestamptz,
    revoked_at   timestamptz,
    CHECK (expires_at > created_at)
);
CREATE INDEX auth_session_user_idx ON auth_session(user_id);
CREATE INDEX auth_session_expiry_idx ON auth_session(expires_at);

CREATE TABLE auth_one_time_token (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
    purpose     text NOT NULL CHECK (purpose IN ('verify_email', 'reset_password')),
    token_hash  char(64) NOT NULL UNIQUE,
    created_at  timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz NOT NULL,
    consumed_at timestamptz,
    CHECK (expires_at > created_at)
);
CREATE INDEX auth_one_time_token_user_idx
    ON auth_one_time_token(user_id, purpose);

-- ---------------------------------------------------------------------------
-- 2. Catalog: data providers, datasets, indicators, regions
-- ---------------------------------------------------------------------------
CREATE TABLE data_source (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name         text NOT NULL UNIQUE,
    homepage_url text,
    license_name text,
    license_url  text,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE dataset (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    data_source_id   uuid NOT NULL REFERENCES data_source(id),
    external_code    text NOT NULL,
    title            text NOT NULL,
    description      text,
    source_url       text,
    methodology_url  text,
    last_imported_at timestamptz,
    UNIQUE (data_source_id, external_code)
);

CREATE TABLE indicator (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code           text NOT NULL UNIQUE,
    name           text NOT NULL,
    category       text NOT NULL,
    definition     text NOT NULL,
    canonical_unit text NOT NULL,
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX indicator_category_idx ON indicator(category);

CREATE TABLE region (
    id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code      text NOT NULL UNIQUE,
    name      text NOT NULL,
    kind      text NOT NULL CHECK (kind IN ('country', 'subnational', 'aggregate')),
    parent_id uuid REFERENCES region(id),
    CHECK (parent_id IS DISTINCT FROM id)
);
CREATE INDEX region_parent_idx ON region(parent_id);

-- Memberships can change over time (for example, EU / euro area membership).
-- Periods are [valid_from, valid_to); a NULL valid_to means still a member.
CREATE TABLE region_membership (
    aggregate_region_id uuid NOT NULL REFERENCES region(id) ON DELETE CASCADE,
    member_region_id    uuid NOT NULL REFERENCES region(id) ON DELETE CASCADE,
    valid_from          date NOT NULL,
    valid_to            date,
    PRIMARY KEY (aggregate_region_id, member_region_id, valid_from),
    CHECK (aggregate_region_id <> member_region_id),
    CHECK (valid_to IS NULL OR valid_to > valid_from)
);
CREATE INDEX region_membership_member_idx ON region_membership(member_region_id);

-- ---------------------------------------------------------------------------
-- 3. Official time series and versioned observations
-- ---------------------------------------------------------------------------
CREATE TABLE series (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    indicator_id        uuid NOT NULL REFERENCES indicator(id),
    region_id           uuid NOT NULL REFERENCES region(id),
    dataset_id          uuid NOT NULL REFERENCES dataset(id),
    external_series_code text,
    frequency           text NOT NULL CHECK (frequency IN ('D', 'W', 'M', 'Q', 'Y')),
    unit                text NOT NULL,
    seasonal_adjustment text NOT NULL DEFAULT 'unadjusted'
                        CHECK (seasonal_adjustment IN
                          ('unadjusted', 'seasonally_adjusted', 'calendar_adjusted')),
    methodology_variant text NOT NULL DEFAULT 'standard',
    first_available     date,
    last_available      date,
    created_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (indicator_id, region_id, dataset_id, frequency,
            unit, seasonal_adjustment, methodology_variant)
);
CREATE INDEX series_region_indicator_idx ON series(region_id, indicator_id);
CREATE INDEX series_dataset_idx          ON series(dataset_id);

-- period_end is exclusive. Revisions are immutable: import a new revision
-- instead of overwriting a previously published observation.
CREATE TABLE observation (
    id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    series_id           uuid NOT NULL REFERENCES series(id) ON DELETE CASCADE,
    period_start        date NOT NULL,
    period_end          date NOT NULL,
    revision_no         integer NOT NULL DEFAULT 1 CHECK (revision_no >= 1),
    value               numeric(30,10) NOT NULL,
    data_status         text NOT NULL DEFAULT 'final'
                        CHECK (data_status IN ('final', 'provisional', 'estimated')),
    source_published_at timestamptz,
    imported_at         timestamptz NOT NULL DEFAULT now(),
    CHECK (period_end > period_start),
    UNIQUE (series_id, period_start, period_end, revision_no)
);
CREATE INDEX observation_series_period_idx
    ON observation(series_id, period_start DESC, revision_no DESC);

-- ---------------------------------------------------------------------------
-- 4. User-defined calculations; versions keep saved views reproducible
-- ---------------------------------------------------------------------------
CREATE TABLE formula (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
    name          text NOT NULL,
    description   text,
    visibility    text NOT NULL DEFAULT 'private'
                  CHECK (visibility IN ('private', 'public')),
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX formula_owner_idx ON formula(owner_user_id);

-- expression is a validated JSON AST, NEVER a SQL string evaluated directly.
-- Example: {"op":"divide","args":[{"var":"debt"},{"var":"population"}]}
CREATE TABLE formula_version (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    formula_id  uuid NOT NULL REFERENCES formula(id) ON DELETE CASCADE,
    version_no  integer NOT NULL CHECK (version_no >= 1),
    expression  jsonb NOT NULL CHECK (jsonb_typeof(expression) = 'object'),
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (formula_id, version_no)
);

CREATE TABLE formula_input (
    formula_version_id uuid NOT NULL REFERENCES formula_version(id) ON DELETE CASCADE,
    variable_name      text NOT NULL,
    series_id          uuid NOT NULL REFERENCES series(id),
    PRIMARY KEY (formula_version_id, variable_name),
    CHECK (variable_name ~ '^[A-Za-z][A-Za-z0-9_]*$')
);
CREATE INDEX formula_input_series_idx ON formula_input(series_id);

-- ---------------------------------------------------------------------------
-- 5. Personal dashboards, charts, attached time series, sharing
-- ---------------------------------------------------------------------------
CREATE TABLE dashboard (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
    title         text NOT NULL,
    description   text,
    visibility    text NOT NULL DEFAULT 'private'
                  CHECK (visibility IN ('private', 'public')),
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dashboard_owner_idx ON dashboard(owner_user_id);
CREATE INDEX dashboard_public_idx ON dashboard(updated_at DESC)
    WHERE visibility = 'public';

CREATE TABLE dashboard_chart (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    dashboard_id  uuid NOT NULL REFERENCES dashboard(id) ON DELETE CASCADE,
    title         text,
    chart_type    text NOT NULL CHECK (chart_type IN ('line', 'bar', 'scatter', 'table')),
    layout_x      integer NOT NULL DEFAULT 0 CHECK (layout_x >= 0),
    layout_y      integer NOT NULL DEFAULT 0 CHECK (layout_y >= 0),
    layout_w      integer NOT NULL DEFAULT 6 CHECK (layout_w >= 1),
    layout_h      integer NOT NULL DEFAULT 4 CHECK (layout_h >= 1),
    settings      jsonb NOT NULL DEFAULT '{}'::jsonb
                  CHECK (jsonb_typeof(settings) = 'object')
);
CREATE INDEX dashboard_chart_dashboard_idx ON dashboard_chart(dashboard_id);

-- A chart's input can be an official series OR a pinned formula version.
CREATE TABLE dashboard_chart_input (
    chart_id           uuid NOT NULL REFERENCES dashboard_chart(id) ON DELETE CASCADE,
    ordinal            integer NOT NULL CHECK (ordinal >= 0),
    series_id          uuid REFERENCES series(id),
    formula_version_id uuid REFERENCES formula_version(id),
    y_axis             text NOT NULL DEFAULT 'left'
                       CHECK (y_axis IN ('left', 'right')),
    settings           jsonb NOT NULL DEFAULT '{}'::jsonb
                       CHECK (jsonb_typeof(settings) = 'object'),
    PRIMARY KEY (chart_id, ordinal),
    CHECK (num_nonnulls(series_id, formula_version_id) = 1)
);
CREATE INDEX dashboard_chart_input_series_idx
    ON dashboard_chart_input(series_id) WHERE series_id IS NOT NULL;
CREATE INDEX dashboard_chart_input_formula_idx
    ON dashboard_chart_input(formula_version_id)
    WHERE formula_version_id IS NOT NULL;

-- Private dashboards can be shared via random, unguessable links.
-- Store only the SHA-256 digest of the random share secret.
CREATE TABLE dashboard_share_link (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    dashboard_id uuid NOT NULL REFERENCES dashboard(id) ON DELETE CASCADE,
    token_hash   char(64) NOT NULL UNIQUE,
    created_at   timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz,
    revoked_at   timestamptz
);
CREATE INDEX dashboard_share_link_dashboard_idx ON dashboard_share_link(dashboard_id);

-- Optional revision snapshots for a dashboard's full chart/layout configuration.
CREATE TABLE dashboard_revision (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    dashboard_id uuid NOT NULL REFERENCES dashboard(id) ON DELETE CASCADE,
    revision_no  integer NOT NULL CHECK (revision_no >= 1),
    snapshot     jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
    saved_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (dashboard_id, revision_no)
);

-- Automatically update timestamps for mutable records.
CREATE FUNCTION touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;
CREATE TRIGGER app_user_touch BEFORE UPDATE ON app_user
    FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER formula_touch BEFORE UPDATE ON formula
    FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER dashboard_touch BEFORE UPDATE ON dashboard
    FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMIT;

-- Application access rules (NOT implemented merely by table ownership):
-- Anonymous: read published data_source/dataset/indicator/region/series/observation,
--            and dashboards explicitly marked public or reachable via valid share token.
-- Authenticated: additionally CRUD only their own dashboards and formulas.
-- Admin: controlled management of official catalog and data imports.
-- Implement authorization in your API (or with DB row-level security).
-- Never expose auth_session, auth_one_time_token, or password_hash publicly.
-- Hash passwords with Argon2id in the API; never store plaintext passwords.
-- Set secure, HttpOnly, SameSite cookies for session tokens; rotate/revoke sessions.
-- Formula AST: whitelist operators and check units, periods and dependencies.
-- Data-series comparability: validate unit, price basis, seasonal adjustment,
-- definition and time frequency before comparisons or correlations.
-- An aggregate (EU/euro area) should use its official series, not the naive
-- sum or average of national rates. Region memberships are descriptive.