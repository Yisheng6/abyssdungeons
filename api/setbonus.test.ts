// 9 阶外神主题套装效果测试：3 件触发战斗修正（吸血/暴击等），5 件触发觉醒加成
import { describe, it, expect } from "vitest";
import { recomputePlayer } from "./services/character-service";
import { getEquipmentSetById, getItemById } from "./services/config-service";

const mkPlayer = () => ({
  name: "阿豪", classId: "warrior", level: 300, exp: 0, gold: 0, diamonds: 0,
  tier: 9, maxLayer: 300, hp: 1000, maxHp: 1000, mp: 100, maxMp: 100,
  atk: 500, def: 300, mag: 10, mdef: 100, agi: 10, luk: 10, con: 100, wil: 50,
  skills: [], skillPoints: 0,
});

const mkEquip = (id: string) => {
  const tpl = getItemById(id)!;
  return { uid: `u_${id}`, id: tpl.id, name: tpl.name, type: "equipment", slot: tpl.slot, quality: "eternal", quantity: 1, setId: tpl.setId, setTier: tpl.setTier, stats: tpl.stats };
};

describe("外神主题 9 阶套装", () => {
  it("六个职业的 9 阶套装都有 2/3/5 件效果，3 件起含战斗修正词条", () => {
    for (const cls of ["warrior", "mage", "assassin", "ranger", "priest", "warlock"]) {
      const set = getEquipmentSetById(`set_${cls}_9`)!;
      expect(set, cls).toBeTruthy();
      const pcs = set.bonus!.map((b) => b.pieces).sort();
      expect(pcs, cls).toEqual([2, 3, 5]);
      const three = set.bonus!.find((b) => b.pieces === 3)!;
      const modKeys = ["lifesteal", "elemDmg", "critRate", "critDmg", "comboRate", "physRes", "magRes", "reflect"];
      expect(Object.keys(three.stats).some((k) => modKeys.includes(k)), cls).toBe(true);
    }
  });

  it("战士穿 3 件战神套装：recomputePlayer 得到吸血 8% + 物理异常抗性 10", () => {
    const p = mkPlayer();
    const equipment = {
      weapon: mkEquip("eq_warrior_9_weapon"),
      helmet: mkEquip("eq_warrior_9_helmet"),
      armor: mkEquip("eq_warrior_9_armor"),
    };
    const { combatMods, stats } = recomputePlayer(p as never, equipment as never, {});
    expect(combatMods.lifesteal).toBe(8);
    expect(combatMods.physRes).toBe(10);
    // 2 件套 atk+540 也应生效
    expect(stats.atk).toBeGreaterThan(500 + 540);
  });

  it("战士穿 5 件战神套装：atkPct 10% + 暴伤 25% 觉醒效果", () => {
    const p = mkPlayer();
    const equipment = {
      weapon: mkEquip("eq_warrior_9_weapon"),
      helmet: mkEquip("eq_warrior_9_helmet"),
      armor: mkEquip("eq_warrior_9_armor"),
      leggings: mkEquip("eq_warrior_9_leggings"),
      boots: mkEquip("eq_warrior_9_boots"),
    };
    const { combatMods } = recomputePlayer(p as never, equipment as never, {});
    expect(combatMods.atkPct).toBe(10);
    expect(combatMods.critDmg).toBe(25);
    expect(combatMods.lifesteal).toBe(8); // 3 件效果叠加保留
  });
});
