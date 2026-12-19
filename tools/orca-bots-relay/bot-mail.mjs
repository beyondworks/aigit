import { spawnSync } from 'node:child_process'

export const DEFAULT_ORCA_BIN = '/Applications/Orca.app/Contents/Resources/bin/orca'

export const DISALLOWED_CARRIED = [
  'origin',
  'asker',
  'memorySource',
  'automationRun',
  'triggeredBy',
  'connectorDelivery',
  'connectorConversation',
  'carriedAskers',
  'carriedCards',
  'itemOwner'
]

export const GROUP_MEMBER_SESSION_PREFIX = 'bot-group-member-'

export function isGroupMemberSessionId(sessionId) {
  return typeof sessionId === 'string' && sessionId.startsWith(GROUP_MEMBER_SESSION_PREFIX)
}

function formatGroupHistoryAuthor(author) {
  if (!author || typeof author !== 'object') return '참여자'
  if (author.kind === 'owner') return '사용자'
  if (typeof author.name === 'string' && author.name.trim()) return author.name.trim()
  return '참여자'
}

export function parseGroupRoomPrompt(rawText) {
  if (typeof rawText !== 'string' || !rawText) return null
  const headerRe = /^You are responding in the shared group ("(?:\\.|[^"\\])*") as ("(?:\\.|[^"\\])*")\. Your Home transcript is separate\.[\s\S]*?\n\n<quoted_room_history>\n([^\n]*)\n<\/quoted_room_history>\n\n([\s\S]*)$/u
  const match = headerRe.exec(rawText)
  if (!match) return null

  let roomName
  let botName
  let historyRaw
  try {
    roomName = JSON.parse(match[1])
    botName = JSON.parse(match[2])
    historyRaw = JSON.parse(match[3])
  } catch {
    return null
  }
  if (typeof roomName !== 'string' || typeof botName !== 'string' || !Array.isArray(historyRaw)) {
    return null
  }

  let tail = match[4]
  let mentionedBy = null
  const mentionSuffix = ` mentioned you with @${botName} in its reply, asking you to take a turn.\n\n`
  const firstBreak = tail.indexOf('\n\n')
  if (firstBreak > 0) {
    const lead = tail.slice(0, firstBreak + 2)
    if (lead.endsWith(mentionSuffix)) {
      const candidate = lead.slice(0, -mentionSuffix.length).trim()
      if (candidate && !candidate.includes('\n')) {
        mentionedBy = candidate
        tail = tail.slice(firstBreak + 2)
      }
    }
  }

  const origMatch = /^Original human instruction \(room message ([^\n)]+)\):\n([\s\S]*)$/u.exec(tail)
  if (!origMatch) return null

  const roomMessageId = origMatch[1].trim()
  const originalText = origMatch[2].trim()
  const history = []
  for (const entry of historyRaw) {
    if (!entry || typeof entry !== 'object') continue
    const text = typeof entry.text === 'string' ? entry.text.trim() : ''
    if (!text) continue
    history.push({
      author: entry.author,
      label: formatGroupHistoryAuthor(entry.author),
      text
    })
  }

  return {
    roomName,
    botName,
    roomMessageId,
    mentionedBy,
    originalText,
    history
  }
}

export function extractGroupRoomText(parsed, { includeOwnerHistory = true } = {}) {
  if (!parsed || typeof parsed !== 'object') return ''
  const { roomName, botName, mentionedBy, originalText, history } = parsed
  const entries = Array.isArray(history) ? history : []
  if (!mentionedBy) {
    if (!includeOwnerHistory || !entries.length) return (originalText || '').trim()
    const historyLines = entries.map((e) => `- ${e.label}: ${e.text}`)
    return `[그룹방: ${roomName} 최근 대화]\n${historyLines.join('\n')}\n\n${originalText}`.trim()
  }
  const parts = []
  if (entries.length) {
    const historyLines = entries.map((e) => `- ${e.label}: ${e.text}`)
    parts.push(`[그룹방: ${roomName} 최근 대화]\n${historyLines.join('\n')}`)
  }
  parts.push(`${mentionedBy}님이 @${botName}를 호출했습니다.`)
  const origAlreadyInHistory = entries.some((e) => e.author?.kind === 'owner' && e.text === originalText)
  if (originalText && !origAlreadyInHistory) {
    parts.push(`[원래 요청]\n${originalText}`)
  }
  return parts.join('\n\n').trim()
}

// The journal supplies offsets into the original UTF-16 text. Rendered mail
// headers and reply hints are display strings and carry no authority.
function spanText(text, span) {
  if (!Array.isArray(span) || span.length !== 2) return ''
  const [start, end] = span
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > text.length || start >= end) return ''
  return text.slice(start, end).trim()
}

function botRequests(text, from, bots, targetSessionId, verifiedGroupSession) {
  const mail = from?.orchestration
  const senders = from?.senders
  if (from?.kind !== 'agent' || !targetSessionId || !mail || mail.dispatchId != null ||
      !Array.isArray(senders) || !Array.isArray(mail.messages) || !mail.messages.length) return []

  const requests = []
  for (const message of mail.messages) {
    if (!/^msg_[\w-]+$/.test(message?.messageId ?? '') || message.dispatchId != null) return []
    const roomMailbox = verifiedGroupSession && typeof message.runId === 'string' &&
      message.runId.length > 0 && mail.mailbox === `run:${message.runId}`
    if (mail.mailbox !== `orca_session_id:${targetSessionId}` && !roomMailbox) return []
    const sender = senders.find(entry => entry?.party?.address === message.from)
    const party = sender?.party
    if (sender?.bot !== true || party?.terminalHandle != null || party?.environmentId != null ||
        party?.remote === true || !party?.orcaSessionId ||
        party.address !== `orca_session_id:${party.orcaSessionId}` ||
        !bots.some(bot => bot?.name === sender.name && bot.folder)) return []
    const body = spanText(text, message.content?.body)
    const subject = spanText(text, message.content?.subject)
    let request
    try {
      request = JSON.parse(spanText(text, message.content?.payload))?.botRequest
    } catch {
      return []
    }
    if (!body || request?.from !== sender.name || !/^(question|handoff)(?::|$)/.test(request?.kind ?? '')) return []
    requests.push({ body, subject, sender: sender.name, messageId: message.messageId })
  }
  return requests
}

export function extractBotMailText(requests) {
  return requests.map(({ subject, body }) => [subject, body].filter(Boolean).join('\n')).join('\n\n')
}

export function extractReplyTargets(requests) {
  return [...new Set(requests.map(({ messageId }) => messageId))]
}

function deviceAllowed(tb, config, cred) {
  const allowIds = config?.ownerDeviceIds ?? []
  const excluded = new Set([config?.relayDeviceId, cred?.pairedDeviceId].filter(Boolean))
  return tb?.by === 'device' && tb.own !== false && typeof tb.deviceId === 'string' &&
    !excluded.has(tb.deviceId) && Array.isArray(allowIds) && allowIds.includes(tb.deviceId)
}

export function evaluateProvenance({
  item, sub, bots = [], config, cred, base = {}, targetSessionId, isGroupSession, includeOwnerHistory
}) {
  const block = (reason) => ({ ...base, decision: 'BLOCK', reason })
  const forward = (text, by, reason, fields = {}) => ({
    ...base, text, by, reason, decision: 'FORWARD', ...fields
  })
  if (!sub || item?.kind !== 'message' || item.role !== 'user') return block('no-user-item')
  if (DISALLOWED_CARRIED.some(key => item[key] != null || (key !== 'origin' && sub[key] != null))) {
    return block('carried-source')
  }
  if (!Array.isArray(item.blocks) || !item.blocks.length ||
      item.blocks.some(b => b?.type !== 'text' || typeof b.text !== 'string')) return block('non-text')
  const rawText = item.blocks.map(b => b.text).join('\n')
  if (!rawText.trim()) return block('empty-text')

  const queued = typeof sub.queuedMessageId === 'string'
  const verifiedGroupSession = isGroupSession === true && isGroupMemberSessionId(targetSessionId)
  if (item.from != null) {
    const agentSend = sub.origin === 'host' &&
      (sub.source?.kind === 'agent' || (queued && sub.source === undefined))
    if (!agentSend || (isGroupMemberSessionId(targetSessionId) && !verifiedGroupSession)) {
      return block('not-a-local-bot-send')
    }
    const requests = botRequests(rawText, item.from, Array.isArray(bots) ? bots : [], targetSessionId, verifiedGroupSession)
    if (!requests.length) return block('not-a-local-bot-send')
    return forward(extractBotMailText(requests), queued ? 'bot-queued' : 'bot', 'local-orca-bot', {
      senderBots: [...new Set(requests.map(({ sender }) => sender))],
      replyTargets: extractReplyTargets(requests),
      isGroupSession: verifiedGroupSession
    })
  }

  const tb = item.typedBy
  const typedByDeviceId = typeof tb?.deviceId === 'string' ? { typedByDeviceId: tb.deviceId } : {}
  const typeBlock = () => ({
    ...block(`typedBy:${tb?.by ?? 'unknown'}${tb?.deviceId ? ':not-allowed-device' : ''}`),
    ...typedByDeviceId
  })
  if (verifiedGroupSession) {
    const groupSend = sub.origin === 'host' &&
      (sub.source?.kind === 'user' || (queued && sub.source === undefined))
    if (!groupSend) return block('not-a-group-send')
    if (tb !== undefined && tb?.by !== 'host' && !deviceAllowed(tb, config, cred)) return typeBlock()
    const parsed = parseGroupRoomPrompt(rawText)
    if (!parsed || (base.botName && parsed.botName !== base.botName)) return block('invalid-group-envelope')
    if (parsed.mentionedBy && !bots.some(bot => bot?.name === parsed.mentionedBy)) {
      return block('group-mention-not-local-bot')
    }
    const text = extractGroupRoomText(parsed, { includeOwnerHistory })
    if (!text.trim()) return block('empty-text')
    if (parsed.mentionedBy) {
      return forward(text, queued ? 'group-bot-queued' : 'group-bot', 'group-bot-mention', {
        senderBots: [parsed.mentionedBy], isGroupSession: true
      })
    }
    return forward(text, queued ? 'group-host-queued' : 'group-host', 'group-owner', { isGroupSession: true })
  }

  const direct = !queued && sub.queuedMessageId === undefined && sub.origin === 'client' && sub.source?.kind === 'user'
  const userQueue = queued && (sub.origin === 'host' || sub.origin === 'client') &&
    (sub.source === undefined || sub.source?.kind === 'user')
  if ((!direct && !userQueue) || isGroupMemberSessionId(targetSessionId)) return block('not-a-person-send')
  if (!tb) return block('no-typedBy')
  if (tb.by === 'host') return forward(rawText, queued ? 'host-queued' : 'host', 'person-host')
  if (deviceAllowed(tb, config, cred)) {
    return forward(rawText, queued ? 'device-queued' : 'device', 'person-owner-device', typedByDeviceId)
  }
  return typeBlock()
}

export function replyOrchestration(targets, text, { orcaBin = DEFAULT_ORCA_BIN, spawnImpl = spawnSync } = {}) {
  return [...new Set(targets)].filter(id => typeof id === 'string' && /^msg_[\w-]+$/.test(id)).map(id => {
    const result = spawnImpl(orcaBin, ['orchestration', 'reply', '--id', id, '--body-file', '-'], {
      input: text, encoding: 'utf8', stdio: ['pipe', 'ignore', 'ignore'], timeout: 15000
    })
    return { messageId: id, ok: result.status === 0 }
  })
}
