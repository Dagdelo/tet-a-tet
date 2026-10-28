#!/usr/bin/env bash
# Offline test of the fx rollback Postgres step (database restore): drop and recreate public, load the dump in one
# transaction. Scratch postgres:16-alpine with a non-superuser database owner, like Neon's fluxer role.
set -Eeuo pipefail
PG=postgres:16-alpine; N=tt-pgreset; T=$(mktemp -d)
trap 'docker rm -f $N >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
docker run -d --name $N -e POSTGRES_PASSWORD=x $PG >/dev/null
for i in $(seq 30); do docker exec $N pg_isready -q -U postgres 2>/dev/null && break; sleep 1; done; sleep 2
docker exec $N psql -qU postgres -c "create role fluxer login password 'fluxer'" -c "create database fluxer owner fluxer"
q() { docker exec -i -e PGPASSWORD=fluxer $N psql -X -qAt -h 127.0.0.1 -U fluxer -d fluxer "$@"; }
q -c "create table messages(id bigint primary key, body text); insert into messages values (1,'kept'); create sequence s1; create index on messages(body)"
docker exec -e PGPASSWORD=fluxer $N pg_dump -h 127.0.0.1 -U fluxer -d fluxer -Fc --no-owner --no-privileges > "$T/postgres.dump"
q -c "insert into messages values (2,'after snapshot'); create table tt_rollback_canary(x int); alter table messages add column extra int"
docker run --rm -i $PG pg_restore --no-owner --no-privileges -f - < "$T/postgres.dump" > "$T/restore.sql"
sed -i '/^CREATE SCHEMA public;$/d' "$T/restore.sql"
{ printf 'DROP SCHEMA public CASCADE;\nCREATE SCHEMA public;\n'; cat "$T/restore.sql"; } | q -v ON_ERROR_STOP=1 -1 -f - >/dev/null 2>&1
echo "rows: $(q -c "select string_agg(body, ',' order by id) from messages")"
echo "canary gone: $(q -c "select to_regclass('public.tt_rollback_canary') is null")"
echo "extra column gone: $(q -c "select count(*)=0 from information_schema.columns where table_name='messages' and column_name='extra'")"
echo "-- a failing restore must leave the database untouched"
q -c "create table tt_marker(x int)"
{ printf 'DROP SCHEMA public CASCADE;\nCREATE SCHEMA public;\n'; head -c 2000 "$T/restore.sql"; echo 'SELECT broken syntax here;'; } | q -v ON_ERROR_STOP=1 -1 -f - >/dev/null 2>&1 && echo "FAIL: broken script accepted" || true
echo "marker still there after failed restore: $(q -c "select to_regclass('public.tt_marker') is not null")"
