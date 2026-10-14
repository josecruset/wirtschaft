-- Destructive, explicit rollback only; backup and review required.
DROP TABLE dashboard_revision;
DROP TABLE dashboard_share_link;
DROP TABLE dashboard_chart_input;
DROP TABLE dashboard_chart;
DROP TABLE dashboard;
DROP TABLE formula_input;
DROP TABLE formula_version;
DROP TABLE formula;
DROP TABLE observation;
DROP TABLE series;
DROP TABLE region_membership;
DROP TABLE region;
DROP TABLE indicator;
DROP TABLE dataset;
DROP TABLE data_source;
DROP TABLE auth_one_time_token;
DROP TABLE auth_session;
DROP TABLE app_user;
DROP FUNCTION touch_updated_at();
-- btree_gist is shared infrastructure and intentionally retained.
