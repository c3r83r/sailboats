-- Databases created on a fresh Postgres data directory (runs once, on an empty volume).
-- POSTGRES_DB itself is created by the image; the statements below are no-ops for it.
--   sailboats_auth   users + refresh tokens (auth-service) - production
--   sailboats_fleet  development-only fleet-service
SELECT 'CREATE DATABASE sailboats_auth'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'sailboats_auth')\gexec

SELECT 'CREATE DATABASE sailboats_fleet'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'sailboats_fleet')\gexec
