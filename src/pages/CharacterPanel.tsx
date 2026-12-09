import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router'
import { ArrowLeft, User, Swords, Shield, Sparkles, Zap, Heart, Brain, Wind, Star, Droplets, Clock, BookOpen, Lock, Crown, X } from 'lucide-react'
import { useGameStore, getEffectiveStats, getEquipScale, getItemDisplayName, getDerivedStats, getEquipmentAffixMods, getPlayerMods, PCT_AFFIX_KEYS, STAT_NAMES, getExpNeed, DEFAULT_CLASS_STATS, CLASS_CON_WIL_GROWTH, type Item } from '@/stores/gameStore'
import { trpc } from '@/providers/trpc'
import { loadCatalogs, onCatalogLoaded, getSkillInfo, getLearnableSkills, getTierName, getTierRules, FALLBACK_TIER_NAMES, getSetInfo, getItemInfo, computeSetBonuses, getClassInfo, getSkillMasteryCfg, masteryNeed } from '@/lib/catalog'
import { getAffixRollRange, getMainRollRange, applyEnhanceToRange, applyEnhance } from '@/lib/affixes'
import { charApi } from '@/lib/char-api'
import { useT } from '@/lib/i18n'

const qualityColors: Record<string, string> = {
  common: '#8B949E', fine: '#3FB950', rare: '#58A6FF', epic: '#A371F7', legendary: '#C9A84C', mythic: '#F85149', eternal: '#7EE7F5',
}
const qualityNames: Record<string, string> = {
  common: '普通', fine: '精致', rare: '稀有', epic: '史诗', legendary: '传说', mythic: '神话', eternal: '永恒',
}

/** 词条数值格式化：百分比类显示 +N% */
function formatAffixValue(stat: string, val: number): string {
  return PCT_AFFIX_KEYS.has(stat) ? `+${val}%` : `+${val}`
}

/** roll 区间格式化：百分比类显示 lo%~hi% */
function formatRollRange(stat: string, range: [number, number]): string {
  const [lo, hi] = range
  return PCT_AFFIX_KEYS.has(stat) ? `${lo}%~${hi}%` : `${lo}~${hi}`
}

/** 属性说明（与战斗公式保持一致） */
const STAT_INFO: Record<string, string> = {
  hp: '受到攻击时扣除生命，归零即战败。战斗中可依靠体质回血、吸血、击杀回血恢复。',
  mp: '释放技能需要消耗法力，法力不足时技能无法释放。意志提供每回合回蓝。',
  atk: '决定普通攻击与物理技能的伤害，受目标防御力减免。',
  def: '降低受到的物理伤害。',
  mag: '决定魔法技能的伤害与治疗技能的治疗量。',
  mdef: '降低受到的魔法伤害。',
  agi: '每点 +0.3% 闪避率（上限 30%），并决定战斗中的出手顺序。',
  luk: '每点 +0.2% 暴击率（上限 30%）、+1% 掉落数量、+2% 金币获取。',
  con: '每点提供：+0.6% 物理异常抵抗（上限 60%）、+0.3 每回合回血、+0.2 附加物防。',
  wil: '每点提供：+0.6% 精神异常抵抗（上限 60%）、+0.5 每回合回蓝、+0.2 附加魔防。',
}

/** 面板值 → 构成该值的上限字段（hp/mp 面板显示当前值，构成按上限拆解） */
const STAT_TOTAL_KEY: Record<string, string> = { hp: 'maxHp', mp: 'maxMp' }

/** 面板值对应的百分比修正词条（装备词条 + 天赋） */
const STAT_PCT_KEY: Record<string, string> = { atk: 'atkPct', def: 'defPct', mag: 'magPct', mdef: 'mdefPct' }

/** 异常状态说明：[名称, 效果, 主要来源]（与战斗配置一致） */
const PHYS_AILMENTS: Array<[string, string, string]> = [
  ['流血', '每回合损失 3% 最大生命', '怪物：烈焰吐息、岩浆爆发'],
  ['中毒', '每回合损失 2.5% 最大生命', '玩家：毒刃/毒箭/淬毒 · 怪物：毒牙撕咬、毒液飞溅'],
  ['眩晕', '无法行动', '玩家：盾击/猛力冲锋/寒冰箭/冰封术 · 怪物：猛击/熔岩猛击/冰冻禁锢'],
  ['减速', '敏捷减半（影响闪避与出手顺序）', '玩家：陷阱 · 怪物：蛛网束缚/寒触/冰霜新星/暴风雪'],
  ['致残', '攻击力 -30%', '怪物：碎骨重击（僵尸、黑曜石傀儡、矿脉巨像）'],
]
const MENTAL_AILMENTS: Array<[string, string, string]> = [
  ['沉默', '无法释放技能', '怪物：幽灵之触/虚空尖啸/灰烬之云'],
  ['恐惧', '50% 概率无法行动', '怪物：恐惧嚎叫、虚空低语'],
  ['魅惑', '50% 概率无法行动', '怪物：魅惑之音（雪羽鹰身女妖、血族侍从、裂隙魅影）'],
  ['诅咒', '攻击力与魔法力 -20%', '怪物：灵魂汲取/虚空之触/熵力场'],
  ['混乱', '50% 概率攻击自己', '怪物：精神撕裂'],
]

// 职业中文名映射
const CLASS_NAMES: Record<string, string> = {
  warrior: '战士', mage: '法师', assassin: '刺客',
  ranger: '游侠', priest: '牧师', warlock: '术士',
}

const CLASS_COLORS: Record<string, string> = {
  warrior: '#F85149', mage: '#58A6FF', assassin: '#A371F7',
  ranger: '#3FB950', priest: '#C9A84C', warlock: '#FF7B72',
}

export default function CharacterPanel() {
  const t = useT()
  const navigate = useNavigate()
  const store = useGameStore()
  const [activeTab, setActiveTab] = useState<'stats' | 'skills' | 'equipment' | 'tier' | 'awaken'>('stats')
  const [cooldownLeft, setCooldownLeft] = useState(0)
  const [switchMsg, setSwitchMsg] = useState('')
  // 装备属性弹窗
  const [equipDetail, setEquipDetail] = useState<{ slot: string; item: Item } | null>(null)
  // 属性说明弹窗
  const [statDetail, setStatDetail] = useState<string | null>(null)

  const classesQuery = trpc.game.getClasses.useQuery()

  // 加载物品/技能目录并触发刷新
  const [, setCatalogReady] = useState(false)
  useEffect(() => {
    loadCatalogs()
    return onCatalogLoaded(() => setCatalogReady(true))
  }, [])

  const livePlayer = store.player
  const inCombat = useGameStore((s) => s.inCombat)
  const buildLocked = useGameStore((s) => s.lockedBuild != null)
  // 战斗期间冻结面板：数值变化（掉血/耗蓝等）不影响角色页签显示，战斗结束后恢复实时
  const [frozen, setFrozen] = useState<typeof livePlayer>(null)
  useEffect(() => {
    if (inCombat && useGameStore.getState().player) setFrozen(useGameStore.getState().player)
    else setFrozen(null)
  }, [inCombat])
  const player = inCombat && frozen ? frozen : livePlayer
  const savedClassIds = store.getSavedClassIds()
  const allClasses = classesQuery.data || []

  // Cooldown timer
  useEffect(() => {
    const timer = setInterval(() => {
      const remaining = store.getClassCooldownRemaining()
      setCooldownLeft(remaining)
    }, 1000)
    return () => clearInterval(timer)
  }, [store.lastClassSwitch])

  // Show switch message briefly
  useEffect(() => {
    if (!switchMsg) return
    const t = setTimeout(() => setSwitchMsg(''), 3000)
    return () => clearTimeout(t)
  }, [switchMsg])

  const playerClass = allClasses.find((c) => c.id === store.activeClassId)

  const handleCreateClass = async (classId: string) => {
    const cls = allClasses.find((c) => c.id === classId)
    if (!cls) return
    const r = await charApi.createPlayer(classId)
    if (!r.success) setSwitchMsg(r.message)
  }

  const handleSwitchClass = async (classId: string) => {
    const r = await charApi.switchClass(classId)
    setSwitchMsg(r.message)
  }

  // Stat icons & names
  const statIcons: Record<string, React.ReactNode> = {
    hp: <Heart size={14} />, mp: <Droplets size={14} />, atk: <Swords size={14} />,
    def: <Shield size={14} />, mag: <Sparkles size={14} />, mdef: <Brain size={14} />,
    agi: <Wind size={14} />, luk: <Star size={14} />,
    con: <Shield size={14} />, wil: <Sparkles size={14} />,
  }
  const statNames: Record<string, string> = {
    hp: '生命值', mp: '法力值', atk: '攻击力', def: '防御力',
    mag: '魔法力', mdef: '魔防', agi: '敏捷', luk: '幸运',
    con: '体质', wil: '意志',
  }

  // Equipment slot names
  const equipSlotNames: Record<string, string> = {
    weapon: '武器', helmet: '头盔', armor: '胸甲',
    leggings: '护腿', boots: '靴子', necklace: '项链',
    ring1: '戒指', ring2: '副武器',
  }

  return (
    <div className="flex min-h-screen flex-col" style={{ backgroundColor: 'var(--bg-primary)' }}>
      {/* Switch message */}
      {switchMsg && (
        <div className={`px-4 py-2 text-center text-sm font-medium ${switchMsg.includes('成功') ? '' : ''}`}
          style={{
            backgroundColor: switchMsg.includes('成功') ? 'rgba(63,185,80,0.15)' : 'rgba(248,81,73,0.15)',
            color: switchMsg.includes('成功') ? '#3FB950' : '#F85149',
          }}>
          {switchMsg}
        </div>
      )}

      <div className="flex flex-1 flex-col lg:flex-row">
        {/* Left: Character Info & Class Switch */}
        <div className="w-full p-4 lg:w-[45%]">
          {/* Character Card */}
          <div className="game-card mb-4 text-center">
            <div className="mx-auto mb-3 flex h-20 w-20 items-center justify-center rounded-full"
              style={{ backgroundColor: 'var(--bg-hover)', border: `3px solid ${store.activeClassId ? CLASS_COLORS[store.activeClassId] || 'var(--accent)' : 'var(--accent)'}` }}>
              <User size={36} style={{ color: store.activeClassId ? CLASS_COLORS[store.activeClassId] || 'var(--accent)' : 'var(--accent)' }} />
            </div>
            <h3 className="text-lg font-bold" style={{ color: 'var(--text-primary)' }}>
              {player?.name || t('冒险者')}
            </h3>
            <div className="mt-1 text-sm" style={{ color: store.activeClassId ? CLASS_COLORS[store.activeClassId] || 'var(--accent)' : 'var(--accent)' }}>
              {player ? `Lv.${player.level} ${t(CLASS_NAMES[player.classId] || player.classId)} · ${getTierName(player.classId, player.tier || 1)}` : t('未选择职业')}
            </div>
            {buildLocked && (
              <div className="mt-1 inline-block rounded px-2 py-0.5 text-[10px]" style={{ backgroundColor: 'rgba(255,201,77,0.12)', color: '#FFC94D', border: '1px solid rgba(255,201,77,0.35)' }}>
                {t('战斗会话中 · 当前战斗按开战时构筑结算，换装/技能/天赋将在停止战斗或切换玩法后生效')}
              </div>
            )}
            {player && (
              <div className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('金币')}: {player.gold} | {t('钻石')}: {player.diamonds || 0}
              </div>
            )}

            {/* HP/MP Bars */}
            {player && (
              <div className="mx-auto mt-3 max-w-[320px] space-y-2">
                <div>
                  <div className="mb-1 flex justify-between text-xs" style={{ color: 'var(--text-secondary)' }}>
                    <span>HP</span><span>{player.hp}/{player.maxHp}</span>
                  </div>
                  <div className="h-2.5 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--bg-hover)' }}>
                    <div className="h-full rounded-full transition-all" style={{ width: `${(player.hp / player.maxHp) * 100}%`, background: 'linear-gradient(90deg, #F85149, #3FB950)' }} />
                  </div>
                </div>
                <div>
                  <div className="mb-1 flex justify-between text-xs" style={{ color: 'var(--text-secondary)' }}>
                    <span>MP</span><span>{player.mp}/{player.maxMp}</span>
                  </div>
                  <div className="h-2.5 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--bg-hover)' }}>
                    <div className="h-full rounded-full transition-all" style={{ width: `${(player.mp / player.maxMp) * 100}%`, background: 'linear-gradient(90deg, #58A6FF, #79C0FF)' }} />
                  </div>
                </div>
                <div>
                  <div className="mb-1 flex justify-between text-xs" style={{ color: 'var(--text-secondary)' }}>
                    <span>EXP</span><span>{player.exp}/{getExpNeed(player.level)}</span>
                  </div>
                  <div className="h-2.5 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--bg-hover)' }}>
                    <div className="h-full rounded-full transition-all" style={{ width: `${Math.min(100, (player.exp / (getExpNeed(player.level))) * 100)}%`, background: 'linear-gradient(90deg, #C9A84C, #F0D878)' }} />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Class Selection / Switch */}
          <div className="game-card">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-bold" style={{ color: 'var(--text-secondary)' }}>
                {savedClassIds.length > 0 ? t('切换职业') : t('选择职业')}
              </span>
              {cooldownLeft > 0 && (
                <span className="flex items-center gap-1 text-xs" style={{ color: 'var(--danger)' }}>
                  <Clock size={12} /> CD: {Math.ceil(cooldownLeft / 1000)}s
                </span>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              {allClasses.map((cls) => {
                const isActive = store.activeClassId === cls.id
                const hasSave = savedClassIds.includes(cls.id)
                const canSwitch = cooldownLeft === 0 && !isActive && !store.inCombat
                return (
                  <button key={cls.id}
                    onClick={() => hasSave ? handleSwitchClass(cls.id) : handleCreateClass(cls.id)}
                    disabled={isActive || (!hasSave ? false : !canSwitch)}
                    className="relative rounded-lg border p-2 text-center transition-all"
                    style={{
                      borderColor: isActive ? (CLASS_COLORS[cls.id] || 'var(--accent)') : hasSave ? 'var(--border-color)' : 'var(--border-color)',
                      backgroundColor: isActive ? `${CLASS_COLORS[cls.id] || 'var(--accent)'}20` : hasSave ? 'var(--bg-hover)' : 'var(--bg-hover)',
                      opacity: isActive ? 1 : hasSave && !canSwitch ? 0.5 : 1,
                      cursor: isActive ? 'default' : 'pointer',
                    }}>
                    <div className="text-sm font-bold" style={{ color: isActive ? (CLASS_COLORS[cls.id] || 'var(--accent)') : 'var(--text-primary)' }}>
                      {t(cls.name)}
                    </div>
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>{t(cls.role)}</div>
                    {isActive && (
                      <div className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full text-[8px] font-bold"
                        style={{ backgroundColor: CLASS_COLORS[cls.id] || 'var(--accent)', color: '#fff' }}>
                        ✓
                      </div>
                    )}
                    {hasSave && (() => {
                      const sp = store.classSaves[cls.id]?.player
                      const lv = sp?.level || 1
                      const exp = sp?.exp || 0
                      const need = lv * 100
                      const tierName = getTierName(cls.id, sp?.tier || 1)
                      return (
                        <div className="mt-1">
                          <div className="text-[10px]" style={{ color: isActive ? (CLASS_COLORS[cls.id] || 'var(--accent)') : '#3FB950' }}>
                            Lv.{lv} · {tierName}
                          </div>
                          <div className="mx-auto mt-0.5 h-1 w-4/5 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--border-color)' }}>
                            <div className="h-full rounded-full" style={{ width: `${Math.min(100, (exp / need) * 100)}%`, backgroundColor: '#C9A84C' }} />
                          </div>
                          <div className="text-[9px]" style={{ color: 'var(--text-muted)' }}>{exp}/{need}</div>
                        </div>
                      )
                    })()}
                    {!hasSave && (
                      <div className="mt-1 text-[10px]" style={{ color: 'var(--accent)' }}>{t('+ 创建')}</div>
                    )}
                  </button>
                )
              })}
            </div>
            <div className="mt-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              {savedClassIds.length === 0 ? t('点击上方职业创建角色（首次免费）') : cooldownLeft > 0 ? t('切换冷却中，还需 {n} 秒', { n: Math.ceil(cooldownLeft / 1000) }) : store.inCombat ? t('战斗中无法切换') : t('点击已有职业可切换，点击新职业可创建')}
            </div>
          </div>
        </div>

        {/* Right: Details */}
        <div className="flex-1 p-4">
          {/* Tabs */}
          <div className="mb-3 flex border-b" style={{ borderColor: 'var(--border-color)' }}>
            {(['stats', 'skills', 'equipment', 'tier', 'awaken'] as const).map((tab) => (
              <button key={tab} onClick={() => setActiveTab(tab)}
                className="px-4 pb-2 text-sm font-medium transition-colors"
                style={{ color: activeTab === tab ? 'var(--accent)' : 'var(--text-muted)', borderBottom: activeTab === tab ? '2px solid var(--accent)' : '2px solid transparent' }}>
                {tab === 'stats' ? t('属性') : tab === 'skills' ? t('技能') : tab === 'equipment' ? t('装备') : tab === 'tier' ? t('等阶') : t('觉醒')}
              </button>
            ))}
          </div>

          {/* Stats Tab */}
          {activeTab === 'stats' && player && (
            <div>
              <div className="grid grid-cols-2 gap-3">
                {Object.entries(statNames).map(([key, name]) => (
                  <button key={key}
                    onClick={() => setStatDetail(key)}
                    className="game-card flex cursor-pointer items-center gap-3 text-left transition-all hover:scale-[1.02]">
                    <div style={{ color: 'var(--accent)' }}>{statIcons[key]}</div>
                    <div>
                      <div className="text-xs" style={{ color: 'var(--text-muted)' }}>{t(name)}</div>
                      <div className="text-lg font-bold" style={{ color: 'var(--text-primary)' }}>
                        {(player as Record<string, number>)[key] || 0}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
              {/* 体质/意志派生效果（含抗性词条） */}
              {(() => {
                const d = getDerivedStats(player)
                const affixMods = getEquipmentAffixMods(useGameStore.getState().equipment)
                const cm = affixMods.combat
                const physResTotal = Math.min(d.physResist + (cm.physRes || 0), 60)
                const magResTotal = Math.min(d.magResist + (cm.magRes || 0), 60)
                const rows = [
                  { label: '物理异常抵抗', value: `${physResTotal.toFixed(1)}%`, hint: '抵抗流血/中毒/眩晕/减速/致残（体质+词条）' },
                  { label: '精神异常抵抗', value: `${magResTotal.toFixed(1)}%`, hint: '抵抗沉默/恐惧/魅惑/诅咒/混乱（意志+词条）' },
                  { label: '战斗回复', value: `+${d.hpRegen} HP / +${d.mpRegen} MP 每回合`, hint: '体质回血 · 意志回蓝' },
                  { label: '附加防御', value: `+${d.bonusDef} 物防 / +${d.bonusMdef} 魔防`, hint: '体质加物防 · 意志加魔防' },
                ]
                return (
                  <div className="game-card mt-3 p-3">
                    <div className="mb-2 text-xs font-bold" style={{ color: 'var(--text-muted)' }}>{t('体质 / 意志 派生效果')}</div>
                    <div className="space-y-1.5">
                      {rows.map((r) => (
                        <div key={r.label} className="flex items-center justify-between text-xs">
                          <span style={{ color: 'var(--text-secondary)' }}>{t(r.label)}</span>
                          <span className="font-bold" style={{ color: '#3FB950' }}>{r.value}</span>
                        </div>
                      ))}
                    </div>
                    <div className="mt-2 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {t('体质：生命上限/物防/回血/物理抗性（战士主加）· 意志：魔防/回蓝/精神抗性（法师、牧师主加）')}
                    </div>
                  </div>
                )
              })()}
              {/* 装备词条汇总 */}
              {(() => {
                const { combat: cm, utility: um } = getEquipmentAffixMods(useGameStore.getState().equipment)
                if (Object.keys(cm).length + Object.keys(um).length === 0) return null
                const pctRows = ([['atkPct', '攻击力', player.atk], ['defPct', '防御力', player.def], ['magPct', '魔法力', player.mag], ['mdefPct', '魔防', player.mdef]] as const)
                  .filter(([k]) => (cm[k] || 0) > 0)
                  .map(([k, name, base]) => ({ key: k, label: t('{name}（词条 +{n}%）', { name: t(name), n: cm[k] }), value: `${base} → ${Math.floor(base * (1 + (cm[k] || 0) / 100))}` }))
                const combatNames: Record<string, string> = { critRate: '暴击率', critDmg: '暴击伤害', comboRate: '连击率', lifesteal: '吸血', reflect: '反伤', elemDmg: '附加元素伤害', physRes: '物理异常抗性（词条）', magRes: '精神异常抗性（词条）' }
                const utilNames: Record<string, string> = { expGain: '经验获取', goldGain: '金币获取', killHeal: '击杀回血', killMp: '击杀回蓝' }
                const combatRows = Object.entries(combatNames).filter(([k]) => (cm[k] || 0) > 0)
                  .map(([k, name]) => ({ key: k, label: t(name), value: PCT_AFFIX_KEYS.has(k) ? `+${cm[k]}%` : `+${cm[k]}` }))
                const utilRows = Object.entries(utilNames).filter(([k]) => (um[k] || 0) > 0)
                  .map(([k, name]) => ({ key: k, label: t(name), value: PCT_AFFIX_KEYS.has(k) ? `+${um[k]}%` : `+${um[k]}` }))
                const Section = ({ title, rows, color }: { title: string; rows: Array<{ key: string; label: string; value: string }>; color: string }) => (
                  rows.length === 0 ? null : (
                    <div className="mb-3">
                      <div className="mb-1.5 text-xs font-bold" style={{ color: 'var(--text-muted)' }}>{t(title)}</div>
                      <div className="space-y-1.5">
                        {rows.map((r) => (
                          <div key={r.key} className="flex items-center justify-between text-xs">
                            <span style={{ color: 'var(--text-secondary)' }}>{t(r.label)}</span>
                            <span className="font-bold" style={{ color }}>{r.value}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )
                )
                return (
                  <div className="game-card mt-3 p-3">
                    <div className="mb-2 text-xs font-bold" style={{ color: '#79C0FF' }}>{t('装备词条汇总（全身已装备）')}</div>
                    <Section title={t('百分比属性（战斗中生效的实际值）')} rows={pctRows} color="#3FB950" />
                    <Section title={t('战斗特效')} rows={combatRows} color="#79C0FF" />
                    <Section title={t('收益加成')} rows={utilRows} color="#C9A84C" />
                  </div>
                )
              })()}
            </div>
          )}
          {activeTab === 'stats' && !player && (
            <div className="rounded-lg p-8 text-center text-sm" style={{ backgroundColor: 'var(--bg-hover)', color: 'var(--text-muted)' }}>
              {t('请先创建角色')}
            </div>
          )}

          {/* Skills Tab */}
          {activeTab === 'skills' && player && (
            <div className="space-y-4">
              {/* 已掌握技能 */}
              <div>
                <div className="mb-2 text-xs font-bold" style={{ color: 'var(--accent)' }}>
                  {t('已掌握技能（{n}）· 按顺序自动释放', { n: player.skills.length })}
                </div>
                <div className="mb-2 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  {t('战斗中施放技能累计熟练度，升级后伤害/治疗 +4%、MP 消耗 -2%（最高 Lv.10；过弱的怪物不提供熟练度）')}
                </div>
                {player.skills.length === 0 ? (
                  <div className="rounded-lg p-4 text-center text-xs" style={{ backgroundColor: 'var(--bg-hover)', color: 'var(--text-muted)' }}>
                    {t('尚未掌握任何技能')}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {player.skills.map((skillId, idx) => {
                      const skill = getSkillInfo(skillId)
                      const mcfg = getSkillMasteryCfg()
                      const m = ((player as unknown as { skillMastery?: Record<string, { level: number; exp: number }> }).skillMastery || {})[skillId]
                      const mLv = Math.min(mcfg.maxLevel, Math.max(1, m?.level || 1))
                      const need = masteryNeed(mLv)
                      const isPassive = skill?.type === 'passive'
                      return (
                        <div key={skillId} className="game-card flex items-center gap-2 py-2">
                          <div className="flex flex-col gap-0.5">
                            <button disabled={idx === 0}
                              onClick={() => store.moveSkill(skillId, -1)}
                              className="rounded px-1 leading-none disabled:opacity-30"
                              style={{ color: 'var(--text-muted)' }}>▲</button>
                            <button disabled={idx === player.skills.length - 1}
                              onClick={() => store.moveSkill(skillId, 1)}
                              className="rounded px-1 leading-none disabled:opacity-30"
                              style={{ color: 'var(--text-muted)' }}>▼</button>
                          </div>
                          <span className="flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold"
                            style={{ backgroundColor: 'var(--accent)', color: 'var(--bg-primary)' }}>
                            {idx + 1}
                          </span>
                          <Zap size={14} style={{ color: 'var(--accent)' }} />
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                              {skill?.name || skillId}
                              {!isPassive && (
                                <span className="ml-1.5 rounded px-1 py-px text-[9px] font-bold"
                                  style={{ backgroundColor: mLv >= mcfg.maxLevel ? 'rgba(201,168,76,0.2)' : 'var(--bg-hover)', color: mLv >= mcfg.maxLevel ? '#C9A84C' : '#79C0FF' }}>
                                  {mLv >= mcfg.maxLevel ? 'MAX' : `Lv.${mLv}`}
                                </span>
                              )}
                              <span className="ml-2 text-[10px] font-normal" style={{ color: 'var(--text-muted)' }}>
                                {skill ? (skill.type === 'active' ? t('主动') : skill.type === 'passive' ? t('被动') : t('终极')) : ''}
                                {skill && skill.mpCost > 0 ? ` · MP ${skill.mpCost}` : ''}
                                {skill && (skill as { cooldown?: number }).cooldown ? t(' · 冷却 {n} 回合', { n: (skill as { cooldown?: number }).cooldown! }) : ''}
                              </span>
                            </div>
                            {skill?.description && (
                              <div className="truncate text-xs" style={{ color: 'var(--text-muted)' }}>{skill.description}</div>
                            )}
                            {!isPassive && (
                              <div className="mt-1 flex items-center gap-1.5">
                                <div className="h-1 flex-1 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--bg-hover)' }}>
                                  <div className="h-full rounded-full transition-all"
                                    style={{
                                      width: mLv >= mcfg.maxLevel ? '100%' : `${Math.min(100, Math.floor(((m?.exp || 0) / (need || 1)) * 100))}%`,
                                      backgroundColor: mLv >= mcfg.maxLevel ? '#C9A84C' : '#79C0FF',
                                    }} />
                                </div>
                                <span className="shrink-0 text-[9px]" style={{ color: 'var(--text-muted)' }}>
                                  {mLv >= mcfg.maxLevel ? t('熟练度已满') : t('熟练度 {a}/{b}', { a: m?.exp || 0, b: need || 0 })}
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* 可学习技能 */}
              <div>
                <div className="mb-2 flex items-center gap-1 text-xs font-bold" style={{ color: 'var(--warning, #C9A84C)' }}>
                  <BookOpen size={12} /> {t('可学习技能（消耗金币）')}
                </div>
                {(() => {
                  const learnable = getLearnableSkills(player.classId).filter((sk) => !player.skills.includes(sk.id))
                  if (learnable.length === 0) {
                    return (
                      <div className="rounded-lg p-4 text-center text-xs" style={{ backgroundColor: 'var(--bg-hover)', color: 'var(--text-muted)' }}>
                        {t('已学会全部可学习技能')}
                      </div>
                    )
                  }
                  return (
                    <div className="space-y-2">
                      {learnable.map((skill) => {
                        const levelOk = player.level >= (skill.learnLevel || 1)
                        const goldOk = player.gold >= (skill.learnCost || 0)
                        const canLearn = levelOk && goldOk
                        return (
                          <div key={skill.id} className="game-card flex items-center gap-2 py-2" style={{ opacity: canLearn ? 1 : 0.75 }}>
                            <Zap size={14} style={{ color: canLearn ? 'var(--accent)' : 'var(--text-muted)' }} />
                            <div className="min-w-0 flex-1">
                              <div className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                                {skill.name}
                                <span className="ml-2 text-[10px] font-normal" style={{ color: 'var(--text-muted)' }}>
                                  MP {skill.mpCost} · {t('Lv.{n} 可学', { n: skill.learnLevel })}
                                </span>
                              </div>
                              <div className="truncate text-xs" style={{ color: 'var(--text-muted)' }}>{skill.description}</div>
                            </div>
                            <button
                              disabled={!canLearn}
                              onClick={() => { void charApi.learnSkill(skill.id).then((r) => setSwitchMsg(r.message)) }}
                              className="flex items-center gap-1 rounded px-2 py-1 text-[10px] font-bold"
                              style={{
                                backgroundColor: canLearn ? 'var(--accent)' : 'var(--bg-hover)',
                                color: canLearn ? 'var(--bg-primary)' : 'var(--text-muted)',
                              }}>
                              {!levelOk ? <><Lock size={10} /> Lv.{skill.learnLevel}</> : `${skill.learnCost} ${t('金币')}`}
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  )
                })()}
              </div>
            </div>
          )}
          {activeTab === 'skills' && !player && (
            <div className="rounded-lg p-8 text-center text-sm" style={{ backgroundColor: 'var(--bg-hover)', color: 'var(--text-muted)' }}>
              {t('请先创建角色')}
            </div>
          )}

          {/* Equipment Tab：卡片只显示装备位与名称，点击弹出属性面板 */}
          {activeTab === 'equipment' && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {Object.entries(equipSlotNames).map(([slot, label]) => {
                const item = store.equipment[slot as keyof Equipment]
                if (!item) {
                  return (
                    <div key={slot} className="game-card flex flex-col items-center justify-center py-4 text-center">
                      <div className="mb-1 text-xs" style={{ color: 'var(--text-muted)' }}>{t(label)}</div>
                      <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('未装备')}</div>
                    </div>
                  )
                }
                const scale = getEquipScale(item, store.player?.tier || 1, store.player?.level || 1)
                return (
                  <button key={slot}
                    onClick={() => setEquipDetail({ slot, item })}
                    className="game-card flex cursor-pointer flex-col items-center justify-center py-4 text-center transition-all hover:scale-[1.03]"
                    style={{ borderColor: qualityColors[item.quality] }}>
                    <div className="mb-1 text-xs" style={{ color: 'var(--text-muted)' }}>{t(label)}</div>
                    <div className="text-xs font-bold" style={{ color: qualityColors[item.quality] }}>{getItemDisplayName(item)}</div>
                    {item.setId && getSetInfo(item.setId) && (
                      <div className="mt-0.5 text-[10px]" style={{ color: '#C9A84C' }}>{getSetInfo(item.setId)!.name}</div>
                    )}
                    {scale < 1 && (
                      <div className="text-[9px]" style={{ color: '#F85149' }}>{t('解锁 {n}%', { n: Math.round(scale * 100) })}</div>
                    )}
                  </button>
                )
              })}
            </div>
          )}

          {/* Tier Tab (等阶) */}
          {activeTab === 'tier' && player && (() => {
            const cur = player.tier || 1
            const rules = getTierRules()
            const maxTier = rules?.maxTier ?? 9
            const tierNames = FALLBACK_TIER_NAMES[player.classId] || []
            const lvReq = rules?.levelReq ?? [10, 25, 45, 70, 100, 135, 175, 220, 270]
            const layerReq = rules?.layerReq ?? [1, 5, 10, 16, 22, 30, 38, 46, 55]
            const goldCost = rules?.goldCost ?? [0, 800, 1600, 3000, 5000, 8000, 12000, 18000, 26000]
            const matReq = rules?.materialReq ?? [null, null, null,
              { id: 'soul_shard', name: '灵魂碎片', count: 3 },
              { id: 'soul_shard', name: '灵魂碎片', count: 6 },
              { id: 'ancient_rune', name: '远古符文', count: 3 },
              { id: 'ancient_rune', name: '远古符文', count: 6 },
              { id: 'dragon_scale', name: '龙鳞', count: 3 },
              { id: 'dragon_scale', name: '龙鳞', count: 6 }]
            const rewards = rules?.rewards ?? [null, ...Array.from({ length: 8 }, (_, t) => {
              const n = t + 2
              return { hp: 20 * n, mp: 12 * n, atk: 3 * n, def: 2 * n, mag: 3 * n, mdef: 2 * n, agi: n, luk: n }
            })]
            const next = cur + 1
            const isMax = cur >= maxTier
            const idx = cur // 下一阶规则下标
            const reqLv = lvReq[idx] ?? 1
            const reqLayer = layerReq[idx] ?? 1
            const reqGold = goldCost[idx] ?? 0
            const reqMat = rules?.classMaterialReq?.[player.classId]?.[idx] ?? matReq[idx]
            const matHave = reqMat ? store.countItemById(reqMat.id) : 0
            const okLv = player.level >= reqLv
            const okLayer = (player.maxLayer || 1) >= reqLayer
            const okGold = player.gold >= reqGold
            const okMat = !reqMat || matHave >= reqMat.count
            const canAdvance = !isMax && okLv && okLayer && okGold && okMat
            const nextReward = rewards[idx]

            return (
              <div className="space-y-4">
                {/* 当前等阶 */}
                <div className="game-card flex items-center gap-3 p-4">
                  <div className="flex h-12 w-12 items-center justify-center rounded-full"
                    style={{ backgroundColor: 'var(--bg-hover)', border: '2px solid #C9A84C' }}>
                    <Crown size={22} style={{ color: '#C9A84C' }} />
                  </div>
                  <div>
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>{t('当前等阶')}</div>
                    <div className="text-lg font-bold" style={{ color: '#C9A84C' }}>
                      {t('{n}阶', { n: cur })} · {getTierName(player.classId, cur)}
                    </div>
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {t('最深到达：第 {n} 层', { n: player.maxLayer || 1 })}
                    </div>
                  </div>
                </div>

                {/* 进阶条件 */}
                {!isMax ? (
                  <div className="game-card p-4">
                    <div className="mb-3 text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                      {t('进阶至 {n}阶', { n: next })} · {getTierName(player.classId, next)}
                    </div>
                    <div className="space-y-2 text-xs">
                      {[
                        { ok: okLv, label: t('等级达到 Lv.{n}', { n: reqLv }), cur: t('当前 Lv.{n}', { n: player.level }) },
                        { ok: okLayer, label: t('探索到达第 {n} 层', { n: reqLayer }), cur: t('当前第 {n} 层', { n: player.maxLayer || 1 }) },
                        { ok: okGold, label: t('金币 ×{n}', { n: reqGold }), cur: t('当前 {n}', { n: player.gold }) },
                        ...(reqMat ? [{ ok: okMat, label: `${reqMat.name} ×${reqMat.count}`, cur: t('当前 {n}', { n: matHave }) }] : []),
                      ].map((c, i2) => (
                        <div key={i2} className="flex items-center justify-between">
                          <span style={{ color: c.ok ? '#3FB950' : 'var(--text-secondary)' }}>
                            {c.ok ? '✓' : '✗'} {c.label}
                          </span>
                          <span style={{ color: 'var(--text-muted)' }}>{c.cur}</span>
                        </div>
                      ))}
                    </div>

                    {/* 奖励预览 */}
                    {nextReward && (
                      <div className="mt-3 border-t pt-3" style={{ borderColor: 'var(--border-color)' }}>
                        <div className="mb-1 text-xs" style={{ color: 'var(--text-muted)' }}>{t('进阶奖励（永久属性）')}</div>
                        <div className="flex flex-wrap gap-2">
                          {Object.entries(nextReward).map(([s, v]) => (
                            <span key={s} className="rounded px-2 py-0.5 text-[10px]"
                              style={{ backgroundColor: 'var(--bg-hover)', color: '#3FB950' }}>
                              +{v} {t(statNames[s] || s)}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    <button
                      onClick={() => {
                        void charApi.advanceTier().then((r) => setSwitchMsg(r.message))
                      }}
                      disabled={!canAdvance}
                      className="mt-4 w-full rounded py-2 text-sm font-bold transition-opacity"
                      style={{
                        backgroundColor: canAdvance ? '#C9A84C' : 'var(--bg-hover)',
                        color: canAdvance ? '#000' : 'var(--text-muted)',
                        opacity: canAdvance ? 1 : 0.6, cursor: canAdvance ? 'pointer' : 'not-allowed',
                      }}>
                      {canAdvance ? t('进 阶') : t('条件未满足')}
                    </button>
                  </div>
                ) : (
                  <div className="game-card p-4 text-center text-sm" style={{ color: '#C9A84C' }}>
                    {t('已达最高等阶')} · {getTierName(player.classId, cur)}
                  </div>
                )}

                {/* 等阶之路 */}
                <div className="game-card p-4">
                  <div className="mb-2 text-xs font-bold" style={{ color: 'var(--text-muted)' }}>{t('等阶之路')}</div>
                  <div className="space-y-1">
                    {Array.from({ length: maxTier }, (_, i) => i + 1).map((tv) => (
                      <div key={tv} className="flex items-center justify-between text-xs"
                        style={{ color: tv === cur ? '#C9A84C' : tv < cur ? '#3FB950' : 'var(--text-muted)' }}>
                        <span>{t('{n}阶', { n: tv })} · {tierNames[tv - 1] || getTierName(player.classId, tv)}</span>
                        <span>{tv < cur ? t('已达成') : tv === cur ? t('当前') : `Lv.${lvReq[tv - 1]} / ${t('第{n}层', { n: layerReq[tv - 1] })}`}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )
          })()}

          {/* Awaken Tab (觉醒) */}
          {activeTab === 'awaken' && player && (() => {
            const count = player.awakenCount || 0
            const canLevel = player.level >= 100
            const canAwaken = canLevel && !store.inCombat
            const inheritPreview = (v: number) => Math.round(v * 0.15)
            const rows: Array<[string, number]> = [
              ['hp', player.maxHp], ['mp', player.maxMp], ['atk', player.atk], ['def', player.def],
              ['mag', player.mag], ['mdef', player.mdef], ['agi', player.agi], ['con', player.con], ['wil', player.wil],
            ]
            return (
              <div className="space-y-4">
                <div className="game-card flex items-center gap-3 p-4">
                  <div className="flex h-12 w-12 items-center justify-center rounded-full"
                    style={{ backgroundColor: 'var(--bg-hover)', border: '2px solid #B06CFF' }}>
                    <Sparkles size={22} style={{ color: '#B06CFF' }} />
                  </div>
                  <div>
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>{t('觉醒次数')}</div>
                    <div className="text-lg font-bold" style={{ color: '#B06CFF' }}>{t('第 {n} 次觉醒', { n: count })}</div>
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {t('当前成长加成：+{n}%（每次觉醒永久 +20%）', { n: count * 20 })}
                    </div>
                  </div>
                </div>

                <div className="game-card p-4">
                  <div className="mb-2 text-sm font-bold" style={{ color: 'var(--text-primary)' }}>{t('觉醒规则')}</div>
                  <div className="space-y-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                    <div>· {t('需要等级达到')} <b style={{ color: canLevel ? '#3FB950' : '#F85149' }}>Lv.100</b>（{t('当前 Lv.{n}', { n: player.level })}）</div>
                    <div>· {t('觉醒后等级重置为 Lv.1，从头开始成长')}</div>
                    <div>· {t('继承当前 15% 的基础属性（叠加在职业初始属性之上）')}</div>
                    <div>· {t('每次觉醒使升级成长')} <b style={{ color: '#B06CFF' }}>+20%</b>{t('（永久，可叠加）')}</div>
                    <div>· {t('本职业天赋将重置，天赋点全额返还')}</div>
                    <div>· {t('等阶、装备、背包、金币全部保留')}</div>
                  </div>
                </div>

                {canLevel && (
                  <div className="game-card p-4">
                    <div className="mb-2 text-xs font-bold" style={{ color: 'var(--text-muted)' }}>{t('继承预览（保留以下数值）')}</div>
                    <div className="flex flex-wrap gap-2">
                      {rows.map(([s, v]) => (
                        <span key={s} className="rounded px-2 py-0.5 text-[10px]"
                          style={{ backgroundColor: 'var(--bg-hover)', color: '#B06CFF' }}>
                          +{inheritPreview(v)} {t(statNames[s] || s)}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <button
                  onClick={() => {
                    if (!window.confirm(t('确定要觉醒吗？\n\n等级将重置为 Lv.1，继承 15% 属性，成长率 +{n}%。\n本职业天赋将重置。装备与等阶保留。', { n: (count + 1) * 20 }))) return
                    void charApi.awaken().then((r) => setSwitchMsg(r.message))
                  }}
                  disabled={!canAwaken}
                  className="w-full rounded py-2 text-sm font-bold transition-opacity"
                  style={{
                    backgroundColor: canAwaken ? '#B06CFF' : 'var(--bg-hover)',
                    color: canAwaken ? '#000' : 'var(--text-muted)',
                    opacity: canAwaken ? 1 : 0.6, cursor: canAwaken ? 'pointer' : 'not-allowed',
                  }}>
                  {store.inCombat ? t('战斗中无法觉醒') : canLevel ? t('觉 醒（第 {n} 次）', { n: count + 1 }) : t('需要 Lv.100（当前 Lv.{n}）', { n: player.level })}
                </button>
              </div>
            )
          })()}
        </div>
      {/* 属性说明弹窗：点击属性卡片弹出说明 + 数值构成 */}
      {statDetail && player && (() => {
        const key = statDetail
        const totalKey = STAT_TOTAL_KEY[key] || key
        const altKey = totalKey === 'maxHp' ? 'hp' : totalKey === 'maxMp' ? 'mp' : null
        const total = (player as unknown as Record<string, number>)[totalKey] || 0
        const pTier = player.tier || 1
        const pLevel = player.level || 1
        const equipped = Object.values(store.equipment)
        // 装备加成（含词条固定值、宝石、强化，按等阶/等级缩放后）
        let equipSum = 0
        for (const it of equipped) {
          if (!it) continue
          const eff = getEffectiveStats(it, getEquipScale(it, pTier, pLevel))
          equipSum += (eff[totalKey] || 0) + (altKey ? (eff[altKey] || 0) : 0)
        }
        const setB = computeSetBonuses(equipped)
        const setSum = (setB[totalKey] || 0) + (altKey ? (setB[altKey] || 0) : 0)
        // ── 基础拆分为：职业初始 / 觉醒继承 / 等级成长 / 等阶奖励（与服务端 recomputePlayer 同公式）──
        const awakenCount = player.awakenCount || 0
        const awakenMult = 1 + 0.2 * awakenCount
        const statFromBase = (src: Record<string, number> | undefined): number | undefined => {
          if (!src) return undefined
          if (totalKey === 'maxHp') return src.maxHp ?? src.hp
          if (totalKey === 'maxMp') return src.maxMp ?? src.mp
          return src[totalKey]
        }
        const baseDefaults: Record<string, number> = { maxHp: 100, maxMp: 50, atk: 10, def: 10, mag: 10, mdef: 8, agi: 10, luk: 5, con: 6, wil: 6 }
        let classBase: number
        let awakenInherit = 0
        if (awakenCount > 0) {
          // 觉醒后服务端以 awakenBase（默认职业表 + 继承值）为回放起点
          const def = DEFAULT_CLASS_STATS[player.classId] || DEFAULT_CLASS_STATS.warrior
          classBase = statFromBase(def) ?? baseDefaults[totalKey] ?? 0
          awakenInherit = Math.max(0, (statFromBase(player.awakenBase) ?? classBase) - classBase)
        } else {
          const clsBase = getClassInfo(player.classId)?.baseStats as Record<string, number> | undefined
          classBase = statFromBase(clsBase) ?? baseDefaults[totalKey] ?? 0
        }
        // 等级成长回放（每级增量 × (等级-1)，觉醒倍率恒定可简化为乘法）
        const growth = CLASS_CON_WIL_GROWTH[player.classId] || { con: 1, wil: 1 }
        const perLevel: Record<string, number> = {
          maxHp: Math.round((10 + growth.con * 8) * awakenMult),
          maxMp: Math.round(5 * awakenMult),
          atk: Math.round(2 * awakenMult),
          def: Math.round(1 * awakenMult),
          mag: Math.round(1 * awakenMult),
          mdef: Math.round(1 * awakenMult),
          agi: Math.round(1 * awakenMult),
          con: Math.ceil(growth.con * awakenMult),
          wil: Math.ceil(growth.wil * awakenMult),
          luk: 0,
        }
        const levelSum = (perLevel[totalKey] || 0) * Math.max(0, (player.level || 1) - 1)
        // 等阶奖励累加（2..当前阶）
        let tierSum = 0
        const trules = getTierRules()
        for (let tv = 2; tv <= (player.tier || 1); tv++) {
          const r = trules?.rewards?.[tv - 1]
          if (!r) continue
          for (const [k, v] of Object.entries(r)) {
            const kk = k === 'hp' ? 'maxHp' : k === 'mp' ? 'maxMp' : k
            if (kk === totalKey) tierSum += v
          }
        }
        const pctKey = STAT_PCT_KEY[key]
        const pct = pctKey ? (getPlayerMods().combat[pctKey] || 0) : 0
        const d = getDerivedStats(player)
        const derivedRows: Array<[string, string]> = key === 'con'
          ? [[t('物理异常抵抗'), `+${d.physResist.toFixed(1)}%`], [t('每回合回血'), `+${d.hpRegen}`], [t('附加物防'), `+${d.bonusDef}`]]
          : key === 'wil'
          ? [[t('精神异常抵抗'), `+${d.magResist.toFixed(1)}%`], [t('每回合回蓝'), `+${d.mpRegen}`], [t('附加魔防'), `+${d.bonusMdef}`]]
          : []
        const ailments = key === 'con' ? PHYS_AILMENTS : key === 'wil' ? MENTAL_AILMENTS : null
        const compRows: Array<[string, number]> = [
          [t('职业初始'), classBase],
          ...(awakenInherit > 0 ? [[t('觉醒继承'), awakenInherit] as [string, number]] : []),
          [t('等级成长（Lv.{n}）', { n: player.level }), levelSum],
          ...(tierSum > 0 ? [[t('等阶奖励（{n}阶）', { n: player.tier || 1 }), tierSum] as [string, number]] : []),
          [t('装备加成'), equipSum],
          [t('套装加成'), setSum],
        ]
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
            style={{ backgroundColor: 'rgba(0,0,0,0.7)' }}
            onClick={() => setStatDetail(null)}>
            <div className="max-h-[85vh] w-full max-w-sm overflow-y-auto rounded-lg p-4"
              style={{ backgroundColor: 'var(--bg-card)', border: '1px solid var(--accent)' }}
              onClick={(e) => e.stopPropagation()}>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="flex items-center gap-2 text-base font-bold" style={{ color: 'var(--accent)' }}>
                  {statIcons[key]} {t(statNames[key] || key)}
                </h3>
                <button onClick={() => setStatDetail(null)} style={{ color: 'var(--text-muted)' }}><X size={18} /></button>
              </div>
              <p className="mb-3 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                {t(STAT_INFO[key] || '')}
              </p>
              <div className="mb-1 text-[10px] font-bold" style={{ color: 'var(--text-muted)' }}>{t('数值构成')}</div>
              <div className="space-y-1.5">
                {compRows.map(([label, v]) => (
                  <div key={label} className="flex items-center justify-between text-xs">
                    <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
                    <span className="font-bold" style={{ color: v > 0 ? '#3FB950' : 'var(--text-muted)' }}>
                      {label === compRows[0][0] ? v : `+${v}`}
                    </span>
                  </div>
                ))}
                <div className="flex items-center justify-between border-t pt-1.5 text-xs" style={{ borderColor: 'var(--border-color)' }}>
                  <span className="font-bold" style={{ color: 'var(--text-primary)' }}>{t('合计')}</span>
                  <span className="font-bold" style={{ color: 'var(--accent)' }}>{total}</span>
                </div>
                {pct > 0 && (
                  <div className="flex items-center justify-between text-xs">
                    <span style={{ color: 'var(--text-secondary)' }}>{t('词条/天赋百分比')}</span>
                    <span className="font-bold" style={{ color: '#79C0FF' }}>
                      +{pct}% → {t('战斗实际')} {Math.floor(total * (1 + pct / 100))}
                    </span>
                  </div>
                )}
              </div>
              {derivedRows.length > 0 && (
                <div className="mt-3 rounded p-2" style={{ backgroundColor: 'var(--bg-hover)' }}>
                  <div className="mb-1 text-[10px] font-bold" style={{ color: 'var(--text-muted)' }}>{t('当前派生效果')}</div>
                  <div className="space-y-1">
                    {derivedRows.map(([label, v]) => (
                      <div key={label} className="flex items-center justify-between text-xs">
                        <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
                        <span className="font-bold" style={{ color: '#3FB950' }}>{v}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {ailments && (
                <div className="mt-3 rounded p-2" style={{ backgroundColor: 'var(--bg-hover)' }}>
                  <div className="mb-1 text-[10px] font-bold" style={{ color: 'var(--text-muted)' }}>
                    {key === 'con' ? t('物理异常抵抗 · 针对以下异常') : t('精神异常抵抗 · 针对以下异常')}
                  </div>
                  <div className="space-y-1.5">
                    {ailments.map(([name, effect, source]) => (
                      <div key={name} className="text-[11px] leading-relaxed">
                        <span className="font-bold" style={{ color: 'var(--text-primary)' }}>{t(name)}</span>
                        <span style={{ color: 'var(--text-secondary)' }}>：{t(effect)}</span>
                        <div style={{ color: 'var(--text-muted)' }}>{t(source)}</div>
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    {t('抵抗方式：异常施加概率 ×（1 − 抵抗%），上限 60%。体质/意志与装备词条抗性叠加。')}
                  </div>
                </div>
              )}
            </div>
          </div>
        )
      })()}

      {/* 装备属性弹窗：点击已装备卡片弹出完整属性 */}
      {equipDetail && (() => {
        const { slot, item } = equipDetail
        const pTier = store.player?.tier || 1
        const pLevel = store.player?.level || 1
        const scale = getEquipScale(item, pTier, pLevel)
        const eff = getEffectiveStats(item, scale)
        const orig = scale < 1 ? getEffectiveStats(item) : null
        const affixes = item.affixes || {}
        const mainStats = Object.entries(eff).filter(([s, v]) => !(s in affixes) && v !== 0)
        const enhLv = item.enhanceLevel || 0
        const baseStats = getItemInfo(item.id)?.stats || {}
        const mainRange = (stat: string): [number, number] | null => {
          const b = baseStats[stat]
          return b ? applyEnhanceToRange(getMainRollRange(b), enhLv) : null
        }
        const affixRange = (stat: string): [number, number] | null => {
          const r = getAffixRollRange(stat, item.quality, item.setTier || 1)
          return r ? applyEnhanceToRange(r, enhLv, stat) : null
        }
        const affixStats = Object.entries(affixes).map(([s, v]) => [s, applyEnhance(s, v, enhLv)] as const)
        const setInfo = item.setId ? getSetInfo(item.setId) : null
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
            style={{ backgroundColor: 'rgba(0,0,0,0.7)' }}
            onClick={() => setEquipDetail(null)}>
            <div className="w-full max-w-sm rounded-lg p-4"
              style={{ backgroundColor: 'var(--bg-card)', border: `1px solid ${qualityColors[item.quality]}` }}
              onClick={(e) => e.stopPropagation()}>
              <div className="mb-1 flex items-start justify-between gap-2">
                <h3 className="text-base font-bold" style={{ color: qualityColors[item.quality] }}>{getItemDisplayName(item)}</h3>
                <button onClick={() => setEquipDetail(null)} style={{ color: 'var(--text-muted)' }}><X size={18} /></button>
              </div>
              <div className="mb-2 flex flex-wrap gap-1.5">
                <span className="rounded px-1.5 py-0.5 text-[10px] font-medium" style={{ backgroundColor: 'var(--bg-hover)', color: 'var(--text-muted)' }}>
                  {t(equipSlotNames[slot] || slot)}
                </span>
                <span className="rounded px-1.5 py-0.5 text-[10px] font-medium" style={{ backgroundColor: 'var(--bg-hover)', color: qualityColors[item.quality] }}>
                  {t(qualityNames[item.quality] || item.quality)}
                </span>
                {setInfo && (
                  <span className="rounded px-1.5 py-0.5 text-[10px] font-medium" style={{ backgroundColor: 'rgba(201,168,76,0.15)', color: '#C9A84C' }}>
                    {setInfo.name}
                  </span>
                )}
              </div>
              {scale < 1 && (
                <div className="mb-2 rounded p-1.5 text-[10px]" style={{ backgroundColor: 'rgba(248,81,73,0.1)', color: '#F85149' }}>
                  {t('等阶不足：{t} 阶装备 / 当前等阶 {c}，基础属性仅解锁 {n}%（括号内为原属性）', { t: item.setTier || 1, c: pTier, n: Math.round(scale * 100) })}
                </div>
              )}
              {mainStats.map(([stat, val]) => {
                const r = mainRange(stat)
                return (
                  <div key={stat} className="mb-1 text-sm" style={{ color: '#3FB950' }}>
                    {t(statNames[stat] || STAT_NAMES[stat] || stat)} +{val}
                    {r && <span className="ml-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>({formatRollRange(stat, r)})</span>}
                    {orig && orig[stat] !== undefined && orig[stat] !== val && (
                      <span className="ml-1 text-xs" style={{ color: 'var(--text-muted)' }}>{t('（原 +{v}）', { v: orig[stat] })}</span>
                    )}
                  </div>
                )
              })}
              {affixStats.length > 0 && (
                <div className="mt-2 border-t pt-2" style={{ borderColor: 'var(--border-color)' }}>
                  <div className="mb-1 text-[10px] font-bold" style={{ color: 'var(--text-muted)' }}>{t('随机词条')}</div>
                  {affixStats.map(([stat, val]) => {
                    const r = affixRange(stat)
                    return (
                      <div key={stat} className="mb-1 text-sm" style={{ color: '#79C0FF' }}>
                        {t(statNames[stat] || STAT_NAMES[stat] || stat)} {formatAffixValue(stat, val)}
                        {r && <span className="ml-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>({formatRollRange(stat, r)})</span>}
                      </div>
                    )
                  })}
                </div>
              )}
              {setInfo && (
                <div className="mt-2 rounded p-2 text-xs" style={{ backgroundColor: 'var(--bg-hover)' }}>
                  <div className="mb-1 font-bold" style={{ color: '#C9A84C' }}>{setInfo.name} {t('套装效果')}</div>
                  {setInfo.bonus.map((b) => (
                    <div key={b.pieces} style={{ color: 'var(--text-muted)' }}>
                      {b.pieces}{t('件')}：{Object.entries(b.stats).map(([k, v]) => `${t(statNames[k] || STAT_NAMES[k] || k)}+${v}`).join('、')}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )
      })()}
      </div>
    </div>
  )
}
