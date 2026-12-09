// 组队副本冒烟测试：创建 → 加入 → 换位 → 开打 → 提交动作 → 回合心跳 → 结算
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

// ─── 假构筑快照：两个不同战力的玩家（可被 snapOverrides 覆盖）───
const mkSnap = (name: string, level: number, atk: number, hp: number) => ({
  level,
  player: {
    id: name, name, hp, maxHp: hp, mp: 200, maxMp: 200,
    atk, def: 5, mag: 10, mdef: 5, agi: 5, luk: 5, con: 10, wil: 10,
    skills: [], isPlayer: true, element: "none", statuses: [], cooldowns: {},
    mods: {},
  },
});
const snapOverrides = new Map<string, ReturnType<typeof mkSnap>>();
vi.mock("../api/services/build-lock-service", () => ({
  getBuildSnapshot: async (u: string) =>
    snapOverrides.get(u) ?? (u === "alice" ? mkSnap("阿豪", 300, 50000, 5000) : mkSnap("小鱼", 300, 40000, 4000)),
}));

// ─── 假结算：不写库，只回执 ───
vi.mock("../api/services/battle-settle-service", () => ({
  settleBattle: async (u: string, _s: unknown, _d: unknown, opts: { victory: boolean; baseExp: number }) => ({
    exp: opts.baseExp, gold: 100, diamonds: 0, levelUps: 0, items: [], state: {}, version: 1,
  }),
}));

import {
  createRoom, joinRoom, setSlot, startRaid, submitAction, getRaidState, maybeAdvanceRound,
  getRaidDungeon, getRaidDungeons, getRaidDaily, leaveRoom,
} from "../api/services/raid-service";

describe("组队副本", () => {
  beforeEach(() => {
    store.clear(); lists.clear(); snapOverrides.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
  });

  it("完整流程：建房→入队→换位→开打→回合推进→胜利结算", async () => {
    const { roomId, inviteCode } = await createRoom("alice", "raid_azathoth");
    expect(inviteCode).toHaveLength(6);

    const join = await joinRoom("bob", inviteCode.toLowerCase()); // 邀请码不区分大小写
    expect(join.slot).toBe(2);

    await setSlot("bob", 4); // 小鱼去后排

    await startRaid("alice");
    let st = await getRaidState("alice", 0);
    expect(st.room?.status).toBe("fighting");
    expect(st.room?.boss?.maxHp).toBeGreaterThan(0);
    // 两人房：血量 = 基础 × 8(Boss) × (1+0.8)
    expect(st.room?.formation).toHaveLength(2);

    // 提交动作后重复提交应报错
    await submitAction("alice", { type: "attack" });
    await expect(submitAction("alice", { type: "attack" })).rejects.toThrow("本回合已提交");

    // 推进回合直到结算（BOSS 血量有限，高攻玩家几回合内击杀）
    for (let i = 0; i < 80; i++) {
      vi.setSystemTime(Date.now() + 3100); // 超过 roundIntervalMs
      await maybeAdvanceRound(roomId);
      const cur = await getRaidState("alice", 0);
      if (cur.room?.status === "settled") break;
      // 每回合给两人提交动作
      await submitAction("alice", { type: "attack" }).catch(() => undefined);
      await submitAction("bob", { type: "defend" }).catch(() => undefined);
    }
    st = await getRaidState("alice", 0);
    expect(st.room?.status).toBe("settled");
    expect(st.room?.victory).toBe(true);
    expect(st.room?.result?.exp).toBeGreaterThan(0);
    // 战斗播报包含站位信息和回合日志
    const texts = st.logs.map((l) => l.text).join("\n");
    expect(texts).toContain("2 号位");
    expect(texts).toContain("回合");
  }, 30000);

  it("约束校验：满员/重复入队/战斗中离队", async () => {
    const { inviteCode } = await createRoom("alice", "raid_azathoth");
    await joinRoom("bob", inviteCode);
    await expect(joinRoom("bob", inviteCode)).resolves.toBeTruthy(); // 幂等返回
    await startRaid("alice");
    await expect(setSlot("bob", 3)).rejects.toThrow("无法调整站位");
    await expect(import("../api/services/raid-service").then((m) => m.leaveRoom("bob"))).rejects.toThrow("战斗中无法离开");
  });

  it("副本配置加载", () => {
    expect(getRaidDungeons().length).toBe(4);
    expect(getRaidDungeon("raid_yog")?.targetRule).toBe("random");
  });

  it("助战模式：次数耗尽可加入别人队伍参战，胜利无奖励、不扣次数", async () => {
    // bob 当日次数已用完（北京时间 2026-12-07，上限 2）
    store.set("raid:daily:bob:2026-12-07", "2");

    const { roomId, inviteCode } = await createRoom("alice", "raid_azathoth");
    const join = await joinRoom("bob", inviteCode);
    expect(join.slot).toBe(2);

    // 状态视图里 bob 标记为助战
    let st = await getRaidState("alice", 0);
    expect(st.room?.members.find((m) => m.username === "bob")?.helper).toBe(true);

    await startRaid("alice");
    for (let i = 0; i < 80; i++) {
      vi.setSystemTime(Date.now() + 3100);
      await maybeAdvanceRound(roomId);
      const cur = await getRaidState("alice", 0);
      if (cur.room?.status === "settled") break;
      await submitAction("alice", { type: "attack" }).catch(() => undefined);
      await submitAction("bob", { type: "attack" }).catch(() => undefined);
    }
    st = await getRaidState("alice", 0);
    expect(st.room?.victory).toBe(true);

    // alice 正常拿奖励并扣次数；bob 助战零奖励、次数不变
    expect((st.room?.members.find((m) => m.username === "alice") as never as { helper: boolean }).helper).toBe(false);
    expect((await getRaidDaily("alice")).used).toBe(1);
    expect((await getRaidDaily("bob")).used).toBe(2);
    const stBob = await getRaidState("bob", 0);
    expect(stBob.room?.result?.exp).toBe(0);
    expect(stBob.room?.result?.items).toHaveLength(0);
  }, 60000);

  it("每日共享次数：胜利扣次数、四副本互通、达到上限后无法创建", async () => {
    const runRaid = async (dungeonId: string) => {
      const { roomId, inviteCode } = await createRoom("alice", dungeonId);
      await joinRoom("bob", inviteCode);
      await startRaid("alice");
      for (let i = 0; i < 80; i++) {
        vi.setSystemTime(Date.now() + 3100);
        await maybeAdvanceRound(roomId);
        const cur = await getRaidState("alice", 0);
        if (cur.room?.status === "settled") return cur;
        await submitAction("alice", { type: "attack" }).catch(() => undefined);
        await submitAction("bob", { type: "attack" }).catch(() => undefined);
      }
      return getRaidState("alice", 0);
    };

    // 存档不存在 → 等阶 1 → 上限 2
    expect((await getRaidDaily("alice")).limit).toBe(2);
    expect((await getRaidDaily("alice")).used).toBe(0);

    // 第一场：撒托斯（胜利后 alice/bob 各扣 1 次）
    const r1 = await runRaid("raid_azathoth");
    expect(r1.room?.victory).toBe(true);
    expect((await getRaidDaily("alice")).used).toBe(1);
    expect((await getRaidDaily("bob")).used).toBe(1);

    await leaveRoom("alice");
    await leaveRoom("bob");

    // 第二场：换犹格副本，共享计数继续累计（互通）
    const r2 = await runRaid("raid_yog");
    expect(r2.room?.victory).toBe(true);
    expect((await getRaidDaily("alice")).used).toBe(2);

    await leaveRoom("alice");

    // 第三场：达到上限，创建被拒绝
    await expect(createRoom("alice", "raid_shub")).rejects.toThrow("今日挑战次数已用完");
  }, 60000);

  it("战败：无奖励、不扣当日次数", async () => {
    // alice 变成 1 攻 100 血的弱鸡，单挑必败
    snapOverrides.set("alice", mkSnap("阿豪", 300, 1, 100));
    const { roomId } = await createRoom("alice", "raid_azathoth");
    await startRaid("alice");
    for (let i = 0; i < 90; i++) {
      vi.setSystemTime(Date.now() + 3100);
      await maybeAdvanceRound(roomId);
      const cur = await getRaidState("alice", 0);
      if (cur.room?.status === "settled") break;
      await submitAction("alice", { type: "attack" }).catch(() => undefined);
    }
    const st = await getRaidState("alice", 0);
    expect(st.room?.status).toBe("settled");
    expect(st.room?.victory).toBe(false);
    // 零奖励
    expect(st.room?.result?.exp).toBe(0);
    expect(st.room?.result?.items).toHaveLength(0);
    // 次数保留
    expect((await getRaidDaily("alice")).used).toBe(0);
    const texts = st.logs.map((l) => l.text).join("\n");
    expect(texts).toContain("不扣除");
  }, 60000);
});
