// Turn-based Combat Service
// All formulas and data loaded from config - NO hardcoding

import { getElementMultiplier, rollDrops, getSkillById, getSkillMasteryConfig, getSkillPerLevel, getMonsterSkillById, getEnemyById, getItemById, getItems } from "./config-service";
import type { MonsterSkillDef, MonsterStatusEntry } from "./config-service";
import { rollEquipmentInstance } from "./equipgen-service";

// ═══ 异常状态 ═══
// physical → 体质抵抗（流血/中毒/眩晕/减速/致残）
// mental   → 意志抵抗（沉默/恐惧/魅惑/诅咒/混乱）
export interface StatusEffect {
  id: string;
  name: string;
  kind: "physical" | "mental";
  turns: number;
  /** 增益/减益/DoT 的数值负载（atkBuff/defBuff/magMult/defMult/critBuff/dodge/shield/dotDmg/atkDown/defDown） */
  data?: Record<string, number>;
}

export const STATUS_DEFS: Record<string, { name: string; kind: "physical" | "mental" }> = {
  bleed:     { name: "流血", kind: "physical" },
  poison:    { name: "中毒", kind: "physical" },
  stun:      { name: "眩晕", kind: "physical" },
  slow:      { name: "减速", kind: "physical" },
  cripple:   { name: "致残", kind: "physical" },
  silence:   { name: "沉默", kind: "mental" },
  fear:      { name: "恐惧", kind: "mental" },
  charm:     { name: "魅惑", kind: "mental" },
  curse:     { name: "诅咒", kind: "mental" },
  confusion: { name: "混乱", kind: "mental" },
  idiocy:    { name: "痴愚", kind: "mental" },
};

export interface Combatant {
  id: string;
  /** 战斗实例唯一标识：同一场出现多个同种怪时用于区分（前端生成，形如 slime#0） */
  uid?: string;
  name: string;
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  atk: number;
  def: number;
  mag: number;
  mdef: number;
  agi: number;
  luk: number;
  con?: number; // 体质：生命/物防/回血/物理异常抵抗
  wil?: number; // 意志：魔防/回魔/精神异常抵抗
  /** 装备词条提供的战斗修正（仅玩家携带，数值为百分比点数或固定值） */
  mods?: {
    atkPct?: number; defPct?: number; magPct?: number; mdefPct?: number;
    critRate?: number; critDmg?: number; comboRate?: number; lifesteal?: number; reflect?: number;
    elemDmg?: number; physRes?: number; magRes?: number;
  };
  skills: string[];
  isPlayer: boolean;
  element: string;
  aiType?: string;
  statuses?: StatusEffect[];
  /** 技能冷却剩余回合（玩家；战斗中由服务端维护并随结果返回） */
  cooldowns?: Record<string, number>;
  /** 技能熟练度等级快照（skillId → Lv，仅玩家携带，开战时从存档注入） */
  mastery?: Record<string, number>;
  /** 本场战斗各技能成功施放次数（战斗中累计，结算时折算熟练度） */
  masteryCasts?: Record<string, number>;
}

export interface CombatAction {
  type: "attack" | "skill" | "item" | "defend" | "flee";
  targetId?: string;
  skillId?: string;
  itemId?: string;
}

export interface CombatResult {
  logs: string[];
  playerHp: number;
  playerMp: number;
  enemies: Array<{ id: string; hp: number; maxHp: number; dead: boolean }>;
  victory: boolean;
  fled: boolean;
  defeated: boolean;
  expGain: number;
  goldGain: number;
  loot: string[];
  turnCount: number;
}

// Seeded RNG for combat (prevents manipulation)
// 注意：必须用 Math.imul 取精确低 32 位乘积——直接做 seed*1103515245 会得到 ~2^61 的浮点数，
// 超出 float64 精度（2^53），每次迭代丢失低 9 位信息，导致不同种子的随机流在十余步后收敛撞车
// （曾造成两名玩家相隔 13 小时掉落的装备词条完全相同）
export class SimpleRNG {
  private seed: number;
  constructor(seed: number) { this.seed = seed >>> 0; }
  next(): number {
    this.seed = (Math.imul(this.seed, 1103515245) + 12345) & 0x7fffffff;
    return this.seed / 0x7fffffff;
  }
}

function rollDamage(base: number, rng: SimpleRNG): number {
  const variance = 0.9 + rng.next() * 0.2; // 0.9 - 1.1
  return Math.max(1, Math.floor(base * variance));
}

function checkCrit(luk: number, rng: SimpleRNG): boolean {
  const critRate = Math.min(luk * 0.002, 0.3); // cap 30%
  return rng.next() < critRate;
}

function checkDodge(agi: number, rng: SimpleRNG): boolean {
  const dodgeRate = Math.min(agi * 0.003, 0.3); // cap 30%
  return rng.next() < dodgeRate;
}

// ═══ 派生数值（体质/意志） ═══
// 装备词条修正工具（仅玩家会携带 mods）
const modsOf = (c: Combatant) => c.mods || {};
const pctOf = (c: Combatant, k: "atkPct" | "defPct" | "magPct" | "mdefPct") => (modsOf(c)[k] || 0) / 100;
const physResist = (c: Combatant) => Math.min((c.con || 0) * 0.006 + (modsOf(c).physRes || 0) / 100, 0.6);
const magResist = (c: Combatant) => Math.min((c.wil || 0) * 0.006 + (modsOf(c).magRes || 0) / 100, 0.6);
const effDef = (c: Combatant) => {
  let v = Math.floor((c.def + Math.floor((c.con || 0) * 0.2)) * (1 + pctOf(c, "defPct")));
  v += statusSum(c, "defBuff");
  v = Math.floor(v * (1 + statusSum(c, "defMult")));
  return Math.max(0, v - statusSum(c, "defDown"));
};
const effMdef = (c: Combatant) => {
  let v = Math.floor((c.mdef + Math.floor((c.wil || 0) * 0.2)) * (1 + pctOf(c, "mdefPct")));
  return Math.max(0, v - statusSum(c, "defDown"));
};
const hpRegen = (c: Combatant) => Math.floor((c.con || 0) * 0.3);
const mpRegen = (c: Combatant) => Math.floor((c.wil || 0) * 0.5);

// 异常状态工具
const hasStatus = (c: Combatant, id: string) => (c.statuses || []).some((s) => s.id === id);

/** 玩家受击前的防御层：闪避增益（烟雾弹等）→ 护盾吸收（魔法护盾等）。返回实际掉血，0 = 完全规避 */
function applyPlayerDefense(player: Combatant, damage: number, logs: string[], rng: SimpleRNG, attacker: string): number {
  const dodge = Math.min(statusSum(player, "dodge"), 0.75);
  if (dodge > 0 && rng.next() < dodge) {
    logs.push(`你闪避了 ${attacker} 的攻击！`);
    return 0;
  }
  // 护盾吸收
  for (const s of player.statuses || []) {
    const shield = s.data?.shield || 0;
    if (shield > 0 && damage > 0) {
      const absorbed = Math.min(shield, damage);
      s.data!.shield = shield - absorbed;
      damage -= absorbed;
      logs.push(`「${s.name}」吸收了 ${absorbed} 点伤害${damage > 0 ? "" : "，攻击被完全挡下"}！`);
      if (s.data!.shield <= 0) { s.turns = 0; logs.push(`「${s.name}」的护盾破碎了。`); }
    }
  }
  return damage;
}

/** 汇总状态负载中的某个数值键（增益/减益/DoT/护盾/闪避） */
function statusSum(c: Combatant, key: string): number {
  let sum = 0;
  for (const s of c.statuses || []) {
    const v = s.data?.[key];
    if (typeof v === "number") sum += v;
  }
  return sum;
}

function tryApplyStatus(target: Combatant, statusId: string, chance: number, turns: number, rng: SimpleRNG, logs: string[], sourceName = ""): void {
  const def = STATUS_DEFS[statusId];
  if (!def || target.hp <= 0) return;
  // 抗性：物理→体质，精神→意志，按概率减免
  const resist = def.kind === "physical" ? physResist(target) : magResist(target);
  const finalChance = chance * (1 - resist);
  if (rng.next() >= finalChance) {
    if (resist > 0.15) logs.push(`${target.name} 抵抗了${def.name}！`);
    return;
  }
  target.statuses = target.statuses || [];
  const existing = target.statuses.find((s) => s.id === statusId);
  if (existing) {
    existing.turns = Math.max(existing.turns, turns);
  } else {
    target.statuses.push({ id: statusId, name: def.name, kind: def.kind, turns });
  }
  logs.push(`${target.name} 陷入了${def.name}状态！${sourceName ? `（来自 ${sourceName}）` : ""}`);
}

/** 怪物技能单条状态判定：独立概率、抗性削减（resistDown）、抵抗转状态（onResist）、自定义 DoT（id="dot"）
 *  返回 true = 本次判定命中（cascade 递进判定用） */
function applyMonsterStatusEntry(
  target: Combatant, entry: MonsterStatusEntry, caster: Combatant,
  rng: SimpleRNG, logs: string[], sourceName: string,
): boolean {
  if (target.hp <= 0) return false;
  // 自定义持续伤害（撕裂/诅咒侵蚀等，物理侵蚀抗性）
  if (entry.id === "dot" && entry.dotDmg) {
    const resist = Math.max(0, physResist(target) - (entry.resistDown || 0));
    if (rng.next() >= entry.chance * (1 - resist)) return false;
    const base = entry.dotDmg.includes("mag*") ? effMag(caster) : effAtk(caster);
    const dotDmg = Math.max(1, Math.floor(base * parseFloat(entry.dotDmg.split("*")[1])));
    const turns = entry.turns ?? 3;
    const did = `dot_${sourceName}`;
    target.statuses = (target.statuses || []).filter((s) => s.id !== did);
    target.statuses.push({ id: did, name: entry.name || sourceName, kind: "physical", turns, data: { dotDmg } });
    logs.push(`${target.name} 受到「${entry.name || sourceName}」侵蚀，每回合损失 ${dotDmg} 点生命，持续 ${turns} 回合！`);
    return true;
  }
  const def = STATUS_DEFS[entry.id];
  if (!def) return false;
  const resist = Math.max(0, (def.kind === "physical" ? physResist(target) : magResist(target)) - (entry.resistDown || 0));
  if (rng.next() < entry.chance * (1 - resist)) {
    target.statuses = target.statuses || [];
    const turns = entry.turns ?? 2;
    const existing = target.statuses.find((s) => s.id === entry.id);
    if (existing) existing.turns = Math.max(existing.turns, turns);
    else target.statuses.push({ id: entry.id, name: def.name, kind: def.kind, turns });
    logs.push(`${target.name} 陷入了${def.name}状态！（来自 ${sourceName}）`);
    return true;
  }
  if (resist > 0.15) logs.push(`${target.name} 抵抗了${def.name}！`);
  // 抵抗转状态（群星归一：魅惑被抵抗→诅咒）
  if (entry.onResist && target.hp > 0) {
    const rdef = STATUS_DEFS[entry.onResist.id];
    if (rdef) {
      target.statuses = target.statuses || [];
      const existing = target.statuses.find((s) => s.id === entry.onResist!.id);
      if (existing) existing.turns = Math.max(existing.turns, entry.onResist.turns);
      else target.statuses.push({ id: entry.onResist.id, name: rdef.name, kind: rdef.kind, turns: entry.onResist.turns });
      logs.push(`${target.name} 虽然抵抗了${def.name}，但仍被${rdef.name}侵蚀！`);
      return true;
    }
  }
  return false;
}

/** 怪物技能统一执行器（单人战斗与组队副本共用）：伤害/真实伤害/AOE/多状态判定/特殊机制
 *  targets 由调用方按索敌规则选定（aoe 技能由调用方传全体存活目标）
 *  allies 为目标方全体存活成员（门之引渡/假面蛊惑需要队友概念，单人传 undefined 安全降级）
 *  onDamageToCaster：反伤等对自身造成的伤害回调（组队副本用于伤害归属统计） */
export function execMonsterSkill(
  enemy: Combatant, skill: MonsterSkillDef, targets: Combatant[],
  rng: SimpleRNG, logs: string[],
  allies?: Combatant[],
  onDamageToCaster?: (amount: number, from: Combatant) => void,
  damageTakenMult?: (target: Combatant) => number,
): void {
  for (const target of targets) {
    if (target.hp <= 0) continue;
    // 母神之拥等机制按「施放前已携带」判定，本次新挂上的不计
    const hadBleedOrPoison = hasStatus(target, "bleed") || hasStatus(target, "poison");
    if (skill.damage) {
      let isMag = skill.damage.includes("mag*");
      let mult = parseFloat(skill.damage.split("*")[1]) || 1;
      if (skill.special === "chaos_bolt") {
        isMag = rng.next() < 0.5;               // 随机物理/精神
        mult = 0.8 + rng.next() * 0.5;          // 0.8~1.3 浮动
      }
      if (checkDodge(effAgi(target), rng)) {
        logs.push(`${target.name} 闪避了 ${enemy.name} 的 ${skill.name}！`);
      } else {
        const def = skill.trueDamage ? 0 : (isMag ? effMdef(target) : effDef(target));
        let damage = Math.max(1, Math.floor((isMag ? effMag(enemy) : effAtk(enemy)) * mult) - def);
        damage = rollDamage(damage, rng);
        if (damageTakenMult) damage = Math.max(1, Math.floor(damage * damageTakenMult(target)));
        damage = applyPlayerDefense(target, damage, logs, rng, enemy.name);
        if (damage > 0) {
          target.hp = Math.max(0, target.hp - damage);
          logs.push(`${enemy.name} 使用了 ${skill.name}，对 ${target.name} 造成 ${damage} 点${skill.trueDamage ? "真实" : ""}伤害！`);
          // 反伤词条
          const rm = modsOf(target);
          if (rm.reflect) {
            const refl = Math.floor(damage * (rm.reflect as number) / 100);
            if (refl > 0) {
              enemy.hp = Math.max(0, enemy.hp - refl);
              logs.push(`荆棘反伤：${enemy.name} 受到 ${refl} 点反弹伤害！`);
              onDamageToCaster?.(refl, target);
              if (enemy.hp <= 0) logs.push(`${enemy.name} 被反弹击败了！`);
            }
          }
          if (target.hp <= 0) logs.push(`${target.name} 倒下了！`);
        }
      }
    }
    if (target.hp <= 0) continue;

    // ─── 多状态判定（cascade=递进：前一条未命中才判定下一条；chaos_bolt=随机抽一条）───
    let entries: MonsterStatusEntry[] = skill.statuses || (skill.status ? [skill.status] : []);
    if (skill.special === "chaos_bolt" && entries.length > 0) {
      entries = [entries[Math.floor(rng.next() * entries.length)]];
    }
    for (const entry of entries) {
      const applied = applyMonsterStatusEntry(target, entry, enemy, rng, logs, skill.name);
      if (skill.cascade && applied) break;
    }

    // ─── 条件追加（窥见真理：目标已有恐惧→附加诅咒）───
    if (skill.bonusStatus && hasStatus(target, skill.bonusStatus.requires)) {
      applyMonsterStatusEntry(
        target, { id: skill.bonusStatus.id, chance: 1, turns: skill.bonusStatus.turns },
        enemy, rng, logs, skill.name,
      );
    }

    // ─── 特殊机制 ───
    switch (skill.special) {
      case "spread_debuff": {
        // 门之引渡：复制目标身上一个精神负面给随机队友（单人无队友则失效）
        const mental = (target.statuses || []).filter((s) => s.kind === "mental" && !s.id.startsWith("buff_"));
        const others = (allies || []).filter((a) => a !== target && a.hp > 0);
        if (mental.length > 0 && others.length > 0) {
          const picked = mental[Math.floor(rng.next() * mental.length)];
          const dest = others[Math.floor(rng.next() * others.length)];
          dest.statuses = (dest.statuses || []).filter((s) => s.id !== picked.id);
          dest.statuses.push({ ...picked, data: picked.data ? { ...picked.data } : undefined });
          logs.push(`${enemy.name} 打开了传送门：${target.name} 的「${picked.name}」被引渡到了 ${dest.name} 身上！`);
        }
        break;
      }
      case "charm_strike": {
        // 假面蛊惑：魅惑成功时目标立刻普攻一名随机队友
        if (hasStatus(target, "charm")) {
          const others = (allies || []).filter((a) => a !== target && a.hp > 0);
          if (others.length > 0) {
            const dest = others[Math.floor(rng.next() * others.length)];
            const dmg = Math.max(1, effAtk(target) - effDef(dest));
            dest.hp = Math.max(0, dest.hp - dmg);
            logs.push(`${target.name} 被魅惑所控，转身攻击了 ${dest.name}，造成 ${dmg} 点伤害！`);
            if (dest.hp <= 0) logs.push(`${dest.name} 倒下了！`);
          }
        }
        break;
      }
      case "refresh_dot": {
        // 血肉畸变：刷新目标流血/中毒持续时间
        let refreshed = false;
        for (const s of target.statuses || []) {
          if ((s.id === "bleed" || s.id === "poison") && s.turns < 3) { s.turns = 3; refreshed = true; }
        }
        if (refreshed) logs.push(`${target.name} 身上的流血/中毒被畸变之力重新激活了！`);
        break;
      }
      case "embrace": {
        // 母神之拥：施放前已带流血/中毒的目标追加诅咒侵蚀 DoT
        if (hadBleedOrPoison) {
          applyMonsterStatusEntry(
            target, { id: "dot", name: "母神侵蚀", chance: 1, turns: 3, dotDmg: "mag*0.25" },
            enemy, rng, logs, skill.name,
          );
        }
        break;
      }
    }
  }
}

/** 回合开始时的状态结算；返回 true = 本回合无法行动 */
export function processStatuses(c: Combatant, rng: SimpleRNG, logs: string[], isPlayerSide: boolean): boolean {
  if (!c.statuses || c.statuses.length === 0) return false;
  let skip = false;
  const who = isPlayerSide ? "你" : c.name;
  for (const s of c.statuses) {
    switch (s.id) {
      case "bleed": {
        const dot = Math.max(1, Math.floor(c.maxHp * 0.03));
        c.hp = Math.max(0, c.hp - dot);
        logs.push(`${who} 因流血损失了 ${dot} 点生命。`);
        break;
      }
      case "poison": {
        const dot = Math.max(1, Math.floor(c.maxHp * 0.025));
        c.hp = Math.max(0, c.hp - dot);
        logs.push(`${who} 受到毒素侵蚀，损失 ${dot} 点生命。`);
        break;
      }
      case "stun":
        logs.push(`${who} 眩晕中，无法行动！`);
        skip = true;
        break;
      case "fear":
        if (rng.next() < 0.5) { logs.push(`${who} 被恐惧笼罩，动弹不得！`); skip = true; }
        break;
      case "charm":
        if (rng.next() < 0.5) { logs.push(`${who} 被魅惑了，失去了理智！`); skip = true; }
        break;
    }
    // 通用 DoT（腐蚀术/痛苦诅咒等，id 以 dot_ 开头，data.dotDmg 为每回合伤害）
    if (s.id.startsWith("dot_") && s.data?.dotDmg) {
      const dot = Math.max(1, Math.floor(s.data.dotDmg));
      c.hp = Math.max(0, c.hp - dot);
      logs.push(`${who} 受到「${s.name}」持续伤害，损失 ${dot} 点生命。`);
      if (c.hp <= 0) logs.push(`${isPlayerSide ? "你" : c.name} 倒下了！`);
    }
    // 通用再生（怪物自我增益等，data.regen 为每回合恢复的最大生命百分比）
    if (s.data?.regen && c.hp > 0) {
      const heal = Math.max(1, Math.floor(c.maxHp * s.data.regen));
      const healed = Math.min(c.maxHp, c.hp + heal) - c.hp;
      if (healed > 0) {
        c.hp += healed;
        logs.push(`${who} 的「${s.name}」恢复了 ${healed} 点生命。`);
      }
    }
    s.turns -= 1;
  }
  c.statuses = c.statuses.filter((s) => {
    if (s.turns <= 0) { logs.push(`${who} 的${s.name}状态解除了。`); return false; }
    return true;
  });
  return skip;
}

// 受异常影响的实际属性
const effAtk = (c: Combatant) => {
  let v = Math.floor(c.atk * (1 + pctOf(c, "atkPct")));
  v += statusSum(c, "atkBuff");
  if (hasStatus(c, "cripple")) v = Math.floor(v * 0.7);
  if (hasStatus(c, "curse")) v = Math.floor(v * 0.8);
  return Math.max(1, v - statusSum(c, "atkDown"));
};
const effMag = (c: Combatant) => {
  let v = Math.floor(c.mag * (1 + pctOf(c, "magPct")));
  v = Math.floor(v * (1 + statusSum(c, "magMult")));
  if (hasStatus(c, "curse")) v = Math.floor(v * 0.8);
  return Math.max(1, v);
};
const effAgi = (c: Combatant) => (hasStatus(c, "slow") ? Math.floor(c.agi * 0.5) : c.agi);

export interface DropResult {
  itemId: string; name: string; type: string; quantity: number; quality: string;
  /** 装备随机实例：浮动后主属性+词条合并值 */
  stats?: Record<string, number>;
  /** 装备随机实例：仅副词条 */
  affixes?: Record<string, number>;
}

/** 装备类掉落生成随机实例（品质重roll、主属性浮动、随机词条）；支持 "equipment:{tier}" 令牌 */
export function rollEquipmentDrop(drop: DropResult, rng: () => number): DropResult {
  if (drop.type !== "equipment") return drop;
  let base = drop.itemId.startsWith("equipment:")
    ? (() => {
        const tier = Number(drop.itemId.split(":")[1]);
        const pool = getItems().filter((i) => i.type === "equipment" && i.setTier === tier);
        return pool.length > 0 ? pool[Math.floor(rng() * pool.length)] : undefined;
      })()
    : getItemById(drop.itemId);
  if (!base) return drop;
  const rolled = rollEquipmentInstance(base, rng);
  return {
    ...drop,
    itemId: base.id,
    name: rolled.displayName,
    quality: rolled.quality,
    stats: rolled.stats,
    affixes: rolled.affixes,
  };
}

/** Boss 必掉装备：按层数决定套装阶级 */
function bossGuaranteedDrop(layer: number, rng: () => number): DropResult {
  const tier = layer >= 70 ? 6 : layer >= 55 ? 5 : layer >= 40 ? 4 : layer >= 25 ? 3 : layer >= 12 ? 2 : 1; // 深渊玩法装备掉落封顶 6 阶
  return rollEquipmentDrop({
    itemId: `equipment:${tier}`, name: "装备", type: "equipment",
    quantity: 1, quality: "rare",
  }, rng);
}

export function resolveCombat(
  player: Combatant,
  enemies: Combatant[],
  action: CombatAction,
  turnSeed: number,
  options?: {
    layer?: number;
    enemyDropTables?: Array<{
      enemyId: string;
      dropTable?: Array<{
        itemId: string; name: string; type: string; chance: number;
        quantityMin: number; quantityMax: number; quality: string; minLayer?: number;
      }>;
    }>;
    /** 组队副本：跳过敌方回合（BOSS 行动由 raid-service 按站位规则统一结算） */
    skipEnemies?: boolean;
    /** 地区掉落加成倍率（黎明要塞等），默认 1 */
    dropMult?: number;
    /** 组队副本：跳过掉落 roll（奖励由 raid-service 按成员独立结算） */
    skipDrops?: boolean;
  }
): { logs: string[]; player: Combatant; enemies: Combatant[]; ended: boolean; victory: boolean; fled: boolean; drops: DropResult[] } {
  const rng = new SimpleRNG(turnSeed);
  const logs: string[] = [];
  let ended = false;
  let victory = false;
  let fled = false;
  let drops: DropResult[] = [];

  // ═══ 玩家回合开始：状态结算 + 体质/意志回复 ═══
  const playerSkipped = processStatuses(player, rng, logs, true);
  if (player.hp <= 0) {
    logs.push("你被击败了...");
    return { logs, player, enemies, ended: true, victory: false, fled, drops };
  }
  const regenHp = hpRegen(player);
  const regenMp = mpRegen(player);
  if (regenHp > 0) player.hp = Math.min(player.maxHp, player.hp + regenHp);
  if (regenMp > 0) player.mp = Math.min(player.maxMp, player.mp + regenMp);

  // 技能冷却每回合递减
  if (player.cooldowns) {
    for (const k of Object.keys(player.cooldowns)) {
      player.cooldowns[k] = Math.max(0, player.cooldowns[k] - 1);
      if (player.cooldowns[k] === 0) delete player.cooldowns[k];
    }
  }

  // Player turn
  if (!playerSkipped) {
    // 混乱：50% 攻击自己
    const confused = hasStatus(player, "confusion") && rng.next() < 0.5;
    if (confused) {
      const selfDmg = Math.max(1, Math.floor(effAtk(player) * 0.5));
      player.hp = Math.max(0, player.hp - selfDmg);
      logs.push(`你在混乱中打了自己，受到 ${selfDmg} 点伤害！`);
      if (player.hp <= 0) {
        logs.push("你被击败了...");
        return { logs, player, enemies, ended: true, victory: false, fled, drops };
      }
    } else {
      switch (action.type) {
        case "attack": {
          const target = enemies.find((e) => (e.uid ?? e.id) === action.targetId && e.hp > 0);
          if (!target) break;

          if (checkDodge(effAgi(target), rng)) {
            logs.push(`${target.name} 闪避了你的攻击！`);
            break;
          }

          let damage = effAtk(player) - effDef(target);
          damage = Math.max(1, damage);
          const m = modsOf(player);
          if (m.elemDmg) damage += Math.floor(m.elemDmg); // 附加元素伤害词条
          const affixCrit = (m.critRate || 0) > 0 && rng.next() < (m.critRate as number) / 100;
          const isCrit = checkCrit(player.luk, rng) || affixCrit;
          if (isCrit) {
            damage = Math.floor(damage * (1.5 + (m.critDmg || 0) / 100));
            logs.push(`暴击！你对 ${target.name} 造成了 ${damage} 点伤害！`);
          } else {
            logs.push(`你对 ${target.name} 造成了 ${damage} 点伤害。`);
          }
          target.hp = Math.max(0, target.hp - damage);
          // 吸血词条
          if (m.lifesteal) {
            const heal = Math.floor(damage * (m.lifesteal as number) / 100);
            if (heal > 0) {
              player.hp = Math.min(player.maxHp, player.hp + heal);
              logs.push(`吸血效果恢复了你 ${heal} 点生命。`);
            }
          }
          // 连击词条：仅普通攻击触发，追加一次 60% 伤害的攻击；不暴击、不连锁、不重复吸血
          const comboRate = Math.min(30, (m.comboRate as number) || 0);
          if (target.hp > 0 && comboRate > 0 && rng.next() < comboRate / 100) {
            const extra = Math.max(1, Math.floor((effAtk(player) - effDef(target)) * 0.6));
            target.hp = Math.max(0, target.hp - extra);
            logs.push(`连击！你追加了一次攻击，对 ${target.name} 造成 ${extra} 点伤害。`);
          }
          if (target.hp <= 0) logs.push(`${target.name} 被击败了！`);
          break;
        }
        case "skill": {
          // 痴愚：50% 概率施放失败（精神系异常，吃意志抗性）
          const idiocyProc = !hasStatus(player, "silence") && hasStatus(player, "idiocy") && rng.next() < 0.5;
          if (hasStatus(player, "silence") || idiocyProc) {
            logs.push(hasStatus(player, "silence")
              ? "你处于沉默状态，无法施放技能！改为普通攻击。"
              : "痴愚发作，你忘记了咒文！改为普通攻击。");
            const target = enemies.find((e) => (e.uid ?? e.id) === action.targetId && e.hp > 0);
            if (target) {
              if (checkDodge(effAgi(target), rng)) {
                logs.push(`${target.name} 闪避了你的攻击！`);
              } else {
                const damage = Math.max(1, effAtk(player) - effDef(target));
                target.hp = Math.max(0, target.hp - damage);
                logs.push(`你对 ${target.name} 造成了 ${damage} 点伤害。`);
                if (target.hp <= 0) logs.push(`${target.name} 被击败了！`);
              }
            }
            break;
          }
          const skillId = action.skillId || "";
          const skillConfig = getSkillById(skillId);
          // 熟练度：等级加成伤害/治疗、降低 MP 消耗
          const masteryCfg = getSkillMasteryConfig();
          const mLvl = skillConfig ? Math.min(masteryCfg.maxLevel, Math.max(1, player.mastery?.[skillId] ?? 1)) : 1;
          const perLv = skillConfig ? getSkillPerLevel(skillId) : {};
          const dmgLvMult = 1 + (perLv.damagePct || 0) * (mLvl - 1);
          const healLvMult = 1 + ((perLv.healPct ?? perLv.damagePct) || 0) * (mLvl - 1);
          const effMpCost = skillConfig ? Math.max(1, Math.round(skillConfig.mpCost * (1 + (perLv.mpCostPct || 0) * (mLvl - 1)))) : 0;
          const lvTag = mLvl > 1 ? ` Lv.${mLvl}` : "";
          // 冷却校验：冷却中的技能自动降级为普通攻击
          const cdLeft = player.cooldowns?.[skillId] || 0;
          const usable = skillConfig && player.mp >= effMpCost && cdLeft <= 0;
          if (skillConfig && !usable && cdLeft > 0) {
            logs.push(`${skillConfig.name} 冷却中（剩余 ${cdLeft} 回合），改为普通攻击。`);
          }
          if (skillConfig && usable) {
            player.mp -= effMpCost;
            // 累计熟练度施放次数（结算时统一写入存档）
            player.masteryCasts = player.masteryCasts || {};
            player.masteryCasts[skillId] = (player.masteryCasts[skillId] || 0) + 1;
            // 进入冷却
            const cd = (skillConfig as { cooldown?: number }).cooldown || 0;
            if (cd > 0) {
              player.cooldowns = player.cooldowns || {};
              player.cooldowns[skillId] = cd;
            }
            const effect = skillConfig.effect as Record<string, unknown>;
            const target = enemies.find((e) => (e.uid ?? e.id) === action.targetId && e.hp > 0)
              || enemies.find((e) => e.hp > 0);
            const sm = modsOf(player);

            // ─── 伤害（支持 AOE / 多段 / 无视防御 / 穿透）───
            if (effect.damage) {
              const dmgStr = effect.damage as string;
              const isMag = dmgStr.includes("mag*");
              const mult = parseFloat(dmgStr.split("*")[1]);
              const aoe = !!effect.aoe;
              const hits = (effect.hits as number) || 1;
              const targets = aoe ? enemies.filter((e) => e.hp > 0) : target ? [target] : [];
              for (const t of targets) {
                for (let h = 0; h < hits; h++) {
                  if (t.hp <= 0) break;
                  let def = isMag ? effMdef(t) : effDef(t);
                  if (effect.ignoreDef) def = 0;
                  else if (effect.defPenetration) def = Math.floor(def * (1 - (effect.defPenetration as number)));
                  let damage = Math.floor((isMag ? effMag(player) : effAtk(player)) * mult * dmgLvMult) - def;
                  damage = Math.max(1, damage);
                  const elMult = getElementMultiplier(skillConfig.element, t.element);
                  if (elMult !== 1) {
                    damage = Math.floor(damage * elMult);
                    logs.push(elMult > 1 ? `属性克制！` : `属性被克制...`);
                  }
                  // 技能暴击（吃词条暴击率；背刺等 critDamage 提升暴击倍率）
                  const critBuff = statusSum(player, "critBuff");
                  const critChance = (sm.critRate || 0) / 100 + critBuff + player.luk * 0.002;
                  const isCrit = rng.next() < critChance;
                  if (isCrit) damage = Math.floor(damage * ((effect.critDamage as number) || (1.5 + (sm.critDmg || 0) / 100)));
                  if (sm.elemDmg) damage += Math.floor(sm.elemDmg);
                  t.hp = Math.max(0, t.hp - damage);
                  logs.push(`你施放了 ${skillConfig.name}${lvTag}${aoe ? "（群攻）" : ""}，对 ${t.name} 造成 ${damage} 点伤害${isCrit ? "（暴击）" : ""}。`);
                  // 吸血（词条 + 技能自身 lifesteal）
                  const ls = ((sm.lifesteal || 0) as number) / 100 + ((effect.lifesteal as number) || 0);
                  if (ls > 0) {
                    const heal = Math.floor(damage * ls);
                    if (heal > 0) {
                      player.hp = Math.min(player.maxHp, player.hp + heal);
                      logs.push(`吸血效果恢复了你 ${heal} 点生命。`);
                    }
                  }
                  if (t.hp <= 0) logs.push(`${t.name} 被击败了！`);
                }
              }
            }

            // ─── 治疗（固定 / 百分比）───
            if (effect.heal || effect.healPercent) {
              let heal = 0;
              if (effect.healPercent) heal = Math.floor(player.maxHp * (effect.healPercent as number));
              else {
                const healStr = effect.heal as string;
                heal = healStr.includes("mag*") ? Math.floor(effMag(player) * parseFloat(healStr.split("*")[1]))
                  : healStr.includes("atk*") ? Math.floor(effAtk(player) * parseFloat(healStr.split("*")[1]))
                  : parseInt(healStr);
              }
              heal = Math.floor(heal * healLvMult);
              player.hp = Math.min(player.maxHp, player.hp + heal);
              logs.push(`你施放了 ${skillConfig.name}${lvTag}，恢复了 ${heal} 点生命。`);
            }

            // ─── 增益（buff，作为状态挂在玩家身上）───
            {
              const data: Record<string, number> = {};
              if (effect.atkBuff) data.atkBuff = effect.atkBuff as number;
              if (effect.defBuff) data.defBuff = effect.defBuff as number;
              if (effect.magMultiplier) data.magMult = (effect.magMultiplier as number) - 1;
              if (effect.defMultiplier) data.defMult = (effect.defMultiplier as number) - 1;
              if (effect.critChanceBuff) data.critBuff = effect.critChanceBuff as number;
              if (effect.dodgeBuff) data.dodge = effect.dodgeBuff as number;
              if (effect.shield) data.shield = Math.max(1, Math.floor(effMag(player)));
              const dur = (effect.buffDuration as number) || (effect.duration as number) || 0;
              if (Object.keys(data).length > 0 && dur > 0) {
                const bid = `buff_${skillId}`;
                player.statuses = (player.statuses || []).filter((s) => s.id !== bid);
                player.statuses.push({ id: bid, name: skillConfig.name, kind: "mental", turns: dur, data });
                logs.push(`你获得了「${skillConfig.name}」增益，持续 ${dur} 回合。`);
              }
            }

            // ─── DoT（腐蚀/痛苦诅咒等）───
            if (effect.dotDamage && target && target.hp > 0) {
              const dStr = effect.dotDamage as string;
              const base = dStr.includes("mag*") ? effMag(player) : effAtk(player);
              const dotDmg = Math.max(1, Math.floor(base * parseFloat(dStr.split("*")[1]) * dmgLvMult));
              const dur = (effect.dotDuration as number) || 3;
              const did = `dot_${skillId}`;
              target.statuses = (target.statuses || []).filter((s) => s.id !== did);
              target.statuses.push({ id: did, name: skillConfig.name, kind: "physical", turns: dur, data: { dotDmg } });
              logs.push(`${target.name} 受到「${skillConfig.name}」持续伤害效果，每回合 ${dotDmg} 点，持续 ${dur} 回合。`);
            }

            // ─── 减益（削弱敌方攻/防）───
            if ((effect.atkDebuff || effect.defDebuff) && target && target.hp > 0) {
              const data: Record<string, number> = {};
              if (effect.atkDebuff) data.atkDown = effect.atkDebuff as number;
              if (effect.defDebuff) data.defDown = effect.defDebuff as number;
              const dur = (effect.debuffDuration as number) || 2;
              const bid = `debuff_${skillId}`;
              target.statuses = (target.statuses || []).filter((s) => s.id !== bid);
              target.statuses.push({ id: bid, name: skillConfig.name, kind: "mental", turns: dur, data });
              logs.push(`${target.name} 被「${skillConfig.name}」削弱，持续 ${dur} 回合。`);
            }

            // ─── 驱散（移除自身减益/异常）───
            if (effect.dispel) {
              const before = (player.statuses || []).length;
              player.statuses = (player.statuses || []).filter((s) => s.id.startsWith("buff_"));
              logs.push(before > player.statuses.length ? `你驱散了身上的负面状态！` : `没有可驱散的状态。`);
            }

            // ─── 附毒（伤害后置毒）───
            if (effect.poisonDamage && target && target.hp > 0) {
              const pStr = effect.poisonDamage as string;
              const base = pStr.includes("mag*") ? effMag(player) : effAtk(player);
              const dotDmg = Math.max(1, Math.floor(base * parseFloat(pStr.split("*")[1]) * dmgLvMult));
              const dur = (effect.poisonDuration as number) || 3;
              const did = `dot_${skillId}_poison`;
              target.statuses = (target.statuses || []).filter((s) => s.id !== did);
              target.statuses.push({ id: did, name: "剧毒", kind: "physical", turns: dur, data: { dotDmg } });
              logs.push(`${target.name} 中了剧毒，每回合损失 ${dotDmg} 点生命，持续 ${dur} 回合。`);
            }

            // ─── 冻结 → 眩晕 ───
            if (effect.freezeChance && target && target.hp > 0) {
              tryApplyStatus(target, "stun", effect.freezeChance as number, (effect.freezeDuration as number) ?? 1, rng, logs, skillConfig.name);
            }
            // ─── 陷阱缠绕 → 减速 + 即时伤害 ───
            if (effect.root && target && target.hp > 0) {
              tryApplyStatus(target, "slow", 1, 2, rng, logs, skillConfig.name);
              if (effect.trapDamage) {
                const tStr = effect.trapDamage as string;
                const base = tStr.includes("mag*") ? effMag(player) : effAtk(player);
                const td = Math.max(1, Math.floor(base * parseFloat(tStr.split("*")[1]) * dmgLvMult) - effDef(target));
                target.hp = Math.max(0, target.hp - td);
                logs.push(`陷阱对 ${target.name} 造成 ${td} 点伤害。`);
                if (target.hp <= 0) logs.push(`${target.name} 被击败了！`);
              }
            }

            // ─── 技能附带异常（盾击 stunChance/stunDuration 等旧格式也兼容）───
            if (effect.status && target && target.hp > 0) {
              const st = effect.status as { id: string; chance: number; turns?: number };
              tryApplyStatus(target, st.id, st.chance, st.turns ?? 2, rng, logs, skillConfig.name);
            }
            if (effect.stunChance && target && target.hp > 0) {
              tryApplyStatus(target, "stun", effect.stunChance as number, (effect.stunDuration as number) ?? 1, rng, logs, skillConfig.name);
            }
            break;
          }
          // 技能不可用（冷却/蓝不足）→ 降级为普攻
          {
            const target = enemies.find((e) => (e.uid ?? e.id) === action.targetId && e.hp > 0);
            if (target) {
              if (checkDodge(effAgi(target), rng)) {
                logs.push(`${target.name} 闪避了你的攻击！`);
              } else {
                const damage = Math.max(1, effAtk(player) - effDef(target));
                target.hp = Math.max(0, target.hp - damage);
                logs.push(`你对 ${target.name} 造成了 ${damage} 点伤害。`);
                if (target.hp <= 0) logs.push(`${target.name} 被击败了！`);
              }
            }
          }
          break;
        }
        case "defend": {
          logs.push("你进入防御姿态，下回合受到的伤害减半。");
          break;
        }
        case "flee": {
          const fleeChance = 0.3 + (effAgi(player) - Math.max(...enemies.map((e) => effAgi(e)))) * 0.02;
          if (rng.next() < Math.min(fleeChance, 0.8)) {
            logs.push("你成功逃跑了！");
            fled = true;
            ended = true;
          } else {
            logs.push("逃跑失败！");
          }
          break;
        }
      }
    }
  }

  // Check victory
  if (!ended && enemies.every((e) => e.hp <= 0)) {
    logs.push("战斗胜利！所有敌人都被击败了。");
    victory = true;
    ended = true;

    // Generate drops from defeated enemies（幸运提升掉落率和货币数量）
    const layer = options?.layer || 1;
    if (!options?.skipDrops) {
    const luckDropBoost = (1 + player.luk * 0.01) * (options?.dropMult || 1);
    const luckGoldBoost = 1 + player.luk * 0.02;
    for (const enemy of enemies) {
      if (enemy.hp <= 0) {
        const enemyDrop = options?.enemyDropTables?.find((ed) => ed.enemyId === enemy.id);
        if (enemyDrop?.dropTable) {
          for (const drop of enemyDrop.dropTable) {
            if (drop.minLayer && layer < drop.minLayer) continue;
            if (rng.next() * 100 < drop.chance * luckDropBoost * 0.5) { // 掉落率减半
              let qty = drop.quantityMin + Math.floor(rng.next() * (drop.quantityMax - drop.quantityMin + 1));
              if (drop.type === "currency") qty = Math.floor(qty * luckGoldBoost);
              drops.push(rollEquipmentDrop({
                itemId: drop.itemId, name: drop.name, type: drop.type,
                quantity: qty, quality: drop.quality,
              }, () => rng.next()));
            }
          }
        }
        const globalDrops = rollDrops(enemy.id, layer, () => rng.next(), options?.dropMult || 1);
        drops.push(...globalDrops.map((d) => rollEquipmentDrop(d, () => rng.next())));
        // Boss 必掉一件装备
        if (enemy.id.startsWith("boss_")) {
          drops.push(bossGuaranteedDrop(layer, () => rng.next()));
        }
      }
    }

    if (drops.length > 0) {
      logs.push(`获得掉落: ${drops.map((d) => `${d.name}×${d.quantity}`).join(", ")}`);
    }
    }
  }

  // Enemy turns
  if (!ended && !options?.skipEnemies) {
    for (const enemy of enemies) {
      if (enemy.hp <= 0) continue;

      // 敌人回合开始：状态结算
      const enemySkipped = processStatuses(enemy, rng, logs, false);
      if (enemy.hp <= 0) {
        logs.push(`${enemy.name} 倒下了！`);
        continue;
      }
      if (enemySkipped) continue;

      // 混乱的敌人 50% 攻击同伴/自己
      if (hasStatus(enemy, "confusion") && rng.next() < 0.5) {
        const selfDmg = Math.max(1, Math.floor(effAtk(enemy) * 0.5));
        enemy.hp = Math.max(0, enemy.hp - selfDmg);
        logs.push(`${enemy.name} 在混乱中攻击了自己，受到 ${selfDmg} 点伤害！`);
        if (enemy.hp <= 0) logs.push(`${enemy.name} 被击败了！`);
        continue;
      }

      // 怪物技能冷却递减（与玩家同机制）
      if (enemy.cooldowns) {
        for (const k of Object.keys(enemy.cooldowns)) {
          enemy.cooldowns[k] = Math.max(0, enemy.cooldowns[k] - 1);
          if (enemy.cooldowns[k] === 0) delete enemy.cooldowns[k];
        }
      }

      // 光环：每回合自动结算微量伤害/状态判定（无名之笛等被动）
      const aura = getEnemyById(enemy.id)?.aura;
      if (aura && enemy.hp > 0) {
        if (aura.damage) {
          const isMag = aura.damage.includes("mag*");
          const mult = parseFloat(aura.damage.split("*")[1]) || 0.2;
          const aDmg = Math.max(1, Math.floor((isMag ? effMag(enemy) : effAtk(enemy)) * mult) - (isMag ? effMdef(player) : effDef(player)));
          player.hp = Math.max(0, player.hp - aDmg);
          logs.push(`${enemy.name} 的光环侵蚀着你，损失 ${aDmg} 点生命。`);
          if (player.hp <= 0) {
            logs.push("你被击败了...");
            ended = true;
            break;
          }
        }
        if (aura.status) {
          tryApplyStatus(player, aura.status.id, aura.status.chance, aura.status.turns ?? 1, rng, logs, enemy.name);
        }
      }

      // 敌人技能：35% 概率使用（有配置时），否则普攻；冷却中/已生效的自我增益不可用
      const usableSkills = (enemy.skills || [])
        .map((sid) => getMonsterSkillById(sid))
        .filter((s): s is NonNullable<typeof s> => !!s)
        .filter((s) => !s.cooldown || !(enemy.cooldowns?.[s.id] > 0))
        .filter((s) => !s.selfBuff || !hasStatus(enemy, `buff_${s.id}`));
      let skill = usableSkills.length > 0 && rng.next() < 0.35
        ? usableSkills[Math.floor(rng.next() * usableSkills.length)]
        : null;
      // 痴愚：50% 概率技能施放失败，降为普攻
      if (skill && hasStatus(enemy, "idiocy") && rng.next() < 0.5) {
        logs.push(`${enemy.name} 因痴愚忘记了如何施放技能！`);
        skill = null;
      }

      if (skill?.selfBuff) {
        // 自我增益：按释放时实际属性折算为状态负载，持续若干回合
        const sb = skill.selfBuff;
        const data: Record<string, number> = {};
        if (sb.atkBuffPct) data.atkBuff = Math.max(1, Math.floor(effAtk(enemy) * sb.atkBuffPct));
        if (sb.defBuffPct) data.defBuff = Math.max(1, Math.floor(effDef(enemy) * sb.defBuffPct));
        if (sb.magBuffPct) data.magMult = sb.magBuffPct;
        if (sb.regenPct) data.regen = sb.regenPct;
        enemy.statuses = (enemy.statuses || []).filter((s) => s.id !== `buff_${skill.id}`);
        enemy.statuses.push({ id: `buff_${skill.id}`, name: skill.name, kind: "mental", turns: sb.turns, data });
        const parts: string[] = [];
        if (sb.atkBuffPct) parts.push(`攻击提升 ${Math.round(sb.atkBuffPct * 100)}%`);
        if (sb.defBuffPct) parts.push(`防御提升 ${Math.round(sb.defBuffPct * 100)}%`);
        if (sb.magBuffPct) parts.push(`魔力提升 ${Math.round(sb.magBuffPct * 100)}%`);
        if (sb.regenPct) parts.push(`每回合恢复 ${Math.round(sb.regenPct * 100)}% 生命`);
        logs.push(`${enemy.name} 使用了 ${skill.name}：${parts.join("、")}，持续 ${sb.turns} 回合！`);
        if (skill.cooldown) {
          enemy.cooldowns = enemy.cooldowns || {};
          enemy.cooldowns[skill.id] = skill.cooldown;
        }
      } else if (skill) {
        // 统一执行器：伤害/真实伤害/多状态判定/特殊机制（单人目标即玩家）
        execMonsterSkill(enemy, skill, [player], rng, logs);
        // 进入冷却
        if (skill.cooldown) {
          enemy.cooldowns = enemy.cooldowns || {};
          enemy.cooldowns[skill.id] = skill.cooldown;
        }
      } else {
        if (checkDodge(effAgi(player), rng)) {
          logs.push(`你闪避了 ${enemy.name} 的攻击！`);
          continue;
        }
        let damage = effAtk(enemy) - effDef(player);
        damage = Math.max(1, rollDamage(damage, rng));
        damage = applyPlayerDefense(player, damage, logs, rng, enemy.name);
        if (damage <= 0) continue;
        player.hp = Math.max(0, player.hp - damage);
        logs.push(`${enemy.name} 对你造成了 ${damage} 点伤害。`);
        // 反伤词条
        const rm2 = modsOf(player);
        if (rm2.reflect) {
          const refl = Math.floor(damage * (rm2.reflect as number) / 100);
          if (refl > 0) {
            enemy.hp = Math.max(0, enemy.hp - refl);
            logs.push(`荆棘反伤：${enemy.name} 受到 ${refl} 点反弹伤害！`);
            if (enemy.hp <= 0) logs.push(`${enemy.name} 被反弹击败了！`);
          }
        }
      }

      if (player.hp <= 0) {
        logs.push("你被击败了...");
        ended = true;
        break;
      }
    }
  }

  return { logs, player, enemies, ended, victory, fled, drops };
}
