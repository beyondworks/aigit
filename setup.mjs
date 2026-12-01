// 에이지트 설치·연결(12-01 배포판, 유건 「다른 사용자들이 플러그인으로 받아서 설치하고 피클이나 뮤즈 어사이드 등 에이전트 연결」)
//   aigit setup               서버를 로그인할 때 자동으로 뜨게 등록하고 지금 띄운다(설정 파일이 없으면 만든다)
//   aigit connect <이름>       muse | aside | pickle — 준비물을 확인하고(로그인 등) 그 다리를 자동 실행에 등록한다
//                             codex | antigravity | gemini | cursor | kimi — 그 도구에 에이지트 MCP를 붙인다
//   aigit disconnect <이름>    그 다리만 자동 실행에서 뺀다(기록·로그인은 남긴다)
//   aigit status              서버·다리·준비물 상태
//   aigit uninstall           서버와 모든 다리를 자동 실행에서 뺀다(대화 기록·설정은 ~/.agenttalk에 남긴다)
// 자동 실행: 맥 launchd(~/Library/LaunchAgents), 윈도우 작업 스케줄러(로그온 시), 리눅스 systemd --user.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { DIR, HOME, settings } from './settings.mjs'

const PORT = Number(process.env.AGENTTALK_PORT || 48610)
const NODE = process.execPath
const say = (...a) => console.log(...a)
const SERVICES = {
  server: { file: 'server.mjs', args: [], label: '대화방 서버' },
  muse: { file: 'muse-bridge.mjs', args: ['run'], label: '뮤즈 다리' },
  aside: { file: 'aside-bridge.mjs', args: ['run'], label: '어사이드 다리' },
  pickle: { file: 'pickle-bridge.mjs', args: ['run'], label: '피클 다리' },
}
const prefix = () => settings().servicePrefix || 'com.aigit.'   // 서비스 이름 앞부분(유건님 맥은 옛 이름 com.lean.agenttalk- 를 설정으로 씀)
const label = (k) => prefix() + (k === 'server' ? 'server' : k + '-bridge')

// ---- 준비물 ----
function which(cmd) {
  const extra = [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin']
  for (const d of [...(process.env.PATH || '').split(path.delimiter), ...extra]) {
    for (const f of process.platform === 'win32' ? [cmd + '.exe', cmd + '.cmd', cmd] : [cmd]) { const p = path.join(d, f); try { fs.accessSync(p, fs.constants.X_OK); return p } catch {} }
  }
  return null
}
const nodeOk = () => { const [a, b] = process.versions.node.split('.').map(Number); return a > 22 || (a === 22 && b >= 18) }   // 피클 연결 코드(.ts)를 그대로 읽으려면 22.18 이상
function asideState() {
  const bin = process.env.ASIDE_BIN || which('aside')
  if (!bin) return { ok: false, why: 'Aside 앱의 명령줄 도구가 없습니다. Aside를 설치한 뒤 Aside 설정에서 CLI를 설치해 주세요(https://aside.com).' }
  const r = spawnSync(bin, ['session', 'list'], { encoding: 'utf8', timeout: 20000 })
  if (r.status !== 0) return { ok: false, bin, why: 'Aside 명령줄 로그인이 필요합니다. 터미널에서 `aside login`을 실행하고 Aside 앱의 설정 > 계정 > 기기에서 코드를 확인해 주세요.' }
  return { ok: true, bin }
}
const pickleLogged = () => fs.existsSync(path.join(HOME, 'pickle-session.json'))

// ---- 자동 실행 등록 ----
const envPath = () => [...new Set([path.dirname(NODE), path.dirname(asideState().bin || '') || '', path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].filter(Boolean))].join(path.delimiter)
const extraEnv = () => Object.fromEntries(['AGENTTALK_HOME', 'AGENTTALK_PORT', 'ASIDE_BIN'].filter((n) => process.env[n]).map((n) => [n, process.env[n]]))   // 기본과 다른 폴더·포트로 깔 때
const plistPath = (k) => path.join(os.homedir(), 'Library/LaunchAgents', label(k) + '.plist')
const unitPath = (k) => path.join(os.homedir(), '.config/systemd/user', label(k) + '.service')
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
function install(k) {
  const s = SERVICES[k], argv = [NODE, path.join(DIR, s.file), ...s.args], log = path.join(HOME, `${k === 'server' ? 'server' : k + '-bridge'}.out`)
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 })
  if (process.platform === 'darwin') {
    const p = plistPath(k); fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
 <key>Label</key><string>${esc(label(k))}</string>
 <key>ProgramArguments</key><array>${argv.map((a) => `<string>${esc(a)}</string>`).join('')}</array>
 <key>WorkingDirectory</key><string>${esc(DIR)}</string>
 <key>EnvironmentVariables</key><dict><key>PATH</key><string>${esc(envPath())}</string>${Object.entries(extraEnv()).map(([n, v]) => `<key>${n}</key><string>${esc(v)}</string>`).join('')}</dict>
 <key>RunAtLoad</key><true/>
 <key>KeepAlive</key><true/>
 <key>ThrottleInterval</key><integer>30</integer>
 <key>StandardOutPath</key><string>${esc(log)}</string>
 <key>StandardErrorPath</key><string>${esc(log)}</string>
</dict></plist>
`)
    const uid = process.getuid()
    spawnSync('launchctl', ['bootout', `gui/${uid}/${label(k)}`], { stdio: 'ignore' })
    const r = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, p], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`${s.label} 자동 실행 등록 실패: ${(r.stderr || '').trim()}`)
  } else if (process.platform === 'win32') {
    const tr = (Object.keys(extraEnv()).length ? `cmd /c "${Object.entries(extraEnv()).map(([n, v]) => `set ${n}=${v}&& `).join('')}` : '') + argv.map((a) => `"${a}"`).join(' ') + (Object.keys(extraEnv()).length ? '"' : '')
    const r = spawnSync('schtasks', ['/Create', '/TN', `AIGIT ${k}`, '/SC', 'ONLOGON', '/RL', 'LIMITED', '/TR', tr, '/F'], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`${s.label} 작업 스케줄러 등록 실패: ${(r.stderr || r.stdout || '').trim()}`)
    spawnSync('schtasks', ['/Run', '/TN', `AIGIT ${k}`], { stdio: 'ignore' })
  } else {
    const p = unitPath(k); fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, `[Unit]\nDescription=AIGIT ${k}\n\n[Service]\nExecStart=${argv.map((a) => `"${a}"`).join(' ')}\nWorkingDirectory=${DIR}\nEnvironment=PATH=${envPath()}\n${Object.entries(extraEnv()).map(([n, v]) => `Environment=${n}=${v}\n`).join('')}Restart=always\nRestartSec=30\n\n[Install]\nWantedBy=default.target\n`)
    spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' })
    const r = spawnSync('systemctl', ['--user', 'enable', '--now', label(k)], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`${s.label} systemd 등록 실패: ${(r.stderr || '').trim()}`)
  }
}
function remove(k) {
  if (process.platform === 'darwin') { spawnSync('launchctl', ['bootout', `gui/${process.getuid()}/${label(k)}`], { stdio: 'ignore' }); fs.rmSync(plistPath(k), { force: true }) }
  else if (process.platform === 'win32') { spawnSync('schtasks', ['/End', '/TN', `AIGIT ${k}`], { stdio: 'ignore' }); spawnSync('schtasks', ['/Delete', '/TN', `AIGIT ${k}`, '/F'], { stdio: 'ignore' }) }
  else { spawnSync('systemctl', ['--user', 'disable', '--now', label(k)], { stdio: 'ignore' }); fs.rmSync(unitPath(k), { force: true }) }
}
function installed(k) {
  if (process.platform === 'darwin') return fs.existsSync(plistPath(k))
  if (process.platform === 'win32') return spawnSync('schtasks', ['/Query', '/TN', `AIGIT ${k}`], { stdio: 'ignore' }).status === 0
  return fs.existsSync(unitPath(k))
}
const running = (k) => { const f = path.join(HOME, `${k}-bridge.pid`); try { process.kill(Number(fs.readFileSync(f, 'utf8')), 0); return true } catch { return false } }
async function hello() { try { const r = await fetch(`http://127.0.0.1:${PORT}/api/hello`, { signal: AbortSignal.timeout(2000) }); const j = await r.json(); return j.app === 'agenttalk' ? j : null } catch { return null } }
async function serverUp() { try { const r = await fetch(`http://127.0.0.1:${PORT}/api/hello`, { signal: AbortSignal.timeout(2000) }); return (await r.json()).app === 'agenttalk' } catch { return false } }
async function waitServer() { for (let i = 0; i < 60; i++) { if (await serverUp()) return true; await new Promise((k) => setTimeout(k, 250)) } return false }

// ---- 다른 도구에 MCP 붙이기(aigit connect codex 등) ----
const MCP = () => path.join(DIR, 'mcp.mjs')
const jsonEdit = (f, fn) => { let j = {}; try { j = JSON.parse(fs.readFileSync(f, 'utf8')) } catch {} fn(j); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(j, null, 2)); fs.renameSync(f + '.tmp', f) }
const TOOLS = {
  codex: { label: 'Codex', bin: 'codex', add: (b) => { spawnSync(b, ['mcp', 'remove', 'aigit'], { stdio: 'ignore' }); return spawnSync(b, ['mcp', 'add', 'aigit', '--env', 'AIGIT_CLIENT=codex', '--', NODE, MCP()], { encoding: 'utf8' }) }, del: (b) => spawnSync(b, ['mcp', 'remove', 'aigit'], { encoding: 'utf8' }) },
  antigravity: { label: 'Antigravity', bin: 'agy', add: (b) => { spawnSync(b, ['mcp', 'remove', 'aigit'], { stdio: 'ignore' }); return spawnSync(b, ['mcp', 'add', '--env', 'AIGIT_CLIENT=antigravity', 'aigit', NODE, MCP()], { encoding: 'utf8' }) }, del: (b) => spawnSync(b, ['mcp', 'remove', 'aigit'], { encoding: 'utf8' }) },
  gemini: { label: 'Gemini CLI', bin: 'gemini', add: (b) => { spawnSync(b, ['mcp', 'remove', '--scope', 'user', 'aigit'], { stdio: 'ignore' }); return spawnSync(b, ['mcp', 'add', '--scope', 'user', '-e', 'AIGIT_CLIENT=gemini', 'aigit', NODE, MCP()], { encoding: 'utf8' }) }, del: (b) => spawnSync(b, ['mcp', 'remove', '--scope', 'user', 'aigit'], { encoding: 'utf8' }) },
  cursor: { label: 'Cursor', file: () => path.join(os.homedir(), '.cursor/mcp.json'), client: 'cursor' },
  kimi: { label: 'Kimi Code', file: () => path.join(os.homedir(), '.kimi-code/mcp.json'), client: 'kimi' },
}
function connectTool(k, on = true) {
  const t = TOOLS[k]
  if (t.file) { jsonEdit(t.file(), (j) => { j.mcpServers ??= {}; if (on) j.mcpServers.aigit = { command: NODE, args: [MCP()], env: { AIGIT_CLIENT: t.client } }; else delete j.mcpServers.aigit }); return say(`${t.label}: ${on ? '에이지트 도구를 붙였습니다' : '에이지트 도구를 뺐습니다'}(${t.file()}). ${on ? '그 앱을 다시 켜면 보입니다.' : ''}`) }
  const b = which(t.bin); if (!b) throw new Error(`${t.label} 명령(${t.bin})을 찾지 못했습니다. 먼저 설치해 주세요.`)
  const r = on ? t.add(b) : t.del(b)
  if (r.status !== 0) throw new Error(`${t.label}: ${(r.stderr || r.stdout || '').trim().slice(0, 300)}`)
  say(`${t.label}: ${on ? '에이지트 도구를 붙였습니다. 새 세션부터 aigit_ 도구가 보입니다.' : '에이지트 도구를 뺐습니다.'}`)
}

// 터미널에서 aigit로 부를 수 있게: PATH에 있는 ~/.local/bin에 링크(이미 다른 aigit가 있으면 건드리지 않음). 윈도우는 aigit.cmd 위치를 알려 준다
function linkCli() {
  if (process.platform === 'win32') return say(`터미널 명령: "${path.join(DIR, 'aigit.cmd')}" (이 폴더를 PATH에 넣으면 aigit로 부를 수 있습니다)`)
  const bin = path.join(os.homedir(), '.local/bin'), f = path.join(bin, 'aigit')
  const onPath = (process.env.PATH || '').split(path.delimiter).includes(bin)
  try { const cur = fs.realpathSync(f); if (cur === fs.realpathSync(path.join(DIR, 'aigit'))) return } catch {}
  if (fs.existsSync(f) || !onPath) return say(`터미널 명령: ${path.join(DIR, 'aigit')}`)
  fs.mkdirSync(bin, { recursive: true }); fs.symlinkSync(path.join(DIR, 'aigit'), f); say(`터미널에서 aigit 명령을 쓸 수 있습니다(${f}).`)
}

// ---- 명령 ----
async function setup() {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 })
  const cf = path.join(HOME, 'config.json')
  if (!fs.existsSync(cf)) { fs.writeFileSync(cf, fs.readFileSync(path.join(DIR, 'config.example.json')), { mode: 0o600 }); say('설정 파일을 만들었습니다:', cf) }
  if (!installed('server')) {
    const h = await hello()
    if (h && h.dir && h.dir !== DIR) say(`다른 자리(${h.dir})에서 띄운 대화방 서버가 이미 돌고 있어 그대로 둡니다.`)
    else {
      if (h?.pid) { try { process.kill(h.pid) } catch {} for (let i = 0; i < 40 && await serverUp(); i++) await new Promise((k) => setTimeout(k, 100)) }   // 필요할 때 띄운 같은 자리 서버는 내리고 자동 실행으로 다시
      install('server'); say('대화방 서버를 자동 실행에 등록했습니다.')
    }
  }
  if (!(await waitServer())) throw new Error(`대화방 서버가 뜨지 않았습니다: ${path.join(HOME, 'server.out')}`)
  linkCli()
  say(`준비됐습니다. 화면: aigit open · 에이전트 연결: aigit connect muse | aside | pickle | codex | cursor …`)
}
async function connect(k) {
  if (TOOLS[k]) { if (!(await serverUp())) await setup(); return connectTool(k) }
  if (!SERVICES[k] || k === 'server') throw new Error(`연결할 수 있는 것: muse, aside, pickle, ${Object.keys(TOOLS).join(', ')}`)
  if (!installed('server') || !(await serverUp())) await setup()   // 연결할 때 서버도 로그인 때 뜨게(12-01 새 사용자 시험)
  if (k === 'muse' || k === 'aside') {
    const a = asideState(); if (!a.ok) throw new Error(a.why)
    if (k === 'muse') say('뮤즈는 Aside 브라우저에 로그인된 muse.ai 화면으로 대화합니다. Aside 브라우저에서 muse.ai에 로그인되어 있어야 합니다.')
  }
  if (k === 'pickle') {
    if (!nodeOk()) throw new Error(`피클 연결에는 Node 22.18 이상이 필요합니다(지금 ${process.versions.node}).`)
    if (!pickleLogged()) { say('피클 계정으로 로그인합니다(휴대폰 번호와 문자 코드). 값은 이 컴퓨터의 ~/.agenttalk에만 저장됩니다.'); const r = spawnSync(NODE, [path.join(DIR, 'pickle-bridge.mjs'), 'login'], { stdio: 'inherit' }); if (r.status !== 0 || !pickleLogged()) throw new Error('피클 로그인을 마치지 못했습니다.') }
  }
  install(k); say(`${SERVICES[k].label}를 연결했습니다. 새 대화 목록에 나타나기까지 몇 초 걸립니다.`)
}
async function status() {
  say(`대화방 서버: ${await serverUp() ? '켜짐' : '꺼짐'}${installed('server') ? ' · 자동 실행 등록됨' : ''} · 프로그램 위치 ${DIR}`)
  const a = asideState()
  for (const k of ['muse', 'aside', 'pickle']) {
    const pre = k === 'pickle' ? (pickleLogged() ? '로그인됨' : '로그인 필요') : (a.ok ? 'Aside 준비됨' : 'Aside 준비 안 됨')
    say(`${SERVICES[k].label}: ${installed(k) ? '연결됨' : '연결 안 됨'} · ${running(k) ? '돌고 있음' : '멈춤'} · ${pre}`)
  }
  say(`Node ${process.versions.node}${nodeOk() ? '' : ' (피클에는 22.18 이상 필요)'} · 설정 ${path.join(HOME, 'config.json')}`)
}
export async function run(a) {
  const [c, k] = a
  try {
    if (c === 'setup') return await setup()
    if (c === 'connect') return await connect(k)
    if (c === 'disconnect' && TOOLS[k]) return connectTool(k, false)
    if (c === 'disconnect') { if (!SERVICES[k] || k === 'server') throw new Error('뺄 수 있는 것: muse, aside, pickle'); remove(k); return say(`${SERVICES[k].label}를 자동 실행에서 뺐습니다.`) }
    if (c === 'status') return await status()
    if (c === 'uninstall') { for (const k of Object.keys(SERVICES)) remove(k); return say(`자동 실행을 모두 뺐습니다. 대화 기록과 설정은 ${HOME}에 남아 있습니다.`) }
  } catch (e) { console.error('에이지트:', e.message); process.exit(1) }
}
