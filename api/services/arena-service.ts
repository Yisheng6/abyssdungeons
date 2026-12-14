// 幻妄天梯（席位制 3v3 PvP）
// - 30 个固定席位；空位可直接上榜，占位需挑战现任席位者
// - 挑战胜利：挑战者坐上该席位，被挑战者直接下榜
// - 排名高者（席位号小）挑战排名低者：胜利只计战绩，席位不变
// - 编队：从多职业存档选 3 个化身（攻/守两套阵容）；守方镜像由 AI 操控
import { getRedis } from "./redis-service";
import { loadState, writeState } from "./char-state-service";
import { recomputePlayer, gainExp, applyRecompute } from "./character-service";
import { getClassById, getSkillById, getConfigSync } from "./config-service";
import { resolveCombat, type Combatant, type CombatAction } from "./combat-service";
import { applyMastery } from "./battle-settle-service";
import { logOp } from "./oplog-service";

export interface ArenaConfig {
  id: string; name: string; desc: string;
  teamSize: number; totalSlots: number; dailyChallenges: number; maxRounds: number;
  rewards: { winGold: number; winGoldPerRank: number; winDiamonds: number; winExpPerLevel: number; loseGold: number };
  ranks: Array<{ maxSlot: number; name: string }>; // 按席位号分档
}

export function getArenaConfig(): ArenaConfig {
  return getConfigSync("arena") as unknown as ArenaConfig;
}

const SLOTS_KEY = "arena:slots";       // hash: slot(1..30) → username
const USER_SLOT_KEY = "arena:user_slot"; // hash: username → slot
const NAME_KEY = "arena:names";        // hash: username → 显示名
const dailyKey = (username: string) => {
  const d = new Date(Date.now() + 8 * 3600 * 1000); // 北京时间
  return `arena:daily:${username.toLowerCase()}:${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
};
const secsToCnMidnight = () => {
  const now = Date.now() + 8 * 3600 * 1000;
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - 8 * 3600 * 1000;
  return Math.max(60, Math.floor((next - Date.now()) / 1000));
};

// ─── 席位 ───
export async function getSlotOf(username: string): Promise<number | null> {
  const s = await getRedis().hget(USER_SLOT_KEY, username.toLowerCase());
  return s === null || s === undefined ? null : Number(s);
}

export function rankName(slot: number | null): string {
  const ranks = [...getArenaConfig().ranks].sort((a, b) => a.maxSlot - b.maxSlot);
  if (slot === null) return ranks[ranks.length - 1].name; // 未上榜 = 最后一档（迷惘者）
  return (ranks.find((x) => slot <= x.maxSlot) || ranks[ranks.length - 1]).name;
}

export interface SlotView {
  slot: number;
  username: string | null;
  name: string | null;
  rankName: string;
  defense: Array<{ classId: string; level: number; name: string }>;
}

/** 全部席位（含空位） */
export async function getSlots(): Promise<SlotView[]> {
  const cfg = getArenaConfig();
  const r = getRedis();
  const [slots, names] = await Promise.all([r.hgetall(SLOTS_KEY), r.hgetall(NAME_KEY)]);
  const out: SlotView[] = [];
  for (let slot = 1; slot <= cfg.totalSlots; slot++) {
    const u = slots[String(slot)];
    if (!u) {
      out.push({ slot, username: null, name: null, rankName: rankName(slot), defense: [] });
      continue;
    }
    const rec = await loadState(u);
    const def = rec?.state
      ? getFormation(rec.state as Record<string, any>, "defense")
          .map((cid) => ({ classId: cid, level: rec.state.classSaves?.[cid]?.player?.level || 1, name: getClassById(cid)?.name || cid }))
      : [];
    out.push({ slot, username: u, name: names[u] || rec?.state?.player?.name || u, rankName: rankName(slot), defense: def });
  }
  return out;
}

// ─── 阵容 ───
type ClassSave = { player: Record<string, any>; equipment: Record<string, any> };

/** 已创建职业列表（按等级降序） */
export function availableClasses(state: { classSaves?: Record<string, ClassSave> }): Array<{ classId: string; level: number; name: string }> {
  const out: Array<{ classId: string; level: number; name: string }> = [];
  for (const [cid, cs] of Object.entries(state.classSaves || {})) {
    if (cs?.player?.level) out.push({ classId: cid, level: cs.player.level, name: getClassById(cid)?.name || cid });
  }
  return out.sort((a, b) => b.level - a.level);
}

/** 取阵容：自定义优先，缺省取等级最高的 3 个职业 */
export function getFormation(state: Record<string, any>, kind: "attack" | "defense"): string[] {
  const cfg = getArenaConfig();
  const key = kind === "attack" ? "arenaAttack" : "arenaDefense";
  const custom = (state[key] as string[] | undefined)?.filter((cid) => state.classSaves?.[cid]?.player);
  if (custom && custom.length === cfg.teamSize) return custom;
  return availableClasses(state).slice(0, cfg.teamSize).map((c) => c.classId);
}

export async function setFormation(username: string, kind: "attack" | "defense", classIds: string[]): Promise<{ ok: boolean; message: string }> {
  const cfg = getArenaConfig();
  if (classIds.length !== cfg.teamSize) return { ok: false, message: `需要选择 ${cfg.teamSize} 个职业` };
  if (new Set(classIds).size !== classIds.length) return { ok: false, message: "同一职业不能重复上阵" };
  const rec = await loadState(username);
  if (!rec?.state?.player) return { ok: false, message: "角色不存在" };
  const s = rec.state as Record<string, any>;
  for (const cid of classIds) {
    if (!s.classSaves?.[cid]?.player) return { ok: false, message: `尚未创建职业：${getClassById(cid)?.name || cid}` };
  }
  s[kind === "attack" ? "arenaAttack" : "arenaDefense"] = classIds;
  const version = await writeState(username, s);
  logOp(username, "arena_formation", true, `${kind === "attack" ? "进攻" : "防守"}阵容：${classIds.join("/")}`, version);
  return { ok: true, message: "阵容已保存" };
}

// ─── 上榜（占空位）───
export async function takeSlot(username: string, slot: number): Promise<{ ok: boolean; message: string; slot?: number }> {
  const cfg = getArenaConfig();
  if (slot < 1 || slot > cfg.totalSlots) return { ok: false, message: "席位不存在" };
  const me = username.toLowerCase();
  if ((await getSlotOf(me)) !== null) return { ok: false, message: "你已在天梯榜上" };
  const rec = await loadState(me);
  if (!rec?.state?.player) throw new Error("角色不存在");
  const s = rec.state as Record<string, any>;
  const defense = getFormation(s, "defense");
  if (defense.length < cfg.teamSize) throw new Error(`需要创建至少 ${cfg.teamSize} 个职业角色才能上榜（镜像需要完整阵容）`);
  const r = getRedis();
  // 原子占位：防并发抢同一空位
  const taken = await r.hsetnx(SLOTS_KEY, String(slot), me);
  if (!taken) return { ok: false, message: "该席位刚刚被人占走了" };
  await r.hset(USER_SLOT_KEY, me, String(slot));
  await r.hset(NAME_KEY, me, s.player.name || me);
  logOp(username, "arena_take_slot", true, `上榜占据第 ${slot} 席`, rec.version);
  return { ok: true, message: "已上榜", slot };
}

// ─── 化身构建 ───
function buildAvatar(state: Record<string, any>, classId: string, tag: string): Combatant | null {
  const cs = (state.classSaves || {})[classId] as ClassSave | undefined;
  const p = cs?.player;
  if (!p?.level) return null;
  const r = recomputePlayer(p, cs?.equipment || {}, state.talents || {});
  const clsName = getClassById(classId)?.name || classId;
  return {
    id: `${tag}_${classId}`, uid: `${tag}_${classId}`,
    name: `${p.name || "??"}·${clsName}`,
    hp: r.stats.maxHp, maxHp: r.stats.maxHp,
    mp: r.stats.maxMp, maxMp: r.stats.maxMp,
    atk: r.stats.atk, def: r.stats.def, mag: r.stats.mag, mdef: r.stats.mdef,
    agi: r.stats.agi, luk: r.stats.luk, con: r.stats.con, wil: r.stats.wil,
    skills: Array.isArray(p.skills) ? p.skills : [],
    element: p.element || "none",
    isPlayer: true, statuses: [], cooldowns: {}, mods: r.combatMods,
    mastery: Object.fromEntries(
      Object.entries((p.skillMastery || {}) as Record<string, { level?: number }>).map(([k, v]) => [k, Math.max(1, v?.level || 1)])
    ),
  };
}

// ─── 自动出招（与组队副本同款 AI，目标改为敌方血量最低者）───
function pickTarget(enemies: Combatant[]): Combatant | undefined {
  const alive = enemies.filter((e) => e.hp > 0);
  if (alive.length === 0) return undefined;
  return alive.sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
}

function autoAction(me: Combatant, target: Combatant): CombatAction {
  const hpPct = me.maxHp > 0 ? me.hp / me.maxHp : 1;
  for (const sid of me.skills || []) {
    const sd = getSkillById(sid) as { mpCost?: number; effect?: Record<string, unknown> } | undefined;
    if (!sd) continue;
    if ((me.cooldowns?.[sid] || 0) > 0) continue;
    if (me.mp < (sd.mpCost ?? 10)) continue;
    const eff = sd.effect || {};
    const isHeal = !!(eff.heal || eff.healPercent);
    const hasDot = !!eff.dotDamage;
    const hasDmg = !!(eff.damage || eff.trapDamage);
    const hasBuff = !!(eff.atkBuff || eff.defBuff || eff.magMultiplier || eff.defMultiplier
      || eff.critChanceBuff || eff.dodgeBuff || eff.shield);
    const isDispel = !!eff.dispel;
    if (isHeal && hpPct > 0.7) continue;
    if (hasBuff && !hasDmg && (me.statuses || []).some((s) => s.id === `buff_${sid}`)) continue;
    if (hasDot && (target.statuses || []).some((s) => s.id === `dot_${sid}`)) continue;
    if (isDispel && !(me.statuses || []).some((s) => !s.id.startsWith("buff_"))) continue;
    if (!isHeal && !hasDmg && !hasBuff && !hasDot && !isDispel) continue;
    return { type: "skill", skillId: sid, targetId: target.uid };
  }
  return { type: "attack", targetId: target.uid };
}

// ─── 战斗模拟 ───
export interface ArenaBattleResult {
  winner: "A" | "B";
  rounds: number;
  logs: string[];
  teamA: Array<{ name: string; hpPct: number }>;
  teamB: Array<{ name: string; hpPct: number }>;
}

export function simulateArenaBattle(teamA: Combatant[], teamB: Combatant[]): ArenaBattleResult {
  const cfg = getArenaConfig();
  const logs: string[] = [];
  let winner: "A" | "B" | null = null;
  let round = 0;
  const seedBase = Date.now() ^ Math.floor(Math.random() * 0x7fffffff);

  for (round = 1; round <= cfg.maxRounds && !winner; round++) {
    for (const [side, foes] of [["A", teamB], ["B", teamA]] as Array<["A" | "B", Combatant[]]>) {
      const team = side === "A" ? teamA : teamB;
      for (const m of team) {
        if (m.hp <= 0) continue;
        const target = pickTarget(foes);
        if (!target) break;
        const action = autoAction(m, target);
        const r = resolveCombat(m, foes, action, seedBase + round * 31 + team.indexOf(m) + (side === "B" ? 7 : 0),
          { skipEnemies: true, skipDrops: true });
        for (const line of r.logs) {
          if (line.includes("战斗胜利") || line.includes("你被击败")) continue;
          logs.push(`【${m.name}】${line.replace(/^你/, "")}`);
        }
        if (foes.every((e) => e.hp <= 0)) { winner = side; break; }
      }
      if (winner) break;
    }
  }
  if (!winner) {
    const pct = (t: Combatant[]) => t.reduce((s, m) => s + Math.max(0, m.hp) / m.maxHp, 0) / t.length;
    winner = pct(teamA) > pct(teamB) ? "A" : "B";
    logs.push(`═══ ${cfg.maxRounds} 回合战罢，按剩余战力判定 ═══`);
  }
  const view = (t: Combatant[]) => t.map((m) => ({ name: m.name, hpPct: Math.round(Math.max(0, m.hp) / m.maxHp * 100) }));
  return { winner, rounds: Math.min(round, cfg.maxRounds), logs, teamA: view(teamA), teamB: view(teamB) };
}

// ─── 每日挑战次数 ───
export async function getArenaDaily(username: string): Promise<{ used: number; limit: number }> {
  const used = Number((await getRedis().get(dailyKey(username))) || 0);
  return { used, limit: getArenaConfig().dailyChallenges };
}

// ─── 挑战席位 ───
export interface ChallengeResult {
  victory: boolean;
  rounds: number;
  logs: string[];
  targetSlot: number;
  mySlotBefore: number | null;
  mySlotAfter: number | null;
  slotChanged: boolean;     // 胜利且席位发生变动（高位胜低位不变）
  defenderName: string;
  rewards: { exp: number; gold: number; diamonds: number };
  teamA: Array<{ name: string; hpPct: number }>;
  teamB: Array<{ name: string; hpPct: number }>;
  masteryUps: Array<{ skillId: string; name: string; level: number }>;
  daily: { used: number; limit: number };
  state: unknown;
  version: number;
}

export async function challenge(username: string, targetSlot: number): Promise<ChallengeResult> {
  const cfg = getArenaConfig();
  const me = username.toLowerCase();
  if (targetSlot < 1 || targetSlot > cfg.totalSlots) throw new Error("席位不存在");

  const r = getRedis();
  const opp = await r.hget(SLOTS_KEY, String(targetSlot));
  if (!opp) throw new Error("该席位无人占据，可直接上榜");
  if (opp === me) throw new Error("不能挑战自己");

  const mySlot = await getSlotOf(me);

  const daily = await getArenaDaily(me);
  if (daily.used >= daily.limit) throw new Error(`今日挑战次数已用完（${daily.used}/${daily.limit}）`);

  const [recA, recB] = await Promise.all([loadState(me), loadState(opp)]);
  if (!recA?.state?.player) throw new Error("角色不存在");
  if (!recB?.state?.player) throw new Error("对手不存在");
  const sA = recA.state as Record<string, any>;
  const sB = recB.state as Record<string, any>;

  const atkIds = getFormation(sA, "attack");
  const defIds = getFormation(sB, "defense");
  if (atkIds.length < cfg.teamSize) throw new Error(`需要至少创建 ${cfg.teamSize} 个职业角色才能参战`);
  if (defIds.length < cfg.teamSize) throw new Error("对手阵容不完整，无法挑战");

  const teamA = atkIds.map((cid, i) => buildAvatar(sA, cid, `A${i}`)).filter(Boolean) as Combatant[];
  const teamB = defIds.map((cid, i) => buildAvatar(sB, cid, `B${i}`)).filter(Boolean) as Combatant[];
  if (teamA.length !== cfg.teamSize || teamB.length !== cfg.teamSize) throw new Error("阵容构建失败");

  const battle = simulateArenaBattle(teamA, teamB);
  const victory = battle.winner === "A";

  // 席位变动：低位/未上榜 胜 → 坐上该席位，守方下榜；高位胜低位 → 席位不变
  let slotChanged = false;
  let mySlotAfter: number | null = mySlot;
  if (victory && (mySlot === null || mySlot > targetSlot)) {
    // 守方下榜
    await r.hdel(USER_SLOT_KEY, opp);
    // 挑战者让出原席位（若有）
    if (mySlot !== null) await r.hdel(SLOTS_KEY, String(mySlot));
    await r.hset(SLOTS_KEY, String(targetSlot), me);
    await r.hset(USER_SLOT_KEY, me, String(targetSlot));
    slotChanged = true;
    mySlotAfter = targetSlot;
  }
  await r.hset(NAME_KEY, me, sA.player.name || me);
  await r.hset(NAME_KEY, opp, sB.player.name || opp);

  // 奖励（攻方独享；守方镜像不损不失）
  const rw = cfg.rewards;
  const avgLv = Math.round(atkIds.reduce((s, cid) => s + (sA.classSaves[cid].player.level || 1), 0) / atkIds.length);
  const rewards = victory
    ? { exp: rw.winExpPerLevel * avgLv, gold: Math.round(rw.winGold + (cfg.totalSlots - targetSlot) * rw.winGoldPerRank), diamonds: rw.winDiamonds }
    : { exp: 0, gold: rw.loseGold, diamonds: 0 };

  const p = sA.player;
  const ups = rewards.exp > 0 ? gainExp(p, rewards.exp) : 0;
  p.gold = (p.gold || 0) + rewards.gold;
  p.diamonds = (p.diamonds || 0) + rewards.diamonds;
  if (ups > 0) applyRecompute(p, sA.equipment || {}, sA.talents || {});
  const casts: Record<string, number> = {};
  for (const m of teamA) {
    for (const [sid, n] of Object.entries(m.masteryCasts || {})) casts[sid] = (casts[sid] || 0) + n;
  }
  const masteryUps = applyMastery(p, casts, p.level || 1);
  const version = await writeState(me, sA);

  const key = dailyKey(me);
  await r.incr(key);
  await r.expire(key, secsToCnMidnight());

  logOp(username, "arena_challenge", victory,
    `${victory ? "胜" : "负"} vs ${sB.player.name || opp}（第${targetSlot}席）回合${battle.rounds}${slotChanged ? ` 坐上第${targetSlot}席` : ""} 金币+${rewards.gold}${rewards.diamonds ? ` 钻石+${rewards.diamonds}` : ""}`,
    version);

  return {
    victory, rounds: battle.rounds, logs: battle.logs,
    targetSlot, mySlotBefore: mySlot, mySlotAfter, slotChanged,
    defenderName: sB.player.name || opp,
    rewards, teamA: battle.teamA, teamB: battle.teamB, masteryUps,
    daily: { used: daily.used + 1, limit: daily.limit },
    state: sA, version,
  };
}

// 供测试：清空榜（不在生产路由暴露）
export async function _resetArenaForTest(): Promise<void> {
  const r = getRedis();
  await r.del(SLOTS_KEY);
  await r.del(USER_SLOT_KEY);
  await r.del(NAME_KEY);
}
