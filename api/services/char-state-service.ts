// 存档状态服务：服务器是存档的唯一写方
// 客户端不再能整体上传存档；所有数据变更必须通过 char/battle 等服务端接口完成
import { getRedis } from "./redis-service";

export interface PersistedState {
  player?: any;
  classSaves?: Record<string, { player: any; equipment: Record<string, any> }>;
  activeClassId?: string;
  lastClassSwitch?: number;
  switchCooldownMs?: number;
  inventory?: any[];
  equipment?: Record<string, any>;
  tempBag?: any[];
  settings?: Record<string, unknown>;
  taskState?: any;
  lawful?: { layer: number; best: number };
  rift?: { date: string; stage: number; clearedDate?: string };
  talents?: Record<string, Record<string, number>>;
  playerName?: string;
  [k: string]: unknown;
}

const key = (username: string) => `save:${username.toLowerCase()}`;
// 单人回档快照：每次写入前把旧版本压入 savebak:{user} 队列，保留最近 3 版
const bakKey = (username: string) => `savebak:${username.toLowerCase()}`;
const BAK_KEEP = 3;

/** 历史数据修复：新手武器早期 fallback 用了英文 id 作为名字，读档时自动纠正 */
const STARTER_WEAPON_NAMES: Record<string, string> = {
  sword_trainee: '训练用剑', wand_apprentice: '学徒法杖', dagger_trainee: '训练匕首',
  bow_trainee: '训练短弓', mace_trainee: '祈祷之锤', orb_trainee: '灵魂之球',
};

function repairItemNames(state: PersistedState): void {
  const fix = (item: any) => {
    if (item && typeof item === 'object' && STARTER_WEAPON_NAMES[item.id] && item.name === item.id) {
      item.name = STARTER_WEAPON_NAMES[item.id];
    }
  };
  for (const i of state.inventory || []) fix(i);
  for (const eq of Object.values(state.equipment || {})) fix(eq);
  for (const cs of Object.values(state.classSaves || {})) {
    for (const eq of Object.values(cs?.equipment || {})) fix(eq);
  }
}

/** 读取存档内层 state（自动解开 zustand persist 包装） */
export async function loadState(username: string): Promise<{ state: PersistedState; version: number } | null> {
  try {
    const raw = await getRedis().get(key(username));
    if (!raw) return null;
    const rec = JSON.parse(raw) as { v: number; data: string; t: number };
    const wrapped = JSON.parse(rec.data) as { state?: PersistedState } & PersistedState;
    const state = wrapped.state ?? wrapped;
    repairItemNames(state);
    return { state, version: rec.v };
  } catch { return null; }
}

/** 写入存档（版本号自增），返回新版本号；写入前自动留存旧版本快照（savebak 队列） */
export async function writeState(username: string, state: PersistedState): Promise<number> {
  const k = key(username);
  let oldRaw: string | null = null;
  let v = 0;
  try {
    oldRaw = await getRedis().get(k);
    if (oldRaw) v = (JSON.parse(oldRaw) as { v: number }).v || 0;
  } catch { /* ignore */ }
  v += 1;
  const data = JSON.stringify({ state, version: 0 });
  // 旧版本先压入快照队列（失败不阻塞存档写入）
  if (oldRaw) {
    try {
      await getRedis().multi()
        .lpush(bakKey(username), oldRaw)
        .ltrim(bakKey(username), 0, BAK_KEEP - 1)
        .exec();
    } catch { /* 快照失败不影响主流程 */ }
  }
  await getRedis().set(k, JSON.stringify({ v, data, t: Date.now() }));
  return v;
}

/** 生成服务端物品 uid */
export function serverUid(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 从背包按物品 id 扣减数量，返回是否足够并扣除 */
export function removeItemsById(inventory: any[], itemId: string, count: number): { ok: boolean; inventory: any[] } {
  const have = inventory.filter((i) => i.id === itemId).reduce((n, i) => n + i.quantity, 0);
  if (have < count) return { ok: false, inventory };
  let left = count;
  const out = inventory.map((i) => {
    if (i.id !== itemId || left <= 0) return i;
    const take = Math.min(i.quantity, left);
    left -= take;
    return { ...i, quantity: i.quantity - take };
  }).filter((i) => i.quantity > 0);
  return { ok: true, inventory: out };
}

/** 向背包添加物品（非装备按 id 堆叠） */
export function addItemToInventory(inventory: any[], item: any): any[] {
  if (item.type !== 'equipment') {
    const exist = inventory.find((i) => i.id === item.id && i.type !== 'equipment');
    if (exist) {
      return inventory.map((i) => (i === exist ? { ...i, quantity: i.quantity + item.quantity } : i));
    }
  }
  return [...inventory, item];
}
