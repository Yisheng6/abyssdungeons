// 幻妄天梯测试（席位制）：占空位、挑战换席、下榜规则、每日次数、3v3 模拟
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── 内存 Redis（hash 为主）───
const store = new Map<string, string>();
const hashes = new Map<string, Map<string, string>>();
const lists = new Map<string, string[]>();
const redisMock = {
  get: async (k: string) => store.get(k) ?? null,
  set: async (k: string, v: string) => { store.set(k, v); return "OK"; },
  setex: async (k: string, _t: number, v: string) => { store.set(k, v); return "OK"; },
  del: async (...ks: string[]) => {
    let n = 0;
    for (const k of ks) { if (store.delete(k)) n++; if (hashes.delete(k)) n++; if (lists.delete(k)) n++; }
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
  hget: async (k: string, f: string) => hashes.get(k)?.get(f) ?? null,
  hset: async (k: string, f: string, v: string) => {
    const h = hashes.get(k) || new Map<string, string>();
    h.set(f, v); hashes.set(k, h); return 1;
  },
  hsetnx: async (k: string, f: string, v: string) => {
    const h = hashes.get(k) || new Map<string, string>();
    if (h.has(f)) return 0;
    h.set(f, v); hashes.set(k, h); return 1;
  },
  hdel: async (k: string, ...fs: string[]) => {
    const h = hashes.get(k);
    let n = 0;
    if (h) for (const f of fs) if (h.delete(f)) n++;
    return n;
  },
  hgetall: async (k: string) => Object.fromEntries(hashes.get(k) || new Map<string, string>()),
};
vi.mock("../api/services/redis-service", () => ({ getRedis: () => redisMock }));

import {
  getSlotOf, rankName, getFormation, setFormation, getSlots,
  simulateArenaBattle, challenge, getArenaDaily, getArenaConfig, takeSlot,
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
  store.clear(); hashes.clear(); lists.clear();
});

describe("席位上榜", () => {
  it("空位可直接上榜，返回席次", async () => {
    seedSave("alpha", makeSave("阿强", 30));
    const r = await takeSlot("alpha", 5);
    expect(r.ok).toBe(true);
    expect(await getSlotOf("alpha")).toBe(5);
    const slots = await getSlots();
    expect(slots).toHaveLength(getArenaConfig().totalSlots);
    expect(slots[4].username).toBe("alpha");
    expect(slots[4].name).toBe("阿强");
  });

  it("已被占据的席位不能再上榜", async () => {
    seedSave("alpha", makeSave("阿强", 30));
    seedSave("beta", makeSave("阿弱", 30));
    await takeSlot("alpha", 5);
    const r = await takeSlot("beta", 5);
    expect(r.ok).toBe(false);
    expect(await getSlotOf("beta")).toBe(null);
  });

  it("已在榜上不能再占空位", async () => {
    seedSave("alpha", makeSave("阿强", 30));
    await takeSlot("alpha", 5);
    expect((await takeSlot("alpha", 8)).ok).toBe(false);
  });

  it("席位越界 / 职业不足均拒绝", async () => {
    seedSave("alpha", makeSave("阿强", 30));
    expect((await takeSlot("alpha", 0)).ok).toBe(false);
    expect((await takeSlot("alpha", 31)).ok).toBe(false);
    const save = makeSave("独行者", 30) as Record<string, any>;
    delete save.classSaves.priest;
    delete save.classSaves.mage;
    seedSave("solo", save);
    await expect(takeSlot("solo", 10)).rejects.toThrow("职业");
  });
});

describe("段位名称", () => {
  it("按席位号分档", () => {
    expect(rankName(1)).toBe("幻妄之主");
    expect(rankName(3)).toBe("吞星者");
    expect(rankName(10)).toBe("织梦者");
    expect(rankName(20)).toBe("窥秘人");
    expect(rankName(30)).toBe("低语者");
    expect(rankName(null)).toBe("迷惘者");
  });
});

describe("阵容", () => {
  it("未自定义时默认取等级最高的 3 个职业", () => {
    const save = makeSave("测试者", 10);
    save.classSaves.mage.player.level = 30;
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
    const teamB = [tanky("b1", "鳖1", 4000), tanky("b2", "鳖2", 4000), tanky("b3", "鳖3", 4000)];
    const r = simulateArenaBattle(teamA, teamB);
    expect(r.rounds).toBe(cfg.maxRounds);
    expect(r.winner).toBe("B"); // 守方血池更深 → 剩余百分比更高
  });
});

describe("挑战席位", () => {
  it("未上榜者挑战胜利：坐上该席位，守方直接下榜", async () => {
    seedSave("alpha", makeSave("阿强", 30));
    seedSave("beta", makeSave("阿弱", 5));
    await takeSlot("beta", 10);
    const r = await challenge("alpha", 10);
    expect(r.victory).toBe(true);
    expect(r.slotChanged).toBe(true);
    expect(r.mySlotAfter).toBe(10);
    expect(await getSlotOf("alpha")).toBe(10);
    expect(await getSlotOf("beta")).toBe(null); // 守方下榜
    const slots = await getSlots();
    expect(slots[9].username).toBe("alpha");
  });

  it("榜上低位者挑战高位胜利：让出原席位坐上新席位", async () => {
    seedSave("alpha", makeSave("阿强", 30));
    seedSave("beta", makeSave("阿弱", 5));
    await takeSlot("alpha", 20);
    await takeSlot("beta", 3);
    const r = await challenge("alpha", 3);
    expect(r.victory).toBe(true);
    expect(r.mySlotBefore).toBe(20);
    expect(r.mySlotAfter).toBe(3);
    expect(await getSlotOf("alpha")).toBe(3);
    expect(await getSlotOf("beta")).toBe(null);
    const slots = await getSlots();
    expect(slots[19].username).toBe(null); // 第 20 席空出
    expect(slots[2].username).toBe("alpha");
  });

  it("高位者挑战低位胜利：只计胜利，席位不变", async () => {
    seedSave("alpha", makeSave("阿强", 30));
    seedSave("beta", makeSave("阿弱", 5));
    await takeSlot("alpha", 2);
    await takeSlot("beta", 25);
    const r = await challenge("alpha", 25);
    expect(r.victory).toBe(true);
    expect(r.slotChanged).toBe(false);
    expect(r.mySlotAfter).toBe(2);
    expect(await getSlotOf("alpha")).toBe(2);
    expect(await getSlotOf("beta")).toBe(25); // 守方仍在
  });

  it("挑战失败：双方席位均不变", async () => {
    seedSave("alpha", makeSave("阿弱", 5));
    seedSave("beta", makeSave("阿强", 30));
    await takeSlot("beta", 7);
    const r = await challenge("alpha", 7);
    expect(r.victory).toBe(false);
    expect(r.slotChanged).toBe(false);
    expect(await getSlotOf("alpha")).toBe(null);
    expect(await getSlotOf("beta")).toBe(7);
  });

  it("每日次数用完后拒绝挑战；挑战空席/自己报错", async () => {
    seedSave("alpha", makeSave("阿强", 30));
    seedSave("beta", makeSave("阿弱", 5));
    await takeSlot("beta", 7);
    await takeSlot("alpha", 9);
    await expect(challenge("alpha", 9)).rejects.toThrow("自己");
    await expect(challenge("alpha", 15)).rejects.toThrow("无人占据");
    const cfg = getArenaConfig();
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    const key = `arena:daily:alpha:${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    store.set(key, String(cfg.dailyChallenges));
    await expect(challenge("alpha", 7)).rejects.toThrow("次数已用完");
    expect((await getArenaDaily("alpha")).used).toBe(cfg.dailyChallenges);
  });

  it("胜利奖励写入存档；天梯不再累计技能熟练度", async () => {
    seedSave("alpha", makeSave("阿强", 30));
    seedSave("beta", makeSave("阿弱", 5));
    await takeSlot("beta", 10);
    const r = await challenge("alpha", 10);
    expect(r.rewards.gold).toBeGreaterThan(0);
    expect(r.masteryUps).toHaveLength(0);
    const after = JSON.parse((JSON.parse(store.get("save:alpha")!).data) as string).state;
    expect(after.player.gold + after.player.exp).toBeGreaterThan(0);
    expect(Object.keys(after.player.skillMastery || {})).toHaveLength(0); // 熟练度只在混乱深渊累计
  });
});
