#!/bin/sh
set -eu
/usr/bin/python3 /scripts/wirtschaft-before-required.py
exec /usr/bin/python3 /source/srv/wirtschaft/bin/backup_maintenance.py before --host-prefix /source
