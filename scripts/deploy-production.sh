#!/usr/bin/env bash
# Deploy de hallazgos-api (versionado en Git; ~/scripts/hallazgos-api.sh en el
# VPS puede delegar aquí igual que hallazgos-ui.sh delega a deploy-production.sh).
#
# Todo vive dentro de funciones y main se llama en la última línea:
# bash termina de leer el archivo antes de ejecutar, así que si `git`
# actualiza este mismo script a mitad del deploy no se rompe la ejecución.

APP_DIR="$HOME/hallazgos-api"
PM2_NAME="api-comp"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:${PORT:-4000}/api/v1/health}"
LOG_DIR="$HOME/deploy-logs"
LOG_FILE="$LOG_DIR/hallazgos-api-$(date +%Y%m%d-%H%M%S).log"
LOCK_FILE="/tmp/hallazgos-api-deploy.lock"

declare -a NOMBRES=()
declare -a TIEMPOS=()
PASO="inicio"
COMMIT_ANTES=""
COMMIT_DESPUES=""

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
  git fetch --prune origin
  COMMIT_ANTES=$(git rev-parse HEAD)
  git reset --hard '@{u}'
  COMMIT_DESPUES=$(git rev-parse HEAD)
  echo "Commit: ${COMMIT_ANTES:0:7} → ${COMMIT_DESPUES:0:7}"
  git log --oneline "$COMMIT_ANTES..$COMMIT_DESPUES" | head -20 || true
}

revisar_lockfile() {
  local cambios
  cambios=$(git diff --name-only "$COMMIT_ANTES" "$COMMIT_DESPUES")
  if grep -qx 'package.json' <<<"$cambios" && ! grep -qx 'pnpm-lock.yaml' <<<"$cambios"; then
    echo "⚠ package.json cambió pero pnpm-lock.yaml no. ¿Se quedó sin commitear el lockfile?" >&2
  else
    echo "Lockfile OK"
  fi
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
  if [ ! -f dist/main.js ]; then
    echo "El build terminó pero no generó dist/main.js" >&2
    return 1
  fi
}

# Las migraciones corren aquí de forma única (migrationsRun=false en prod),
# evitando carreras entre las instancias PM2 en clúster.
correr_migraciones() {
  pnpm migration:run:prod
}

arrancar_mail_worker() {
  if [ -f infra/mail/after-deploy.sh ]; then
    install -m 700 infra/mail/after-deploy.sh "$HOME/comportarte-messaging/after-deploy.sh"
    install -m 600 infra/mail/provision-observe.py "$HOME/comportarte-messaging/provision-observe.py"
  fi
  bash "$HOME/comportarte-messaging/after-deploy.sh"
}

recargar() {
  pm2 startOrReload ecosystem.config.js --only "$PM2_NAME" --update-env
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
  echo "Desplegado: $(git log -1 --format='%h %s')"
  echo "Log: $LOG_FILE"
}

main() {
  set -Eeuo pipefail

  mkdir -p "$LOG_DIR"
  exec > >(tee -a "$LOG_FILE") 2>&1

  exec 9> "$LOCK_FILE"
  if ! flock -n 9; then
    echo "Ya hay un deploy en curso." >&2
    exit 1
  fi

  export COREPACK_ENABLE_DOWNLOAD_PROMPT=0

  trap 'rc=$?; if [ "$BASHPID" = "$$" ]; then echo; echo "✗ Falló el paso \"$PASO\" (código $rc). Log completo: $LOG_FILE" >&2; fi' ERR

  cd "$APP_DIR"

  medir "actualizar código"       actualizar_codigo
  medir "verificar versiones"     verificar_versiones
  medir "revisar lockfile"        revisar_lockfile
  medir "pnpm install"            instalar
  medir "verificar dependencias"  verificar_dependencias
  medir "pnpm build"              compilar
  medir "migraciones BD"          correr_migraciones
  medir "pm2 reload"              recargar
  medir "health check"            esperar_health
  medir "mail worker"             arrancar_mail_worker
  medir "revisar caché"           revisar_cache

  resumen
}

main "$@"; exit
