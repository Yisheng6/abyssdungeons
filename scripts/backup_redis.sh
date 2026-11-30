#!/bin/bash
# 深渊地城每日备份
#   ① Redis（账号/存档/排行榜/聊天/快照）：系统盘 /var/lib/redis → 数据盘 /mnt/data/backup/redis
#   ② 文件型数据（邮件/台账/离线会话等）：/mnt/data/abyssdungeons/data → 同包归档
#   ③ 异盘副本：最新备份再拷一份到系统盘 /root/backup（防数据盘整盘损坏）
# 保留策略：数据盘 14 天，系统盘 7 天
set -e

DATE=$(date +%Y%m%d_%H%M%S)
DEST="/mnt/data/backup/redis/$DATE"
APP_DIR="/mnt/data/abyssdungeons"
OFFSITE="/root/backup"
mkdir -p "$DEST" "$OFFSITE"

# ─── ① Redis：先落盘再拷贝，保证一致性 ───
redis-cli SAVE > /dev/null 2>&1 || true
cp -p /var/lib/redis/dump.rdb "$DEST/dump.rdb"
cp -rp /var/lib/redis/appendonlydir "$DEST/appendonlydir" 2>/dev/null || true
cp -p /var/lib/redis/appendonly.aof "$DEST/appendonly.aof" 2>/dev/null || true

# ─── ② 文件型业务数据（mails.json / mail-sent.json / offline-sessions.json 等）───
if [ -d "$APP_DIR/data" ]; then
  tar czf "$DEST/gamedata.tar.gz" -C "$APP_DIR" data 2>/dev/null || true
fi

tar czf "/mnt/data/backup/redis/redis_$DATE.tar.gz" -C "$DEST" .
rm -rf "$DEST"

# ─── ③ 异盘副本（系统盘），只留最新 7 份 ───
cp -p "/mnt/data/backup/redis/redis_$DATE.tar.gz" "$OFFSITE/"
find "$OFFSITE" -name "redis_*.tar.gz" -mtime +7 -delete

# 数据盘保留最近 14 天
find /mnt/data/backup/redis -name "redis_*.tar.gz" -mtime +14 -delete

echo "[Backup] redis_$DATE.tar.gz done (redis + gamedata, offsite copy ok)"
