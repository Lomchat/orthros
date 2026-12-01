#!/usr/bin/env python3
"""Vice City's compiled scripts read as data (a CLEO .cs, a main.scm's code): each instruction's name and arguments, never
run. The places' recipe (tools/re3/mods/places.json) takes its doors, save points and blips from the mods' scripts this
way when a mod ships no source (docs/browser-ports.md, "Houses and interiors").

The commands — their numbers and arguments' kinds — are reVC's own table (src/control/ScriptCommands.h and
ScriptDebug.cpp of the engine's sources, --engine-src), and CLEO 2's few of its own (CLEO below). An argument is a byte of
its type then its value (1 int32, 2 a global variable, 3 a local one, 4 int8, 5 int16, 6 a float32 — Vice City's, not GTA III's int16 / 16),
or 8 bytes of a text label (CLEO's 0x0E: a byte of length, then the text); a command of a variable count ends its list with a 0.

Usage: python3 -I tools/re3/scm.py <file.cs> --engine-src <reVC tree>
"""
import argparse
import pathlib
import re
import struct

# CLEO 2 for Vice City: its own commands — inputs and outputs counted together; -1: a list ended by a 0
CLEO = {0x0A8C: 4, 0x0A8D: 4, 0x0A8E: 3, 0x0A8F: 3, 0x0A90: 3, 0x0A91: 3, 0x0A92: -1, 0x0A93: 0, 0x0A94: -1, 0x0A95: 0,
        0x0A96: 2, 0x0A97: 2, 0x0A98: 2, 0x0A99: 1, 0x0A9A: 3, 0x0A9B: 1, 0x0A9C: 2, 0x0A9D: 3, 0x0A9E: 3, 0x0A9F: 1,
        0x0AA0: 1, 0x0AA1: 0, 0x0AA2: 2, 0x0AA3: 1, 0x0AA4: 3, 0x0AA5: -1, 0x0AA6: -1, 0x0AA7: -1, 0x0AA8: -1, 0x0AA9: 0,
        0x0AAA: 2, 0x0AAB: 1, 0x0AB0: 1, 0x0AB1: -1, 0x0AB2: -1, 0x0AB3: 2, 0x0AB4: 2, 0x0AB5: 3, 0x0AB6: 3, 0x0AB7: 2,
        0x0AB8: 2, 0x0ABA: 1, 0x0ABD: 1, 0x0ABE: 1, 0x0ABF: 2, 0x0AC0: 2, 0x0AC1: 2, 0x0AC2: 2, 0x0AC3: 2, 0x0AC4: 2,
        0x0AC5: 2, 0x0AC6: 2, 0x0AC7: 2, 0x0AC8: 2, 0x0AC9: 1, 0x0ACA: 1, 0x0ACB: 1, 0x0ACC: 2, 0x0ACD: 2, 0x0ACE: -1,
        0x0ACF: -1, 0x0AD0: -1, 0x0AD1: -1, 0x0AD3: -1, 0x0AD4: -1, 0x0AD5: 3, 0x0AD6: 1, 0x0AD7: 3, 0x0AD8: 2,
        0x0AD9: -1, 0x0ADA: -1, 0x0ADB: 3, 0x0ADC: 1, 0x0ADD: 1, 0x0ADE: 2, 0x0ADF: 2, 0x0AE0: 2, 0x0AE1: 7,
        0x0AE2: 7, 0x0AE3: 6, 0x0AE4: 1, 0x0AE5: 1, 0x0AE6: 3, 0x0AE7: 2, 0x0AE8: 1, 0x0AE9: 0, 0x0AEA: 2, 0x0AEB: 2,
        0x0AEC: 2, 0x0AED: 3, 0x0AEE: 3, 0x0AEF: 3, 0x0AF0: 4, 0x0AF1: 4, 0x0AF2: 4, 0x0AF3: 4, 0x0AF4: 4, 0x0AF5: 4}


def commands(src):
    """reVC's table: {number: (name, number of arguments, a list ended by a 0)}."""
    enum = (pathlib.Path(src) / 'src/control/ScriptCommands.h').read_text(errors='replace')
    # (the PC game's commands: its conditional branches decided as the PC build decides them — GTA_PC alone defined)
    def true(cond):
        cond = re.sub(r'defined\s*\(\s*(\w+)\s*\)|defined\s+(\w+)', lambda m: ' True ' if (m.group(1) or m.group(2)) == 'GTA_PC' else ' False ', cond)
        return eval(cond.replace('&&', ' and ').replace('||', ' or ').replace('!', ' not '), {'__builtins__': {}})
    kept, stack = [], []  # (stack: [taking now, taken already] for each #if)
    for line in enum.splitlines():
        d = line.strip()
        if d.startswith('#ifdef') or d.startswith('#ifndef') or d.startswith('#if '):
            if d.startswith('#if '):
                t = true(d[4:])
            else:
                t = (d.split()[1] == 'GTA_PC') == d.startswith('#ifdef')
            stack.append([t, t])
        elif d.startswith('#elif'):
            t = not stack[-1][1] and true(d[5:])
            stack[-1] = [t, stack[-1][1] or t]
        elif d.startswith('#else'):
            stack[-1] = [not stack[-1][1], True]
        elif d.startswith('#endif'):
            stack.pop()
        elif all(s[0] for s in stack):
            kept.append(line)
    names = re.findall(r'^\s*(COMMAND_[A-Z0-9_]+)\s*(?:=\s*(\w+))?\s*,', '\n'.join(kept), re.M)
    numbers, n = {}, 0
    for name, value in names:
        if value:
            n = int(value, 0)
        numbers[name] = n
        n += 1
    table = (pathlib.Path(src) / 'src/control/ScriptDebug.cpp').read_text(errors='replace')
    out = {}
    for name, ins, outs in re.findall(r'REGISTER_COMMAND\((COMMAND_\w+), INPUT_ARGUMENTS\((.*?)\), OUTPUT_ARGUMENTS\((.*?)\)', table):
        args = [a for a in (ins + ',' + outs).split(',') if a.strip()]
        if name not in numbers:  # (a command of another platform's branch)
            continue
        out[numbers[name]] = (name[8:], len(args), 'ARGTYPE_FUNCTION' in ins or name in ('COMMAND_START_NEW_SCRIPT', 'COMMAND_LAUNCH_MISSION_WITH_ARGS'))
    return out


def read(data, table):
    """[(offset, name, [arguments])]: each argument a number, ('$', n) / ('@', n) a variable, or a text label."""
    ip, out = 0, []
    while ip + 2 <= len(data):
        at = ip
        op = struct.unpack_from('<H', data, ip)[0]
        ip += 2
        neg, op = op & 0x8000, op & 0x7FFF
        if op in table:
            name, count, varargs = table[op]
        elif op in CLEO:
            name, count = f'CLEO_{op:04X}', CLEO[op]
            varargs = count < 0
        else:
            out.append((at, f'?{op:04X}', []))
            break
        args = []
        while varargs or len(args) < count:
            t = data[ip]
            if t == 0 and varargs:
                ip += 1
                break
            if t == 1:
                args.append(struct.unpack_from('<i', data, ip + 1)[0]); ip += 5
            elif t in (2, 3):
                args.append(('$' if t == 2 else '@', struct.unpack_from('<H', data, ip + 1)[0])); ip += 3
            elif t == 4:
                args.append(struct.unpack_from('<b', data, ip + 1)[0]); ip += 2
            elif t == 5:
                args.append(struct.unpack_from('<h', data, ip + 1)[0]); ip += 3
            elif t == 6:
                args.append(struct.unpack_from('<f', data, ip + 1)[0]); ip += 5
            elif t == 0x0E:  # (CLEO's text of its own length: a byte, then the text)
                n = data[ip + 1]
                args.append(data[ip + 2:ip + 2 + n].decode('latin-1')); ip += 2 + n
            else:
                args.append(data[ip:ip + 8].split(b'\0')[0].decode('latin-1')); ip += 8
        out.append((at, ('NOT ' if neg else '') + name, args))
    return out


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('script')
    p.add_argument('--engine-src', required=True)
    a = p.parse_args()
    table = commands(a.engine_src)
    for at, name, args in read(pathlib.Path(a.script).read_bytes(), table):
        print(f'{at:6d}  {name} ' + ' '.join(f'{x[0]}{x[1]}' if isinstance(x, tuple) else f'{x:g}' if isinstance(x, float) else repr(x) if isinstance(x, str) else str(x) for x in args))


if __name__ == '__main__':
    main()
