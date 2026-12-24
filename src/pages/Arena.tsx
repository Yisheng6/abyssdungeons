// 幻妄天梯：30 席位榜（空位上榜 / 占位挑战）+ 阵容编辑 + 结算播报
import { useState, useRef, useEffect } from 'react'
import { Swords, Shield, Crown } from 'lucide-react'
import { trpc } from '@/providers/trpc'
import { getToken } from '@/lib/auth'
import { applyServerState } from '@/lib/char-api'

type TabKey = 'ladder' | 'formation'

interface ChallengeResult {
  victory: boolean
  rounds: number
  logs: string[]
  targetSlot: number
  mySlotBefore: number | null
  mySlotAfter: number | null
  slotChanged: boolean
  defenderName: string
  rewards: { exp: number; gold: number; diamonds: number }
  teamA: Array<{ name: string; hpPct: number }>
  teamB: Array<{ name: string; hpPct: number }>
  masteryUps: Array<{ skillId: string; name: string; level: number }>
  daily: { used: number; limit: number }
  state?: unknown
  version?: number
}

export default function Arena() {
  const token = getToken()
  const [tab, setTab] = useState<TabKey>('ladder')
  const [error, setError] = useState('')
  const [result, setResult] = useState<ChallengeResult | null>(null)
  const [busySlot, setBusySlot] = useState<number | null>(null)
  const logRef = useRef<HTMLDivElement>(null)

  const infoQ = trpc.arena.info.useQuery({ token })
  const slotsQ = trpc.arena.slots.useQuery({ token }, { enabled: tab === 'ladder' })

  const refresh = () => { infoQ.refetch(); slotsQ.refetch() }
  const err = (e: unknown) => setError(e instanceof Error ? e.message : String(e))

  const challengeMut = trpc.arena.challenge.useMutation({
    onError: (e) => { setBusySlot(null); err(e) },
    onSuccess: (r) => {
      setBusySlot(null)
      setResult(r as ChallengeResult)
      if (r.state) applyServerState({ state: r.state, version: r.version })
      refresh()
    },
  })
  const takeMut = trpc.arena.takeSlot.useMutation({
    onError: (e) => { setBusySlot(null); err(e) },
    onSuccess: () => { setBusySlot(null); refresh() },
  })
  const formationMut = trpc.arena.setFormation.useMutation({ onError: err, onSuccess: refresh })

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [result?.logs?.length])

  const info = infoQ.data
  const needClasses = info ? info.classes.length < info.teamSize : false
  const onBoard = info ? info.slot !== null : false
  const dailyFull = info ? info.daily.used >= info.daily.limit : false

  const doChallenge = (slot: number) => {
    setError(''); setResult(null); setBusySlot(slot)
    challengeMut.mutate({ token, slot })
  }
  const doTake = (slot: number) => {
    setError(''); setBusySlot(slot)
    takeMut.mutate({ token, slot })
  }

  return (
    <div className="min-h-full bg-[#0d0b14] text-neutral-200 p-4 md:p-6 max-w-3xl mx-auto">
      {/* 头部：我的席位 / 段位 / 今日次数 */}
      <div className="rounded-lg border border-purple-900/40 bg-[#14101f] p-4 mb-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <div className="flex items-center gap-2">
              <Swords size={18} className="text-purple-400" />
              <span className="text-lg font-bold text-purple-300">幻妄天梯</span>
              {info && <span className="text-xs px-2 py-0.5 rounded bg-purple-900/50 text-purple-200">{info.rankName}</span>}
            </div>
            {info && (
              <div className="mt-1 text-xs text-neutral-400">
                {info.slot !== null
                  ? <>当前席位 <span className="text-amber-300 font-mono">第 {info.slot} 席</span></>
                  : <span className="text-neutral-500">尚未上榜</span>}
                {' · '}今日挑战 <span className={dailyFull ? 'text-red-400' : 'text-emerald-300'}>{info.daily.used}/{info.daily.limit}</span>
              </div>
            )}
          </div>
          {info && <div className="text-[11px] text-neutral-500 max-w-[220px] text-right">{info.desc}</div>}
        </div>
      </div>

      {/* 页签 */}
      <div className="flex gap-1 mb-4">
        {([['ladder', '天梯席位'], ['formation', '阵容']] as Array<[TabKey, string]>).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`px-4 py-1.5 rounded text-sm transition ${tab === k ? 'bg-purple-700 text-white' : 'bg-[#1a1626] text-neutral-400 hover:text-neutral-200'}`}>
            {label}
          </button>
        ))}
      </div>

      {error && <div className="mb-3 text-sm text-red-400 bg-red-950/40 border border-red-900/50 rounded px-3 py-2">{error}</div>}
      {needClasses && tab !== 'formation' && (
        <div className="mb-3 text-sm text-amber-300 bg-amber-950/30 border border-amber-900/40 rounded px-3 py-2">
          需要创建至少 {info?.teamSize} 个职业角色才能参战，请先在「角色」页创建新职业。
        </div>
      )}

      {/* ─── 天梯席位 ─── */}
      {tab === 'ladder' && (
        <div>
          {!result ? (
            <>
              {slotsQ.isLoading && <div className="text-sm text-neutral-500 py-8 text-center">窥视天梯中……</div>}
              <div className="rounded-lg border border-neutral-800 bg-[#14101f] overflow-hidden">
                {(slotsQ.data || []).map((s) => {
                  const mine = s.username !== null && s.slot === info?.slot
                  return (
                    <div key={s.slot}
                      className={`flex items-center gap-3 px-3 py-2.5 border-b border-neutral-800/60 last:border-0 ${mine ? 'bg-purple-950/30' : ''}`}>
                      <span className={`w-8 text-center font-mono text-sm shrink-0 ${s.slot <= 3 ? 'text-amber-300' : 'text-neutral-500'}`}>
                        {s.slot}
                      </span>
                      <div className="flex-1 min-w-0">
                        {s.username ? (
                          <>
                            <div className="flex items-center gap-2">
                              <span className="text-sm text-neutral-100 truncate">{s.name}</span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-900/40 text-purple-300 shrink-0">{s.rankName}</span>
                              {mine && <span className="text-[10px] text-purple-400 shrink-0">（我）</span>}
                            </div>
                            <div className="mt-0.5 flex flex-wrap gap-1">
                              {s.defense.map((d) => (
                                <span key={d.classId} className="text-[10px] px-1.5 py-0.5 rounded bg-[#1e1930] text-neutral-500">
                                  {d.name} Lv.{d.level}
                                </span>
                              ))}
                            </div>
                          </>
                        ) : (
                          <span className="text-sm text-neutral-600">虚位以待</span>
                        )}
                      </div>
                      {/* 按钮：空位→上榜；有人→挑战；自己→无 */}
                      {s.username === null && (
                        <button
                          disabled={onBoard || needClasses || busySlot !== null}
                          onClick={() => doTake(s.slot)}
                          className="shrink-0 px-3 py-1.5 rounded bg-amber-700 hover:bg-amber-600 disabled:opacity-40 disabled:cursor-not-allowed text-xs text-white">
                          {busySlot === s.slot ? '…' : '上榜'}
                        </button>
                      )}
                      {s.username !== null && !mine && (
                        <button
                          disabled={needClasses || dailyFull || busySlot !== null}
                          onClick={() => doChallenge(s.slot)}
                          className="shrink-0 px-3 py-1.5 rounded bg-purple-700 hover:bg-purple-600 disabled:opacity-40 disabled:cursor-not-allowed text-xs text-white">
                          {busySlot === s.slot ? '交锋中…' : '挑战'}
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
              <div className="mt-2 text-[11px] text-neutral-600 leading-5">
                · 空位可直接上榜；挑战胜利则取而代之，败者的镜像坠下天梯。<br />
                · 席位号越小排名越高；高位挑战低位胜利仅计战绩，席位不变。
              </div>
            </>
          ) : (
            /* 结算面板 */
            <div>
              <div className={`rounded-lg border p-4 mb-3 ${result.victory ? 'border-amber-700/50 bg-amber-950/20' : 'border-neutral-800 bg-[#14101f]'}`}>
                <div className="flex items-center gap-2">
                  {result.victory && <Crown size={18} className="text-amber-400" />}
                  <span className={`text-lg font-bold ${result.victory ? 'text-amber-300' : 'text-neutral-300'}`}>
                    {result.victory ? '胜 利' : '战 败'}
                  </span>
                  <span className="text-xs text-neutral-500">{result.rounds} 回合 · vs {result.defenderName}</span>
                </div>
                <div className="mt-2 text-sm text-neutral-300 space-y-0.5">
                  {result.slotChanged && (
                    <div className="text-amber-200">
                      {result.mySlotBefore === null ? '登上天梯' : `第 ${result.mySlotBefore} 席`} → <span className="font-mono font-bold">第 {result.mySlotAfter} 席</span>
                      ，{result.defenderName} 的镜像坠入低语
                    </div>
                  )}
                  {result.victory && !result.slotChanged && (
                    <div className="text-neutral-400">守擂成功（你当前排名更高，席位不变）</div>
                  )}
                  {!result.victory && (
                    <div className="text-neutral-400">挑战失败，第 {result.targetSlot} 席仍由 {result.defenderName} 占据</div>
                  )}
                  <div className="text-xs text-neutral-400">
                    战利品：金币 +{result.rewards.gold}
                    {result.rewards.exp > 0 && <> · 经验 +{result.rewards.exp}</>}
                    {result.rewards.diamonds > 0 && <> · 钻石 +{result.rewards.diamonds}</>}
                  </div>
                  {result.masteryUps.map((m, i) => (
                    <div key={i} className="text-xs text-purple-300">「{m.name}」熟练度提升至 Lv.{m.level}</div>
                  ))}
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3 text-[11px]">
                  <div>
                    <div className="text-neutral-500 mb-1">我方化身</div>
                    {result.teamA.map((m, i) => <HpRow key={i} name={m.name} hpPct={m.hpPct} />)}
                  </div>
                  <div>
                    <div className="text-neutral-500 mb-1">敌方镜像</div>
                    {result.teamB.map((m, i) => <HpRow key={i} name={m.name} hpPct={m.hpPct} />)}
                  </div>
                </div>
              </div>
              <div ref={logRef} className="rounded-lg border border-neutral-800 bg-[#0a0812] p-3 h-64 overflow-y-auto text-xs leading-5 font-mono text-neutral-400 whitespace-pre-wrap">
                {result.logs.map((l, i) => <div key={i}>{l}</div>)}
              </div>
              <button onClick={() => setResult(null)}
                className="mt-3 px-4 py-1.5 rounded bg-[#1a1626] hover:bg-[#221c33] text-sm text-neutral-300">
                返回天梯
              </button>
            </div>
          )}
        </div>
      )}

      {/* ─── 阵容 ─── */}
      {tab === 'formation' && info && (
        <div className="space-y-4">
          <FormationEditor title="进攻阵容" icon={<Swords size={14} className="text-red-400" />}
            info={info} current={info.attack} saving={formationMut.isPending}
            onSave={(ids) => formationMut.mutate({ token, kind: 'attack', classIds: ids })} />
          <FormationEditor title="防守阵容（镜像）" icon={<Shield size={14} className="text-sky-400" />}
            info={info} current={info.defense} saving={formationMut.isPending}
            onSave={(ids) => formationMut.mutate({ token, kind: 'defense', classIds: ids })} />
          <div className="text-[11px] text-neutral-500 leading-5">
            · 防守阵容会在被其他玩家挑战时以镜像出战，由 AI 自动操控，战败下榜但不损失任何资源。<br />
            · 进攻与挑战时三套化身自动施放技能（熟练度只在混乱深渊累计）。
          </div>
        </div>
      )}
    </div>
  )
}

function HpRow({ name, hpPct }: { name: string; hpPct: number }) {
  return (
    <div className="flex items-center gap-1.5 mb-1">
      <span className="w-24 truncate text-neutral-300">{name}</span>
      <div className="flex-1 h-1.5 rounded bg-neutral-800 overflow-hidden">
        <div className={`h-full ${hpPct > 50 ? 'bg-emerald-500' : hpPct > 20 ? 'bg-amber-500' : 'bg-red-600'}`} style={{ width: `${hpPct}%` }} />
      </div>
      <span className="w-8 text-right font-mono text-neutral-500">{hpPct}%</span>
    </div>
  )
}

interface InfoLike {
  teamSize: number
  classes: Array<{ classId: string; level: number; name: string }>
}

function FormationEditor({ title, icon, info, current, saving, onSave }: {
  title: string
  icon: React.ReactNode
  info: InfoLike
  current: string[]
  saving: boolean
  onSave: (ids: string[]) => void
}) {
  const [sel, setSel] = useState<string[]>(current)
  useEffect(() => { setSel(current) }, [current.join(',')])

  const toggle = (cid: string) => {
    setSel((prev) => {
      if (prev.includes(cid)) return prev.filter((x) => x !== cid)
      if (prev.length >= info.teamSize) return [...prev.slice(1), cid]
      return [...prev, cid]
    })
  }
  const changed = sel.join(',') !== current.join(',')

  return (
    <div className="rounded-lg border border-neutral-800 bg-[#14101f] p-4">
      <div className="flex items-center gap-2 mb-3">
        {icon}
        <span className="text-sm font-medium text-neutral-200">{title}</span>
        <span className="text-xs text-neutral-500">{sel.length}/{info.teamSize}</span>
        {changed && sel.length === info.teamSize && (
          <button disabled={saving} onClick={() => onSave(sel)}
            className="ml-auto px-3 py-1 rounded bg-purple-700 hover:bg-purple-600 disabled:opacity-40 text-xs text-white">
            保存
          </button>
        )}
      </div>
      {info.classes.length === 0 && <div className="text-xs text-neutral-500">尚未创建任何职业角色</div>}
      <div className="flex flex-wrap gap-2">
        {info.classes.map((c) => {
          const idx = sel.indexOf(c.classId)
          const on = idx >= 0
          return (
            <button key={c.classId} onClick={() => toggle(c.classId)}
              className={`px-3 py-1.5 rounded text-xs transition border ${on ? 'border-purple-500 bg-purple-900/40 text-purple-200' : 'border-neutral-800 bg-[#1a1626] text-neutral-400 hover:text-neutral-200'}`}>
              {on && <span className="mr-1 font-mono text-purple-400">{idx + 1}</span>}
              {c.name} Lv.{c.level}
            </button>
          )
        })}
      </div>
    </div>
  )
}
