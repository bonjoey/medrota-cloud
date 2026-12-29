#!/usr/bin/env bash
# ติดตั้งหรืออัปเดต Smart Nurse Shift บน Ubuntu หนึ่งเครื่อง รันซ้ำได้
#   sudo bash deploy/server/setup.sh            ติดตั้ง / อัปเดต
#   sudo bash deploy/server/setup.sh --new-db   กรอกที่อยู่ฐานข้อมูลใหม่
set -euo pipefail

normalize_db_url() {
  local url="$1"
  url="${url//[$' \t\r\n']/}"
  url="${url#[\"\']}"
  url="${url%[\"\']}"
  if [[ "$url" == *'['* || "$url" == *']'* ]]; then
    echo 'ยังมีวงเล็บ [ ] อยู่ในที่อยู่ ให้แทน [YOUR-PASSWORD] ด้วยรหัส รวมวงเล็บ' >&2
    return 1
  fi
  if [[ ! "$url" =~ ^postgres(ql)?://[^:/@]+:[^:/@?#\$\']+@[^:/@]+:(5432|6543)/[A-Za-z0-9_]+(\?[A-Za-z0-9_=\&.-]*)?$ ]]; then
    echo 'รูปแบบไม่ถูก ต้องเป็น postgresql://ชื่อ:รหัส@โฮสต์:5432/postgres และรหัสมีแค่ตัวอักษรกับตัวเลข' >&2
    return 1
  fi
  local params='connection_limit=10'
  [[ "$url" == *:6543/* ]] && params='pgbouncer=true&connection_limit=5'
  if [[ "$url" != *connection_limit=* ]]; then
    if [[ "$url" == *\?* ]]; then url="${url}&${params}"; else url="${url}?${params}"; fi
  fi
  printf '%s' "$url"
}

read_env() { [[ -f .env ]] && sed -n "s/^$1='\(.*\)'$/\1/p" .env | tail -1 || true; }

main() {
  [[ $EUID -eq 0 ]] || { echo 'ให้รันด้วย sudo'; exit 1; }
  cd "$(dirname "$(readlink -f "$0")")"

  if ! docker compose version >/dev/null 2>&1; then
    echo '== 1/5 ติดตั้ง Docker'
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io docker-compose-v2 docker-buildx >/dev/null
    systemctl enable --now docker
  fi

  echo '== 2/5 หาที่อยู่ของเครื่องนี้'
  local ip domain
  ip="$(curl -fsS -m 5 -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip 2>/dev/null || curl -fsS -m 10 https://api.ipify.org)"
  [[ "$ip" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || { echo 'หา External IP ไม่ได้ เครื่องนี้ต้องมี External IPv4'; exit 1; }
  domain="${SITE_DOMAIN:-${ip//./-}.sslip.io}"

  local db access refresh token raw
  db="$(read_env DATABASE_URL)"
  access="$(read_env JWT_ACCESS_SECRET)"; access="${access:-$(openssl rand -hex 32)}"
  refresh="$(read_env JWT_REFRESH_SECRET)"; refresh="${refresh:-$(openssl rand -hex 32)}"
  token="$(read_env AI_SERVICE_TOKEN)"; token="${token:-$(openssl rand -hex 32)}"
  [[ "${1:-}" == '--new-db' ]] && db=''
  until [[ -n "$db" ]]; do
    echo 'วางที่อยู่ฐานข้อมูล Supabase (Session pooler) แล้วกด Enter หน้าจอจะไม่แสดงตัวอักษร:'
    IFS= read -rs raw || { echo 'ไม่ได้รับที่อยู่'; exit 1; }
    db="$(normalize_db_url "$raw")" || db=''
    raw=''
  done

  (umask 077; cat > .env <<ENV
SITE_DOMAIN='$domain'
DATABASE_URL='$db'
JWT_ACCESS_SECRET='$access'
JWT_REFRESH_SECRET='$refresh'
AI_SERVICE_TOKEN='$token'
ENV
  )
  chmod 600 .env

  echo '== 3/5 สร้างโปรแกรม (ครั้งแรกใช้เวลาหลายนาที)'
  docker compose build

  echo '== 4/5 ตรวจฐานข้อมูล'
  if ! docker compose run --rm --no-deps -T api npx prisma migrate status; then
    echo
    echo 'ฐานข้อมูลยังไม่พร้อม: ถ้าเห็น P1000 คือรหัสผิด ให้รันใหม่ด้วย  sudo bash deploy/server/setup.sh --new-db'
    echo 'ถ้าบอกว่า migration ยังไม่ได้ใช้ ให้รัน Deploy database ใน GitHub Actions ก่อน (เลือก none)'
    exit 1
  fi

  echo '== 5/5 เปิดระบบ'
  docker compose up -d --remove-orphans
  local code=''
  for _ in $(seq 1 40); do
    code="$(curl -s -o /dev/null -m 10 -w '%{http_code}' -X POST "https://$domain/api/v1/auth/login" || true)"
    [[ "$code" == 400 ]] && break
    sleep 5
  done
  if [[ "$code" == 400 ]]; then
    echo; echo "พร้อมใช้งาน: https://$domain"
  else
    echo; echo "ยังเปิดไม่ได้ (รหัส ${code:-ไม่มี}) ตรวจว่า VM อนุญาต HTTP และ HTTPS แล้วดู log:"
    echo '  cd deploy/server && sudo docker compose logs --tail 40 caddy api'
    exit 1
  fi
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
