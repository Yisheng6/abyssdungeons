/**
 * Equipment Generation Service（装备随机生成）
 *
 * 装备掉落时调用，生成随机实例：
 * 1. 品质按 itemQualities.dropWeight 权重重新随机
 * 2. 主属性在基础值上 ±10%~20% 浮动
 * 3. 副词条（借鉴 PoE / 暗黑）：数量上限按品质封顶（普通0 / 精良2 / 稀有3 / 史诗4 / 传说5 / 神话6），
 *    按权重抽取不重复词条；固定值词条随套装阶级成长，所有词条数值再乘品质倍率（品质越高 roll 越高）
 * 4. 装备名保持原名，不再拼接前缀
 */

import { getConfigSync } from "./config-service";
import { AFFIX_POOL, roundAffixValue } from "../../src/lib/affixes";

interface QualityDef {
  id: string; name: string; extraStatsMin: number; extraStatsMax: number; dropWeight: number;
}

export interface RolledEquipment {
  quality: string;
  /** 主属性（浮动后）+ 副词条合并后的总属性 */
  stats: Record<string, number>;
  /** 仅副词条（用于展示区分） */
  affixes: Record<string, number>;
  /** 显示名（即装备原名） */
  displayName: string;
}

/** 词条池与取整规则统一复用客户端 src/lib/affixes.ts，避免前后端词条池漂移 */

/** 品质词条数值倍率（品质越高 roll 值越高，类似 PoE 的词缀阶级） */
const QUALITY_MULT: Record<string, number> = {
  common: 1, fine: 1, rare: 1.2, epic: 1.5, legendary: 1.8, mythic: 2.2, eternal: 2.6,
};

function getQualities(): QualityDef[] {
  const data = getConfigSync("items") as { itemQualities?: QualityDef[] };
  return data.itemQualities || [];
}

/**
 * 为装备基础物品生成随机实例。
 * @param base 物品表中的装备（含固定 stats/quality/setTier）
 * @param rng  随机数源（0~1）
 */
export function rollEquipmentInstance(
  base: { id: string; name: string; quality: string; setTier?: number; stats?: Record<string, number> },
  rng: () => number = Math.random
): RolledEquipment {
  const qualities = getQualities();
  const tier = Math.max(1, base.setTier || 1);

  // ─── 1. 品质按权重随机（权重随装备阶级偏移：高阶装备高品质概率大幅提升，但每档品质任何阶级都可能出）───
  const tierBoost = 1 + (tier - 1) * 0.5; // t1=1.0 … t6=3.5
  const effWeight = (qIdx: number, w: number) => w * Math.pow(tierBoost, qIdx);
  const totalWeight = qualities.reduce((s, q, i) => s + effWeight(i, q.dropWeight), 0);
  let r = rng() * totalWeight;
  let quality = qualities[0]?.id || "common";
  for (let i = 0; i < qualities.length; i++) {
    const w = effWeight(i, qualities[i].dropWeight);
    if (r < w) { quality = qualities[i].id; break; }
    r -= w;
  }
  const qDef = qualities.find((q) => q.id === quality);

  // ─── 2. 主属性 ±10%~20% 浮动 ───
  const main: Record<string, number> = {};
  for (const [k, v] of Object.entries(base.stats || {})) {
    main[k] = Math.max(1, Math.round(v * (0.9 + rng() * 0.2)));
  }

  // ─── 3. 副词条：按权重抽取不重复词条，数量 1 ~ 品质上限 ───
  const affixes: Record<string, number> = {};
  const maxAffixes = qDef?.extraStatsMax ?? 0;
  const qMult = QUALITY_MULT[quality] ?? 1;
  if (maxAffixes > 0) {
    const count = 1 + Math.floor(rng() * maxAffixes); // 1 ~ max
    // 词条不重复，且不与主属性重复
    const pool = AFFIX_POOL.filter((a) => !(a.stat in main));
    for (let i = 0; i < count && pool.length > 0; i++) {
      const tw = pool.reduce((s, a) => s + a.weight, 0);
      let wr = rng() * tw;
      let idx = 0;
      for (let j = 0; j < pool.length; j++) {
        if (wr < pool[j].weight) { idx = j; break; }
        wr -= pool[j].weight;
      }
      const a = pool.splice(idx, 1)[0];
      const raw = a.min + rng() * (a.max - a.min);
      affixes[a.stat] = roundAffixValue(a.stat, raw * (a.scaleTier ? tier : 1) * qMult);
    }
  }

  // ─── 4. 合并属性 ───
  const stats = { ...main };
  for (const [k, v] of Object.entries(affixes)) {
    stats[k] = (stats[k] || 0) + v;
  }

  // ─── 5. 装备名保持原名（不再拼接前缀）───
  return { quality, stats, affixes, displayName: base.name };
}
