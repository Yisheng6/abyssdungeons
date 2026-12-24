// ═══════════════════════════════════════════════
// Config Service - Unified Config Loader
// ═══════════════════════════════════════════════
// ARCHITECTURE PRINCIPLE:
//   game-configs/*.json  →  STATIC TEMPLATES (read-only, loaded once, cached)
//   MySQL/Redis          →  DYNAMIC RUNTIME DATA (player state, combat, etc.)
//   NEVER put player data, combat state, or mutable state in JSON files.
// ═══════════════════════════════════════════════

import { readFileSync } from "fs";
import { join } from "path";
import { getCachedConfig, setCachedConfig } from "./redis-service";

// ─── Config paths ───
const CONFIG_DIR = join(process.cwd(), "game-configs");
const CONFIG_FILES = {
  refs: "references.json",
  global: "global.json",
  classes: "classes.json",
  skills: "skills.json",
  items: "items.json",
  monsters: "monsters.json",
  dungeons: "dungeons.json",
  raid: "raid.json",
  forge: "forge.json",
  arena: "arena.json",
  regions: "regions.json",
} as const;

// ─── In-memory cache (process lifetime) ───
const memoryCache = new Map<string, unknown>();

// ═══════════════════════════════════════════════
// LOW-LEVEL: Load raw JSON (use getConfig() instead)
// ═══════════════════════════════════════════════
function loadRaw(filename: string): unknown {
  const path = join(CONFIG_DIR, filename);
  return JSON.parse(readFileSync(path, "utf-8"));
}

// ═══════════════════════════════════════════════
// CORE: Get config with 2-tier caching (Redis → Memory → Disk)
// ═══════════════════════════════════════════════
export async function getConfig<K extends keyof typeof CONFIG_FILES>(
  key: K
): Promise<unknown> {
  // Tier 1: Memory cache (fastest, process lifetime)
  if (memoryCache.has(key)) return memoryCache.get(key)!;

  // Tier 2: Redis cache (shared across instances)
  const redisCached = await getCachedConfig<unknown>(key);
  if (redisCached) {
    memoryCache.set(key, redisCached);
    return redisCached;
  }

  // Tier 3: Disk load (slowest, fallback)
  const data = loadRaw(CONFIG_FILES[key]);
  memoryCache.set(key, data);
  await setCachedConfig(key, data);
  return data;
}

// Synchronous version (for startup/seed, when cache is guaranteed warm)
export function getConfigSync<K extends keyof typeof CONFIG_FILES>(key: K): unknown {
  if (memoryCache.has(key)) return memoryCache.get(key)!;
  const data = loadRaw(CONFIG_FILES[key]);
  memoryCache.set(key, data);
  return data;
}

// Force reload (for hot-reload in dev / after config updates)
export async function reloadConfig<K extends keyof typeof CONFIG_FILES>(key: K): Promise<unknown> {
  memoryCache.delete(key);
  const data = loadRaw(CONFIG_FILES[key]);
  memoryCache.set(key, data);
  await setCachedConfig(key, data);
  return data;
}

// Warm all configs at startup
export function warmAllConfigs(): void {
  console.log("[Config] Warming all configs...");
  for (const key of Object.keys(CONFIG_FILES) as Array<keyof typeof CONFIG_FILES>) {
    getConfigSync(key);
  }
  console.log("[Config] All configs loaded into memory cache");
}

// ═══════════════════════════════════════════════
// HIGH-LEVEL: Typed config accessors
// ═══════════════════════════════════════════════

// ─── References (enums, naming rules) ───
export function getRefs() {
  return getConfigSync("refs") as {
    enums: {
      classIds: string[];
      skillTypes: string[];
      elements: string[];
      itemQualities: string[];
      itemSlots: string[];
      monsterTypes: string[];
      aiTypes: string[];
      roomTypes: string[];
      chatChannels: string[];
      leaderboardCategories: string[];
      statusEffects: string[];
    };
    namingRules: {
      idFormat: string;
      idPattern: string;
      maxIdLength: number;
    };
  };
}

// ─── Global Config (game constants) ───
export function getGlobalConfig() {
  return getConfigSync("global") as {
    player: {
      maxLevel: number; startingGold: number; statPointsPerLevel: number;
      skillPointsPerLevel: number; mpRegenPerTurnPercent: number;
      maxPartySize: number; maxCharactersPerAccount: number;
      inventorySlots: number;
    };
    combat: {
      critMultiplier: number; critRatePerLukPoint: number; maxCritRate: number;
      dodgeRatePerAgiPoint: number; maxDodgeRate: number;
      damageVarianceMin: number; damageVarianceMax: number;
      minDamage: number; fleeBaseChance: number; fleeAgiMultiplier: number;
      fleeMaxChance: number; defendDamageReduction: number;
      firstStrikeBonus: number; elementAdvantageMultiplier: number;
      elementDisadvantageMultiplier: number;
    };
    experience: { baseExpForLevel: number; expGrowthRate: number; partyBonusPercent: number };
    dungeon: {
      maxLayer: number; globalSeed: string;
      roomCount: { base: number; perLayer: number; randomBonus: number };
      deathPenalty: { loseExpPercent: number; keepItems: boolean; respawnLocation: string };
      fullExploreBonusPercent: number;
    };
    drop: { qualityWeights: Record<string, number>; eliteLootMultiplier: number; bossLootMultiplier: number };
    chat: { maxMessageLength: number; chatHistoryLimit: number; chatCooldownMs: number };
    switches: Record<string, boolean | number>;
    textTemplates: Record<string, string>;
  };
}

// ─── Classes ───
export interface ClassTierRules {
  maxTier: number;
  levelReq: number[];
  layerReq: number[];
  goldCost: number[];
  materialReq: Array<{ id: string; name: string; count: number } | null>;
  classMaterialReq?: Record<string, Array<{ id: string; name: string; count: number } | null>>;
  rewards: Array<Record<string, number> | null>;
}

export interface ClassDef {
  id: string; name: string; role: string; difficulty: string;
  description: string; baseStats: Record<string, number>;
  growthStats: Record<string, number>; skillTree: string[];
  tiers?: string[];
}

export function getClasses(): ClassDef[] {
  const data = getConfigSync("classes") as { classes: ClassDef[] };
  return data.classes;
}

export function getTierRules(): ClassTierRules | null {
  const data = getConfigSync("classes") as { tierRules?: ClassTierRules };
  return data.tierRules ?? null;
}

export function getClassById(id: string) {
  return getClasses().find((c) => c.id === id);
}

// ─── Skills ───
export interface SkillPerLevel {
  damagePct?: number; healPct?: number; mpCostPct?: number;
}

export interface SkillDef {
  id: string; name: string; classId: string; type: string;
  element: string; mpCost: number; cooldown: number;
  description: string; effect: Record<string, unknown>;
  learnable?: boolean; learnLevel?: number; learnCost?: number;
  dropOnly?: boolean;
  /** 熟练度每级成长覆盖（缺省用 mastery.defaultPerLevel） */
  perLevel?: SkillPerLevel;
}

export interface SkillMasteryConfig {
  maxLevel: number;
  /** 升到 2..maxLevel 每级所需熟练度（长度 maxLevel-1） */
  expCurve: number[];
  /** 防刷：怪物层数/等级低于玩家等级此值以上时不获得熟练度 */
  antiFarmGap: number;
  /** 单场战斗计入熟练度的施放次数上限 */
  maxCastsPerBattle: number;
  defaultPerLevel: SkillPerLevel;
}

const DEFAULT_MASTERY: SkillMasteryConfig = {
  maxLevel: 10,
  expCurve: [100, 250, 500, 900, 1400, 2000, 2700, 3500, 4400],
  antiFarmGap: 20,
  maxCastsPerBattle: 60,
  defaultPerLevel: { damagePct: 0.04, healPct: 0.04, mpCostPct: -0.02 },
};

export function getSkillMasteryConfig(): SkillMasteryConfig {
  const data = getConfigSync("skills") as { mastery?: Partial<SkillMasteryConfig> };
  return { ...DEFAULT_MASTERY, ...(data.mastery || {}), defaultPerLevel: { ...DEFAULT_MASTERY.defaultPerLevel, ...(data.mastery?.defaultPerLevel || {}) } };
}

/** 某技能的每级成长（技能级 perLevel 覆盖全局默认） */
export function getSkillPerLevel(skillId: string): SkillPerLevel {
  const sk = getSkillById(skillId);
  return { ...getSkillMasteryConfig().defaultPerLevel, ...(sk?.perLevel || {}) };
}

export function getSkills(): SkillDef[] {
  const data = getConfigSync("skills") as { skills: SkillDef[] };
  return data.skills;
}

export function getSkillsByClass(classId: string) {
  return getSkills().filter((s) => s.classId === classId);
}

export function getSkillById(id: string) {
  return getSkills().find((s) => s.id === id);
}

// ─── Items ───
export function getQualities() {
  const data = getConfigSync("items") as { itemQualities: Array<{ id: string; name: string; color: string; dropWeight: number }> };
  return data.itemQualities;
}

export function getConsumables() {
  const data = getConfigSync("items") as { consumables: Array<{ id: string; name: string; effect: Record<string, unknown>; stackSize: number }> };
  return data.consumables;
}

export function getEquipmentPrefixes() {
  const data = getConfigSync("items") as { equipmentPrefixes: Array<{ id: string; name: string; statModifiers?: Record<string, number>; specialEffect?: string; qualityMin: string }> };
  return data.equipmentPrefixes;
}

// ─── Master Item Table (总物品表) ───
export interface MasterItem {
  id: string; name: string;
  type: "equipment" | "consumable" | "material" | "currency" | "skillbook";
  slot?: string; classId?: string;
  setId?: string; setTier?: number;
  quality: string;
  stats?: Record<string, number>;
  effect?: Record<string, unknown>;
  desc?: string; value?: number; stackSize?: number;
  learnSkillId?: string;
}

export interface EquipmentSet {
  id: string; name: string; classId: string; tier: number;
  pieces: string[];
  bonus: Array<{ pieces: number; stats: Record<string, number> }>;
}

/** 外神锻造配置（进阶锻造 + 套装兑换） */
export interface ForgeConfig {
  advance: {
    name: string; description: string;
    inputTier: number; outputTier: number;
    matIds: string[]; matName: string; matCount: number; gold: number;
  };
  exchange: {
    name: string; description: string;
    outputTier: number;
    legendary: { ids: string[]; count: number };
    epic: { ids: string[]; count: number };
    gold: number;
  };
}

export function getForgeConfig(): ForgeConfig {
  return getConfigSync("forge") as ForgeConfig;
}

export function getItems(): MasterItem[] {  const data = getConfigSync("items") as { items?: MasterItem[] };
  return data.items || [];
}

export function getItemById(id: string): MasterItem | undefined {
  return getItems().find((i) => i.id === id);
}

export function getEquipmentSets(): EquipmentSet[] {
  const data = getConfigSync("items") as { equipmentSets?: EquipmentSet[] };
  return data.equipmentSets || [];
}

export function getEquipmentSetById(id: string): EquipmentSet | undefined {
  return getEquipmentSets().find((s) => s.id === id);
}

// ─── Room Loot Tables (房间掉落随机表) ───
export interface RoomLootEntry {
  item: string; // 物品ID，或令牌 "equipment:{tier}" / "skillbook:any"
  weight: number;
  qty: [number, number];
  minLayer?: number;
}

export interface RoomLootTable {
  rolls: [number, number];
  entries: RoomLootEntry[];
}

export function getRoomLootTables(): Record<string, RoomLootTable> {
  const data = getConfigSync("dungeons") as { roomLootTables?: Record<string, RoomLootTable> };
  return data.roomLootTables || {};
}

// ─── Monsters ───
// ─── Drop Item Type ───
export interface DropItem {
  itemId: string;
  name: string;
  type: "material" | "consumable" | "equipment" | "currency";
  chance: number;
  quantityMin: number;
  quantityMax: number;
  quality: string;
  minLayer?: number;
}

// ─── Monster skills (怪物技能表，存于 monsters.json) ───
/** 怪物技能的多状态判定条目：按 chance 独立判定，吃目标抗性（resistDown 削减抗性） */
export interface MonsterStatusEntry {
  id: string;               // STATUS_DEFS 中的状态 id；特殊值 "dot" 表示自定义持续伤害
  chance: number;           // 基础命中概率（0-1）
  turns?: number;
  resistDown?: number;      // 本次判定削减目标抗性（如 0.2 = 抗性 -20%）
  name?: string;            // id="dot" 时的自定义名称
  dotDmg?: string;          // id="dot" 时的每回合伤害公式（如 "mag*0.3"）
  onResist?: { id: string; turns: number };  // 被抵抗时改为附加的状态（如魅惑被抵抗→诅咒）
}

export interface MonsterSkillDef {
  id: string; name: string; damage?: string;
  status?: { id: string; chance: number; turns?: number };   // 旧版单状态（兼容保留）
  /** 多状态判定数组（新格式）；cascade=true 时前一条被抵抗才判定下一条（递进判定） */
  statuses?: MonsterStatusEntry[];
  cascade?: boolean;
  /** 冷却回合数（怪物冷却与玩家同机制，每场战斗独立） */
  cooldown?: number;
  /** 群体技能：命中所有目标（组队副本覆盖副本级索敌规则） */
  aoe?: boolean;
  /** 真实伤害：无视防御/魔防（仍吃闪避） */
  trueDamage?: boolean;
  /** 条件追加：目标已带 requires 状态时，额外附加 id 状态 */
  bonusStatus?: { requires: string; id: string; turns: number };
  /** 特殊机制钩子（服务端代码实现）：
   *  spread_debuff 门之引渡：复制目标一个精神负面给随机队友
   *  charm_strike 假面蛊惑：魅惑成功时目标立刻普攻一名队友
   *  refresh_dot  血肉畸变：刷新目标流血/中毒持续时间
   *  embrace      母神之拥：目标带流血/中毒时追加诅咒侵蚀 DoT
   *  chaos_bolt   混沌戏法：伤害随机物理/精神 0.8~1.3 倍浮动 */
  special?: "spread_debuff" | "charm_strike" | "refresh_dot" | "embrace" | "chaos_bolt";
  /** 自我增益：释放后给自身挂 buff 状态（百分比按释放时实际属性折算），有 damage 字段时本字段不生效 */
  selfBuff?: {
    atkBuffPct?: number;   // 攻击力提升（按当前攻击力的百分比折算为固定值）
    defBuffPct?: number;   // 防御力提升（同上）
    magBuffPct?: number;   // 魔法倍率提升（magMult 体系，0.3 = +30%）
    regenPct?: number;     // 每回合恢复最大生命百分比（0.02 = 2%）
    turns: number;
  };
  desc?: string;
}

export function getMonsterSkills(): MonsterSkillDef[] {
  const data = getConfigSync("monsters") as { monsterSkills?: MonsterSkillDef[] };
  return data.monsterSkills || [];
}

export function getMonsterSkillById(id: string): MonsterSkillDef | undefined {
  return getMonsterSkills().find((s) => s.id === id);
}

export function getEnemies() {
  const data = getConfigSync("monsters") as { enemies: Array<{
    id: string; family: string; name: string; baseLevel: number;
    isBoss?: boolean; phases?: number; baseStats: Record<string, number>;
    aiType: string; skills: string[]; element: string;
    /** 光环：每回合开始时自动对敌方全体结算（微量伤害/状态判定） */
    aura?: { damage?: string; status?: { id: string; chance: number; turns?: number } };
    dropTable?: DropItem[];
  }>};
  return data.enemies;
}

export function getEnemiesByFamily(family: string, includeBoss = false) {
  return getEnemies().filter((e) => e.family === family && (includeBoss || !e.isBoss));
}

export function getBossByFamily(family: string) {
  return getEnemies().find((e) => e.family === family && e.isBoss);
}

export function getEnemyById(id: string) {
  return getEnemies().find((e) => e.id === id);
}

// ─── Global Drop Pool ───
export function getGlobalDropPool(): DropItem[] {
  const data = getConfigSync("monsters") as { globalDropPool?: DropItem[] };
  return data.globalDropPool || [];
}

/** Roll drops for a killed enemy. Returns array of dropped items. */
export function rollDrops(enemyId: string, layer: number, rng: () => number = Math.random, dropMult = 1): Array<{
  itemId: string; name: string; type: string; quantity: number; quality: string;
}> {
  const enemy = getEnemyById(enemyId);
  if (!enemy) return [];

  const drops: Array<{ itemId: string; name: string; type: string; quantity: number; quality: string }> = [];
  const roll = (min: number, max: number) => Math.floor(min + rng() * (max - min + 1));
  // 地区加成（如黎明要塞）放大掉落概率
  const chanceMult = 0.5 * dropMult;

  // Personal drop table（掉落率减半）
  if (enemy.dropTable) {
    for (const drop of enemy.dropTable) {
      if (drop.minLayer && layer < drop.minLayer) continue;
      if (rng() * 100 < drop.chance * chanceMult) {
        drops.push({
          itemId: drop.itemId,
          name: drop.name,
          type: drop.type,
          quantity: roll(drop.quantityMin, drop.quantityMax),
          quality: drop.quality,
        });
      }
    }
  }

  // Global drop pool (each item rolls independently)（掉落率减半）
  const globalPool = getGlobalDropPool();
  for (const drop of globalPool) {
    if (drop.minLayer && layer < drop.minLayer) continue;
    if (rng() * 100 < drop.chance * chanceMult) {
      drops.push({
        itemId: drop.itemId,
        name: drop.name,
        type: drop.type,
        quantity: roll(drop.quantityMin, drop.quantityMax),
        quality: drop.quality,
      });
    }
  }

  return drops;
}

export function getAIType(id: string) {
  const data = getConfigSync("monsters") as { aiTypes: Array<{ id: string; name: string; description: string }> };
  return data.aiTypes.find((a) => a.id === id);
}

// ─── Dungeons ───
export function getRoomTypes() {
  const data = getConfigSync("dungeons") as { roomTypes: Array<{ id: string; name: string; probability: number; hasCombat: boolean; hasLoot?: boolean; lootBonus?: number; canRest?: boolean; isBoss?: boolean; isHidden?: boolean }> };
  return data.roomTypes;
}

export function getThemeByLayer(layer: number) {
  const data = getConfigSync("dungeons") as { dungeonThemes: Array<{ layerMin: number; layerMax: number; id: string; name: string; enemyFamilies: string[]; envModifier?: Record<string, unknown> }> };
  return data.dungeonThemes.find((t) => layer >= t.layerMin && layer <= t.layerMax);
}

export function getMapGenConfig() {
  const data = getConfigSync("dungeons") as { mapGen: { baseRoomCount: number; roomPerLayer: number; roomRandomBonus: number; connectivity: number; secretRoomChance: number } };
  return data.mapGen;
}

// ─── Element System ───
const ELEMENT_WEAKNESS: Record<string, string> = {
  fire: "wind", wind: "earth", earth: "water", water: "fire",
  light: "dark", dark: "light",
};

export function getElementMultiplier(attackerEl: string, defenderEl: string): number {
  const g = getGlobalConfig();
  if (!attackerEl || !defenderEl || attackerEl === "none" || defenderEl === "none") return 1;
  if (ELEMENT_WEAKNESS[defenderEl] === attackerEl) return g.combat.elementAdvantageMultiplier;
  if (ELEMENT_WEAKNESS[attackerEl] === defenderEl) return g.combat.elementDisadvantageMultiplier;
  return 1;
}

// ─── Experience Formula ───
// 升级曲线：need = coef×level^power（level ≤ midLevel）；
// 超过 midLevel 后切换幂次长尾 need = N_mid×(level/midLevel)^tailPower（135级≈12天，270级≈180天）
export function getExpForLevel(level: number): number {
  const g = getGlobalConfig() as { experience?: { curve?: { coef?: number; power?: number; midLevel?: number; tailPower?: number } } };
  const c = g.experience?.curve || {};
  const coef = c.coef ?? 200, power = c.power ?? 1.7;
  const mid = c.midLevel ?? 135, tail = c.tailPower ?? 5.8;
  if (level <= mid) return Math.floor(coef * Math.pow(level, power));
  return Math.floor(coef * Math.pow(mid, power) * Math.pow(level / mid, tail));
}

// ─── Text Templates ───
export function renderTemplate(key: string, vars: Record<string, string | number>): string {
  const g = getGlobalConfig();
  let template = g.textTemplates[key] || key;
  Object.entries(vars).forEach(([k, v]) => {
    template = template.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
  });
  return template;
}

// ─── Feature Switches ───
export function isFeatureEnabled(feature: string): boolean {
  const g = getGlobalConfig();
  const val = g.switches[feature];
  return val === true || (typeof val === "number" && val > 0);
}

// ─── 地区 ───
export interface RegionChaosMods { strengthMult: number; expMult: number; dropMult: number }
export interface RegionDef { id: string; name: string; desc: string; chaosMods: RegionChaosMods | null }

export function getRegions(): RegionDef[] {
  const d = getConfigSync("regions") as { regions?: RegionDef[] };
  return d.regions || [];
}

/** 所在地区对混乱深渊的加成（深渊镇等无加成返回 null） */
export function getRegionChaosMods(location: string | undefined | null): RegionChaosMods | null {
  if (!location) return null;
  const r = getRegions().find((x) => x.id === location);
  return r?.chaosMods ?? null;
}
