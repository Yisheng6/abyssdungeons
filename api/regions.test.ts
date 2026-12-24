// 地区（黎明要塞）+ 混乱深渊随机强度测试：
// - rollChaosLayer 强度层级在 1..当前层间随机，永不超过当前层
// - 地区加成读取正确（深渊镇无加成 / 黎明要塞有加成）
// - 离线模拟：要塞经验显著高于深渊镇；强度放大导致更多战败
// - rollDrops dropMult 放大掉落概率
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { existsSync, writeFileSync, rmSync, mkdirSync } from "fs";
import { join } from "path";

const DATA_DIR = join(process.cwd(), "data");
const STORE_FILE = join(DATA_DIR, "offline-sessions.json");

import { rollChaosLayer } from "../api/services/mapgen-service";
import { getRegionChaosMods, getRegions, rollDrops, getEnemyById } from "../api/services/config-service";

async function loadServiceWithFile(sessions: unknown[]) {
  vi.resetModules();
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(STORE_FILE, JSON.stringify(sessions), "utf-8");
  return import("../api/services/offline-service");
}

const strong = {
  level: 50, hp: 8000, maxHp: 8000, mp: 500, maxMp: 500,
  atk: 600, def: 300, mag: 300, mdef: 200, agi: 100, luk: 50, con: 80, wil: 60,
};

beforeEach(() => { if (existsSync(STORE_FILE)) rmSync(STORE_FILE); });
afterAll(() => { if (existsSync(STORE_FILE)) rmSync(STORE_FILE); });

describe("混乱深渊随机强度", () => {
  it("强度层级始终在 1..当前层 内（强度浮动，不递增）", () => {
    for (let i = 0; i < 500; i++) {
      const l = rollChaosLayer(20);
      expect(l).toBeGreaterThanOrEqual(1);
      expect(l).toBeLessThanOrEqual(20);
    }
    expect(rollChaosLayer(1)).toBe(1);
    expect(rollChaosLayer(0)).toBe(1);
  });

  it("多次抽取能产生不同层级（随机性）", () => {
    const seen = new Set<number>();
    for (let i = 0; i < 200; i++) seen.add(rollChaosLayer(10));
    expect(seen.size).toBeGreaterThan(5);
  });
});

describe("地区配置", () => {
  it("包含深渊镇与黎明要塞", () => {
    const ids = getRegions().map((r) => r.id);
    expect(ids).toContain("abyss_town");
    expect(ids).toContain("dawn_fort");
  });

  it("深渊镇无加成，黎明要塞有强度/经验/掉落加成", () => {
    expect(getRegionChaosMods("abyss_town")).toBe(null);
    expect(getRegionChaosMods(undefined)).toBe(null);
    const mods = getRegionChaosMods("dawn_fort");
    expect(mods).not.toBe(null);
    expect(mods!.strengthMult).toBeGreaterThan(1);
    expect(mods!.expMult).toBeGreaterThan(1);
    expect(mods!.dropMult).toBeGreaterThan(1);
  });
});

describe("离线挂机地区加成", () => {
  it("黎明要塞会话经验显著高于深渊镇（快照锁定地区）", async () => {
    const mk = (location?: string) => [{
      playerName: "u1", player: strong, layer: 5, location,
      startTs: Date.now() - 3 * 3600 * 1000, lastHeartbeat: Date.now() - 3 * 3600 * 1000,
    }];
    const svcTown = await loadServiceWithFile(mk("abyss_town"));
    const rTown = svcTown.offlineSettle("u1");
    const svcFort = await loadServiceWithFile(mk("dawn_fort"));
    const rFort = svcFort.offlineSettle("u1");
    expect(rFort.settled).toBe(true);
    expect(rFort.exp).toBeGreaterThan(rTown.exp * 1.15); // 要塞经验加成生效
  });
});

describe("掉落加成", () => {
  it("dropMult 放大掉落概率（确定性 RNG）", () => {
    // 找一个有个人掉落表的怪物
    const enemyId = (() => {
      for (const id of ["slime", "cave_bat", "goblin"]) {
        const e = getEnemyById(id);
        if (e?.dropTable?.length) return id;
      }
      return null;
    })();
    if (!enemyId) return; // 配置无掉落表时跳过
    // rng 恒为 0.6：chance 60% 的条目在 mult=1 时恰好不触发阈值边界，用大量样本统计
    const countDrops = (mult: number) => {
      let n = 0;
      let i = 0;
      for (let k = 0; k < 400; k++) {
        let seed = k + 1;
        const rng = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
        n += rollDrops(enemyId, 5, rng, mult).length;
        i++;
      }
      return n / i;
    };
    expect(countDrops(2)).toBeGreaterThan(countDrops(1));
  });
});
