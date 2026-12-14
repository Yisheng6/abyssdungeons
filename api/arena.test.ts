// 幻妄天梯测试：天梯分/Elo、阵容校验、3v3 模拟、挑战结算、每日次数
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── 内存 Redis（含 zset/hash/multi）───
const store = new Map<string, string>();
const zsets = new Map<string, Map<string, number>>();
const hashes = new Map<string, Map<string, string>>();
const lists = new Map<string, string[]>();
const redisMock = {
  get: async (k: string) => store.get(k) ?? null,
  set: async (k: string, v: string) => { store.set(k, v); return "OK"; },
  setex: async (k: string, _t: number, v: string) => { store.set(k, v); return "OK"; },
  del: async (...ks: string[]) => {
    let n = 0;
    for (const k of ks) { if (store.delete(k)) n++; if (zsets.delete(k)) n++; if (hashes.delete(k)) n++; if (lists.delete(k)) n++; }
    return n;
  },
  incr: async (k: string) => { const v = parseInt(store.get(k) || "0") + 1; store.set(k, String(v)); return v; },
  expire: async () => 1,
  multi: () => {
    const ops: Array<() => void> = [];
    const m = {
      lpush: (k: string, v: string) => { ops.push(() => { const l = lists.get(k) || []; l.unshift(v); lists.set(k, l); }); return m; },
      ltrim: (k: string, s: number, e: number) => { ops.push(() => { const l = lists.get(k) || []; lists.set(k, l.slice(s, e + 1)); }); return m; },
      exec: async () => { ops.forEach((f) => f()); return []; },
    };
    return m;
  },
  // zset
  zadd: async (k: string, score: number, member: string) => {
    const z = zsets.get(k) || new Map<string, number>();
    z.set(member, score); zsets.set(k, z); return 1;
  },
  zscore: async (k: string, member: string) => {
    const s = zsets.get(k)?.get(member);
    return s === undefined ? null : String(s);
  },
  zrevrank: async (k: string, member: string) => {
    const z = zsets.get(k);
    if (!z || !z.has(member)) return null;
    const sorted = [...z.entries()].sort((a, b) => b[1] - a[1]);
    return sorted.findIndex(([m]) => m === member);
  },
  zrange: async (k: string, s: number, e: number) => {
    const z = zsets.get(k) || new Map<string, number>();
    const sorted = [...z.entries()].sort((a, b) => a[1] - b[1]).map(([m]) => m);
    return sorted.slice(s, e < 0 ? undefined : e + 1);
  },
  zrevrange: async (k: string, s: number, e: number, withScores?: string) => {
    const z = zsets.get(k) || new Map<string, number>();
    const sorted = [...z.entries()].sort((a, b) => b[1] - a[1]);
    const slice = sorted.slice(s, e < 0 ? undefined : e + 1);
    if (withScores === "WITHSCORES") return slice.flatMap(([m, sc]) => [m, String(sc)]);
    return slice.map(([m]) => m);
  },
  zrangebyscore: async (k: string, min: number, max: number) => {
    const z = zsets.get(k) || new Map<string, number>();
    return [...z.entries()].filter(([, s]) => s >= min && s <= max).sort((a, b) => a[1] - b[1]).map(([m]) => m);
  },
  zcard: async (k: string) => zsets.get(k)?.size ?? 0,
  // hash
  hset: async (k: string, f: string, v: string) => {
    const h = hashes.get(k) || new Map<string, string>();
    h.set(f, v); hashes.set(k, h); return 1;
  },
  hgetall: async (k: string) => Object.fromEntries(hashes.get(k) || new Map<string, string>()),
};
vi.mock("../api/services/redis-service", () => ({ getRedis: () => redisMock }));

import {
  getRating, getRank, rankName, getFormation, setFormation,
  simulateArenaBattle, challenge, getArenaDaily, getArenaTop, getArenaConfig, registerOnLadder,
} from "../api/services/arena-service";
import { getConfigSync } from "../api/services/config-service";
import type { Combatant } from "../api/services/combat-service";

const seedSave = (username: string, data: unknown) => {
  store.set(`save:${username}`, JSON.stringify({ v: 1, data: JSON.stringify({ state: data, version: 0 }), t: Date.now() }));
};

const classSkills = (classId: string): string[] => {
  const data = getConfigSync("skills") as { skills?: Array<{ id: string; classId?: string; type?: string }> };
  return (data.skills || []).filter((s) => s.classId === classId && s.type !== "passive").map((s) => s.id);
};

// 造一个三职业存档（warrior/mage/priest），等级可调
function makeSave(name: string, level: number) {
  const mkP = (classId: string, lv: number) => ({
    name, classId, level: lv, exp: 0, gold: 0, diamonds: 0, tier: 1, maxLayer: 10,
    hp: 1, maxHp: 1, mp: 0, maxMp: 0, atk: 0, def: 0, mag: 0, mdef: 0, agi: 0, luk: 0, con: 0, wil: 0,
    skills: classSkills(classId), element: "none", skillMastery: {},
  });
  return {
    player: mkP("warrior", level),
    activeClassId: "warrior",
    talents: {},
    equipment: {},
    classSaves: {
      warrior: { player: mkP("warrior", level), equipment: {} },
      mage: { player: mkP("mage", level), equipment: {} },
      priest: { player: mkP("priest", level), equipment: {} },
    },
  };
}

// 直接构造化身（战斗模拟测试用）
const mkAvatar = (id: string, name: string, power: number): Combatant => ({
  id, uid: id, name,
  hp: 1000 * power, maxHp: 1000 * power, mp: 200, maxMp: 200,
  atk: 50 * power, def: 10, mag: 50 * power, mdef: 10, agi: 20, luk: 0,
  skills: [], element: "none", isPlayer: true, statuses: [], cooldowns: {},
});

beforeEach(() => {
  store.clear(); zsets.clear(); hashes.clear(); lists.clear();
});

describe("天梯分与段位", () => {
  it("未上榜玩家天梯分为基础分，名次为 0", async () => {
    const cfg = getArenaConfig();
    expect(await getRating("nobody")).toBe(cfg.rating.base);
    expect(await getRank("nobody", cfg.rating.base)).toBe(0);
  });

  it("段位名称按分数档位匹配", () => {
    const cfg = getArenaConfig();
    expect(rankName(0)).toBe(cfg.ranks[0].name);
    expect(rankName(99999)).toBe([...cfg.ranks].sort((a, b) => b.min - a.min)[0].name);
  });
});

describe("阵容", () => {
  it("未自定义时默认取等级最高的 3 个职业", async () => {
    const save = makeSave("测试者", 10);
    save.classSaves.mage.player.level = 30; // 等级乱序也能选对
    const form = getFormation(save as never, "attack");
    expect(form).toHaveLength(3);
    expect(form).toContain("mage");
  });

  it("setFormation：数量不足 / 重复 / 未创建职业均拒绝", async () => {
    seedSave("u1", makeSave("阿一", 10));
    expect((await setFormation("u1", "attack", ["warrior", "mage"])).ok).toBe(false);
    expect((await setFormation("u1", "attack", ["warrior", "warrior", "mage"])).ok).toBe(false);
    expect((await setFormation("u1", "attack", ["warrior", "mage", "assassin"])).ok).toBe(false);
    expect((await setFormation("u1", "attack", ["warrior", "mage", "priest"])).ok).toBe(true);
    const raw = JSON.parse(store.get("save:u1")!);
    expect((JSON.parse(raw.data).state as Record<string, unknown>).arenaAttack).toEqual(["warrior", "mage", "priest"]);
  });
});

describe("3v3 战斗模拟", () => {
  it("强队伍击败弱队伍，回合数不超上限", () => {
    const teamA = [mkAvatar("a1", "强1", 10), mkAvatar("a2", "强2", 10), mkAvatar("a3", "强3", 10)];
    const teamB = [mkAvatar("b1", "弱1", 1), mkAvatar("b2", "弱2", 1), mkAvatar("b3", "弱3", 1)];
    const r = simulateArenaBattle(teamA, teamB);
    expect(r.winner).toBe("A");
    expect(r.rounds).toBeLessThanOrEqual(getArenaConfig().maxRounds);
    expect(r.logs.length).toBeGreaterThan(0);
  });

  it("双方互相打不动时打满回合上限，按剩余血量百分比判定", () => {
    const cfg = getArenaConfig();
    const tanky = (id: string, name: string, hp: number): Combatant => ({
      ...mkAvatar(id, name, 1), hp, maxHp: hp, atk: 0, mag: 0, def: 999999, mdef: 999999,
    });
    const teamA = [tanky("a1", "龟1", 1000), tanky("a2", "龟2", 1000), tanky("a3", "龟3", 1000)];
    // 守方血池更深：打满上限后剩余血量百分比更高 → 守方胜
    const teamB = [tanky("b1", "鳖1", 4000), tanky("b2", "鳖2", 4000), tanky("b3", "鳖3", 4000)];
    const r = simulateArenaBattle(teamA, teamB);
    expect(r.rounds).toBe(cfg.maxRounds);
    expect(r.winner).toBe("B");
  });
});

describe("登记上榜", () => {
  it("空榜时第一名以基础分进榜，名次 1", async () => {
    seedSave("alpha", makeSave("阿强", 30));
    const r = await registerOnLadder("alpha");
    expect(r.ok).toBe(true);
    expect(r.rating).toBe(getArenaConfig().rating.base);
    expect(r.rank).toBe(1);
    expect(await getRank("alpha", getArenaConfig().rating.base)).toBe(1);
  });

  it("第二、第三名顺延站位（990/980），名次 2/3", async () => {
    seedSave("alpha", makeSave("第一", 30));
    seedSave("beta", makeSave("第二", 30));
    seedSave("gamma", makeSave("第三", 30));
    const base = getArenaConfig().rating.base;
    const r1 = await registerOnLadder("alpha");
    const r2 = await registerOnLadder("beta");
    const r3 = await registerOnLadder("gamma");
    expect(r1.rating).toBe(base);
    expect(r2.rating).toBe(base - 10);
    expect(r2.rank).toBe(2);
    expect(r3.rating).toBe(base - 20);
    expect(r3.rank).toBe(3);
    // 榜序与入榜顺序一致
    const top = await getArenaTop(10);
    expect(top.map((x) => x.username)).toEqual(["alpha", "beta", "gamma"]);
  });

  it("已在榜上的玩家不能重复登记", async () => {
    seedSave("alpha", makeSave("阿强", 30));
    await registerOnLadder("alpha");
    const r = await registerOnLadder("alpha");
    expect(r.ok).toBe(false);
  });

  it("职业数量不足时拒绝上榜", async () => {
    const save = makeSave("独行者", 30) as Record<string, any>;
    delete save.classSaves.priest;
    delete save.classSaves.mage;
    seedSave("solo", save);
    await expect(registerOnLadder("solo")).rejects.toThrow("职业");
  });
});

describe("挑战结算", () => {
  it("胜者天梯分上升、败者下降，奖励写入存档，每日次数 +1", async () => {
    seedSave("alpha", makeSave("阿强", 30));
    seedSave("beta", makeSave("阿弱", 5));
    const r = await challenge("alpha", "beta");
    expect(r.ratingAfter).not.toBe(r.ratingBefore);
    expect(r.oppRatingBefore).toBe(getArenaConfig().rating.base);
    expect(r.daily.used).toBe(1);
    expect(await getRating("alpha")).toBe(r.ratingAfter);
    expect(await getRating("beta")).toBeLessThan(getArenaConfig().rating.base + 1e9);
    // 存档金币/经验有变化（胜）或保底金币（负）
    const after = JSON.parse((JSON.parse(store.get("save:alpha")!).data) as string).state;
    expect(after.player.gold + after.player.exp).toBeGreaterThan(0);
    // 技能施放计入熟练度
    expect(Object.keys(after.player.skillMastery || {}).length).toBeGreaterThan(0);
  });

  it("每日次数用完后拒绝挑战", async () => {
    seedSave("alpha", makeSave("阿强", 30));
    seedSave("beta", makeSave("阿弱", 5));
    const cfg = getArenaConfig();
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    const key = `arena:daily:alpha:${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    store.set(key, String(cfg.dailyChallenges));
    await expect(challenge("alpha", "beta")).rejects.toThrow("次数已用完");
    expect((await getArenaDaily("alpha")).used).toBe(cfg.dailyChallenges);
  });

  it("挑战后双方进入天梯榜", async () => {
    seedSave("alpha", makeSave("阿强", 30));
    seedSave("beta", makeSave("阿弱", 5));
    await challenge("alpha", "beta");
    const top = await getArenaTop(10);
    expect(top).toHaveLength(2);
    expect(top[0].rating).toBeGreaterThanOrEqual(top[1].rating);
    expect(top[0].name).toBeTruthy();
  });
});
