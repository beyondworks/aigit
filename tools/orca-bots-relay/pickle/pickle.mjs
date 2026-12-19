import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import {
  evaluateProvenance as evaluateMail,
  extractGroupRoomText as formatGroupText
} from '../../orca-bots-relay/bot-mail.mjs'

export {
  DISALLOWED_CARRIED, DEFAULT_ORCA_BIN, GROUP_MEMBER_SESSION_PREFIX,
  extractBotMailText, extractReplyTargets,
  isGroupMemberSessionId, parseGroupRoomPrompt, replyOrchestration
} from '../../orca-bots-relay/bot-mail.mjs'

export const DEFAULT_OHEASY_HOME = join(homedir(), '.oheasy')

function normalizeBinding(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const folder = typeof raw.folder === 'string' ? raw.folder.trim() : ''
  const home = typeof raw.home === 'string' ? raw.home.trim() : ''
  if (!id || !folder || !home) return null
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : '피클'
  const oheasyHome = typeof raw.oheasyHome === 'string' && raw.oheasyHome.trim()
    ? raw.oheasyHome.trim()
    : DEFAULT_OHEASY_HOME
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
  const sid = typeof session === 'string' ? session.trim() : ''
  if (!sid || sid === matched.home) return matched
  if (Array.isArray(chats)) {
    return chats.some((ch) => ch && (ch.sessionId === sid || ch.id === sid)) ? matched : null
  }
  return matched
}

export function verifyBinding(bot, folder, session, binding, chats = null) {
  return resolveBinding(bot, folder, session, binding, chats) !== null
}

export function readBindings(baseUrl = import.meta.url) {
  const multiUrl = new URL('./bindings.json', baseUrl)
  if (existsSync(multiUrl)) {
    return normalizeBindings(JSON.parse(readFileSync(multiUrl, 'utf8')))
  }
  const singleUrl = new URL('./binding.json', baseUrl)
  if (existsSync(singleUrl)) {
    return normalizeBindings(JSON.parse(readFileSync(singleUrl, 'utf8')))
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
  const oheasyHome = typeof options.oheasyHome === 'string' && options.oheasyHome.trim()
    ? options.oheasyHome.trim()
    : ''
  const env = {
    HOME: home,
    PATH: '/opt/homebrew/bin:/usr/bin:/bin',
    LANG: 'en_US.UTF-8',
    // pickle-receive-stream-v1
    ...(options.onLateReply ? { OHEASY_RELAY_STREAM: '1' } : {}),
    ...(options.replyScope ? { OHEASY_RELAY_REPLY_SCOPE: options.replyScope } : {}),
    ...(oheasyHome ? { OHEASY_HOME: oheasyHome } : {})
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
