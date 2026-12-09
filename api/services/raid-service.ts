// ═══════════════════════════════════════════════
// Raid Service - 组队副本（房间 + 站位 + 服务端回合心跳）
// ═══════════════════════════════════════════════
// 架构要点：
// - 房间状态整体 JSON 存 Redis（raid:room:{id}）， mutations 快速完成，
//   回合计算用 SET NX PX 分布式锁防多进程重复结算；
// - 无全局定时器：由客户端 state 轮询驱动懒结算（maybeAdvanceRound），
//   房间无人时自然停摆，零 CPU 空转；
// - 玩家回合复用 resolveCombat（skipEnemies + skipDrops），
//   BOSS 回合按 dungeon.targetRule（front/back/aoe/random）索敌；
// - 锁阵：开打时逐成员 getBuildSnapshot(fresh=true)，战斗中换装/天赋不生效；
// - 结算复用 settleBattle，每人独立 roll 掉落，经验/金币按伤害占比加成。
// ═══════════════════════════════════════════════

import { randomBytes } from "crypto";
import { getRedis } from "./redis-service";
import { resolveCombat, processStatuses, execMonsterSkill, SimpleRNG, rollEquipmentDrop, type Combatant, type CombatAction, type DropResult } from "./combat-service";
import { getBuildSnapshot } from "./build-lock-service";
import { getEnemyById, getMonsterSkillById, getConfigSync, getSkillById, rollDrops } from "./config-service";
import { scaleMonsterStats } from "./mapgen-service";
import { settleBattle, applyMasteryStandalone, type SettleResult } from "./battle-settle-service";
import { loadState } from "./char-state-service";

// ─── 常量 ───
const ROOM_TTL = 1800;          // 房间 30 分钟过期
const MAX_LOGS = 200;           // 播报队列上限（LTRIM）
const LOCK_MS = 500;            // 回合计算分布式锁持有时间

// ─── 类型 ───
export interface RaidDungeonConfig {
  id: string; name: string; description: string;
  bossId: string; layer: number; minLevel: number; maxMembers: number;
  hpScalePerExtraMember: number;          // 每多一人 BOSS 血量 +80%
  /** 外神虚影专用缩放：血量/攻击/防御倍率（在层数成长之上再乘），默认 4 / 2 / 1.2 */
  bossHpMult?: number; bossAtkMult?: number; bossDefMult?: number;
  targetRule: "front" | "back" | "aoe" | "random";
  roundIntervalMs: number; maxRounds: number;
  baseExp: number; baseGold: number; dailyLimit?: number;
}

interface RaidMember {
  username: string; name: string; level: number; slot: number;
  alive: boolean;
  damageDone: number;
  action?: CombatAction;                  // 本回合已提交的动作
  actedRound: number;                     // 动作对应的回合号（防重复提交）
  snapshot?: Combatant;                   // 锁阵快照（战斗中实时 hp/mp/statuses/cooldowns）
  defending?: boolean;                    // 本回合防御姿态（伤害减半）
  helper?: boolean;                       // 助战身份：次数耗尽后加入，有战斗无奖励、不扣次数
  result?: SettleResult;                  // 结算后写入，state 接口返回给本人
}

interface RaidRoom {
  id: string; inviteCode: string; leader: string; dungeonId: string;
  status: "waiting" | "fighting" | "settled";
  round: number; createdAt: number; startedAt?: number; lastRoundAt?: number;
  victory?: boolean;
  members: RaidMember[];
  boss?: Combatant;
}

interface RaidLogEntry { seq: number; round: number; text: string }

// ─── Redis 键 ───
const roomKey = (id: string) => `raid:room:${id}`;
const logKey = (id: string) => `raid:room:${id}:log`;
const seqKey = (id: string) => `raid:room:${id}:seq`;
const lockKey = (id: string) => `raid:room:${id}:lock`;
const codeKey = (code: string) => `raid:code:${code}`;
const playerKey = (username: string) => `raid:player:${username.toLowerCase()}`;

// ─── 配置 ───
export function getRaidDungeons(): RaidDungeonConfig[] {
  const data = getConfigSync("raid") as { dungeons?: RaidDungeonConfig[] };
  return data.dungeons || [];
}
export function getRaidDungeon(id: string): RaidDungeonConfig | undefined {
  return getRaidDungeons().find((d) => d.id === id);
}

// ─── 每日共享次数（四个外神副本互通；等阶 ≥ tierMin 额外 +tierExtra）───
// 按北京时间（UTC+8）划分自然日，Redis 计数器当天有效，胜利结算时才扣次数
interface SharedDailyCfg { base: number; tierMin: number; tierExtra: number }
function getSharedDailyCfg(): SharedDailyCfg {
  const data = getConfigSync("raid") as { sharedDaily?: SharedDailyCfg };
  return data.sharedDaily ?? { base: 2, tierMin: 6, tierExtra: 1 };
}
const dailyKey = (username: string) =>
  `raid:daily:${username.toLowerCase()}:${new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)}`;
/** 距下一个北京时间午夜的秒数 */
function secsToCnMidnight(): number {
  const next = (Math.floor((Date.now() + 8 * 3600e3) / 86400e3) + 1) * 86400e3 - 8 * 3600e3;
  return Math.max(60, Math.floor((next - Date.now()) / 1000));
}

export async function getRaidDaily(username: string): Promise<{ used: number; limit: number }> {
  const cfg = getSharedDailyCfg();
  let tier = 1;
  try {
    const rec = await loadState(username);
    tier = (rec?.state?.player as { tier?: number } | undefined)?.tier || 1;
  } catch { /* 读取失败按 1 阶算 */ }
  const limit = cfg.base + (tier >= cfg.tierMin ? cfg.tierExtra : 0);
  const used = Number(await getRedis().get(dailyKey(username))) || 0;
  return { used, limit };
}

async function consumeRaidDaily(username: string): Promise<void> {
  const key = dailyKey(username);
  const used = Number(await getRedis().get(key)) || 0;
  await getRedis().setex(key, secsToCnMidnight(), String(used + 1));
}

// ─── 底层存取 ───
async function loadRoom(id: string): Promise<RaidRoom | null> {
  try {
    const raw = await getRedis().get(roomKey(id));
    return raw ? (JSON.parse(raw) as RaidRoom) : null;
  } catch { return null; }
}

async function storeRoom(room: RaidRoom): Promise<void> {
  await getRedis().setex(roomKey(room.id), ROOM_TTL, JSON.stringify(room));
}

async function pushLog(roomId: string, round: number, texts: string[]): Promise<void> {
  if (texts.length === 0) return;
  const redis = getRedis();
  for (const text of texts) {
    const seq = await redis.incr(seqKey(roomId));
    await redis.rpush(logKey(roomId), JSON.stringify({ seq, round, text } satisfies RaidLogEntry));
  }
  await redis.ltrim(logKey(roomId), -MAX_LOGS, -1);
  await redis.expire(logKey(roomId), ROOM_TTL);
  await redis.expire(seqKey(roomId), ROOM_TTL);
}

function genInviteCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 去掉易混淆字符
  let code = "";
  const bytes = randomBytes(6);
  for (let i = 0; i < 6; i++) code += chars[bytes[i] % chars.length];
  return code;
}

/** 自动战斗技能选择（与客户端 chooseAutoSkill 同规则）：
 *  按技能列表顺序，跳过冷却中/蓝不足/满血治疗/已有同名增益/目标已有同名DoT/无debuff时驱散；
 *  都不满足则普攻。组队副本为全自动观战模式，每回合由服务端代为决策。 */
function autoPickAction(snap: Combatant, boss: Combatant): CombatAction {
  const hpPct = snap.maxHp > 0 ? snap.hp / snap.maxHp : 1;
  for (const sid of snap.skills || []) {
    const sd = getSkillById(sid) as { mpCost?: number; effect?: Record<string, unknown> } | undefined;
    if (!sd) continue;
    if ((snap.cooldowns?.[sid] || 0) > 0) continue;           // 冷却中
    if (snap.mp < (sd.mpCost ?? 10)) continue;                // 蓝不足
    const eff = sd.effect || {};
    const isHeal = !!(eff.heal || eff.healPercent);
    const hasDot = !!eff.dotDamage;
    const hasDmg = !!(eff.damage || eff.trapDamage);
    const hasBuff = !!(eff.atkBuff || eff.defBuff || eff.magMultiplier || eff.defMultiplier
      || eff.critChanceBuff || eff.dodgeBuff || eff.shield);
    const isDispel = !!eff.dispel;
    if (isHeal && hpPct > 0.7) continue;                      // 血量健康不奶
    if (hasBuff && !hasDmg && (snap.statuses || []).some((s) => s.id === `buff_${sid}`)) continue;
    if (hasDot && (boss.statuses || []).some((s) => s.id === `dot_${sid}`)) continue;
    if (isDispel && !(snap.statuses || []).some((s) => !s.id.startsWith("buff_"))) continue;
    if (!isHeal && !hasDmg && !hasBuff && !hasDot && !isDispel) continue; // 未支持的技能不自动放
    return { type: "skill", skillId: sid, targetId: boss.uid };
  }
  return { type: "attack", targetId: boss.uid };
}

// ═══════════════════════════════════════════════
// 房间生命周期
// ═══════════════════════════════════════════════

/** 创建房间：队长自动占 1 号位 */
export async function createRoom(username: string, dungeonId: string): Promise<{ roomId: string; inviteCode: string }> {
  const dungeon = getRaidDungeon(dungeonId);
  if (!dungeon) throw new Error("副本不存在");

  const existing = await getRedis().get(playerKey(username));
  if (existing) throw new Error("你已在一个队伍中，请先离开");

  const snap = await getBuildSnapshot(username, false);
  if (!snap) throw new Error("NO_CHARACTER");
  if (snap.level < dungeon.minLevel) throw new Error(`等级不足，需要 Lv.${dungeon.minLevel}`);

  const daily = await getRaidDaily(username);
  if (daily.used >= daily.limit) throw new Error(`今日挑战次数已用完（${daily.used}/${daily.limit}），明天再来吧`);

  const roomId = randomBytes(8).toString("hex");
  const inviteCode = genInviteCode();
  const room: RaidRoom = {
    id: roomId, inviteCode, leader: username, dungeonId,
    status: "waiting", round: 0, createdAt: Date.now(),
    members: [{
      username, name: snap.player.name || username, level: snap.level,
      slot: 1, alive: true, damageDone: 0, actedRound: -1,
    }],
  };
  const redis = getRedis();
  await storeRoom(room);
  await redis.setex(codeKey(inviteCode), ROOM_TTL, roomId);
  await redis.setex(playerKey(username), ROOM_TTL, roomId);
  await pushLog(roomId, 0, [`${snap.player.name || username} 创建了队伍「${dungeon.name}」`]);
  return { roomId, inviteCode };
}

/** 邀请码加入：自动分配最小空位 */
export async function joinRoom(username: string, inviteCode: string): Promise<{ roomId: string; slot: number }> {
  const redis = getRedis();
  const roomId = await redis.get(codeKey(inviteCode.toUpperCase()));
  if (!roomId) throw new Error("邀请码无效或房间已过期");
  const room = await loadRoom(roomId);
  if (!room) throw new Error("房间不存在");
  if (room.status !== "waiting") throw new Error("战斗已开始，无法加入");

  const existing = await redis.get(playerKey(username));
  if (existing && existing !== roomId) throw new Error("你已在其他队伍中");
  if (existing === roomId) {
    const m = room.members.find((x) => x.username === username);
    return { roomId, slot: m?.slot ?? 0 };
  }

  const dungeon = getRaidDungeon(room.dungeonId)!;
  if (room.members.length >= dungeon.maxMembers) throw new Error("队伍已满");

  const snap = await getBuildSnapshot(username, false);
  if (!snap) throw new Error("NO_CHARACTER");
  if (snap.level < dungeon.minLevel) throw new Error(`等级不足，需要 Lv.${dungeon.minLevel}`);

  // 次数耗尽仍可助战：正常参战，但胜利后无奖励、不扣次数
  const daily = await getRaidDaily(username);
  const helper = daily.used >= daily.limit;

  const used = new Set(room.members.map((m) => m.slot));
  let slot = 1;
  while (used.has(slot)) slot++;

  room.members.push({
    username, name: snap.player.name || username, level: snap.level,
    slot, alive: true, damageDone: 0, actedRound: -1, helper,
  });
  await storeRoom(room);
  await redis.setex(playerKey(username), ROOM_TTL, roomId);
  await pushLog(roomId, 0, [`${snap.player.name || username} 加入了队伍（${slot} 号位）${helper ? "（助战身份，无奖励）" : ""}`]);
  return { roomId, slot };
}

/** 离开：waiting 状态专用；队长离开 = 解散 */
export async function leaveRoom(username: string): Promise<{ disbanded: boolean }> {
  const redis = getRedis();
  const roomId = await redis.get(playerKey(username));
  if (!roomId) return { disbanded: false };
  const room = await loadRoom(roomId);
  await redis.del(playerKey(username));
  if (!room) return { disbanded: false };
  if (room.status === "fighting") throw new Error("战斗中无法离开，请选择认输");

  if (room.leader === username) {
    for (const m of room.members) await redis.del(playerKey(m.username));
    await redis.del(roomKey(room.id), logKey(room.id), seqKey(room.id), codeKey(room.inviteCode));
    return { disbanded: true };
  }
  room.members = room.members.filter((m) => m.username !== username);
  await storeRoom(room);
  await pushLog(room.id, room.round, [`${username} 离开了队伍`]);
  return { disbanded: false };
}

/** 换位：仅 waiting；只能移动自己；目标位有人则互换 */
export async function setSlot(username: string, slot: number): Promise<void> {
  const roomId = await getRedis().get(playerKey(username));
  if (!roomId) throw new Error("你不在任何队伍中");
  const room = await loadRoom(roomId);
  if (!room) throw new Error("房间不存在");
  if (room.status !== "waiting") throw new Error("战斗已开始，无法调整站位");

  const me = room.members.find((m) => m.username === username);
  if (!me) throw new Error("你不在此队伍中");
  if (me.slot === slot) return;
  const other = room.members.find((m) => m.slot === slot);
  if (other) other.slot = me.slot;
  me.slot = slot;
  await storeRoom(room);
  await pushLog(room.id, room.round, [`${me.name} 调整到 ${slot} 号位`]);
}

/** 锁阵开打：仅队长。全员取服务端构筑快照，生成 BOSS，进入 fighting */
export async function startRaid(username: string): Promise<void> {
  const roomId = await getRedis().get(playerKey(username));
  if (!roomId) throw new Error("你不在任何队伍中");
  const room = await loadRoom(roomId);
  if (!room) throw new Error("房间不存在");
  if (room.leader !== username) throw new Error("只有队长可以开始战斗");
  if (room.status !== "waiting") throw new Error("战斗已开始");

  const dungeon = getRaidDungeon(room.dungeonId)!;

  // 全员锁阵：强制 fresh 重算快照，战斗中换装/换天赋不影响本场
  const logs: string[] = [];
  for (const m of room.members) {
    const snap = await getBuildSnapshot(m.username, true);
    if (!snap) throw new Error(`${m.name} 的角色数据异常，无法开战`);
    m.snapshot = { ...snap.player, isPlayer: true, hp: snap.player.maxHp, mp: snap.player.maxMp, statuses: [], cooldowns: {} };
    m.alive = true;
    m.damageDone = 0;
    m.actedRound = -1;
    m.action = undefined;
    m.result = undefined;
    logs.push(`${m.name}（Lv.${snap.level}，${m.slot} 号位）准备就绪`);
  }

  // BOSS 生成：外神虚影用独立的配表缩放（不沿用深渊 Boss 的攻防 ×3，否则高等级玩家打不动也扛不住）
  const bossTpl = getEnemyById(dungeon.bossId);
  if (!bossTpl) throw new Error("副本 BOSS 配置缺失");
  const scaled = scaleMonsterStats(bossTpl.baseStats, {
    layer: dungeon.layer, isElite: false, isBoss: false, perLayerGrowth: 0.10,
  });
  const hpMult = (1 + dungeon.hpScalePerExtraMember * (room.members.length - 1)) * (dungeon.bossHpMult ?? 4);
  const atkMult = dungeon.bossAtkMult ?? 2;
  const defMult = dungeon.bossDefMult ?? 1.2;
  room.boss = {
    id: bossTpl.id, uid: `${bossTpl.id}#raid`, name: bossTpl.name,
    ...scaled,
    hp: Math.round(scaled.hp * hpMult), maxHp: Math.round(scaled.maxHp * hpMult),
    atk: Math.round(scaled.atk * atkMult), mag: Math.round(scaled.mag * atkMult),
    def: Math.round(scaled.def * defMult), mdef: Math.round(scaled.mdef * defMult),
    skills: bossTpl.skills, element: bossTpl.element, aiType: bossTpl.aiType,
    isPlayer: false, statuses: [],
  };

  room.status = "fighting";
  room.round = 0;
  room.startedAt = Date.now();
  room.lastRoundAt = Date.now();
  await storeRoom(room);
  await pushLog(room.id, 0, [
    `═══ ${dungeon.name} · 战斗开始 ═══`,
    ...logs,
    `${room.boss.name} 出现了！（HP ${room.boss.maxHp.toLocaleString()}）`,
  ]);
}

/** 提交本回合动作（不立即结算，等心跳统一推进） */
export async function submitAction(username: string, action: CombatAction): Promise<{ round: number }> {
  const roomId = await getRedis().get(playerKey(username));
  if (!roomId) throw new Error("你不在任何队伍中");
  await maybeAdvanceRound(roomId); // 先推进过期回合，保证 round 是最新的
  const room = await loadRoom(roomId);
  if (!room || room.status !== "fighting") throw new Error("战斗不在进行中");
  const me = room.members.find((m) => m.username === username);
  if (!me || !me.alive || !me.snapshot || me.snapshot.hp <= 0) throw new Error("你已阵亡，观战中");
  if (me.actedRound === room.round) throw new Error("本回合已提交过行动");
  if (!["attack", "skill", "defend"].includes(action.type)) throw new Error("不支持的动作");

  me.action = { type: action.type, skillId: action.skillId, targetId: room.boss?.uid };
  me.actedRound = room.round;
  await storeRoom(room);
  return { round: room.round };
}

/** 认输：个人退出战斗（视为阵亡观战），不影响队友 */
export async function abandonRaid(username: string): Promise<void> {
  const roomId = await getRedis().get(playerKey(username));
  if (!roomId) return;
  const room = await loadRoom(roomId);
  if (!room) { await getRedis().del(playerKey(username)); return; }
  const me = room.members.find((m) => m.username === username);
  if (me && room.status === "fighting") {
    me.alive = false;
    if (me.snapshot) me.snapshot.hp = 0;
    await storeRoom(room);
    await pushLog(room.id, room.round, [`${me.name} 认输了，退出战斗`]);
    if (room.members.every((m) => !m.alive)) await settle(room, false);
  } else if (room.status !== "fighting") {
    await leaveRoom(username);
    return;
  }
  await getRedis().del(playerKey(username));
}

// ═══════════════════════════════════════════════
// 回合心跳（懒结算：由 state 轮询驱动，分布式锁防重复）
// ═══════════════════════════════════════════════

export async function maybeAdvanceRound(roomId: string): Promise<void> {
  const redis = getRedis();
  let room = await loadRoom(roomId);
  if (!room || room.status !== "fighting" || !room.boss) return;
  const dungeon = getRaidDungeon(room.dungeonId)!;
  if (Date.now() - (room.lastRoundAt || 0) < dungeon.roundIntervalMs) return;

  // 分布式锁：多进程/并发轮询只结算一次
  const gotLock = await redis.set(lockKey(roomId), "1", "PX", LOCK_MS, "NX");
  if (!gotLock) return;
  try {
    room = await loadRoom(roomId); // 锁内重读，避免基于过期状态结算
    if (!room || room.status !== "fighting" || !room.boss) return;
    if (Date.now() - (room.lastRoundAt || 0) < dungeon.roundIntervalMs) return;
    await advanceRound(room, dungeon);
  } finally {
    await redis.del(lockKey(roomId)).catch(() => undefined);
  }
}

async function advanceRound(room: RaidRoom, dungeon: RaidDungeonConfig): Promise<void> {
  const boss = room.boss!;
  const round = room.round + 1;
  const seedBase = Date.now() ^ (round * 7919);
  const logs: string[] = [`── 第 ${round} 回合 ──`];

  // ── 玩家方行动（按站位顺序；未提交动作的成员自动普攻）──
  const fighters = room.members
    .filter((m) => m.alive && m.snapshot && m.snapshot.hp > 0)
    .sort((a, b) => a.slot - b.slot);

  for (const m of fighters) {
    if (boss.hp <= 0) break;
    const snap = m.snapshot!;
    // 全自动战斗：每回合由服务端按自动战斗 AI 代为选招（玩家只需观战）
    const action: CombatAction = autoPickAction(snap, boss);
    const bossHpBefore = boss.hp;
    m.defending = action.type === "defend";

    const r = resolveCombat(snap, [boss], action, seedBase + m.slot, {
      layer: dungeon.layer,
      skipEnemies: true,  // BOSS 回合由下方按站位规则统一处理
      skipDrops: true,    // 掉落由结算阶段逐人独立 roll
    });
    const dealt = Math.max(0, bossHpBefore - boss.hp);
    m.damageDone += dealt;
    // 播报加玩家名前缀（resolveCombat 内部以"你"为主语）
    for (const l of r.logs) logs.push(`【${m.name}】${l}`);
  }

  // ── 胜负判定 ──
  if (boss.hp <= 0) {
    logs.push(`${boss.name} 轰然倒下！战斗胜利！`);
    await pushLog(room.id, round, logs);
    await settle(room, true);
    return;
  }

  // ── BOSS 回合：先结算状态（DoT 跳伤/眩晕跳过），再按 targetRule 索敌 ──
  const bossRng = new SimpleRNG(seedBase ^ 0x9e3779b9);
  const statusLogs: string[] = [];
  const bossSkipped = processStatuses(boss, bossRng, statusLogs, false);
  logs.push(...statusLogs);
  if (boss.hp <= 0) {
    logs.push(`${boss.name} 被持续伤害击倒了！战斗胜利！`);
    await pushLog(room.id, round, logs);
    await settle(room, true);
    return;
  }
  if (!bossSkipped) {
    const bossLogs = bossTurn(room, dungeon, bossRng);
    logs.push(...bossLogs);
  }

  room.round = round;
  room.lastRoundAt = Date.now();

  if (room.members.every((m) => !m.alive || !m.snapshot || m.snapshot.hp <= 0)) {
    logs.push("全灭……讨伐失败。");
    await pushLog(room.id, round, logs);
    await settle(room, false);
    return;
  }
  if (round >= dungeon.maxRounds) {
    logs.push(`超过 ${dungeon.maxRounds} 回合，${boss.name} 挣脱了束缚……讨伐失败。`);
    await pushLog(room.id, round, logs);
    await settle(room, false);
    return;
  }

  await storeRoom(room);
  await pushLog(room.id, round, logs);
}

/** 状态数值汇总（与 combat-service 的 statusSum 同语义：增益/再生等都挂在 data 上） */
function statusDataSum(c: Combatant, key: string): number {
  let sum = 0;
  for (const s of c.statuses || []) {
    const v = s.data?.[key];
    if (typeof v === "number") sum += v;
  }
  return sum;
}

/** BOSS 行动：按副本索敌规则选目标，技能走统一执行器（冷却/多状态/特殊机制全支持） */
function bossTurn(room: RaidRoom, dungeon: RaidDungeonConfig, rng: SimpleRNG): string[] {
  const boss = room.boss!;
  const logs: string[] = [];

  const targets = room.members
    .filter((m) => m.alive && m.snapshot && m.snapshot.hp > 0)
    .sort((a, b) => a.slot - b.slot);
  if (targets.length === 0) return logs;

  // BOSS 技能冷却递减（与玩家同机制）
  if (boss.cooldowns) {
    for (const k of Object.keys(boss.cooldowns)) {
      boss.cooldowns[k] = Math.max(0, boss.cooldowns[k] - 1);
      if (boss.cooldowns[k] === 0) delete boss.cooldowns[k];
    }
  }

  // 光环：每回合自动结算（无名之笛等被动），作用于全体存活成员
  const aura = getEnemyById(boss.id)?.aura;
  if (aura && boss.hp > 0) {
    for (const m of targets) {
      const snap = m.snapshot!;
      if (aura.damage) {
        const isMag = aura.damage.includes("mag*");
        const mult = parseFloat(aura.damage.split("*")[1]) || 0.2;
        const defPct = ((snap.mods?.defPct || 0) as number) / 100;
        const mdefPct = ((snap.mods?.mdefPct || 0) as number) / 100;
        const def = isMag ? snap.mdef * (1 + mdefPct) : snap.def * (1 + defPct);
        const aDmg = Math.max(1, Math.floor((isMag ? (boss.mag || 1) : boss.atk) * mult) - def);
        snap.hp = Math.max(0, snap.hp - aDmg);
        logs.push(`${boss.name} 的光环侵蚀着 ${m.name}，损失 ${aDmg} 点生命。`);
        if (snap.hp <= 0 && m.alive) { m.alive = false; logs.push(`${m.name} 倒下了！`); }
      }
      if (aura.status && snap.hp > 0) {
        const st = aura.status;
        const resist = Math.min(((snap.wil || 0) * 0.006) + ((snap.mods?.magRes || 0) as number) / 100, 0.6);
        if (rng.next() < st.chance * (1 - resist)) {
          snap.statuses = (snap.statuses || []).filter((x) => x.id !== st.id);
          snap.statuses!.push({ id: st.id, name: st.id, kind: "mental", turns: st.turns ?? 1 });
          logs.push(`${m.name} 陷入了「${st.id}」状态！`);
        }
      }
    }
  }

  const alive = room.members.filter((m) => m.alive && m.snapshot && m.snapshot.hp > 0)
    .sort((a, b) => a.slot - b.slot);
  if (alive.length === 0) return logs;

  // BOSS 技能：35% 概率释放；冷却中/已生效的自我增益不可用；痴愚 50% 施放失败
  const usable = (boss.skills || []).map(getMonsterSkillById)
    .filter((x): x is NonNullable<typeof x> => !!x)
    .filter((x) => !x.cooldown || !(boss.cooldowns?.[x.id] > 0))
    .filter((x) => !x.selfBuff || !(boss.statuses || []).some((s) => s.id === `buff_${x.id}`));
  let skill = usable.length > 0 && rng.next() < 0.35 ? usable[Math.floor(rng.next() * usable.length)] : null;
  if (skill && (boss.statuses || []).some((s) => s.id === "idiocy") && rng.next() < 0.5) {
    logs.push(`${boss.name} 因痴愚忘记了如何施放技能！`);
    skill = null;
  }

  // 自我增益：按释放时实际属性折算，本回合不攻击
  if (skill?.selfBuff) {
    const sb = skill.selfBuff;
    const data: Record<string, number> = {};
    if (sb.atkBuffPct) data.atkBuff = Math.max(1, Math.floor(boss.atk * sb.atkBuffPct));
    if (sb.defBuffPct) data.defBuff = Math.max(1, Math.floor(boss.def * sb.defBuffPct));
    if (sb.magBuffPct) data.magMult = sb.magBuffPct;
    if (sb.regenPct) data.regen = sb.regenPct;
    boss.statuses = (boss.statuses || []).filter((s) => s.id !== `buff_${skill.id}`);
    boss.statuses.push({ id: `buff_${skill.id}`, name: skill.name, kind: "mental", turns: sb.turns, data });
    const parts: string[] = [];
    if (sb.atkBuffPct) parts.push(`攻击提升 ${Math.round(sb.atkBuffPct * 100)}%`);
    if (sb.defBuffPct) parts.push(`防御提升 ${Math.round(sb.defBuffPct * 100)}%`);
    if (sb.magBuffPct) parts.push(`魔力提升 ${Math.round(sb.magBuffPct * 100)}%`);
    if (sb.regenPct) parts.push(`每回合恢复 ${Math.round(sb.regenPct * 100)}% 生命`);
    logs.push(`${boss.name} 使用了 ${skill.name}：${parts.join("、")}，持续 ${sb.turns} 回合！`);
    if (skill.cooldown) { boss.cooldowns = boss.cooldowns || {}; boss.cooldowns[skill.id] = skill.cooldown; }
    return logs;
  }

  // 技能目标：aoe 技能打全体；否则按副本索敌规则
  let victims: RaidMember[];
  if (skill?.aoe) {
    victims = alive;
  } else {
    switch (dungeon.targetRule) {
      case "front": victims = [alive[0]]; break;
      case "back": victims = [alive[alive.length - 1]]; break;
      case "random": victims = [alive[Math.floor(rng.next() * alive.length)]]; break;
      case "aoe": victims = alive; break;
      default: victims = [alive[0]];
    }
  }

  // 反伤归属回调：记入对应成员的伤害统计
  const victimOf = (snap: Combatant) => alive.find((m) => m.snapshot === snap);
  const onReflect = (amount: number, from: Combatant) => {
    const m = victimOf(from);
    if (m) m.damageDone += amount;
  };
  // 防御姿态：本回合受伤减半
  const defendMult = (t: Combatant) => (victimOf(t)?.defending ? 0.5 : 1);

  const hpBefore = new Map(alive.map((m) => [m.snapshot!, m.snapshot!.hp]));

  if (skill) {
    execMonsterSkill(boss, skill, victims.map((v) => v.snapshot!), rng, logs,
      alive.map((m) => m.snapshot!), onReflect, defendMult);
    if (skill.cooldown) { boss.cooldowns = boss.cooldowns || {}; boss.cooldowns[skill.id] = skill.cooldown; }
  } else {
    // 普攻：单体，按索敌规则第一个目标
    const victim = victims[0];
    const snap = victim.snapshot!;
    if (rng.next() < Math.min((snap.agi || 0) * 0.003, 0.3)) {
      logs.push(`${victim.name} 闪避了 ${boss.name} 的攻击！`);
    } else {
      const bossAtk = Math.max(1, boss.atk + statusDataSum(boss, "atkBuff"));
      const defPct = ((snap.mods?.defPct || 0) as number) / 100;
      const def = snap.def * (1 + defPct) + statusDataSum(snap, "defBuff");
      let damage = Math.max(1, Math.floor(bossAtk - def));
      damage = Math.floor(damage * (0.9 + rng.next() * 0.2));
      if (victim.defending) damage = Math.max(1, Math.floor(damage / 2));
      snap.hp = Math.max(0, snap.hp - damage);
      logs.push(`${boss.name} 对 ${victim.name} 造成 ${damage} 点伤害。`);
      const reflect = (snap.mods?.reflect || 0) as number;
      if (reflect > 0 && damage > 0) {
        const refl = Math.floor(damage * reflect / 100);
        if (refl > 0) {
          boss.hp = Math.max(0, boss.hp - refl);
          victim.damageDone += refl;
          logs.push(`荆棘反伤：${boss.name} 受到 ${refl} 点反弹伤害！`);
        }
      }
    }
  }

  // 阵亡判定（技能/普攻统一收尾）
  for (const m of alive) {
    if (m.snapshot!.hp <= 0 && m.alive) {
      m.alive = false;
      if ((hpBefore.get(m.snapshot!) || 0) > 0) logs.push(`${m.name} 倒下了！`);
    }
  }
  return logs;
}

// ═══════════════════════════════════════════════
// 结算：复用 settleBattle，逐人独立结算（经验/金币按伤害占比加成）
// ═══════════════════════════════════════════════

async function settle(room: RaidRoom, victory: boolean): Promise<void> {
  room.status = "settled";
  room.victory = victory;
  const dungeon = getRaidDungeon(room.dungeonId)!;
  const boss = room.boss!;
  const totalDmg = Math.max(1, room.members.reduce((s, m) => s + m.damageDone, 0));

  for (const m of room.members) {
    const share = m.damageDone / totalDmg;
    // 伤害占比加成：占比 25% 为基准，超出部分最多 +50% 奖励
    const shareBonus = victory ? Math.min(0.5, Math.max(0, share - 1 / room.members.length) * 2) : 0;
    const baseExp = Math.floor(dungeon.baseExp * (1 + shareBonus));
    try {
      if (m.helper || !victory) {
        // 助战 / 战败：无奖励（保留结算画面展示贡献）；战败不扣次数
        // 助战仍累计技能熟练度（正常参与了战斗；仅胜利时入账，与正式成员一致）
        if (m.helper && victory && m.snapshot?.masteryCasts) {
          await applyMasteryStandalone(m.username, m.snapshot.masteryCasts, dungeon.layer).catch(() => []);
        }
        m.result = { exp: 0, gold: 0, diamonds: 0, levelUps: 0, items: [], state: {}, version: 0 } as unknown as SettleResult;
      } else {
        // 掉落逐人独立 roll（个人掉落表 + 全局池，配置内置减半率），避免抢装备
      const drops = victory ? rollDrops(boss.id, dungeon.layer) : [];
      if (victory) {
        // 保底：配置中 chance>=100 的条目不受减半影响（外神专属素材必掉）
        const enemyDef = getEnemyById(boss.id);
        for (const dt of enemyDef?.dropTable || []) {
          if (dt.chance >= 100 && !drops.some((x) => x.itemId === dt.itemId)) {
            drops.push({
              itemId: dt.itemId, name: dt.name, type: dt.type,
              quantity: dt.quantityMin + Math.floor(Math.random() * (dt.quantityMax - dt.quantityMin + 1)),
              quality: dt.quality,
            });
          }
        }
      }
      // 装备条目实例化 + 外神保底装备：阶层随副本层数提升（70→6阶，135→7阶，220→8阶，270→9阶）
      const rolled = drops.map((d) => rollEquipmentDrop(d, Math.random));
      if (victory) {
        const tier = dungeon.layer >= 270 ? 9 : dungeon.layer >= 220 ? 8 : dungeon.layer >= 135 ? 7 : 6;
        rolled.push(rollEquipmentDrop(
          { itemId: `equipment:${tier}`, name: "装备", type: "equipment", quantity: 1, quality: "rare" },
          Math.random,
        ));
      }
      const result = await settleBattle(
        m.username,
        { mode: "raid", layer: dungeon.layer, enemies: [{ id: boss.id, name: boss.name, maxHp: boss.maxHp, hp: boss.hp }] },
        rolled,
        { victory, baseExp, masteryCasts: m.snapshot?.masteryCasts },
      );
      m.result = result || undefined;
      }
    } catch { /* 单人结算失败不影响全队 */ }
    // 胜利才扣当日共享次数（助战不扣）
    if (victory && !m.helper) await consumeRaidDaily(m.username).catch(() => {});
    // 保留玩家→房间映射 5 分钟，供客户端拉取结算画面；查看结果后由 leave 清理
    await getRedis().setex(playerKey(m.username), 300, room.id);
  }

  await storeRoom(room);
  await pushLog(room.id, room.round, [
    victory
      ? `═══ 讨伐成功！奖励已发放（伤害占比越高奖励越多）═══`
      : `═══ 讨伐失败，未能获得奖励（挑战次数不扣除）═══`,
    ...room.members.map((m) => `${m.name} 总伤害 ${m.damageDone.toLocaleString()}（${Math.round(m.damageDone / totalDmg * 100)}%）${m.helper ? "（助战，无奖励）" : ""}`),
  ]);
}

// ═══════════════════════════════════════════════
// 状态轮询视图（前端唯一同步通道）
// ═══════════════════════════════════════════════

export async function getRaidState(username: string, afterSeq: number): Promise<{
  inRoom: boolean;
  room?: {
    id: string; inviteCode: string; leader: string; dungeonId: string;
    status: string; round: number; victory?: boolean;
    members: Array<{ username: string; name: string; level: number; slot: number; alive: boolean; isLeader: boolean; helper: boolean }>;
    boss?: { name: string; hp: number; maxHp: number; statuses: unknown[] };
    formation: Array<{ slot: number; name: string; hp: number; maxHp: number; alive: boolean }>;
    myActionSubmitted: boolean; myAlive: boolean;
    result?: SettleResult;
  };
  logs: RaidLogEntry[];
}> {
  const redis = getRedis();
  const roomId = await redis.get(playerKey(username));
  if (!roomId) return { inRoom: false, logs: [] };

  await maybeAdvanceRound(roomId); // 懒心跳：轮询驱动回合推进

  const room = await loadRoom(roomId);
  if (!room) return { inRoom: false, logs: [] };

  const rawLogs = await redis.lrange(logKey(room.id), 0, -1);
  const logs = rawLogs
    .map((l) => { try { return JSON.parse(l) as RaidLogEntry; } catch { return null; } })
    .filter((l): l is RaidLogEntry => !!l && l.seq > afterSeq);

  const me = room.members.find((m) => m.username === username);
  const fighters = room.members.filter((m) => m.snapshot);

  return {
    inRoom: true,
    room: {
      id: room.id, inviteCode: room.inviteCode, leader: room.leader,
      dungeonId: room.dungeonId, status: room.status, round: room.round, victory: room.victory,
      members: room.members
        .sort((a, b) => a.slot - b.slot)
        .map((m) => ({
          username: m.username, name: m.name, level: m.level, slot: m.slot,
          alive: m.alive, isLeader: m.username === room.leader, helper: !!m.helper,
        })),
      boss: room.boss ? {
        id: room.boss.id, name: room.boss.name, hp: room.boss.hp, maxHp: room.boss.maxHp,
        statuses: room.boss.statuses || [],
      } : undefined,
      formation: fighters
        .sort((a, b) => a.slot - b.slot)
        .map((m) => ({
          slot: m.slot, name: m.name,
          hp: m.snapshot!.hp, maxHp: m.snapshot!.maxHp, alive: m.alive,
        })),
      myActionSubmitted: me ? me.actedRound === room.round : false,
      myAlive: me ? me.alive && (me.snapshot?.hp ?? 0) > 0 : false,
      result: me?.result,
    },
    logs,
  };
}
