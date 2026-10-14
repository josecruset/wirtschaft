-- Functions use invoker rights, never bypass row security.
CREATE FUNCTION frequency_name(code text) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT CASE code WHEN 'D' THEN 'daily' WHEN 'W' THEN 'weekly' WHEN 'M' THEN 'monthly'
        WHEN 'Q' THEN 'quarterly' WHEN 'Y' THEN 'annual' END;
$$;

CREATE FUNCTION validate_series_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.time_zone) THEN
        RAISE EXCEPTION 'Unknown series time zone' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM observation WHERE series_id = OLD.id)
        AND ROW(NEW.indicator_id, NEW.region_id, NEW.dataset_id, NEW.external_series_code,
            NEW.frequency, NEW.unit, NEW.seasonal_adjustment, NEW.methodology_variant,
            NEW.time_zone, NEW.base_year, NEW.week_starts_on)
        IS DISTINCT FROM ROW(OLD.indicator_id, OLD.region_id, OLD.dataset_id, OLD.external_series_code,
            OLD.frequency, OLD.unit, OLD.seasonal_adjustment, OLD.methodology_variant,
            OLD.time_zone, OLD.base_year, OLD.week_starts_on) THEN
        RAISE EXCEPTION 'Published series definition is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER series_metadata BEFORE INSERT OR UPDATE ON series
    FOR EACH ROW EXECUTE FUNCTION validate_series_metadata();

CREATE FUNCTION validate_membership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- Share-lock the parent so a concurrent kind change cannot invalidate this membership.
    PERFORM 1 FROM region WHERE id = NEW.aggregate_region_id AND kind = 'aggregate' FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Membership parent must be an aggregate' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER membership_kind BEFORE INSERT OR UPDATE ON region_membership
    FOR EACH ROW EXECUTE FUNCTION validate_membership();
CREATE FUNCTION preserve_aggregate_kind() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.kind <> 'aggregate' AND EXISTS (SELECT 1 FROM region_membership WHERE aggregate_region_id = OLD.id) THEN
        RAISE EXCEPTION 'Region with memberships must remain an aggregate' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER aggregate_kind BEFORE UPDATE ON region FOR EACH ROW EXECUTE FUNCTION preserve_aggregate_kind();

CREATE FUNCTION append_observation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    definition series%ROWTYPE;
    previous observation%ROWTYPE;
    expected_end date;
    latest_revision integer;
    latest_publication timestamptz;
BEGIN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'Observation appends require READ COMMITTED' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO definition FROM series WHERE id = NEW.series_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unknown series' USING ERRCODE = '23503'; END IF;
    IF NOT isfinite(NEW.period_start) OR NOT isfinite(NEW.period_end) THEN
        RAISE EXCEPTION 'Observation periods must be finite' USING ERRCODE = '23514';
    END IF;
    expected_end := CASE definition.frequency
        WHEN 'D' THEN NEW.period_start + 1
        WHEN 'W' THEN NEW.period_start + 7
        WHEN 'M' THEN (NEW.period_start + interval '1 month')::date
        WHEN 'Q' THEN (NEW.period_start + interval '3 months')::date
        WHEN 'Y' THEN (NEW.period_start + interval '1 year')::date END;
    IF NEW.period_end <> expected_end
        OR (definition.frequency = 'W' AND extract(isodow FROM NEW.period_start) <> definition.week_starts_on)
        OR (definition.frequency IN ('M','Q','Y') AND extract(day FROM NEW.period_start) <> 1)
        OR (definition.frequency = 'Q' AND extract(month FROM NEW.period_start) NOT IN (1,4,7,10))
        OR (definition.frequency = 'Y' AND extract(month FROM NEW.period_start) <> 1) THEN
        RAISE EXCEPTION 'Observation interval does not match series frequency' USING ERRCODE = '23514';
    END IF;
    -- Serialize concurrent appends within a series; hash collisions only serialize unrelated series.
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.series_id::text, 4));
    SELECT * INTO previous FROM observation WHERE series_id = NEW.series_id
        AND period_start = NEW.period_start AND source_vintage = NEW.source_vintage;
    IF FOUND THEN
        IF ROW(previous.period_end, previous.revision_no, previous.value, previous.data_status,
               previous.status_reason, previous.source_published_at)
           IS DISTINCT FROM ROW(NEW.period_end, NEW.revision_no, NEW.value, NEW.data_status,
               NEW.status_reason, NEW.source_published_at) THEN
            RAISE EXCEPTION 'Source vintage payload changed; append a new vintage' USING ERRCODE = '23514';
        END IF;
        RETURN NULL; -- Exact source-vintage retry is a no-op, not a destructive upsert.
    END IF;
    SELECT coalesce(max(revision_no), 0) INTO latest_revision FROM observation
        WHERE series_id = NEW.series_id AND period_start = NEW.period_start;
    IF NEW.revision_no <> latest_revision + 1 THEN
        RAISE EXCEPTION 'Observation revisions must append without gaps' USING ERRCODE = '23514';
    END IF;
    SELECT max(source_published_at) INTO latest_publication FROM observation
        WHERE series_id = NEW.series_id AND period_start = NEW.period_start;
    IF NEW.source_published_at < latest_publication THEN
        RAISE EXCEPTION 'Older dated release cannot supersede a newer vintage' USING ERRCODE = '23514';
    END IF;
    -- Knowledge-time is assigned by the DB; clients cannot backdate an as-of snapshot.
    NEW.imported_at := clock_timestamp();
    RETURN NEW;
END;
$$;
CREATE TRIGGER observation_append BEFORE INSERT ON observation
    FOR EACH ROW EXECUTE FUNCTION append_observation();
CREATE FUNCTION reject_observation_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Observation history is immutable; append a revision or retraction' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER observation_immutable BEFORE UPDATE OR DELETE ON observation
    FOR EACH ROW EXECUTE FUNCTION reject_observation_mutation();
CREATE TRIGGER observation_no_truncate BEFORE TRUNCATE ON observation
    FOR EACH STATEMENT EXECUTE FUNCTION reject_observation_mutation();

-- One chosen vintage per canonical period; retractions remain visible as explicit null tombstones.
CREATE VIEW observation_latest WITH (security_invoker = true) AS
    SELECT DISTINCT ON (series_id, period_start) * FROM observation
    ORDER BY series_id, period_start, revision_no DESC;
CREATE FUNCTION observations_as_of(target_series uuid, cutoff timestamptz,
    from_period date, to_period date, page_limit integer DEFAULT 1000, after_period date DEFAULT NULL)
RETURNS SETOF observation LANGUAGE plpgsql VOLATILE AS $$
BEGIN
    IF cutoff IS NULL OR from_period IS NULL OR to_period IS NULL OR to_period <= from_period
        OR page_limit IS NULL OR page_limit < 1 OR page_limit > 10000 THEN
        RAISE EXCEPTION 'Invalid bounded observation query' USING ERRCODE = '22023';
    END IF;
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'As-of selection requires READ COMMITTED' USING ERRCODE = '22023';
    END IF;
    -- Wait for in-flight appends, then use a fresh statement snapshot (VOLATILE).
    PERFORM pg_advisory_xact_lock(hashtextextended(target_series::text, 4));
    RETURN QUERY SELECT DISTINCT ON (o.period_start) o.* FROM observation o
        WHERE o.series_id = target_series AND o.imported_at <= cutoff
            AND o.period_start >= from_period AND o.period_start < to_period
            AND (after_period IS NULL OR o.period_start > after_period)
        ORDER BY o.period_start, o.revision_no DESC LIMIT page_limit;
END;
$$;

-- Public/shared dashboards only pin public formula definitions of the same owner.
-- A transaction advisory lock serializes attachment/publication/privacy transitions.
CREATE FUNCTION check_dashboard_formula_visibility() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    target_owner uuid;
BEGIN
    target_owner := NEW.owner_user_id;
    IF EXISTS (
        SELECT 1 FROM dashboard d JOIN dashboard_chart c ON c.dashboard_id = d.id
        JOIN dashboard_chart_input i ON i.chart_id = c.id
        JOIN formula_version v ON v.id = i.formula_version_id JOIN formula f ON f.id = v.formula_id
        WHERE d.owner_user_id = target_owner AND f.visibility <> 'public'
            AND (d.visibility = 'public' OR EXISTS (SELECT 1 FROM dashboard_share_link s
                WHERE s.dashboard_id = d.id AND s.revoked_at IS NULL
                    AND (s.expires_at IS NULL OR s.expires_at > now())))
    ) THEN
        RAISE EXCEPTION 'Public or shared dashboard references a private formula' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;
-- Lock first, before modifying data; AFTER constraint triggers recheck the resulting graph.
CREATE FUNCTION lock_resource_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'Resource publication requires READ COMMITTED' USING ERRCODE = '22023';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.owner_user_id::text, 9));
    RETURN NEW;
END;
$$;

CREATE TRIGGER dashboard_owner_lock BEFORE INSERT OR UPDATE ON dashboard
    FOR EACH ROW EXECUTE FUNCTION lock_resource_owner();
CREATE CONSTRAINT TRIGGER dashboard_formula_visibility AFTER INSERT OR UPDATE ON dashboard
    DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION check_dashboard_formula_visibility();

CREATE TRIGGER dashboard_chart_owner_lock BEFORE INSERT OR UPDATE ON dashboard_chart
    FOR EACH ROW EXECUTE FUNCTION lock_resource_owner();
CREATE CONSTRAINT TRIGGER dashboard_chart_formula_visibility AFTER INSERT OR UPDATE ON dashboard_chart
    DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION check_dashboard_formula_visibility();

CREATE TRIGGER dashboard_chart_input_owner_lock BEFORE INSERT OR UPDATE ON dashboard_chart_input
    FOR EACH ROW EXECUTE FUNCTION lock_resource_owner();
CREATE CONSTRAINT TRIGGER dashboard_chart_input_formula_visibility AFTER INSERT OR UPDATE ON dashboard_chart_input
    DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION check_dashboard_formula_visibility();

CREATE TRIGGER dashboard_share_link_owner_lock BEFORE INSERT OR UPDATE ON dashboard_share_link
    FOR EACH ROW EXECUTE FUNCTION lock_resource_owner();
CREATE CONSTRAINT TRIGGER dashboard_share_link_formula_visibility AFTER INSERT OR UPDATE ON dashboard_share_link
    DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION check_dashboard_formula_visibility();

CREATE TRIGGER formula_owner_lock BEFORE INSERT OR UPDATE ON formula
    FOR EACH ROW EXECUTE FUNCTION lock_resource_owner();
CREATE CONSTRAINT TRIGGER formula_formula_visibility AFTER INSERT OR UPDATE ON formula
    DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION check_dashboard_formula_visibility();

CREATE TRIGGER formula_version_owner_lock BEFORE INSERT OR UPDATE ON formula_version
    FOR EACH ROW EXECUTE FUNCTION lock_resource_owner();
CREATE CONSTRAINT TRIGGER formula_version_formula_visibility AFTER INSERT OR UPDATE ON formula_version
    DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION check_dashboard_formula_visibility();

CREATE FUNCTION current_owner_id() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('wirtschaft.user_id', true), '')::uuid;
$$;
ALTER TABLE app_user ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_user FORCE ROW LEVEL SECURITY;
ALTER TABLE auth_session ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_session FORCE ROW LEVEL SECURITY;
ALTER TABLE auth_one_time_token ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_one_time_token FORCE ROW LEVEL SECURITY;
ALTER TABLE formula ENABLE ROW LEVEL SECURITY;
ALTER TABLE formula FORCE ROW LEVEL SECURITY;
CREATE POLICY formula_read ON formula FOR SELECT USING (owner_user_id = current_owner_id() OR visibility = 'public');
CREATE POLICY formula_insert ON formula FOR INSERT WITH CHECK (owner_user_id = current_owner_id());
CREATE POLICY formula_update ON formula FOR UPDATE USING (owner_user_id = current_owner_id()) WITH CHECK (owner_user_id = current_owner_id());
CREATE POLICY formula_delete ON formula FOR DELETE USING (owner_user_id = current_owner_id());
ALTER TABLE dashboard ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_read ON dashboard FOR SELECT USING (owner_user_id = current_owner_id() OR visibility = 'public');
CREATE POLICY dashboard_insert ON dashboard FOR INSERT WITH CHECK (owner_user_id = current_owner_id());
CREATE POLICY dashboard_update ON dashboard FOR UPDATE USING (owner_user_id = current_owner_id()) WITH CHECK (owner_user_id = current_owner_id());
CREATE POLICY dashboard_delete ON dashboard FOR DELETE USING (owner_user_id = current_owner_id());
ALTER TABLE formula_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE formula_version FORCE ROW LEVEL SECURITY;
CREATE POLICY formula_version_read ON formula_version FOR SELECT USING (owner_user_id = current_owner_id() OR EXISTS (SELECT 1 FROM formula p WHERE p.id = formula_id));
CREATE POLICY formula_version_insert ON formula_version FOR INSERT WITH CHECK (owner_user_id = current_owner_id());
CREATE POLICY formula_version_update ON formula_version FOR UPDATE USING (owner_user_id = current_owner_id()) WITH CHECK (owner_user_id = current_owner_id());
CREATE POLICY formula_version_delete ON formula_version FOR DELETE USING (owner_user_id = current_owner_id());
ALTER TABLE formula_input ENABLE ROW LEVEL SECURITY;
ALTER TABLE formula_input FORCE ROW LEVEL SECURITY;
CREATE POLICY formula_input_read ON formula_input FOR SELECT USING (owner_user_id = current_owner_id() OR EXISTS (SELECT 1 FROM formula_version p WHERE p.id = formula_version_id));
CREATE POLICY formula_input_insert ON formula_input FOR INSERT WITH CHECK (owner_user_id = current_owner_id());
CREATE POLICY formula_input_update ON formula_input FOR UPDATE USING (owner_user_id = current_owner_id()) WITH CHECK (owner_user_id = current_owner_id());
CREATE POLICY formula_input_delete ON formula_input FOR DELETE USING (owner_user_id = current_owner_id());
ALTER TABLE dashboard_chart ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_chart FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_chart_read ON dashboard_chart FOR SELECT USING (owner_user_id = current_owner_id() OR EXISTS (SELECT 1 FROM dashboard p WHERE p.id = dashboard_id));
CREATE POLICY dashboard_chart_insert ON dashboard_chart FOR INSERT WITH CHECK (owner_user_id = current_owner_id());
CREATE POLICY dashboard_chart_update ON dashboard_chart FOR UPDATE USING (owner_user_id = current_owner_id()) WITH CHECK (owner_user_id = current_owner_id());
CREATE POLICY dashboard_chart_delete ON dashboard_chart FOR DELETE USING (owner_user_id = current_owner_id());
ALTER TABLE dashboard_chart_input ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_chart_input FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_chart_input_read ON dashboard_chart_input FOR SELECT USING (owner_user_id = current_owner_id() OR EXISTS (SELECT 1 FROM dashboard_chart p WHERE p.id = chart_id));
CREATE POLICY dashboard_chart_input_insert ON dashboard_chart_input FOR INSERT WITH CHECK (owner_user_id = current_owner_id());
CREATE POLICY dashboard_chart_input_update ON dashboard_chart_input FOR UPDATE USING (owner_user_id = current_owner_id()) WITH CHECK (owner_user_id = current_owner_id());
CREATE POLICY dashboard_chart_input_delete ON dashboard_chart_input FOR DELETE USING (owner_user_id = current_owner_id());
ALTER TABLE dashboard_share_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_share_link FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_share_link_owner ON dashboard_share_link USING (owner_user_id = current_owner_id()) WITH CHECK (owner_user_id = current_owner_id());
ALTER TABLE dashboard_revision ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_revision FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_revision_owner ON dashboard_revision USING (owner_user_id = current_owner_id()) WITH CHECK (owner_user_id = current_owner_id());
ALTER TABLE data_source ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_source FORCE ROW LEVEL SECURITY;
CREATE POLICY data_source_public_read ON data_source FOR SELECT USING (EXISTS (SELECT 1 FROM dataset d WHERE d.data_source_id = data_source.id));
ALTER TABLE dataset ENABLE ROW LEVEL SECURITY;
ALTER TABLE dataset FORCE ROW LEVEL SECURITY;
CREATE POLICY dataset_public_read ON dataset FOR SELECT USING (is_public);
ALTER TABLE series ENABLE ROW LEVEL SECURITY;
ALTER TABLE series FORCE ROW LEVEL SECURITY;
CREATE POLICY series_public_read ON series FOR SELECT USING (EXISTS (SELECT 1 FROM dataset d WHERE d.id = dataset_id));
ALTER TABLE observation ENABLE ROW LEVEL SECURITY;
ALTER TABLE observation FORCE ROW LEVEL SECURITY;
CREATE POLICY observation_public_read ON observation FOR SELECT USING (EXISTS (SELECT 1 FROM series s WHERE s.id = series_id));
ALTER TABLE indicator ENABLE ROW LEVEL SECURITY;
ALTER TABLE indicator FORCE ROW LEVEL SECURITY;
CREATE POLICY indicator_public_read ON indicator FOR SELECT USING (true);
ALTER TABLE region ENABLE ROW LEVEL SECURITY;
ALTER TABLE region FORCE ROW LEVEL SECURITY;
CREATE POLICY region_public_read ON region FOR SELECT USING (true);
ALTER TABLE region_membership ENABLE ROW LEVEL SECURITY;
ALTER TABLE region_membership FORCE ROW LEVEL SECURITY;
CREATE POLICY region_membership_public_read ON region_membership FOR SELECT USING (true);
