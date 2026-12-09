// 外神技能机制测试：多状态判定/冷却/真实伤害/递进判定/魅惑攻击队友/引渡
import { describe, it, expect } from "vitest";
import { execMonsterSkill, SimpleRNG, type Combatant } from "./services/combat-service";
import { getMonsterSkillById, getEnemyById } from "./services/config-service";

const mkTarget = (name: string): Combatant => ({
  id: name, name, hp: 100000, maxHp: 100000, mp: 999, maxMp: 999,
  atk: 100, def: 50, mag: 50, mdef: 50, agi: 0, luk: 0, con: 0, wil: 0,
  skills: [], isPlayer: true, element: "none", statuses: [], cooldowns: {}, mods: {},
});
const mkGod = (): Combatant => ({
  id: "boss_nyarlathotep", name: "奈亚拉托提普", hp: 500000, maxHp: 500000, mp: 999, maxMp: 999,
  atk: 200, def: 100, mag: 200, mdef: 100, agi: 5, luk: 3,
  skills: [], isPlayer: false, element: "void", statuses: [],
});
const skill = (id: string) => {
  const s = getMonsterSkillById(id);
  if (!s) throw new Error(`skill ${id} missing`);
  return s;
};

describe("外神技能机制", () => {
  it("混沌狂舞：真实伤害无视防御", () => {
    const god = mkGod();
    const t1 = mkTarget("零防"); t1.def = 0; t1.mdef = 0;
    const t2 = mkTarget("高防"); t2.def = 99999; t2.mdef = 99999;
    const logs: string[] = [];
    execMonsterSkill(god, skill("chaos_dance"), [t1, t2], new SimpleRNG(42), logs);
    // 真实伤害：高防目标不应比零防目标少掉太多血
    expect(100000 - t1.hp).toBeGreaterThan(0);
    expect(100000 - t2.hp).toBeGreaterThan(0);
    expect(Math.abs(t1.hp - t2.hp)).toBeLessThan(200); // 仅 ±10% 浮动差
  });

  it("群星归一：魅惑被抵抗时追加诅咒", () => {
    const god = mkGod();
    // 超高意志 → 魅惑必然抵抗 → 应直接挂诅咒
    const t = mkTarget("铁意志"); t.wil = 10000;
    const logs: string[] = [];
    execMonsterSkill(god, skill("stars_align"), [t], new SimpleRNG(7), logs);
    expect(t.statuses?.some((s) => s.id === "curse")).toBe(true);
    expect(t.statuses?.some((s) => s.id === "charm")).toBe(false);
  });

  it("无貌之惊骇：递进判定命中即停", () => {
    const god = mkGod();
    for (let seed = 1; seed <= 100; seed++) {
      const t = mkTarget("t");
      execMonsterSkill(god, skill("faceless_horror"), [t], new SimpleRNG(seed), []);
      const horror = (t.statuses || []).filter((s) => ["fear", "confusion", "curse"].includes(s.id));
      // 递进：最多命中一条
      expect(horror.length).toBeLessThanOrEqual(1);
    }
  });

  it("假面蛊惑：魅惑成功时目标攻击随机队友", () => {
    const god = mkGod();
    const charmed = mkTarget("被魅惑者");
    charmed.statuses = [{ id: "charm", name: "魅惑", kind: "mental", turns: 2 }];
    const ally = mkTarget("队友");
    const logs: string[] = [];
    execMonsterSkill(god, skill("mask_charm"), [charmed], new SimpleRNG(3), logs, [charmed, ally]);
    expect(ally.hp).toBeLessThan(100000);
    expect(logs.some((l) => l.includes("转身攻击"))).toBe(true);
  });

  it("门之引渡：精神负面被复制给随机队友", () => {
    const god = mkGod();
    const carrier = mkTarget("携带者");
    carrier.statuses = [{ id: "fear", name: "恐惧", kind: "mental", turns: 2 }];
    const ally = mkTarget("队友");
    const logs: string[] = [];
    execMonsterSkill(god, skill("gate_ferry"), [carrier], new SimpleRNG(5), logs, [carrier, ally]);
    expect(ally.statuses?.some((s) => s.id === "fear")).toBe(true);
    expect(logs.some((l) => l.includes("引渡"))).toBe(true);
  });

  it("母神之拥：带流血/中毒的目标被追加诅咒侵蚀 DoT", () => {
    const god = mkGod();
    const poisoned = mkTarget("中毒者");
    poisoned.statuses = [{ id: "poison", name: "中毒", kind: "physical", turns: 3 }];
    const clean = mkTarget("干净者");
    execMonsterSkill(god, skill("mother_embrace"), [poisoned, clean], new SimpleRNG(1), []);
    expect(poisoned.statuses?.some((s) => s.id.startsWith("dot_"))).toBe(true);
    expect(clean.statuses?.some((s) => s.id.startsWith("dot_"))).toBe(false);
  });

  it("血肉畸变：刷新目标流血/中毒持续时间", () => {
    const god = mkGod();
    const t = mkTarget("t");
    t.statuses = [{ id: "bleed", name: "流血", kind: "physical", turns: 1 }];
    execMonsterSkill(god, skill("flesh_warp"), [t], new SimpleRNG(9), []);
    expect(t.statuses?.find((s) => s.id === "bleed")?.turns).toBe(3);
  });

  it("混沌戏法：只随机判定一条状态", () => {
    const god = mkGod();
    for (let seed = 1; seed <= 100; seed++) {
      const t = mkTarget("t");
      execMonsterSkill(god, skill("chaos_trick"), [t], new SimpleRNG(seed), []);
      const debuffs = (t.statuses || []).filter((s) => ["confusion", "slow", "silence"].includes(s.id));
      expect(debuffs.length).toBeLessThanOrEqual(1);
    }
  });

  it("技能配置完整性：四个外神的 16 个技能全部存在", () => {
    const ids = ["chaos_dance", "primal_dream", "void_collapse", "time_rift", "behold_truth",
      "gate_ferry", "stars_align", "goat_spawn", "flesh_tentacle", "flesh_warp", "mother_embrace",
      "void_whisper_m", "mask_charm", "shadow_slam", "chaos_trick", "faceless_horror"];
    for (const id of ids) expect(getMonsterSkillById(id), id).toBeTruthy();
  });

  it("外神掉落表：每个外神都有 100% 必掉的传说专属素材", () => {
    const gods: Array<[string, string]> = [
      ["boss_azathoth", "原初混沌核"],
      ["boss_yog_sothoth", "万物归一之匙"],
      ["boss_shub_niggurath", "孕育万千之种"],
      ["boss_nyarlathotep", "千面之神的面具"],
    ];
    for (const [id, matName] of gods) {
      const e = getEnemyById(id);
      expect(e?.dropTable?.length, id).toBeGreaterThanOrEqual(3);
      const guaranteed = e?.dropTable?.find((d) => d.chance >= 100);
      expect(guaranteed?.name, id).toBe(matName);
      expect(guaranteed?.quality, id).toBe("legendary");
      expect(guaranteed?.type, id).toBe("material");
    }
  });
});
