-- Synthetic fixtures only; no accounts, authentication secrets, licensed source data or real statistics.
INSERT INTO data_source (id, name, license_name) VALUES
('00000000-0000-4000-8000-000000000001', 'Synthetic test fixtures — not official statistics', 'Synthetic fixtures only') ON CONFLICT DO NOTHING;
INSERT INTO dataset (id, data_source_id, external_code, title, is_public) VALUES
('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'FIXTURE', 'Synthetic test dataset', true) ON CONFLICT DO NOTHING;
INSERT INTO indicator (id, code, name, category, definition, canonical_unit) VALUES
('00000000-0000-4000-8000-000000000003', 'FIXTURE_INDEX', 'Synthetic index', 'fixture', 'Arbitrary numbers for database tests; not an economic indicator', 'fixture_index') ON CONFLICT DO NOTHING;
INSERT INTO region (id, code, name, kind) VALUES
('00000000-0000-4000-8000-000000000011', 'DE', 'Germany', 'country'),
('00000000-0000-4000-8000-000000000012', 'ES', 'Spain', 'country'),
('00000000-0000-4000-8000-000000000013', 'EU', 'European Union', 'aggregate') ON CONFLICT DO NOTHING;
INSERT INTO series (id, indicator_id, region_id, dataset_id, external_series_code, frequency, unit, time_zone, base_year) VALUES
('00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000002', 'FIXTURE_DE', 'M', 'fixture_index', 'Europe/Berlin', 2000),
('00000000-0000-4000-8000-000000000102', '00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000012', '00000000-0000-4000-8000-000000000002', 'FIXTURE_ES', 'M', 'fixture_index', 'Europe/Madrid', 2000) ON CONFLICT DO NOTHING;
INSERT INTO observation (series_id, period_start, period_end, source_vintage, value) VALUES
('00000000-0000-4000-8000-000000000101', '2000-01-01', '2000-02-01', 'fixture-v1', 100),
('00000000-0000-4000-8000-000000000102', '2000-01-01', '2000-02-01', 'fixture-v1', 101);
