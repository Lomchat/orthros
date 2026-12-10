# Notices

## Orthros

Copyright (C) 2026 Lomchat and the Orthros contributors.

Orthros is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public
License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later
version ([LICENSE](LICENSE)). It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even
the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.

This covers every file of this repository except the ones listed under
[Files under other terms](#files-under-other-terms).

## No game files

This repository contains no game: no executable, data archive, map, model, texture, sound or video of any commercial
game. An Orthros server runs the games whose files its operator installs (`data/games/`, outside the repository).

Names of games, publishers, characters and their logos are the trademarks of their owners, cited only to say what
Orthros runs or was tested with. Orthros is not affiliated with or endorsed by Electronic Arts, Rockstar Games,
Take-Two Interactive, Valve, Bethesda Softworks, Mojang, Microsoft, Nintendo, The Pokémon Company or any other
publisher.

## Third-party engines (not in this repository)

The browser ports (`src/ports/`, [docs/browser-ports.md](docs/browser-ports.md)) run engines of other projects. The
scripts in `tools/<port>/` build or download them from the pinned sources named in `tools/<port>/lock.json`, apply the
patches of `tools/<port>/patches/`, and install them in `data/engines/`, outside the repository. Each release keeps its
upstream notices in its `notices/` folder.

| Project | Upstream | Licence | Used by |
|---|---|---|---|
| OpenMW, as packaged by openmw-web | [Virtastic/openmw-web](https://github.com/Virtastic/openmw-web) | GPL-3.0 | Morrowind (`openmw`) |
| OpenMW's dependencies (OpenSceneGraph, MyGUI, Bullet, Boost, FFmpeg, yaml-cpp, lz4…) | `tools/openmw/lock.json` | their own | Morrowind |
| Xash3D FWGS | [FWGS/xash3d-fwgs](https://github.com/FWGS/xash3d-fwgs) | GPL-3.0-or-later | Half-Life, Counter-Strike (`goldsrc`) |
| webxash3d-fwgs | [sealdev224/webxash3d-fwgs-cstrike](https://github.com/sealdev224/webxash3d-fwgs-cstrike) (yohimik) | MIT | GoldSrc in the browser |
| cs16-client, mainui_cpp | [Velaron/cs16-client](https://github.com/Velaron/cs16-client) | GPL-2.0-or-later, with the Half-Life engine exception | Counter-Strike client |
| ReGameDLL_CS | Velaron/ReGameDLL_CS (submodule of cs16-client) | MIT | Counter-Strike game logic |
| Half-Life 1 SDK | [FWGS/hlsdk-portable](https://github.com/FWGS/hlsdk-portable) | Half-Life 1 SDK License (Valve) | reference for the Half-Life Arsenal |
| reVC | [mrxenginner/reVC](https://github.com/mrxenginner/reVC), Orthros' fork [Lomchat/reVC](https://github.com/Lomchat/reVC) | MIT with an additional "proof of usage" condition (its `LICENSE.md`) | Vice City (`re3`) |
| librw | aap, Orthros' fork [Lomchat/librw](https://github.com/Lomchat/librw) | MIT | Vice City's renderer |
| minecraft-web-client | [zardoy/minecraft-web-client](https://github.com/zardoy/minecraft-web-client) | MIT | Minecraft (`minecraft`) |
| Emscripten ports linked into the builds: SDL2, mpg123; OpenAL Soft headers | | zlib, LGPL-2.1, LGPL-2.0 | the ports' WebAssembly builds |

The source of an engine build an Orthros server serves is its pinned upstream source, plus the patches and the build
script of `tools/<port>/`: both are public, in this repository and upstream.

## Files under other terms

Patches modify another project's files, so the code they add to a copyleft project follows that project's licence, and
the upstream code they quote in their context lines stays under its own licence.

| Path | Terms |
|---|---|
| `tools/openmw/patches/` | GPL-3.0 ([LICENSES/GPL-3.0.txt](LICENSES/GPL-3.0.txt)), the licence of OpenMW and openmw-web, which they modify. |
| `tools/goldsrc/patches/cs16-client.patch`, `tools/goldsrc/patches/hl-arsenal/cs16-client.patch` | GPL-2.0-or-later with cs16-client's Half-Life engine exception ([LICENSES/GPL-2.0.txt](LICENSES/GPL-2.0.txt)). |
| `tools/goldsrc/patches/hl-arsenal/` | The Half-Life Arsenal's weapons and events are ported from the Half-Life 1 SDK: those parts are © Valve Corporation, under the Half-Life 1 SDK License ([LICENSES/HalfLife1-SDK.txt](LICENSES/HalfLife1-SDK.txt)), which allows modified Valve games and the SDK's modifications to be distributed only for free. |
| `tools/re3/patches/revc-orthros-vext-*.patch` | Code and files of **Vice Extended**, a modification of reVC by **Cowboy69** ([Cowboy-69/gta-extended](https://github.com/Cowboy-69/gta-extended), as published in [x87/gta-extended-2025](https://github.com/x87/gta-extended-2025)), and of its reVC port by **AltronMaxX** ([AltronMaxX/reVC](https://github.com/AltronMaxX/reVC)). Vice Extended has no licence file; its author lets it be reused with credit and asks that derived work stays open. Those parts remain their authors'. Each patch adds its own credits (`notices/ViceExtended-*.md` in the engine's tree and release). |
| Binary game files carried by `tools/re3/patches/` (under `gamefiles/`) | `anim/orthros_para.ifp`: six parachute animations of Grand Theft Auto: San Andreas (© Rockstar North), as **ZAZ** converted them for Vice City in his "Vice City Parachute Mod"; its free-fall animations are Orthros' own (`tools/re3/anims/para.py`). `anim/orthros_move.ifp`, `anim/orthros_vext.ifp`: Vice Extended's animations. `models/radio.txd`: Vice Extended's radio station logos, re-encoded (`tools/re3/vext/radio_icons.py`). The headlight texture added to `models/particle.txd`: Vice Extended's. The other files are Orthros' own, made by the scripts of `tools/re3/` (`anim/orthros_jetpack.ifp`, `models/keyicons.txd` — its labels drawn with DejaVu Sans Bold, Bitstream Vera / DejaVu fonts licence —, `models/weaponsights.txd`, `models/orthros_vext.txd`). |
| `tools/goldsrc/assets/pokemon/` | Orthros' own code (AGPL), which models Pokémon characters; the characters and their names belong to Nintendo, Creatures and GAME FREAK. |

The mods a release's recipe installs (`tools/re3/mods/*.json`, `tools/goldsrc/`) are not in this repository: each
release credits them in its `notices/`.
