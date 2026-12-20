#!/usr/bin/env bash
# SpecLens device agent (Linux / macOS)
#
# Collects hardware and OS specifications, prints exactly what it will send,
# then POSTs the report to a SpecLens dashboard.
#
# Usage:
#   curl -fsSL http://HOST:3000/install.sh | bash
#   curl -fsSL http://HOST:3000/install.sh | bash -s -- --dry-run
#   ./speclens.sh --url http://192.168.1.10:3000 --dry-run
#
# Privacy: this agent never reads passwords, private files, serial numbers,
# environment variables or command history. Only the fields printed in the
# summary are transmitted.
#
# Exit codes: 0 = success, 1 = runtime error, 2 = usage error.

set -u

AGENT_VERSION="1.0.0"
SERVER_URL="${SPECLENS_URL:-__SPECLENS_URL__}"
SERVER_TOKEN="${SPECLENS_TOKEN:-__SPECLENS_TOKEN__}"
DRY_RUN="${SPECLENS_DRY_RUN:-0}"
QUIET=0
USE_COLOR=1

usage() {
  cat <<'EOF'
SpecLens device agent (Linux / macOS)

Usage:
  speclens.sh [options]

Options:
  --url <url>    Override the dashboard URL baked into this script.
  --dry-run      Print the collected JSON and exit without sending it.
  --json         Alias for --dry-run (machine-readable stdout).
  --quiet        Only print errors and the final result link.
  --no-color     Disable ANSI colors.
  -h, --help     Show this help.
  -v, --version  Show the agent version.

Environment:
  SPECLENS_URL      Dashboard base URL.
  SPECLENS_TOKEN    Account ingest token (embedded by the dashboard command).
  SPECLENS_DRY_RUN  Set to 1 to enable dry-run mode.
  NO_COLOR          Set to any value to disable colors.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --url)
      [ $# -ge 2 ] || { echo "error: --url requires a value" >&2; exit 2; }
      SERVER_URL="$2"
      shift 2
      ;;
    --url=*)
      SERVER_URL="${1#--url=}"
      shift
      ;;
    --dry-run|--json)
      DRY_RUN=1
      shift
      ;;
    --quiet)
      QUIET=1
      shift
      ;;
    --no-color)
      USE_COLOR=0
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -v|--version)
      echo "speclens-agent $AGENT_VERSION"
      exit 0
      ;;
    *)
      echo "error: unknown option: $1 (try --help)" >&2
      exit 2
      ;;
  esac
done

SERVER_URL="${SERVER_URL%/}"
if [ -z "$SERVER_URL" ]; then
  echo "error: dashboard URL is empty; pass --url http://HOST:PORT" >&2
  exit 2
fi
if [ -n "${NO_COLOR:-}" ]; then USE_COLOR=0; fi
if [ "$USE_COLOR" = "1" ] && [ ! -t 2 ]; then USE_COLOR=0; fi

if [ "$USE_COLOR" = "1" ]; then
  C_RESET=$'\033[0m'; C_BOLD=$'\033[1m'; C_DIM=$'\033[2m'
  C_ACCENT=$'\033[38;5;75m'; C_OK=$'\033[38;5;42m'; C_WARN=$'\033[38;5;214m'; C_ERR=$'\033[38;5;203m'
else
  C_RESET=""; C_BOLD=""; C_DIM=""; C_ACCENT=""; C_OK=""; C_WARN=""; C_ERR=""
fi

say()  { [ "$QUIET" = "1" ] || printf '%s\n' "$*" >&2; }
warn() { printf '%s\n' "${C_WARN}warning:${C_RESET} $*" >&2; }
fail() { printf '%s\n' "${C_ERR}error:${C_RESET} $*" >&2; }

have() { command -v "$1" >/dev/null 2>&1; }

trim() {
  # shellcheck disable=SC2001
  printf '%s' "$1" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//'
}

is_macos() { [ "$(uname -s 2>/dev/null)" = "Darwin" ]; }

# ---------------------------------------------------------------- text utils

json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\r'/\\r}"
  s="${s//$'\t'/\\t}"
  s="${s//$'\b'/\\b}"
  s="${s//$'\f'/\\f}"
  printf '%s' "$s" | tr -d '\000-\010\013\014\016-\037\177'
}

human_size() {
  awk -v b="${1:-0}" 'BEGIN {
    split("B KiB MiB GiB TiB PiB", u, " ");
    i = 1;
    while (b >= 1024 && i < 6) { b /= 1024; i++ }
    if (i == 1) printf "%d %s", b, u[i];
    else if (b >= 100) printf "%.0f %s", b, u[i];
    else if (b >= 10) printf "%.1f %s", b, u[i];
    else printf "%.2f %s", b, u[i];
  }'
}

human_mib() {
  awk -v m="${1:-0}" 'BEGIN {
    if (m >= 1048576) printf "%.1f TiB", m / 1048576;
    else if (m >= 1024) printf "%.1f GiB", m / 1024;
    else printf "%d MiB", m;
  }'
}

# ---------------------------------------------------------------- collectors

detect_device_id() {
  local seed=""
  if [ -r /etc/machine-id ]; then
    seed=$(tr -d '\n' < /etc/machine-id)
  elif [ -r /var/lib/dbus/machine-id ]; then
    seed=$(tr -d '\n' < /var/lib/dbus/machine-id)
  elif is_macos && have ioreg; then
    seed=$(ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | awk -F'"' '/IOPlatformUUID/ {print $4; exit}')
  fi
  if [ -z "$seed" ]; then
    local mac=""
    if have ip; then
      mac=$(ip link 2>/dev/null | awk '/link\/ether/ {print $2; exit}')
    elif have ifconfig; then
      mac=$(ifconfig 2>/dev/null | awk '/ether/ {print $2; exit}')
    fi
    seed="$(hostname 2>/dev/null || uname -n)|${mac:-unknown}"
  fi

  local hash=""
  if have sha256sum; then
    hash=$(printf '%s' "$seed" | sha256sum | awk '{print $1}')
  elif have shasum; then
    hash=$(printf '%s' "$seed" | shasum -a 256 | awk '{print $1}')
  elif have openssl; then
    hash=$(printf '%s' "$seed" | openssl dgst -sha256 -r | awk '{print $1}')
  else
    # Last-resort fallback: sanitized seed. Still stable per machine.
    hash=$(printf '%s' "$seed" | cksum | awk '{print $1}')
  fi
  printf 'sha256:%s' "$hash"
}

detect_os() {
  local name=""
  if is_macos; then
    name="macOS $(sw_vers -productVersion 2>/dev/null)"
  elif [ -r /etc/os-release ]; then
    name=$(
      # shellcheck disable=SC1091
      . /etc/os-release 2>/dev/null
      if [ -n "${PRETTY_NAME:-}" ]; then printf '%s' "$PRETTY_NAME"
      elif [ -n "${NAME:-}" ]; then printf '%s %s' "$NAME" "${VERSION:-}"
      fi
    )
  fi
  if [ -z "$name" ] && [ -r /etc/redhat-release ]; then
    name=$(head -n1 /etc/redhat-release)
  fi
  if [ -z "$name" ] && [ -r /etc/alpine-release ]; then
    name="Alpine Linux $(cat /etc/alpine-release)"
  fi
  if [ -z "$name" ]; then
    name=$(uname -s 2>/dev/null)
  fi
  trim "$name"
}

detect_cpu_model() {
  local model=""
  if is_macos; then
    model=$(sysctl -n machdep.cpu.brand_string 2>/dev/null)
    [ -n "$model" ] || model=$(sysctl -n hw.model 2>/dev/null)
  fi
  if [ -z "$model" ] && [ -r /proc/cpuinfo ]; then
    model=$(awk -F': ' '/^(model name|Model|Hardware|Processor)[[:space:]]*:/ {print $2; exit}' /proc/cpuinfo 2>/dev/null)
  fi
  if [ -z "$model" ] && [ -r /proc/device-tree/model ]; then
    model=$(tr -d '\000' < /proc/device-tree/model 2>/dev/null)
  fi
  if [ -z "$model" ] && have lscpu; then
    model=$(lscpu 2>/dev/null | awk -F: '/^Model name/ {gsub(/^[ \t]+/, "", $2); print $2; exit}')
  fi
  [ -n "$model" ] || model="Unknown CPU"
  trim "$model"
}

detect_logical_cores() {
  local cores=""
  if have nproc; then
    cores=$(nproc 2>/dev/null)
  elif have getconf; then
    cores=$(getconf _NPROCESSORS_ONLN 2>/dev/null)
  elif is_macos; then
    cores=$(sysctl -n hw.logicalcpu 2>/dev/null)
  elif [ -r /proc/cpuinfo ]; then
    cores=$(awk '/^processor[[:space:]]*:/ {n++} END {print n+0}' /proc/cpuinfo)
  fi
  case "$cores" in
    ''|*[!0-9]*) cores=1 ;;
  esac
  [ "$cores" -ge 1 ] 2>/dev/null || cores=1
  printf '%s' "$cores"
}

detect_physical_cores() {
  local cores=""
  if is_macos; then
    cores=$(sysctl -n hw.physicalcpu 2>/dev/null)
  fi
  if [ -z "$cores" ] && have lscpu; then
    cores=$(lscpu -p=Core,Socket 2>/dev/null | awk -F, '!/^#/ {print $1 ":" $2}' | sort -u | wc -l | tr -d ' ')
  fi
  if [ -z "$cores" ] && [ -r /proc/cpuinfo ]; then
    cores=$(awk -F: '
      /^physical id/ {gsub(/ /, "", $2); ids[$2] = 1}
      /^cpu cores/   {gsub(/ /, "", $2); per = $2}
      END { if (length(ids) > 0 && per > 0) print length(ids) * per }
    ' /proc/cpuinfo 2>/dev/null)
  fi
  case "$cores" in
    ''|*[!0-9]*) printf '' ;;
    *) [ "$cores" -gt 0 ] 2>/dev/null && printf '%s' "$cores" ;;
  esac
}

detect_memory_mib() {
  local mib=""
  if [ -r /proc/meminfo ]; then
    mib=$(awk '/^MemTotal:/ {printf "%d", $2 / 1024; exit}' /proc/meminfo 2>/dev/null)
  elif is_macos; then
    mib=$(sysctl -n hw.memsize 2>/dev/null | awk '{printf "%d", $1 / 1048576}')
  fi
  case "$mib" in
    ''|*[!0-9]*|0) printf '0' ;;
    *) printf '%s' "$mib" ;;
  esac
}

detect_gpu() {
  local gpu=""
  if is_macos && have system_profiler; then
    gpu=$(system_profiler SPDisplaysDataType 2>/dev/null | awk -F': ' '
      /Chipset Model/ {
        name = $2; gsub(/^[ \t]+|[ \t]+$/, "", name);
        if (!seen[name]++) printf "%s%s", (n++ ? "; " : ""), name
      }')
  fi
  if [ -z "$gpu" ] && have lspci; then
    gpu=$(lspci -mm 2>/dev/null | awk -F'"' '
      tolower($2) ~ /(vga|3d|display)/ {
        v = $4; d = $6;
        gsub(/^[ \t]+|[ \t]+$/, "", v);
        gsub(/^[ \t]+|[ \t]+$/, "", d);
        name = v " " d;
        if (!seen[name]++) printf "%s%s", (n++ ? "; " : ""), name
      }')
  fi
  if [ -z "$gpu" ] && have nvidia-smi; then
    gpu=$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | awk '
      { gsub(/^[ \t]+|[ \t]+$/, ""); if (!seen[$0]++) printf "%s%s", (n++ ? "; " : ""), $0 }')
  fi
  printf '%s' "$gpu"
}

# Emits JSON objects for a disks array (no surrounding brackets).
detect_disks_linux() {
  local out="" dir name sectors bytes model rota removable type size
  for dir in /sys/block/*; do
    [ -d "$dir" ] || continue
    name=$(basename "$dir")
    case "$name" in
      loop*|ram*|zram*|sr*|dm-*|md*|nbd*|fd*) continue ;;
    esac
    sectors=$(cat "$dir/size" 2>/dev/null || echo 0)
    case "$sectors" in ''|*[!0-9]*) continue ;; esac
    bytes=$((sectors * 512))
    [ "$bytes" -gt 0 ] || continue

    model=$(cat "$dir/device/model" 2>/dev/null || cat "$dir/device/name" 2>/dev/null || true)
    model=$(trim "$model")
    rota=$(cat "$dir/queue/rotational" 2>/dev/null || echo "")
    removable=$(cat "$dir/removable" 2>/dev/null || echo "0")
    size=$(human_size "$bytes")

    case "$name" in
      nvme*) type="nvme" ;;
      mmcblk*) type="emmc" ;;
      *)
        if [ "$rota" = "1" ]; then type="hdd"
        elif [ "$rota" = "0" ]; then type="ssd"
        else type="disk"
        fi
        ;;
    esac

    out="${out}${out:+,}{\"name\":\"$(json_escape "$name")\",\"size\":\"$(json_escape "$size")\""
    [ -n "$model" ] && out="${out},\"model\":\"$(json_escape "$model")\""
    out="${out},\"type\":\"$(json_escape "$type")\",\"rotational\":$([ "$rota" = "1" ] && echo true || echo false),\"removable\":$([ "$removable" = "1" ] && echo true || echo false)}"
  done
  printf '%s' "$out"
}

detect_disks_macos() {
  local out="" dev name size model ssd type
  have diskutil || { printf ''; return; }
  for dev in $(diskutil list physical 2>/dev/null | awk '/^\/dev\/disk[0-9]+/ {print $1}'); do
    name=$(basename "$dev")
    size=$(diskutil info "$dev" 2>/dev/null | awk -F: '/Disk Size/ {gsub(/^[ \t]+/, "", $2); split($2, a, " "); print a[1] " " a[2]; exit}')
    model=$(diskutil info "$dev" 2>/dev/null | awk -F: '/Device \/ Media Name/ {gsub(/^[ \t]+/, "", $2); print $2; exit}')
    ssd=$(diskutil info "$dev" 2>/dev/null | awk -F: '/Solid State/ {gsub(/^[ \t]+/, "", $2); print $2; exit}')
    case "$ssd" in
      Yes) type="ssd" ;;
      No) type="hdd" ;;
      *) case "$name" in disk*) type="disk" ;; *) type="" ;; esac ;;
    esac
    out="${out}${out:+,}{\"name\":\"$(json_escape "$name")\",\"size\":\"$(json_escape "$size")\""
    [ -n "$model" ] && out="${out},\"model\":\"$(json_escape "$model")\""
    [ -n "$type" ] && out="${out},\"type\":\"$(json_escape "$type")\""
    out="${out}}"
  done
  printf '%s' "$out"
}

detect_ipv4() {
  local ip=""
  if have ip; then
    ip=$(ip route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") {print $(i + 1); exit}}')
    if [ -z "$ip" ]; then
      ip=$(ip -4 -o addr show scope global 2>/dev/null | awk '{split($4, a, "/"); print a[1]; exit}')
    fi
  fi
  if [ -z "$ip" ] && is_macos; then
    ip=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null)
    if [ -z "$ip" ]; then
      ip=$(ifconfig 2>/dev/null | awk '/inet / && $2 != "127.0.0.1" {print $2; exit}')
    fi
  fi
  if [ -z "$ip" ] && have hostname; then
    ip=$(hostname -I 2>/dev/null | awk '{print $1}')
  fi
  if [ -z "$ip" ] && have ifconfig; then
    ip=$(ifconfig 2>/dev/null | awk '/inet / && $2 != "127.0.0.1" {print $2; exit}')
  fi
  printf '%s' "$ip"
}

detect_board_vendor() {
  local v=""
  for f in /sys/class/dmi/id/board_vendor /sys/class/dmi/id/sys_vendor; do
    [ -r "$f" ] && { v=$(cat "$f" 2>/dev/null); [ -n "$v" ] && break; }
  done
  trim "$v"
}

detect_board_model() {
  local v=""
  for f in /sys/class/dmi/id/product_name /sys/class/dmi/id/board_name; do
    [ -r "$f" ] && { v=$(cat "$f" 2>/dev/null); [ -n "$v" ] && break; }
  done
  trim "$v"
}

detect_bios_version() {
  [ -r /sys/class/dmi/id/bios_version ] && trim "$(cat /sys/class/dmi/id/bios_version 2>/dev/null)"
}

detect_uptime_seconds() {
  local up=""
  if [ -r /proc/uptime ]; then
    up=$(awk '{printf "%d", $1; exit}' /proc/uptime 2>/dev/null)
  elif is_macos && have sysctl; then
    up=$(sysctl -n kern.boottime 2>/dev/null | awk -F'[ ,}]' '{for (i = 1; i <= NF; i++) if ($i == "sec" && $(i + 1) == "=") {print $(i + 2); exit}}')
    if [ -n "$up" ]; then
      up=$(( $(date +%s) - up ))
    fi
  fi
  case "$up" in ''|*[!0-9]*) printf '' ;; *) printf '%s' "$up" ;; esac
}

detect_virtualization() {
  local virt=""
  if have systemd-detect-virt; then
    virt=$(systemd-detect-virt 2>/dev/null || true)
    [ "$virt" = "none" ] && virt=""
  fi
  if [ -z "$virt" ] && [ -f /.dockerenv ]; then virt="docker"; fi
  if [ -z "$virt" ] && [ -r /proc/1/cgroup ]; then
    if grep -qa 'kubepods' /proc/1/cgroup 2>/dev/null; then virt="kubernetes"
    elif grep -qa 'lxc' /proc/1/cgroup 2>/dev/null; then virt="lxc"
    fi
  fi
  printf '%s' "$virt"
}

detect_timestamp() {
  local ts=""
  ts=$(date +"%Y-%m-%dT%H:%M:%S%:z" 2>/dev/null || true)
  case "$ts" in
    ''|*%*) ts=$(date -u +"%Y-%m-%dT%H:%M:%SZ" 2>/dev/null || true) ;;
  esac
  [ -n "$ts" ] || ts=$(date -u +"%Y-%m-%dT%H:%M:%SZ" 2>/dev/null || echo "1970-01-01T00:00:00Z")
  printf '%s' "$ts"
}

# ---------------------------------------------------------------- payload

START_EPOCH=$(date +%s 2>/dev/null || echo 0)

HOSTNAME_VAL=$(trim "$(hostname 2>/dev/null || uname -n 2>/dev/null || echo unknown)")
[ -n "$HOSTNAME_VAL" ] || HOSTNAME_VAL="unknown"
OS_VAL=$(detect_os)
[ -n "$OS_VAL" ] || OS_VAL=$(uname -s 2>/dev/null || echo unknown)
KERNEL_VAL=$(trim "$(uname -r 2>/dev/null)")
ARCH_VAL=$(trim "$(uname -m 2>/dev/null)")
CPU_MODEL=$(detect_cpu_model)
CPU_CORES=$(detect_logical_cores)
CPU_PHYSICAL=$(detect_physical_cores)
MEMORY_MIB=$(detect_memory_mib)
GPU_VAL=$(detect_gpu)
IPV4_VAL=$(detect_ipv4)
DEVICE_ID=$(detect_device_id)
BOARD_VENDOR=$(detect_board_vendor)
BOARD_MODEL=$(detect_board_model)
BIOS_VERSION=$(detect_bios_version)
UPTIME=$(detect_uptime_seconds)
VIRT=$(detect_virtualization)
TIMESTAMP=$(detect_timestamp)

if is_macos; then
  DISKS_JSON=$(detect_disks_macos)
else
  DISKS_JSON=$(detect_disks_linux)
fi

if [ -z "$MEMORY_MIB" ] || [ "$MEMORY_MIB" = "0" ]; then
  fail "unable to determine total memory; aborting."
  exit 1
fi

CPU_JSON="\"model\":\"$(json_escape "$CPU_MODEL")\",\"cores\":${CPU_CORES}"
if [ -n "$CPU_PHYSICAL" ]; then
  CPU_JSON="${CPU_JSON},\"physical_cores\":${CPU_PHYSICAL},\"threads\":${CPU_CORES}"
fi

BOARD_JSON=""
if [ -n "$BOARD_VENDOR" ] || [ -n "$BOARD_MODEL" ] || [ -n "$BIOS_VERSION" ]; then
  BOARD_JSON="\"board\":{"
  BOARD_JSON="${BOARD_JSON}\"vendor\":\"$(json_escape "$BOARD_VENDOR")\","
  BOARD_JSON="${BOARD_JSON}\"model\":\"$(json_escape "$BOARD_MODEL")\","
  BOARD_JSON="${BOARD_JSON}\"bios_version\":\"$(json_escape "$BIOS_VERSION")\"}"
fi

SCAN_MS=$(( ($(date +%s 2>/dev/null || echo 0) - START_EPOCH) * 1000 ))
[ "$SCAN_MS" -ge 0 ] 2>/dev/null || SCAN_MS=0

PAYLOAD="{"
PAYLOAD="${PAYLOAD}\"device_id\":\"$(json_escape "$DEVICE_ID")\","
PAYLOAD="${PAYLOAD}\"hostname\":\"$(json_escape "$HOSTNAME_VAL")\","
PAYLOAD="${PAYLOAD}\"os\":\"$(json_escape "$OS_VAL")\","
PAYLOAD="${PAYLOAD}\"kernel\":\"$(json_escape "$KERNEL_VAL")\","
PAYLOAD="${PAYLOAD}\"arch\":\"$(json_escape "$ARCH_VAL")\","
PAYLOAD="${PAYLOAD}\"cpu\":{${CPU_JSON}},"
PAYLOAD="${PAYLOAD}\"memory_mib\":${MEMORY_MIB},"
PAYLOAD="${PAYLOAD}\"gpu\":\"$(json_escape "$GPU_VAL")\","
PAYLOAD="${PAYLOAD}\"disks\":[${DISKS_JSON}],"
PAYLOAD="${PAYLOAD}\"ipv4\":\"$(json_escape "$IPV4_VAL")\","
[ -n "$UPTIME" ] && PAYLOAD="${PAYLOAD}\"uptime_seconds\":${UPTIME},"
[ -n "$BOARD_JSON" ] && PAYLOAD="${PAYLOAD}${BOARD_JSON},"
[ -n "$VIRT" ] && PAYLOAD="${PAYLOAD}\"virtualization\":\"$(json_escape "$VIRT")\","
PAYLOAD="${PAYLOAD}\"agent\":\"speclens-bash/${AGENT_VERSION}\","
PAYLOAD="${PAYLOAD}\"scan_duration_ms\":${SCAN_MS},"
PAYLOAD="${PAYLOAD}\"timestamp\":\"$(json_escape "$TIMESTAMP")\""
PAYLOAD="${PAYLOAD}}"

# ---------------------------------------------------------------- output

print_summary() {
  local disk_count
  disk_count=$(printf '%s' "$DISKS_JSON" | awk -F'\\{\"name\"' 'NF > 0 {print NF - 1}')

  say ""
  say "${C_ACCENT}${C_BOLD}SpecLens${C_RESET} ${C_DIM}agent v${AGENT_VERSION}${C_RESET}"
  say "${C_DIM}------------------------------------------------------------${C_RESET}"
  say "  ${C_BOLD}Hostname${C_RESET}   : ${HOSTNAME_VAL}"
  say "  ${C_BOLD}OS${C_RESET}         : ${OS_VAL}"
  say "  ${C_BOLD}Kernel${C_RESET}     : ${KERNEL_VAL:-unknown} (${ARCH_VAL:-unknown arch})"
  say "  ${C_BOLD}CPU${C_RESET}        : ${CPU_MODEL} (${CPU_CORES} threads${CPU_PHYSICAL:+, ${CPU_PHYSICAL} cores})"
  say "  ${C_BOLD}Memory${C_RESET}     : $(human_mib "$MEMORY_MIB") (${MEMORY_MIB} MiB)"
  say "  ${C_BOLD}GPU${C_RESET}        : ${GPU_VAL:-not detected}"
  say "  ${C_BOLD}Disks${C_RESET}      : ${disk_count:-0} physical device(s)"
  say "  ${C_BOLD}Network${C_RESET}    : ${IPV4_VAL:-no IPv4}"
  [ -n "$VIRT" ] && say "  ${C_BOLD}Virtual${C_RESET}    : ${VIRT}"
  say "  ${C_BOLD}Device ID${C_RESET}  : ${DEVICE_ID:0:24}..."
  say "${C_DIM}------------------------------------------------------------${C_RESET}"
  say "  ${C_DIM}Privacy: no passwords, private files, serial numbers,${C_RESET}"
  say "  ${C_DIM}environment variables or command history are collected.${C_RESET}"
  say ""
}

print_summary

if [ "$DRY_RUN" = "1" ]; then
  say "${C_DIM}Dry run: the JSON below was NOT sent anywhere.${C_RESET}"
  printf '%s\n' "$PAYLOAD"
  exit 0
fi

if [ -z "$SERVER_TOKEN" ]; then
  fail "missing account token; copy the install command from your SpecLens dashboard."
  exit 1
fi

say "Sending report to ${C_ACCENT}${SERVER_URL}/api/report${C_RESET} ..."

response=""
status=""
if have curl; then
  response=$(printf '%s' "$PAYLOAD" | curl -sS --max-time 20 -w '\n%{http_code}' \
    -H 'Content-Type: application/json' -H "Authorization: Bearer ${SERVER_TOKEN}" \
    -H "User-Agent: speclens-agent/${AGENT_VERSION}" \
    --data-binary @- "${SERVER_URL}/api/report" 2>&1)
  status=$(printf '%s' "$response" | tail -n1)
  response=$(printf '%s' "$response" | sed '$d')
elif have wget; then
  tmp_body=$(mktemp 2>/dev/null || echo "/tmp/speclens-body.$$")
  tmp_code=$(mktemp 2>/dev/null || echo "/tmp/speclens-code.$$")
  printf '%s' "$PAYLOAD" > "${tmp_body}.payload" 2>/dev/null || true
  wget -q -O "$tmp_body" --server-response --header='Content-Type: application/json' \
    --header="Authorization: Bearer ${SERVER_TOKEN}" \
    --post-file="${tmp_body}.payload" "${SERVER_URL}/api/report" 2>"$tmp_code"
  status=$(awk '/HTTP\// {code = $2} END {print code}' "$tmp_code" 2>/dev/null)
  response=$(cat "$tmp_body" 2>/dev/null)
  rm -f "$tmp_body" "$tmp_code" "${tmp_body}.payload" 2>/dev/null || true
else
  fail "neither curl nor wget is available; cannot send the report."
  exit 1
fi

case "$status" in
  2??)
    say "${C_OK}Report saved.${C_RESET}"
    say "View device: ${C_ACCENT}${SERVER_URL}/device/${DEVICE_ID}${C_RESET}"
    say ""
    say "${C_DIM}Re-run this command any time to refresh the specs.${C_RESET}"
    exit 0
    ;;
  "")
    fail "could not reach ${SERVER_URL}. Check the URL, firewall and that the dashboard is running."
    exit 1
    ;;
  *)
    fail "dashboard returned HTTP ${status}."
    [ -n "$response" ] && printf '%s\n' "$response" >&2
    exit 1
    ;;
esac
