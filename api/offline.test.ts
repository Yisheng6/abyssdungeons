// 离线探索快照机制测试：
// - 开启时锁定属性快照，心跳不覆盖、不自动建会话
// - 过期会话（离线收益待结算）心跳不刷新
// - 结算按开启时快照模拟：挂机期间换装/换技能不影响收益
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { existsSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "fs";
import { join } from "path";

const DATA_DIR = join(process.cwd(), "data");
const STORE_FILE = join(DATA_DIR, "offline-sessions.json");

const strong = {
  level: 50, hp: 8000, maxHp: 8000, mp: 500, maxMp: 500,
  atk: 600, def: 300, mag: 300, mdef: 200, agi: 100, luk: 50, con: 80, wil: 60,
};
const weak = {
  level: 50, hp: 1000, maxHp: 1000, mp: 100, maxMp: 100,
  atk: 10, def: 5, mag: 5, mdef: 5, agi: 5, luk: 0, con: 5, wil: 5,
};

// 直接写会话文件后动态导入服务（服务首次加载时读盘）
async function loadServiceWithFile(sessions: unknown[]) {
  vi.resetModules();
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(STORE_FILE, JSON.stringify(sessions), "utf-8");
  return import("../api/services/offline-service");
}

beforeEach(() => {
  vi.resetModules();
  if (existsSync(STORE_FILE)) rmSync(STORE_FILE);
});

afterAll(() => {
  if (existsSync(STORE_FILE)) rmSync(STORE_FILE);
});

describe("离线探索快照", () => {
  it("心跳不覆盖开启时的属性快照与层数", async () => {
    const svc = await loadServiceWithFile([]);
    svc.offlineStart("u1", strong, 5);
    svc.offlineHeartbeat("u1", weak, 9); // 挂机期间换装/换技能/换层
    const st = svc.offlineStatus("u1");
    expect(st.active).toBe(true);
    expect(st.snapshot?.atk).toBe(strong.atk);
    expect(st.layer).toBe(5);
  });

  it("未开启时会话心跳为 no-op，不自动建会话", async () => {
    const svc = await loadServiceWithFile([]);
    svc.offlineHeartbeat("ghost", strong, 3);
    expect(svc.offlineStatus("ghost").active).toBe(false);
  });

  it("显式重新开启 = 全新快照", async () => {
    const svc = await loadServiceWithFile([]);
    svc.offlineStart("u1", strong, 5);
    svc.offlineStart("u1", weak, 2);
    const st = svc.offlineStatus("u1");
    expect(st.snapshot?.atk).toBe(weak.atk);
    expect(st.layer).toBe(2);
  });

  it("过期会话（离线收益待结算）心跳不刷新，保留离线窗口", async () => {
    const staleHb = Date.now() - 3 * 3600 * 1000; // 3 小时前最后心跳
    const svc = await loadServiceWithFile([
      { playerName: "u1", player: strong, layer: 5, startTs: staleHb, lastHeartbeat: staleHb },
    ]);
    svc.offlineHeartbeat("u1");
    // 心跳未刷新 → 结算仍能拿到 ~3 小时的窗口
    const r = svc.offlineSettle("u1");
    expect(r.settled).toBe(true);
    expect(r.seconds).toBeGreaterThan(2.5 * 3600);
    expect(r.rooms).toBeGreaterThan(0);
  });

  it("结算按开启时快照模拟：快照强弱决定收益量级", async () => {
    const mk = (player: typeof strong) => [
      { playerName: "u1", player, layer: 5, startTs: Date.now() - 3 * 3600 * 1000, lastHeartbeat: Date.now() - 3 * 3600 * 1000 },
    ];
    const svcStrong = await loadServiceWithFile(mk(strong));
    const rStrong = svcStrong.offlineSettle("u1");
    const svcWeak = await loadServiceWithFile(mk(weak));
    const rWeak = svcWeak.offlineSettle("u1");
    expect(rStrong.exp).toBeGreaterThan(rWeak.exp * 5); // 快照属性直接决定模拟强度
    expect(rStrong.bossKills).toBeGreaterThan(0);
    expect(rWeak.bossKills).toBe(0);
  });

  it("结算后会话清除，二次结算为空", async () => {
    const staleHb = Date.now() - 2 * 3600 * 1000;
    const svc = await loadServiceWithFile([
      { playerName: "u1", player: strong, layer: 5, startTs: staleHb, lastHeartbeat: staleHb },
    ]);
    expect(svc.offlineSettle("u1").settled).toBe(true);
    expect(svc.offlineSettle("u1").settled).toBe(false);
    expect(svc.offlineStatus("u1").active).toBe(false);
  });

  it("requireCap：未满 12 小时上限不自动结算，会话保留", async () => {
    const staleHb = Date.now() - 3 * 3600 * 1000; // 离线 3 小时，未满上限
    const svc = await loadServiceWithFile([
      { playerName: "u1", player: strong, layer: 5, startTs: staleHb, lastHeartbeat: staleHb },
    ]);
    const r = svc.offlineSettle("u1", true);
    expect(r.settled).toBe(false);
    expect(r.message).toBe("below_cap");
    expect(svc.offlineStatus("u1").active).toBe(true); // 会话保留，等手动结束
    // 手动结束（不带 requireCap）可正常结算
    const r2 = svc.offlineSettle("u1", false);
    expect(r2.settled).toBe(true);
    expect(r2.rooms).toBeGreaterThan(0);
  });

  it("requireCap：挂满 12 小时上限则自动结算", async () => {
    const staleHb = Date.now() - 13 * 3600 * 1000; // 离线 13 小时，超上限
    const svc = await loadServiceWithFile([
      { playerName: "u1", player: strong, layer: 5, startTs: staleHb, lastHeartbeat: staleHb },
    ]);
    const r = svc.offlineSettle("u1", true);
    expect(r.settled).toBe(true);
    expect(r.capped).toBe(true);
    expect(svc.offlineStatus("u1").active).toBe(false);
  });

  it("结算结果带出开启时的技能配置（供熟练度结算）", async () => {
    const staleHb = Date.now() - 2 * 3600 * 1000;
    const withSkills = { ...strong, skills: ["fireball", "frostbolt"] };
    const svc = await loadServiceWithFile([
      { playerName: "u1", player: withSkills, layer: 5, startTs: staleHb, lastHeartbeat: staleHb },
    ]);
    const r = svc.offlineSettle("u1");
    expect(r.settled).toBe(true);
    expect(r.skills).toEqual(["fireball", "frostbolt"]);
  });

  it("offlineMasteryCasts：主动技能按击杀数折算（封顶 1200），被动技能剔除", async () => {
    const { offlineMasteryCasts } = await import("../api/services/offline-service");
    const casts = offlineMasteryCasts(["fireball"], 5000);
    expect(casts.fireball).toBe(1200);
    const none = offlineMasteryCasts([], 100);
    expect(Object.keys(none)).toHaveLength(0);
    const zero = offlineMasteryCasts(["fireball"], 0);
    expect(Object.keys(zero)).toHaveLength(0);
    // 被动技能（若配置中存在）不计
    const { getConfigSync } = await import("../api/services/config-service");
    const data = getConfigSync("skills") as { skills?: Array<{ id: string; type?: string }> };
    const passive = (data.skills || []).find((s) => s.type === "passive");
    if (passive) {
      const casts2 = offlineMasteryCasts([passive.id], 100);
      expect(casts2[passive.id]).toBeUndefined();
    }
  });
});
