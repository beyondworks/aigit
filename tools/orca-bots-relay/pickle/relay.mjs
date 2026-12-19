// App-specific entry point appended by build-pickle.mjs.

async function decideProvenance(c, folder, acpSessionId) {
  let cred;
  try {
    cred = loadCredential(c);
  } catch (e) {
    return { decision: "BLOCK", reason: `credential-unreadable:${String(e?.message ?? e).slice(0, 40)}` };
  }
  const conn = connectionFromStored(cred);
  const call = (method, params) => rpcCall(conn, method, params);
  const botsRes = await call("bots.list", {});
  const bot = botsRes.bots.find((b) => b.folder === folder);
  const { resolveBinding, readBindings, evaluateProvenance } = await import("./pickle.mjs");
  const envSessionId = process.env.ORCA_AGENT_SESSION_ID?.trim();
  const binding = resolveBinding(bot, folder, envSessionId, readBindings());
  const app = binding ? "pickle" : undefined;
  if (!bot?.chatSessionId || !app) return { decision: "BLOCK", reason: "bot-not-mapped", botFolder: folder };
  let targetSessionId = bot.chatSessionId;
  let isGroupSession = false;
  if (envSessionId && envSessionId !== bot.chatSessionId) {
    try {
      const chatsRes = await call("bots.chats", { botId: bot.id });
      const chats = Array.isArray(chatsRes?.chats) ? chatsRes.chats : [];
      if (resolveBinding(bot, folder, envSessionId, [binding], chats)) {
        targetSessionId = envSessionId;
        isGroupSession = envSessionId.startsWith("bot-group-member-");
      } else {
        return { decision: "BLOCK", reason: "session-not-in-bot", app, botFolder: binding.folder, botName: binding.name };
      }
    } catch {
      return { decision: "BLOCK", reason: "bot-chats-check-failed", app, botFolder: binding.folder, botName: binding.name };
    }
  }
  const prefix = `p:${acpSessionId}:prompt%3A`;
  let turn = null;
  let page = null;
  for (let i = 0; i < 40 && !turn; i++) {
    page = (await call("agentSession.history", { sessionId: targetSessionId, direction: "tail", limit: 60 })).page;
    const t = page.latestTurn?.turn;
    if (t && typeof t.turnId === "string" && t.turnId.startsWith(prefix) && t.state !== "completed") {
      turn = t;
    } else {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  if (!turn) return { decision: "BLOCK", reason: "no-running-turn", app, botFolder: binding.folder, botName: binding.name };
  const clientMessageId = decodeURIComponent(turn.turnId.slice(prefix.length));
  const item = page.items.find((it) => it.itemId === turn.userItemId)?.body;
  const sub = page.submissions.find((s) => s.clientMessageId === clientMessageId);
  const queuedMessageId = typeof sub?.queuedMessageId === "string" ? sub.queuedMessageId : void 0;
  const base = {
    app,
    botFolder: binding.folder,
    botName: binding.name,
    oheasyHome: binding.oheasyHome,
    relayReplySession: targetSessionId,
    clientMessageId,
    ...queuedMessageId ? { queuedMessageId } : {}
  };
  return evaluateProvenance({
    item,
    sub,
    bots: Array.isArray(botsRes?.bots) ? botsRes.bots : [],
    config: c,
    cred,
    base,
    targetSessionId,
    isGroupSession
  });
}

async function runStatus() {
  const config = cfg()
  const credential = loadCredential(config)
  const conn = connectionFromStored(credential)
  const status = await rpcCall(conn, 'status.get')
  const { bots } = await rpcCall(conn, 'bots.list', {})
  const { readBindings, resolveBinding } = await import('./pickle.mjs')
  const bindings = readBindings()
  const mapped = bots.filter(bot => resolveBinding(bot, bot.folder, bot.chatSessionId, bindings))
    .map(({ id, name, folder, chatSessionId }) => ({ id, name, folder, home: chatSessionId }))
  process.stdout.write(JSON.stringify({
    ok: true, mode: config.mode ?? 'provenance', scope: status?.deviceScope ?? credential.scope, mapped
  }) + '\n')
}

const MODES = {
  currentModeId: 'auto',
  availableModes: [
    { id: 'approve', name: 'Approve' },
    { id: 'smart_approve', name: 'Smart approve' },
    { id: 'auto', name: 'Auto' }
  ]
}
const MODELS = { currentModelId: 'app', availableModels: [{ modelId: 'app', name: '앱 직접 연결 (모델 없음)' }] }

function makeConfigOption(id, value = 'auto') {
  if (typeof value === 'boolean') return { id, name: id, type: 'boolean', currentValue: value }
  const options = MODES.availableModes.map(mode => ({ value: mode.id, name: mode.name }))
  const currentValue = String(value)
  if (!options.some(option => option.value === currentValue)) options.push({ value: currentValue, name: currentValue })
  return { id, name: 'Mode', category: 'mode', type: 'select', currentValue, options }
}

function startAcp() {
  const sessions = new Map()
  let seq = 0
  let chain = Promise.resolve()
  const write = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  const reply = (id, result) => write({ id, result })
  const fail = (id, code, message) => write({ id, error: { code, message } })
  const say = (sessionId, text) => write({
    method: 'session/update',
    params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } }
  })

  async function handlePrompt(id, { sessionId } = {}) {
    if (!sessions.has(sessionId)) return fail(id, -32602, 'Unknown ACP session')
    const folder = basename2(sessions.get(sessionId))
    const end = () => reply(id, { stopReason: 'end_turn' })
    const reject = reason => {
      say(sessionId, `(앱으로 보내지 않았습니다: ${reason}. 오너가 직접 입력했거나 로컬 Orca 봇이 전달한 글만 보냅니다.)`)
      return end()
    }
    let c
    try {
      c = cfg()
    } catch {
      return reject('설정 파일 없음')
    }
    const mode = c.mode ?? 'provenance'
    if (mode !== 'provenance') return reject('provenance-required')
    let v
    try {
      v = await decideProvenance(c, folder, sessionId)
    } catch {
      v = { decision: 'BLOCK', reason: 'check-error' }
    }
    const botFolder = v.botFolder || folder
    const details = {
      mode, app: v.app, botFolder, botName: v.botName, clientMessageId: v.clientMessageId,
      by: v.by, decision: v.decision, reason: v.reason, textLength: v.text?.length
    }
    log('verdict', details)
    if (v.decision !== 'FORWARD' || !v.text || !v.clientMessageId) return reject(v.reason)

    const { claim, claimDirForBot, receive, replyOrchestration } = await import('./pickle.mjs')
    if (c.dryRun) {
      say(sessionId, `[DRY-RUN] ${v.botName}에게 보낼 글(${v.text.length}자): ${v.text}`)
      return end()
    }
    const claimsDir = claimDirForBot(join2(DIR, 'pickle-claims'), botFolder)
    if (alreadySent(v.clientMessageId, v.queuedMessageId) ||
        !claim(claimsDir, v.clientMessageId, v.queuedMessageId)) {
      log('duplicate', details)
      return reject('이미 처리한 글')
    }
    markSent({
      mode, app: v.app, botFolder, clientMessageId: v.clientMessageId,
      queuedMessageId: v.queuedMessageId, at: new Date().toISOString()
    })

    let lateDisplayed = false
    const answer = await receive(v.text, {
      oheasyHome: v.oheasyHome,
      replyScope: JSON.stringify([v.relayReplySession, [...(v.senderBots || [])].sort()]),
      onLateReply: text => {
        lateDisplayed = true
        say(sessionId, `[앞 질문에 대한 늦은 답]\n${text}\n\n`)
      }
    })
    log('pickle-receipt', { botFolder, clientMessageId: v.clientMessageId, state: answer.state, sent: answer.sent })

    // pickle-previous-turn-v1
    const lateReply = typeof answer.late_reply === 'string' && answer.late_reply
      ? `[앞 질문에 대한 늦은 답]\n${answer.late_reply}` : ''
    if (lateReply && !lateDisplayed) say(sessionId, lateReply + '\n\n')
    if (answer.state === 'replied' && answer.sent === true && typeof answer.text === 'string') {
      // karakeep-relay-v3
      let finalAnswer = answer.text
      try {
        const { processRelayReply, resolvePickleAgentSlug } = await import(
          join2(homedir(), '.local', 'lib', 'solid-agent-system', 'karakeep-relay', 'karakeep_relay.mjs')
        )
        const agent = resolvePickleAgentSlug({ botName: v.botName, botFolder, oheasyHome: v.oheasyHome })
        const saved = await processRelayReply(answer.text, {
          agent, provenance: { by: v.by, reason: v.reason, isGroupSession: Boolean(v.isGroupSession) }, log
        })
        finalAnswer = saved.text
      } catch {
        log('karakeep-ingest-error', { botFolder })
      }
      say(sessionId, finalAnswer)
      if (v.replyTargets?.length) {
        const replies = replyOrchestration(v.replyTargets, [lateReply, finalAnswer].filter(Boolean).join('\n\n'))
        log('bot-reply', { botFolder, clientMessageId: v.clientMessageId, replies })
      }
      return end()
    }

    let status = '새 질문이 전송됐는지 확인하지 못했습니다.'
    if (answer.state === 'previous-turn-working') status = '피클이 앞 질문에 아직 답하는 중입니다. 새 질문은 보내지 않았습니다.'
    else if (answer.state === 'login-required') status = '피클 로그인이 필요합니다.'
    else if (answer.sent === true) status = '새 질문은 보냈지만 답을 확인하지 못했습니다.'
    else if (answer.sent === false) status = '새 질문을 보내지 못했습니다.'
    say(sessionId, status)
    if (v.replyTargets?.length && (lateReply || answer.state === 'previous-turn-working')) {
      replyOrchestration(v.replyTargets, [lateReply, status].filter(Boolean).join('\n\n'))
    }
    return end()
  }

  function handle({ id, method, params }) {
    switch (method) {
      case 'initialize':
        return reply(id, {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: false }
          },
          agentInfo: { name: 'orca-bots-relay', version: VERSION },
          authMethods: []
        })
      case 'session/new': {
        const sid = `relay-${process.pid}-${++seq}-${randomBytes2(6).toString('hex')}`
        const cwd = String(params?.cwd ?? '')
        sessions.set(sid, cwd)
        log('session', { sid, folder: basename2(cwd) })
        return reply(id, { sessionId: sid, modes: MODES, models: MODELS, configOptions: [makeConfigOption('mode')] })
      }
      case 'session/set_mode':
      case 'session/set_model':
        return reply(id, {})
      case 'session/set_config_option':
        return reply(id, { configOptions: [makeConfigOption(String(params?.configId ?? 'mode'), params?.value)] })
      case 'session/cancel':
        return
      case 'session/prompt':
        chain = chain.then(() => handlePrompt(id, params)).catch(() => fail(id, -32000, '중계 오류로 완료하지 못했습니다.'))
        return
      default:
        if (id !== undefined) fail(id, -32601, `Method not found: ${method}`)
    }
  }

  let buffer = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', chunk => {
    buffer += chunk
    let newline
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (!line) continue
      try { handle(JSON.parse(line)) } catch { log('bad-frame') }
    }
  })
  process.stdin.on('end', () => { void chain })
}

const argv = process.argv.slice(2)
if (argv.includes('--version') || argv.includes('-V') || argv[0] === 'version') {
  process.stdout.write(VERSION + '\n')
} else if (argv[0] === 'enroll') {
  await runEnroll(argv.slice(1))
} else if (argv[0] === 'status') {
  await runStatus()
} else if (argv[0] === 'acp') {
  startAcp()
} else {
  process.stderr.write('orca-bots-relay: use `acp`, `enroll`, `status`, or `--version`\n')
  process.exitCode = 2
}
