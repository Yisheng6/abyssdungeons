// 技能掉落系统测试：通用技能书跨职业、职业技能书职业校验、残页合成、dropOnly 不可金币学习
import { describe, it, expect, beforeEach } from "vitest";
import { opUseConsumable, opCombineSkillShards, opLearnSkill } from "./services/char-ops-service";
import { getSkillById, getItemById, getEnemies, getItems } from "./services/config-service";
import type { PersistedState } from "./services/char-state-service";

const NEW_SKILLS = [
  "uni_purify", "uni_drain", "uni_rage", "uni_stoneskin",
  "war_breaker", "war_frenzy", "mage_starfall", "mage_arcane_barrage",
  "ass_vanish", "ass_venom", "rng_storm", "rng_mark",
  "pri_holy_purge", "pri_judgment", "war_siphon", "war_chaos_rot",
];

const mkState = (classId = "warrior"): PersistedState => ({
  player: {
    name: "阿豪", classId, level: 100, exp: 0, gold: 10000, diamonds: 0,
    tier: 5, maxLayer: 50, hp: 1000, maxHp: 1000, mp: 100, maxMp: 100,
    atk: 500, def: 300, mag: 10, mdef: 100, agi: 10, luk: 10, con: 100, wil: 50,
    skills: ["shield_bash"], skillPoints: 0,
  } as never,
  equipment: {},
  inventory: [
    { uid: "u_book_uni", id: "skillbook_uni_purify", name: "《净化术》技能书", type: "skillbook", quality: "rare", quantity: 1, learnSkillId: "uni_purify" },
    { uid: "u_book_mage", id: "skillbook_mage_starfall", name: "《陨星术》技能书", type: "skillbook", quality: "epic", quantity: 1, learnSkillId: "mage_starfall" },
    { uid: "u_shards", id: "shard_ass_venom", name: "淬毒双刃残页", type: "material", quality: "rare", quantity: 10 },
    { uid: "u_shards_few", id: "shard_rng_mark", name: "猎手印记残页", type: "material", quality: "rare", quantity: 3 },
  ],
  talents: {}, classSaves: {}, activeClassId: classId,
} as never);

describe("技能掉落系统（第一期）", () => {
  let s: PersistedState;
  beforeEach(() => { s = mkState(); });

  it("16 个新技能全部存在且标记 dropOnly，技能书/残页物品齐全", () => {
    for (const id of NEW_SKILLS) {
      const sk = getSkillById(id) as { dropOnly?: boolean } | undefined;
      expect(sk, id).toBeTruthy();
      expect(sk!.dropOnly, id).toBe(true);
      expect(getItemById(`skillbook_${id}`)?.learnSkillId, id).toBe(id);
      expect(getItemById(`shard_${id}`), id).toBeTruthy();
    }
  });

  it("通用技能书：任何职业都可学习", () => {
    const r = opUseConsumable(s, "u_book_uni");
    expect(r.success).toBe(true);
    expect((s as never as { player: { skills: string[] } }).player.skills).toContain("uni_purify");
  });

  it("职业技能书：职业不符拒绝（战士不能学陨星术）", () => {
    expect(opUseConsumable(s, "u_book_mage").success).toBe(false);
  });

  it("残页合成：10 张 → 1 本技能书", () => {
    const r = opCombineSkillShards(s, "ass_venom");
    expect(r.success).toBe(true);
    const inv = (s as never as { inventory: Array<{ id: string; quantity: number }> }).inventory;
    expect(inv.some((i) => i.id === "skillbook_ass_venom")).toBe(true);
    expect(inv.find((i) => i.id === "shard_ass_venom")).toBeUndefined();
  });

  it("残页不足 10 张无法合成；已掌握的技能不可重复合成", () => {
    expect(opCombineSkillShards(s, "rng_mark").success).toBe(false);
    (s as never as { player: { skills: string[] } }).player.skills.push("ass_venom");
    expect(opCombineSkillShards(s, "ass_venom").success).toBe(false);
  });

  it("dropOnly 技能不能用金币学习", () => {
    expect(opLearnSkill(s, "mage_starfall").success).toBe(false);
  });

  it("掉落表完整性：所有技能书/残页掉落引用的物品都已注册", () => {
    const itemIds = new Set(getItems().map((i) => i.id));
    const bookDrops: string[] = [];
    for (const e of getEnemies()) {
      for (const d of e.dropTable || []) {
        if (d.itemId.startsWith("skillbook_") || d.itemId.startsWith("shard_")) {
          bookDrops.push(`${e.id}:${d.itemId}`);
          expect(itemIds.has(d.itemId), `${e.id}:${d.itemId}`).toBe(true);
        }
      }
    }
    expect(bookDrops.length).toBeGreaterThan(30); // 16 技能 × 多怪物
  });
});
