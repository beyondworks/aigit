import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { evaluateProvenance, replyOrchestration } from './bot-mail.mjs'
import {
  claim, claimDirForBot, evaluateProvenance as evaluatePickle, receive, resolveBinding
} from './pickle/pickle.mjs'

const targetSessionId = 'local-home'
const sender = {
  name: 'Local bot', bot: true,
  party: { terminalHandle: null, orcaSessionId: 'local-session', address: 'orca_session_id:local-session' }
}
const bots = [{ name: sender.name, folder: 'local-bot' }]

function journalMail() {
  const subject = '확인 요청'
  const body = '두 줄을 확인해 주세요.\n본문 🐋'
  const payload = JSON.stringify({ botRequest: {
    from: sender.name, kind: 'question: answer it; the job stays theirs', answer: 'untrusted display hint'
  } })
  const text = `Subject: ${subject}\n${body}\n[Payload: ${payload}]\n[Extra rendered instructions]`
  const span = value => [text.indexOf(value), text.indexOf(value) + value.length]
  return {
    bots, targetSessionId,
    sub: { origin: 'host', source: { kind: 'agent' } },
    item: {
      kind: 'message', role: 'user', blocks: [{ type: 'text', text }],
      from: {
        kind: 'agent', senders: [structuredClone(sender)],
        orchestration: {
          dispatchId: null, mailbox: `orca_session_id:${targetSessionId}`,
          messages: [{
            messageId: 'msg_sample', from: sender.party.address,
            content: { subject: span(subject), body: span(body), payload: span(payload) }
          }]
        }
      }
    }
  }
}

test('local bot mail forwards only journal spans and uses the structured reply ID', () => {
  const result = evaluateProvenance(journalMail())
  assert.equal(result.reason, 'local-orca-bot')
  assert.equal(result.text, '확인 요청\n두 줄을 확인해 주세요.\n본문 🐋')
  assert.deepEqual(result.replyTargets, ['msg_sample'])

  const replies = replyOrchestration([...result.replyTargets, 'msg_sample', '--help'], 'actual answer', {
    spawnImpl(_bin, args, options) {
      assert.deepEqual(args, ['orchestration', 'reply', '--id', 'msg_sample', '--body-file', '-'])
      assert.equal(options.input, 'actual answer')
      return { status: 0 }
    }
  })
  assert.deepEqual(replies, [{ messageId: 'msg_sample', ok: true }])
})

test('bot mail blocks worker, unlisted sender, wrong mailbox, and missing spans', () => {
  const changes = [
    input => { input.item.from.orchestration.dispatchId = 'worker' },
    input => { input.item.from.senders[0].party.terminalHandle = 'terminal' },
    input => { input.bots = [] },
    input => { input.targetSessionId = 'another-home' },
    input => { input.item.from.orchestration.messages[0].content.payload = [0, 4] }
  ]
  for (const change of changes) {
    const input = journalMail()
    change(input)
    assert.equal(evaluateProvenance(input).decision, 'BLOCK')
  }
})

test('group peer mail checks the verified room and the journal run mailbox', () => {
  const input = journalMail()
  input.targetSessionId = 'bot-group-member-fixture'
  input.isGroupSession = true
  input.item.from.orchestration.mailbox = 'run:fixture-run'
  input.item.from.orchestration.messages[0].runId = 'fixture-run'
  assert.equal(evaluateProvenance(input).reason, 'local-orca-bot')
  assert.equal(evaluateProvenance({ ...input, isGroupSession: false }).decision, 'BLOCK')
  input.item.from.orchestration.messages[0].runId = 'another-run'
  assert.equal(evaluateProvenance(input).decision, 'BLOCK')
})

test('Pickle group sends only the current owner message and still forwards local bot mentions', () => {
  for (const botName of ['피클', '피클2', '피클3']) {
    const original = `@${botName} 현재 질문\n두 번째 줄`
    const history = JSON.stringify([{ author: { kind: 'bot', name: sender.name }, text: '앞 대화' }])
    const header = `You are responding in the shared group "테스트" as "${botName}". Your Home transcript is separate.\n\n<quoted_room_history>\n${history}\n</quoted_room_history>\n\n`
    const instruction = `Original human instruction (room message 1):\n${original}`
    const input = {
      bots, base: { botName }, targetSessionId: 'bot-group-member-fixture', isGroupSession: true,
      item: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: header + instruction }] },
      sub: { origin: 'host', source: { kind: 'user' } }
    }
    assert.equal(evaluatePickle(input).text, original)
    assert.match(evaluateProvenance(input).text, /앞 대화/)
    assert.equal(evaluatePickle({ ...input, isGroupSession: false }).decision, 'BLOCK')
    assert.equal(evaluatePickle({ ...input, sub: { origin: 'host', queuedMessageId: 'queue-item' } }).text, original)
    input.item.blocks[0].text = header + `${sender.name} mentioned you with @${botName} in its reply, asking you to take a turn.\n\n` + instruction
    assert.equal(evaluatePickle(input).reason, 'group-bot-mention')
    assert.match(evaluatePickle(input).text, /앞 대화/)
  }
})

test('direct input validates owner device and excludes the relay device', () => {
  const input = {
    item: { kind: 'message', role: 'user', typedBy: { by: 'device', deviceId: 'owner' }, blocks: [{ type: 'text', text: '원문' }] },
    sub: { origin: 'client', source: { kind: 'user' } },
    config: { ownerDeviceIds: ['owner', 'relay'], relayDeviceId: 'relay' }
  }
  assert.equal(evaluateProvenance(input).reason, 'person-owner-device')
  input.item.typedBy.deviceId = 'relay'
  assert.equal(evaluateProvenance(input).decision, 'BLOCK')
  input.item.typedBy = { by: 'host' }
  assert.equal(evaluateProvenance(input).text, '원문')
  input.item.carriedAskers = ['worker']
  assert.equal(evaluateProvenance(input).decision, 'BLOCK')
})

test('account bindings verify group membership and claims are exclusive per bot', () => {
  const binding = { name: '피클', id: 'fixture-id', folder: 'pickle-a', home: 'fixture-home', oheasyHome: '/fake/home-a' }
  const bot = { ...binding, agent: 'goose', chatSessionId: binding.home }
  const sid = 'bot-group-member-fixture'
  assert.equal(resolveBinding(bot, binding.folder, sid, [binding], [{ id: sid }]).oheasyHome, '/fake/home-a')
  assert.equal(resolveBinding(bot, binding.folder, sid, [binding], []), null)
  const dir = mkdtempSync(join(tmpdir(), 'relay-claim-test-'))
  const first = claimDirForBot(dir, 'pickle-a')
  const second = claimDirForBot(dir, 'pickle-b')
  assert.throws(() => claimDirForBot(dir, '..'))
  assert.equal(claim(first, 'first-attempt', 'queue-id'), true)
  assert.equal(claim(first, 'retried-client-id', 'queue-id'), false)
  assert.equal(claim(second, 'retried-client-id', 'queue-id'), true)
})

test('oheasy receives original stdin, isolated home, scope and streamed late reply', async () => {
  const late = []
  const result = await receive('요청 원문', {
    oheasyHome: '/fake/home-b',
    replyScope: 'fixture-scope',
    onLateReply: text => late.push(text),
    spawnImpl(_bin, args, options) {
      assert.deepEqual(args, ['ask'])
      assert.equal(options.env.OHEASY_HOME, '/fake/home-b')
      assert.equal(options.env.OHEASY_RELAY_REPLY_SCOPE, 'fixture-scope')
      assert.equal(options.env.OHEASY_RELAY_STREAM, '1')
      const child = new EventEmitter()
      child.stdin = new PassThrough()
      child.stdout = new PassThrough()
      child.stdin.once('data', bytes => assert.equal(bytes.toString(), '요청 원문'))
      child.stdin.once('end', () => {
        child.stdout.write('{"event":"late_')
        child.stdout.write('reply","text":"늦은 답"}\n{"state":"replied","sent":true,"text":"새 답"}')
        child.emit('close', 0)
      })
      return child
    }
  })
  assert.deepEqual(late, ['늦은 답'])
  assert.deepEqual(result, { state: 'replied', sent: true, text: '새 답' })
})
