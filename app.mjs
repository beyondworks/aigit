// 프로그램 자리 맞추기(12-01 배포판): 플러그인은 Claude가 정한 캐시 폴더에 깔리고 업데이트 때마다 그 자리가 바뀐다.
// 서버·다리·자동 실행은 고정 자리(~/.agenttalk/app, 설정 "app"으로 바꿀 수 있음)에서 돌게 하고, 플러그인이 새 판이면 그 자리로 복사한다.
import fs from 'node:fs'
import path from 'node:path'
import { DIR, HOME, settings } from './settings.mjs'

const SKIP = new Set(['.git', 'test', 'node_modules', '.uploads', '.DS_Store'])
export const version = (d) => { try { return JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')).version } catch { return null } }
export function appDir() { return settings().app || path.join(HOME, 'app') }
// 이 파일이 있는 폴더가 고정 자리가 아니면(플러그인 캐시 등) 고정 자리를 이 판으로 맞추고 그 자리를 돌려준다
export function ensureApp() {
  const target = appDir()
  const same = (() => { try { return fs.realpathSync(target) === fs.realpathSync(DIR) } catch { return false } })()
  if (same) return { dir: DIR, changed: false }
  if (version(target) === version(DIR) && fs.existsSync(path.join(target, 'server.mjs'))) return { dir: target, changed: false }
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
  const tmp = target + '.new-' + process.pid
  fs.cpSync(DIR, tmp, { recursive: true, filter: (src) => !SKIP.has(path.basename(src)) })
  const old = target + '.old-' + process.pid
  if (fs.existsSync(target)) fs.renameSync(target, old)
  fs.renameSync(tmp, target)
  fs.rmSync(old, { recursive: true, force: true })
  return { dir: target, changed: true }
}
