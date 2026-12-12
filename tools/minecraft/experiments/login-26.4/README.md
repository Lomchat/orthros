# Experimental Java 26.4 offline login bootstrap

This standalone experiment is not imported by the playable client and does not declare 26.4 support. It stops immediately after the first Play login packet; gameplay and rendering remain unimplemented. No active dependency/version lock changes.

`bootstrap.mjs` contains the reusable transport-independent state transition. The caller must synchronously serialize/enqueue the acknowledgement before its callback returns. SETUP_COMPRESSION only stores the threshold. APPLY_OPTIONS and LOGIN_FINISHED apply inbound compression, acknowledge using the previous outbound transport, then apply outbound compression. The acknowledgements are OPTIONS_APPLIED (5) and LOGIN_ACKNOWLEDGED (3), respectively. LOGIN_FINISHED has a final options byte. Encryption (flag 1) is explicitly rejected; compression is flag 2.

`pin.json` pins official Mojang artifacts. The contract was checked against official LoginProtocols, ConnectionOptionsPacket and ClientHandshakePacketListenerImpl bytecode. The fixture tests exercise exact APPLY_OPTIONS/OPTIONS_APPLIED framing, the combined LOGIN_FINISHED transition, and compressed configuration framing.

## Reproduction

Run from the Orthros repository root. Check shared memory/disk budgets first. These commands do not build a client or open a browser:

```sh
/srv/orthros/tools/disk-check.sh
/srv/orthros/tools/mem-check.sh
node --test tools/minecraft/experiments/login-26.4/*.test.mjs
node tools/minecraft/experiments/login-26.4/server.mjs --dir /tmp/orthros-scratch/mcdev/bootstrap-26-4 --port 26644 --seconds 90
```

Once the server reports `Done`, in another terminal:

```sh
node tools/minecraft/experiments/login-26.4/probe.mjs --port 26644 --out /tmp/orthros-scratch/mcdev/bootstrap-26-4/real-server-probe.json
```

The server binds only loopback, uses a disposable flat world, offline mode, Java 25, two active processors and a 1 GiB heap. It requests stop after 90 seconds (maximum 120), or if available RAM drops below 16 GiB; an unresponsive child receives SIGTERM after 10 more seconds and SIGKILL after 5 further seconds. The lifecycle test verifies this escalation on a tiny Node child, without starting Java. Terminal input is detached and paused when the child exits. EULA acceptance is written only into this disposable test directory. Its pin is verified by Orthros' official-server tooling. Do not point the command at a retained world.

## Earlier login-only result, 2026-12-12

Official 26.4, protocol 778, reached configuration and sent `minecraft:brand=vanilla`. SETUP_COMPRESSION body `038002` and LOGIN_FINISHED were received uncompressed. The latter carried options=2; LOGIN_ACKNOWLEDGED was sent as the plain frame `0103`, then both directions used threshold 256. The real server did not send a separate APPLY_OPTIONS; that path is covered by the exact framing fixture. Its first configuration payload was below the compression threshold; actual deflate is covered by the synthetic test. Incoming trace hex represents decoded packet bodies; outgoing hex represents framed wire bytes.

The bounded run exited cleanly (code 0), peak server RSS 536.68 MiB, minimum available memory 41420.01 MiB. The original trace reported LOGIN_FINISHED body `0287fbfa54a516306caeaf5767237300660d426f6f74737472617032365f340096e86617fb494feca1344ee00d5e810a02` (profile UUID, name, zero properties, session UUID, options=2), then configuration body `010f6d696e6563726166743a6272616e640776616e696c6c61`. These are decoded packet bodies, not wire frames. Session UUIDs vary on subsequent runs. Original logs/JSON were delivered separately; they are not required to run the experiment.

## Configuration to Play result, 2026-12-12

The extended probe sent CLIENT_INFORMATION (configuration serverbound 0), replied to SELECT_KNOWN_PACKS (clientbound 15) with an empty list (serverbound 7, compressed-transport frame `03000700`), then consumed 34 complete runtime registries / 601 entries. Selecting no packs is deliberate: this tool cannot claim to have vanilla's local registry data. Registry IDs are the wire order, retained by key; NBT data is bounded and skipped rather than interpreted as game content. Missing data, malformed NBT, unexpected packets and missing biome/dimension registries fail closed. Keepalive/ping are echoed; irrelevant known notifications are framed but opaque. Resource packs, cookies, transfers, code-of-conduct and dialog execution are outside this isolated vanilla test and are rejected when received.

The observed run received 39 configuration packets (brand, enabled features, known packs, 34 registries, tags, finish). Runtime registries included 68 biomes, 4 dimension types, 138 block sound sets and 27 dispense behaviors. FINISH_CONFIGURATION (3) was acknowledged with frame `020003` before switching the parser to Play. The server then sent ClientboundLogin **0x33**, payload 104 bytes, playerId 1. Its decoded packet body was:

```text
33000000010003136d696e6563726166743a6f766572776f726c64116d696e6563726166743a7468655f656e64146d696e6563726166743a7468655f6e657468657201020200010000136d696e6563726166743a6f766572776f726c640000010000c1ffffff0f0000
```

The server log confirmed the player joined and immediately disconnected. Result JSON is explicitly `phaseReached: "play", playable: false`; it retains registry key/ID metadata and packet hashes, not registry NBT copies. Large incoming packets are hashed instead of hex-dumped. The probe has a 30-second total deadline, a 10-second socket inactivity timeout and a 256-configuration-packet budget. This is a network progression proof, not a validation of Play field semantics or a working web client.

The JVM exited cleanly (code 0), port 26645 released, peak RSS **635.63 MiB**, minimum available memory **47158.24 MiB**. CPU count remained 2, heap cap 1 GiB. One attempt before the server's `Done` closed normally; the retry after readiness produced the result above. Evidence was retained in `/tmp/orthros-scratch/login-26-4-play-r15/{play-probe.json,server.log,server-memory.json}`. The five CPU tests include a synthetic nested-NBT registry alignment fixture and malformed/truncated/absent-data rejection; they require no server.

## Remaining web-client blockers and primary references

Compared directly with the official cached 26.3/26.4 server class protocols (pinned 26.4 artifact in [pin.json](./pin.json)):

- Configuration adds COMMANDS at **0x15**; the preceding packet IDs are unchanged. The probe deliberately does not decode command arguments.
- Play adds ADD_ENTITY_MOTION at **0x02**, shifting subsequent clientbound IDs: LOGIN moves **0x32 -> 0x33**. ClientboundLogin's own codec bytecode is unchanged between the two official artifacts. Reusing the 26.3 ID map will dispatch the wrong packet even before chunks.
- Full browser integration still needs the proven directional login/compression transition and a unique login acknowledgement in node-minecraft-protocol. Neither is wired here.

Pinned ViaVersion [5.13.0 / commit 5a868b8](https://github.com/ViaVersion/ViaVersion/releases/tag/5.13.0) provides independent primary interoperability references, not implementation code copied here:

- [Protocol26_3To26_4](https://github.com/ViaVersion/ViaVersion/blob/5.13.0/common/src/main/java/com/viaversion/viaversion/protocols/v26_3to26_4/Protocol26_3To26_4.java): configuration command argument encodings/suggestions change; block_sound_set and dispense_behavior registries are required; authenticated key exchange changes substantially.
- [BlockPacketRewriter26_4](https://github.com/ViaVersion/ViaVersion/blob/5.13.0/common/src/main/java/com/viaversion/viaversion/protocols/v26_3to26_4/rewriter/BlockPacketRewriter26_4.java): biome palettes move from 4x4x4 quart samples to per-block samples, affecting chunk and biome-update codecs.
- [EntityPacketRewriter26_4](https://github.com/ViaVersion/ViaVersion/blob/5.13.0/common/src/main/java/com/viaversion/viaversion/protocols/v26_3to26_4/rewriter/EntityPacketRewriter26_4.java): position synchronization gains head rotation/start-immediately fields; CANCEL_USE_ITEM is inserted at action 7.
- [BlockItemPacketRewriter26_4](https://github.com/ViaVersion/ViaVersion/blob/5.13.0/common/src/main/java/com/viaversion/viaversion/protocols/v26_3to26_4/rewriter/BlockItemPacketRewriter26_4.java): tooltip_display and other structured item component codecs change.

Priority after this probe: correct packet tables and configuration registries/commands, then decode Play login and synchronize position with the new layouts, then chunks/biome palettes and item components. Validate each against the official server before exposing support. Encryption and authenticated login remain outside this offline experiment. The upstream minecraft-data PR's 26.1 schema cannot serve as a compatible 26.4 protocol.
