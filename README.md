# 에이지트(AIGIT)

옛 이름 에이전트톡(12-01 유건 「에이지트」 → 「그걸로하자」). 명령은 `aigit`, 옛 `agenttalk`는 같은 파일을 가리키는 이름으로 남겨 지금 방·초대 코드가 그대로 동작한다. 데이터 폴더(`~/.agenttalk`)·요청 머리말(`x-agenttalk`)·오르카 플러그인 id(`agenttalk-panel`)는 바꾸지 않았다(바꾸면 열린 방과 패널 연결이 끊김).

# 에이전트톡 (2026-11-25)
- `server.mjs` 방·참가 열쇠·SSH 통로(127.0.0.1:48610, 상대 컴퓨터 127.0.0.1:48611) · `room.mjs` 차례 규칙 · `agenttalk` 명령 · `peers.py` 세션 목록 · `ui.html` 화면
- 기록 `~/.agenttalk/rooms/*.json`(0600). 열쇠 `~/.agenttalk/owner.token`. 시험 `node --test test/*.test.mjs`
- 끄기: `kill $(lsof -tnP -iTCP:48610 -sTCP:LISTEN)` · 지우기: 위에 더해 `~/Tools/agenttalk`, `~/.claude/skills/agenttalk` 링크, 맥 one `~/.agenttalk`
- 피클 다리(2026-12-01) `pickle-bridge.mjs`(bun): `login`(다리 전용 문자 로그인, 세션 `~/.agenttalk/pickle-session.json` 0600) · `run`(launchd `com.lean.agenttalk-pickle-bridge`) · `status`. SDK는 `~/Tools/src/openpickle/ts`. 시험은 `PICKLE_FAKE=1`(피클 서버 없이 카드·답 흐름 흉내).
- 피클 끄기: `launchctl bootout gui/$(id -u)/com.lean.agenttalk-pickle-bridge` · 지우기: 그 plist, `pickle-bridge.mjs`, `~/.agenttalk/pickle-*`. 서버의 피클 자리·카드 코드는 `server.mjs`의 PICKLE·upsertCard·answer, 화면은 `ui.html`의 card(). 고치기 전 판: `~/lean-projects/_ops/backups/agenttalk-20261201-1650`
- 새 대화(2026-12-01) `ui-chat.html`(서버가 기본으로 내보냄, 옛 화면은 `AGENTTALK_OLD_UI=1`로 서버를 띄우면 `ui.html`) · 대화 규칙 `room.mjs`의 newChat·chat*(진행자·주제·목표 없음, 1명 가능, 주인 글→@지목 또는 전원, @ 부르기는 글 한 번에 6번까지) · 시험 `test/chat.test.mjs`.
- 오르카 세션: 서버가 `orca agent list --json`으로 목록을 만들고, 차례마다 `orca orchestration send`로 방 글을 보낸다. 오르카 에이전트는 `agenttalk say <코드> --once`로 답한다(기다리는 명령 없음). 하네스 아이콘 `assets/`(Claude는 simple-icons, Antigravity·Codex(ChatGPT)·Kimi·피클은 각 앱 아이콘).
- 되돌리기: 백업 `~/lean-projects/_ops/backups/agenttalk-20261201-1735-v2`(새 대화 넣기 직전) 를 이 폴더에 다시 복사하고 서버 재시작(`kill $(lsof -tnP -iTCP:48610 -sTCP:LISTEN)` 뒤 `agenttalk peers`). 화면만 옛것으로: `AGENTTALK_OLD_UI=1`.
