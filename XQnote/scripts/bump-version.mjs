#!/usr/bin/env node
/**
 * 统一升级版本号，保持以下位置一致：
 * - package.json / package-lock.json
 * - src-tauri/tauri.conf.json / Cargo.toml / Cargo.lock（xqnote 包）
 * - src/api.ts 的 PREVIEW_VERSION
 *
 * 用法：npm run bump -- patch | minor | major | 1.2.3
 * 约定：每次功能/修复改动完成时至少升一个 patch；新增功能升 minor；不兼容变更升 major。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const write = (p, s) => writeFileSync(join(root, p), s, 'utf8')

const semver = /^(\d+)\.(\d+)\.(\d+)$/
const arg = (process.argv[2] || '').trim()
const current = JSON.parse(read('package.json')).version
const m = semver.exec(current)
if (!m) {
  console.error(`当前版本号不是 x.y.z 格式: ${current}`)
  process.exit(1)
}
let next
if (arg === 'major') next = `${Number(m[1]) + 1}.0.0`
else if (arg === 'minor') next = `${m[1]}.${Number(m[2]) + 1}.0`
else if (arg === 'patch') next = `${m[1]}.${m[2]}.${Number(m[3]) + 1}`
else if (semver.test(arg) && arg !== current) next = arg
else {
  console.error('用法: npm run bump -- patch | minor | major | 1.2.3')
  process.exit(1)
}

// package.json
write('package.json', read('package.json').replace(/"version":\s*"[^"]+"/, `"version": "${next}"`))

// package-lock.json：只替换顶层与根包的两个 version 字段
{
  const lines = read('package-lock.json').split(/\r?\n/)
  let topDone = false
  let rootIdx = -1
  for (let i = 0; i < lines.length; i++) {
    if (!topDone && /^\s{2}"version":/.test(lines[i])) {
      lines[i] = lines[i].replace(/"version":\s*"[^"]+"/, `"version": "${next}"`)
      topDone = true
    }
    if (rootIdx < 0 && /^\s{4}"":\s*\{/.test(lines[i])) rootIdx = i
    if (rootIdx >= 0 && i > rootIdx && /"version":/.test(lines[i])) {
      lines[i] = lines[i].replace(/"version":\s*"[^"]+"/, `"version": "${next}"`)
      break
    }
  }
  write('package-lock.json', lines.join('\n'))
}

// tauri.conf.json：第一个 version 即应用版本
write(
  'src-tauri/tauri.conf.json',
  read('src-tauri/tauri.conf.json').replace(/"version":\s*"[^"]+"/, `"version": "${next}"`),
)

// Cargo.toml：第一个 version 为 [package] 版本
write('src-tauri/Cargo.toml', read('src-tauri/Cargo.toml').replace(/^version = "[^"]+"/m, `version = "${next}"`))

// Cargo.lock：仅替换 [[package]] name = "xqnote" 下的版本
{
  const lines = read('src-tauri/Cargo.lock').split(/\r?\n/)
  let inXqnote = false
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === 'name = "xqnote"') inXqnote = true
    else if (inXqnote && /^version = /.test(lines[i])) {
      lines[i] = `version = "${next}"`
      break
    }
    if (lines[i].startsWith('[[package]]') && inXqnote) inXqnote = false
  }
  write('src-tauri/Cargo.lock', lines.join('\n'))
}

// 浏览器预览模式版本号
write('src/api.ts', read('src/api.ts').replace(/const PREVIEW_VERSION = '[^']+'/, `const PREVIEW_VERSION = '${next}'`))

console.log(`版本号已更新: ${current} -> ${next}`)
