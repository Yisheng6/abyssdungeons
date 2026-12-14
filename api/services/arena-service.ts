// 幻妄天梯（异步 3v3 PvP）
// - 编队：从玩家已创建的多职业存档中选 3 个化身（攻/守两套阵容）
// - 对战：攻方实时结算 vs 守方镜像（AI 自动出招），服务端一次性模拟完整场战斗
// - 天梯分：Elo（K=32），Redis 有序集合 arena:rating；每日挑战次数限 10 次
import { getRedis } from "./redis-service";
import { loadState, writeState } from "./char-state-service";
import { recomputePlayer, gainExp, applyRecompute } from "./character-service";
import { getClassById, getSkillById, getConfigSync } from "./config-service";
import { resolveCombat, type Combatant, type CombatAction } from "./combat-service";
import { applyMastery } from "./battle-settle-service";
import { logOp } from "./oplog-service";
import { getConfigSync } from "./config-service";

export interface ArenaConfig {
  id: string; name: string; desc: string;
  teamSize: number; dailyChallenges: number; maxRounds: number;
  rating: { base: number; k: number; matchRange: number };
  rewards: { winGold: number; winGoldPerRating: number; winDiamonds: number; winExpPerLevel: number; loseGold: number };
  ranks: Array<{ min: number; name: string }>;
}

export function getArenaConfig(): ArenaConfig {
  return getConfigSync("arena") as unknown as ArenaConfig;
}

const RATING_KEY = "arena:rating";
const NAME_KEY = "arena:names";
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

// ─── 天梯分 ───
export async function getRating(username: string): Promise<number> {
  const s = await getRedis().zscore(RATING_KEY, username.toLowerCase());
  return s === null ? getArenaConfig().rating.base : Number(s);
}
async function setRating(username: string, rating: number, displayName: string): Promise<void> {
  const r = getRedis();
  await r.zadd(RATING_KEY, rating, username.toLowerCase());
  await r.hset(NAME_KEY, username.toLowerCase(), displayName);
}
export async function getRank(username: string, rating: number): Promise<number> {
  const r = await getRedis().zrevrank(RATING_KEY, username.toLowerCase());
  return r === null ? 0 : r + 1;
}
export function rankName(rating: number): string {
  const ranks = [...getArenaConfig().ranks].sort((a, b) => b.min - a.min);
  return (ranks.find((x) => rating >= x.min) || getArenaConfig().ranks[0]).name;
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
        // 播报加化身名前缀；过滤单体视角的胜利/战败语句
        for (const line of r.logs) {
          if (line.includes("战斗胜利") || line.includes("你被击败")) continue;
          logs.push(`【${m.name}】${line.replace(/^你/, "")}`);
        }
        if (foes.every((e) => e.hp <= 0)) { winner = side; break; }
      }
      if (winner) break;
    }
  }
  // 超时：按队伍总剩余血量百分比判定，持平则守方胜
  if (!winner) {
    const pct = (t: Combatant[]) => t.reduce((s, m) => s + Math.max(0, m.hp) / m.maxHp, 0) / t.length;
    winner = pct(teamA) > pct(teamB) ? "A" : "B";
    logs.push(`═══ ${cfg.maxRounds} 回合战罢，按剩余战力判定 ═══`);
  }
  const view = (t: Combatant[]) => t.map((m) => ({ name: m.name, hpPct: Math.round(Math.max(0, m.hp) / m.maxHp * 100) }));
  return { winner, rounds: Math.min(round, cfg.maxRounds), logs, teamA: view(teamA), teamB: view(teamB) };
}

// ─── 对手匹配 ───
export async function findOpponents(username: string): Promise<Array<{ username: string; name: string; rating: number; defense: Array<{ classId: string; level: number; name: string }> }>> {
  const cfg = getArenaConfig();
  const me = username.toLowerCase();
  const my = await getRating(me);
  const r = getRedis();
  let rows = await r.zrangebyscore(RATING_KEY, my - cfg.rating.matchRange, my + cfg.rating.matchRange);
  if (rows.length < 6) {
    rows = await r.zrange(RATING_KEY, 0, 49);
  }
  const names = await r.hgetall(NAME_KEY);
  const out: Array<{ username: string; name: string; rating: number; defense: Array<{ classId: string; level: number; name: string }> }> = [];
  for (const u of rows) {
    if (u === me) continue;
    const rating = await getRating(u);
    const rec = await loadState(u);
    if (!rec?.state?.player) continue;
    const def = getFormation(rec.state as Record<string, any>, "defense")
      .map((cid) => ({ classId: cid, level: rec.state.classSaves?.[cid]?.player?.level || 1, name: getClassById(cid)?.name || cid }));
    if (def.length < cfg.teamSize) continue;
    out.push({ username: u, name: names[u] || rec.state.player.name || u, rating, defense: def });
    if (out.length >= 8) break;
  }
  return out.sort((a, b) => Math.abs(a.rating - my) - Math.abs(b.rating - my));
}

// ─── 每日挑战次数 ───
export async function getArenaDaily(username: string): Promise<{ used: number; limit: number }> {
  const used = Number((await getRedis().get(dailyKey(username))) || 0);
  return { used, limit: getArenaConfig().dailyChallenges };
}

// ─── 挑战 ───
export interface ChallengeResult {
  victory: boolean;
  rounds: number;
  logs: string[];
  ratingBefore: number;
  ratingAfter: number;
  oppRatingBefore: number;
  rankName: string;
  rewards: { exp: number; gold: number; diamonds: number };
  teamA: Array<{ name: string; hpPct: number }>;
  teamB: Array<{ name: string; hpPct: number }>;
  masteryUps: Array<{ skillId: string; name: string; level: number }>;
  daily: { used: number; limit: number };
  state: unknown;
  version: number;
}

export async function challenge(username: string, targetUsername: string): Promise<ChallengeResult> {
  const cfg = getArenaConfig();
  const me = username.toLowerCase();
  const opp = targetUsername.toLowerCase();
  if (me === opp) throw new Error("不能挑战自己");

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

  const ra = await getRating(me);
  const rb = await getRating(opp);

  const battle = simulateArenaBattle(teamA, teamB);
  const victory = battle.winner === "A";

  // Elo 天梯分
  const ea = 1 / (1 + Math.pow(10, (rb - ra) / 400));
  const k = cfg.rating.k;
  const ra2 = Math.max(0, Math.round(ra + k * ((victory ? 1 : 0) - ea)));
  const rb2 = Math.max(0, Math.round(rb + k * ((victory ? 0 : 1) - (1 - ea))));
  await setRating(me, ra2, sA.player.name || me);
  await setRating(opp, rb2, sB.player.name || opp);

  // 奖励（攻方独享；守方镜像不损不失）
  const rw = cfg.rewards;
  const avgLv = Math.round(atkIds.reduce((s, cid) => s + (sA.classSaves[cid].player.level || 1), 0) / atkIds.length);
  const rewards = victory
    ? { exp: rw.winExpPerLevel * avgLv, gold: Math.round(rw.winGold + rb * rw.winGoldPerRating), diamonds: rw.winDiamonds }
    : { exp: 0, gold: rw.loseGold, diamonds: 0 };

  const p = sA.player;
  const ups = rewards.exp > 0 ? gainExp(p, rewards.exp) : 0;
  p.gold = (p.gold || 0) + rewards.gold;
  p.diamonds = (p.diamonds || 0) + rewards.diamonds;
  if (ups > 0) applyRecompute(p, sA.equipment || {}, sA.talents || {});
  // 攻方三个化身的技能施放计入熟练度
  const casts: Record<string, number> = {};
  for (const m of teamA) {
    for (const [sid, n] of Object.entries(m.masteryCasts || {})) casts[sid] = (casts[sid] || 0) + n;
  }
  const masteryUps = applyMastery(p, casts, p.level || 1);
  const version = await writeState(me, sA);

  // 每日计数（挑战即消耗）
  const r = getRedis();
  const key = dailyKey(me);
  await r.incr(key);
  await r.expire(key, secsToCnMidnight());

  logOp(username, "arena_challenge", victory,
    `${victory ? "胜" : "负"} vs ${sB.player.name || opp}（${ra}→${ra2}）回合${battle.rounds} 金币+${rewards.gold}${rewards.diamonds ? ` 钻石+${rewards.diamonds}` : ""}`,
    version);

  return {
    victory, rounds: battle.rounds, logs: battle.logs,
    ratingBefore: ra, ratingAfter: ra2, oppRatingBefore: rb, rankName: rankName(ra2),
    rewards, teamA: battle.teamA, teamB: battle.teamB, masteryUps,
    daily: { used: daily.used + 1, limit: daily.limit },
    state: sA, version,
  };
}

/** 登记上榜：顺延站位——按入榜顺序站榜尾（每名 −10 分），想上升需挑战前面的玩家 */
export async function registerOnLadder(username: string): Promise<{ ok: boolean; message: string; rating?: number; rank?: number }> {
  const existing = await getRedis().zscore(RATING_KEY, username.toLowerCase());
  if (existing !== null) return { ok: false, message: "你已在天梯榜上" };
  const rec = await loadState(username);
  if (!rec?.state?.player) throw new Error("角色不存在");
  const s = rec.state as Record<string, any>;
  const cfg = getArenaConfig();
  const defense = getFormation(s, "defense");
  if (defense.length < cfg.teamSize) throw new Error(`需要创建至少 ${cfg.teamSize} 个职业角色才能上榜（镜像需要完整阵容）`);
  const r = getRedis();
  const count = await r.zcard(RATING_KEY);
  // 榜尾顺延：第 1 人 1000，第 2 人 990，第 3 人 980……下限保底 500
  const rating = Math.max(500, cfg.rating.base - count * 10);
  await setRating(username, rating, s.player.name || username);
  logOp(username, "arena_register", true, `登记上榜（第 ${count + 1} 位，${rating} 分）`, rec.version);
  return { ok: true, message: "已上榜", rating, rank: count + 1 };
}

/** 天梯榜（前 N 名） */
export async function getArenaTop(count = 20): Promise<Array<{ rank: number; username: string; name: string; rating: number; rankName: string }>> {
  const r = getRedis();
  const rows = await r.zrevrange(RATING_KEY, 0, count - 1, "WITHSCORES");
  const names = await r.hgetall(NAME_KEY);
  const out: Array<{ rank: number; username: string; name: string; rating: number; rankName: string }> = [];
  for (let i = 0; i < rows.length; i += 2) {
    const u = rows[i];
    const rating = Number(rows[i + 1]);
    out.push({ rank: i / 2 + 1, username: u, name: names[u] || u, rating, rankName: rankName(rating) });
  }
  return out;
}

// 供测试：清空榜（不在生产路由暴露）
export async function _resetArenaForTest(): Promise<void> {
  const r = getRedis();
  await r.del(RATING_KEY);
  await r.del(NAME_KEY);
}
