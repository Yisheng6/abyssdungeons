// 幻妄天梯：异步 3v3 镜像对战
// 三个页签：挑战（对手列表 + 结算播报）/ 阵容（攻防编队）/ 天梯榜
import { useState, useRef, useEffect } from 'react'
import { Swords, Shield, RefreshCw, Crown } from 'lucide-react'
import { trpc } from '@/providers/trpc'
import { getToken } from '@/lib/auth'
import { applyServerState } from '@/lib/char-api'

type TabKey = 'battle' | 'formation' | 'rank'

interface ChallengeResult {
  victory: boolean
  rounds: number
  logs: string[]
  ratingBefore: number
  ratingAfter: number
  oppRatingBefore: number
  rankName: string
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
  const [tab, setTab] = useState<TabKey>('battle')
  const [error, setError] = useState('')
  const [result, setResult] = useState<ChallengeResult | null>(null)
  const [fighting, setFighting] = useState(false)
  const logRef = useRef<HTMLDivElement>(null)

  const infoQ = trpc.arena.info.useQuery({ token })
  const oppQ = trpc.arena.opponents.useQuery({ token }, { enabled: tab === 'battle' })
  const lbQ = trpc.arena.leaderboard.useQuery(undefined, { enabled: tab === 'rank' })

  const refresh = () => { infoQ.refetch(); oppQ.refetch() }
  const err = (e: unknown) => setError(e instanceof Error ? e.message : String(e))

  const challengeMut = trpc.arena.challenge.useMutation({
    onError: (e) => { setFighting(false); err(e) },
    onSuccess: (r) => {
      setFighting(false)
      setResult(r as ChallengeResult)
      if (r.state) applyServerState({ state: r.state, version: r.version })
      refresh()
    },
  })
  const formationMut = trpc.arena.setFormation.useMutation({ onError: err, onSuccess: refresh })
  const registerMut = trpc.arena.register.useMutation({ onError: err, onSuccess: refresh })

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [result?.logs?.length])

  const info = infoQ.data
  const needClasses = info ? info.classes.length < info.teamSize : false

  const doChallenge = (target: string) => {
    setError(''); setResult(null); setFighting(true)
    challengeMut.mutate({ token, target })
  }

  return (
    <div className="min-h-full bg-[#0d0b14] text-neutral-200 p-4 md:p-6 max-w-3xl mx-auto">
      {/* 头部：天梯分 / 段位 / 今日次数 */}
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
                天梯分 <span className="text-amber-300 font-mono">{info.rating}</span>
                {info.rank > 0 && <> · 第 <span className="text-amber-300">{info.rank}</span> 名</>}
                {' · '}今日挑战 <span className={info.daily.used >= info.daily.limit ? 'text-red-400' : 'text-emerald-300'}>{info.daily.used}/{info.daily.limit}</span>
              </div>
            )}
          </div>
          {info && (
            <div className="text-[11px] text-neutral-500 max-w-[220px] text-right">{info.desc}</div>
          )}
        </div>
      </div>

      {/* 页签 */}
      <div className="flex gap-1 mb-4">
        {([['battle', '挑战'], ['formation', '阵容'], ['rank', '天梯榜']] as Array<[TabKey, string]>).map(([k, label]) => (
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

      {/* ─── 挑战 ─── */}
      {tab === 'battle' && (
        <div>
          {/* 未上榜：点击直接占位（初始基础分） */}
          {info && info.rank === 0 && (
            <div className="mb-3 rounded-lg border border-amber-800/40 bg-amber-950/20 p-3 flex items-center justify-between gap-2">
              <div className="text-xs text-amber-200/80 leading-5">
                天梯虚位以待——登记后你的镜像将立于榜上，等待其他攀登者挑战。<br />
                <span className="text-neutral-500">初始天梯分 {info.baseRating}，上榜不消耗挑战次数。</span>
              </div>
              <button disabled={registerMut.isPending || needClasses}
                onClick={() => registerMut.mutate({ token })}
                className="shrink-0 px-4 py-1.5 rounded bg-amber-700 hover:bg-amber-600 disabled:opacity-40 disabled:cursor-not-allowed text-sm text-white">
                登记上榜
              </button>
            </div>
          )}
          {!result ? (
            <>
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm text-neutral-400">镜像对手（天梯分相近）</span>
                <button onClick={() => oppQ.refetch()} className="text-xs text-neutral-500 hover:text-neutral-300 flex items-center gap-1">
                  <RefreshCw size={12} /> 刷新
                </button>
              </div>
              {oppQ.isLoading && <div className="text-sm text-neutral-500 py-8 text-center">寻迹中……</div>}
              <div className="space-y-2">
                {(oppQ.data || []).map((o) => (
                  <div key={o.username} className="rounded-lg border border-neutral-800 bg-[#14101f] p-3 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-neutral-100 truncate">{o.name}</span>
                        <span className="text-xs font-mono text-amber-300">{o.rating}</span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {o.defense.map((d) => (
                          <span key={d.classId} className="text-[11px] px-1.5 py-0.5 rounded bg-[#1e1930] text-neutral-400">
                            {d.name} Lv.{d.level}
                          </span>
                        ))}
                      </div>
                    </div>
                    <button disabled={fighting || needClasses || (info ? info.daily.used >= info.daily.limit : true)}
                      onClick={() => doChallenge(o.username)}
                      className="shrink-0 px-3 py-1.5 rounded bg-purple-700 hover:bg-purple-600 disabled:opacity-40 disabled:cursor-not-allowed text-sm text-white">
                      {fighting ? '交锋中…' : '挑战'}
                    </button>
                  </div>
                ))}
                {oppQ.data && oppQ.data.length === 0 && (
                  <div className="text-sm text-neutral-500 py-8 text-center">深渊中尚无其他攀登者的回响</div>
                )}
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
                  <span className="text-xs text-neutral-500">{result.rounds} 回合</span>
                </div>
                <div className="mt-2 text-sm text-neutral-300 space-y-0.5">
                  <div>天梯分 <span className="font-mono">{result.ratingBefore}</span> → <span className={`font-mono ${result.ratingAfter >= result.ratingBefore ? 'text-emerald-300' : 'text-red-400'}`}>{result.ratingAfter}</span>（对手 {result.oppRatingBefore}） · {result.rankName}</div>
                  <div className="text-xs text-neutral-400">
                    战利品：金币 +{result.rewards.gold}
                    {result.rewards.exp > 0 && <> · 经验 +{result.rewards.exp}</>}
                    {result.rewards.diamonds > 0 && <> · 钻石 +{result.rewards.diamonds}</>}
                  </div>
                  {result.masteryUps.map((m, i) => (
                    <div key={i} className="text-xs text-purple-300">「{m.name}」熟练度提升至 Lv.{m.level}</div>
                  ))}
                </div>
                {/* 双方存活状态 */}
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
                返回对手列表
              </button>
            </div>
          )}
        </div>
      )}

      {/* ─── 阵容 ─── */}
      {tab === 'formation' && info && (
        <div className="space-y-4">
          <FormationEditor kind="attack" title="进攻阵容" icon={<Swords size={14} className="text-red-400" />}
            info={info} saving={formationMut.isPending}
            onSave={(ids) => formationMut.mutate({ token, kind: 'attack', classIds: ids })} />
          <FormationEditor kind="defense" title="防守阵容（镜像）" icon={<Shield size={14} className="text-sky-400" />}
            info={info} saving={formationMut.isPending}
            onSave={(ids) => formationMut.mutate({ token, kind: 'defense', classIds: ids })} />
          <div className="text-[11px] text-neutral-500 leading-5">
            · 防守阵容会在被其他玩家挑战时以镜像出战，由 AI 自动操控，战败不损失任何资源。<br />
            · 进攻与挑战时三套化身自动施放技能，熟练度照常累积。
          </div>
        </div>
      )}

      {/* ─── 天梯榜 ─── */}
      {tab === 'rank' && (
        <div className="rounded-lg border border-neutral-800 bg-[#14101f] overflow-hidden">
          {lbQ.isLoading && <div className="text-sm text-neutral-500 py-8 text-center">读取中……</div>}
          {(lbQ.data || []).map((r) => (
            <div key={r.username} className="flex items-center gap-3 px-4 py-2.5 border-b border-neutral-800/60 last:border-0">
              <span className={`w-7 text-center font-mono text-sm ${r.rank <= 3 ? 'text-amber-300' : 'text-neutral-500'}`}>{r.rank}</span>
              <span className="flex-1 truncate text-sm text-neutral-200">{r.name}</span>
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-purple-900/40 text-purple-300">{r.rankName}</span>
              <span className="font-mono text-sm text-amber-300 w-14 text-right">{r.rating}</span>
            </div>
          ))}
          {lbQ.data && lbQ.data.length === 0 && (
            <div className="py-8 text-center">
              <div className="text-sm text-neutral-500 mb-3">天梯虚位以待</div>
              {info && info.rank === 0 && (
                <button disabled={registerMut.isPending || needClasses}
                  onClick={() => registerMut.mutate({ token })}
                  className="px-4 py-1.5 rounded bg-amber-700 hover:bg-amber-600 disabled:opacity-40 text-sm text-white">
                  登记上榜（初始 {info.baseRating} 分）
                </button>
              )}
            </div>
          )}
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
  attack: string[]
  defense: string[]
}

function FormationEditor({ title, icon, info, current, saving, onSave }: {
  kind: 'attack' | 'defense'
  title: string
  icon: React.ReactNode
  info: InfoLike
  current?: string[]
  saving: boolean
  onSave: (ids: string[]) => void
}) {
  const initial = (title.startsWith('进攻') ? info.attack : info.defense) || []
  const [sel, setSel] = useState<string[]>(initial)
  useEffect(() => { setSel(initial) }, [initial.join(',')])

  const toggle = (cid: string) => {
    setSel((prev) => {
      if (prev.includes(cid)) return prev.filter((x) => x !== cid)
      if (prev.length >= info.teamSize) return [...prev.slice(1), cid]
      return [...prev, cid]
    })
  }
  const changed = sel.join(',') !== initial.join(',')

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
