# Orca relay recovery sources

The Pickle adapter and the shared provenance module restore the local Goose ACP route for Pickle, Pickle2, Pickle3, Vooy, Kiring, Muse, and Dots. The core Orca transport comes from the installed shared relay. The Pickle build checks it against the SHA-256 baseline held by the installed Muse and Dots launchers before using it.

## Restore missing files

Use Node 22 or newer. Run these commands from the AIGIT root on the relay host. Each destination must be absent. The `install` and `ln` examples assume the shared relay, existing Dots/Muse/base routing chain, and binding/config directories are available. Preserve any existing installed copy and compare it separately.

```sh
relay_share="$HOME/.local/share/orca-bots-relay"
pickle_home="$HOME/.local/share/oheasy-hermes/home"
mkdir -p "$pickle_home"

test ! -e "$relay_share/bot-mail.mjs" && test ! -L "$relay_share/bot-mail.mjs" &&
  install -m 600 tools/orca-bots-relay/bot-mail.mjs "$relay_share/bot-mail.mjs"
node tools/orca-bots-relay/build-pickle.mjs "$relay_share/relay.mjs" "$pickle_home/relay.mjs"
test ! -e "$pickle_home/pickle.mjs" && test ! -L "$pickle_home/pickle.mjs" &&
  install -m 600 tools/orca-bots-relay/pickle/pickle.mjs "$pickle_home/pickle.mjs"
test ! -e "$pickle_home/goose" && test ! -L "$pickle_home/goose" &&
  install -m 700 tools/orca-bots-relay/pickle/goose "$pickle_home/goose"
ln -s "$HOME/.local/bin/orca-bots-relay" "$pickle_home/previous-goose"
ln -s "$pickle_home/goose" "$HOME/.local/bin/orca-goose-relay"
```

Set the Orca desktop Goose command under **Settings → Agents → Goose → Command** to the absolute path of `orca-goose-relay` and enable Chat. `previous-goose` points to the existing Dots → Muse → Vooy/Kiring chain. The official interactive `goose` CLI can keep its separate executable path.

The Pickle wrapper reads `bindings.json` next to itself, with `binding.json` as a legacy fallback. Each record has `id` (bot ID), `name`, `folder` (Orca bot folder), `home` (Orca Home session ID), and `oheasyHome` (the account's absolute local session directory). Its `oheasy` executable and Karakeep hook are installed separately from SAS's `agent-app-relay/karakeep-relay`. The common relay also needs the SAS Vooy/Kiring scripts at its installed `scriptsDir` or the default linked skill location.

Set `oheasyHome` explicitly for every Pickle bot. The Hermes bindings expect `~/.oheasy` for Pickle, `~/.oheasy-3` for Pickle2, and `~/.oheasy-2` for Pickle3. Use expanded absolute paths in JSON. An unavailable or mismatched account directory blocks forwarding and records a blocked verdict in the relay log.

## Runtime configuration

Use `config.example.json` as the schema for `~/.config/orca-bots-relay/config.json`. Set `mode` to `provenance`, `credentialFile` to the owner-managed pairing credential path, `relayDeviceId` to the dedicated relay device, `ownerDeviceIds` to the approved owner devices, and `bots` to the local Vooy and Kiring bot IDs mapped to `vooy` and `kiring`. `dryRun` and `scriptsDir` are optional. Keep the filled config, credential, bindings, and prior send ledger off the repository. The Pickle binding and the dedicated Muse and Dots launchers resolve their own bots.

If the common bundle is missing, first restore the shared relay and verify it against the installed Muse/Dots `baseline.sha256`. The build expects the recovered 1.42.0 bundle, SHA-256 `29065a43e37acb95925c0592aa6c448f0353c3fb053bbc26524a64dedd6b7bbb`. The generated Pickle launcher uses that transport and the checked-in Pickle entry point.

```sh
node --test tools/orca-bots-relay/relay.test.mjs
node --check "$HOME/.local/share/oheasy-hermes/home/relay.mjs"
```

ACP `initialize` and `session/new` require no app sessions. Live delivery additionally needs owner-approved provenance settings and the corresponding app session.
