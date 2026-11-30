#!/usr/bin/env python3
"""Partial unifdef: a C/C++ file with its conditionals resolved on macros known undefined (-U) or defined (-D), every
other conditional kept as it is (simplified when partly known); a condition naming one of -M's macros keeps -T's
unresolved (Vice Extended's blocks shared with another port's macros). Directives inside /* */ comments are text.

Used to take Vice Extended's additions macro by macro (docs/browser-ports.md, "revc-orthros-vext-other.patch"):
  git -C <gta-extended-2025> show HEAD:src/core/Cam.cpp > ve.cpp
  python3 -I tools/re3/vext/punifdef.py -U <its other macros> -M <kept> -T CROUCH,CLIMBING,SWIMMING ve.cpp > ve-kept.cpp
then a three-way merge onto the patched engine (git merge-file ours base ve-kept.cpp), its base being re3's 4b747e56
(Vice Extended started a few days before the commit its history sits on).
Usage: punifdef.py [-D A,B] [-U C,D] [-M kept] [-T theirs] <file> > out"""
import re, sys

def tokenize(s):
    s = re.sub(r'//.*', '', s); s = re.sub(r'/\*.*?\*/', '', s)
    return re.findall(r'defined|\|\||&&|!|\(|\)|[A-Za-z_][A-Za-z0-9_]*|\d+\w*|[^\s]', s)

class P:
    def __init__(self, toks): self.t = toks; self.i = 0
    def peek(self): return self.t[self.i] if self.i < len(self.t) else None
    def take(self): v = self.peek(); self.i += 1; return v
    def expr(self):
        a = self.and_()
        while self.peek() == '||': self.take(); a = ('or', a, self.and_())
        return a
    def and_(self):
        a = self.unary()
        while self.peek() == '&&': self.take(); a = ('and', a, self.unary())
        return a
    def unary(self):
        if self.peek() == '!': self.take(); return ('not', self.unary())
        if self.peek() == '(':
            self.take(); e = self.expr()
            if self.peek() == ')': self.take()
            return ('paren', e)
        if self.peek() == 'defined':
            self.take()
            if self.peek() == '(': self.take(); n = self.take(); self.take()
            else: n = self.take()
            return ('def', n)
        # anything else: collect a raw run of tokens up to a logical operator or closing paren
        raw = []
        depth = 0
        while self.peek() is not None and not (depth == 0 and self.peek() in ('||', '&&', ')')):
            tok = self.take(); raw.append(tok)
            if tok == '(': depth += 1
            if tok == ')': depth -= 1
        return ('raw', ' '.join(raw))

def ev(n, D, U):
    """returns (value: True/False/None, simplified node)"""
    k = n[0]
    if k == 'def':
        if n[1] in D: return True, n
        if n[1] in U: return False, n
        return None, n
    if k == 'raw':
        name = n[1].strip()
        if name in U: return False, n
        if name in D: return True, n
        if name == '0': return False, n
        if name == '1': return True, n
        return None, n
    if k == 'paren':
        v, s = ev(n[1], D, U); return v, ('paren', s) if s[0] in ('or', 'and') else s
    if k == 'not':
        v, s = ev(n[1], D, U); return (None if v is None else not v), ('not', s)
    a, sa = ev(n[1], D, U); b, sb = ev(n[2], D, U)
    if k == 'or':
        if a is True or b is True: return True, n
        if a is False: return b, sb
        if b is False: return a, sa
        return None, ('or', sa, sb)
    if k == 'and':
        if a is False or b is False: return False, n
        if a is True: return b, sb
        if b is True: return a, sa
        return None, ('and', sa, sb)

def show(n):
    k = n[0]
    if k == 'def': return f'defined {n[1]}'
    if k == 'raw': return n[1]
    if k == 'paren': return f'({show(n[1])})'
    if k == 'not': return f'!{show(n[1])}'
    return f'{show(n[1])} {"||" if k == "or" else "&&"} {show(n[2])}'

MINE = set(); THEIRS = set()
def cond(line, kind, D, U):
    names = set(re.findall(r'[A-Za-z_][A-Za-z0-9_]*', line))
    if names & THEIRS and names & MINE: U = U - THEIRS
    elif names & THEIRS: U = U | THEIRS
    if kind == 'ifdef': node = ('def', line.split()[0] if line.split() else '')
    elif kind == 'ifndef': node = ('not', ('def', line.split()[0] if line.split() else ''))
    else: node = P(tokenize(line)).expr()
    return ev(node, D, U)

def run(lines, D, U):
    out = []
    # stack entries: dict(state) where state: 'keep' (directive kept), 'take' (branch taken, directives dropped),
    # 'skip' (branch not taken), plus whether any branch was taken so far / whether a kept branch exists
    stack = []
    def emitting(): return all(s['emit'] for s in stack)
    in_comment = False
    for line in lines:
        was_comment = in_comment
        code = re.sub(r'"(?:\\.|[^"\\])*"', '""', line)
        pos = 0
        while True:
            if in_comment:
                j = code.find('*/', pos)
                if j < 0: break
                in_comment = False; pos = j + 2
            else:
                j1 = code.find('/*', pos); j2 = code.find('//', pos)
                if j1 < 0 or (0 <= j2 < j1): break
                in_comment = True; pos = j1 + 2
        m = None if was_comment else re.match(r'^(\s*)#\s*(ifdef|ifndef|if|elif|else|endif)\b(.*)$', line.rstrip('\n'))
        if not m:
            if emitting(): out.append(line)
            continue
        ind, kind, rest = m.groups()
        if kind in ('elif', 'else', 'endif') and not stack:
            sys.stderr.write(f'unbalanced {kind}: {line}'); out.append(line); continue
        if kind in ('ifdef', 'ifndef', 'if'):
            parent = emitting()
            v, s = cond(rest, kind, D, U) if parent else (False, None)
            if not parent:
                stack.append(dict(emit=False, done=True, kept=False, dead=True)); continue
            if v is None:
                txt = line if s is None else f'{ind}#if {show(s)}\n'
                if kind in ('ifdef', 'ifndef') and s is not None and s[0] in ('def',) or (s is not None and s[0] == 'not' and s[1][0] == 'def' and kind == 'ifndef'):
                    txt = line
                out.append(txt); stack.append(dict(emit=True, done=False, kept=True, dead=False))
            elif v: stack.append(dict(emit=True, done=True, kept=False, dead=False))
            else: stack.append(dict(emit=False, done=False, kept=False, dead=False))
        elif kind == 'elif':
            top = stack[-1]
            if top['dead']: continue
            if top.get('closed_else'): top['emit'] = False; continue
            if top['done'] and not top['kept']: top['emit'] = False; continue
            v, s = cond(rest, 'if', D, U)
            if top['kept']:
                if v is False: top['emit'] = False; continue
                if v is True: out.append(f'{ind}#else\n'); top['emit'] = True; top['done'] = True; top['closed_else'] = True; continue
                out.append(f'{ind}#elif {show(s)}\n'); top['emit'] = True; continue
            # nothing kept yet and nothing taken
            if v is None: out.append(f'{ind}#if {show(s)}\n'); top['kept'] = True; top['emit'] = True
            elif v: top['emit'] = True; top['done'] = True
            else: top['emit'] = False
        elif kind == 'else':
            top = stack[-1]
            if top['dead']: continue
            if top.get('closed_else'): top['emit'] = False; continue
            if top['kept']: out.append(line); top['emit'] = True; continue
            top['emit'] = not top['done']; top['done'] = True
        elif kind == 'endif':
            top = stack.pop()
            if top['dead']: continue
            if top['kept']: out.append(line)
    return out

if __name__ == '__main__':
    args = sys.argv[1:]; D = set(); U = set(); files = []
    while args:
        a = args.pop(0)
        if a == '-D': D |= set(x for x in args.pop(0).split(',') if x)
        elif a == '-U': U |= set(x for x in args.pop(0).split(',') if x)
        elif a == '-M': MINE.update(x for x in args.pop(0).split(',') if x)
        elif a == '-T': THEIRS.update(x for x in args.pop(0).split(',') if x)
        else: files.append(a)
    for f in files:
        sys.stdout.buffer.write(''.join(run(open(f, encoding='latin1').readlines(), D, U)).encode('latin1'))
