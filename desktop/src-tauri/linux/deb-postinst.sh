#!/bin/sh
# Loads the render helper's AppArmor profile on systems with AppArmor 4 (Ubuntu 24.04 and later), where unprivileged
# user namespaces are restricted and WebKit's page sandbox could not start without it. Elsewhere it is not needed.
set -e
SRC=/usr/share/editmamei-desktop/apparmor/editmamei-render
DST=/etc/apparmor.d/editmamei-render
if [ -f /etc/apparmor.d/abi/4.0 ] && [ -f "$SRC" ]; then
  cp "$SRC" "$DST"
  if command -v apparmor_parser >/dev/null 2>&1 && [ -d /sys/kernel/security/apparmor ]; then
    apparmor_parser -r -T -W "$DST" || true
  fi
fi
exit 0
