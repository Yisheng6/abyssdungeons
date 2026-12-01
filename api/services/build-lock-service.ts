// 构筑锁定：一场战斗会话期间（如自动探索的连续波次），角色属性快照缓存在 Redis。
// 会话内换装/调技能/改天赋只写存档，不影响进行中的战斗；
// 切换玩法或停止战斗后，客户端在下一场 battle.start 携带 freshBuild=true 重建快照。
import { getRedis } from "./redis-service";
import { computeCharacterSnapshot, type CharacterSnapshot } from "./character-service";

const BUILD_TTL = 7200; // 2 小时兜底过期（正常由 freshBuild 主动重建）
const bkey = (username: string) => `build:${username.toLowerCase()}`;

/** 取角色战斗构筑快照：fresh=true 或缓存缺失时从存档重算并写入缓存 */
export async function getBuildSnapshot(username: string, fresh?: boolean): Promise<CharacterSnapshot | null> {
  const redis = getRedis();
  if (!fresh) {
    try {
      const raw = await redis.get(bkey(username));
      if (raw) return JSON.parse(raw) as CharacterSnapshot;
    } catch { /* 缓存异常则回退重算 */ }
  }
  const snap = await computeCharacterSnapshot(username);
  if (snap) {
    try { await redis.setex(bkey(username), BUILD_TTL, JSON.stringify(snap)); } catch { /* 缓存失败不影响战斗 */ }
  }
  return snap;
}

/** 主动失效（角色删除等场景备用） */
export async function clearBuildSnapshot(username: string): Promise<void> {
  try { await getRedis().del(bkey(username)); } catch { /* silent */ }
}
