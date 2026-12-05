# TechStore móvil (Expo + React Native)

Cliente más de la misma API: **WAF → Kong → servicios**. Login con Keycloak (cliente público
`techstore-mobile`, Authorization Code + PKCE, redirect `techstore://auth/callback`) en el
navegador del sistema; el botón de Google de Keycloak funciona igual que en la web.

- Tokens en `expo-secure-store` (Keystore de Android / Keychain de iOS), nunca en AsyncStorage.
- Renovación silenciosa con el refresh token un minuto antes de que caduque (y ante un 401).
- "Cerrar sesión" revoca el refresh token y cierra la sesión SSO en Keycloak (`end_session`).
- Cada petición lleva `Authorization: Bearer …` y `X-Client-Platform: android|ios`.

## Pantallas

- **Catálogo** (público): búsqueda por nombre, marca o SKU, filtro por categoría y scroll infinito
  (páginas de 12); detalle con cantidad y "Agregar al carrito".
- **Carrito**: persistente en AsyncStorage (no guarda secretos), cantidades de 1 a 20, total.
- **Checkout**: mismos campos y reglas que la web; pago simulado (`tok_visa`, `tok_chargeDeclined`,
  `tok_insufficientFunds`); el teclado no tapa los campos (`softwareKeyboardLayoutMode: resize`).
- **Mis pedidos** y **detalle**: el estado cambia en vivo (SSE de Notification con
  `Authorization: Bearer`, nunca en la URL). Al ir a segundo plano se cierra el stream; al volver
  reconecta y vuelve a pedir los pedidos. Indicador "En vivo / Conectando… / Sin conexión en vivo".
- **Mi perfil**: usuario, roles y la comprobación 200/401 de la API.
- Todas las pantallas: carga, error con "Reintentar", vacío y pull-to-refresh. Sin red aparece un
  aviso y las consultas se pausan hasta que vuelve (NetInfo). Con el token caducado, la petición
  renueva en silencio y se reintenta; si la sesión ya no es válida, pide iniciar sesión.

Para probar "stock insuficiente": el PlayStation 5 Slim (`GAM-SNY-PS5-SLIM`) se siembra con 1
unidad; compra 2 y el pedido pasa a **Cancelado** con el motivo.

Tras agregar módulos nativos (AsyncStorage, NetInfo, expo-image) hay que recompilar la app una vez
(`npx expo run:android --device`); los cambios solo de JavaScript se ven con Metro.

## Requisitos (Android físico por USB)

No hace falta Android Studio ni emulador. En Windows, clona el repo en una ruta corta (p. ej.
`C:\techstore`) y activa las rutas largas (`LongPathsEnabled`): el build nativo genera rutas profundas.

1. **Node 20+ y pnpm** (los del monorepo) y el stack levantado (`make up && make seed`).
2. **JDK 17** (por ejemplo Temurin 17). `java -version` debe mostrar 17.
3. **Android SDK command-line tools + platform-tools** (incluye `adb`). Define `ANDROID_HOME`
   (Windows: `%LOCALAPPDATA%\Android\Sdk`) y agrega `platform-tools` al `PATH`. Gradle descarga
   el resto de paquetes del SDK en el primer build si aceptas las licencias:
   `sdkmanager --licenses`.
4. En el celular: **Opciones de desarrollador → Depuración USB** activada. Conecta el cable,
   acepta la huella del equipo y comprueba con `adb devices` (debe decir `device`).

## Cliente en Keycloak

El cliente `techstore-mobile` está en `infra/keycloak/realm-techstore.json`. Keycloak solo importa
el realm con su base vacía: en un stack que ya existía, `make clean && make up && make seed`.

## Instalar la CA local en el celular (una sola vez)

El login se abre en Chrome, que **no** usa la configuración de confianza de la app: la CA local
debe instalarse como certificado de usuario. Se pasa **solo el certificado público** `ca.crt`
(nunca un `.key`):

```bash
adb push infra/certs/ca.crt /sdcard/Download/techstore-ca.crt
```

En el celular: **Ajustes → Seguridad → Cifrado y credenciales → Instalar un certificado →
Certificado de CA** → elige `techstore-ca.crt` en Descargas. Android exige tener bloqueo de pantalla
(PIN, patrón o contraseña). Los nombres del menú varían un poco según la marca (en Samsung:
Seguridad y privacidad → Más ajustes de seguridad → Instalar desde almacenamiento).

Para quitarla: Cifrado y credenciales → Credenciales de usuario.

### HSTS: por qué Chrome no deja "continuar de todos modos"

El WAF y Keycloak envían `Strict-Transport-Security`. HSTS se aplica al **host** (`localhost`),
sin importar el puerto, y prohíbe saltarse un error de certificado: Chrome no muestra el botón
"Continuar". La causa no es HSTS sino que el celular no confía en la CA local. La solución es
instalar la CA como arriba (no quitar HSTS, que se mantiene en producción). Si Chrome guardó un
estado raro, borra los datos de navegación de `localhost` y vuelve a probar.

## Ejecutar en el celular

La app tiene su propia instalación de dependencias, separada de la web (`apps/mobile/pnpm-workspace.yaml`
y `.npmrc` con `node-linker=hoisted`; motivos en `docs/decisiones.md`, fila 109). Sin `make`:
`pnpm --dir apps/mobile install`.

```bash
make mobile-install
```

```bash
make mobile-android-reverse
```

```bash
cd apps/mobile && REACT_NATIVE_PACKAGER_HOSTNAME=localhost npx expo run:android --device
```

`make mobile-android-reverse` redirige los puertos del celular al PC por el cable:

| Celular          | PC               | Uso                                                                                |
| ---------------- | ---------------- | ---------------------------------------------------------------------------------- |
| `localhost:8443` | WAF `:443`       | API (`https://localhost:8443/api`). Android no deja abrir puertos < 1024 sin root. |
| `localhost:8180` | Keycloak `:8180` | Login; el `iss` (`https://localhost:8180/realms/techstore`) no cambia.             |
| `localhost:8081` | Metro `:8081`    | Bundle JavaScript en desarrollo.                                                   |

**Hay que repetirlo cada vez que se desconecta el cable** (o se reinicia `adb`). Sin `make`
(Windows Git Bash): `bash apps/mobile/scripts/android-reverse.sh`.

El primer `expo run:android` compila el APK de debug (varios minutos) y lo instala. Después basta
`pnpm --dir apps/mobile start` (Metro con `--localhost`: la app solo permite HTTP sin cifrar hacia
`localhost`, que llega al PC por `adb reverse`; con la IP de la red WiFi Android lo bloquea).

### Conexiones HTTPS de la propia app

`plugins/with-android-network-security.js` genera `network_security_config.xml`:

- **debug**: `debug-overrides` confía en las CA del sistema y en las de usuario (la CA local
  instalada arriba); HTTP en claro solo para `localhost` (Metro).
- **release**: solo CA del sistema, sin tráfico en claro.

La verificación de certificados nunca se desactiva.

## Configuración (`.env` en `apps/mobile`, ver `.env.example`)

| Variable                         | Por defecto                               |
| -------------------------------- | ----------------------------------------- |
| `EXPO_PUBLIC_API_URL`            | `https://localhost:8443/api`              |
| `EXPO_PUBLIC_KEYCLOAK_ISSUER`    | `https://localhost:8180/realms/techstore` |
| `EXPO_PUBLIC_KEYCLOAK_CLIENT_ID` | `techstore-mobile`                        |

No son secretos (cliente público con PKCE).

## Comprobación

En la app: **Iniciar sesión** → Keycloak (usuario o Google) → **Mi perfil** muestra usuario, email
y roles, y la llamada a `/api/auth/me` por el WAF responde **200 OK**. El botón "Probar llamada sin
token" debe mostrar **401**.

Pruebas automáticas:

```bash
make mobile-check
```

```bash
make mobile-e2e
```

`make mobile-e2e` reproduce el flujo PKCE de `techstore-mobile` contra el stack real y comprueba
200 con token y 401 sin él, con `X-Client-Platform: android`.

## Calidad

| Qué                           | Cómo                                                                                                           |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Jest + Testing Library        | `test/`: sesión (login, renovación, logout), cliente HTTP con renovación ante 401, carrito, estados, pantallas |
| ESLint + Prettier + typecheck | tareas raíz de Turborepo `lint:mobile`, `typecheck:mobile`, `test:mobile`                                      |
| Todo junto                    | `make mobile-check` (también lo ejecuta `make test`)                                                           |
| CI                            | `.github/workflows/mobile.yml`: lo anterior + `./gradlew assembleDebug`; el APK queda como artefacto           |

iOS **no** se compila en CI: `expo run:ios`/`xcodebuild` necesitan Xcode, que solo existe en runners
macOS (más lentos y con cuota aparte). Se compila en local con el procedimiento de la sección iOS.

## E2E con Maestro (celular Android por USB)

Flows en `.maestro/`:

| Flow                     | Recorrido                                                                      |
| ------------------------ | ------------------------------------------------------------------------------ |
| `compra-confirmada.yaml` | catálogo → busca "MX Master" → carrito → checkout → pedido **CONFIRMED** (SSE) |
| `compra-sin-stock.yaml`  | "PlayStation 5 Slim" (1 unidad en el seed) ×2 → pedido **CANCELLED**           |
| `login.yaml`             | opcional (tag `login`, excluido por defecto), ver abajo                        |

Los flows de compra **parten de una sesión ya iniciada**: el login se hace en el navegador del
sistema (Custom Tab), fuera de la app, y su automatización no es estable (pantallas de Google,
autocompletado, avisos del navegador). La sesión queda en SecureStore y los flows no borran el
estado de la app (`clearState: false`), así que basta iniciar sesión una vez.

1. Instalar Maestro: necesita Java 17 (ya instalado). Windows: descargar `maestro.zip` de
   <https://github.com/mobile-dev-inc/maestro/releases/latest>, descomprimir en `C:\maestro` y
   añadir `C:\maestro\maestro\bin` al PATH (en `~/.bashrc` de UCRT64:
   `export PATH="/c/maestro/maestro/bin:$PATH"`). macOS/Linux:
   `curl -fsSL "https://get.maestro.mobile.dev" | bash`.
2. Stack arriba con datos (`make up`, `make seed`), celular conectado, `adb reverse`
   (`bash apps/mobile/scripts/android-reverse.sh`) y Metro (`pnpm --dir apps/mobile start`).
3. **Login a mano (una vez)**: en la app, pestaña **Perfil** → **Iniciar sesión** → usuario de
   Keycloak o Google → vuelve a la app con el perfil cargado.
4. Ejecutar:

```bash
maestro test apps/mobile/.maestro
```

Si falta la sesión, el flow se detiene en el paso `require-session` (botón "Iniciar sesión" visible).
El flow `compra-sin-stock` necesita que el PS5 Slim siga con 1 unidad: tras ejecutarlo varias veces
sigue igual (el stock se libera al cancelar); si alguien lo compró, `make seed` no lo repone y hay que
recrear la BD de inventario (`make clean && make up && make seed`).

Login automatizado (opcional, solo con usuario/contraseña de Keycloak; credenciales por variables,
nunca en el repo):

```bash
maestro test --include-tags login -e KC_USER="$KC_USER" -e KC_PASSWORD="$KC_PASSWORD" apps/mobile/.maestro/login.yaml
```

## iOS (simulador)

> **Estado:** la configuración de iOS está hecha y probada desde Linux (prebuild de iOS, pruebas de
> Jest y e2e del stack identificándose como iOS), pero **la app aún no se ha ejecutado en un
> simulador**: hace falta un Mac con Xcode, que no está disponible. Tampoco hay capturas
> (`docs/capturas/ios/`) por el mismo motivo. Este es el procedimiento para hacerlo en un Mac.

### Qué cambia respecto de Android

| Tema        | iOS                                                                                                                                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Red         | El simulador comparte la red del Mac: sin `adb reverse`. La API por defecto en iOS es `https://localhost/api` (WAF en :443); Keycloak sigue en `https://localhost:8180`, así el `iss` no cambia. |
| CA local    | Se instala en el llavero del simulador con `xcrun simctl` (solo `ca.crt`, nunca `ca.key`).                                                                                                       |
| ATS         | Activo (`NSAllowsArbitraryLoads: false`). Solo `NSAllowsLocalNetworking` para Metro (HTTP a localhost en desarrollo). Las llamadas HTTPS validan la CA local como cualquier otra.                |
| Login       | `ASWebAuthenticationSession`: iOS pregunta «"TechStore" quiere usar "localhost" para iniciar sesión» → **Continuar**. El redirect `techstore://auth/callback` ya está en `CFBundleURLTypes`.     |
| Permisos    | Ninguno en tiempo de ejecución; `expo-secure-store` sin Face ID (`faceIDPermission: false`).                                                                                                     |
| Teclado     | En el checkout el `ScrollView` usa `automaticallyAdjustKeyboardInsets` (iOS); Android redimensiona la ventana. Sin `KeyboardAvoidingView`, que duplicaba el desplazamiento en iOS.               |
| Área segura | Las cabeceras del Stack y la barra de pestañas respetan notch e indicador de inicio.                                                                                                             |
| Métricas    | Las peticiones salen con `X-Client-Platform: ios` → `client_platform="ios"` en Prometheus y Grafana.                                                                                             |

### Pasos (macOS)

1. Requisitos: Xcode (con un runtime de iOS), CocoaPods (`brew install cocoapods`), Node 22, pnpm
   y Docker Desktop. Comprobar:

```bash
xcodebuild -version && pod --version && node -v && pnpm -v && docker version --format '{{.Server.Version}}'
```

2. Certificados y stack:

```bash
make certs && make up && make seed
```

```bash
curl --cacert infra/certs/ca.crt -sS -o /dev/null -w '%{http_code}\n' https://localhost/
```

3. Arrancar un simulador e instalar la CA local (solo el certificado público, nunca la llave):

```bash
xcrun simctl boot "iPhone 16"
```

```bash
xcrun simctl keychain booted add-root-cert infra/certs/ca.crt
```

4. Compilar e instalar el dev client (la primera vez tarda: `pod install` + Xcode):

```bash
pnpm --dir apps/mobile install && cd apps/mobile && npx expo run:ios
```

5. Comprobar: **Perfil → Iniciar sesión** (Keycloak) → catálogo → carrito → checkout → el pedido
   pasa a **Confirmado** en vivo. Los flows de Maestro también corren en el simulador:
   `maestro test apps/mobile/.maestro`.
6. Prometheus (`http://localhost:9090`, solo red local del Mac):
   `sum by (client_platform) (techstore_http_requests_total)` debe incluir `ios`.
7. Capturas: `xcrun simctl io booted screenshot docs/capturas/ios/<pantalla>.png`.

Sin Mac, `make mobile-e2e-ios` reproduce contra el stack lo que hace la app en iOS (login PKCE de
`techstore-mobile`, compra confirmada y cancelada en vivo por SSE, y `client_platform="ios"` en
Prometheus).
