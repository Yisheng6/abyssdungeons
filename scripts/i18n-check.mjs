#!/usr/bin/env node
// i18n 漏翻译检查：扫描 src 下所有 t('...') 调用，对比 i18n.ts 英文词典，输出未翻译词条
// 用法：npm run i18n:check
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

const SRC = new URL('../src', import.meta.url).pathname

function* walk(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) yield* walk(p)
    else if (/\.(tsx?|jsx?)$/.test(f)) yield p
  }
}

// 提取 t('...') / t("...") 的 key（支持转义）
const CALL_RE = /\bt\(\s*(['"])((?:\\.|(?!\1).)*)\1/g
const unescape = (s) => s.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\\/g, '\\')

const used = new Map() // key -> Set<file>
for (const file of walk(SRC)) {
  if (file.endsWith('i18n.ts')) continue
  const text = readFileSync(file, 'utf8')
  for (const m of text.matchAll(CALL_RE)) {
    const key = unescape(m[2])
    if (!used.has(key)) used.set(key, new Set())
    used.get(key).add(file.replace(SRC, 'src'))
  }
}

// 从 i18n.ts 提取 EN 词典的 key
const i18nSrc = readFileSync(join(SRC, 'lib/i18n.ts'), 'utf8')
const dictBlock = i18nSrc.match(/const EN: Record<string, string> = \{([\s\S]*?)\n\}/)?.[1] || ''
const DICT_RE = /(['"])((?:\\.|(?!\1).)*)\1\s*:/g
const dict = new Set()
for (const m of dictBlock.matchAll(DICT_RE)) dict.add(unescape(m[2]))

// 纯英文/占位符的 key 不需要翻译（如 'EN'）
const needsTranslation = (k) => /[一-鿿]/.test(k)

const missing = [...used.keys()].filter((k) => needsTranslation(k) && !dict.has(k))
const total = [...used.keys()].filter(needsTranslation).length

console.log(`扫描到 ${total} 条中文词条，词典已有 ${dict.size} 条`)
if (missing.length === 0) {
  console.log('✓ 没有漏翻译的词条')
} else {
  console.log(`\n✗ ${missing.length} 条未翻译：`)
  for (const k of missing.sort()) {
    const files = [...used.get(k)].slice(0, 2).join(', ')
    console.log(`  ${JSON.stringify(k.length > 60 ? k.slice(0, 60) + '…' : k)}  ← ${files}`)
  }
  process.exitCode = 1
}
