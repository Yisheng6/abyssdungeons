// 服务端战斗会话：战斗状态全程托管在服务端（Redis），客户端只发出招选择
// - start：开战时登记玩家快照 + 敌人列表 + 掉落表，会话 TTL 30 分钟
// - tick：服务端校验节奏（≥800ms/回合）后推进一个回合，返回增量状态
// - 结束后会话即销毁；经验在服务端按敌人强度与层数结算，防止伪造
import { randomBytes } from "crypto";
import { getRedis } from "./redis-service";
import { resolveCombat, type Combatant, type CombatAction } from "./combat-service";
import { getItemById } from "./config-service";
import { settleBattle, type SettleResult } from "./battle-settle-service";

const SESSION_TTL = 1800; // 30 分钟
const TICK_MIN_INTERVAL = 800; // 服务端控速：每回合至少 800ms
const MAX_ROUNDS = 90;

interface BattleSession {
  id: string;
  mode: string;
  layer: number;
  round: number;
  player: Combatant;      // 快照属性 + 实时 hp/mp/statuses/cooldowns
  enemies: Combatant[];   // 含 uid
  dropTables: Array<{ enemyId: string; dropTable?: unknown[] }>;
  lastTickAt: number;
  createdAt: number;
  /** 地区加成（黎明要塞）：经验与掉落倍率，仅混乱深渊模式生效 */
  expMult?: number;
  dropMult?: number;
}

// 战斗会话按玩法分 key：混乱深渊（explore）是后台挂机线，
// 可与守序深渊/每日秘境/每周挑战等其他战斗并行，互不覆盖
const MODES = ["explore", "lawful", "rift", "weekly", "combat"] as const;
const key = (username: string, mode: string) => `battle:${username.toLowerCase()}:${mode}`;

async function load(username: string, mode?: string): Promise<BattleSession | null> {
  try {
    if (mode) {
      const raw = await getRedis().get(key(username, mode));
      return raw ? (JSON.parse(raw) as BattleSession) : null;
    }
    // 未指定模式时遍历所有玩法找会话（tick 按 battleId 定位）
    for (const m of MODES) {
      const raw = await getRedis().get(key(username, m));
      if (raw) return JSON.parse(raw) as BattleSession;
    }
    return null;
  } catch { return null; }
}

async function store(username: string, s: BattleSession): Promise<void> {
  await getRedis().setex(key(username, s.mode), SESSION_TTL, JSON.stringify(s));
}

async function del(username: string, mode: string): Promise<void> {
  try { await getRedis().del(key(username, mode)); } catch { /* silent */ }
}

export async function startBattle(username: string, init: {
  mode: string; layer: number; player: Combatant; enemies: Combatant[];
  dropTables: Array<{ enemyId: string; dropTable?: unknown[] }>;
  expMult?: number; dropMult?: number;
}): Promise<{ battleId: string }> {
  const session: BattleSession = {
    id: randomBytes(12).toString("hex"),
    mode: init.mode,
    layer: init.layer,
    round: 0,
    player: init.player,
    enemies: init.enemies,
    dropTables: init.dropTables,
    lastTickAt: 0,
    createdAt: Date.now(),
    expMult: init.expMult,
    dropMult: init.dropMult,
  };
  await store(username, session);
  return { battleId: session.id };
}

export type TickResult =
  | { ok: true; logs: string[]; player: { hp: number; mp: number; statuses: unknown[]; cooldowns: Record<string, number> };
      enemies: Array<{ uid?: string; id: string; name: string; hp: number; maxHp: number; statuses: unknown[]; dead: boolean }>;
      ended: boolean; victory: boolean; fled: boolean; drops: unknown[]; expGain: number; round: number;
      /** 战斗结算：奖励已由服务端写入存档，客户端直接应用该状态 */
      settle?: SettleResult | null }
  | { ok: false; code: "NO_BATTLE" | "STALE" | "TOO_FAST" | "MAX_ROUNDS" };

export async function tickBattle(username: string, battleId: string, action: CombatAction): Promise<TickResult> {
  const s = await load(username);
  if (!s || s.id !== battleId) return { ok: false, code: "NO_BATTLE" };
  const now = Date.now();
  if (now - s.lastTickAt < TICK_MIN_INTERVAL) return { ok: false, code: "TOO_FAST" };
  if (s.round >= MAX_ROUNDS) {
    await del(username, s.mode);
    return { ok: false, code: "MAX_ROUNDS" };
  }

  // 吃药（与进攻动作同回合）：服务端按配置表校验治疗量，防止伪造治疗数值
  let potionLog: string | null = null;
  if (action.itemId) {
    const item = getItemById(action.itemId);
    const heal = (item?.effect as Record<string, number> | undefined)?.heal ?? 0;
    if (heal > 0 && s.player.hp > 0) {
      s.player.hp = Math.min(s.player.maxHp, s.player.hp + heal);
      potionLog = `你使用了 ${item!.name}，恢复 ${heal} 点生命`;
    }
  }

  // 未指定目标时默认攻击第一个存活敌人
  const fixedAction: CombatAction = { ...action };
  if (!fixedAction.targetId) {
    const firstAlive = s.enemies.find((e) => e.hp > 0);
    if (firstAlive) fixedAction.targetId = firstAlive.uid ?? firstAlive.id;
  }

  // 种子混入随机熵：防止玩家通过时间戳预测战斗/掉落序列
  const turnSeed = (now + s.round) ^ randomBytes(4).readUInt32BE(0);
  const { logs, player, enemies, ended, victory, fled, drops } = resolveCombat(
    s.player, s.enemies, fixedAction, turnSeed,
    { layer: s.layer, enemyDropTables: s.dropTables as never, dropMult: s.dropMult },
  );
  if (potionLog) logs.unshift(potionLog);
  s.round += 1;
  s.lastTickAt = now;

  let expGain = 0;
  if (ended && victory) {
    // 经验服务端结算：基础 10 + 层数×3 + 敌人强度，Boss（HP≥500）双倍
    const lv = s.layer;
    // 单只敌人经验贡献封顶：防止客户端伪造超高强度敌人刷经验
    const cap = 500 + lv * 10;
    expGain = Math.floor(s.enemies.reduce((sum, e) => {
      const base = Math.min(10 + lv * 3 + Math.ceil((e.maxHp || 30) / 20) + (e.atk || 5), cap);
      return sum + ((e.maxHp || 0) >= 500 ? base * 2 : base);
    }, 0) * (s.expMult || 1));
  }

  // 战斗结算：胜利（或每周挑战结束）时由服务端把奖励直接写入存档
  let settle: SettleResult | null = null;
  if (ended && (victory || s.mode === "weekly")) {
    try {
      settle = await settleBattle(username, { mode: s.mode, layer: s.layer, enemies: s.enemies },
        drops as never, { victory, baseExp: expGain, masteryCasts: s.player.masteryCasts });
    } catch (e) {
      console.error("[battle] settle failed:", e);
    }
  }

  if (ended) {
    await del(username, s.mode);
  } else {
    await store(username, s);
  }

  return {
    ok: true, logs,
    player: { hp: player.hp, mp: player.mp, statuses: player.statuses || [], cooldowns: player.cooldowns || {} },
    enemies: enemies.map((e) => ({ uid: e.uid, id: e.id, name: e.name, hp: e.hp, maxHp: e.maxHp, statuses: e.statuses || [], dead: e.hp <= 0 })),
    ended, victory, fled, drops: drops as unknown[], expGain, round: s.round, settle,
  };
}

export async function abandonBattle(username: string): Promise<void> {
  for (const m of MODES) await del(username, m);
}
