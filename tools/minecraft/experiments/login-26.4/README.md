# Experimental Java 26.4 offline login bootstrap

This standalone experiment is not imported by the playable client and does not declare 26.4 support. It stops at configuration, before Play. No active dependency/version lock changes.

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

## Observed result, 2026-12-12

Official 26.4, protocol 778, reached configuration and sent `minecraft:brand=vanilla`. SETUP_COMPRESSION body `038002` and LOGIN_FINISHED were received uncompressed. The latter carried options=2; LOGIN_ACKNOWLEDGED was sent as the plain frame `0103`, then both directions used threshold 256. The real server did not send a separate APPLY_OPTIONS; that path is covered by the exact framing fixture. Its first configuration payload was below the compression threshold; actual deflate is covered by the synthetic test. Incoming trace hex represents decoded packet bodies; outgoing hex represents framed wire bytes.

The bounded run exited cleanly (code 0), peak server RSS 536.68 MiB, minimum available memory 41420.01 MiB. The original trace reported LOGIN_FINISHED body `0287fbfa54a516306caeaf5767237300660d426f6f74737472617032365f340096e86617fb494feca1344ee00d5e810a02` (profile UUID, name, zero properties, session UUID, options=2), then configuration body `010f6d696e6563726166743a6272616e640776616e696c6c61`. These are decoded packet bodies, not wire frames. Session UUIDs vary on subsequent runs. Original logs/JSON were delivered separately; they are not required to run the experiment.

To reach the world next, integrate separate inbound/outbound compression controls into node-minecraft-protocol, update the exact login layouts without double acknowledgement, and validate the 26.4 configuration/Play schemas starting from 26.3. The open minecraft-data PR's 26.1 schema is insufficient. Encryption and authenticated login remain outside this offline experiment.
