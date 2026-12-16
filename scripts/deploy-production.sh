#!/usr/bin/env bash
# Deploy de hallazgos-api con releases inmutables y rollback automático.
# ~/scripts/hallazgos-api.sh en el VPS delega aquí igual que hallazgos-ui.sh.
#
# Todo vive dentro de funciones y main se llama en la última línea:
# bash termina de leer el archivo antes de ejecutar, así que si `git`
# actualiza este mismo script a mitad del deploy no se rompe la ejecución.

APP_DIR="${API_APP_DIR:-$HOME/hallazgos-api}"
RELEASES_DIR="${API_RELEASES_DIR:-$HOME/hallazgos-api-releases}"
CURRENT_LINK="$RELEASES_DIR/current"
STATE_DIR="${API_STATE_DIR:-$HOME/.local/state/hallazgos}"
PM2_NAME="api-comp"
EXPECTED_INSTANCES="${API_EXPECTED_INSTANCES:-2}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:${PORT:-4000}/api/v1/health}"
LOG_DIR="${API_DEPLOY_LOG_DIR:-$HOME/deploy-logs}"
LOG_FILE="$LOG_DIR/hallazgos-api-$(date -u +%Y%m%d-%H%M%S).log"
LOCK_FILE="/tmp/hallazgos-api-deploy.lock"
RELEASES_KEEP="${API_RELEASES_KEEP:-5}"

declare -a NOMBRES=()
declare -a TIEMPOS=()
PASO="inicio"
COMMIT_ANTES=""
COMMIT_DESPUES=""
RELEASE=""
PREVIOUS_TARGET=""
SWITCHED=0
MAIL_SWITCHED=0

medir() {
  local nombre="$1"; shift
  PASO="$nombre"
  echo
  echo "▶ $nombre"
  local inicio=$SECONDS
  "$@"
  NOMBRES+=("$nombre")
  TIEMPOS+=("$((SECONDS - inicio))")
}

actualizar_codigo() {
  COMMIT_ANTES="${API_DEPLOY_COMMIT_ANTES:-$(git -C "$APP_DIR" rev-parse HEAD)}"
  git -C "$APP_DIR" fetch --prune origin
  git -C "$APP_DIR" reset --hard '@{u}'
  COMMIT_DESPUES=$(git -C "$APP_DIR" rev-parse HEAD)
  echo "Commit: ${COMMIT_ANTES:0:7} → ${COMMIT_DESPUES:0:7}"
  git -C "$APP_DIR" log --oneline "$COMMIT_ANTES..$COMMIT_DESPUES" | head -20 || true
}

revisar_lockfile() {
  local cambios
  cambios=$(git -C "$APP_DIR" diff --name-only "$COMMIT_ANTES" "$COMMIT_DESPUES")
  if grep -qx 'package.json' <<<"$cambios" && ! grep -qx 'pnpm-lock.yaml' <<<"$cambios"; then
    echo "⚠ package.json cambió pero pnpm-lock.yaml no. ¿Se quedó sin commitear el lockfile?" >&2
  else
    echo "Lockfile OK"
  fi
}

preparar_release() {
  mkdir -p "$RELEASES_DIR" "$STATE_DIR"
  mkdir -p "$APP_DIR/data" "$APP_DIR/var" "$APP_DIR/logs" "$APP_DIR/public/static/images/evidences"

  RELEASE="$RELEASES_DIR/$(date -u +%Y%m%d-%H%M%S)-${COMMIT_DESPUES:0:12}"
  mkdir -p "$RELEASE"
  git -C "$APP_DIR" archive HEAD | tar -x -C "$RELEASE"
  printf '%s\n' "$COMMIT_DESPUES" > "$RELEASE/.release-commit"

  local env_file
  for env_file in .env .env.production; do
    if [ -f "$APP_DIR/$env_file" ]; then
      ln -sfn "$APP_DIR/$env_file" "$RELEASE/$env_file"
    fi
  done

  rm -rf "$RELEASE/data" "$RELEASE/var" "$RELEASE/logs"
  ln -sfn "$APP_DIR/data" "$RELEASE/data"
  ln -sfn "$APP_DIR/var" "$RELEASE/var"
  ln -sfn "$APP_DIR/logs" "$RELEASE/logs"

  mkdir -p "$RELEASE/public/static/images"
  rm -rf "$RELEASE/public/static/images/evidences"
  ln -sfn "$APP_DIR/public/static/images/evidences" "$RELEASE/public/static/images/evidences"

  echo "Release preparado: $RELEASE (la API anterior sigue activa sin cambios)"
}

verificar_versiones() {
  local esperado actual
  esperado=$(node -p '((require("./package.json").packageManager || "").split("@")[1] || "").split("+")[0]')
  if ! actual=$(pnpm --version 2>&1); then
    echo "pnpm no pudo ejecutarse:" >&2
    echo "$actual" | tail -15 >&2
    echo "Ejecutable usado: $(command -v pnpm || echo 'no encontrado')" >&2
    return 1
  fi
  echo "node $(node --version) | pnpm $actual ($(command -v pnpm))"
  if [ -z "$esperado" ]; then
    echo "⚠ package.json no define packageManager; no se puede comparar la versión de pnpm." >&2
    return 0
  fi
  if [ "$actual" != "$esperado" ]; then
    echo "pnpm $actual no coincide con packageManager ($esperado)." >&2
    echo "Alinea el servidor: corepack enable && corepack prepare pnpm@$esperado --activate" >&2
    echo "Instalaciones de pnpm encontradas:" >&2
    which -a pnpm >&2 || true
    return 1
  fi
}

instalar() {
  local salida n
  salida=$(mktemp)
  for n in 1 2 3; do
    if env CI=true pnpm install --frozen-lockfile 2>&1 | tee "$salida"; then
      rm -f "$salida"
      return 0
    fi
    if grep -qE 'ERR_PNPM_(BROKEN|OUTDATED)_LOCKFILE|ERR_PNPM_LOCKFILE' "$salida"; then
      echo "Error del lockfile: no tiene caso reintentar." >&2
      rm -f "$salida"
      return 1
    fi
    echo "Intento $n/3 falló." >&2
    if [ "$n" -lt 3 ]; then
      sleep 5
    fi
  done
  rm -f "$salida"
  return 1
}

verificar_dependencias() {
  node -e '
    const fs = require("fs");
    const deps = Object.keys(require("./package.json").dependencies || {});
    const faltan = deps.filter((d) => !fs.existsSync(`node_modules/${d}`));
    if (faltan.length) {
      console.error("Faltan dependencias en node_modules:", faltan.join(", "));
      process.exit(1);
    }
    console.log(`Dependencias OK (${deps.length})`);
  '
}

compilar() {
  pnpm build
  if [ ! -f dist/main.js ] || [ ! -f dist/instrumentation.js ]; then
    echo "El build terminó pero no generó dist/main.js o dist/instrumentation.js" >&2
    return 1
  fi
}

# Las migraciones corren aquí de forma única (migrationsRun=false en prod),
# evitando carreras entre las instancias PM2 en clúster.
correr_migraciones() {
  pnpm migration:run:prod
}

apuntar_current() {
  local destino="$1"
  ln -sfn "$destino" "$CURRENT_LINK.tmp.$$"
  mv -Tf "$CURRENT_LINK.tmp.$$" "$CURRENT_LINK"
}

pm2_usa_cwd() {
  local nombre="$1" esperado="$2"
  pm2 jlist | node -e '
    const [nombre, esperado] = process.argv.slice(1);
    const limpio = esperado.replace(/\/+$/, "");
    let raw = "";
    process.stdin.on("data", (d) => (raw += d)).on("end", () => {
      try {
        const procs = JSON.parse(raw).filter((p) => p.name === nombre);
        const ok =
          procs.length > 0 &&
          procs.every((p) => p.pm2_env?.pm_cwd?.replace(/\/+$/, "") === limpio);
        console.log(ok ? "1" : "0");
      } catch {
        console.log("0");
      }
    });
  ' "$nombre" "$esperado"
}

recargar_api() {
  if [ -L "$CURRENT_LINK" ]; then
    PREVIOUS_TARGET=$(readlink "$CURRENT_LINK")
  fi
  export API_PM2_CWD="$CURRENT_LINK"
  export API_LOG_DIR="$APP_DIR/logs"
  export API_RELEASE_DIR="$CURRENT_LINK"

  SWITCHED=1
  apuntar_current "$RELEASE"

  if [ "$(pm2_usa_cwd "$PM2_NAME" "$CURRENT_LINK")" = "1" ]; then
    pm2 startOrReload "$CURRENT_LINK/ecosystem.config.js" --only "$PM2_NAME" --update-env
  else
    # Transición única desde ~/hallazgos-api al symlink current para actualizar pm_cwd y node_args.
    if pm2 describe "$PM2_NAME" >/dev/null 2>&1; then pm2 delete "$PM2_NAME"; fi
    pm2 start "$CURRENT_LINK/ecosystem.config.js" --only "$PM2_NAME" --update-env
  fi
}

esperar_health() {
  local intento
  for intento in $(seq 1 30); do
    if curl -fsS -m 3 "$HEALTH_URL" > /dev/null; then
      echo "API arriba ($HEALTH_URL)"
      return 0
    fi
    sleep 2
  done
  echo "La API no respondió en $HEALTH_URL. Últimos logs:" >&2
  pm2 logs "$PM2_NAME" --lines 40 --nostream >&2 || true
  return 1
}

verificar_pm2() {
  sleep 3
  if ! pm2 jlist | node -e '
    const [nombre, esperadasRaw] = process.argv.slice(1);
    const esperadas = Number(esperadasRaw);
    let raw = "";
    process.stdin.on("data", (d) => (raw += d)).on("end", () => {
      const procs = JSON.parse(raw).filter((p) => p.name === nombre);
      const resumen = procs.map((p) => ({
        id: p.pm_id,
        status: p.pm2_env?.status,
        unstable_restarts: p.pm2_env?.unstable_restarts ?? 0,
        restarts: p.pm2_env?.restart_time ?? 0,
        cwd: p.pm2_env?.pm_cwd,
      }));
      console.log("PM2:", JSON.stringify(resumen));
      const online = procs.filter((p) => p.pm2_env?.status === "online");
      const inestables = procs.filter((p) => (p.pm2_env?.unstable_restarts ?? 0) > 0);
      if (procs.length !== esperadas || online.length !== esperadas || inestables.length > 0) {
        console.error(`Estado PM2 inválido para ${nombre}: se esperaban ${esperadas} instancias online con unstable_restarts=0.`);
        process.exit(1);
      }
    });
  ' "$PM2_NAME" "$EXPECTED_INSTANCES"; then
    pm2 logs "$PM2_NAME" --lines 40 --nostream >&2 || true
    return 1
  fi
}

arrancar_mail_worker() {
  MAIL_SWITCHED=1
  if [ -f "$RELEASE/infra/mail/after-deploy.sh" ]; then
    install -m 700 "$RELEASE/infra/mail/after-deploy.sh" "$HOME/comportarte-messaging/after-deploy.sh"
    install -m 600 "$RELEASE/infra/mail/provision-observe.py" "$HOME/comportarte-messaging/provision-observe.py"
  fi
  bash "$HOME/comportarte-messaging/after-deploy.sh"
}

revisar_cache() {
  local estado
  estado=$(curl -fsS -m 5 "$HEALTH_URL" | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{try{console.log(JSON.parse(s).cache??"sin-dato")}catch{console.log("sin-dato")}})')
  echo "Caché Redis: $estado"
  case "$estado" in
    up|disabled|sin-dato) return 0 ;;
    *)
      echo "La API quedó desplegada y responde, pero la caché Redis no (estado: $estado). Revisa CACHE_REDIS_URL y el contenedor comportarte-cache-redis." >&2
      return 1 ;;
  esac
}

podar_releases() {
  local activo="" dir name
  [[ "$RELEASES_KEEP" =~ ^[0-9]+$ ]] && [ "$RELEASES_KEEP" -ge 2 ] || { echo "Aviso: API_RELEASES_KEEP inválido; no se podan releases."; return 0; }
  [ -L "$CURRENT_LINK" ] && activo=$(readlink "$CURRENT_LINK")
  while IFS= read -r name; do
    dir="$RELEASES_DIR/$name"
    [ "$dir" = "$activo" ] || [ "$dir" = "$PREVIOUS_TARGET" ] && continue
    rm -rf -- "$dir"
    echo "Release eliminado: $name"
  done < <(find "$RELEASES_DIR" -mindepth 1 -maxdepth 1 -type d -name '20[0-9][0-9][01][0-9][0-3][0-9]-*' -printf '%f\n' | sort | head -n -"$RELEASES_KEEP")
}

restaurar_anterior() {
  echo "Restaurando la API anterior..." >&2
  if [ -n "$PREVIOUS_TARGET" ] && [ -d "$PREVIOUS_TARGET" ]; then
    export API_PM2_CWD="$CURRENT_LINK"
    export API_LOG_DIR="$APP_DIR/logs"
    export API_RELEASE_DIR="$CURRENT_LINK"
    apuntar_current "$PREVIOUS_TARGET"
    if [ "$(pm2_usa_cwd "$PM2_NAME" "$CURRENT_LINK")" = "1" ]; then
      pm2 startOrReload "$CURRENT_LINK/ecosystem.config.js" --only "$PM2_NAME" --update-env
    else
      pm2 delete "$PM2_NAME" >/dev/null 2>&1 || true
      pm2 start "$CURRENT_LINK/ecosystem.config.js" --only "$PM2_NAME" --update-env
    fi
    if [ "$MAIL_SWITCHED" = 1 ]; then
      pm2 startOrReload "$CURRENT_LINK/ecosystem.config.js" --only mail-worker --update-env || true
    fi
  else
    rm -f "$CURRENT_LINK"
    export API_PM2_CWD="$APP_DIR"
    export API_LOG_DIR="$APP_DIR/logs"
    export API_RELEASE_DIR="$APP_DIR"
    pm2 delete "$PM2_NAME" >/dev/null 2>&1 || true
    pm2 start "$APP_DIR/ecosystem.config.js" --only "$PM2_NAME" --update-env
    if [ "$MAIL_SWITCHED" = 1 ]; then
      pm2 delete mail-worker >/dev/null 2>&1 || true
      pm2 start "$APP_DIR/ecosystem.config.js" --only mail-worker --update-env || true
    fi
  fi
  esperar_health
  verificar_pm2
  pm2 save >/dev/null 2>&1 || true
  echo "API anterior restaurada y verificada." >&2
}

on_error() {
  local rc=$?
  if [ "$BASHPID" != "$$" ]; then return "$rc"; fi
  trap - ERR
  echo >&2
  echo "✗ Falló el paso \"$PASO\" (código $rc). Log completo: $LOG_FILE" >&2
  if [ "$SWITCHED" = 1 ]; then
    restaurar_anterior || echo "ERROR: falló la restauración automática; revisar pm2 logs $PM2_NAME" >&2
  else
    echo "El proceso de producción anterior sigue activo sin cambios." >&2
    if [ -n "$RELEASE" ] && [ -d "$RELEASE" ] && [[ "$RELEASE" == "$RELEASES_DIR/"* ]] && [ "$RELEASE" != "$PREVIOUS_TARGET" ]; then
      rm -rf -- "$RELEASE"
      echo "Release fallido eliminado: $RELEASE" >&2
    fi
  fi
  exit "$rc"
}

resumen() {
  echo
  echo "-----------------------------------"
  echo "Resumen de tiempos:"
  local i total=0
  for i in "${!NOMBRES[@]}"; do
    echo "${NOMBRES[$i]}: ${TIEMPOS[$i]} s"
    total=$((total + TIEMPOS[$i]))
  done
  echo "-----------------------------------"
  echo "Tiempo total: $total s"
  echo "Desplegado: $(git -C "$APP_DIR" log -1 --format='%h %s')"
  echo "Release: $RELEASE"
  echo "Log: $LOG_FILE"
}

main() {
  set -Eeuo pipefail

  mkdir -p "$LOG_DIR"
  exec > >(tee -a "$LOG_FILE") 2>&1

  if [ "${API_DEPLOY_LOCK_HELD:-}" != 1 ]; then
    exec 9> "$LOCK_FILE"
    if ! flock -w 900 9; then
      echo "Ya hay un deploy en curso." >&2
      exit 1
    fi
  fi

  export COREPACK_ENABLE_DOWNLOAD_PROMPT=0

  trap on_error ERR

  medir "actualizar código"       actualizar_codigo
  medir "preparar release"        preparar_release
  cd "$RELEASE"
  medir "verificar versiones"     verificar_versiones
  medir "revisar lockfile"        revisar_lockfile
  medir "pnpm install"            instalar
  medir "verificar dependencias"  verificar_dependencias
  medir "pnpm build"              compilar
  medir "migraciones BD"          correr_migraciones
  medir "pm2 reload"              recargar_api
  medir "health check"            esperar_health
  medir "verificar pm2"           verificar_pm2
  medir "mail worker"             arrancar_mail_worker
  medir "revisar caché"           revisar_cache

  pm2 save
  printf '%s\n' "$RELEASE" > "$STATE_DIR/api-current-release.tmp"
  mv -f "$STATE_DIR/api-current-release.tmp" "$STATE_DIR/api-current-release"
  SWITCHED=0
  MAIL_SWITCHED=0
  podar_releases || echo "Aviso: no se pudieron podar releases viejos."

  resumen
}

# Solo al ejecutarlo; `source` (pruebas) carga las funciones sin desplegar.
if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; exit; fi
