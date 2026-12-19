import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { accessSync, closeSync, constants, mkdirSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import {
  evaluateProvenance as evaluateMail,
  extractGroupRoomText as formatGroupText
} from '../../orca-bots-relay/bot-mail.mjs'

export {
  DISALLOWED_CARRIED, DEFAULT_ORCA_BIN, GROUP_MEMBER_SESSION_PREFIX,
  extractBotMailText, extractReplyTargets,
  isGroupMemberSessionId, parseGroupRoomPrompt, replyOrchestration
} from '../../orca-bots-relay/bot-mail.mjs'

const ACCOUNT_BY_NAME = new Map([
  ['피클', '.oheasy'], ['피클1', '.oheasy'], ['피클2', '.oheasy-3'], ['피클3', '.oheasy-2']
])
const ACCOUNT_BY_FOLDER = new Map([
  ['bot-13', '.oheasy'], ['2-2', '.oheasy-3'], ['2', '.oheasy-2']
])

function readableHome(value) {
  if (typeof value !== 'string' || !isAbsolute(value.trim())) return null
  try {
    const path = realpathSync(value.trim())
    accessSync(path, constants.R_OK | constants.X_OK)
    return statSync(path).isDirectory() ? path : null
  } catch {
    return null
  }
}

function normalizeBinding(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const folder = typeof raw.folder === 'string' ? raw.folder.trim() : ''
  const home = typeof raw.home === 'string' ? raw.home.trim() : ''
  if (!id || !folder || !home) return null
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : '피클'
  const oheasyHome = typeof raw.oheasyHome === 'string' ? raw.oheasyHome.trim() : ''
  return { id, name, folder, home, oheasyHome }
}

export function normalizeBindings(input) {
  if (!input) return []
  if (Array.isArray(input)) {
    return input.map(normalizeBinding).filter(Boolean)
  }
  if (typeof input === 'object') {
    const single = normalizeBinding(input)
    if (single) return [single]
    return Object.values(input).map(normalizeBinding).filter(Boolean)
  }
  return []
}

export function resolveBinding(bot, folder, session, bindings, chats = null) {
  if (!bot || typeof bot !== 'object') return null
  if (bot.agent !== 'goose') return null
  const list = normalizeBindings(bindings)
  const matched = list.find((b) =>
    bot.id === b.id &&
    folder === b.folder &&
    bot.name === b.name &&
    bot.chatSessionId === b.home
  )
  if (!matched) return null
  const oheasyHome = readableHome(matched.oheasyHome)
  if (!oheasyHome) return null
  const home = readableHome(homedir())
  if (!home) return null
  const expectedAccounts = [ACCOUNT_BY_NAME.get(matched.name), ACCOUNT_BY_FOLDER.get(matched.folder)]
  if (expectedAccounts.some(account => account && oheasyHome !== join(home, account))) return null

  const binding = { ...matched, oheasyHome }
  const sid = typeof session === 'string' ? session.trim() : ''
  if (!sid || sid === matched.home) return binding
  if (Array.isArray(chats)) {
    return chats.some((ch) => ch && (ch.sessionId === sid || ch.id === sid)) ? binding : null
  }
  return binding
}

export function verifyBinding(bot, folder, session, binding, chats = null) {
  return resolveBinding(bot, folder, session, binding, chats) !== null
}

export function readBindings(baseUrl = import.meta.url) {
  for (const name of ['./bindings.json', './binding.json']) {
    try {
      return normalizeBindings(JSON.parse(readFileSync(new URL(name, baseUrl), 'utf8')))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  return []
}

export function evaluateProvenance(input) {
  return evaluateMail({ ...input, includeOwnerHistory: false })
}

export function extractGroupRoomText(parsed) {
  return formatGroupText(parsed, { includeOwnerHistory: false })
}

export function claimDirForBot(dir, folder) {
  if (typeof folder !== 'string' || !folder || basename(folder) !== folder || folder === '.' || folder === '..') {
    throw new Error('invalid bot folder')
  }
  const path = join(dir, folder)
  mkdirSync(path, { recursive: true, mode: 0o700 })
  return path
}

export function claim(dir, clientMessageId, queuedMessageId) {
  // Prefer the queue ID, which persists if Orca retries with a new client ID.
  const key = createHash('sha256').update(queuedMessageId ?? clientMessageId).digest('hex')
  try {
    closeSync(openSync(join(dir, key), 'wx', 0o600))
    return true
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
}

export function receive(text, options = {}) {
  const home = homedir()
  const oheasyBin = options.oheasyBin || join(home, '.local', 'bin', 'oheasy')
  const spawnImpl = options.spawnImpl || spawn
  const oheasyHome = readableHome(options.oheasyHome)
  if (!oheasyHome || oheasyHome !== options.oheasyHome) {
    return Promise.resolve({ state: 'invalid-account-home', sent: false })
  }
  const env = {
    HOME: home,
    PATH: '/opt/homebrew/bin:/usr/bin:/bin',
    LANG: 'en_US.UTF-8',
    // pickle-receive-stream-v1
    ...(options.onLateReply ? { OHEASY_RELAY_STREAM: '1' } : {}),
    ...(options.replyScope ? { OHEASY_RELAY_REPLY_SCOPE: options.replyScope } : {}),
    OHEASY_HOME: oheasyHome
  }
  return new Promise((resolve) => {
    const child = spawnImpl(oheasyBin, ['ask'], {
      env,
      stdio: ['pipe', 'pipe', 'ignore']
    })
    let output = ''
    child.stdin.on('error', () => {})
    child.on('error', () => resolve({ state: 'transport-error', sent: null }))
    child.stdout.setEncoding('utf8')
    let finalOutput = ''
    child.stdout.on('data', chunk => {
      output += chunk
      if (!options.onLateReply) return
      let newline
      while ((newline = output.indexOf('\n')) >= 0) {
        const line = output.slice(0, newline)
        output = output.slice(newline + 1)
        let message
        try { message = JSON.parse(line) } catch { finalOutput += line + '\n'; continue }
        if (message?.event === 'late_reply' && typeof message.text === 'string') {
          options.onLateReply(message.text)
        } else {
          finalOutput += line + '\n'
        }
      }
    })
    child.on('close', () => {
      try {
        const result = JSON.parse(finalOutput + output)
        if (typeof result?.state === 'string') return resolve(result)
      } catch {
        // The child may have exited after sending, so the send state is unknown.
      }
      resolve({ state: 'transport-error', sent: null })
    })
    child.stdin.end(text)
  })
}
