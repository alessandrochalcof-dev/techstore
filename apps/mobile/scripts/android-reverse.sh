#!/usr/bin/env bash
# Expone en el celular Android (USB) los puertos del host para que la app use https://localhost.
# Hay que repetirlo cada vez que se desconecta el cable o se reinicia adb.
#   celular:8443 → WAF (443 del host). Android no deja abrir puertos < 1024 sin root.
#   celular:8180 → Keycloak (el iss https://localhost:8180/realms/techstore no cambia).
#   celular:8081 → Metro (bundle JS en desarrollo).
set -euo pipefail
command -v adb >/dev/null || { echo "adb no encontrado: instala Android SDK platform-tools" >&2; exit 1; }
devices=$(adb devices | awk 'NR>1 && $2=="device"' | wc -l)
[ "$devices" -ge 1 ] || { echo "No hay celular conectado (adb devices). Activa la depuración USB y acepta la huella." >&2; exit 1; }
adb reverse tcp:8443 "tcp:${WAF_HTTPS_PORT:-443}"
adb reverse tcp:8180 "tcp:${KEYCLOAK_PORT:-8180}"
adb reverse tcp:8081 tcp:8081
adb reverse --list
echo "Listo. Si desconectas el cable, vuelve a ejecutar: make mobile-android-reverse"
