#!/usr/bin/env bash
# Sets up Future Web AI on a new Ubuntu server (x86 or ARM). Safe to run again: it updates the app and keeps the settings.
#   curl -fsSL https://raw.githubusercontent.com/huzaifahafiz350-glitch/FUTURE-WEB-AI/HEAD/deployment/scripts/install-server.sh -o install.sh && bash install.sh
set -euo pipefail
repo=https://github.com/huzaifahafiz350-glitch/FUTURE-WEB-AI.git
dir="${FWAI_DIR:-$HOME/future-web-ai}"
say() { printf '\n\033[1;33m%s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }
[ "$(id -u)" != 0 ] || fail 'root দিয়ে চালাবেন না। ubuntu ইউজার দিয়ে চালান।'
command -v apt-get > /dev/null || fail 'এই স্ক্রিপ্ট শুধু Ubuntu সার্ভারের জন্য।'

# Reads one answer from the keyboard. "secret" hides it.
ask() { # variable, question, [secret]
  local value=''
  while [ -z "$value" ]; do
    printf '%s: ' "$2" > /dev/tty
    if [ "${3:-}" = secret ]; then IFS= read -rs value < /dev/tty; echo > /dev/tty; else IFS= read -r value < /dev/tty; fi
    value="$(printf %s "$value" | tr -d '[:space:]')"
  done
  printf -v "$1" %s "$value"
}

say '১/৫  সার্ভারের ফায়ারওয়াল ও Docker'
# Some cloud images (Oracle for example) refuse everything but SSH. Add the web ports right after the SSH rule, now and for later starts.
for port in 443 80; do
  rule="-p tcp -m state --state NEW -m tcp --dport $port -j ACCEPT"
  if [ -f /etc/iptables/rules.v4 ]; then
    grep -q -- "--dport $port -j ACCEPT" /etc/iptables/rules.v4 || sudo sed -i "/--dport 22 -j ACCEPT/a -A INPUT $rule" /etc/iptables/rules.v4
    # shellcheck disable=SC2086
    sudo iptables -C INPUT $rule 2> /dev/null || sudo iptables -I INPUT $rule
  fi
done
if ! command -v docker > /dev/null; then
  sudo apt-get update -qq
  sudo apt-get install -y -qq ca-certificates curl git openssl postgresql-client > /dev/null
  curl -fsSL https://get.docker.com | sudo sh > /dev/null
fi
sudo systemctl enable --now docker > /dev/null 2>&1 || true
docker() { sudo docker "$@"; }

# Building the website needs more memory than a 2 GB server has free.
if [ "$(awk '/MemTotal|SwapTotal/ {s += $2} END {print int(s / 1024)}' /proc/meminfo)" -lt 3800 ] && [ ! -e /swapfile ]; then
  sudo fallocate -l 3G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile > /dev/null && sudo swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab > /dev/null
fi

say '২/৫  অ্যাপের কোড'
if [ -d "$dir/.git" ]; then git -C "$dir" pull --ff-only -q; else git clone -q --depth 1 "$repo" "$dir"; fi
cd "$dir"

if [ ! -f .env ]; then
  say '৩/৫  সেটিংস (গোপন তথ্য লেখার সময় স্ক্রিনে কিছু দেখা যাবে না, এটাই স্বাভাবিক)'
  ip="$(curl -4fsS --max-time 10 https://checkip.amazonaws.com | tr -d '[:space:]')"
  [[ "$ip" =~ ^[0-9.]+$ ]] || fail 'সার্ভারের পাবলিক IP পাওয়া যায়নি।'
  domain="${FWAI_DOMAIN:-${ip//./-}.sslip.io}"
  ask ref 'Supabase project ref (যেমন abcdefghijklmnopqrst)'
  ask dbpass 'Supabase ডাটাবেস পাসওয়ার্ড' secret
  ask publishable 'Supabase publishable key (sb_publishable_...)'
  ask secret 'Supabase secret key (sb_secret_...)' secret
  ask gemini 'Gemini API key' secret
  [[ "$ref" =~ ^[a-z0-9]{20}$ ]] || fail 'Project ref ঠিক নয়। আবার চালান।'
  [[ "$secret" != sb_publishable_* && "$secret" != "$publishable" ]] || fail 'Secret key-এর জায়গায় publishable key দিয়েছেন। আবার চালান।'

  # The pooler host carries an index that Supabase picks, so try them.
  export PGPASSWORD="$dbpass" PGCONNECT_TIMEOUT=10
  region="${FWAI_REGION:-ap-south-1}"; host=''
  for i in 0 1 2; do
    h="aws-$i-$region.pooler.supabase.com"
    if psql "host=$h port=5432 user=postgres.$ref dbname=postgres sslmode=require" -XAtc 'select 1' > /dev/null 2>&1; then host="$h"; break; fi
  done
  unset PGPASSWORD
  [ -n "$host" ] || fail 'ডাটাবেসে ঢোকা যায়নি। পাসওয়ার্ড ও project ref মিলিয়ে আবার চালান।'
  enc="$(printf %s "$dbpass" | od -An -tx1 -v | tr -d ' \n' | sed 's/../%&/g')"
  db="postgresql://postgres.$ref:$enc@$host:5432/postgres?sslmode=require&uselibpqcompat=true"

  umask 077
  {
    echo 'NODE_ENV=production'
    echo "DATABASE_URL=$db"; echo "DIRECT_URL=$db"
    for k in ENCRYPTION_KEY APP_SECRET EDGE_PROXY_SECRET BACKUP_PASSPHRASE; do echo "$k=$(openssl rand -base64 32)"; done
    echo "API_DOMAIN=$domain"; echo "WEB_URL=https://$domain"; echo "PUBLIC_API_URL=https://$domain/api"
    echo 'TRUST_PROXY=1'
    echo 'AUTH_PROVIDER=supabase'; echo "SUPABASE_URL=https://$ref.supabase.co"; echo "SUPABASE_PUBLISHABLE_KEY=$publishable"; echo "SUPABASE_SECRET_KEY=$secret"
    echo 'AI_PROVIDER=gemini'; echo "GEMINI_API_KEY=$gemini"
    echo 'WHATSAPP_PROVIDER=baileys'
  } > .env.new
  mv .env.new .env
else
  say '৩/৫  আগের সেটিংস রাখা হলো (.env)'
fi

say '৪/৫  অ্যাপ তৈরি হচ্ছে। এতে কয়েক মিনিট লাগে, উইন্ডো বন্ধ করবেন না'
compose() { docker compose --env-file .env -f deployment/docker/compose.yml "$@"; }
compose up -d --build --remove-orphans
docker image prune -f > /dev/null; docker builder prune -f --keep-storage 2GB > /dev/null 2>&1 || true

say '৫/৫  যাচাই'
domain="$(sed -n 's/^API_DOMAIN=//p' .env)"
for _ in $(seq 1 30); do
  if curl -fsS --max-time 5 "https://$domain/ready" > /dev/null 2>&1; then
    say "সফল হয়েছে। ঠিকানা: https://$domain"
    echo "Supabase → Authentication → URL Configuration-এ এই দুটি বসান:"
    echo "  Site URL:      https://$domain"
    echo "  Redirect URL:  https://$domain/auth/callback**"
    echo "$dir/.env ফাইলের একটি কপি নিরাপদ জায়গায় রাখুন। কাউকে দেখাবেন না।"
    exit 0
  fi
  sleep 5
done
compose ps
fail "অ্যাপ চালু হয়েছে, কিন্তু https://$domain খুলছে না। VPS কোম্পানির ফায়ারওয়ালে 80 ও 443 পোর্ট খোলা আছে কি না দেখুন, তারপর আবার চালান।"
