import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { computeSetBonuses, getSkillInfo, getItemInfo, getEquipRules } from '@/lib/catalog'
import { getSpentTalentPoints, canLearnTalent, getRespecCost, getTalentMods, mergeMods } from '@/lib/talents'
import { QUALITY_MAX_AFFIXES, REFORGE_DIAMOND_COST, getReforgeGoldCost, rollAffixes, extractMainStats, PCT_AFFIX_STATS, applyEnhance } from '@/lib/affixes'

// ─── Types ───

// 升级所需经验：60*level + 1200*level^1.9（计入离线挂机 12h/天，正常游玩约 2-3 个月到 Lv.100）
// 升级经验曲线（镜像服务端 global.json experience.curve：coef=200, power=1.7, midLevel=135, tailPower=5.8）
// 修改服务端配表时必须同步此处
export const getExpNeed = (level: number) =>
  level <= 135
    ? Math.floor(200 * Math.pow(level, 1.7))
    : Math.floor(200 * Math.pow(135, 1.7) * Math.pow(level / 135, 5.8))

export interface Player {
  id: string; name: string; classId: string; level: number
  hp: number; maxHp: number; mp: number; maxMp: number
  atk: number; def: number; mag: number; mdef: number; agi: number; luk: number
  /** 体质：生命上限/少量物防/生命回复/物理异常抵抗 */ con: number
  /** 意志：精神抗性/少量魔防/魔力回复 */ wil: number
  skills: string[]; element: string; exp: number; gold: number
  /** 钻石：付费货币 */ diamonds: number
  /** 职业等阶 1-9 */ tier: number
  /** 所在地区（abyss_town / dawn_fort），影响混乱深渊强度与收益 */ location?: string
  /** 上次地区旅行时间戳（旅行冷却用） */ lastTravelAt?: number
  /** 地牢最深到达层数 */ maxLayer: number
  /** 觉醒次数（≥100 级可觉醒，继承属性并重置等级） */ awakenCount?: number
  /** 觉醒后的重算基准（服务端角色快照回放的起点） */ awakenBase?: Record<string, number>
}

/** 等阶规则（与 game-configs/classes.json 的 tierRules 保持一致，作为离线兜底） */
export const TIER_RULES = {
  maxTier: 9,
  levelReq: [10, 25, 45, 70, 100, 135, 175, 220, 270],
  layerReq: [1, 5, 10, 16, 22, 30, 38, 46, 55],
  goldCost: [0, 800, 1600, 3000, 5000, 8000, 12000, 18000, 26000],
  materialReq: [null, null, null,
    { id: 'soul_shard', name: '灵魂碎片', count: 3 },
    { id: 'soul_shard', name: '灵魂碎片', count: 6 },
    { id: 'ancient_rune', name: '远古符文', count: 3 },
    { id: 'ancient_rune', name: '远古符文', count: 6 },
    { id: 'dragon_scale', name: '龙鳞', count: 3 },
    { id: 'dragon_scale', name: '龙鳞', count: 6 },
  ] as Array<{ id: string; name: string; count: number } | null>,
  rewards: [null, ...Array.from({ length: 8 }, () => ({ pct: 0.08 }))] as Array<Record<string, number> | null>,
}

/** 职业专属晋升材料（6-7阶用 A，8-9阶用 B），下标 = 目标阶 - 1 */
export const CLASS_TIER_MATS: Record<string, Array<{ id: string; name: string; count: number } | null>> = {
  warrior:  [null, null, null, null, null, { id: 'war_blood', name: '战神之血', count: 3 }, { id: 'war_blood', name: '战神之血', count: 6 }, { id: 'war_soul', name: '不灭战魂', count: 3 }, { id: 'war_soul', name: '不灭战魂', count: 6 }],
  mage:     [null, null, null, null, null, { id: 'elemental_crystal', name: '元素魔晶', count: 3 }, { id: 'elemental_crystal', name: '元素魔晶', count: 6 }, { id: 'arcane_essence', name: '奥术之源', count: 3 }, { id: 'arcane_essence', name: '奥术之源', count: 6 }],
  assassin: [null, null, null, null, null, { id: 'shadow_fang', name: '暗影之牙', count: 3 }, { id: 'shadow_fang', name: '暗影之牙', count: 6 }, { id: 'void_soul', name: '虚无之魂', count: 3 }, { id: 'void_soul', name: '虚无之魂', count: 6 }],
  ranger:   [null, null, null, null, null, { id: 'storm_feather', name: '风暴翎羽', count: 3 }, { id: 'storm_feather', name: '风暴翎羽', count: 6 }, { id: 'beast_spirit', name: '万兽之魄', count: 3 }, { id: 'beast_spirit', name: '万兽之魄', count: 6 }],
  priest:   [null, null, null, null, null, { id: 'holy_crystal', name: '圣光结晶', count: 3 }, { id: 'holy_crystal', name: '圣光结晶', count: 6 }, { id: 'divine_grace', name: '神恩之露', count: 3 }, { id: 'divine_grace', name: '神恩之露', count: 6 }],
  warlock:  [null, null, null, null, null, { id: 'demon_horn', name: '恶魔之角', count: 3 }, { id: 'demon_horn', name: '恶魔之角', count: 6 }, { id: 'abyss_core', name: '深渊之核', count: 3 }, { id: 'abyss_core', name: '深渊之核', count: 6 }],
}

export interface Item {
  uid: string; id: string; name: string
  type: 'equipment' | 'consumable' | 'material' | 'currency' | 'skillbook'
  slot?: 'weapon' | 'helmet' | 'armor' | 'leggings' | 'boots' | 'necklace' | 'ring' | 'offhand'
  quality: 'common' | 'fine' | 'rare' | 'epic' | 'legendary' | 'mythic' | 'eternal'
  quantity: number; desc: string; stats?: Record<string, number>
  /** 装备副词条（随机生成，已合并进 stats，此字段用于展示区分） */
  affixes?: Record<string, number>
  /** 已镶嵌的宝石 id 列表（长度 ≤ 孔位数） */
  gems?: string[]
  setId?: string; setTier?: number; value?: number
  effect?: Record<string, unknown>; learnSkillId?: string
  enhanceLevel?: number
}

// ─── 装备强化规则 ───
export const ENHANCE_MAX_LEVEL = 15
/** 索引 = 当前强化等级，值 = 升到下一级的成功率(%) */
export const ENHANCE_SUCCESS_RATES = [100, 100, 100, 90, 90, 80, 75, 70, 60, 50, 45, 40, 35, 30, 25]

/** 强化等级对应的石头类型与数量 */
export function getEnhanceCost(level: number): { stoneId: string; stoneName: string; count: number } {
  if (level < 5) return { stoneId: 'enhance_stone_low', stoneName: '下级强化石', count: level + 1 }
  if (level < 10) return { stoneId: 'enhance_stone_mid', stoneName: '中级强化石', count: level - 4 }
  return { stoneId: 'enhance_stone_high', stoneName: '上级强化石', count: level - 9 }
}

/** 装备孔位数：按品质（普通0 / 精良1 / 稀有1 / 史诗2 / 传说2 / 神话3） */
export function getSocketCount(quality: string): number {
  return { common: 0, fine: 1, rare: 1, epic: 2, legendary: 2, mythic: 3, eternal: 3 }[quality] ?? 0
}

/** 已镶嵌宝石提供的属性 */
export function getGemStats(item: Item): Record<string, number> {
  const out: Record<string, number> = {}
  for (const gid of item.gems || []) {
    const def = getItemInfo(gid)
    for (const [k, v] of Object.entries(def?.stats || {})) {
      out[k] = (out[k] || 0) + (v as number)
    }
  }
  return out
}

/** 强化后的有效属性：每级 +10%（向上取整）；镶嵌宝石属性在最后平加（不受强化加成） */
/** 等阶缩减：装备阶级高于角色等阶时，基础属性按比例解锁（等阶追平后 100%） */
export function getEquipTierScale(item: { setTier?: number }, playerTier: number): number {
  const st = item.setTier || 1
  if (st <= playerTier) return 1
  return Math.max(0.05, playerTier / st)
}

/** 装备需求等级：T1 无要求，T2 起对应等阶解锁等级（levelReq[setTier-2]） */
export function getEquipReqLevel(item: { setTier?: number }): number {
  const st = item.setTier || 1
  if (st <= 1) return 1
  return TIER_RULES.levelReq[st - 2] ?? TIER_RULES.levelReq[TIER_RULES.levelReq.length - 1] ?? 1
}

/** 等级未达标惩罚：每差 1 级装备属性 -N%（配表 global.json equipment），最低保留 minPct */
export function getEquipLevelScale(item: { setTier?: number }, playerLevel: number): number {
  const req = getEquipReqLevel(item)
  if (playerLevel >= req) return 1
  const r = getEquipRules()
  return Math.max(r.penaltyMinPct / 100, 1 - ((req - playerLevel) * r.penaltyPerLevelPct) / 100)
}

/** 装备综合有效比例 = 等阶解锁 × 等级惩罚（服务端 character-service 同步实现） */
export function getEquipScale(item: { setTier?: number }, playerTier: number, playerLevel: number): number {
  return getEquipTierScale(item, playerTier) * getEquipLevelScale(item, playerLevel)
}

export function getEffectiveStats(item: Item, scale = 1): Record<string, number> {
  const lv = item.enhanceLevel || 0
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(item.stats || {})) {
    const sv = scale < 1 ? Math.max(1, Math.round(v * scale)) : v
    out[k] = applyEnhance(k, sv, lv)
  }
  for (const [k, v] of Object.entries(getGemStats(item))) {
    out[k] = (out[k] || 0) + v
  }
  // 剔除 0 值键（历史重铸残留），避免显示大量 +0
  for (const k of Object.keys(out)) {
    if (!out[k]) delete out[k]
  }
  return out
}

/** 装备显示名（带强化等级） */
export function getItemDisplayName(item: Item): string {
  const lv = item.enhanceLevel || 0
  return lv > 0 ? `${item.name} +${lv}` : item.name
}

/** 词条是否为百分比类型（显示 +N%） */
export const PCT_AFFIX_KEYS = PCT_AFFIX_STATS

/** 战斗修正类词条键（传入 combatTurn 的 player.mods） */
const COMBAT_MOD_KEYS = ['atkPct', 'defPct', 'magPct', 'mdefPct', 'critRate', 'critDmg', 'comboRate', 'lifesteal', 'reflect', 'elemDmg', 'physRes', 'magRes']
/** 收益类词条键（经验/金币/击杀回复） */
const UTILITY_MOD_KEYS = ['expGain', 'goldGain', 'killHeal', 'killMp']

/** 聚合全身装备的词条（含强化加成） */
export function getEquipmentAffixMods(equipment: Equipment): { combat: Record<string, number>; utility: Record<string, number> } {
  const combat: Record<string, number> = {}
  const utility: Record<string, number> = {}
  for (const item of Object.values(equipment)) {
    if (!item?.affixes) continue
    const lv = item.enhanceLevel || 0
    for (const [k, v] of Object.entries(item.affixes)) {
      const eff = applyEnhance(k, v, lv)
      if (COMBAT_MOD_KEYS.includes(k)) combat[k] = (combat[k] || 0) + eff
      else if (UTILITY_MOD_KEYS.includes(k)) utility[k] = (utility[k] || 0) + eff
    }
  }
  // 连击率全身聚合后仍封顶 30%（设计区间 10%~30%）
  if (combat.comboRate) combat.comboRate = Math.min(30, combat.comboRate)
  return { combat, utility }
}

/** 玩家总修正 = 装备词条 + 天赋（战斗用 combat，收益用 utility） */
export function getPlayerMods(): { combat: Record<string, number>; utility: Record<string, number> } {
  const s = useGameStore.getState()
  const eq = getEquipmentAffixMods(s.equipment)
  const classId = s.player?.classId || ''
  return mergeMods(eq, getTalentMods(s.talents?.[classId], classId))
}

/** 分解装备可获得的金币（品质 + 套装阶级 + 强化等级） */
export function getDisassembleGold(item: Item): number {
  const base: Record<string, number> = { common: 20, fine: 50, rare: 120, epic: 300, legendary: 800, mythic: 2000, eternal: 4000 }
  return (base[item.quality] || 20) + (item.setTier || 0) * 100 + (item.enhanceLevel || 0) * 50
}

/** 品质等级排序（用于自动分解阈值比较） */
export const QUALITY_RANK: Record<string, number> = {
  common: 0, fine: 1, rare: 2, epic: 3, legendary: 4, mythic: 5, eternal: 6,
}

export interface AutoDisassembleRules {
  /** 选中的品质会被分解（多选） */
  qualities: string[]
  /** 限定的部位（空 = 全部部位） */
  slots: string[]
  /** 套装阶级 ≤ 此值才分解（-1 = 不限） */
  maxSetTier: number
  /** 强化等级 ≤ 此值才分解（-1 = 不限） */
  maxEnhance: number
  /** 含这些词条的装备保留不分解 */
  keepAffixes: string[]
}

export const DEFAULT_DISASSEMBLE_RULES: AutoDisassembleRules = {
  qualities: ['common'],
  slots: [],
  maxSetTier: -1,
  maxEnhance: -1,
  keepAffixes: [],
}

export interface GameSettings {
  /** 装备自动分解开关 */
  autoDisassemble: boolean
  /** 自动分解品质阈值（旧版兼容字段） */
  autoDisassembleMaxQuality: string
  /** 自动分解多条件规则 */
  autoDisassembleRules?: AutoDisassembleRules
  /** HP 低于阈值自动喝药开关 */
  autoPotion?: boolean
  /** 自动喝药 HP 阈值百分比（30/50/70） */
  autoPotionThreshold?: number
  /** 自动喝药限定品质：''=任意（优先小瓶）；指定品质喝完后暂停喝药 */
  autoPotionQuality?: string
}

/** 判断装备是否符合自动分解条件（多条件组合） */
export function shouldAutoDisassemble(item: Item, settings: GameSettings): boolean {
  if (!settings.autoDisassemble || item.type !== 'equipment') return false
  const r = settings.autoDisassembleRules
  if (!r) {
    // 旧版兼容：品质 ≤ 阈值
    return (QUALITY_RANK[item.quality] ?? 0) <= (QUALITY_RANK[settings.autoDisassembleMaxQuality] ?? 0)
  }
  if (r.qualities.length > 0 && !r.qualities.includes(item.quality)) return false
  if (r.slots.length > 0 && !r.slots.includes(item.slot || '')) return false
  if (r.maxSetTier >= 0 && (item.setTier || 0) > r.maxSetTier) return false
  if (r.maxEnhance >= 0 && (item.enhanceLevel || 0) > r.maxEnhance) return false
  if (r.keepAffixes.length > 0 && item.affixes && r.keepAffixes.some((k) => k in (item.affixes || {}))) return false
  return true
}

export interface TaskProgress { rooms: number; kills: number; layers: number; bossKills: number }

export interface TaskState {
  /** 当前每日任务所属日期（YYYY-MM-DD），跨天自动重置 */
  dailyDate: string
  daily: TaskProgress
  dailyClaimed: string[]
  totals: TaskProgress
  achClaimed: string[]
}

const EMPTY_PROGRESS: TaskProgress = { rooms: 0, kills: 0, layers: 0, bossKills: 0 }

export const DEFAULT_TASK_STATE: TaskState = {
  dailyDate: '',
  daily: { ...EMPTY_PROGRESS },
  dailyClaimed: [],
  totals: { ...EMPTY_PROGRESS },
  achClaimed: [],
}

/** 装备部位中文名 */
export const SLOT_NAMES: Record<string, string> = {
  weapon: '武器', helmet: '头盔', armor: '胸甲', leggings: '护腿', boots: '靴子', necklace: '项链', ring: '戒指', offhand: '副武器',
}

/** 全部属性/词条中文名（含百分比、战斗特效、收益类词条） */
export const STAT_NAMES: Record<string, string> = {
  hp: '生命值', mp: '法力值', atk: '攻击力', def: '防御力', mag: '魔法力', mdef: '魔防', agi: '敏捷', luk: '幸运', con: '体质', wil: '意志',
  atkPct: '攻击力%', defPct: '防御力%', magPct: '魔法力%', mdefPct: '魔防%',
  critRate: '暴击率', critDmg: '暴击伤害', comboRate: '连击率', lifesteal: '吸血', reflect: '反伤', elemDmg: '附加元素伤害',
  expGain: '经验获取', goldGain: '金币获取', killHeal: '击杀回血', killMp: '击杀回蓝',
  physRes: '物理异常抗性', magRes: '精神异常抗性',
}

export interface Equipment {
  weapon: Item | null; helmet: Item | null; armor: Item | null
  leggings: Item | null; boots: Item | null; necklace: Item | null
  ring1: Item | null; ring2: Item | null
}

/** Each class only saves: player + what's EQUIPPED. Backpack is shared. */
export interface ClassSave {
  player: Player
  equipment: Equipment
}

interface Enemy {
  id: string; name: string; hp: number; maxHp: number
  /** 战斗实例唯一标识：同场多个同种怪时区分个体（如 slime#0），开战时分配 */
  uid?: string
  mp: number; maxMp: number; atk: number; def: number
  mag: number; mdef: number; agi: number; luk: number
  skills: string[]; element: string; aiType?: string
}

interface RoomInfo {
  roomId: number; type: string; themeName: string; themeDescription: string
  directions: Array<{ direction: string; roomId: number }>
  enemies: Array<{ id: string; name: string; hp: number; maxHp: number }>
  loot: Array<{
    itemId: string; name?: string; type?: string; quality?: string; quantity: number
    slot?: Item['slot']; stats?: Record<string, number>; affixes?: Record<string, number>
    desc?: string; value?: number
    setId?: string; setTier?: number; effect?: Record<string, unknown>; learnSkillId?: string
  }>
  isEntrance: boolean; isExit: boolean
}

interface GameState {
  // ─── Auth ───
  isLoggedIn: boolean; playerName: string

  // ─── Multi-Class: per-class saves (player + equipped gear only) ───
  classSaves: Record<string, ClassSave>
  activeClassId: string
  lastClassSwitch: number
  switchCooldownMs: number

  // ─── SHARED backpack (all classes see the same items) ───
  inventory: Item[]

  // ─── Settings ───
  settings: GameSettings
  taskState: TaskState
  lawful: { layer: number; best: number }
  /** 每日秘境进度：date=当天日期，stage=下一个要挑战的阶段(1-5)，clearedDate=已通关全部阶段的日期 */
  rift: { date: string; stage: number; clearedDate: string }
  /** 天赋：classId -> nodeId -> rank */
  talents: Record<string, Record<string, number>>

  // ─── Runtime: current class ───
  player: Player | null
  equipment: Equipment

  // ─── Dungeon ───
  currentDungeon: { seed: string; layer: number; x: number; y: number; theme: string; roomCount: number } | null
  currentRoomId: number; exploredRooms: Set<number>
  roomInfo: RoomInfo | null
  dungeonRooms: Array<{ id: number; type: string; x: number; y: number; connections: number[]; explored: boolean }>

  // ─── 探索临时物品栏（结束探索后自动转入背包）───
  tempBag: Item[]

  // ─── Combat ───
  inCombat: boolean; combatEnemies: Enemy[]; combatLogs: string[]
  /** 当前战斗所属玩法（explore/lawful/rift/weekly/combat），用于战斗动画只在对应页面播放、切换战斗时中断旧战斗 */
  battleMode: 'explore' | 'lawful' | 'rift' | 'weekly' | 'combat' | null
  combatEnded: boolean; combatVictory: boolean
  /** 玩家战斗中的异常状态（瞬态，不持久化） */
  playerStatuses: Array<{ id: string; name: string; kind: string; turns: number; data?: Record<string, number> }>
  /** 技能冷却剩余回合（瞬态，战斗开始重置） */
  skillCooldowns: Record<string, number>
  /** 药水冷却剩余回合（瞬态，战斗开始重置）：防止每回合无限制喝药 */
  potionCooldown: number
  /** 构筑锁定快照（瞬态）：战斗会话期间冻结的战斗属性/技能/修正，供战斗快照使用；
   *  会话内换装/调技能/改天赋只更新存档与面板，不影响进行中的战斗 */
  lockedBuild: { stats: Record<string, number>; skills: string[]; mods: Record<string, number> } | null
  /** 下一场服务端战斗需重建构筑快照（初始/切换玩法/停止战斗后为 true） */
  freshBuildPending: boolean

  // ─── Auto Explore (挂机) ───
  isAutoExploring: boolean
  /** 混乱深渊探索进度（刷新后恢复）：当前层数与本层波数 */
  exploreLayer: number
  exploreWave: number
  /** 守序深渊战斗进行中（持久化：刷新后自动续战） */
  lawfulInBattle: boolean
  riftInBattle: boolean
  autoExploreLogs: string[]
  autoExploreStats: { roomsExplored: number; enemiesKilled: number; itemsFound: number; currentLayer: number }

  // ─── Actions ───
  setLoggedIn: (v: boolean) => void
  setPlayerName: (v: string) => void
  updateSettings: (patch: Partial<GameSettings>) => void
  trackTaskEvent: (kind: keyof TaskProgress, n?: number) => void
  claimTaskReward: (taskId: string, scope: 'daily' | 'achievement') => void
  setLawfulLayer: (layer: number) => void
  setRift: (rift: { date: string; stage: number; clearedDate: string }) => void

  // 觉醒（100 级后重置等级，继承 15% 属性，成长 +20%/次）
  awaken: () => { success: boolean; message: string }

  // 天赋树
  learnTalent: (nodeId: string) => { success: boolean; message: string }
  respecTalents: () => { success: boolean; message: string }

  createPlayer: (classId: string, classStats: Record<string, number>) => boolean
  switchClass: (classId: string) => { success: boolean; message: string }
  getClassCooldownRemaining: () => number
  getSavedClassIds: () => string[]

  setPlayer: (p: Player | null) => void
  updatePlayerHp: (hp: number) => void
  updatePlayerMp: (mp: number) => void
  addPlayerExp: (amount: number) => void
  addPlayerGold: (amount: number) => void
  spendGold: (amount: number) => boolean

  // Class tier (等阶)
  advanceTier: () => { success: boolean; message: string }
  updateMaxLayer: (layer: number) => void

  // Equipment (affects current class save)
  equipItem: (itemUid: string) => void
  unequipItem: (slot: keyof Equipment) => void
  getEquipSlot: (item: Item) => keyof Equipment | null
  syncClassEquipment: () => void

  // Shared inventory
  addItem: (item: Item) => void
  removeItem: (itemUid: string) => void
  addPlayerDiamonds: (amount: number) => void

  // 探索临时物品栏
  addTempItem: (item: Item) => void
  disassembleTempItem: (itemUid: string) => { success: boolean; message: string }
  transferTempBag: () => number

  // Skills & item usage
  learnSkill: (skillId: string) => { success: boolean; message: string }
  learnSkillFromBook: (itemUid: string) => { success: boolean; message: string }
  useConsumable: (itemUid: string) => { success: boolean; message: string }

  // Blacksmith (铁匠铺)
  enhanceItem: (itemUid: string, options?: { useProtect?: boolean; useLucky?: boolean }) => { success: boolean; message: string }
  reforgeAffixes: (itemUid: string, useDiamond?: boolean) => { success: boolean; message: string }
  socketGem: (itemUid: string, gemUid: string) => { success: boolean; message: string }
  unsocketGem: (itemUid: string, gemIndex: number) => { success: boolean; message: string }
  disassembleItem: (itemUid: string) => { success: boolean; message: string }
  craftStone: (recipe: 'low' | 'mid' | 'high') => { success: boolean; message: string }
  countItemById: (itemId: string) => number

  // Dungeon
  setCurrentDungeon: (d: GameState['currentDungeon']) => void
  setCurrentRoomId: (id: number) => void
  setRoomInfo: (r: RoomInfo | null) => void
  setDungeonRooms: (r: GameState['dungeonRooms']) => void
  addExploredRoom: (id: number) => void
  resetExploredRooms: () => void

  // Combat
  setInCombat: (v: boolean) => void
  setBattleMode: (m: 'explore' | 'lawful' | 'rift' | 'weekly' | 'combat' | null) => void
  setSkillCooldowns: (cd: Record<string, number>) => void
  setPotionCooldown: (v: number) => void
  /** 调整已学技能顺序（即自动释放顺序），dir=-1 上移 / 1 下移 */
  moveSkill: (skillId: string, dir: -1 | 1) => void
  setCombatEnemies: (e: Enemy[]) => void
  addCombatLog: (log: string) => void
  setCombatEnded: (v: boolean) => void
  setCombatVictory: (v: boolean) => void
  setPlayerStatuses: (s: Array<{ id: string; name: string; kind: string; turns: number }>) => void
  resetCombat: () => void
  resetDungeon: () => void

  // Auto Explore
  setAutoExploring: (v: boolean) => void
  addAutoLog: (log: string) => void
  updateAutoStats: (stats: Partial<GameState['autoExploreStats']>) => void
  clearAutoLogs: () => void
}

const defaultEquipment: Equipment = {
  weapon: null, helmet: null, armor: null,
  leggings: null, boots: null, necklace: null, ring1: null, ring2: null,
}

const equipSlots: Record<string, keyof Equipment> = {
  weapon: 'weapon', helmet: 'helmet', armor: 'armor',
  leggings: 'leggings', boots: 'boots', necklace: 'necklace',
  ring: 'ring1',
  offhand: 'ring2',
}

export const DEFAULT_CLASS_STATS: Record<string, Record<string, number>> = {
  warrior:  { hp: 150, mp: 30, atk: 15, def: 12, mag: 2, mdef: 8, agi: 6, luk: 5, con: 12, wil: 5 },
  mage:     { hp: 80,  mp: 100, atk: 5, def: 4, mag: 18, mdef: 12, agi: 7, luk: 8, con: 4, wil: 14 },
  assassin: { hp: 100, mp: 50, atk: 18, def: 6, mag: 4, mdef: 5, agi: 16, luk: 10, con: 6, wil: 7 },
  ranger:   { hp: 110, mp: 45, atk: 14, def: 7, mag: 6, mdef: 7, agi: 14, luk: 9, con: 8, wil: 8 },
  priest:   { hp: 100, mp: 80, atk: 6, def: 6, mag: 14, mdef: 14, agi: 6, luk: 7, con: 6, wil: 14 },
  warlock:  { hp: 90,  mp: 90, atk: 7, def: 5, mag: 16, mdef: 10, agi: 8, luk: 12, con: 5, wil: 12 },
}

/** 每级体质/意志成长（战士主体质，法系主意志） */
export const CLASS_CON_WIL_GROWTH: Record<string, { con: number; wil: number }> = {
  warrior:  { con: 2, wil: 1 },
  mage:     { con: 1, wil: 2 },
  priest:   { con: 1, wil: 2 },
  warlock:  { con: 1, wil: 2 },
  assassin: { con: 1, wil: 1 },
  ranger:   { con: 1, wil: 1 },
}

/** 派生战斗数值（体质/意志） */
export function getDerivedStats(p: { con?: number; wil?: number }) {
  const con = p.con || 0, wil = p.wil || 0
  return {
    physResist: Math.min(con * 0.6, 60),   // % 物理异常抵抗
    magResist: Math.min(wil * 0.6, 60),    // % 精神异常抵抗
    hpRegen: Math.floor(con * 0.3),        // 每回合回血
    mpRegen: Math.floor(wil * 0.5),        // 每回合回蓝
    bonusDef: Math.floor(con * 0.2),       // 物防加成
    bonusMdef: Math.floor(wil * 0.2),      // 魔防加成
  }
}

// 存档按账号隔离：每个账号一个 localStorage 键，互不继承
const LEGACY_STORAGE_KEY = 'abyss-game-save'
function resolveStorageKey(): string {
  const user = (typeof localStorage !== 'undefined' && localStorage.getItem('ad_user')) || 'guest'
  const key = `abyss-game-save-${user}`
  // 一次性迁移：账号还没有独立存档、且存在旧共享存档时，旧存档归该账号所有
  try {
    if (!localStorage.getItem(key) && localStorage.getItem(LEGACY_STORAGE_KEY)) {
      localStorage.setItem(key, localStorage.getItem(LEGACY_STORAGE_KEY)!)
      localStorage.removeItem(LEGACY_STORAGE_KEY)
    }
  } catch { /* ignore */ }
  return key
}
const STORAGE_KEY = resolveStorageKey()
export { STORAGE_KEY }

// ─── 初始技能：每个职业创建/切换时自动学会前两个职业技能 ───
const STARTER_SKILLS: Record<string, string[]> = {
  warrior: ['shield_bash', 'heavy_strike'],
  mage: ['fireball', 'frostbolt'],
  assassin: ['shadow_step', 'backstab'],
  ranger: ['aimed_shot', 'multishot'],
  priest: ['heal', 'holy_light'],
  warlock: ['corruption', 'life_drain'],
}

/** 套装加成：计算装备套装带来的属性增减（需目录已加载，否则返回空） */
function setBonusDelta(oldEquip: Equipment, newEquip: Equipment): Record<string, number> {
  const oldB = computeSetBonuses(Object.values(oldEquip))
  const newB = computeSetBonuses(Object.values(newEquip))
  const delta: Record<string, number> = {}
  for (const k of new Set([...Object.keys(oldB), ...Object.keys(newB)])) {
    const d = (newB[k] || 0) - (oldB[k] || 0)
    if (d !== 0) delta[k] = d
  }
  return delta
}

/** 把玩家属性调整应用到 player 和 classSaves */
function applyStatDelta(p: Player, delta: Record<string, number>): Player {
  const np = { ...p }
  for (const [stat, val] of Object.entries(delta)) {
    if (stat === 'hp' || stat === 'maxHp') {
      np.maxHp += val; np.hp = Math.min(np.maxHp, np.hp + Math.max(0, val))
    } else if (stat === 'mp' || stat === 'maxMp') {
      np.maxMp += val; np.mp = Math.min(np.maxMp, np.mp + Math.max(0, val))
    } else if (stat in np) {
      (np as unknown as Record<string, number>)[stat] += val
    }
  }
  return np
}

export const useGameStore = create<GameState>()(
  persist(
    (set, get) => ({
      // ─── Initial ───
      isLoggedIn: false, playerName: '',
      classSaves: {}, activeClassId: '',
      lastClassSwitch: 0, switchCooldownMs: 5000,
      inventory: [],
      settings: { autoDisassemble: false, autoDisassembleMaxQuality: 'common', autoDisassembleRules: { ...DEFAULT_DISASSEMBLE_RULES }, autoPotion: false, autoPotionThreshold: 50, autoPotionQuality: '' },
      taskState: { ...DEFAULT_TASK_STATE, daily: { ...EMPTY_PROGRESS }, totals: { ...EMPTY_PROGRESS } },
      lawful: { layer: 1, best: 0 },
      rift: { date: '', stage: 1, clearedDate: '' },
      riftInBattle: false,
      talents: {},
      player: null, equipment: { ...defaultEquipment },
      currentDungeon: null, currentRoomId: 0, exploredRooms: new Set(),
      roomInfo: null, dungeonRooms: [],
      tempBag: [],
      inCombat: false, combatEnemies: [], combatLogs: [], battleMode: null,
      combatEnded: false, combatVictory: false,
      playerStatuses: [],
      skillCooldowns: {},
      potionCooldown: 0,
      lockedBuild: null,
      freshBuildPending: true,
      isAutoExploring: false, lawfulInBattle: false, autoExploreLogs: [],
      exploreLayer: 1, exploreWave: 0,
      autoExploreStats: { roomsExplored: 0, enemiesKilled: 0, itemsFound: 0, currentLayer: 0 },

      // ─── Auth ───
      setLoggedIn: (v) => set({ isLoggedIn: v }),
      setPlayerName: (v) => set({ playerName: v }),
      updateSettings: (patch) => set((s) => ({ settings: { ...s.settings, ...patch } })),

      // ─── 任务追踪 ───
      trackTaskEvent: (kind, n = 1) => {
        const today = new Date().toISOString().slice(0, 10)
        const ts = { ...get().taskState }
        // 跨天重置每日进度
        if (ts.dailyDate !== today) {
          ts.dailyDate = today
          ts.daily = { ...EMPTY_PROGRESS }
          ts.dailyClaimed = []
        }
        ts.daily = { ...ts.daily, [kind]: ts.daily[kind] + n }
        ts.totals = { ...ts.totals, [kind]: ts.totals[kind] + n }
        set({ taskState: ts })
      },

      setLawfulLayer: (layer) => set((s) => ({ lawful: { layer, best: Math.max(s.lawful.best, layer) } })),
      setRift: (rift) => set({ rift }),

      // ─── 天赋树 ───
      learnTalent: (nodeId) => {
        const s = get()
        const p = s.player
        if (!p) return { success: false, message: '请先创建角色' }
        const ranks = s.talents[p.classId] || {}
        const spent = getSpentTalentPoints(ranks)
        const available = p.level - spent
        const err = canLearnTalent(ranks, p.classId, nodeId, available)
        if (err) return { success: false, message: err }
        set({ talents: { ...s.talents, [p.classId]: { ...ranks, [nodeId]: (ranks[nodeId] || 0) + 1 } } })
        return { success: true, message: '天赋已激活' }
      },

      respecTalents: () => {
        const s = get()
        const p = s.player
        if (!p) return { success: false, message: '请先创建角色' }
        const spent = getSpentTalentPoints(s.talents[p.classId])
        if (spent === 0) return { success: false, message: '尚未投入任何天赋点' }
        const cost = getRespecCost(p.level)
        if (!s.spendGold(cost)) return { success: false, message: `金币不足（需要 ${cost}）` }
        set((st) => ({ talents: { ...st.talents, [p.classId]: {} } }))
        return { success: true, message: `已重置全部天赋（花费 ${cost} 金币）` }
      },

      // ─── 觉醒 ───
      awaken: () => {
        const s = get()
        const p = s.player
        if (!p) return { success: false, message: '请先创建角色' }
        if (p.level < 100) return { success: false, message: `需要等级达到 100 级（当前 Lv.${p.level}）` }
        const count = (p.awakenCount || 0) + 1
        const base = DEFAULT_CLASS_STATS[p.classId] || DEFAULT_CLASS_STATS.warrior
        const inherit = (v: number) => Math.round(v * 0.15)
        const np: Player = {
          ...p,
          level: 1, exp: 0, awakenCount: count,
          maxHp: (base.hp || 100) + inherit(p.maxHp), hp: 0,
          maxMp: (base.mp || 50) + inherit(p.maxMp), mp: 0,
          atk: (base.atk || 10) + inherit(p.atk), def: (base.def || 10) + inherit(p.def),
          mag: (base.mag || 10) + inherit(p.mag), mdef: (base.mdef || 8) + inherit(p.mdef),
          agi: (base.agi || 10) + inherit(p.agi), luk: (base.luk || 5) + inherit(p.luk),
          con: (base.con ?? 6) + inherit(p.con || 0), wil: (base.wil ?? 6) + inherit(p.wil || 0),
        }
        // 记录觉醒后的重算基准：服务端角色快照从这里回放成长
        np.awakenBase = {
          maxHp: np.maxHp, maxMp: np.maxMp, atk: np.atk, def: np.def,
          mag: np.mag, mdef: np.mdef, agi: np.agi, luk: np.luk, con: np.con || 0, wil: np.wil || 0,
        }
        np.hp = np.maxHp; np.mp = np.maxMp
        const ns = { ...s.classSaves }
        if (s.activeClassId) ns[s.activeClassId] = { ...ns[s.activeClassId], player: np }
        set({
          player: np, classSaves: ns,
          talents: { ...s.talents, [p.classId]: {} }, // 天赋重置（点数随等级重新获得）
        })
        return { success: true, message: `觉醒成功！第 ${count} 次觉醒：继承 15% 属性，成长率 +${count * 20}%` }
      },


      claimTaskReward: (taskId, scope) => {
        const ts = { ...get().taskState }
        if (scope === 'daily') ts.dailyClaimed = [...ts.dailyClaimed, taskId]
        else ts.achClaimed = [...ts.achClaimed, taskId]
        set({ taskState: ts })
      },

      // ─── Create Player ───
      createPlayer: (classId, classStats) => {
        const state = get()
        const name = state.playerName || localStorage.getItem('ad_user') || '冒险者'
        const stats = classStats || DEFAULT_CLASS_STATS[classId] || DEFAULT_CLASS_STATS.warrior

        const newPlayer: Player = {
          id: `p_${Date.now()}`, name, classId, level: 1,
          hp: stats.hp || 100, maxHp: stats.hp || 100,
          mp: stats.mp || 50, maxMp: stats.mp || 50,
          atk: stats.atk || 10, def: stats.def || 10,
          mag: stats.mag || 10, mdef: stats.mdef || 8,
          agi: stats.agi || 10, luk: stats.luk || 5,
          con: stats.con ?? 6, wil: stats.wil ?? 6,
          skills: [...(STARTER_SKILLS[classId] || [])], element: 'none', exp: 0, gold: 0, diamonds: 0,
          tier: 1, maxLayer: 1,
        }

        const classSave: ClassSave = { player: newPlayer, equipment: { ...defaultEquipment } }

        // Starter items go to SHARED inventory
        const starterItems = getStarterItems(classId)
        const newInventory = [...state.inventory]
        for (const item of starterItems) {
          const existing = newInventory.find((i) => i.id === item.id && i.type === 'consumable')
          if (existing && item.type === 'consumable') {
            existing.quantity += item.quantity
          } else {
            newInventory.push(item)
          }
        }

        set({
          classSaves: { ...state.classSaves, [classId]: classSave },
          activeClassId: classId,
          player: newPlayer,
          equipment: { ...defaultEquipment },
          inventory: newInventory,
        })
        return true
      },

      // ─── Switch Class: backpack stays, equipment swaps ───
      switchClass: (targetClassId) => {
        const state = get()
        const now = Date.now()
        const elapsed = now - state.lastClassSwitch

        if (elapsed < state.switchCooldownMs) {
          return { success: false, message: `冷却中，还需 ${Math.ceil((state.switchCooldownMs - elapsed) / 1000)} 秒` }
        }
        if (targetClassId === state.activeClassId) {
          return { success: false, message: '已是当前职业' }
        }

        // 1. Save current class: player + equipment (inventory stays shared, no save needed)
        const updatedSaves = { ...state.classSaves }
        if (state.activeClassId && state.player) {
          updatedSaves[state.activeClassId] = {
            player: { ...state.player },
            equipment: { ...state.equipment },
          }
        }

        // 2. Load or create target class
        let targetSave = updatedSaves[targetClassId]
        if (!targetSave) {
          const stats = DEFAULT_CLASS_STATS[targetClassId] || DEFAULT_CLASS_STATS.warrior
          const name = state.playerName || localStorage.getItem('ad_user') || '冒险者'
          targetSave = {
            player: {
              id: `p_${Date.now()}`, name, classId: targetClassId, level: 1,
              hp: stats.hp || 100, maxHp: stats.hp || 100,
              mp: stats.mp || 50, maxMp: stats.mp || 50,
              atk: stats.atk || 10, def: stats.def || 10,
              mag: stats.mag || 10, mdef: stats.mdef || 8,
              agi: stats.agi || 10, luk: stats.luk || 5,
              con: stats.con ?? 6, wil: stats.wil ?? 6,
              skills: [...(STARTER_SKILLS[targetClassId] || [])], element: 'none', exp: 0, gold: 0, diamonds: 0,
              tier: 1, maxLayer: 1,
            },
            equipment: { ...defaultEquipment },
          }
        }

        set({
          classSaves: { ...updatedSaves, [targetClassId]: targetSave },
          activeClassId: targetClassId,
          lastClassSwitch: now,
          player: targetSave.player,
          equipment: targetSave.equipment,
          // inventory is NOT changed — shared!
        })

        return { success: true, message: '职业切换成功' }
      },

      getClassCooldownRemaining: () => {
        const s = get()
        return Math.max(0, s.switchCooldownMs - (Date.now() - s.lastClassSwitch))
      },

      getSavedClassIds: () => Object.keys(get().classSaves),

      // ─── Player ───
      setPlayer: (p) => set({ player: p }),

      updatePlayerHp: (hp) => {
        const s = get()
        if (!s.player) return
        const newPlayer = { ...s.player, hp: Math.max(0, Math.min(s.player.maxHp, hp)) }
        const newSaves = { ...s.classSaves }
        if (s.activeClassId) newSaves[s.activeClassId] = { ...newSaves[s.activeClassId], player: newPlayer }
        set({ player: newPlayer, classSaves: newSaves })
      },

      updatePlayerMp: (mp) => {
        const s = get()
        if (!s.player) return
        const newPlayer = { ...s.player, mp: Math.max(0, Math.min(s.player.maxMp, mp)) }
        const newSaves = { ...s.classSaves }
        if (s.activeClassId) newSaves[s.activeClassId] = { ...newSaves[s.activeClassId], player: newPlayer }
        set({ player: newPlayer, classSaves: newSaves })
      },

      addPlayerExp: (amount) => {
        const s = get()
        if (!s.player) return
        const oldLevel = s.player.level
        const np = { ...s.player, exp: s.player.exp + amount }
        // 支持连升多级
        const growth = CLASS_CON_WIL_GROWTH[np.classId] || { con: 1, wil: 1 }
        const awakenMult = 1 + 0.2 * (np.awakenCount || 0) // 觉醒：每次觉醒成长 +20%
        while (np.exp >= getExpNeed(np.level)) {
          np.exp -= getExpNeed(np.level)
          np.level += 1
          np.con = (np.con || 0) + Math.ceil(growth.con * awakenMult)
          np.wil = (np.wil || 0) + Math.ceil(growth.wil * awakenMult)
          np.maxHp += Math.round((10 + growth.con * 8) * awakenMult); np.hp = np.maxHp
          np.maxMp += Math.round(5 * awakenMult); np.mp = np.maxMp
          np.atk += Math.round(2 * awakenMult); np.def += Math.round(1 * awakenMult)
          np.mag += Math.round(1 * awakenMult); np.mdef += Math.round(1 * awakenMult)
          np.agi += Math.round(1 * awakenMult)
        }
        // 升级后等级未达标惩罚减轻：对身上装备补算有效属性差值
        if (np.level > oldLevel) {
          for (const eq of Object.values(s.equipment)) {
            if (!eq) continue
            const oldScale = getEquipTierScale(eq, np.tier || 1) * getEquipLevelScale(eq, oldLevel)
            const newScale = getEquipTierScale(eq, np.tier || 1) * getEquipLevelScale(eq, np.level)
            if (oldScale === newScale) continue
            const oldEff = getEffectiveStats(eq, oldScale)
            const newEff = getEffectiveStats(eq, newScale)
            for (const k of new Set([...Object.keys(oldEff), ...Object.keys(newEff)])) {
              const dv = (newEff[k] || 0) - (oldEff[k] || 0)
              if (dv === 0) continue
              if (k === 'hp' || k === 'maxHp') { np.maxHp += dv; np.hp = Math.min(np.maxHp, np.hp + Math.max(0, dv)) }
              else if (k === 'mp' || k === 'maxMp') { np.maxMp += dv; np.mp = Math.min(np.maxMp, np.mp + Math.max(0, dv)) }
              else if (k in np) (np as Record<string, number>)[k] += dv
            }
          }
        }
        const ns = { ...s.classSaves }
        if (s.activeClassId) ns[s.activeClassId] = { ...ns[s.activeClassId], player: np }
        set({ player: np, classSaves: ns })
      },

      addPlayerGold: (amount) => {
        const s = get()
        if (!s.player) return
        const np = { ...s.player, gold: s.player.gold + amount }
        const ns = { ...s.classSaves }
        if (s.activeClassId) ns[s.activeClassId] = { ...ns[s.activeClassId], player: np }
        set({ player: np, classSaves: ns })
      },

      spendGold: (amount) => {
        const s = get()
        if (!s.player || s.player.gold < amount) return false
        const np = { ...s.player, gold: s.player.gold - amount }
        const ns = { ...s.classSaves }
        if (s.activeClassId) ns[s.activeClassId] = { ...ns[s.activeClassId], player: np }
        set({ player: np, classSaves: ns })
        return true
      },

      // ─── Class tier (等阶) ───
      updateMaxLayer: (layer) => {
        const s = get()
        if (!s.player) return
        if (layer <= (s.player.maxLayer || 1)) return
        const np = { ...s.player, maxLayer: layer }
        const ns = { ...s.classSaves }
        if (s.activeClassId) ns[s.activeClassId] = { ...ns[s.activeClassId], player: np }
        set({ player: np, classSaves: ns })
      },

      advanceTier: () => {
        const s = get()
        const p = s.player
        if (!p) return { success: false, message: '尚未创建角色' }
        const cur = p.tier || 1
        if (cur >= TIER_RULES.maxTier) return { success: false, message: '已达最高等阶' }
        const idx = cur // 目标等阶 = cur+1，规则数组下标 = 目标-1
        const lvReq = TIER_RULES.levelReq[idx] ?? 1
        const layerReq = TIER_RULES.layerReq[idx] ?? 1
        const goldCost = TIER_RULES.goldCost[idx] ?? 0
        const matReq = CLASS_TIER_MATS[p.classId]?.[idx] ?? TIER_RULES.materialReq[idx]
        if (p.level < lvReq) return { success: false, message: `等级不足（需要 Lv.${lvReq}）` }
        // 进阶层数条件看守序深渊进度（混乱深渊为挂机玩法）
        const lawfulBest = get().lawful?.best || 0
        if (lawfulBest < layerReq) return { success: false, message: `守序深渊层数不足（需要到达第 ${layerReq} 层）` }
        if (p.gold < goldCost) return { success: false, message: `金币不足（需要 ${goldCost}）` }
        if (matReq) {
          const have = s.countItemById(matReq.id)
          if (have < matReq.count) {
            return { success: false, message: `材料不足：${matReq.name} ${have}/${matReq.count}` }
          }
        }
        // 消耗金币 + 材料
        let inventory = [...s.inventory]
        if (matReq) {
          let need = matReq.count
          inventory = inventory.map((it) => {
            if (it.id !== matReq.id || need <= 0) return it
            const take = Math.min(it.quantity, need)
            need -= take
            return { ...it, quantity: it.quantity - take }
          }).filter((it) => it.quantity > 0)
        }
        const reward = TIER_RULES.rewards[idx] || {}
        let np: Player = { ...p, tier: cur + 1, gold: p.gold - goldCost }
        // 进阶奖励：裸装全属性百分比累乘（与服务端一致）。镜像估算：总属性 - 装备有效属性 = 旧乘区下的裸装
        const pctNew = TIER_RULES.rewards.slice(1, cur + 1).reduce((a, r) => a + ((r as { pct?: number } | null)?.pct || 0), 0)
        const pctOld = pctNew - ((reward as { pct?: number }).pct || 0)
        if (pctNew > pctOld) {
          const equipSum: Record<string, number> = {}
          for (const eq of Object.values(s.equipment)) {
            if (!eq) continue
            const eff = getEffectiveStats(eq, getEquipTierScale(eq, cur) * getEquipLevelScale(eq, np.level))
            for (const [k, v] of Object.entries(eff)) equipSum[k] = (equipSum[k] || 0) + (v || 0)
          }
          const delta: Record<string, number> = {}
          for (const k of ['maxHp', 'maxMp', 'atk', 'def', 'mag', 'mdef', 'agi', 'luk', 'con', 'wil']) {
            const nakedOld = ((np as unknown as Record<string, number>)[k] || 0) - (equipSum[k] || 0)
            const base0 = nakedOld / (1 + pctOld)
            const dv = Math.round(base0 * (1 + pctNew)) - Math.round(nakedOld)
            if (dv !== 0) delta[k] = dv
          }
          np = applyStatDelta(np, delta)
        }
        // 等阶提升后，身上高阶装备的基础属性按新比例解锁（补差值）
        for (const eq of Object.values(s.equipment)) {
          if (!eq) continue
          const oldEff = getEffectiveStats(eq, getEquipTierScale(eq, cur) * getEquipLevelScale(eq, np.level))
          const newEff = getEffectiveStats(eq, getEquipTierScale(eq, cur + 1) * getEquipLevelScale(eq, np.level))
          for (const k of Object.keys(newEff)) {
            const dv = (newEff[k] || 0) - (oldEff[k] || 0)
            if (dv !== 0 && k in np) (np as Record<string, number>)[k] += dv
          }
        }
        const ns = { ...s.classSaves }
        if (s.activeClassId) ns[s.activeClassId] = { ...ns[s.activeClassId], player: np }
        set({ player: np, classSaves: ns, inventory })
        return { success: true, message: `进阶成功！当前等阶：${cur + 1}` }
      },

      // ─── Equipment ───
      equipItem: (itemUid) => {
        const s = get()
        const idx = s.inventory.findIndex((i) => i.uid === itemUid)
        if (idx === -1) return
        const item = s.inventory[idx]
        if (item.type !== 'equipment') return

        const slot = get().getEquipSlot(item)
        if (!slot) return

        // Remove from inventory
        const newInv = [...s.inventory]
        newInv.splice(idx, 1)

        // If slot occupied, return old equip to inventory
        const oldEquip = s.equipment[slot]
        if (oldEquip) newInv.push(oldEquip)

        const newEquip = { ...s.equipment, [slot]: item }

        // Apply stat bonuses (effective stats incl. enhance level + set bonus delta)
        // 等阶不足时基础属性按比例解锁
        const pTier = s.player?.tier || 1
        const pLevel = s.player?.level || 1
        let newPlayer = s.player ? { ...s.player } : null
        const effStats = getEffectiveStats(item, getEquipScale(item, pTier, pLevel))
        if (newPlayer) {
          for (const [stat, val] of Object.entries(effStats)) {
            if (stat in newPlayer) (newPlayer as Record<string, number>)[stat] += val
          }
        }
        // Remove old equip stats
        if (newPlayer && oldEquip) {
          for (const [stat, val] of Object.entries(getEffectiveStats(oldEquip, getEquipScale(oldEquip, pTier, pLevel)))) {
            if (stat in newPlayer) (newPlayer as Record<string, number>)[stat] -= val
          }
        }
        // Set bonus delta (hp/mp 走 maxHp/maxMp 通道)
        if (newPlayer) {
          const delta = setBonusDelta(s.equipment, newEquip)
          newPlayer = applyStatDelta(newPlayer, delta)
        }

        // Sync to classSave
        const ns = { ...s.classSaves }
        if (s.activeClassId) {
          ns[s.activeClassId] = { player: newPlayer || ns[s.activeClassId].player, equipment: newEquip }
        }

        set({ inventory: newInv, equipment: newEquip, player: newPlayer, classSaves: ns })
      },

      unequipItem: (slot) => {
        const s = get()
        const item = s.equipment[slot]
        if (!item) return

        const newEquip = { ...s.equipment, [slot]: null }
        const newInv = [...s.inventory, item]

        // Remove stat bonuses (effective stats, 按当前等阶缩减比例)
        let newPlayer = s.player ? { ...s.player } : null
        if (newPlayer) {
          for (const [stat, val] of Object.entries(getEffectiveStats(item, getEquipScale(item, newPlayer.tier || 1, newPlayer.level)))) {
            if (stat in newPlayer) (newPlayer as Record<string, number>)[stat] -= val
          }
        }
        // Set bonus delta
        if (newPlayer) {
          const delta = setBonusDelta(s.equipment, newEquip)
          newPlayer = applyStatDelta(newPlayer, delta)
        }

        const ns = { ...s.classSaves }
        if (s.activeClassId) {
          ns[s.activeClassId] = { player: newPlayer || ns[s.activeClassId].player, equipment: newEquip }
        }

        set({ inventory: newInv, equipment: newEquip, player: newPlayer, classSaves: ns })
      },

      getEquipSlot: (item) => {
        if (!item.slot) return null
        if (item.slot === 'ring') return 'ring1'
        if (item.slot === 'offhand') return 'ring2'
        return equipSlots[item.slot] || null
      },

      syncClassEquipment: () => {
        const s = get()
        if (!s.activeClassId) return
        const ns = { ...s.classSaves }
        ns[s.activeClassId] = { ...ns[s.activeClassId], equipment: { ...s.equipment } }
        set({ classSaves: ns })
      },

      // ─── Shared Inventory ───
      addItem: (item) => {
        const s = get()
        // 非装备类按 id 堆叠
        if (item.type !== 'equipment') {
          const existing = s.inventory.find((i) => i.id === item.id && i.type !== 'equipment')
          if (existing) {
            set({
              inventory: s.inventory.map((i) =>
                i.uid === existing.uid ? { ...i, quantity: i.quantity + item.quantity } : i
              )
            })
            return
          }
        }
        set({ inventory: [...s.inventory, { ...item, uid: item.uid || `i_${Date.now()}_${Math.random().toString(36).slice(2)}` }] })
      },

      removeItem: (itemUid) => {
        set({ inventory: get().inventory.filter((i) => i.uid !== itemUid) })
      },

      // ─── 技能学习 ───
      learnSkill: (skillId) => {
        const s = get()
        const p = s.player
        if (!p) return { success: false, message: '请先创建角色' }
        const skill = getSkillInfo(skillId)
        if (!skill) return { success: false, message: '技能不存在（目录未加载）' }
        if (skill.classId !== p.classId) return { success: false, message: '职业不符，无法学习' }
        if (p.skills.includes(skillId)) return { success: false, message: '已掌握该技能' }
        const reqLevel = skill.learnLevel || 1
        if (p.level < reqLevel) return { success: false, message: `需要等级 ${reqLevel}` }
        const cost = skill.learnCost || 0
        if (p.gold < cost) return { success: false, message: `金币不足（需要 ${cost}）` }

        const np = { ...p, skills: [...p.skills, skillId], gold: p.gold - cost }
        const ns = { ...s.classSaves }
        if (s.activeClassId) ns[s.activeClassId] = { ...ns[s.activeClassId], player: np }
        set({ player: np, classSaves: ns })
        return { success: true, message: `学会了【${skill.name}】！` }
      },

      learnSkillFromBook: (itemUid) => {
        const s = get()
        const p = s.player
        if (!p) return { success: false, message: '请先创建角色' }
        const item = s.inventory.find((i) => i.uid === itemUid)
        if (!item || item.type !== 'skillbook' || !item.learnSkillId) {
          return { success: false, message: '该物品无法学习' }
        }
        const skill = getSkillInfo(item.learnSkillId)
        if (!skill) return { success: false, message: '技能不存在（目录未加载）' }
        if (skill.classId !== p.classId) return { success: false, message: `职业不符，需要【${skill.classId}】职业` }
        if (p.skills.includes(item.learnSkillId)) return { success: false, message: '已掌握该技能' }

        const np = { ...p, skills: [...p.skills, item.learnSkillId] }
        const ns = { ...s.classSaves }
        if (s.activeClassId) ns[s.activeClassId] = { ...ns[s.activeClassId], player: np }
        // 消耗技能书
        const newInv = s.inventory
          .map((i) => (i.uid === itemUid ? { ...i, quantity: i.quantity - 1 } : i))
          .filter((i) => i.quantity > 0)
        set({ player: np, classSaves: ns, inventory: newInv })
        return { success: true, message: `学会了【${skill.name}】！` }
      },

      // ─── 使用消耗品 ───
      useConsumable: (itemUid) => {
        const s = get()
        const p = s.player
        if (!p) return { success: false, message: '请先创建角色' }
        const item = s.inventory.find((i) => i.uid === itemUid)
        if (!item || item.type !== 'consumable') return { success: false, message: '该物品无法使用' }
        const effect = item.effect || getItemInfo(item.id)?.effect
        if (!effect) return { success: false, message: '该物品无法在背包中使用' }

        let msg = ''
        if (typeof effect.heal === 'number') {
          const before = p.hp
          const np = { ...p, hp: Math.min(p.maxHp, p.hp + (effect.heal as number)) }
          const ns = { ...s.classSaves }
          if (s.activeClassId) ns[s.activeClassId] = { ...ns[s.activeClassId], player: np }
          set({ player: np, classSaves: ns })
          msg = `恢复了 ${np.hp - before} 点生命`
        } else if (typeof effect.restoreMp === 'number') {
          const before = p.mp
          const np = { ...p, mp: Math.min(p.maxMp, p.mp + (effect.restoreMp as number)) }
          const ns = { ...s.classSaves }
          if (s.activeClassId) ns[s.activeClassId] = { ...ns[s.activeClassId], player: np }
          set({ player: np, classSaves: ns })
          msg = `恢复了 ${np.mp - before} 点法力`
        } else {
          return { success: false, message: '该物品需要在战斗中使用' }
        }

        const newInv = get().inventory
          .map((i) => (i.uid === itemUid ? { ...i, quantity: i.quantity - 1 } : i))
          .filter((i) => i.quantity > 0)
        set({ inventory: newInv })
        return { success: true, message: msg }
      },

      // ─── 铁匠铺：装备强化 / 分解 / 合成 ───
      countItemById: (itemId) => {
        return get().inventory.filter((i) => i.id === itemId).reduce((sum, i) => sum + i.quantity, 0)
      },

      enhanceItem: (itemUid, options) => {
        const s = get()
        const p = s.player
        if (!p) return { success: false, message: '请先创建角色' }

        // 找装备：背包 或 已装备
        const invIdx = s.inventory.findIndex((i) => i.uid === itemUid)
        let equipSlot: keyof Equipment | null = null
        let item: Item | null = null
        if (invIdx >= 0) {
          item = s.inventory[invIdx]
        } else {
          for (const [slot, eq] of Object.entries(s.equipment)) {
            if (eq && eq.uid === itemUid) {
              equipSlot = slot as keyof Equipment
              item = eq
              break
            }
          }
        }
        if (!item) return { success: false, message: '装备不存在' }
        if (item.type !== 'equipment') return { success: false, message: '只能强化装备' }

        const curLevel = item.enhanceLevel || 0
        if (curLevel >= ENHANCE_MAX_LEVEL) return { success: false, message: '已达最高强化等级' }

        // 消耗核算
        const cost = getEnhanceCost(curLevel)
        const goldCost = Math.max(10, Math.floor((item.value || 50) * (curLevel + 1) * 0.5))
        const haveStone = s.inventory.filter((i) => i.id === cost.stoneId).reduce((n, i) => n + i.quantity, 0)
        if (haveStone < cost.count) return { success: false, message: `${cost.stoneName}不足（需要 ${cost.count}，现有 ${haveStone}）` }
        if (p.gold < goldCost) return { success: false, message: `金币不足（需要 ${goldCost}）` }

        // 保护符 / 幸运石
        const useProtect = !!options?.useProtect
        const useLucky = !!options?.useLucky
        if (useProtect && s.inventory.filter((i) => i.id === 'enhance_protect').reduce((n, i) => n + i.quantity, 0) < 1) {
          return { success: false, message: '没有强化保护符' }
        }
        if (useLucky && s.inventory.filter((i) => i.id === 'enhance_lucky').reduce((n, i) => n + i.quantity, 0) < 1) {
          return { success: false, message: '没有幸运强化石' }
        }

        // 扣材料与金币
        const removeById = (inv: Item[], id: string, n: number): Item[] => {
          let left = n
          return inv.map((i) => {
            if (i.id !== id || left <= 0) return i
            const take = Math.min(i.quantity, left)
            left -= take
            return { ...i, quantity: i.quantity - take }
          }).filter((i) => i.quantity > 0)
        }
        let newInv = removeById([...s.inventory], cost.stoneId, cost.count)
        if (useLucky) newInv = removeById(newInv, 'enhance_lucky', 1)

        // 判定
        const rate = Math.min(100, ENHANCE_SUCCESS_RATES[curLevel] + (useLucky ? 15 : 0))
        const roll = Math.random() * 100
        const success = roll < rate
        let newLevel = curLevel
        let protectedUsed = false
        let message: string

        if (success) {
          newLevel = curLevel + 1
          message = `强化成功！${item.name} +${newLevel}`
        } else {
          if (curLevel >= 5) {
            if (useProtect) {
              protectedUsed = true
              newInv = removeById(newInv, 'enhance_protect', 1)
              message = `强化失败，保护符生效，保持 +${curLevel}`
            } else {
              newLevel = curLevel >= 10 ? curLevel - 2 : curLevel - 1
              message = `强化失败！${item.name} 降为 +${newLevel}`
            }
          } else {
            message = `强化失败，等级保持 +${curLevel}`
          }
        }

        // 应用新等级
        const newItem: Item = { ...item, enhanceLevel: newLevel }
        if (invIdx >= 0) {
          newInv = newInv.map((i) => (i.uid === itemUid ? newItem : i))
        }
        const newEquip = equipSlot ? { ...s.equipment, [equipSlot]: newItem } : s.equipment

        // 已装备：调整玩家属性（新旧有效属性差值）
        let np: Player = { ...p, gold: p.gold - goldCost }
        if (equipSlot) {
          const delta: Record<string, number> = {}
          const oldEff = getEffectiveStats(item)
          const newEff = getEffectiveStats(newItem)
          for (const k of new Set([...Object.keys(oldEff), ...Object.keys(newEff)])) {
            delta[k] = (newEff[k] || 0) - (oldEff[k] || 0)
          }
          np = applyStatDelta(np, delta)
        }

        const ns = { ...s.classSaves }
        if (s.activeClassId) ns[s.activeClassId] = { player: np, equipment: newEquip }
        set({ inventory: newInv, equipment: newEquip, player: np, classSaves: ns })

        return { success, message: `${message}（成功率 ${rate}%${protectedUsed ? '，消耗保护符×1' : ''}）` }
      },

      reforgeAffixes: (itemUid, useDiamond) => {
        const s = get()
        const p = s.player
        if (!p) return { success: false, message: '请先创建角色' }

        // 找装备：背包 或 已装备
        const invIdx = s.inventory.findIndex((i) => i.uid === itemUid)
        let equipSlot: keyof Equipment | null = null
        let item: Item | null = null
        if (invIdx >= 0) {
          item = s.inventory[invIdx]
        } else {
          for (const [slot, eq] of Object.entries(s.equipment)) {
            if (eq && eq.uid === itemUid) { equipSlot = slot as keyof Equipment; item = eq; break }
          }
        }
        if (!item) return { success: false, message: '装备不存在' }
        if (item.type !== 'equipment') return { success: false, message: '只能重铸装备' }

        const maxAffixes = QUALITY_MAX_AFFIXES[item.quality] ?? 0
        if (maxAffixes <= 0) return { success: false, message: '普通品质没有副词条，无法重铸' }

        // 费用核算
        const setTier = item.setTier || 1
        let np: Player = { ...p }
        if (useDiamond) {
          if ((p.diamonds || 0) < REFORGE_DIAMOND_COST) return { success: false, message: `钻石不足（需要 ${REFORGE_DIAMOND_COST}）` }
          np.diamonds = (np.diamonds || 0) - REFORGE_DIAMOND_COST
        } else {
          const goldCost = getReforgeGoldCost(setTier, item.quality)
          if (p.gold < goldCost) return { success: false, message: `金币不足（需要 ${goldCost}）` }
          np.gold = p.gold - goldCost
        }

        // 剥离旧词条 → 重新 roll → 合并
        const main = extractMainStats(item)
        const affixes = rollAffixes(main, item.quality, setTier, !!useDiamond)
        const stats: Record<string, number> = { ...main }
        for (const [k, v] of Object.entries(affixes)) stats[k] = (stats[k] || 0) + v
        const newItem: Item = { ...item, stats, affixes }

        let newInv = s.inventory
        if (invIdx >= 0) newInv = s.inventory.map((i) => (i.uid === itemUid ? newItem : i))
        const newEquip = equipSlot ? { ...s.equipment, [equipSlot]: newItem } : s.equipment

        // 已装备：按有效属性差值调整玩家属性
        if (equipSlot) {
          const delta: Record<string, number> = {}
          const oldEff = getEffectiveStats(item)
          const newEff = getEffectiveStats(newItem)
          for (const k of new Set([...Object.keys(oldEff), ...Object.keys(newEff)])) {
            delta[k] = (newEff[k] || 0) - (oldEff[k] || 0)
          }
          np = applyStatDelta(np, delta)
        }

        const ns = { ...s.classSaves }
        if (s.activeClassId) ns[s.activeClassId] = { player: np, equipment: newEquip }
        set({ inventory: newInv, equipment: newEquip, player: np, classSaves: ns })

        return { success: true, message: `重铸完成，获得 ${Object.keys(affixes).length} 条新词条${useDiamond ? '（钻石重铸·高值）' : ''}` }
      },

      socketGem: (itemUid, gemUid) => {
        const s = get()
        const p = s.player
        if (!p) return { success: false, message: '请先创建角色' }

        // 找装备：背包 或 已装备
        const invIdx = s.inventory.findIndex((i) => i.uid === itemUid)
        let equipSlot: keyof Equipment | null = null
        let item: Item | null = null
        if (invIdx >= 0) item = s.inventory[invIdx]
        else {
          for (const [slot, eq] of Object.entries(s.equipment)) {
            if (eq && eq.uid === itemUid) { equipSlot = slot as keyof Equipment; item = eq; break }
          }
        }
        if (!item) return { success: false, message: '装备不存在' }
        if (item.type !== 'equipment') return { success: false, message: '只能给装备镶嵌宝石' }

        const sockets = getSocketCount(item.quality)
        const gems = [...(item.gems || [])]
        if (sockets <= 0) return { success: false, message: '该品质没有孔位' }
        if (gems.length >= sockets) return { success: false, message: '孔位已满' }

        // 找宝石（必须是带属性的材料）
        const gemIdx = s.inventory.findIndex((i) => i.uid === gemUid)
        const gem = gemIdx >= 0 ? s.inventory[gemIdx] : null
        if (!gem) return { success: false, message: '宝石不存在' }
        const gemDef = getItemInfo(gem.id)
        if (!gemDef?.stats || Object.keys(gemDef.stats).length === 0) return { success: false, message: '该物品不是可镶嵌宝石' }

        gems.push(gem.id)
        const newItem: Item = { ...item, gems }

        // 扣宝石
        let newInv = s.inventory.map((i) => (i.uid === gemUid ? { ...i, quantity: i.quantity - 1 } : i)).filter((i) => i.quantity > 0)
        if (invIdx >= 0) newInv = newInv.map((i) => (i.uid === itemUid ? newItem : i))
        const newEquip = equipSlot ? { ...s.equipment, [equipSlot]: newItem } : s.equipment

        let np: Player = { ...p }
        if (equipSlot) np = applyStatDelta(np, getGemStats({ gems: [gem.id] } as Item))

        const ns = { ...s.classSaves }
        if (s.activeClassId) ns[s.activeClassId] = { player: np, equipment: newEquip }
        set({ inventory: newInv, equipment: newEquip, player: np, classSaves: ns })
        return { success: true, message: `镶嵌成功：${gem.name} → ${item.name}` }
      },

      unsocketGem: (itemUid, gemIndex) => {
        const s = get()
        const p = s.player
        if (!p) return { success: false, message: '请先创建角色' }

        const invIdx = s.inventory.findIndex((i) => i.uid === itemUid)
        let equipSlot: keyof Equipment | null = null
        let item: Item | null = null
        if (invIdx >= 0) item = s.inventory[invIdx]
        else {
          for (const [slot, eq] of Object.entries(s.equipment)) {
            if (eq && eq.uid === itemUid) { equipSlot = slot as keyof Equipment; item = eq; break }
          }
        }
        if (!item || !item.gems || gemIndex < 0 || gemIndex >= item.gems.length) {
          return { success: false, message: '宝石不存在' }
        }
        const gemId = item.gems[gemIndex]
        const gemDef = getItemInfo(gemId)
        const gems = item.gems.filter((_, i) => i !== gemIndex)
        const newItem: Item = { ...item, gems }

        // 宝石返还背包
        let newInv = [...s.inventory]
        const exist = newInv.find((i) => i.id === gemId)
        if (exist) newInv = newInv.map((i) => (i.id === gemId ? { ...i, quantity: i.quantity + 1 } : i))
        else if (gemDef) {
          newInv.push({ uid: `gem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, id: gemId, name: gemDef.name, type: 'material', quality: gemDef.quality, quantity: 1, desc: gemDef.desc || '', value: gemDef.value })
        }
        if (invIdx >= 0) newInv = newInv.map((i) => (i.uid === itemUid ? newItem : i))
        const newEquip = equipSlot ? { ...s.equipment, [equipSlot]: newItem } : s.equipment

        let np: Player = { ...p }
        if (equipSlot) {
          const neg: Record<string, number> = {}
          for (const [k, v] of Object.entries(getGemStats({ gems: [gemId] } as Item))) neg[k] = -(v as number)
          np = applyStatDelta(np, neg)
        }

        const ns = { ...s.classSaves }
        if (s.activeClassId) ns[s.activeClassId] = { player: np, equipment: newEquip }
        set({ inventory: newInv, equipment: newEquip, player: np, classSaves: ns })
        return { success: true, message: `已卸下 ${gemDef?.name || gemId}，返还背包` }
      },

      disassembleItem: (itemUid) => {
        const s = get()
        const item = s.inventory.find((i) => i.uid === itemUid)
        if (!item) return { success: false, message: '物品不存在' }
        if (item.type !== 'equipment') return { success: false, message: '只能分解装备' }

        const gold = getDisassembleGold(item)
        let newInv = s.inventory.filter((i) => i.uid !== itemUid)
        // 已镶嵌宝石返还背包
        let returned = 0
        for (const gid of item.gems || []) {
          const gemDef = getItemInfo(gid)
          if (!gemDef) continue
          returned++
          const exist = newInv.find((i) => i.id === gid)
          if (exist) newInv = newInv.map((i) => (i.id === gid ? { ...i, quantity: i.quantity + 1 } : i))
          else newInv.push({ uid: `gem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, id: gid, name: gemDef.name, type: 'material', quality: gemDef.quality, quantity: 1, desc: gemDef.desc || '', value: gemDef.value })
        }
        set({ inventory: newInv })
        get().addPlayerGold(gold)
        return { success: true, message: `分解 ${getItemDisplayName(item)}，获得金币 ×${gold}${returned ? `，返还宝石 ×${returned}` : ''}` }
      },

      disassembleTempItem: (itemUid) => {
        const s = get()
        const item = s.tempBag.find((i) => i.uid === itemUid)
        if (!item) return { success: false, message: '物品不存在' }
        if (item.type !== 'equipment') return { success: false, message: '只能分解装备' }
        const gold = getDisassembleGold(item)
        set({ tempBag: s.tempBag.filter((i) => i.uid !== itemUid) })
        get().addPlayerGold(gold)
        return { success: true, message: `分解 ${getItemDisplayName(item)}，获得金币 ×${gold}` }
      },

      addTempItem: (item) => {
        const s = get()
        // 非装备类可堆叠
        if (item.type !== 'equipment') {
          const existing = s.tempBag.find((i) => i.id === item.id)
          if (existing) {
            set({ tempBag: s.tempBag.map((i) => (i.id === item.id ? { ...i, quantity: i.quantity + item.quantity } : i)) })
            return
          }
        }
        set({ tempBag: [...s.tempBag, item] })
      },

      transferTempBag: () => {
        const s = get()
        const count = s.tempBag.length
        if (count === 0) return 0
        let inventory = [...s.inventory]
        for (const item of s.tempBag) {
          if (item.type !== 'equipment') {
            const existing = inventory.find((i) => i.id === item.id)
            if (existing) {
              inventory = inventory.map((i) => (i.id === item.id ? { ...i, quantity: i.quantity + item.quantity } : i))
              continue
            }
          }
          inventory.push(item)
        }
        set({ tempBag: [], inventory })
        return count
      },

      addPlayerDiamonds: (amount) => {
        const s = get()
        if (!s.player) return
        const np = { ...s.player, diamonds: (s.player.diamonds || 0) + amount }
        const ns = { ...s.classSaves }
        if (s.activeClassId) ns[s.activeClassId] = { ...ns[s.activeClassId], player: np }
        set({ player: np, classSaves: ns })
      },

      craftStone: (recipe) => {
        const s = get()
        const recipes = {
          low: { from: 'enhance_shard', fromName: '强化石碎片', need: 10, to: 'enhance_stone_low', toName: '下级强化石' },
          mid: { from: 'enhance_stone_low', fromName: '下级强化石', need: 3, to: 'enhance_stone_mid', toName: '中级强化石' },
          high: { from: 'enhance_stone_mid', fromName: '中级强化石', need: 3, to: 'enhance_stone_high', toName: '上级强化石' },
        } as const
        const r = recipes[recipe]
        const have = s.inventory.filter((i) => i.id === r.from).reduce((n, i) => n + i.quantity, 0)
        if (have < r.need) return { success: false, message: `${r.fromName}不足（需要 ${r.need}，现有 ${have}）` }

        let left = r.need
        let newInv = s.inventory.map((i) => {
          if (i.id !== r.from || left <= 0) return i
          const take = Math.min(i.quantity, left)
          left -= take
          return { ...i, quantity: i.quantity - take }
        }).filter((i) => i.quantity > 0)

        const cat = getItemInfo(r.to)
        const existing = newInv.find((i) => i.id === r.to)
        if (existing) {
          newInv = newInv.map((i) => (i.id === r.to ? { ...i, quantity: i.quantity + 1 } : i))
        } else {
          newInv = [...newInv, {
            uid: `stone_${Date.now()}`, id: r.to, name: r.toName,
            type: 'material' as const, quality: (cat?.quality || 'fine') as Item['quality'],
            quantity: 1, desc: cat?.desc || r.toName, value: cat?.value,
          }]
        }
        set({ inventory: newInv })
        return { success: true, message: `合成成功：${r.toName} ×1` }
      },

      // ─── Dungeon ───
      setCurrentDungeon: (d) => set({ currentDungeon: d }),
      setCurrentRoomId: (id) => set({ currentRoomId: id }),
      setRoomInfo: (r) => set({ roomInfo: r }),
      setDungeonRooms: (r) => set({ dungeonRooms: r }),
      addExploredRoom: (id) => set((s) => ({ exploredRooms: new Set([...s.exploredRooms, id]) })),
      resetExploredRooms: () => set({ exploredRooms: new Set() }),

      // ─── Combat ───
      setInCombat: (v) => set(v ? { inCombat: v, skillCooldowns: {}, potionCooldown: 0 } : { inCombat: v, skillCooldowns: {}, potionCooldown: 0 }),
      setBattleMode: (m) => set({ battleMode: m }),

      setSkillCooldowns: (cd) => set({ skillCooldowns: cd }),
      setPotionCooldown: (v) => set({ potionCooldown: Math.max(0, Math.floor(v)) }),

      moveSkill: (skillId, dir) => {
        const s0 = get()
        if (!s0.player) return
        const skills = [...s0.player.skills]
        const i = skills.indexOf(skillId)
        const j = i + dir
        if (i === -1 || j < 0 || j >= skills.length) return
        ;[skills[i], skills[j]] = [skills[j], skills[i]]
        const np = { ...s0.player, skills }
        const ns = { ...s0.classSaves }
        if (s0.activeClassId) ns[s0.activeClassId] = { ...ns[s0.activeClassId], player: np }
        set({ player: np, classSaves: ns })
      },
      setCombatEnemies: (e) => set({ combatEnemies: e }),
      addCombatLog: (log) => set((s) => ({ combatLogs: [...s.combatLogs, log] })),
      setCombatEnded: (v) => set({ combatEnded: v }),
      setCombatVictory: (v) => set({ combatVictory: v }),
      setPlayerStatuses: (s) => set({ playerStatuses: s }),
      resetCombat: () => set({ inCombat: false, combatEnemies: [], combatLogs: [], combatEnded: false, combatVictory: false, playerStatuses: [], potionCooldown: 0 }),
      resetDungeon: () => set({ currentDungeon: null, currentRoomId: 0, exploredRooms: new Set(), roomInfo: null, dungeonRooms: [] }),

      // Auto Explore
      setAutoExploring: (v) => set({ isAutoExploring: v }),
      addAutoLog: (log) => set((s) => ({ autoExploreLogs: [...s.autoExploreLogs.slice(-49), `[${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}] ${log}`] })),
      updateAutoStats: (stats) => set((s) => ({ autoExploreStats: { ...s.autoExploreStats, ...stats } })),
      clearAutoLogs: () => set({ autoExploreLogs: [] }),
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        isLoggedIn: state.isLoggedIn,
        playerName: state.playerName,
        classSaves: state.classSaves,
        activeClassId: state.activeClassId,
        lastClassSwitch: state.lastClassSwitch,
        switchCooldownMs: state.switchCooldownMs,
        inventory: state.inventory,        // SHARED — persisted once
        player: state.player,
        equipment: state.equipment,
        tempBag: state.tempBag,          // 未结算的探索战利品
        settings: state.settings,
        taskState: state.taskState,
        lawful: state.lawful,
        rift: state.rift,
        riftInBattle: state.riftInBattle,
        talents: state.talents,
        isAutoExploring: state.isAutoExploring,
        exploreLayer: state.exploreLayer,
        exploreWave: state.exploreWave,
        lawfulInBattle: state.lawfulInBattle,
      }),
      onRehydrateStorage: () => (state) => {
        if (state) {
          state.exploredRooms = new Set()
          state.combatLogs = []
          state.inCombat = false
          state.playerStatuses = []
          state.tempBag = state.tempBag || []
          state.lawful = state.lawful || { layer: 1, best: 0 }
          state.rift = state.rift || { date: '', stage: 1, clearedDate: '' }
          state.riftInBattle = state.riftInBattle || false
          state.talents = state.talents || {}
          state.taskState = state.taskState || { ...DEFAULT_TASK_STATE, daily: { ...EMPTY_PROGRESS }, totals: { ...EMPTY_PROGRESS } }
          state.settings = { autoDisassemble: false, autoDisassembleMaxQuality: 'common', autoPotion: false, autoPotionThreshold: 50, ...(state.settings || {}) }
          if (!state.settings.autoDisassembleRules) {
            const th = QUALITY_RANK[state.settings.autoDisassembleMaxQuality] ?? 0
            state.settings.autoDisassembleRules = {
              ...DEFAULT_DISASSEMBLE_RULES,
              qualities: Object.keys(QUALITY_RANK).filter((q) => (QUALITY_RANK[q] ?? 0) <= th),
            }
          }
          state.combatEnemies = []
          state.combatEnded = false
          state.combatVictory = false
          state.isAutoExploring = state.isAutoExploring || false
          state.lawfulInBattle = state.lawfulInBattle || false
          state.autoExploreLogs = []
          // 旧存档迁移：没有技能的角色补发初始技能
          const fixSkills = (p: Player | null | undefined) => {
            if (p && p.skills.length === 0 && STARTER_SKILLS[p.classId]) {
              p.skills = [...STARTER_SKILLS[p.classId]]
            }
            if (p) {
              if (p.diamonds == null) p.diamonds = 0
              if (!p.tier || p.tier < 1) p.tier = 1
              if (!p.maxLayer || p.maxLayer < 1) p.maxLayer = 1
              // 体质/意志迁移：基础值 + (等级-1)×成长，并一次性补体质生命
              if (p.con == null || p.wil == null) {
                const base = DEFAULT_CLASS_STATS[p.classId] || DEFAULT_CLASS_STATS.warrior
                const g = CLASS_CON_WIL_GROWTH[p.classId] || { con: 1, wil: 1 }
                p.con = (base.con ?? 6) + (p.level - 1) * g.con
                p.wil = (base.wil ?? 6) + (p.level - 1) * g.wil
                const bonus = p.con * 8
                p.maxHp += bonus
                p.hp = Math.min(p.maxHp, p.hp + bonus)
              }
            }
          }
          fixSkills(state.player)
          Object.values(state.classSaves || {}).forEach((cs) => fixSkills(cs?.player))
          // 旧货币（铜币/银币/旧金币）折合金币
          const LEGACY: Record<string, number> = { coin_copper: 1, coin_silver: 10 }
          let goldFromLegacy = 0
          state.inventory = (state.inventory || []).filter((it) => {
            if (LEGACY[it.id]) { goldFromLegacy += it.quantity * LEGACY[it.id]; return false }
            if (it.id === 'coin_gold' && it.type === 'currency') { goldFromLegacy += it.quantity * 100; return false }
            return true
          })
          if (goldFromLegacy > 0 && state.player) {
            state.player.gold += goldFromLegacy
          }
        }
      },
    }
  )
)

// ─── 构筑锁定 ───
// 战斗会话期间（任一玩法战斗标记为真）冻结一份开战构筑快照，供 snapshotBattleStats 使用；
// 会话内换装/调技能/改天赋只更新存档与面板显示，进行中的战斗不受影响；
// 会话结束（全部标记复位）后清除快照并标记 freshBuildPending，
// 下一场服务端战斗将以 freshBuild 重建构筑缓存（新搭配此时生效）。
const BUILD_LOCK_KEYS = ['maxHp', 'maxMp', 'atk', 'def', 'mag', 'mdef', 'agi', 'luk', 'con', 'wil'] as const
function captureBuildLock(p: Player): NonNullable<GameState['lockedBuild']> {
  const stats: Record<string, number> = {}
  for (const k of BUILD_LOCK_KEYS) stats[k] = (p as unknown as Record<string, number>)[k] || 0
  return { stats, skills: [...(p.skills || [])], mods: { ...getPlayerMods().combat } }
}
// 连续两场战斗之间会有短暂的标记间隙（战斗结束 → 下一场开战），
// 这里加解锁宽限：只有所有战斗标记持续清零超过宽限期，才认为本次玩法会话结束。
// 切换玩法时 confirmSwitchBattle 会主动清空 lockedBuild，因此跨玩法仍即时换构筑。
const BUILD_UNLOCK_GRACE_MS = 2500
let buildUnlockTimer: ReturnType<typeof setTimeout> | null = null
useGameStore.subscribe((s) => {
  const locked = s.inCombat || s.isAutoExploring || s.riftInBattle || s.lawfulInBattle
  if (locked) {
    if (buildUnlockTimer) {
      clearTimeout(buildUnlockTimer)
      buildUnlockTimer = null
    }
    if (!s.lockedBuild && s.player) {
      useGameStore.setState({ lockedBuild: captureBuildLock(s.player) })
    }
    return
  }
  if (s.lockedBuild && !buildUnlockTimer) {
    buildUnlockTimer = setTimeout(() => {
      buildUnlockTimer = null
      const cur = useGameStore.getState()
      const stillLocked = cur.inCombat || cur.isAutoExploring || cur.riftInBattle || cur.lawfulInBattle
      if (!stillLocked && cur.lockedBuild) {
        useGameStore.setState({ lockedBuild: null, freshBuildPending: true })
      }
    }, BUILD_UNLOCK_GRACE_MS)
  }
})

// 调试句柄：控制台可直接查看 store 状态
;(globalThis as unknown as { __gameStore?: typeof useGameStore }).__gameStore = useGameStore

// ─── Starter Items ───
function getStarterItems(classId: string): Item[] {
  const common: Item[] = [
    { uid: `hp_${Date.now()}_1`, id: 'hp_small', name: '小型生命药水', type: 'consumable', quality: 'common', quantity: 5, desc: '恢复 50 点 HP' },
    { uid: `hp_${Date.now()}_2`, id: 'mp_small', name: '小型法力药水', type: 'consumable', quality: 'common', quantity: 3, desc: '恢复 30 点 MP' },
    { uid: `scroll_${Date.now()}`, id: 'scroll_town', name: '回城卷轴', type: 'consumable', quality: 'fine', quantity: 1, desc: '返回城镇' },
  ]

  const weapons: Record<string, Item> = {
    warrior:  { uid: `w_${Date.now()}`, id: 'sword_trainee', name: '训练用剑', type: 'equipment', slot: 'weapon', quality: 'common', quantity: 1, desc: '新兵训练用的铁剑', stats: { atk: 3 } },
    mage:     { uid: `w_${Date.now()}`, id: 'wand_apprentice', name: '学徒法杖', type: 'equipment', slot: 'weapon', quality: 'common', quantity: 1, desc: '法师学徒的基础法杖', stats: { mag: 3 } },
    assassin: { uid: `w_${Date.now()}`, id: 'dagger_trainee', name: '训练匕首', type: 'equipment', slot: 'weapon', quality: 'common', quantity: 1, desc: '轻巧的训练匕首', stats: { atk: 3, agi: 1 } },
    ranger:   { uid: `w_${Date.now()}`, id: 'bow_trainee', name: '训练短弓', type: 'equipment', slot: 'weapon', quality: 'common', quantity: 1, desc: '基础训练短弓', stats: { atk: 2, agi: 1 } },
    priest:   { uid: `w_${Date.now()}`, id: 'mace_trainee', name: '祈祷之锤', type: 'equipment', slot: 'weapon', quality: 'common', quantity: 1, desc: '祭司训练用锤', stats: { atk: 1, mag: 2 } },
    warlock:  { uid: `w_${Date.now()}`, id: 'orb_trainee', name: '灵魂之球', type: 'equipment', slot: 'weapon', quality: 'common', quantity: 1, desc: '术士训练用法器', stats: { mag: 3 } },
  }

  return [...common, weapons[classId] || weapons.warrior]
}
