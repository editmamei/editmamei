#!/bin/sh
# Removes the render helper's AppArmor profile when the package is removed (kept across upgrades).
set -e
DST=/etc/apparmor.d/editmamei-render
case "$1" in
  remove|purge)
    if [ -f "$DST" ]; then
      if command -v apparmor_parser >/dev/null 2>&1 && [ -d /sys/kernel/security/apparmor ]; then
        apparmor_parser -R "$DST" >/dev/null 2>&1 || true
      fi
      rm -f "$DST"
    fi
    ;;
esac
exit 0
