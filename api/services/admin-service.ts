/**
 * Admin Service（GM 管理工具后端）
 *
 * 权限：data/admins.json 内的账号名列表（服务器本地文件，不进 git）。
 * 能力：
 * - 玩家列表 / 存档摘要
 * - 查看任意玩家操作日志（oplog）
 * - 单人回档：从 savebak 快照恢复（最近 3 版）
 * - 字段修正：金币/钻石/经验 增减（配合 oplog 扣除非法所得）
 *
 * 所有管理操作本身也会写入被操作玩家的 oplog（op = admin_*），全程留痕。
 */

import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { getRedis } from "./redis-service";
import { loadState, writeState } from "./char-state-service";
import { logOp, readOpLog } from "./oplog-service";

const ADMINS_FILE = join(process.cwd(), "data", "admins.json");

// ─── 权限 ───
export function isAdmin(username: string): boolean {
  try {
    if (!existsSync(ADMINS_FILE)) return false;
    const list = JSON.parse(readFileSync(ADMINS_FILE, "utf-8")) as string[];
    return list.map((s) => String(s).toLowerCase()).includes(username.toLowerCase());
  } catch {
    return false;
  }
}

// ─── 玩家列表 ───
export interface PlayerEntry { name: string; version: number; savedAt: number }

export async function listPlayers(): Promise<PlayerEntry[]> {
  const r = getRedis();
  const out: PlayerEntry[] = [];
  let cursor = "0";
  do {
    const [next, keys] = await r.scan(cursor, "MATCH", "save:*", "COUNT", 200);
    cursor = next;
    for (const k of keys) {
      try {
        const raw = await r.get(k);
        if (!raw) continue;
        const rec = JSON.parse(raw) as { v?: number; t?: number };
        out.push({ name: k.slice(5), version: rec.v || 0, savedAt: rec.t || 0 });
      } catch { /* 单条损坏跳过 */ }
    }
  } while (cursor !== "0");
  return out.sort((a, b) => b.savedAt - a.savedAt);
}

// ─── 存档摘要 ───
export interface PlayerSummary {
  name: string; version: number; playerName?: string; classId?: string;
  level?: number; exp?: number; gold?: number; diamonds?: number;
  maxLayer?: number; inventoryCount: number;
}

export async function playerSummary(username: string): Promise<PlayerSummary | null> {
  const cur = await loadState(username);
  if (!cur) return null;
  const s = cur.state as Record<string, any>;
  const p = s.player || {};
  return {
    name: username,
    version: cur.version,
    playerName: p.name,
    classId: p.classId,
    level: p.level,
    exp: p.exp,
    gold: p.gold,
    diamonds: p.diamonds,
    maxLayer: p.maxLayer,
    inventoryCount: Array.isArray(s.inventory) ? s.inventory.length : 0,
  };
}

// ─── 快照回档 ───
export interface SnapshotEntry { index: number; version: number; savedAt: number }

const bakKey = (username: string) => `savebak:${username.toLowerCase()}`;
const saveKey = (username: string) => `save:${username.toLowerCase()}`;

export async function listSnapshots(username: string): Promise<SnapshotEntry[]> {
  const items = await getRedis().lrange(bakKey(username), 0, -1);
  const out: SnapshotEntry[] = [];
  for (let i = 0; i < items.length; i++) {
    try {
      const rec = JSON.parse(items[i]) as { v?: number; t?: number };
      out.push({ index: i, version: rec.v || 0, savedAt: rec.t || 0 });
    } catch { /* 跳过 */ }
  }
  return out;
}

export async function rollbackToSnapshot(username: string, index: number, operator: string): Promise<{ success: boolean; message: string; version?: number }> {
  const r = getRedis();
  const raw = await r.lindex(bakKey(username), index);
  if (!raw) return { success: false, message: "快照不存在（可能已被后续操作挤出队列）" };
  let rec: { v?: number };
  try { rec = JSON.parse(raw); } catch { return { success: false, message: "快照数据损坏" }; }
  await r.set(saveKey(username), raw);
  logOp(username, "admin_rollback", true, `管理员 ${operator} 回档到快照 #${index}（v${rec.v}）`, rec.v);
  return { success: true, message: `已回档到 v${rec.v}`, version: rec.v };
}

// ─── 字段修正（增减，下限 0）───
export interface AdjustDelta { gold?: number; diamonds?: number; exp?: number }

export async function adjustPlayer(
  username: string, delta: AdjustDelta, operator: string
): Promise<{ success: boolean; message: string; after?: { gold: number; diamonds: number; exp: number }; version?: number }> {
  const g = Math.trunc(delta.gold || 0);
  const d = Math.trunc(delta.diamonds || 0);
  const e = Math.trunc(delta.exp || 0);
  if (g === 0 && d === 0 && e === 0) return { success: false, message: "修正值全为 0" };
  const MAX = 1_000_000_000;
  if (Math.abs(g) > MAX || Math.abs(d) > MAX || Math.abs(e) > MAX) return { success: false, message: "单次修正值过大" };

  const cur = await loadState(username);
  if (!cur || !(cur.state as any).player) return { success: false, message: "玩家不存在或未创建角色" };
  const s = cur.state as any;
  const before = { gold: s.player.gold || 0, diamonds: s.player.diamonds || 0, exp: s.player.exp || 0 };
  s.player.gold = Math.max(0, before.gold + g);
  s.player.diamonds = Math.max(0, before.diamonds + d);
  // 经验正向修正走 gainExp（触发升级与属性成长），负向直接扣减
  if (e > 0) {
    const { gainExp, applyRecompute } = await import("./character-service");
    const ups = gainExp(s.player, e);
    if (ups > 0) applyRecompute(s.player, s.equipment || {}, s.talents || {});
  } else if (e < 0) {
    s.player.exp = Math.max(0, before.exp + e);
  }
  const version = await writeState(username, s);
  const after = { gold: s.player.gold, diamonds: s.player.diamonds, exp: s.player.exp };
  logOp(username, "admin_adjust", true,
    `管理员 ${operator} 修正：金币 ${before.gold}→${after.gold}（${g >= 0 ? "+" : ""}${g}），` +
    `钻石 ${before.diamonds}→${after.diamonds}（${d >= 0 ? "+" : ""}${d}），` +
    `经验 ${before.exp}→${after.exp}（${e >= 0 ? "+" : ""}${e}）`, version);
  return { success: true, message: "修正完成", after, version };
}

// ─── 操作日志查看 ───
export function playerOpLog(username: string, limit = 100) {
  return readOpLog(username, limit);
}
