#!/bin/bash
# Builds pg-safeupdate (https://github.com/eradman/pg-safeupdate) for the local PG17 into
# /tmp/safeupdate-lib/safeupdate.so without root: PG server headers come from the Debian
# postgresql-server-dev-17 package, unpacked under /tmp/pgdev. Idempotent.
set -e
OUT=${SAFEUPDATE_DIR:-/tmp/safeupdate-lib}
[ -f $OUT/safeupdate.so ] && { echo "$OUT/safeupdate.so"; exit 0; }
I=${PG_INCLUDE:-/tmp/pgdev/root/usr/include/postgresql/17/server}
if [ ! -d "$I" ]; then mkdir -p /tmp/pgdev && (cd /tmp/pgdev && apt-get download postgresql-server-dev-17 >/dev/null 2>&1 && dpkg -x postgresql-server-dev-17*.deb root); fi
[ -d /tmp/pg-safeupdate ] || git clone -q https://github.com/eradman/pg-safeupdate.git /tmp/pg-safeupdate
mkdir -p $OUT && gcc -O2 -fPIC -shared -I$I -o $OUT/safeupdate.so /tmp/pg-safeupdate/safeupdate.c
echo "$OUT/safeupdate.so"
