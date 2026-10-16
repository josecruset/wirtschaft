#!/bin/sh
set -eu
exec /usr/bin/python3 /source/srv/wirtschaft/bin/backup_maintenance.py after --host-prefix /source
