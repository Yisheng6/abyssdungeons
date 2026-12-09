// 组队副本：大厅（建房/加入）→ 房间（站位调整）→ 战斗（血条 + 播报）→ 结算
// 服务端回合心跳：客户端只做两件事——提交动作意图、每 2~3 秒轮询增量状态
import { useState, useEffect, useRef } from 'react'
import { Swords, Users, Copy, LogOut, Play, Skull } from 'lucide-react'
import PixIcon from '@/components/PixIcon'
import { EnemySprite } from '@/lib/sprites'
import { trpc } from '@/providers/trpc'
import { getToken, getPlayerName } from '@/lib/auth'
import { useGameStore } from '@/stores/gameStore'
import { applyServerState } from '@/lib/char-api'
import { useT } from '@/lib/i18n'

interface RaidLogEntry { seq: number; round: number; text: string }

export default function Raid() {
  const t = useT()
  const token = getToken()
  const player = useGameStore((s) => s.player)
  const [logs, setLogs] = useState<RaidLogEntry[]>([])
  const lastSeqRef = useRef(0)
  const logRef = useRef<HTMLDivElement>(null)
  const [inviteInput, setInviteInput] = useState('')
  const [error, setError] = useState('')
  const [exited, setExited] = useState(false) // 撤退后立即切回大厅，不再受旧房间轮询数据影响
  const resultAppliedRef = useRef(false)

  // ─── 状态轮询：waiting 3s / fighting 2s ───
  const [interval, setPollInterval] = useState(3000)
  const stateQ = trpc.raid.state.useQuery(
    { token, afterSeq: lastSeqRef.current },
    {
      refetchInterval: interval,
      refetchIntervalInBackground: false,
      // 轮询重取期间保留上一次数据：避免数据空窗导致页面在大厅/战斗间闪切
      placeholderData: (prev) => prev,
    },
  )

  // 合并增量播报（按 seq 去重）
  useEffect(() => {
    const data = stateQ.data
    if (!data) return
    if (data.logs.length > 0) {
      const maxSeq = Math.max(...data.logs.map((l) => l.seq))
      lastSeqRef.current = Math.max(lastSeqRef.current, maxSeq)
      setLogs((prev) => {
        const seen = new Set(prev.map((l) => l.seq))
        const fresh = data.logs.filter((l) => !seen.has(l.seq))
        return fresh.length > 0 ? [...prev, ...fresh].slice(-120) : prev
      })
    }
    const st = data.room?.status
    if (st === 'fighting') setPollInterval(2000)
    else setPollInterval(3000)
    // 结算：把服务端存档应用到本地（只应用一次）
    if (st === 'settled' && data.room?.result?.state && !resultAppliedRef.current) {
      resultAppliedRef.current = true
      applyServerState({ state: data.room.result.state as Record<string, unknown>, version: data.room.result.version })
    }
    if (!data.inRoom) {
      resultAppliedRef.current = false
      lastSeqRef.current = 0
      setLogs([])
    }
  }, [stateQ.data])

  // 日志平滑滚到底部
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' })
  }, [logs])

  const dungeonsQ = trpc.raid.dungeons.useQuery()
  const dailyQ = trpc.raid.daily.useQuery({ token }, { placeholderData: (prev) => prev })
  const daily = dailyQ.data
  const err = (e: unknown) => setError(e instanceof Error ? e.message : t('操作失败'))
  const refresh = () => stateQ.refetch()

  const createMut = trpc.raid.create.useMutation({ onError: err, onSuccess: () => { setExited(false); refresh() } })
  const joinMut = trpc.raid.join.useMutation({ onError: err, onSuccess: () => { setExited(false); refresh() } })
  const leaveMut = trpc.raid.leave.useMutation({
    onError: err,
    onSuccess: () => { lastSeqRef.current = 0; setLogs([]); resultAppliedRef.current = false; refresh() },
  })
  const slotMut = trpc.raid.setSlot.useMutation({ onError: err, onSuccess: refresh })
  const startMut = trpc.raid.start.useMutation({ onError: err, onSuccess: refresh })
  // 撤退：本地立即退出到大厅（服务端已删映射，后续轮询自然确认），避免画面在战斗/观战/大厅间反复闪切
  const abandonMut = trpc.raid.abandon.useMutation({
    onError: err,
    onSuccess: () => {
      setExited(true)
      lastSeqRef.current = 0
      setLogs([])
      resultAppliedRef.current = false
      refresh()
    },
  })

  const room = stateQ.data?.room
  const inRoom = !exited && !!stateQ.data?.inRoom && !!room

  // ═══ 大厅：副本列表 + 加入 ═══
  if (!inRoom) {
    return (
      <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-4">
        <h2 className="flex flex-shrink-0 items-center gap-2 text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
          <Users size={15} style={{ color: 'var(--accent)' }} /> {t('外神虚影')}
          {daily && (
            <span className="ml-auto text-[11px] font-normal" style={{ color: daily.used >= daily.limit ? 'var(--danger)' : 'var(--text-muted)' }}>
              {t('今日挑战次数')} {daily.used}/{daily.limit}{t('（全部副本共享，等阶≥6 +1 次）')}
            </span>
          )}
        </h2>
        <div className="flex-shrink-0 text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
          {t('自虚空彼岸投射而来的残像。四位外神的力量在此交织凝聚，虽非真身，疯狂与侵蚀依旧足以碾碎理智。')}
        </div>

        {/* 加入队伍 */}
        <div className="game-card flex-shrink-0 p-3">
          <div className="mb-1.5 text-xs font-bold" style={{ color: 'var(--text-primary)' }}>{t('加入队伍')}</div>
          <div className="flex gap-2">
            <input
              value={inviteInput}
              onChange={(e) => setInviteInput(e.target.value.toUpperCase())}
              placeholder={t('输入 6 位邀请码')}
              maxLength={6}
              className="min-w-0 flex-1 rounded border bg-transparent px-2 py-1.5 font-mono text-sm tracking-widest"
              style={{ borderColor: 'var(--border-color)', color: 'var(--text-primary)' }}
            />
            <button
              onClick={() => { setError(''); joinMut.mutate({ token, inviteCode: inviteInput.trim() }) }}
              disabled={inviteInput.trim().length !== 6 || joinMut.isPending}
              className="game-btn-primary px-4 py-1.5 text-xs disabled:opacity-50">
              {t('加入')}
            </button>
          </div>
        </div>

        {/* 副本列表 */}
        {(dungeonsQ.data || []).map((d) => (
          <div key={d.id} className="game-card flex-shrink-0 p-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <EnemySprite id={d.bossId} size={36} />
                <span className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>{t(d.name)}</span>
              </div>
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Lv.{d.minLevel}+</span>
            </div>
            <div className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>{t(d.description)}</div>
            <div className="mt-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {t('索敌规则')}：{d.targetRule === 'front' ? t('优先攻击前排（1号位）') : d.targetRule === 'back' ? t('优先攻击后排（4号位）') : d.targetRule === 'aoe' ? t('全体攻击') : t('随机目标')}
              {' · '}{t('回合')} {d.roundIntervalMs / 1000}s
            </div>
            <button
              onClick={() => { setError(''); createMut.mutate({ token, dungeonId: d.id }) }}
              disabled={createMut.isPending || !player || player.level < d.minLevel || (!!daily && daily.used >= daily.limit)}
              className="mt-2 flex items-center gap-2 rounded-lg px-4 py-1.5 text-xs font-bold transition-all hover:scale-[1.03] active:scale-[0.97] disabled:opacity-50"
              style={{ background: 'var(--accent)', color: '#fff' }}>
              <Swords size={13} /> {!player || player.level < d.minLevel ? t('等级不足') : daily && daily.used >= daily.limit ? t('今日次数已用完') : t('创建队伍')}
            </button>
          </div>
        ))}

        {error && <div className="text-xs" style={{ color: 'var(--danger)' }}>{error}</div>}
        <div className="py-4 text-center text-[10px]" style={{ color: 'var(--text-muted)' }}>
          {t('创建队伍后把邀请码发给朋友；全程自动战斗，每 3 秒结算一回合。次数用完后仍可以助战身份加入朋友的队伍，助战无奖励、不扣次数。')}
        </div>
      </div>
    )
  }

  const myName = getPlayerName()
  const amLeader = room.leader.toLowerCase() === myName.toLowerCase()

  // ═══ 等待阶段：站位调整 ═══
  if (room.status === 'waiting') {
    return (
      <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-4">
        <div className="flex flex-shrink-0 items-center justify-between">
          <h2 className="flex items-center gap-2 text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
            <Users size={15} style={{ color: 'var(--accent)' }} /> {t('外神虚影')} · {t('准备中')}
          </h2>
          <button onClick={() => leaveMut.mutate({ token })}
            className="flex items-center gap-1 rounded border px-2 py-1 text-[11px]"
            style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}>
            <LogOut size={12} /> {t('离开队伍')}
          </button>
        </div>

        {/* 邀请码 */}
        <div className="game-card flex-shrink-0 p-3 text-center">
          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{t('邀请码（发给朋友加入）')}</div>
          <div className="my-1 font-mono text-2xl font-bold tracking-[0.3em]" style={{ color: 'var(--accent)' }}>
            {room.inviteCode}
          </div>
          <button
            onClick={() => { void navigator.clipboard?.writeText(room.inviteCode) }}
            className="mx-auto flex items-center gap-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>
            <Copy size={10} /> {t('复制')}
          </button>
        </div>

        {/* 站位 */}
        <div className="game-card flex-shrink-0 p-3">
          <div className="mb-2 text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
            {t('队伍站位')}（{t('点击空位移动')}）
          </div>
          <div className="space-y-1.5">
            {[1, 2, 3, 4].map((slot) => {
              const m = room.members.find((x) => x.slot === slot)
              return (
                <button key={slot}
                  onClick={() => { if (!m) { setError(''); slotMut.mutate({ token, slot }) } }}
                  disabled={!!m}
                  className="flex w-full items-center gap-2 rounded border px-3 py-2 text-left text-xs transition-colors"
                  style={{
                    borderColor: m ? 'var(--accent)' : 'var(--border-color)',
                    backgroundColor: m ? 'var(--bg-hover)' : 'transparent',
                    color: m ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}>
                  <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    {slot === 1 ? t('前排') : slot === 4 ? t('后排') : `${slot}`}·{slot}号位
                  </span>
                  {m ? (
                    <>
                      <span className="font-bold">{m.name}</span>
                      <span style={{ color: 'var(--text-muted)' }}>Lv.{m.level}</span>
                      {m.isLeader && <span className="rounded px-1 text-[9px] font-bold" style={{ backgroundColor: 'var(--accent)', color: '#fff' }}>{t('队长')}</span>}
                      {m.helper && <span className="rounded px-1 text-[9px] font-bold" style={{ backgroundColor: 'rgba(201,168,76,0.2)', color: '#C9A84C' }}>{t('助战')}</span>}
                    </>
                  ) : (
                    <span>{t('（空位）')}</span>
                  )}
                </button>
              )
            })}
          </div>
          <div className="mt-2 text-[10px]" style={{ color: 'var(--text-muted)' }}>
            {t('单体敌人优先打 1 号位，刺客型敌人直取 4 号位，请合理安排坦克与输出。')}
          </div>
        </div>

        {amLeader ? (
          <button onClick={() => { setError(''); startMut.mutate({ token }) }}
            disabled={startMut.isPending}
            className="flex flex-shrink-0 items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-bold transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50"
            style={{ background: 'var(--accent)', color: '#fff' }}>
            <Play size={15} /> {t('锁定阵容，开始战斗！')}
          </button>
        ) : (
          <div className="py-2 text-center text-xs" style={{ color: 'var(--text-muted)' }}>{t('等待队长开始战斗……')}</div>
        )}
        {error && <div className="text-xs" style={{ color: 'var(--danger)' }}>{error}</div>}
      </div>
    )
  }

  // ═══ 战斗 / 结算 ═══
  const fighting = room.status === 'fighting'
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4">
      {/* BOSS 血条 */}
      {room.boss && (
        <div className="game-card flex-shrink-0 p-3" style={{ borderColor: fighting ? '#F85149' : 'var(--border-color)' }}>
          <div className="mb-1 flex items-center gap-1.5">
            <EnemySprite id={room.boss.id} size={40} />
            <Skull size={14} style={{ color: '#F85149' }} />
            <span className="text-sm font-bold" style={{ color: '#F85149' }}>{room.boss.name}</span>
            {/* BOSS 增益/异常状态徽标 */}
            {(room.boss.statuses as Array<{ id: string; name: string; turns: number }>).map((s) => (
              <span key={s.id} className="rounded px-1 text-[9px] font-bold"
                style={{
                  backgroundColor: s.id.startsWith('buff_') ? 'rgba(255,201,77,0.15)' : 'rgba(248,81,73,0.15)',
                  color: s.id.startsWith('buff_') ? '#FFC94D' : '#F85149',
                }}>
                {s.name}·{s.turns}
              </span>
            ))}
            <span className="ml-auto font-mono text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              {room.boss.hp.toLocaleString()} / {room.boss.maxHp.toLocaleString()}
            </span>
          </div>
          <div className="h-3 overflow-hidden rounded" style={{ backgroundColor: 'var(--bg-hover)' }}>
            <div className="h-full transition-all duration-500"
              style={{ width: `${Math.max(0, (room.boss.hp / room.boss.maxHp) * 100)}%`, background: 'linear-gradient(90deg,#F85149,#FF7B72)' }} />
          </div>
          <div className="mt-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>
            {t('第 {n} 回合', { n: room.round })}
          </div>
        </div>
      )}

      {/* 队伍血条 */}
      {room.formation.length > 0 && (
        <div className="game-card flex-shrink-0 p-3">
          <div className="space-y-1.5">
            {room.formation.map((f) => (
              <div key={f.slot} className="flex items-center gap-2 text-[11px]">
                <span className="w-8 font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>{f.slot}{t('号位')}</span>
                <span className="w-16 truncate font-bold" style={{ color: f.alive ? 'var(--text-primary)' : 'var(--text-muted)' }}>
                  {f.name}
                </span>
                <div className="h-2 min-w-0 flex-1 overflow-hidden rounded" style={{ backgroundColor: 'var(--bg-hover)' }}>
                  <div className="h-full transition-all duration-500"
                    style={{ width: `${Math.max(0, (f.hp / f.maxHp) * 100)}%`, backgroundColor: f.alive ? '#3FB950' : '#555' }} />
                </div>
                <span className="w-20 text-right font-mono text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                  {f.alive ? `${f.hp.toLocaleString()}/${f.maxHp.toLocaleString()}` : t('阵亡')}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 状态区：全自动战斗，玩家观战 */}
      {fighting && (
        <div className="flex flex-shrink-0 items-center gap-2">
          <span className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--accent)' }}>
            <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full" style={{ backgroundColor: 'var(--accent)' }} />
            {!room.myAlive ? t('你已阵亡，观战中……') : t('自动战斗中，每 3 秒结算一回合……')}
          </span>
          <button onClick={() => { if (!abandonMut.isPending) abandonMut.mutate({ token }) }}
            disabled={abandonMut.isPending}
            className="ml-auto text-[10px] underline disabled:opacity-50" style={{ color: 'var(--text-muted)' }}>
            {abandonMut.isPending ? t('撤退中……') : t('撤退')}
          </button>
        </div>
      )}

      {/* 结算 */}
      {room.status === 'settled' && (
        <div className="game-card flex-shrink-0 p-3" style={{ borderColor: room.victory ? '#3FB950' : '#F85149' }}>
          <div className="text-sm font-bold" style={{ color: room.victory ? '#3FB950' : '#F85149' }}>
            {room.victory ? t('讨伐成功！') : t('讨伐失败……')}
          </div>
          {room.result && (
            <div className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              {t('获得经验')} {room.result.exp}{room.result.gold > 0 ? ` · ${t('金币')} ${room.result.gold}` : ''}
              {room.result.diamonds > 0 ? ` · ${t('钻石')} ×${room.result.diamonds}` : ''}
              {room.result.levelUps > 0 ? ` · ${t('升级')}×${room.result.levelUps}` : ''}
            </div>
          )}
          {room.result?.items?.map((it, i) => (
            <div key={i} className="text-[11px]" style={{ color: 'var(--accent)' }}>{t('获得')} {it.name}×{it.quantity}</div>
          ))}
          <button onClick={() => leaveMut.mutate({ token })}
            className="game-btn-primary mt-2 px-4 py-1.5 text-xs">
            {t('离开队伍')}
          </button>
        </div>
      )}

      {/* 战斗播报 */}
      <div ref={logRef} className="game-card min-h-0 flex-1 overflow-y-auto p-3">
        {logs.map((l) => {
          const isSkill = l.text.includes('施放') || l.text.includes('使用了')
          const isSystem = l.text.includes('═══') || l.text.includes('回合 ──')
          return (
            <div key={l.seq} className="text-[11px] leading-relaxed" style={
              isSystem
                ? { color: 'var(--accent)', fontWeight: 700 }
                : isSkill
                  ? { color: '#FFC94D', fontWeight: 700 }
                  : { color: 'var(--text-secondary)' }
            }>{l.text}</div>
          )
        })}
      </div>
      {error && <div className="flex-shrink-0 text-xs" style={{ color: 'var(--danger)' }}>{error}</div>}
    </div>
  )
}
