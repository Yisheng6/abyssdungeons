// 技能熟练度系统测试：施放计数 → 升级曲线 → 伤害/耗蓝加成 → 防刷规则
import { describe, it, expect } from "vitest";
import { resolveCombat, type Combatant } from "./services/combat-service";
import { applyMastery } from "./services/battle-settle-service";
import { getSkillMasteryConfig, getSkillById } from "./services/config-service";

const mkPlayer = (mastery?: Record<string, number>): Combatant => ({
  id: "p1", name: "测试者", hp: 5000, maxHp: 5000, mp: 500, maxMp: 500,
  atk: 200, def: 50, mag: 200, mdef: 50, agi: 50, luk: 0,
  skills: ["fireball"], isPlayer: true, element: "none",
  statuses: [], cooldowns: {}, mastery,
});

const mkEnemy = (): Combatant => ({
  id: "slime", uid: "slime#0", name: "史莱姆", hp: 100000, maxHp: 100000, mp: 0, maxMp: 0,
  atk: 1, def: 0, mag: 0, mdef: 0, agi: 1, luk: 0,
  skills: [], isPlayer: false, element: "none", statuses: [],
});

const fireball = getSkillById("fireball")!;

describe("技能熟练度", () => {
  it("战斗中成功施放技能会累计 masteryCasts", () => {
    const p = mkPlayer();
    const r = resolveCombat(p, [mkEnemy()], { type: "skill", skillId: "fireball", targetId: "slime#0" }, 12345);
    expect(r.player.masteryCasts?.fireball).toBe(1);
  });

  it("熟练度等级提升技能伤害（Lv.5 火球术 > Lv.1）", () => {
    const dmgOf = (lv: number) => {
      const p = mkPlayer({ fireball: lv });
      const e = mkEnemy();
      resolveCombat(p, [e], { type: "skill", skillId: "fireball", targetId: "slime#0" }, 999);
      return e.maxHp - e.hp;
    };
    const d1 = dmgOf(1);
    const d5 = dmgOf(5);
    expect(d5).toBeGreaterThan(d1);
    // Lv.5 = 1 + 0.04*4 = 1.16 倍（暴击/属性克制会干扰，留 5% 容差）
    expect(d5 / d1).toBeGreaterThan(1.05);
  });

  it("熟练度等级降低 MP 消耗（每级 -2%）", () => {
    const mpOf = (lv: number) => {
      const p = mkPlayer({ fireball: lv });
      resolveCombat(p, [mkEnemy()], { type: "skill", skillId: "fireball", targetId: "slime#0" }, 999);
      return 500 - p.mp;
    };
    const c1 = mpOf(1);
    const c10 = mpOf(10);
    expect(c1).toBe(fireball.mpCost);
    expect(c10).toBe(Math.max(1, Math.round(fireball.mpCost * (1 - 0.02 * 9))));
    expect(c10).toBeLessThan(c1);
  });

  it("applyMastery：达到经验曲线升级，返回升级列表", () => {
    const cfg = getSkillMasteryConfig();
    const p: Record<string, unknown> = { level: 50, skillMastery: {} };
    // 单场施放计数受 maxCastsPerBattle 封顶，分两场累计到升级线
    applyMastery(p, { fireball: cfg.maxCastsPerBattle }, 50);
    const ups = applyMastery(p, { fireball: cfg.expCurve[0] - cfg.maxCastsPerBattle }, 50);
    expect(ups.length).toBe(1);
    expect(ups[0].level).toBe(2);
    const m = (p.skillMastery as Record<string, { level: number; exp: number }>).fireball;
    expect(m.level).toBe(2);
    expect(m.exp).toBe(0);
  });

  it("applyMastery：经验可跨级累计", () => {
    const cfg = getSkillMasteryConfig();
    const p: Record<string, unknown> = { level: 50 };
    // 一次注入远超两级的量（受 maxCastsPerBattle 限制，改为多次调用模拟多场战斗）
    let ups: Array<{ level: number }> = [];
    for (let i = 0; i < 20; i++) ups = ups.concat(applyMastery(p, { fireball: cfg.maxCastsPerBattle }, 50));
    const m = (p.skillMastery as Record<string, { level: number }>).fireball;
    expect(m.level).toBeGreaterThan(2);
    expect(ups.length).toBeGreaterThan(1);
  });

  it("applyMastery：防刷——层数低于玩家等级 antiFarmGap 以上时不计熟练度", () => {
    const cfg = getSkillMasteryConfig();
    const p: Record<string, unknown> = { level: 100 };
    const ups = applyMastery(p, { fireball: 50 }, 100 - cfg.antiFarmGap - 1);
    expect(ups.length).toBe(0);
    expect((p as { skillMastery?: object }).skillMastery).toBeUndefined();
  });

  it("applyMastery：单场施放次数受 maxCastsPerBattle 封顶，满级后不再累计", () => {
    const cfg = getSkillMasteryConfig();
    const p: Record<string, unknown> = { level: 50, skillMastery: { fireball: { level: cfg.maxLevel, exp: 0 } } };
    const ups = applyMastery(p, { fireball: 9999 }, 50);
    expect(ups.length).toBe(0);
    expect((p.skillMastery as Record<string, { exp: number }>).fireball.exp).toBe(0);
    // 未满级时单场封顶
    const p2: Record<string, unknown> = { level: 50 };
    applyMastery(p2, { fireball: 9999 }, 50);
    const totalExp = (() => {
      const m = (p2.skillMastery as Record<string, { level: number; exp: number }>).fireball;
      let spent = 0;
      for (let l = 1; l < m.level; l++) spent += cfg.expCurve[l - 1];
      return spent + m.exp;
    })();
    expect(totalExp).toBe(cfg.maxCastsPerBattle);
  });

  it("applyMastery：被动技能不累计熟练度", () => {
    const p: Record<string, unknown> = { level: 50 };
    const ups = applyMastery(p, { iron_will: 100 }, 50);
    expect(ups.length).toBe(0);
    expect((p as { skillMastery?: Record<string, { level: number }> }).skillMastery?.["iron_will"]).toBeUndefined();
  });
});
