'use strict';
/* LogForge renderer (A.R.J). Log content is untrusted: it is only ever
   inserted as text nodes, never as HTML. */
const $ = id => document.getElementById(id);
const PRIORITIES = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'];
const RENDER_PAGE = 300, FOLLOW_CAP = 5000;
const state = {
  view: 'journal', kernel: false, settings: null,
  entries: [], rendered: 0, search: '',
  followEntries: [], followRunning: false, followPaused: false, followDropped: 0, followDroppedLocal: 0,
  fileEntries: [], fileRendered: 0, detail: null, history: [],
  searchMode: 'literal',
  data: { presets: [], alertRules: [], bookmarks: [], notifyAlerts: true },
  alertHistory: [], alertSuppressed: 0, alertUnevaluated: 0,
  followSearch: '', followSearchMode: 'literal', followDroppedMain: 0, followDroppedBase: 0,
  followId: null,
};
const BUILTIN_PRESETS = [
  { id: 'builtin-errors-boot', name: 'Errors this boot (built-in)', scope: 'all', priorityMax: 3,
    unit: '', range: 'boot', lines: 1000, search: '', searchMode: 'literal', kernel: false },
  { id: 'builtin-warnings-hour', name: 'Warnings and above, last hour (built-in)', scope: 'all',
    priorityMax: 4, unit: '', range: 'hour', lines: 1000, search: '', searchMode: 'literal', kernel: false },
  { id: 'builtin-auth', name: 'Authentication failures today (built-in)', scope: 'all', priorityMax: 4,
    unit: '', range: 'today', lines: 2000, search: 'failed|denied|invalid user',
    searchMode: 'regex', kernel: false },
  { id: 'builtin-kernel-errors', name: 'Kernel errors this boot (built-in)', scope: 'all',
    priorityMax: 3, unit: '', range: 'boot', lines: 1000, search: '', searchMode: 'literal', kernel: true },
];

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function fmtTime(at) {
  if (!at) return '—';
  const d = new Date(at), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KiB';
  return (n / 1048576).toFixed(1) + ' MiB';
}

// Append message text with <mark> around search matches (text nodes only).
// Regex highlighting re-applies the same safety rejections as the main
// process; an unsafe pattern simply highlights nothing.

function hasAdjacentQuantifiers(p) {
  // Tokenize properly (escapes, classes, groups) so the atom each
  // quantifier applies to and the separator between quantifiers are
  // known exactly. The previous scan skipped separators containing a
  // group or alternation and did not decode escapes, so
  // a+(a)a+(a)a+(a)b, a+(a|b)a+(a|b)b, a+\u0061a+b and
  // \u0061+(a)\u0061+b all hung for minutes on one long line.
  const quants = [];
  const groupStack = [];
  let lastAtom = -1, prevQuant = false;
  const escapeLen = i => {
    const c = p[i + 1] || '';
    if (c === 'u' && /^[0-9a-fA-F]{4}/.test(p.slice(i + 2))) return 6;
    if (c === 'x' && /^[0-9a-fA-F]{2}/.test(p.slice(i + 2))) return 4;
    if (c === 'c' && /[a-zA-Z]/.test(p[i + 2] || '')) return 3;
    if (c === 'k' && p[i + 2] === '<') {
      const e = p.indexOf('>', i + 3); if (e > 0) return e - i + 1;
    }
    if (/[0-7]/.test(c)) {
      let n = 1; while (n < 3 && /[0-7]/.test(p[i + 1 + n] || '')) n++;
      return 1 + n;
    }
    return 2;
  };
  for (let i = 0; i < p.length;) {
    const ch = p[i];
    if (ch === '\\') { lastAtom = i; i += escapeLen(i); prevQuant = false; continue; }
    if (ch === '[') {
      lastAtom = i; i++;
      if (p[i] === '^') i++;
      if (p[i] === ']') i++;
      while (i < p.length && p[i] !== ']') i += p[i] === '\\' ? escapeLen(i) : 1;
      i++; prevQuant = false; continue;
    }
    if (ch === '(') {
      groupStack.push(i); i++;
      if (p[i] === '?') {
        if (':=!'.includes(p[i + 1] || '')) i += 2;
        else if (p[i + 1] === '<' && '=!'.includes(p[i + 2] || '')) i += 3;
        else if (p[i + 1] === '<') {
          const e = p.indexOf('>', i + 2); if (e > 0) i = e + 1;
        } else {
          let j = i + 1;
          while (j < p.length && /[a-z-]/i.test(p[j])) j++;
          if (p[j] === ':') i = j + 1;
        }
      }
      prevQuant = false; continue;
    }
    if (ch === ')') {
      lastAtom = groupStack.length ? groupStack.pop() : i;
      i++; prevQuant = false; continue;
    }
    if (ch === '*' || ch === '+') {
      quants.push({ start: i, end: i + 1, atom: lastAtom, depth: groupStack.length });
      i++; prevQuant = true; continue;
    }
    if (ch === '?') {
      if (prevQuant || lastAtom < 0) { i++; continue; } // lazy marker
      quants.push({ start: i, end: i + 1, atom: lastAtom, depth: groupStack.length });
      i++; prevQuant = true; continue;
    }
    if (ch === '{') {
      const m = p.slice(i).match(/^\{(\d+),(\d*)\}/);
      if (m) {
        // Any variable-length bound counts: six adjacent {0,20}
        // segments backtrack for seconds on one long line even though
        // each bound is small.
        if (m[2] === '' || +m[2] > +m[1])
          quants.push({ start: i, end: i + m[0].length, atom: lastAtom, depth: groupStack.length });
        i += m[0].length; prevQuant = true; continue;
      }
      const f = p.slice(i).match(/^\{\d+\}/);
      if (f) { i += f[0].length; prevQuant = true; continue; }
      lastAtom = i; i++; prevQuant = false; continue;
    }
    if (ch === '|' || ch === '^' || ch === '$') {
      i++; prevQuant = false; continue;
    }
    lastAtom = i; i++; prevQuant = false;
  }
  if (quants.length > 6) return true;
  const atomMatches = (atom, ch) => {
    if (ch == null) return true; // wildcard/class token matches anything
    try { return new RegExp('^(?:' + atom + ')$', 'i').test(ch); }
    catch { return true; }
  };
  // Separator branches: split on alternation inside groups, decode
  // escapes to the literal character they match, and mark
  // wildcard/class/escape-class tokens as null (matches anything).
  // A top-level '|' means the quantifiers sit in different
  // alternatives, not in sequence, so that pair is safe.
  const separatorBranches = (middle, prevDepth = 0) => {
    // The fragment starts right after the previous quantifier, which may
    // sit inside a group branch: in (a+|aa)a+b the text between the
    // quantifiers is "|aa)", but the branch that was taken ends at the
    // group close, so the real separator is empty and the quantifiers
    // are adjacent (that pattern froze for >10s on one long line; the
    // old scan saw the '|' and called the pair safe). Skip alternatives
    // of the enclosing group up to its close; if the fragment ends
    // inside an alternative, the next quantifier is in that other
    // branch and the pair is not sequential at all.
    let frag = '', relDepth = 0, enclosing = prevDepth;
    for (let i = 0; i < middle.length;) {
      const ch = middle[i];
      if (ch === '\\') { frag += middle.slice(i, i + 2); i += 2; continue; }
      if (ch === '[') {
        let j = i + 1;
        if (middle[j] === '^') j++;
        if (middle[j] === ']') j++;
        while (j < middle.length && middle[j] !== ']') j += middle[j] === '\\' ? 2 : 1;
        frag += middle.slice(i, j + 1); i = j + 1; continue;
      }
      if (ch === '(') { relDepth++; frag += ch; i++; continue; }
      if (ch === ')') {
        if (relDepth > 0) { relDepth--; frag += ch; }
        else if (enclosing > 0) enclosing--; // close of enclosing group
        i++; continue;
      }
      if (ch === '|' && relDepth === 0) {
        if (enclosing === 0) return null; // different top-level alternatives
        // Skip this alternative of the enclosing group.
        let nest = 0, closed = false;
        i++;
        while (i < middle.length) {
          const c = middle[i];
          if (c === '\\') { i += 2; continue; }
          if (c === '[') {
            i++;
            if (middle[i] === '^') i++;
            if (middle[i] === ']') i++;
            while (i < middle.length && middle[i] !== ']') i += middle[i] === '\\' ? 2 : 1;
            i++; continue;
          }
          if (c === '(') nest++;
          else if (c === ')') {
            if (nest === 0) { closed = true; i++; break; }
            nest--;
          }
          i++;
        }
        if (!closed) return null; // next quantifier in the other branch
        enclosing--;
        continue;
      }
      frag += ch; i++;
    }
    middle = frag;
    const branches = [[]];
    let depth = 0;
    for (let i = 0; i < middle.length;) {
      const ch = middle[i];
      const cur = branches[branches.length - 1];
      if (ch === '\\') {
        const c = middle[i + 1] || '';
        const len = (() => {
          if (c === 'u' && /^[0-9a-fA-F]{4}/.test(middle.slice(i + 2))) return 6;
          if (c === 'x' && /^[0-9a-fA-F]{2}/.test(middle.slice(i + 2))) return 4;
          if (c === 'c' && /[a-zA-Z]/.test(middle[i + 2] || '')) return 3;
          if (/[0-7]/.test(c)) {
            let n = 1;
            while (n < 3 && /[0-7]/.test(middle[i + 1 + n] || '')) n++;
            return 1 + n;
          }
          return 2;
        })();
        const raw = middle.slice(i, i + len);
        if (/^\\[dDwWsSbB]$/.test(raw)) cur.push(null);
        else if (len === 6) cur.push(String.fromCharCode(parseInt(raw.slice(2), 16)));
        else if (len === 4) cur.push(String.fromCharCode(parseInt(raw.slice(2), 16)));
        else if (len === 3 && c === 'c')
          cur.push(String.fromCharCode(middle.charCodeAt(i + 2) % 32));
        else if (/^\\[0-7]+$/.test(raw))
          cur.push(String.fromCharCode(parseInt(raw.slice(1), 8) & 0xff));
        else cur.push({ n: '\n', r: '\r', t: '\t', f: '\f', v: '\v' }[c] || c);
        i += len; continue;
      }
      if (ch === '[') {
        cur.push(null); i++;
        if (middle[i] === '^') i++;
        if (middle[i] === ']') i++;
        while (i < middle.length && middle[i] !== ']')
          i += middle[i] === '\\' ? 2 : 1;
        i++; continue;
      }
      if (ch === '(') {
        depth++; i++;
        if (middle[i] === '?') {
          if (':=!'.includes(middle[i + 1] || '')) i += 2;
          else if (middle[i + 1] === '<' && '=!'.includes(middle[i + 2] || '')) i += 3;
          else if (middle[i + 1] === '<') {
            const e = middle.indexOf('>', i + 2); if (e > 0) i = e + 1;
          } else {
            let j = i + 1;
            while (j < middle.length && /[a-z-]/i.test(middle[j])) j++;
            if (middle[j] === ':') i = j + 1;
          }
        }
        continue;
      }
      if (ch === ')') { depth = Math.max(0, depth - 1); i++; continue; }
      if (ch === '|') {
        if (depth === 0) return null; // different alternatives
        branches.push([]); i++; continue;
      }
      if (ch === '^' || ch === '$') { i++; continue; }
      if (ch === '.') { cur.push(null); i++; continue; }
      if (ch === '{') {
        const m = middle.slice(i).match(/^\{\d+(,\d*)?\}/);
        if (m) { i += m[0].length; continue; }
      }
      if (ch === '?' || ch === '*' || ch === '+') { i++; continue; }
      cur.push(ch); i++;
    }
    return branches;
  };
  for (let k = 1; k < quants.length; k++) {
    const prev = quants[k - 1], next = quants[k];
    if (next.atom < prev.end) continue; // nested: group check covers it
    const middle = p.slice(prev.end, next.atom).replace(/^\?/, '');
    const branches = separatorBranches(middle, prev.depth || 0);
    if (branches === null) continue;
    const prevAtom = p.slice(prev.atom, prev.start);
    const nextAtom = p.slice(next.atom, next.start);
    for (const branch of branches) {
      if (!branch.length) return true;
      // A separator the neighbouring atom can also match does not stop
      // backtracking: \w{0,20}a\w{0,20}a... took seconds on one long
      // line. Separators outside the atom alphabet (\d+\.\d+,
      // [a-z]+@[a-z]+, a+(b|c)d+) stay legal.
      if (atomMatches(prevAtom, branch[0]) ||
          atomMatches(nextAtom, branch[branch.length - 1])) return true;
      // A multi-character group atom can also match the whole separator
      // branch, so the separator does not separate at all:
      // (?:ab)+ab(?:ab)+ab(?:ab)+c hung >3s on an 'ab'-repeated line
      // because atomMatches only tested single characters.
      if (branch.every(t => t != null)) {
        const joined = branch.join('');
        const atomPlus = atom => {
          try { return new RegExp('^(?:' + atom + ')+$', 'i').test(joined); }
          catch { return true; }
        };
        if (atomPlus(prevAtom) || atomPlus(nextAtom)) return true;
      }
    }
  }
  return false;
}
function hasUnsafeQuantifiedGroup(p) {
  const stack = [{ quant: false, alt: false }];
  let inClass = false;
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '\\') { i++; continue; }
    if (inClass) { if (ch === ']') inClass = false; continue; }
    if (ch === '[') { inClass = true; continue; }
    if (ch === '(') {
      stack.push({ quant: false, alt: false });
      // Skip group prefixes (?: (?= (?! (?<= (?<! (?<name> (?flags: so
      // their '?' is not mistaken for a quantifier inside the group.
      if (p[i + 1] === '?') {
        if (':=!'.includes(p[i + 2] || '')) i += 2;
        else if (p[i + 2] === '<' && (p[i + 3] === '=' || p[i + 3] === '!')) i += 3;
        else if (p[i + 2] === '<') { const end = p.indexOf('>', i + 3); if (end > 0) i = end; }
        else { let j = i + 2; while (j < p.length && /[a-z-]/i.test(p[j])) j++; if (p[j] === ':') i = j; }
      }
      continue;
    }
    if (ch === ')') {
      if (stack.length === 1) continue; // unbalanced: RegExp rejects it later
      const group = stack.pop();
      const parent = stack[stack.length - 1];
      parent.quant = parent.quant || group.quant;
      parent.alt = parent.alt || group.alt;
      const next = p[i + 1] || '';
      const quantified = next === '*' || next === '+' ||
        (next === '{' && /^\{\d+(,\d*)?\}/.test(p.slice(i + 1)));
      if (quantified && (group.quant || group.alt)) return true;
      if (quantified) parent.quant = true;
      continue;
    }
    if (ch === '|') { stack[stack.length - 1].alt = true; continue; }
    if (ch === '*' || ch === '+' || ch === '?') {
      stack[stack.length - 1].quant = true; continue;
    }
    if (ch === '{' && /^\{\d+(,\d*)?\}/.test(p.slice(i))) {
      stack[stack.length - 1].quant = true;
    }
  }
  return false;
}
// Count unbounded wildcards and their equivalents (.*, .+, .{n,},
// [\s\S]*, negated classes). Two of them separated by a literal that
// also matches the wildcard (a.*a.*b, a.*b.*c) backtrack for seconds on
// one maximum-length log line, and a single regex test cannot be
// interrupted by the scan time budget, so at most one is allowed.
function countUnboundedWildcards(p) {
  let count = 0, inClass = false, classStart = -1;
  const unboundedAt = i => {
    const ch = p[i] || '';
    if (ch === '*' || ch === '+') return true;
    if (ch === '?') return true;
    if (ch === '{') {
      const m = p.slice(i).match(/^\{(\d+),(\d*)\}/);
      // .{0,20}a.{0,20}a.{0,20}a.{0,20}b took 2.6s on one 4000-char
      // line: a variable bound is still a wildcard segment.
      return !!m && (m[2] === '' || +m[2] > +m[1]);
    }
    return false;
  };
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '\\') { i++; continue; }
    if (inClass) {
      if (ch === ']') {
        inClass = false;
        const body = p.slice(classStart + 1, i);
        const broad = body.startsWith('^') || /\\s\\S|\\S\\s|\\d\\D|\\D\\d|\\w\\W|\\W\\w/.test(body);
        if (broad && unboundedAt(i + 1)) count++;
      }
      continue;
    }
    if (ch === '[') { inClass = true; classStart = i; continue; }
    if (ch === '.' && unboundedAt(i + 1)) count++;
  }
  return count;
}
// Repeated ambiguous alternation groups freeze even with no quantifier
// on the group: (?:a|aa) repeated 20 times + b took 12s on one
// 4000-char line (both branches match, with different lengths, so the
// engine explores every combination at every start position), and
// (a+|aa)(a+|aa)b froze outright. A group is ambiguous when two
// branches can both match at the same position (overlapping first
// atom, or a branch that can match empty). At most six such groups
// may appear, and if any branch itself contains a quantifier at most
// one: the combinations multiply across groups. Branch multiplicity
// multiplies too: six 6-branch groups (a|aa|aaa|aaaa|aaaaa|aaaaaa)
// repeated 6 times + b passed the group count yet froze ~0.3s per
// 4000-char line (6^6 combinations per start position), so the
// product of ambiguous branch counts is capped at 64 as well.
// Ordinary alternation with disjoint branches ((GET|POST) (200|404))
// is unaffected.
function countAmbiguousAlternations(p) {
  const groups = [];
  const stack = [null];
  let inClass = false;
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '\\') { i++; continue; }
    if (inClass) { if (ch === ']') inClass = false; continue; }
    if (ch === '[') { inClass = true; continue; }
    if (ch === '(') {
      const g = { start: i, branches: [], branchStart: i + 1 };
      if (p[i + 1] === '?') {
        if (':=!'.includes(p[i + 2] || '')) g.branchStart = i + 3;
        else if (p[i + 2] === '<' && '=!'.includes(p[i + 3] || '')) g.branchStart = i + 4;
        else if (p[i + 2] === '<') {
          const e = p.indexOf('>', i + 3); if (e > 0) g.branchStart = e + 1;
        } else {
          let j = i + 2;
          while (j < p.length && /[a-z-]/i.test(p[j])) j++;
          if (p[j] === ':') g.branchStart = j + 1;
        }
      }
      stack.push(g); continue;
    }
    if (ch === '|' && stack.length > 1) {
      const g = stack[stack.length - 1];
      g.branches.push(p.slice(g.branchStart, i));
      g.branchStart = i + 1;
      continue;
    }
    if (ch === ')' && stack.length > 1) {
      const g = stack.pop();
      g.branches.push(p.slice(g.branchStart, i));
      if (g.branches.length > 1) groups.push(g.branches);
    }
  }
  const firstAtom = branch => {
    let b = branch.replace(/^\^/, '');
    if (!b) return { empty: true };
    let atom;
    if (b[0] === '\\') {
      const m = b.match(/^\\(?:u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|c[a-zA-Z]|.)/s);
      atom = m ? m[0] : b.slice(0, 2);
    } else if (b[0] === '[') {
      let j = 1;
      if (b[j] === '^') j++;
      if (b[j] === ']') j++;
      while (j < b.length && b[j] !== ']') j += b[j] === '\\' ? 2 : 1;
      atom = b.slice(0, j + 1);
    } else if (b[0] === '(' || b[0] === '.') return { any: true };
    else atom = b[0];
    const rest = b.slice(atom.length);
    const empty = /^[?*]/.test(rest) || /^\{0[,\}]/.test(rest);
    return { atom, empty };
  };
  const atomTest = (atom, ch) => {
    try { return new RegExp('^(?:' + atom + ')$', 'i').test(ch); }
    catch { return true; }
  };
  // Overlap must be sound, not sampled: (\w|[b]) and ([ab]|[bc])
  // overlap only on 'b', which a fixed sample set missed, so repeated
  // groups froze despite the combinations cap. When one atom denotes
  // an enumerable character set, testing every character of that set
  // against both atoms decides overlap exactly. When neither side is
  // enumerable (escape classes, negated or huge classes), assume
  // overlap unless the pair is a known disjoint escape pair:
  // over-refusal is consistent with this checker.
  const atomChars = atom => {
    const chars = new Set();
    if (atom[0] === '[') {
      let i = 1, complete = true;
      if (atom[i] === '^') { complete = false; i++; }
      if (atom[i] === ']') { chars.add(']'); i++; }
      const readChar = () => {
        if (atom[i] === '\\') {
          const e = atom[i + 1] || '';
          i += 2;
          if ('dDsSwW'.includes(e) || /[0-9]/.test(e)) { complete = false; return null; }
          if (e === 'b') return '\b';
          if (e === 'c' && /[a-zA-Z]/.test(atom[i] || '')) {
            const ch = String.fromCharCode(atom[i].toUpperCase().charCodeAt(0) ^ 64);
            i++; return ch;
          }
          if (e === 'x' && /^[0-9a-fA-F]{2}/.test(atom.slice(i))) {
            const ch = String.fromCharCode(parseInt(atom.slice(i, i + 2), 16));
            i += 2; return ch;
          }
          if (e === 'u' && /^[0-9a-fA-F]{4}/.test(atom.slice(i))) {
            const ch = String.fromCharCode(parseInt(atom.slice(i, i + 4), 16));
            i += 4; return ch;
          }
          const lit = { n: '\n', r: '\r', t: '\t', f: '\f', v: '\v' }[e];
          return lit !== undefined ? lit : e;
        }
        return atom[i++];
      };
      while (i < atom.length - 1) {
        const lo = readChar();
        if (lo === null) continue;
        if (atom[i] === '-' && i < atom.length - 2) {
          i++;
          const hi = readChar();
          if (hi === null) { chars.add(lo); continue; }
          const loCp = lo.codePointAt(0), hiCp = hi.codePointAt(0);
          if (hiCp - loCp > 1024 || hiCp < loCp) {
            complete = false; chars.add(lo); chars.add(hi);
          } else for (let cp = loCp; cp <= hiCp; cp++) chars.add(String.fromCodePoint(cp));
        } else chars.add(lo);
      }
      return { chars, complete };
    }
    if (atom[0] === '\\') {
      const e = atom[1] || '';
      if ('dDsSwW'.includes(e) || /[0-9]/.test(e)) return { chars, complete: false };
      if (e === 'u' && atom.length === 6)
        return { chars: new Set([String.fromCharCode(parseInt(atom.slice(2), 16))]), complete: true };
      if (e === 'x' && atom.length === 4)
        return { chars: new Set([String.fromCharCode(parseInt(atom.slice(2), 16))]), complete: true };
      if (e === 'c' && atom.length === 3)
        return { chars: new Set([String.fromCharCode(atom[2].toUpperCase().charCodeAt(0) ^ 64)]), complete: true };
      const lit = { n: '\n', r: '\r', t: '\t', f: '\f', v: '\v' }[e];
      return { chars: new Set([lit !== undefined ? lit : e]), complete: true };
    }
    return { chars: new Set([atom]), complete: true };
  };
  const overlaps = (a, b) => {
    if (a.empty || b.empty || a.any || b.any) return true;
    if (['\\b', '\\B', '^', '$'].includes(a.atom) ||
        ['\\b', '\\B', '^', '$'].includes(b.atom)) return true;
    const ca = atomChars(a.atom), cb = atomChars(b.atom);
    if (!ca.complete && !cb.complete) {
      const disjoint = ['Dd', 'DW', 'ds', 'Ss', 'sw', 'Ww'];
      const pair = [a.atom, b.atom]
        .map(x => x[0] === '\\' ? x[1] : '').sort().join('');
      return !disjoint.includes(pair);
    }
    const candidates = new Set([...ca.chars, ...cb.chars, ...'aAzZ09_ \t!@#éß']);
    for (const ch of candidates)
      if (atomTest(a.atom, ch) && atomTest(b.atom, ch)) return true;
    return false;
  };
  const branchQuantified = branch => {
    let cls = false;
    for (let i = 0; i < branch.length; i++) {
      const ch = branch[i];
      if (ch === '\\') { i++; continue; }
      if (cls) { if (ch === ']') cls = false; continue; }
      if (ch === '[') { cls = true; continue; }
      if (ch === '*' || ch === '+' || ch === '?') return true;
      if (ch === '{' && /^\{\d+(,\d*)?\}/.test(branch.slice(i))) return true;
    }
    return false;
  };
  let count = 0, quantified = false, combinations = 1;
  for (const branches of groups) {
    const infos = branches.map(firstAtom);
    let ambiguous = false;
    for (let i = 0; i < infos.length && !ambiguous; i++)
      for (let j = i + 1; j < infos.length; j++)
        if (overlaps(infos[i], infos[j])) { ambiguous = true; break; }
    if (!ambiguous) continue;
    count++;
    // Only branches that overlap another branch multiply the search;
    // disjoint branches in the same group are tried once each.
    let multiplicity = 0;
    for (let i = 0; i < infos.length; i++)
      if (infos.some((info, j) => j !== i && overlaps(infos[i], info))) multiplicity++;
    combinations = Math.min(combinations * Math.max(multiplicity, 2), 65);
    if (branches.some(branchQuantified)) quantified = true;
  }
  return { count, quantified, combinations };
}
function safeHighlightRegex(pattern) {
  const p = String(pattern || '');
  if (!p || p.length > 200 || /\\[1-9]/.test(p) || /\\k</.test(p) || /\(\?<?[=!]/.test(p) ||
      hasUnsafeQuantifiedGroup(p) || countUnboundedWildcards(p) > 1 ||
      hasAdjacentQuantifiers(p) ||
      (() => { const amb = countAmbiguousAlternations(p);
        return amb.count > 6 || amb.combinations > 64 || (amb.quantified && amb.count > 1); })()) return null;
  try { return new RegExp(p, 'gi'); } catch { return null; }
}
function highlightRanges(text, search, mode) {
  const ranges = [];
  if (mode === 'regex') {
    const re = safeHighlightRegex(search);
    if (!re) return ranges;
    let m;
    while (ranges.length < 50 && (m = re.exec(text)) !== null) {
      // Zero-length matches highlight nothing; appending the text before
      // each one duplicated the line ('x*' on 'abc' rendered 'aababc').
      if (m[0].length) ranges.push([m.index, m.index + m[0].length]);
      else re.lastIndex++;
      if (re.lastIndex > text.length) break;
    }
    return ranges;
  }
  const needle = String(search).toLowerCase();
  if (!needle) return ranges;
  // Lowercasing can change length ('İ' -> 'i̇'), so map lowercased
  // offsets back to original offsets instead of slicing by them.
  let hay = '';
  const originStart = [], originEnd = [];
  for (let i = 0; i < text.length;) {
    const ch = String.fromCodePoint(text.codePointAt(i));
    const lower = ch.toLowerCase();
    for (let k = 0; k < lower.length; k++) {
      originStart.push(i); originEnd.push(i + ch.length);
    }
    hay += lower;
    i += ch.length;
  }
  let from = 0;
  while (ranges.length < 50) {
    const j = hay.indexOf(needle, from);
    if (j < 0) break;
    const range = [originStart[j], originEnd[j + needle.length - 1]];
    const last = ranges[ranges.length - 1];
    if (!last || range[0] >= last[1]) ranges.push(range);
    from = j + needle.length;
  }
  return ranges;
}
function appendHighlighted(parent, text, search, mode) {
  if (!search) { parent.appendChild(document.createTextNode(text)); return; }
  let i = 0;
  for (const [a, b] of highlightRanges(text, search, mode)) {
    if (a > i) parent.appendChild(document.createTextNode(text.slice(i, a)));
    parent.appendChild(el('mark', '', text.slice(a, b)));
    i = b;
  }
  if (i < text.length) parent.appendChild(document.createTextNode(text.slice(i)));
}

function bookmarkKeyOf(e) {
  const msg = String(e.message || '');
  let h1 = 0x811c9dc5, h2 = 5381;
  for (let i = 0; i < msg.length; i++) {
    const c = msg.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = (Math.imul(h2, 33) ^ c) >>> 0;
  }
  return [e.at || 0, e.unit || '', e.pid || 0, msg.length,
    h1.toString(36), h2.toString(36)].join('|');
}
function isBookmarked(e) {
  const k = bookmarkKeyOf(e);
  return state.data.bookmarks.some(b => b.key === k);
}

function entryNode(e, search, mode) {
  const row = el('div', 'entry p' + e.priority);
  row.appendChild(el('span', 'when', fmtTime(e.at)));
  row.appendChild(el('span', 'badge', PRIORITIES[e.priority] || 'info'));
  row.appendChild(el('span', 'unit', e.unit ? (e.pid ? `${e.unit}[${e.pid}]` : e.unit) : '—'));
  const msg = el('span', 'msg');
  appendHighlighted(msg, e.message, search, mode);
  row.appendChild(msg);
  const copy = el('button', 'copy-btn', 'Copy');
  copy.setAttribute('aria-label', 'Copy this log line');
  copy.addEventListener('click', async ev => {
    ev.stopPropagation();
    try {
      await navigator.clipboard.writeText(lineText(e));
      copy.textContent = 'Copied';
    } catch { copy.textContent = 'Copy failed'; }
    setTimeout(() => { copy.textContent = 'Copy'; }, 1200);
  });
  row.appendChild(copy);
  const star = el('button', 'copy-btn star-btn', isBookmarked(e) ? '★' : '☆');
  star.setAttribute('aria-label', isBookmarked(e) ? 'Remove bookmark' : 'Bookmark this entry');
  star.setAttribute('aria-pressed', String(isBookmarked(e)));
  star.addEventListener('click', async ev => {
    ev.stopPropagation();
    await toggleBookmark(e);
    const now = isBookmarked(e);
    star.textContent = now ? '★' : '☆';
    star.setAttribute('aria-pressed', String(now));
    star.setAttribute('aria-label', now ? 'Remove bookmark' : 'Bookmark this entry');
  });
  row.appendChild(star);
  row.addEventListener('click', () => openDetail(e));
  // Keyboard: the row itself opens the detail (click-only rows made the
  // detail unreachable without a mouse).
  row.tabIndex = 0;
  row.setAttribute('role', 'button');
  row.setAttribute('aria-label', 'Open entry detail: ' + e.message.slice(0, 80));
  row.addEventListener('keydown', ev => {
    if (ev.target !== row) return; // Copy/star buttons keep their own keys
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      openDetail(e);
    }
  });
  return row;
}
function lineText(e) {
  return `${e.at ? new Date(e.at).toISOString() : '-'} ${PRIORITIES[e.priority]} ${e.unit || '-'}${e.pid ? '[' + e.pid + ']' : ''}: ${e.message}`;
}

function renderEntries(reset) {
  const box = $('entries');
  if (reset) { box.textContent = ''; state.rendered = 0; }
  if (!state.entries.length) {
    box.appendChild(el('p', 'empty', 'No entries matched. Try a wider time range, a higher priority limit, or check the permission note above.'));
  }
  const frag = document.createDocumentFragment();
  const end = Math.min(state.entries.length, state.rendered + RENDER_PAGE);
  for (let i = state.rendered; i < end; i++) frag.appendChild(entryNode(state.entries[i], state.search, state.searchMode));
  box.appendChild(frag);
  state.rendered = end;
  $('entryCount').textContent = state.entries.length
    ? `Showing ${state.rendered} of ${state.entries.length} entries (rendering is capped for smoothness)`
    : '';
  $('showMore').hidden = state.rendered >= state.entries.length;
}

function currentQuery(bootOverride) {
  const range = $('qRange').value;
  const q = {
    scope: $('qScope').value,
    priorityMax: $('qPriority').value === '' ? null : Number($('qPriority').value),
    unit: $('qUnit').value.trim(),
    range, lines: Number($('qLines').value),
    search: $('qSearch').value.trim(), searchMode: $('qSearchMode').value, kernel: state.kernel,
  };
  if (bootOverride) { q.boot = bootOverride; q.range = 'boot'; }
  if (range === 'custom') {
    q.since = $('qSince').value ? new Date($('qSince').value).getTime() : NaN;
    q.until = $('qUntil').value ? new Date($('qUntil').value).getTime() : NaN;
  }
  return q;
}

let queryRunning = false;
async function runQuery(bootOverride) {
  if (queryRunning) return false; // one renderer query at a time; main also claims
  queryRunning = true;
  const q = currentQuery(bootOverride);
  $('queryBtn').disabled = true; $('cancelBtn').disabled = false;
  $('queryStatus').textContent = 'Querying journal…';
  $('queryHint').hidden = true;
  const t0 = performance.now();
  try {
    const r = await window.logForge.query(q);
    if (!r.ok) { $('queryStatus').textContent = r.error; return false; }
    state.entries = r.entries; state.search = q.search; state.searchMode = q.searchMode;
    renderEntries(true);
    const ms = Math.round(performance.now() - t0);
    $('queryStatus').textContent = (r.cancelled
      ? `Query cancelled — showing ${r.entries.length} partial entries`
      : r.code !== 0
        ? `Query incomplete (journalctl exit ${r.code}) — showing ${r.entries.length} entries`
        : `${r.entries.length} entries in ${ms} ms`) +
      (r.truncated ? ' · output truncated at safety cap' : '') +
      (r.regexTimedOut ? ` · regex scan stopped at time budget after ${r.regexScanned} of ${r.regexTotal} entries (partial results)` : '') +
      (r.bad ? ` · ${r.bad} unreadable lines skipped` : '') +
      (q.searchMode === 'regex' && r.fetched >= r.linesCap
        ? ` · regex searched the newest ${r.fetched} fetched entries only; raise Max lines for older matches` : '') +
      (bootOverride ? ` · boot ${String(bootOverride).slice(0, 8)}…` : '');
    if (r.hint) { $('queryHint').textContent = r.hint; $('queryHint').hidden = false; }
    else if (r.stderr) { $('queryHint').textContent = r.stderr; $('queryHint').hidden = false; }
    return true;
  } catch (e) {
    $('queryStatus').textContent = 'Query failed: ' + String(e && e.message || e);
    return false;
  } finally {
    queryRunning = false;
    $('queryBtn').disabled = false; $('cancelBtn').disabled = true;
  }
}

/* ---------- navigation ---------- */
const VIEWS = ['journal', 'follow', 'kernel', 'failed', 'boots', 'files', 'stats', 'guide', 'settings', 'pro'];
function settingsDirty() {
  if (!state.settings) return false;
  const s = state.settings;
  return Number($('sFont').value) !== s.fontSize ||
    Number($('sLines').value) !== s.lines ||
    $('sScope').value !== s.scope ||
    $('sWrap').checked !== s.wrap ||
    $('sMotion').checked !== s.reducedMotion ||
    $('sScroll').checked !== s.autoscroll;
}
let navigating = false;
async function showView(view, push = true) {
  if (navigating) return false;
  navigating = true;
  try { return await showViewNow(view, push); }
  finally { navigating = false; }
}
async function showViewNow(view, push = true) {
  if (view !== state.view && state.view === 'follow' && (state.followRunning || followStarting)) {
    const ok = await backLawConfirm({
      title: 'Stop live follow and leave?',
      body: 'Live follow mode is running. Leaving this screen will stop following new journal entries.',
      keepLabel: 'Stay and keep following', discardLabel: 'Stop follow and leave',
    });
    if (!ok) return false;
    await stopFollow();
  } else if (view !== state.view && state.view === 'settings' && settingsDirty()) {
    const ok = await backLawConfirm({
      title: 'Discard unsaved settings?',
      body: 'LogForge settings have unsaved changes. Discard them and leave, or keep editing?',
      keepLabel: 'Keep editing', discardLabel: 'Discard changes',
    });
    if (!ok) return false;
    applySettings(state.settings);
  }
  const prevView = state.view;
  if (push && state.view !== view) state.history.push(state.view);
  state.view = view;
  state.kernel = view === 'kernel';
  const section = view === 'kernel' ? 'journal' : view;
  for (const v of ['journal', 'follow', 'failed', 'boots', 'files', 'stats', 'guide', 'settings', 'pro']) {
    $('view-' + v).hidden = v !== section;
  }
  document.querySelectorAll('.nav-item').forEach(b =>
    b.classList.toggle('active', b.dataset.view === view));
  $('journalTitle').textContent = state.kernel ? 'Kernel messages' : 'Journal';
  $('backBtn').hidden = state.history.length === 0;
  closeDrawer();
  if (view === 'kernel' && !state.suppressAutoQuery) runQuery();
  // Journal and Kernel share one section/entries list: returning to Journal
  // from Kernel must re-query, or kernel entries sit under the Journal title.
  if (view === 'journal' && prevView === 'kernel' && !state.suppressAutoQuery) runQuery();
  if (view === 'failed') loadFailed();
  if (view === 'boots') loadBoots();
  if (view === 'files') loadFiles();
  if (view === 'stats') loadStats();
  return true;
}
function openDrawer() {
  $('drawer').hidden = false; $('scrim').hidden = false;
  $('hamburger').setAttribute('aria-expanded', 'true');
  const first = $('drawer').querySelector('.nav-item');
  if (first) first.focus();
}
function closeDrawer() {
  const wasOpen = !$('drawer').hidden;
  const focusInside = $('drawer').contains(document.activeElement);
  $('drawer').hidden = true; $('scrim').hidden = true;
  $('hamburger').setAttribute('aria-expanded', 'false');
  // Never leave focus on a hidden nav item.
  if (wasOpen && focusInside) $('hamburger').focus();
}

/* ---------- follow ---------- */
function followStatus(text) { $('followStatus').textContent = text; }
let followStarting = false;
let followCancelStart = false;
let followQueued = [];   // batches/alerts/ended that arrived during start
async function startFollow() {
  if (followStarting || state.followRunning) return;
  followStarting = true;
  followCancelStart = false;
  followQueued = [];
  $('followStart').disabled = true;
  $('followStop').disabled = false; // stopping a start in flight must work
  try { await startFollowNow(); }
  finally {
    followStarting = false;
    followQueued = [];
    if (!state.followRunning) {
      $('followStart').disabled = false;
      $('followPause').disabled = true; $('followStop').disabled = true;
    }
  }
}
async function startFollowNow() {
  const q = { scope: $('fScope').value,
    priorityMax: $('fPriority').value === '' ? null : Number($('fPriority').value),
    unit: $('fUnit').value.trim(), search: $('fSearch').value.trim(),
    searchMode: $('fSearchMode').value, lines: 1000 };
  // Reset before the await: batches for the new session can arrive while
  // the start call is in flight, and clearing after it lost them (or, for
  // an instantly-dying child, the ended event was ignored and the UI
  // claimed to be following a dead process).
  state.followId = null; state.followPaused = false; state.followDroppedLocal = 0;
  state.followEntries = []; state.followDropped = 0;
  state.followDroppedMain = 0; state.followDroppedBase = 0;
  state.followSearch = q.search; state.followSearchMode = q.searchMode;
  state.alertSuppressed = 0; state.alertUnevaluated = 0;
  $('followEntries').textContent = ''; $('followCount').textContent = '';
  followStatus('Starting follow…');
  let r;
  try { r = await window.logForge.followStart(q); }
  catch (e) { followStatus('Could not start follow: ' + String(e && e.message || e)); return; }
  if (!r.ok) { followStatus(r.error); return; }
  state.followId = r.id;
  if (followCancelStart) {
    state.followId = null;
    try { await window.logForge.followStop(); } catch { /* already gone */ }
    followStatus('Stopped. No follow process is running.');
    return;
  }
  const queued = followQueued.filter(m => m.data && m.data.id === r.id);
  if (queued.some(m => m.kind === 'ended')) {
    state.followId = null;
    followStatus('Follow process ended.');
    return;
  }
  state.followRunning = true;
  $('followStart').disabled = true; $('followPause').disabled = false; $('followStop').disabled = false;
  $('followPause').textContent = 'Pause'; $('followPause').setAttribute('aria-pressed', 'false');
  followStatus('Following new journal entries…');
  for (const m of queued) {
    if (m.kind === 'batch') onFollowBatch(m.data);
    else if (m.kind === 'alerts') onFollowAlerts(m.data);
  }
}
async function stopFollow() {
  if (followStarting) { followCancelStart = true; return; }
  state.followId = null; // late batches from the old session are dropped
  try { await window.logForge.followStop(); } catch { /* main also stops it on close */ }
  state.followRunning = false; state.followPaused = false;
  $('followStart').disabled = false; $('followPause').disabled = true; $('followStop').disabled = true;
  followStatus('Stopped. No follow process is running.');
}
function onFollowBatch(data) {
  if (followStarting && state.followId == null) {
    followQueued.push({ kind: 'batch', data });
    return;
  }
  if (!data || data.id !== state.followId) return; // stale session
  const box = $('followEntries');
  if (!state.followEntries.length) box.textContent = '';
  for (const e of data.entries) state.followEntries.push(e);
  if (state.followEntries.length > FOLLOW_CAP) {
    state.followDroppedLocal += state.followEntries.length - FOLLOW_CAP;
    state.followEntries.splice(0, state.followEntries.length - FOLLOW_CAP);
  }
  state.followDroppedMain = data.dropped || 0;
  state.followDropped = Math.max(0, state.followDroppedMain - state.followDroppedBase) +
    state.followDroppedLocal;
  // Rebuild only the visible tail (capped) to keep rendering bounded.
  const visible = state.followEntries.slice(-RENDER_PAGE);
  const frag = document.createDocumentFragment();
  for (const e of visible) frag.appendChild(entryNode(e, state.followSearch, state.followSearchMode));
  box.textContent = ''; box.appendChild(frag);
  $('followCount').textContent =
    `${state.followEntries.length} buffered (cap ${FOLLOW_CAP}), showing last ${visible.length}` +
    (state.followDropped ? `, ${state.followDropped} oldest dropped` : '');
  if ($('followScroll').checked) box.scrollTop = box.scrollHeight;
}

/* ---------- failed / boots / files ---------- */
function simpleTable(headers, rows, onRow) {
  if (!rows.length) return el('p', 'muted', 'None.');
  const table = el('table');
  const thead = el('thead'); const hr = el('tr');
  headers.forEach(h => hr.appendChild(el('th', '', h)));
  thead.appendChild(hr); table.appendChild(thead);
  const tbody = el('tbody');
  rows.forEach(cells => {
    const tr = el('tr', onRow ? 'clickable' : '');
    cells.forEach(c => tr.appendChild(el('td', '', c)));
    if (onRow) {
      tr.addEventListener('click', () => onRow(cells));
      tr.tabIndex = 0;
      tr.setAttribute('role', 'button');
      tr.setAttribute('aria-label', 'Open ' + cells[0]);
      tr.addEventListener('keydown', ev => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          onRow(cells);
        }
      });
    }
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  return table;
}
async function loadFailed() {
  $('failedSystem').textContent = 'Loading…'; $('failedUser').textContent = '';
  let r;
  try { r = await window.logForge.failed(); }
  catch (e) { $('failedSystem').textContent = 'Failed to load: ' + String(e && e.message || e); return; }
  if (r.systemError) $('failedSystem').replaceChildren(el('p', 'hint', 'System manager unavailable: ' + r.systemError));
  const open = cells => { $('qUnit').value = cells[0]; $('qRange').value = 'boot'; showView('journal'); runQuery(); };
  if (!r.systemError) $('failedSystem').replaceChildren(simpleTable(['Unit', 'Load', 'Active', 'Sub', 'Description'],
    r.system.map(u => [u.unit, u.load, u.active, u.sub, u.description]), open));
  $('failedUser').replaceChildren(r.userError
    ? el('p', 'muted', 'User manager unavailable: ' + r.userError)
    : simpleTable(['Unit', 'Load', 'Active', 'Sub', 'Description'],
      r.user.map(u => [u.unit, u.load, u.active, u.sub, u.description]), open));
}
async function loadBoots() {
  $('bootsList').textContent = 'Loading…';
  let r;
  try { r = await window.logForge.boots(); }
  catch (e) { $('bootsList').textContent = 'Failed to load: ' + String(e && e.message || e); return; }
  $('bootsList').replaceChildren(simpleTable(['#', 'Boot ID', 'First entry', 'Last entry'],
    r.boots.map(b => [String(b.index), b.id, b.first, b.last]),
    cells => { void (async () => {
      if (await showView('journal')) { $('qRange').value = 'boot'; runQuery(cells[1]); }
    })(); }));
  if (r.error && !r.boots.length) $('bootsList').appendChild(el('p', 'hint', r.error));
  else if (r.hint) $('bootsList').appendChild(el('p', 'hint', r.hint));
}
async function loadFiles() {
  $('filesPanel').hidden = false; $('fileViewPanel').hidden = true;
  $('filesList').textContent = 'Loading…';
  let r;
  try { r = await window.logForge.files(); }
  catch (e) { $('filesList').textContent = 'Failed to load: ' + String(e && e.message || e); return; }
  const rows = r.files.map(f => [f.name, fmtBytes(f.size),
    f.symlink ? 'link' : 'file',
    !f.allowed ? 'refused (outside allowlist)' : f.readable ? 'readable' : 'not readable by your account']);
  $('filesList').replaceChildren(simpleTable(['File', 'Size', 'Type', 'Access'], rows,
    cells => openFile(cells[0])));
  if (!r.files.length) $('filesList').appendChild(el('p', 'muted', 'No allowlisted log files exist on this system.'));
}
async function openFile(name) {
  let r;
  try { r = await window.logForge.fileRead(name); }
  catch (e) { $('filesList').appendChild(el('p', 'hint', 'Failed to open: ' + String(e && e.message || e))); return; }
  if (!r.ok) { $('filesList').appendChild(el('p', 'hint', r.error)); return; }
  state.fileEntries = r.entries; state.fileRendered = 0;
  $('filesPanel').hidden = true; $('fileViewPanel').hidden = false;
  $('fileTitle').textContent = '/var/log/' + r.name;
  $('fileMeta').textContent = `${fmtBytes(r.size)} total · read last ${fmtBytes(r.tailBytes)}` +
    (r.truncatedHead ? ' (earlier content not read)' : '') + ` · ${r.entries.length} lines`;
  renderFile(true);
}
function renderFile(reset) {
  const needle = $('fileSearch').value.trim().toLowerCase();
  const list = needle
    ? state.fileEntries.filter(e => e.message.toLowerCase().includes(needle))
    : state.fileEntries;
  const box = $('fileEntries');
  if (reset) { box.textContent = ''; state.fileRendered = 0; }
  if (!list.length) box.appendChild(el('p', 'empty', 'No lines match.'));
  const frag = document.createDocumentFragment();
  const end = Math.min(list.length, state.fileRendered + RENDER_PAGE);
  for (let i = state.fileRendered; i < end; i++) frag.appendChild(entryNode(list[i], needle));
  box.appendChild(frag);
  state.fileRendered = end;
  $('fileShowMore').hidden = state.fileRendered >= list.length;
}

/* ---------- statistics ---------- */
function barRows(container, items, red) {
  container.textContent = '';
  const max = Math.max(1, ...items.map(i => i.count));
  for (const item of items) {
    const row = el('div', 'bar-row');
    row.appendChild(el('span', 'name', item.name));
    const track = el('div', 'bar-track');
    const fill = el('div', 'bar-fill' + (red && item.red ? ' red' : ''));
    fill.style.width = Math.round(100 * item.count / max) + '%';
    track.appendChild(fill); row.appendChild(track);
    row.appendChild(el('span', '', String(item.count)));
    container.appendChild(row);
  }
  if (!items.length) container.appendChild(el('p', 'muted', 'No data yet.'));
}
async function loadStats() {
  let r;
  try { r = await window.logForge.stats(); }
  catch (e) { $('statsNote').textContent = 'Statistics failed: ' + String(e && e.message || e); return; }
  const s = r.stats;
  $('statsNote').textContent = s.total
    ? `Statistics for the last journal query (${s.total} entries${r.search ? `, search “${r.search}”` : ''}). Engine: ${r.engine === 'rust' ? 'Rust helper' : 'JavaScript fallback'}.`
    : 'Run a journal query first; statistics describe that result set.';
  const cards = $('statsCards'); cards.textContent = '';
  [['Total entries', s.total], ['Errors (err and above)', s.errors],
   ['Warnings', s.byPriority[4]], ['Search matches', s.matches]].forEach(([lbl, num]) => {
    const c = el('div', 'card');
    c.appendChild(el('div', 'num', String(num)));
    c.appendChild(el('div', 'lbl', lbl));
    cards.appendChild(c);
  });
  barRows($('statsPriority'), PRIORITIES.map((name, i) =>
    ({ name: `${i} ${name}`, count: s.byPriority[i], red: i <= 3 })), true);
  barRows($('statsUnits'), s.topUnits.map(u => ({ name: u.unit, count: u.count })), false);
  drawHourChart(s.byHour);
  drawTimeline(r.timeline);
}
function drawTimeline(timeline) {
  const list = $('spikeList'); list.textContent = '';
  const canvas = $('statsTimeline');
  const buckets = timeline && Array.isArray(timeline.buckets) ? timeline.buckets : [];
  if (!buckets.length) {
    $('timelineNote').textContent = 'No timestamped entries in the last query, so no error-spike timeline can be drawn.';
    const ctx = canvas.getContext('2d'); ctx.clearRect(0, 0, canvas.width, canvas.height);
    return;
  }
  const bucketMin = Math.round(timeline.bucketMs / 60000 * 10) / 10;
  $('timelineNote').textContent =
    `Errors (err and above) per ${timeline.bucketMs < 60000 ? Math.round(timeline.bucketMs / 1000) + '-second' : bucketMin + '-minute'} bucket. ` +
    `Spike threshold: ${timeline.threshold} errors in one bucket.`;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 900, h = 140;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);
  const max = Math.max(1, ...buckets.map(b => b.errors));
  const bw = (w - 40) / buckets.length;
  ctx.font = '11px sans-serif';
  buckets.forEach((b, i) => {
    const bh = (h - 34) * b.errors / max;
    ctx.fillStyle = b.errors >= timeline.threshold && b.errors > 0 ? '#ff4d55' : '#e8b33c';
    ctx.fillRect(24 + i * bw + 1, h - 22 - bh, Math.max(2, bw - 2), bh);
  });
  ctx.fillStyle = '#b8ad97';
  ctx.fillText('max ' + max + ' errors/bucket', 24, 14);
  ctx.fillText(fmtTime(buckets[0].start), 24, h - 8);
  const spikes = timeline.spikes || [];
  if (!spikes.length) list.appendChild(el('p', 'muted', 'No error spikes above the threshold in this result set.'));
  for (const sp of spikes) {
    list.appendChild(el('p', 'hint',
      `Spike at ${fmtTime(sp.start)}: ${sp.errors} errors (${sp.total} entries in bucket).`));
  }
}
function drawHourChart(byHour) {
  const canvas = $('statsHour');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 900, h = 140;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);
  const max = Math.max(1, ...byHour);
  const bw = (w - 40) / 24;
  ctx.font = '11px sans-serif';
  byHour.forEach((v, i) => {
    const bh = (h - 34) * v / max;
    ctx.fillStyle = '#e8b33c';
    ctx.fillRect(24 + i * bw + 2, h - 22 - bh, Math.max(2, bw - 4), bh);
    if (i % 3 === 0) { ctx.fillStyle = '#b8ad97'; ctx.fillText(String(i), 24 + i * bw + 2, h - 8); }
  });
  ctx.fillStyle = '#b8ad97';
  ctx.fillText('max ' + max, 24, 14);
}

/* ---------- detail modal ---------- */
let detailReturnFocus = null;
function openDetail(e) {
  detailReturnFocus = document.activeElement;
  state.detail = e;
  const dl = $('detailBody'); dl.textContent = '';
  [['Time', e.at ? new Date(e.at).toLocaleString() : '—'],
   ['Priority', `${e.priority} (${PRIORITIES[e.priority]})`],
   ['Unit', e.unit || '—'], ['PID', e.pid ? String(e.pid) : '—'],
   ['Message', e.message]].forEach(([k, v]) => {
    dl.appendChild(el('dt', '', k)); dl.appendChild(el('dd', '', v));
  });
  $('detailStatus').textContent = '';
  $('detailModal').hidden = false;
  $('detailClose').focus();
}
function closeDetail() {
  if ($('detailModal').hidden) return;
  $('detailModal').hidden = true; state.detail = null;
  if (detailReturnFocus && detailReturnFocus.isConnected) detailReturnFocus.focus();
  detailReturnFocus = null;
}
// Keep Tab inside the modal while it is open (aria-modal must be true
// in behaviour, not only in markup).
document.addEventListener('keydown', e => {
  if (e.key !== 'Tab' || $('detailModal').hidden) return;
  const focusable = [...$('detailModal').querySelectorAll('button:not([disabled])')];
  if (!focusable.length) return;
  const first = focusable[0], last = focusable[focusable.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault(); last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault(); first.focus();
  } else if (!$('detailModal').contains(document.activeElement)) {
    e.preventDefault(); first.focus();
  }
});

/* ---------- presets, alert rules, bookmarks (persisted user data) ---------- */
function newId(prefix) {
  return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}
// Optimistic save with rollback: a failed write must not leave the screen
// showing presets/rules/bookmarks that are not on disk.
let saveDataChain = Promise.resolve();
function saveData(mutator, statusId) {
  // Serialize: two overlapping saves (rapid bookmark + preset) must not
  // both mutate the same snapshot and silently lose one update.
  const job = saveDataChain.then(() => saveDataNow(mutator, statusId));
  saveDataChain = job.catch(() => {});
  return job;
}
async function saveDataNow(mutator, statusId) {
  const prev = state.data;
  const next = JSON.parse(JSON.stringify(prev));
  mutator(next);
  state.data = next;
  renderDataPanels();
  let r;
  try { r = await window.logForge.dataSet(next); }
  catch (e) { r = { ok: false, error: String(e && e.message || e) }; }
  if (!r.ok) {
    state.data = prev;
    renderDataPanels();
    if (statusId) $(statusId).textContent = 'Not saved: ' + (r.error || 'unknown error');
    return false;
  }
  state.data = r.data;
  renderDataPanels();
  return true;
}
function renderDataPanels() {
  renderPresetOptions(); renderAlertRules(); renderBookmarks();
  $('alertNotify').checked = state.data.notifyAlerts !== false;
}
function allPresets() { return [...BUILTIN_PRESETS, ...state.data.presets]; }
function renderPresetOptions() {
  const sel = $('presetSelect');
  const keep = sel.value;
  sel.textContent = '';
  for (const p of allPresets()) {
    const o = el('option', '', p.name); o.value = p.id; sel.appendChild(o);
  }
  if (allPresets().some(p => p.id === keep)) sel.value = keep;
  const selected = allPresets().find(p => p.id === sel.value);
  $('presetDelete').disabled = !selected || selected.id.startsWith('builtin-');
}
async function applyPreset() {
  const p = allPresets().find(x => x.id === $('presetSelect').value);
  if (!p) return;
  const target = p.kernel ? 'kernel' : 'journal';
  if (state.view !== target) {
    state.suppressAutoQuery = true;
    let moved = false;
    try { moved = await showView(target); }
    finally { state.suppressAutoQuery = false; }
    if (!moved) {
      $('presetStatus').textContent = `Preset “${p.name}” was not applied.`;
      return;
    }
  }
  $('qScope').value = p.scope || 'all';
  $('qPriority').value = p.priorityMax == null ? '' : String(p.priorityMax);
  $('qUnit').value = p.unit || '';
  $('qRange').value = p.range || 'boot';
  $('qLines').value = String(p.lines || 1000);
  $('qSearch').value = p.search || '';
  $('qSearchMode').value = p.searchMode === 'regex' ? 'regex' : 'literal';
  const custom = p.range === 'custom';
  $('sinceWrap').hidden = !custom; $('untilWrap').hidden = !custom;
  if (custom && p.since && p.until) {
    const toLocal = ms => {
      const d = new Date(ms), pad = n => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };
    $('qSince').value = toLocal(p.since); $('qUntil').value = toLocal(p.until);
  }
  state.kernel = !!p.kernel;
  // Claim success only if this preset's query actually ran: while another
  // query is in flight runQuery drops the call, and the old entries would
  // otherwise sit under an "Applied" label they do not belong to.
  const ran = await runQuery();
  $('presetStatus').textContent = ran
    ? `Applied preset “${p.name}”.`
    : `Preset “${p.name}” loaded into the controls, but its query did not run — see the query status, then press Query.`;
}
async function savePreset() {
  const name = $('presetName').value.trim();
  if (!name) { $('presetStatus').textContent = 'Enter a preset name first.'; return; }
  if (BUILTIN_PRESETS.some(p => p.name.toLowerCase() === name.toLowerCase())) {
    $('presetStatus').textContent = 'That name belongs to a built-in preset; choose another name.';
    return;
  }
  const q = currentQuery();
  let savedId = null;
  const ok = await saveData(next => {
    const existing = next.presets.findIndex(x => x.name.toLowerCase() === name.toLowerCase());
    savedId = existing >= 0 ? next.presets[existing].id : newId('preset');
    const preset = { ...q, id: savedId, name };
    if (existing >= 0) next.presets[existing] = preset; else next.presets.push(preset);
  }, 'presetStatus');
  if (ok) {
    $('presetName').value = '';
    // The stored name is sanitized and capped at 60 chars; report that
    // name, not the raw input, so success never names a preset that
    // does not exist under that name.
    const saved = state.data.presets.find(x => x.id === savedId);
    if (saved) $('presetSelect').value = saved.id;
    renderPresetOptions();
    $('presetStatus').textContent = saved
      ? `Saved preset “${saved.name}”.`
      : 'Preset save reported success but no preset is stored.';
  }
}
async function deletePreset() {
  const id = $('presetSelect').value;
  const p = state.data.presets.find(x => x.id === id);
  if (!p) { $('presetStatus').textContent = 'Built-in presets cannot be deleted.'; return; }
  if (await saveData(next => { next.presets = next.presets.filter(x => x.id !== id); }, 'presetStatus'))
    $('presetStatus').textContent = `Deleted preset “${p.name}”.`;
}
function renderAlertRules() {
  const box = $('alertRuleList'); box.textContent = '';
  if (!state.data.alertRules.length) {
    box.appendChild(el('p', 'muted', 'No alert rules yet. Add one above; it applies to follow mode.'));
    return;
  }
  for (const r of state.data.alertRules) {
    const row = el('div', 'rule-row');
    const toggle = el('input'); toggle.type = 'checkbox'; toggle.checked = r.enabled !== false;
    toggle.setAttribute('aria-label', 'Enable alert rule ' + r.name);
    toggle.addEventListener('change', () => saveData(next => {
      const rule = next.alertRules.find(x => x.id === r.id);
      if (rule) rule.enabled = toggle.checked;
    }, 'alertStatus'));
    row.appendChild(toggle);
    row.appendChild(el('span', 'rule-name', r.name));
    row.appendChild(el('span', 'muted',
      `${r.mode}: “${r.pattern}”` +
      (r.priorityMax != null ? ` · priority ≤ ${r.priorityMax}` : '') +
      (r.unit ? ` · unit contains “${r.unit}”` : '') +
      ` · cooldown ${r.cooldownSec}s`));
    const del = el('button', 'btn ghost small', 'Delete');
    del.addEventListener('click', async () => {
      if (await saveData(next => { next.alertRules = next.alertRules.filter(x => x.id !== r.id); }, 'alertStatus'))
        $('alertStatus').textContent = `Deleted alert rule “${r.name}”.`;
    });
    row.appendChild(del);
    box.appendChild(row);
  }
}
async function addAlertRule() {
  const rule = {
    id: newId('rule'), name: $('aName').value.trim(), pattern: $('aPattern').value.trim(),
    mode: $('aMode').value,
    priorityMax: $('aPriority').value === '' ? null : Number($('aPriority').value),
    unit: $('aUnit').value.trim(), cooldownSec: Number($('aCooldown').value), enabled: true,
  };
  if (!rule.name || !rule.pattern) {
    $('alertStatus').textContent = 'Enter a rule name and a pattern first.'; return;
  }
  if (await saveData(next => { next.alertRules.push(rule); }, 'alertStatus')) {
    $('aName').value = ''; $('aPattern').value = ''; $('aUnit').value = '';
    $('alertStatus').textContent = `Added alert rule “${rule.name}”.`;
  }
}
function onFollowAlerts(data) {
  if (followStarting && state.followId == null) {
    followQueued.push({ kind: 'alerts', data });
    return;
  }
  if (!data || data.id !== state.followId) return; // stale session
  state.alertSuppressed = data.suppressed || 0;
  state.alertUnevaluated = data.unevaluated || 0;
  for (const a of data.alerts || []) state.alertHistory.unshift(a);
  state.alertHistory = state.alertHistory.slice(0, 100);
  const box = $('alertHistory'); box.textContent = '';
  if (state.alertSuppressed)
    box.appendChild(el('p', 'muted',
      `${state.alertSuppressed} further match(es) suppressed by cooldown / rate limit this follow session.`));
  if (state.alertUnevaluated)
    box.appendChild(el('p', 'muted',
      `${state.alertUnevaluated} entr(ies) were not evaluated against alert rules (evaluation time budget).`));
  for (const a of state.alertHistory) {
    box.appendChild(el('p', 'hint',
      `${fmtTime(a.firedAt)} · ${a.ruleName}: ${a.priorityName}${a.unit ? ' ' + a.unit : ''} — ${a.message}`));
  }
}
function renderBookmarks() {
  const box = $('bookmarkList'); box.textContent = '';
  $('bookmarkCount').textContent = state.data.bookmarks.length
    ? `${state.data.bookmarks.length} bookmark(s)` : '';
  if (!state.data.bookmarks.length) {
    box.appendChild(el('p', 'muted', 'No bookmarks yet.'));
    return;
  }
  for (const b of state.data.bookmarks) {
    const row = el('div', 'rule-row');
    row.appendChild(el('span', 'muted', fmtTime(b.at)));
    row.appendChild(el('span', 'badge', PRIORITIES[b.priority] || 'info'));
    row.appendChild(el('span', 'bookmark-msg', (b.unit ? b.unit + ': ' : '') + b.message));
    const open = el('button', 'btn ghost small', 'Open');
    open.addEventListener('click', () => openDetail(b));
    const del = el('button', 'btn ghost small', 'Remove');
    del.addEventListener('click', () => toggleBookmark(b));
    row.append(open, del);
    box.appendChild(row);
  }
}
async function toggleBookmark(e) {
  const key = bookmarkKeyOf(e);
  const exists = state.data.bookmarks.some(b => b.key === key);
  const ok = await saveData(next => {
    if (exists) next.bookmarks = next.bookmarks.filter(b => b.key !== key);
    else next.bookmarks.unshift({ at: e.at, priority: e.priority, unit: e.unit || '',
      pid: e.pid || null, message: e.message, note: '' });
  }, 'bookmarkStatus');
  const msg = ok ? (exists ? 'Bookmark removed.' : 'Bookmarked.')
    : 'Bookmark was not saved (see the Bookmarks panel).';
  $('bookmarkStatus').textContent = msg;
  if (state.view === 'follow') followStatus(msg);
  else if (state.view === 'files') $('fileMeta').textContent = msg;
  return ok;
}

/* ---------- settings / init ---------- */
function applySettings(s, resetQueryDefaults = false) {
  state.settings = s;
  document.documentElement.style.setProperty('--log-font', s.fontSize + 'px');
  document.body.classList.toggle('reduced-motion', s.reducedMotion);
  $('entries').classList.toggle('wrap', s.wrap);
  $('followEntries').classList.toggle('wrap', s.wrap);
  $('fileEntries').classList.toggle('wrap', s.wrap);
  $('wrapBtn').textContent = 'Wrap: ' + (s.wrap ? 'on' : 'off');
  $('wrapBtn').setAttribute('aria-pressed', String(s.wrap));
  if (resetQueryDefaults) {
    $('qLines').value = String(s.lines); $('qScope').value = s.scope;
    $('fScope').value = s.scope; $('followScroll').checked = s.autoscroll;
  }
  $('sFont').value = String(s.fontSize); $('sLines').value = String(s.lines);
  $('sScope').value = s.scope; $('sWrap').checked = s.wrap;
  $('sMotion').checked = s.reducedMotion; $('sScroll').checked = s.autoscroll;
}

async function init() {
  let s;
  try { s = await window.logForge.settingsGet(); }
  catch { s = { fontSize: 14, wrap: true, lines: 1000, scope: 'all',
    reducedMotion: false, autoscroll: true }; }
  applySettings(s, true);
  try { state.data = await window.logForge.dataGet(); } catch { /* defaults stay */ }
  renderDataPanels();
  const guide = $('guideBody');
  for (const [title, body] of (window.LF_GUIDE || [])) {
    const item = el('div', 'guide-item');
    item.appendChild(el('h3', '', title));
    item.appendChild(el('p', '', body));
    guide.appendChild(item);
  }
  try {
    const info = await window.logForge.sysinfo();
    $('sysChip').textContent = `${info.hostname} · ${info.user}` +
      (info.diskUsage ? ` · journal ${info.diskUsage.replace(/^Archived and active journals take up /, '').replace(/ in the file system\.$/, '')}` : '');
    $('engineNote').textContent = 'Statistics engine: ' + (info.engine === 'rust' ? 'Rust helper' : 'JavaScript fallback');
    if (!info.likelySystemJournalAccess) {
      $('queryHint').textContent = 'Your account is not in the systemd-journal or adm group, so system journal entries may be limited. LogForge shows only what your account may read and never asks for administrator rights.';
      $('queryHint').hidden = false;
    }
  } catch { $('sysChip').textContent = 'System information unavailable'; }
  try {
    const r = await window.logForge.units();
    const dl = $('unitList');
    for (const u of r.units) { const o = el('option'); o.value = u; dl.appendChild(o); }
  } catch {}
  showView('journal', false);
  runQuery();
}

$('hamburger').addEventListener('click', () => $('drawer').hidden ? openDrawer() : closeDrawer());
$('scrim').addEventListener('click', closeDrawer);
document.querySelectorAll('.nav-item').forEach(b =>
  b.addEventListener('click', () => showView(b.dataset.view)));
$('backBtn').addEventListener('click', async () => {
  const prev = state.history[state.history.length - 1];
  if (prev && await showView(prev, false)) state.history.pop();
  $('backBtn').hidden = state.history.length === 0;
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closeDrawer(); closeDetail(); }
});
$('queryBtn').addEventListener('click', () => runQuery());
$('cancelBtn').addEventListener('click', async () => {
  if (!queryRunning) return;
  let r;
  try { r = await window.logForge.cancel(); } catch { return; }
  if (r && r.cancelled) $('queryStatus').textContent = 'Cancelling query…';
});
$('qSearch').addEventListener('keydown', e => { if (e.key === 'Enter') runQuery(); });
$('qUnit').addEventListener('keydown', e => { if (e.key === 'Enter') runQuery(); });
$('qRange').addEventListener('change', () => {
  const custom = $('qRange').value === 'custom';
  $('sinceWrap').hidden = !custom; $('untilWrap').hidden = !custom;
});
$('showMore').addEventListener('click', () => renderEntries(false));
$('wrapBtn').addEventListener('click', async () => {
  if (!state.settings || $('wrapBtn').disabled) return;
  const prev = state.settings.wrap;
  const wrap = !prev;
  const paint = value => {
    for (const id of ['entries', 'followEntries', 'fileEntries']) $(id).classList.toggle('wrap', value);
    $('wrapBtn').textContent = 'Wrap: ' + (value ? 'on' : 'off');
    $('wrapBtn').setAttribute('aria-pressed', String(value));
    $('sWrap').checked = value;
  };
  paint(wrap);
  $('wrapBtn').disabled = true;
  try {
    const r = await window.logForge.settingsSet({ ...state.settings, wrap });
    if (!r.ok) throw new Error(r.error || 'unknown error');
    state.settings = r.settings; // persisted: survives restart, not dirty
  } catch (e) {
    paint(prev);
    $('queryStatus').textContent = 'Could not save wrap setting: ' + String(e && e.message || e);
  } finally { $('wrapBtn').disabled = false; }
});
async function doExport(kind) {
  if (!state.entries.length) { $('queryStatus').textContent = 'Nothing to export yet. Run a query first.'; return; }
  let r;
  try { r = await window.logForge.exportEntries(kind, state.entries); }
  catch (e) { $('queryStatus').textContent = 'Export failed: ' + String(e && e.message || e); return; }
  $('queryStatus').textContent = r.ok ? `Exported ${r.count} entries to ${r.filePath}` +
      (r.truncated ? ' (export truncated at 20000 entries)' : '')
    : r.canceled ? 'Export cancelled.' : 'Export failed: ' + (r.error || 'unknown error');
}
$('exportTxt').addEventListener('click', () => doExport('txt'));
$('presetApply').addEventListener('click', applyPreset);
$('presetSave').addEventListener('click', savePreset);
$('presetDelete').addEventListener('click', deletePreset);
$('presetSelect').addEventListener('change', renderPresetOptions);
$('alertAdd').addEventListener('click', addAlertRule);
$('alertNotify').addEventListener('change', () =>
  saveData(next => { next.notifyAlerts = $('alertNotify').checked; }, 'alertStatus'));
if (window.logForge.onFollowAlerts) window.logForge.onFollowAlerts(onFollowAlerts);
$('exportJson').addEventListener('click', () => doExport('json'));
$('exportCsv').addEventListener('click', () => doExport('csv'));
$('exportSummary').addEventListener('click', () => doExport('summary'));

$('followStart').addEventListener('click', startFollow);
$('followStop').addEventListener('click', stopFollow);
$('followPause').addEventListener('click', async () => {
  let r;
  try { r = await window.logForge.followPause(!state.followPaused); }
  catch (e) { followStatus('Pause failed: ' + String(e && e.message || e)); return; }
  if (!r.ok) { followStatus(r.error); return; }
  if (r.id !== state.followId) return; // session changed mid-pause
  state.followPaused = r.paused;
  $('followPause').textContent = r.paused ? 'Resume' : 'Pause';
  $('followPause').setAttribute('aria-pressed', String(r.paused));
  followStatus(r.paused
    ? `Paused. New entries keep collecting into the bounded buffer (${r.buffered} buffered, ${r.dropped} dropped).`
    : 'Following new journal entries…');
});
$('followClear').addEventListener('click', () => {
  state.followEntries = []; state.followDropped = 0; state.followDroppedLocal = 0;
  state.followDroppedBase = state.followDroppedMain;
  $('followEntries').textContent = '';
  $('followCount').textContent = '';
});
window.logForge.onFollowBatch(onFollowBatch);
window.logForge.onFollowEnded(data => {
  if (followStarting && state.followId == null) {
    followQueued.push({ kind: 'ended', data });
    return;
  }
  if (!data || data.id !== state.followId) return; // stale session
  state.followId = null;
  if (state.followRunning) { state.followRunning = false;
    $('followStart').disabled = false; $('followPause').disabled = true; $('followStop').disabled = true;
    followStatus('Follow process ended.'); }
});

$('failedRefresh').addEventListener('click', loadFailed);
$('bootsRefresh').addEventListener('click', loadBoots);
$('filesRefresh').addEventListener('click', loadFiles);
$('fileBack').addEventListener('click', () => {
  $('fileViewPanel').hidden = true; $('filesPanel').hidden = false;
});
$('fileSearch').addEventListener('input', () => renderFile(true));
$('fileShowMore').addEventListener('click', () => renderFile(false));
$('statsRefresh').addEventListener('click', loadStats);
$('settingsSave').addEventListener('click', async () => {
  let r;
  try {
    r = await window.logForge.settingsSet({
      fontSize: Number($('sFont').value), lines: Number($('sLines').value),
      scope: $('sScope').value, wrap: $('sWrap').checked,
      reducedMotion: $('sMotion').checked, autoscroll: $('sScroll').checked,
    });
  } catch (e) { $('settingsStatus').textContent = 'Save failed: ' + String(e && e.message || e); return; }
  if (!r.ok) { $('settingsStatus').textContent = r.error; return; }
  applySettings(r.settings);
  $('settingsStatus').textContent = 'Saved.';
});
$('detailClose').addEventListener('click', closeDetail);
$('detailModal').addEventListener('click', e => { if (e.target === $('detailModal')) closeDetail(); });
$('detailCopy').addEventListener('click', async () => {
  if (!state.detail) return;
  try {
    await navigator.clipboard.writeText(lineText(state.detail));
    $('detailStatus').textContent = 'Copied.';
  } catch { $('detailStatus').textContent = 'Copy failed.'; }
});
$('detailUnit').addEventListener('click', () => {
  if (!state.detail || !state.detail.unit) return;
  $('qUnit').value = state.detail.unit;
  closeDetail(); showView('journal'); runQuery();
});

init();

/* ---------- Back law (2026-12-17) ----------
   Internal Back/navigation is immediate unless unsaved changes or a running
   operation would be lost; then a clear Keep/Discard (or Stay/Cancel)
   choice is shown. The renderer also reports dirty/running state to the
   main process, which asks Stay / Exit before the window closes. */
function backLawConfirm({ title, body, keepLabel = 'Keep editing', discardLabel = 'Discard' }) {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', title);
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;' +
      'align-items:center;justify-content:center;padding:18px;box-sizing:border-box;' +
      'background:rgba(0,0,0,.72)';
    const card = document.createElement('div');
    card.style.cssText = 'box-sizing:border-box;width:min(440px,92vw);max-height:88vh;overflow:auto;' +
      'background:linear-gradient(160deg,#1c1a17,#0a0a0c 55%);color:#f5efe2;' +
      'border:1px solid #e8b33c;border-radius:16px;padding:22px;' +
      'box-shadow:0 18px 50px rgba(0,0,0,.65),inset 0 1px 0 rgba(255,255,255,.14);' +
      'font:15px/1.5 system-ui,sans-serif';
    const h = document.createElement('h2');
    h.textContent = title;
    h.style.cssText = 'margin:0 0 10px;font-size:19px;color:#ffd977;overflow-wrap:anywhere';
    const p = document.createElement('p');
    p.textContent = body;
    p.style.cssText = 'margin:0 0 18px;color:#e8e0cd;overflow-wrap:anywhere';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap';
    const keep = document.createElement('button');
    keep.type = 'button'; keep.textContent = keepLabel;
    keep.style.cssText = 'min-height:44px;padding:10px 18px;border-radius:10px;cursor:pointer;' +
      'background:transparent;color:#ffd977;border:1px solid #e8b33c;font:inherit;font-weight:600';
    const discard = document.createElement('button');
    discard.type = 'button'; discard.textContent = discardLabel;
    discard.style.cssText = 'min-height:44px;padding:10px 18px;border-radius:10px;cursor:pointer;' +
      'background:linear-gradient(160deg,#ff4d55,#b3001b);color:#fff;border:1px solid #ff8a90;' +
      'font:inherit;font-weight:700;box-shadow:inset 0 1px 0 rgba(255,255,255,.35)';
    const returnFocus = document.activeElement;
    const done = value => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      if (returnFocus && returnFocus.isConnected) returnFocus.focus();
      resolve(value);
    };
    const onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
      if (e.key === 'Tab') {
        // Trap Tab between the two choices while the dialog is modal.
        e.preventDefault(); e.stopPropagation();
        (document.activeElement === keep ? discard : keep).focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    keep.addEventListener('click', () => done(false));
    discard.addEventListener('click', () => done(true));
    overlay.addEventListener('click', e => { if (e.target === overlay) done(false); });
    row.append(keep, discard);
    card.append(h, p, row);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    keep.focus();
  });
}
let __backLawLastState = '';
function backLawReport(bridge, dirty, running, detail) {
  const state = { dirty: !!dirty, running: !!running, detail: detail || '' };
  const key = JSON.stringify(state);
  if (key === __backLawLastState) return;
  __backLawLastState = key;
  try {
    if (bridge && typeof bridge.reportExitState === 'function') bridge.reportExitState(state);
  } catch { /* main process also tracks running work itself */ }
}
function backLawWatch(bridge, check) {
  const tick = () => {
    try {
      const r = check() || {};
      backLawReport(bridge, r.dirty, r.running, r.detail);
    } catch { /* a transient DOM state must never break the app */ }
  };
  tick();
  setInterval(tick, 600);
}

backLawWatch(window.logForge, () => {
  const formDirty = !!($('presetName').value.trim() ||
    $('aName').value.trim() || $('aPattern').value.trim());
  const dirty = settingsDirty() || formDirty;
  return {
    dirty,
    running: !!state.followRunning,
    detail: state.followRunning ? 'Live follow mode is running.'
      : settingsDirty() ? 'LogForge settings have unsaved changes.'
      : formDirty ? 'A preset or alert rule form has unsaved text.' : '',
  };
});
