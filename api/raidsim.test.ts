// 外神虚影强度模拟：真实构筑（职业套装+饰品，按副本门槛等级）四人满编队伍打四位外神
// 阵容：1号位战士(前排承伤) / 2号位牧师 / 3号位法师 / 4号位刺客(后排)
// 每个副本跑 N 场（换时间戳换种子），统计胜率/回合数/存活数
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── 内存 Redis ───
const store = new Map<string, string>();
const lists = new Map<string, string[]>();
const redisMock = {
  get: async (k: string) => store.get(k) ?? null,
  set: async (k: string, v: string, ...args: unknown[]) => {
    if (args.includes("NX") && store.has(k)) return null;
    store.set(k, v);
    return "OK";
  },
  setex: async (k: string, _ttl: number, v: string) => { store.set(k, v); return "OK"; },
  del: async (...ks: string[]) => { let n = 0; for (const k of ks) { if (store.delete(k)) n++; if (lists.delete(k)) n++; } return n; },
  incr: async (k: string) => { const v = (parseInt(store.get(k) || "0") + 1); store.set(k, String(v)); return v; },
  rpush: async (k: string, v: string) => { const l = lists.get(k) || []; l.push(v); lists.set(k, l); return l.length; },
  ltrim: async (k: string, start: number, end: number) => { const l = lists.get(k) || []; lists.set(k, l.slice(start < 0 ? l.length + start : start, end < 0 ? l.length + end + 1 : end + 1)); return "OK"; },
  lrange: async (k: string, _s: number, _e: number) => lists.get(k) || [],
  expire: async () => 1,
};
vi.mock("../api/services/redis-service", () => ({ getRedis: () => redisMock }));
vi.mock("../api/services/battle-settle-service", () => ({
  settleBattle: async (_u: string, _s: unknown, _d: unknown, opts: { victory: boolean; baseExp: number }) => ({
    exp: opts.victory ? opts.baseExp : 0, gold: 0, diamonds: 0, levelUps: 0, items: [], state: {}, version: 1,
  }),
}));

import { recomputePlayer } from "../api/services/character-service";
import { getItemById, getConfigSync } from "../api/services/config-service";
import * as raidService from "../api/services/raid-service";

// 职业技能池（从配表读取，每职业带上全部本职业主动技能，自动战斗 AI 自行选用）
function classSkills(classId: string): string[] {
  const data = getConfigSync("skills") as { skills?: Array<{ id: string; classId?: string; type?: string }> };
  return (data.skills || []).filter((s) => s.classId === classId && s.type !== "passive").map((s) => s.id);
}

// ─── 构筑：按副本门槛等级穿对应阶的全套装备 ───
const CLASSES = ["warrior", "priest", "mage", "assassin"] as const;
const NAMES = ["战无敌", "奶大力", "法通天", "刺无影"];
const USERS = ["u_war", "u_pri", "u_mag", "u_ass"];

function buildSnapshot(classId: string, name: string, level: number, gearTier: number, enhance: number) {
  const equipment: Record<string, unknown> = {};
  const slots = ["weapon", "helmet", "armor", "leggings", "boots"];
  for (const slot of slots) {
    const tpl = getItemById(`eq_${classId}_${gearTier}_${slot}`);
    if (tpl) equipment[slot] = { uid: `${classId}_${slot}`, id: tpl.id, name: tpl.name, type: "equipment", slot, quality: "epic", quantity: 1, setId: tpl.setId, setTier: tpl.setTier, stats: tpl.stats, enhanceLevel: enhance };
  }
  const accs: Array<[string, string]> = [["necklace", `acc_neck_${gearTier}`], ["ring1", `acc_ring_${gearTier}`], ["ring2", `acc_ringb_${gearTier}`], ["offhand", `acc_off_${gearTier}`]];
  for (const [slot, id] of accs) {
    const tpl = getItemById(id);
    if (tpl) equipment[slot] = { uid: `${classId}_${slot}`, id: tpl.id, name: tpl.name, type: "equipment", slot: tpl.slot, quality: "epic", quantity: 1, setTier: tpl.setTier, stats: tpl.stats, enhanceLevel: enhance };
  }
  const p = {
    name, classId, level, exp: 0, gold: 0, diamonds: 0, tier: gearTier, maxLayer: gearTier * 10,
    hp: 1, maxHp: 1, mp: 0, maxMp: 0, atk: 0, def: 0, mag: 0, mdef: 0, agi: 0, luk: 0, con: 0, wil: 0,
    skills: [] as string[], skillPoints: 0,
  };
  const r = recomputePlayer(p as never, equipment as never, {});
  return {
    level,
    player: {
      id: name, name,
      hp: r.stats.maxHp, maxHp: r.stats.maxHp, mp: r.stats.maxMp, maxMp: r.stats.maxMp,
      atk: r.stats.atk, def: r.stats.def, mag: r.stats.mag, mdef: r.stats.mdef,
      agi: r.stats.agi, luk: r.stats.luk, con: r.stats.con, wil: r.stats.wil,
      skills: classSkills(classId), isPlayer: true, element: "none", statuses: [], cooldowns: {}, mods: { ...r.combatMods, ...r.utilityMods },
    },
  };
}

// 当前模拟上下文：等级/装备阶/强化/技能模式（all=全技能毕业，starter=只有起手2技能）
let ctx = { level: 70, gearTier: 4, enhance: 0, skillsMode: "all" as "all" | "starter" };
vi.mock("../api/services/build-lock-service", () => ({
  getBuildSnapshot: async (u: string) => {
    const i = USERS.indexOf(u);
    if (i < 0) return null;
    const snap = buildSnapshot(CLASSES[i], NAMES[i], ctx.level, ctx.gearTier, ctx.enhance);
    if (ctx.skillsMode === "starter") snap.player.skills = snap.player.skills.slice(0, 2);
    return snap;
  },
}));

const { createRoom, joinRoom, setSlot, startRaid, getRaidState, maybeAdvanceRound, leaveRoom, getRaidDungeons } = raidService;

async function runOneRaid(dungeonId: string): Promise<{ victory: boolean; rounds: number; alive: number; bossHpLeft: number; bossMaxHp: number }> {
  const { roomId, inviteCode } = await createRoom(USERS[0], dungeonId);
  for (let i = 1; i < 4; i++) await joinRoom(USERS[i], inviteCode);
  await setSlot(USERS[1], 2); await setSlot(USERS[2], 3); await setSlot(USERS[3], 4); // 战士1 牧师2 法师3 刺客4
  await startRaid(USERS[0]);
  let bossMaxHp = 0;
  for (let round = 0; round < 100; round++) {
    vi.setSystemTime(Date.now() + 3100);
    await maybeAdvanceRound(roomId);
    const st = await getRaidState(USERS[0], 0);
    if (st.room?.boss) bossMaxHp = st.room.boss.maxHp;
    if (st.room?.status === "settled") {
      const alive = st.room.formation.filter((f) => f.alive).length;
      const result = { victory: !!st.room.victory, rounds: st.room.round, alive, bossHpLeft: st.room.boss?.hp ?? 0, bossMaxHp };
      return result;
    }
  }
  const st = await getRaidState(USERS[0], 0);
  return { victory: false, rounds: 999, alive: 0, bossHpLeft: st.room?.boss?.hp ?? 0, bossMaxHp };
}

describe("外神虚影强度模拟", () => {
  beforeEach(() => {
    store.clear(); lists.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
  });

  it("四外神 × 门槛等级毕业装四人队 × 10 场", async () => {
    const dungeons = getRaidDungeons();
    const tierByLevel: Record<number, number> = { 70: 4, 135: 6, 220: 8, 270: 9 };
    const N = 10;
    const report: string[] = [];
    for (const d of dungeons) {
      ctx = { level: d.minLevel, gearTier: tierByLevel[d.minLevel] ?? 9, enhance: 0, skillsMode: "all" };
      let wins = 0, totalRounds = 0, totalAlive = 0, totalBossPct = 0;
      for (let k = 0; k < N; k++) {
        const r = await runOneRaid(d.id);
        if (r.victory) wins++;
        totalRounds += Math.min(r.rounds, 90);
        totalAlive += r.alive;
        totalBossPct += r.bossMaxHp ? r.bossHpLeft / r.bossMaxHp : 0;
        for (const u of USERS) await leaveRoom(u).catch(() => undefined);
        // 清空当日计数，避免触发每日上限
        for (const key of [...store.keys()]) if (key.startsWith("raid:daily:")) store.delete(key);
        vi.setSystemTime(Date.now() + 61000);
      }
      report.push(
        `${d.name}(Lv.${d.minLevel} 阶${ctx.gearTier}): 胜率 ${wins}/${N}，平均 ${(totalRounds / N).toFixed(1)} 回合，平均存活 ${(totalAlive / N).toFixed(1)}/4，败局BOSS剩余血量 ${(totalBossPct / (N - wins || 1) * 100).toFixed(0)}%`,
      );
    }
    console.log("\n═══ 模拟结果 ═══\n" + report.join("\n"));
    expect(report.length).toBe(4);
  }, 120000);

  it("平民队（同装备但只带起手 2 技能）对照组", async () => {
    const dungeons = getRaidDungeons();
    const tierByLevel: Record<number, number> = { 70: 4, 135: 6, 220: 8, 270: 9 };
    const N = 10;
    const report: string[] = [];
    for (const d of dungeons) {
      ctx = { level: d.minLevel, gearTier: tierByLevel[d.minLevel] ?? 9, enhance: 0, skillsMode: "starter" };
      let wins = 0, totalRounds = 0, totalAlive = 0;
      for (let k = 0; k < N; k++) {
        const r = await runOneRaid(d.id);
        if (r.victory) wins++;
        totalRounds += Math.min(r.rounds, 90);
        totalAlive += r.alive;
        for (const u of USERS) await leaveRoom(u).catch(() => undefined);
        for (const key of [...store.keys()]) if (key.startsWith("raid:daily:")) store.delete(key);
        vi.setSystemTime(Date.now() + 61000);
      }
      report.push(`${d.name}(Lv.${d.minLevel}): 胜率 ${wins}/${N}，平均 ${(totalRounds / N).toFixed(1)} 回合，平均存活 ${(totalAlive / N).toFixed(1)}/4`);
    }
    console.log("\n═══ 平民队对照 ═══\n" + report.join("\n"));
    expect(report.length).toBe(4);
  }, 120000);
});
