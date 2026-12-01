import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router'
import { ArrowLeft, Package, Beaker, Shield, Swords, Heart, Wind, Star, Droplets, Sparkles, X, BookOpen, Hammer } from 'lucide-react'
import { useGameStore, type Item, getEffectiveStats, getEquipScale, getItemDisplayName, getDisassembleGold, PCT_AFFIX_KEYS } from '@/stores/gameStore'
import { charApi } from '@/lib/char-api'
import { loadCatalogs, onCatalogLoaded, getSetInfo, getSkillInfo, getAllSets, getItemInfo } from '@/lib/catalog'
import { getAffixRollRange, getMainRollRange, applyEnhanceToRange, applyEnhance } from '@/lib/affixes'

const qualityColors: Record<string, string> = {
  common: '#8B949E', fine: '#3FB950', rare: '#58A6FF', epic: '#A371F7', legendary: '#C9A84C', mythic: '#F85149', eternal: '#7EE7F5',
}

const qualityNames: Record<string, string> = {
  common: '普通', fine: '精致', rare: '稀有', epic: '史诗', legendary: '传说', mythic: '神话', eternal: '永恒',
}

const slotIcons: Record<string, React.ReactNode> = {
  weapon: <Swords size={14} />, helmet: <Shield size={14} />, armor: <Shield size={14} />,
  leggings: <Shield size={14} />, boots: <Wind size={14} />, necklace: <Star size={14} />,
  ring: <Sparkles size={14} />, offhand: <Shield size={14} />,
}

const slotNames: Record<string, string> = {
  weapon: '武器', helmet: '头盔', armor: '胸甲', leggings: '护腿', boots: '靴子', necklace: '项链', ring: '戒指', offhand: '副武器',
}

const statNames: Record<string, string> = {
  hp: '生命值', mp: '法力值', atk: '攻击力', def: '防御力', mag: '魔法力', mdef: '魔防', agi: '敏捷', luk: '幸运', con: '体质', wil: '意志',
  atkPct: '攻击力%', defPct: '防御力%', magPct: '魔法力%', mdefPct: '魔防%',
  critRate: '暴击率', critDmg: '暴击伤害', lifesteal: '吸血', reflect: '反伤', elemDmg: '附加元素伤害',
  expGain: '经验获取', goldGain: '金币获取', killHeal: '击杀回血', killMp: '击杀回蓝',
  physRes: '物理异常抗性', magRes: '精神异常抗性',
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

const typeNames: Record<string, string> = {
  equipment: '装备', consumable: '消耗品', material: '材料', skillbook: '技能书', currency: '货币',
}

/** 装备位展示顺序（存档槽位键：戒指=ring1，副武器=ring2，与 gameStore/服务端一致） */
const SLOT_ORDER = ['weapon', 'helmet', 'armor', 'leggings', 'boots', 'necklace', 'ring1', 'ring2'] as const

/** 槽位键 → 显示名 */
const SLOT_KEY_NAMES: Record<string, string> = {
  weapon: '武器', helmet: '头盔', armor: '胸甲', leggings: '护腿',
  boots: '靴子', necklace: '项链', ring1: '戒指', ring2: '副武器',
}

/** 槽位键 → 物品 slot 值（戒指物品的 slot 是 ring，装备时映射到 ring1） */
const SLOT_TO_ITEM_SLOT: Record<string, string> = { ring1: 'ring', ring2: 'offhand' }

const filters = ['全部', '装备', '消耗品', '材料', '技能书'] as const
const filterTypeMap: Record<string, string> = { '装备': 'equipment', '消耗品': 'consumable', '材料': 'material', '技能书': 'skillbook' }

export default function Inventory() {
  const navigate = useNavigate()
  const store = useGameStore()
  const [activeFilter, setActiveFilter] = useState<(typeof filters)[number]>('全部')
  const [showAdvFilter, setShowAdvFilter] = useState(false)
  const [fQualities, setFQualities] = useState<string[]>([])
  const [fSlots, setFSlots] = useState<string[]>([])
  const [fStats, setFStats] = useState<string[]>([])
  const [fSetTier, setFSetTier] = useState<number>(0) // 0=任意
  const [fSetIds, setFSetIds] = useState<string[]>([]) // 套装分类（多选）
  const [fEnhance, setFEnhance] = useState<number>(0) // 0=任意, 5=+5以上, 10=+10以上, 15=+15以上

  const toggleIn = (arr: string[], v: string, set: (a: string[]) => void) =>
    set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v])

  const advFilterCount = fQualities.length + fSlots.length + fStats.length + fSetIds.length + (fSetTier > 0 ? 1 : 0) + (fEnhance > 0 ? 1 : 0)
  const clearAdvFilter = () => { setFQualities([]); setFSlots([]); setFStats([]); setFSetTier(0); setFSetIds([]); setFEnhance(0) }
  const [selectedItem, setSelectedItem] = useState<Item | null>(null)
  const [useMsg, setUseMsg] = useState('')
  // 装备位选择弹层：点击空装备位弹出该部位可选装备
  const [slotPicker, setSlotPicker] = useState<string | null>(null)
  // 批量分解模式：手动点选 / 按筛选条件全选，一次分解多件装备
  const [batchMode, setBatchMode] = useState(false)
  const [selUids, setSelUids] = useState<string[]>([])
  const [batchBusy, setBatchBusy] = useState(false)

  // 加载目录（套装名、技能名解析）
  const [, setCatalogReady] = useState(false)
  useEffect(() => {
    loadCatalogs()
    return onCatalogLoaded(() => setCatalogReady(true))
  }, [])

  useEffect(() => {
    if (!useMsg) return
    const t = setTimeout(() => setUseMsg(''), 2500)
    return () => clearTimeout(t)
  }, [useMsg])

  // 切换页签时退出批量分解模式
  useEffect(() => {
    if (activeFilter !== '装备') { setBatchMode(false); setSelUids([]) }
  }, [activeFilter])

  const inventory = store.inventory
  const equipment = store.equipment

  const filtered = (activeFilter === '全部' ? inventory
    : inventory.filter((i) => i.type === filterTypeMap[activeFilter]))
    .filter((i) => {
      // 高级筛选仅作用于装备
      if (i.type !== 'equipment') return advFilterCount === 0
      if (fQualities.length > 0 && !fQualities.includes(i.quality)) return false
      if (fSlots.length > 0 && !fSlots.includes(i.slot || '')) return false
      if (fStats.length > 0) {
        const eff = getEffectiveStats(i)
        if (!fStats.every((s) => (eff[s] || 0) > 0)) return false
      }
      if (fSetTier > 0 && (i.setTier || 0) !== fSetTier) return false
      if (fSetIds.length > 0 && !fSetIds.includes(i.setId || '')) return false
      if (fEnhance > 0 && (i.enhanceLevel || 0) < fEnhance) return false
      return true
    })

  // 当前选中物品是否正装备在某个槽位（已装备物品显示「卸下」而非装备/分解/丢弃）
  const equippedSlotOfSelected = selectedItem
    ? Object.entries(equipment).find(([, it]) => it?.uid === selectedItem.uid)?.[0]
    : undefined

  const handleEquip = async (item: Item) => {
    if (item.type !== 'equipment') return
    // 构筑锁定：战斗会话中允许换装，但当前战斗仍按开战时构筑结算
    const locked = useGameStore.getState().lockedBuild != null
    const r = await charApi.equip(item.uid)
    if (!r.success) setUseMsg(r.message)
    else if (locked) setUseMsg('已更换装备 · 当前战斗仍按开战时构筑结算，停止战斗或切换玩法后生效')
    setSelectedItem(null)
  }

  const handleUnequip = async (slot: string) => {
    const locked = useGameStore.getState().lockedBuild != null
    const r = await charApi.unequip(slot)
    if (!r.success) setUseMsg(r.message)
    else if (locked) setUseMsg('已卸下装备 · 当前战斗仍按开战时构筑结算，停止战斗或切换玩法后生效')
  }

  const handleUse = async (item: Item) => {
    if (item.type === 'consumable' || item.type === 'skillbook') {
      const r = await charApi.useItem(item.uid)
      setUseMsg(r.message)
      if (r.success) {
        setSelectedItem((prev) => {
          if (!prev) return prev
          const still = useGameStore.getState().inventory.find((i) => i.uid === prev.uid)
          return still || null
        })
      }
    }
  }

  return (
    <div className="flex min-h-screen flex-col" style={{ backgroundColor: 'var(--bg-primary)' }}>
      {useMsg && (
        <div className="px-4 py-2 text-center text-sm font-medium"
          style={{ backgroundColor: 'rgba(63,185,80,0.15)', color: '#3FB950' }}>
          {useMsg}
        </div>
      )}

      <div className="flex flex-1 flex-col lg:flex-row">
        {/* Main Area */}
        <div className="flex-1 p-4">
          {/* Filters */}
          <div className="mb-3 flex flex-wrap gap-2">
            {filters.map((f) => (
              <button key={f} onClick={() => setActiveFilter(f)}
                className="rounded-full px-3 py-1 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: activeFilter === f ? 'var(--accent)' : 'var(--bg-hover)',
                  color: activeFilter === f ? 'var(--bg-primary)' : 'var(--text-secondary)',
                }}>{f}</button>
            ))}
            {activeFilter === '装备' && (
              <button onClick={() => setShowAdvFilter((v) => !v)}
                className="rounded-full px-3 py-1 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: showAdvFilter || advFilterCount > 0 ? 'rgba(163,113,247,0.3)' : 'var(--bg-hover)',
                  color: showAdvFilter || advFilterCount > 0 ? '#A371F7' : 'var(--text-secondary)',
                  border: advFilterCount > 0 ? '1px solid #A371F7' : '1px solid transparent',
                }}>
                筛选{advFilterCount > 0 ? ` (${advFilterCount})` : ''}
              </button>
            )}
            {activeFilter === '装备' && (
              <button onClick={() => { setBatchMode((v) => !v); setSelUids([]) }}
                className="rounded-full px-3 py-1 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: batchMode ? 'rgba(201,168,76,0.3)' : 'var(--bg-hover)',
                  color: batchMode ? '#C9A84C' : 'var(--text-secondary)',
                  border: batchMode ? '1px solid #C9A84C' : '1px solid transparent',
                }}>
                批量分解
              </button>
            )}
          </div>

          {/* Advanced Filter Panel（仅装备页签） */}
          {activeFilter === '装备' && showAdvFilter && (
            <div className="mb-3 rounded-lg p-3" style={{ backgroundColor: 'var(--bg-card)', border: '1px solid var(--border-color)' }}>
              {([
                ['品质', Object.entries(qualityNames), fQualities, setFQualities, qualityColors] as const,
                ['部位', Object.entries(slotNames), fSlots, setFSlots, null] as const,
                ['词条属性', Object.entries(statNames), fStats, setFStats, null] as const,
              ]).map(([title, entries, sel, setSel, colors]) => (
                <div key={title as string} className="mb-2">
                  <div className="mb-1 text-[10px] font-bold" style={{ color: 'var(--text-muted)' }}>{title as string}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {(entries as [string, string][]).map(([code, label]) => {
                      const on = (sel as string[]).includes(code)
                      const c = colors ? (colors as Record<string, string>)[code] : '#A371F7'
                      return (
                        <button key={code}
                          onClick={() => toggleIn(sel as string[], code, setSel as (a: string[]) => void)}
                          className="rounded-full px-2.5 py-0.5 text-[10px] transition-colors"
                          style={{
                            backgroundColor: on ? 'rgba(163,113,247,0.25)' : 'var(--bg-hover)',
                            color: on ? c : 'var(--text-muted)',
                            border: on ? `1px solid ${c}` : '1px solid transparent',
                          }}>{label}</button>
                      )
                    })}
                  </div>
                </div>
              ))}
              {/* 套装分类（多选，目录动态生成） */}
              <div className="mb-2">
                <div className="mb-1 text-[10px] font-bold" style={{ color: 'var(--text-muted)' }}>套装</div>
                <div className="flex flex-wrap gap-1.5">
                  {getAllSets().map((s) => {
                    const on = fSetIds.includes(s.id)
                    return (
                      <button key={s.id}
                        onClick={() => toggleIn(fSetIds, s.id, setFSetIds)}
                        className="rounded-full px-2.5 py-0.5 text-[10px] transition-colors"
                        style={{
                          backgroundColor: on ? 'rgba(163,113,247,0.25)' : 'var(--bg-hover)',
                          color: on ? '#A371F7' : 'var(--text-muted)',
                          border: on ? '1px solid #A371F7' : '1px solid transparent',
                        }}>{s.name}</button>
                    )
                  })}
                </div>
              </div>
              <div className="mb-2 flex flex-wrap gap-4">
                <div>
                  <div className="mb-1 text-[10px] font-bold" style={{ color: 'var(--text-muted)' }}>套装阶级</div>
                  <div className="flex flex-wrap gap-1.5">
                    {[0, ...[...new Set(getAllSets().map((s) => s.tier))].sort((a, b) => a - b)].map((v) => (
                      <button key={v} onClick={() => setFSetTier(v)}
                        className="rounded-full px-2.5 py-0.5 text-[10px]"
                        style={{
                          backgroundColor: fSetTier === v ? 'rgba(163,113,247,0.25)' : 'var(--bg-hover)',
                          color: fSetTier === v ? '#A371F7' : 'var(--text-muted)',
                        }}>{v === 0 ? '任意' : `${v}阶`}</button>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="mb-1 text-[10px] font-bold" style={{ color: 'var(--text-muted)' }}>强化等级</div>
                  <div className="flex gap-1.5">
                    {[[0, '任意'], [5, '+5以上'], [10, '+10以上'], [15, '+15以上']].map(([v, label]) => (
                      <button key={v} onClick={() => setFEnhance(v as number)}
                        className="rounded-full px-2.5 py-0.5 text-[10px]"
                        style={{
                          backgroundColor: fEnhance === v ? 'rgba(163,113,247,0.25)' : 'var(--bg-hover)',
                          color: fEnhance === v ? '#A371F7' : 'var(--text-muted)',
                        }}>{label}</button>
                    ))}
                  </div>
                </div>
              </div>
              {advFilterCount > 0 && (
                <button onClick={clearAdvFilter} className="text-[10px] underline" style={{ color: 'var(--text-muted)' }}>
                  清空筛选
                </button>
              )}
            </div>
          )}

          {/* 装备位：8 个槽位常显；空位点击弹出该部位可选装备，已装备点击查看属性 */}
          <div className="mb-4">
            <div className="mb-2 text-xs font-bold" style={{ color: 'var(--accent)' }}>装备位</div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {SLOT_ORDER.map((slot) => {
                const item = equipment[slot]
                const iconKey = item?.slot || SLOT_TO_ITEM_SLOT[slot] || slot
                return (
                  <button key={slot}
                    onClick={() => {
                      if (item) setSelectedItem(item)
                      else setSlotPicker(slotPicker === slot ? null : slot)
                    }}
                    className="game-card relative flex items-center gap-2 p-2 text-left transition-all hover:scale-[1.02]"
                    style={{ borderColor: slotPicker === slot ? 'var(--accent)' : undefined }}>
                    <div style={{ color: item ? qualityColors[item.quality] : 'var(--text-muted)' }}>{slotIcons[iconKey]}</div>
                    <div className="min-w-0 flex-1">
                      {item ? (
                        <>
                          <div className="truncate text-xs font-bold" style={{ color: qualityColors[item.quality] }}>{getItemDisplayName(item)}</div>
                          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {SLOT_KEY_NAMES[slot]}
                            {item.setId && getSetInfo(item.setId) ? ` · ${getSetInfo(item.setId)!.name}` : ''}
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>{SLOT_KEY_NAMES[slot]}</div>
                          <div className="text-[10px]" style={{ color: 'var(--text-muted)', opacity: 0.7 }}>空 · 点击装备</div>
                        </>
                      )}
                    </div>
                    {item && (
                      <span onClick={(e) => { e.stopPropagation(); void handleUnequip(slot) }}
                        className="ml-1 cursor-pointer" style={{ color: 'var(--danger)' }}>
                        <X size={12} />
                      </span>
                    )}
                  </button>
                )
              })}
            </div>

            {/* 空位装备选择弹层 */}
            {slotPicker && (() => {
              const itemSlot = SLOT_TO_ITEM_SLOT[slotPicker] || slotPicker
              const candidates = inventory.filter((i) => i.type === 'equipment' && i.slot === itemSlot)
              return (
                <div className="mt-2 rounded-lg p-2" style={{ backgroundColor: 'var(--bg-card)', border: '1px solid var(--accent)' }}>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-xs font-bold" style={{ color: 'var(--accent)' }}>选择{SLOT_KEY_NAMES[slotPicker]}</span>
                    <button onClick={() => setSlotPicker(null)} style={{ color: 'var(--text-muted)' }}><X size={14} /></button>
                  </div>
                  {candidates.length === 0 ? (
                    <div className="py-3 text-center text-xs" style={{ color: 'var(--text-muted)' }}>背包里没有该部位的装备</div>
                  ) : (
                    <div className="grid max-h-48 grid-cols-2 gap-1.5 overflow-y-auto sm:grid-cols-4">
                      {candidates.map((i) => (
                        <button key={i.uid}
                          onClick={() => { void handleEquip(i); setSlotPicker(null) }}
                          className="rounded p-1.5 text-left transition-all hover:scale-[1.02]"
                          style={{ backgroundColor: 'var(--bg-hover)', border: '1px solid var(--border-color)' }}>
                          <div className="truncate text-xs font-bold" style={{ color: qualityColors[i.quality] }}>{getItemDisplayName(i)}</div>
                          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {qualityNames[i.quality]}{i.setId && getSetInfo(i.setId) ? ` · ${getSetInfo(i.setId)!.name}` : ''}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )
            })()}
          </div>

          {/* 批量分解工具栏 */}
          {batchMode && activeFilter === '装备' && (() => {
            const equippable = filtered.filter((i) => i.type === 'equipment')
            const selItems = equippable.filter((i) => selUids.includes(i.uid))
            const estGold = selItems.reduce((s, i) => s + getDisassembleGold(i), 0)
            const toggleUid = (uid: string) =>
              setSelUids((prev) => prev.includes(uid) ? prev.filter((u) => u !== uid) : [...prev, uid])
            const doBatchDisassemble = async () => {
              if (selUids.length === 0 || batchBusy) return
              if (!window.confirm(`确定分解选中的 ${selUids.length} 件装备？预计获得 ${estGold} 金币`)) return
              setBatchBusy(true)
              let totalGold = 0, totalCount = 0
              try {
                // 服务端单次上限 50 件，超出自动分批
                for (let i = 0; i < selUids.length; i += 50) {
                  const r = await charApi.disassemble(selUids.slice(i, i + 50))
                  if (r.success) { totalGold += (r as { gold?: number }).gold || 0; totalCount += Math.min(50, selUids.length - i) }
                  else { setUseMsg(r.message); break }
                }
                if (totalCount > 0) setUseMsg(`分解 ${totalCount} 件装备，获得 ${totalGold} 金币`)
                setSelUids([])
              } finally { setBatchBusy(false) }
            }
            return (
              <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg p-2"
                style={{ backgroundColor: 'var(--bg-card)', border: '1px solid rgba(201,168,76,0.4)' }}>
                <span className="text-xs" style={{ color: '#C9A84C' }}>
                  已选 {selUids.length} 件{selUids.length > 0 ? ` · 预计 +${estGold} 金币` : ''}
                </span>
                <button onClick={() => setSelUids(equippable.map((i) => i.uid))}
                  className="rounded-full px-2.5 py-0.5 text-[10px]"
                  style={{ backgroundColor: 'var(--bg-hover)', color: 'var(--text-secondary)' }}>
                  选中筛选结果（{equippable.length}）
                </button>
                <button onClick={() => setSelUids([])}
                  className="rounded-full px-2.5 py-0.5 text-[10px]"
                  style={{ backgroundColor: 'var(--bg-hover)', color: 'var(--text-muted)' }}>
                  清空
                </button>
                <button onClick={() => void doBatchDisassemble()} disabled={selUids.length === 0 || batchBusy}
                  className="ml-auto rounded-full px-3 py-1 text-xs font-bold disabled:opacity-40"
                  style={{ backgroundColor: 'rgba(201,168,76,0.2)', color: '#C9A84C', border: '1px solid #C9A84C' }}>
                  {batchBusy ? '分解中…' : `分解选中（${selUids.length}）`}
                </button>
              </div>
            )
          })()}
          {/* Inventory Grid */}
          <div className="mb-2 flex items-center justify-between text-xs font-bold" style={{ color: 'var(--text-secondary)' }}>
            <span>背包物品</span>
            <span style={{ color: 'var(--text-muted)' }}>{inventory.length} / 40</span>
          </div>
          {filtered.length === 0 ? (
            <div className="rounded-lg p-8 text-center text-sm" style={{ backgroundColor: 'var(--bg-hover)', color: 'var(--text-muted)' }}>
              背包空空如也
            </div>
          ) : (
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 lg:grid-cols-8">
              {filtered.map((item) => {
                const IconComp = item.type === 'equipment' ? Swords
                  : item.type === 'skillbook' ? BookOpen
                  : item.type === 'material' ? Hammer
                  : item.id.includes('hp') ? Heart
                  : item.id.includes('mp') ? Droplets
                  : item.type === 'consumable' ? Beaker
                  : Package
                return (
                  <button key={item.uid} onClick={() => {
                    if (batchMode && item.type === 'equipment') {
                      setSelUids((prev) => prev.includes(item.uid) ? prev.filter((u) => u !== item.uid) : [...prev, item.uid])
                    } else setSelectedItem(item)
                  }}
                    className="game-card relative flex flex-col items-center justify-center p-2 transition-all hover:scale-[1.05]"
                    style={{
                      borderColor: batchMode && selUids.includes(item.uid) ? '#C9A84C'
                        : selectedItem?.uid === item.uid ? qualityColors[item.quality] : 'var(--border-color)',
                      boxShadow: batchMode && selUids.includes(item.uid) ? '0 0 0 1px #C9A84C' : undefined,
                    }}>
                    {batchMode && item.type === 'equipment' && (
                      <span className="absolute right-1 top-1 flex h-3.5 w-3.5 items-center justify-center rounded-sm text-[9px] font-bold"
                        style={{
                          backgroundColor: selUids.includes(item.uid) ? '#C9A84C' : 'var(--bg-hover)',
                          color: selUids.includes(item.uid) ? 'var(--bg-primary)' : 'transparent',
                          border: `1px solid ${selUids.includes(item.uid) ? '#C9A84C' : 'var(--border-color)'}`,
                        }}>✓</span>
                    )}
                    <IconComp size={22} style={{ color: qualityColors[item.quality] }} />
                    <span className="mt-1 truncate text-[10px]" style={{ color: qualityColors[item.quality], maxWidth: '100%' }}>{getItemDisplayName(item)}</span>
                    {item.quantity > 1 && (
                      <span className="absolute bottom-1 right-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold"
                        style={{ backgroundColor: 'var(--accent)', color: 'var(--bg-primary)' }}>
                        {item.quantity}
                      </span>
                    )}
                    {item.type === 'equipment' && item.stats && (
                      <div className="absolute left-1 top-1 h-1.5 w-1.5 rounded-full" style={{ backgroundColor: '#3FB950' }} />
                    )}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Detail Panel */}
        {selectedItem && (
          <div className="w-full border-t p-4 lg:w-[320px] lg:border-l lg:border-t-0" style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-card)' }}>
            <h3 className="text-lg font-bold" style={{ color: qualityColors[selectedItem.quality] }}>{getItemDisplayName(selectedItem)}</h3>
            <div className="mb-2 flex flex-wrap gap-2">
              <span className="rounded px-1.5 py-0.5 text-[10px] font-medium" style={{ backgroundColor: 'var(--bg-hover)', color: 'var(--text-muted)' }}>
                {typeNames[selectedItem.type] || selectedItem.type}
              </span>
              <span className="rounded px-1.5 py-0.5 text-[10px] font-medium" style={{ backgroundColor: 'var(--bg-hover)', color: qualityColors[selectedItem.quality] }}>
                {qualityNames[selectedItem.quality]}
              </span>
              {selectedItem.setId && getSetInfo(selectedItem.setId) && (
                <span className="rounded px-1.5 py-0.5 text-[10px] font-medium" style={{ backgroundColor: 'rgba(201,168,76,0.15)', color: '#C9A84C' }}>
                  {getSetInfo(selectedItem.setId)!.name}
                </span>
              )}
            </div>
            {selectedItem.slot && (
              <div className="mb-2 text-xs" style={{ color: 'var(--text-muted)' }}>部位: {slotNames[selectedItem.slot] || selectedItem.slot}</div>
            )}
            <p className="mb-3 text-sm" style={{ color: 'var(--text-secondary)' }}>{selectedItem.desc}</p>
            {selectedItem.type === 'equipment' && (() => {
              const pTier = store.player?.tier || 1
              const pLevel = store.player?.level || 1
              const scale = getEquipScale(selectedItem, pTier, pLevel)
              const eff = getEffectiveStats(selectedItem, scale)
              const orig = scale < 1 ? getEffectiveStats(selectedItem) : null
              const affixes = selectedItem.affixes || {}
              const mainStats = Object.entries(eff).filter(([s, v]) => !(s in affixes) && v !== 0)
              const enhLv = selectedItem.enhanceLevel || 0
              // 主属性 roll 区间：配表基础值 ±10%，随强化同步放大
              const baseStats = getItemInfo(selectedItem.id)?.stats || {}
              const mainRange = (stat: string): [number, number] | null => {
                const b = baseStats[stat]
                return b ? applyEnhanceToRange(getMainRollRange(b), enhLv) : null
              }
              // 副词条 roll 区间：词条池 min~max × 阶级 × 品质倍率，随强化同步放大
              const affixRange = (stat: string): [number, number] | null => {
                const r = getAffixRollRange(stat, selectedItem.quality, selectedItem.setTier || 1)
                return r ? applyEnhanceToRange(r, enhLv, stat) : null
              }
              const affixStats = Object.entries(affixes).map(([s, v]) => {
                const lv = selectedItem.enhanceLevel || 0
                return [s, applyEnhance(s, v, lv)] as const
              })
              return (
                <>
                  {scale < 1 && (
                    <div className="mb-2 rounded p-1.5 text-[10px]" style={{ backgroundColor: 'rgba(248,81,73,0.1)', color: '#F85149' }}>
                      等阶不足：{selectedItem.setTier || 1} 阶装备 / 当前等阶 {pTier}，基础属性仅解锁 {Math.round(scale * 100)}%（括号内为原属性）
                    </div>
                  )}
                  {mainStats.map(([stat, val]) => {
                    const r = mainRange(stat)
                    return (
                      <div key={stat} className="mb-1 text-sm" style={{ color: '#3FB950' }}>
                        {statNames[stat] || stat} +{val}
                        {r && <span className="ml-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>({formatRollRange(stat, r)})</span>}
                        {orig && orig[stat] !== undefined && orig[stat] !== val && (
                          <span className="ml-1 text-xs" style={{ color: 'var(--text-muted)' }}>（原 +{orig[stat]}）</span>
                        )}
                      </div>
                    )
                  })}
                  {affixStats.length > 0 && (
                    <div className="mt-2 border-t pt-2" style={{ borderColor: 'var(--border-color)' }}>
                      <div className="mb-1 text-[10px] font-bold" style={{ color: 'var(--text-muted)' }}>随机词条</div>
                      {affixStats.map(([stat, val]) => {
                        const r = affixRange(stat)
                        return (
                          <div key={stat} className="mb-1 text-sm" style={{ color: '#79C0FF' }}>
                            {statNames[stat] || stat} {formatAffixValue(stat, val)}
                            {r && <span className="ml-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>({formatRollRange(stat, r)})</span>}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </>
              )
            })()}
            {selectedItem.type === 'skillbook' && selectedItem.learnSkillId && (
              <div className="mb-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                可学习：{getSkillInfo(selectedItem.learnSkillId)?.name || selectedItem.learnSkillId}
              </div>
            )}
            {selectedItem.value !== undefined && (
              <div className="mb-2 text-xs" style={{ color: '#C9A84C' }}>价值: {selectedItem.value} 金币</div>
            )}
            {/* 套装加成说明 */}
            {selectedItem.setId && getSetInfo(selectedItem.setId) && (
              <div className="mb-3 rounded p-2 text-xs" style={{ backgroundColor: 'var(--bg-hover)' }}>
                <div className="mb-1 font-bold" style={{ color: '#C9A84C' }}>{getSetInfo(selectedItem.setId)!.name} 套装效果</div>
                {getSetInfo(selectedItem.setId)!.bonus.map((b) => (
                  <div key={b.pieces} style={{ color: 'var(--text-muted)' }}>
                    {b.pieces}件：{Object.entries(b.stats).map(([k, v]) => `${statNames[k] || k}+${v}`).join('、')}
                  </div>
                ))}
              </div>
            )}
            <div className="mt-4 flex gap-2">
              {selectedItem.type === 'equipment' && equippedSlotOfSelected && (
                <button onClick={() => { void handleUnequip(equippedSlotOfSelected); setSelectedItem(null) }}
                  className="game-btn-primary flex-1 text-xs">卸下</button>
              )}
              {selectedItem.type === 'equipment' && !equippedSlotOfSelected && (
                <button onClick={() => handleEquip(selectedItem)} className="game-btn-primary flex-1 text-xs">装备</button>
              )}
              {selectedItem.type === 'equipment' && !equippedSlotOfSelected && (
                <button onClick={() => {
                  void charApi.disassemble([selectedItem.uid]).then((r) => {
                    setUseMsg(r.message)
                    if (r.success) setSelectedItem(null)
                  })
                }} className="game-btn-secondary flex-1 text-xs"
                  style={{ borderColor: '#C9A84C', color: '#C9A84C' }}>
                  分解（+{getDisassembleGold(selectedItem)} 金币）
                </button>
              )}
              {selectedItem.type === 'consumable' && (
                <button onClick={() => handleUse(selectedItem)} className="game-btn-primary flex-1 text-xs">使用</button>
              )}
              {selectedItem.type === 'skillbook' && (
                <button onClick={() => handleUse(selectedItem)} className="game-btn-primary flex-1 text-xs">学习</button>
              )}
              {!equippedSlotOfSelected && (
                <button onClick={() => { store.removeItem(selectedItem.uid); setSelectedItem(null); }} className="game-btn-secondary text-xs" style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}>丢弃</button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
