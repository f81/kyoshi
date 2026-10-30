// Ported verbatim from mcpq.py:1337-1880 (MATH_JS).
export const MQ = (() => {
class MathError extends Error {}
const fail = msg => { throw new MathError(msg); };
const FUNCS = new Set(['ln', 'log', 'exp', 'sqrt', 'abs', 'sin', 'cos', 'tan', 'arcsin', 'arccos', 'arctan',
  'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh']);
const GREEK = new Set(('alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi ' +
  'rho sigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Sigma Phi Psi Omega').split(' '));
const UNI = {'α': 'alpha', 'β': 'beta', 'γ': 'gamma', 'δ': 'delta', 'ε': 'epsilon', 'θ': 'theta', 'λ': 'lambda',
  'μ': 'mu', 'ν': 'nu', 'ρ': 'rho', 'σ': 'sigma', 'τ': 'tau', 'φ': 'phi', 'χ': 'chi', 'ψ': 'psi', 'ω': 'omega', 'π': 'pi'};
const ACCENT = new Set(['bar', 'overline', 'hat', 'tilde', 'vec', 'dot']);
const SKIP = new Set(['left', 'right', 'big', 'Big', 'bigg', 'Bigg', 'bigl', 'bigr', 'Bigl', 'Bigr', 'biggl', 'biggr',
  'displaystyle', 'textstyle', 'quad', 'qquad', ',', ';', ':', '!', ' ']);
const OPCMD = {cdot: '*', times: '*', ast: '*', div: '/', '%': '%', lvert: '|', rvert: '|', vert: '|', mid: '|',
  '{': '(', '}': ')', lbrace: '(', rbrace: ')'};
const WRAP = new Set(['mathrm', 'text', 'operatorname', 'mathit', 'textrm', 'mathbf']);
const CLOSE = {'(': ')', '[': ']', '{': '}'};
const TEXFN = {asin: 'arcsin', acos: 'arccos', atan: 'arctan'};
const JSFN = {sin: 'sin', cos: 'cos', tan: 'tan', arcsin: 'asin', arccos: 'acos', arctan: 'atan', asin: 'asin',
  acos: 'acos', atan: 'atan', sinh: 'sinh', cosh: 'cosh', tanh: 'tanh', exp: 'exp', ln: 'log'};

function tokenize(src) {
  let s = String(src).replace(/\$/g, ' ').replace(/[−–]/g, '-').replace(/[·×∙⋅]/g, '*').replace(/÷/g, '/')
    .replace(/√/g, '\\sqrt ').replace(/²/g, '^2').replace(/³/g, '^3').replace(/\*\*/g, '^')
    .replace(/[αβγδεθλμνρστφχψωπ]/g, c => '\\' + UNI[c] + ' ').trim().replace(/^(?:=|\\approx\b)\s*/, '');
  const out = [];
  let i = 0, sp = false, m;
  const push = (k, v) => { out.push({k, v, sp}); sp = false; };
  while (i < s.length) {
    const c = s[i], rest = s.slice(i);
    if (/\s/.test(c)) { sp = true; i++; continue; }
    if ((m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest))) { push('num', m[0]); i += m[0].length; continue; }
    if ((m = /^[A-Za-z]+/.exec(rest))) { push('id', m[0]); i += m[0].length; continue; }
    if (c === '\\') {
      m = /^\\([A-Za-z]+|[^A-Za-z])/.exec(rest);
      if (!m) fail('dangling backslash');
      i += m[0].length;
      const name = m[1];
      if (SKIP.has(name)) { if ((name === 'left' || name === 'right') && s[i] === '.') i++; sp = true; continue; }
      if (name in OPCMD) { push('op', OPCMD[name]); continue; }
      if (WRAP.has(name)) {
        const w = /^\s*\{([^{}]*)\}/.exec(s.slice(i));
        if (!w) fail('\\' + name + ' needs {…}');
        s = s.slice(0, i) + ' ' + w[1] + ' ' + s.slice(i + w[0].length);
        continue;
      }
      push('cmd', name);
      continue;
    }
    if ('+-*/^_!%(){}[],|'.includes(c)) { push('op', c); i++; continue; }
    if (c === '=') fail("'=' can only start the answer");
    fail("unexpected character '" + c + "'");
  }
  return out;
}

function parse(src) {
  const toks = tokenize(src);
  if (!toks.length) fail('empty answer');
  let p = 0, absDepth = 0;
  const peek = () => toks[p], next = () => toks[p++];
  const isOp = (t, v) => !!t && t.k === 'op' && t.v === v;
  const show = t => (t.k === 'cmd' ? '\\' : '') + t.v;
  const expect = v => {
    const t = next();
    if (!isOp(t, v)) fail(t ? "expected '" + v + "' but found '" + show(t) + "'" : "missing '" + v + "'");
  };
  // `[` is excluded: `x[0]` must reach the console as Python indexing, not x·(0).
  // Math uses (…) or {…} for grouping; \left[…\right] is skipped in tokenize.
  function startsPrimary(t, argMode) {
    if (!t) return false;
    if (t.k === 'num') return true;
    if (t.k === 'id' || t.k === 'cmd') return !(argMode && FUNCS.has(t.v));
    return t.k === 'op' && (t.v === '(' || t.v === '{' || (t.v === '|' && absDepth === 0)) &&
      !(argMode && t.v !== '{');
  }
  function expr() {
    let a = term();
    while (isOp(peek(), '+') || isOp(peek(), '-')) a = {t: next().v === '+' ? 'add' : 'sub', a, b: term()};
    return a;
  }
  function term() {
    let a = unary();
    for (;;) {
      const t = peek();
      if (isOp(t, '*') || isOp(t, '/')) { next(); a = {t: t.v === '*' ? 'mul' : 'div', a, b: unary()}; }
      else if (startsPrimary(t, false)) a = {t: 'mul', a, b: power(), imp: true};
      else return a;
    }
  }
  function unary() {
    if (isOp(peek(), '-')) { next(); return {t: 'neg', a: unary()}; }
    if (isOp(peek(), '+')) { next(); return unary(); }
    return power();
  }
  function power() {
    const a = postfix();
    if (!isOp(peek(), '^')) return a;
    next();
    return {t: 'pow', a, b: exponent()};
  }
  function exponent() {
    if (isOp(peek(), '{')) { next(); const e = expr(); expect('}'); return e; }
    return unary();
  }
  function postfix() {
    let a = primary();
    for (;;) {
      if (isOp(peek(), '!')) { next(); a = {t: 'fact', a}; }
      else if (isOp(peek(), '%')) { next(); a = {t: 'pct', a}; }
      else return a;
    }
  }
  // TeX macro argument: {expr} or a single token (\frac12 = 1/2).
  function texArg() {
    const t = peek();
    if (isOp(t, '{')) { next(); const e = expr(); expect('}'); return e; }
    if (t && t.k === 'num' && /^\d\d/.test(t.v)) { const d = t.v[0]; t.v = t.v.slice(1); t.sp = false; return {t: 'num', s: d}; }
    return primary();
  }
  // Subscript: {expr}, a whole number, or a single token.
  function subArg() {
    const t = peek();
    if (isOp(t, '{')) { next(); const e = expr(); expect('}'); return e; }
    if (t && t.k === 'num') { next(); return {t: 'num', s: t.v}; }
    return primary();
  }
  function subName() {
    const t = next();
    if (t && (t.k === 'num' || t.k === 'id')) return t.v;
    if (!isOp(t, '{')) fail('subscript needs a name');
    let s = '', depth = 1;
    for (let u = next(); ; u = next()) {
      if (!u) fail("missing '}'");
      if (isOp(u, '{')) depth++;
      if (isOp(u, '}') && !--depth) return s;
      s += show(u);
    }
  }
  function variable(name) {
    const v = {t: 'var', n: name};
    if (isOp(peek(), '_')) { next(); v.sub = subName(); }
    return v;
  }
  // \bar x, \hat{y}, \overline{x}: an accented symbol is its own opaque variable,
  // distinct from the bare letter (grading samples it separately).
  function accented(name) {
    const a = texArg();
    if (!a || a.t !== 'var') fail('\\' + name + ' needs a single symbol under it');
    return variable('\\' + name + '{' + varKey(a) + '}');
  }
  // Unparenthesized function argument: \log_2 0.9, \sin 2x (stops at operators and other functions).
  function fnArg() {
    let a = unary();
    while (startsPrimary(peek(), true)) a = {t: 'mul', a, b: power(), imp: true};
    return a;
  }
  function func(name) {
    let base = null, pw = null, a;
    if (name === 'log') {
      const t = peek(), u = toks[p + 1];
      if (isOp(t, '_')) { next(); base = subArg(); }
      else if (t && t.k === 'num' && !t.sp && (t.v === '2' || t.v === '10') && u &&
               !(u.k === 'op' && '+-*/^)]}!%,|'.includes(u.v))) { next(); base = {t: 'num', s: t.v}; }
    }
    if (isOp(peek(), '^')) { next(); pw = exponent(); }
    const t = peek();
    if (t && t.k === 'op' && CLOSE[t.v]) {
      next();
      a = expr();
      if (name === 'log' && isOp(peek(), ',')) { next(); base = expr(); }
      expect(CLOSE[t.v]);
    } else if (!t || (t.k === 'op' && !'-+|'.includes(t.v))) fail(name + ' needs an argument');
    else a = fnArg();
    const node = {t: 'fn', n: name, a, base};
    return pw ? {t: 'pow', a: node, b: pw} : node;
  }
  function primary() {
    const t = next();
    if (!t) fail('expression ends too early');
    if (t.k === 'num') return {t: 'num', s: t.v};
    if (t.k === 'op') {
      if (CLOSE[t.v]) { const a = expr(); expect(CLOSE[t.v]); return {t: 'grp', a, brace: t.v === '{'}; }
      if (t.v === '|') { absDepth++; const a = expr(); absDepth--; expect('|'); return {t: 'fn', n: 'abs', a}; }
      fail("unexpected '" + t.v + "'");
    }
    const name = t.v;
    if (name === 'pi') return {t: 'const', n: 'pi'};
    if (t.k === 'id') {
      if (name === 'e') return {t: 'const', n: 'e'};
      if (FUNCS.has(name)) return func(name);
      if (name === 'binom') { expect('('); const a = expr(); expect(','); const b = expr(); expect(')'); return {t: 'binom', a, b}; }
      if (name.length === 1 || name === 'ans') return variable(name);
      fail("unknown name '" + name + "' (write products as x*y or x y)");
    }
    if (name === 'frac' || name === 'dfrac' || name === 'tfrac') { const a = texArg(); return {t: 'div', a, b: texArg()}; }
    if (name === 'sqrt') {
      if (isOp(peek(), '[')) { next(); const n = expr(); expect(']'); return {t: 'root', n, a: sqrtArg()}; }
      return {t: 'fn', n: 'sqrt', a: sqrtArg()};
    }
    if (name === 'binom' || name === 'dbinom' || name === 'tbinom') { const a = texArg(); return {t: 'binom', a, b: texArg()}; }
    if (FUNCS.has(name)) return func(name);
    if (GREEK.has(name)) return variable('\\' + name);
    if (ACCENT.has(name)) return accented(name);
    fail('unsupported command \\' + name);
  }
  function sqrtArg() {
    if (isOp(peek(), '{')) { next(); const e = expr(); expect('}'); return e; }
    return postfix();
  }
  const ast = expr();
  if (p < toks.length) fail("unexpected '" + show(toks[p]) + "'");
  return ast;
}

// ---- evaluation: {v: float, r: [p, q] exact rational or null}
const gcd = (a, b) => { a = Math.abs(a); b = Math.abs(b); while (b) [a, b] = [b, a % b]; return a; };
function rat(p, q) {
  if (!Number.isSafeInteger(p) || !Number.isSafeInteger(q) || q === 0) return null;
  if (q < 0) { p = -p; q = -q; }
  const g = gcd(p, q) || 1;
  return [p / g, q / g];
}
const V = (v, r) => ({v, r: r || null});
function numLit(s) {
  const m = /^(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(s);
  const frac = m[2] || '', e = (m[3] ? +m[3] : 0) - frac.length;
  const p = Number((m[1] || '') + frac || '0');
  return V(Number(s), e >= 0 ? rat(p * 10 ** e, 1) : rat(p, 10 ** -e));
}
function iroot(x, k) {
  if (x < 0 && k % 2 === 0) return null;
  const r = Math.round(Math.sign(x) * Math.abs(x) ** (1 / k));
  return r ** k === x ? r : null;
}
const varKey = n => n.n + (n.sub != null ? '_' + n.sub : '');

function evaluate(n, env, lb) {
  const ev = m => evaluate(m, env, lb);
  let a, b;
  switch (n.t) {
    case 'num': return numLit(n.s);
    case 'grp': return ev(n.a);
    case 'const': return V(n.n === 'pi' ? Math.PI : Math.E);
    case 'var': {
      const k = varKey(n);
      if (!(k in env)) fail('unknown variable ' + k);
      return V(env[k]);
    }
    case 'neg': a = ev(n.a); return V(-a.v, a.r && [-a.r[0], a.r[1]]);
    case 'add': case 'sub': {
      a = ev(n.a); b = ev(n.b);
      const s = n.t === 'add' ? 1 : -1;
      return V(a.v + s * b.v, a.r && b.r && rat(a.r[0] * b.r[1] + s * b.r[0] * a.r[1], a.r[1] * b.r[1]));
    }
    case 'mul': a = ev(n.a); b = ev(n.b); return V(a.v * b.v, a.r && b.r && rat(a.r[0] * b.r[0], a.r[1] * b.r[1]));
    case 'div': a = ev(n.a); b = ev(n.b); return V(a.v / b.v, a.r && b.r && b.r[0] !== 0 && rat(a.r[0] * b.r[1], a.r[1] * b.r[0]));
    case 'pow': {
      a = ev(n.a); b = ev(n.b);
      let r = null;
      if (a.r && b.r && b.r[1] === 1 && Math.abs(b.r[0]) <= 64) {
        r = [1, 1];
        for (let k = 0; k < Math.abs(b.r[0]) && r; k++) r = rat(r[0] * a.r[0], r[1] * a.r[1]);
        if (r && b.r[0] < 0) r = r[0] !== 0 ? rat(r[1], r[0]) : null;
      } else if (a.r && b.r && a.r[0] >= 0 && b.r[1] <= 12) {
        const rp = iroot(a.r[0], b.r[1]), rq = iroot(a.r[1], b.r[1]);
        if (rp !== null && rq !== null) return evaluate({t: 'pow', a: {t: 'rat', r: [rp, rq]}, b: {t: 'rat', r: [b.r[0], 1]}}, env, lb);
      }
      return V(Math.pow(a.v, b.v), r);
    }
    case 'rat': return V(n.r[0] / n.r[1], rat(n.r[0], n.r[1]));
    case 'pct': a = ev(n.a); return V(a.v / 100, a.r && rat(a.r[0], a.r[1] * 100));
    case 'fact': {
      a = ev(n.a);
      if (!(Number.isInteger(a.v) && a.v >= 0 && a.v <= 170)) return V(NaN);
      let f = 1;
      for (let k = 2; k <= a.v; k++) f *= k;
      return V(f, rat(f, 1));
    }
    case 'binom': {
      a = ev(n.a); b = ev(n.b);
      if (!Number.isInteger(a.v) || !Number.isInteger(b.v) || b.v < 0 || a.v < 0) return V(NaN);
      if (b.v > a.v) return V(0, [0, 1]);
      let c = 1;
      for (let k = 1; k <= Math.min(b.v, a.v - b.v); k++) c = c * (a.v - k + 1) / k;
      c = Math.round(c);
      return V(c, rat(c, 1));
    }
    case 'root': {
      a = ev(n.a); b = ev(n.n);
      const k = b.v;
      const v = a.v < 0 && Number.isInteger(k) && k % 2 === 1 ? -Math.pow(-a.v, 1 / k) : Math.pow(a.v, 1 / k);
      if (a.r && b.r && b.r[1] === 1 && b.r[0] > 0) {
        const rp = iroot(a.r[0], b.r[0]), rq = iroot(a.r[1], b.r[0]);
        if (rp !== null && rq !== null) return V(v, [rp, rq]);
      }
      return V(v);
    }
    case 'fn': {
      a = ev(n.a);
      if (n.n === 'sqrt') return evaluate({t: 'root', a: n.a, n: {t: 'num', s: '2'}}, env, lb);
      if (n.n === 'abs') return V(Math.abs(a.v), a.r && [Math.abs(a.r[0]), a.r[1]]);
      if (n.n === 'log') {
        const base = n.base ? ev(n.base).v : lb;
        return V(base === 2 ? Math.log2(a.v) : base === 10 ? Math.log10(a.v) : Math.log(a.v) / Math.log(base));
      }
      return V(Math[JSFN[n.n]](a.v));
    }
  }
  fail('cannot evaluate ' + n.t);
}

function varsOf(n, out = new Set()) {
  if (n.t === 'var') out.add(varKey(n));
  for (const k of ['a', 'b', 'n', 'base']) if (n[k] && typeof n[k] === 'object') varsOf(n[k], out);
  return [...out].sort();
}

// ---- TeX rendering of the parsed input (shows the student how their answer was read)
const strip = n => (n.t === 'grp' ? strip(n.a) : n);
function prec(n) {
  switch (n.t) {
    case 'add': case 'sub': return 1;
    case 'neg': return 1.5;
    case 'mul': return 2;
    case 'fn': return n.n === 'sqrt' || n.n === 'abs' ? 6 : 3;
    case 'pow': return 4;
    case 'fact': case 'pct': return 5;
    case 'grp': return n.brace ? prec(n.a) : 6;
    default: return 6;
  }
}
const atomic = n => ['num', 'var', 'const', 'div', 'binom', 'root'].includes(n.t) ||
  (n.t === 'fn' && (n.n === 'sqrt' || n.n === 'abs')) || (n.t === 'pow' && atomic(n.a));
const startsNum = n => n.t === 'num' || ((n.t === 'mul' || n.t === 'pow' || n.t === 'fact' || n.t === 'pct') && startsNum(n.a)) ||
  (n.t === 'grp' && n.brace && startsNum(n.a));
function numTex(s) {
  const m = /^([^eE]*)[eE]([+-]?\d+)$/.exec(s);
  return m ? m[1] + ' \\times 10^{' + (+m[2]) + '}' : s;
}
function logHead(base) {
  if (base === 2) return '\\log_{2}';
  if (base === 10) return '\\log_{10}';
  return '\\ln';
}
function tex(n, lb) {
  const T = m => tex(m, lb);
  const wrap = (m, min) => (prec(m) < min ? '\\left(' + T(strip(m)) + '\\right)' : T(m));
  switch (n.t) {
    case 'num': return numTex(n.s);
    case 'grp': return n.brace ? T(n.a) : '\\left(' + T(n.a) + '\\right)';
    case 'const': return n.n === 'pi' ? '\\pi' : 'e';
    case 'var': return n.n + (n.sub != null ? '_{' + n.sub + '}' : '');
    case 'neg': return '-' + wrap(n.a, 2);
    case 'add': return T(n.a) + ' + ' + wrap(n.b, 2);
    case 'sub': return T(n.a) + ' - ' + wrap(n.b, 2);
    case 'mul': {
      const a = strip(n.a);
      const dot = !n.imp || startsNum(n.b) || a.t === 'fn' && !(a.n === 'sqrt' || a.n === 'abs') || a.t === 'fact' || a.t === 'pct';
      return wrap(n.a, 1.5) + (dot ? ' \\cdot ' : ' ') + wrap(n.b, 2);
    }
    case 'div': return '\\frac{' + T(strip(n.a)) + '}{' + T(strip(n.b)) + '}';
    case 'pow': {
      const a = strip(n.a);
      const base = a.t === 'div' || prec(a) < 5 ? '\\left(' + T(a) + '\\right)' : T(n.a);
      return base + '^{' + T(strip(n.b)) + '}';
    }
    case 'fact': return wrap(n.a, 6) + '!';
    case 'pct': return wrap(n.a, 6) + '\\%';
    case 'binom': return '\\binom{' + T(strip(n.a)) + '}{' + T(strip(n.b)) + '}';
    case 'root': return '\\sqrt[' + T(strip(n.n)) + ']{' + T(strip(n.a)) + '}';
    case 'fn': {
      if (n.n === 'sqrt') return '\\sqrt{' + T(strip(n.a)) + '}';
      if (n.n === 'abs') return '\\left|' + T(strip(n.a)) + '\\right|';
      let head;
      if (n.n === 'log') head = n.base ? '\\log_{' + T(strip(n.base)) + '}' : logHead(lb);
      else head = '\\' + (TEXFN[n.n] || n.n);
      const a = strip(n.a);
      return atomic(a) ? head + ' ' + T(a) : head + '\\left(' + T(a) + '\\right)';
    }
  }
  return '?';
}

// ---- Python translation for the console tool: renders the AST as a Python expression.
// Aggressive parenthesization on purpose — the string goes to the server, not to a human.
const PYN = {ln: 'log', arcsin: 'asin', arccos: 'acos', arctan: 'atan'};
function toPy(n) {
  const P = m => '(' + toPy(m) + ')';
  switch (n.t) {
    case 'num': return n.s[0] === '.' ? '0' + n.s : n.s;
    case 'const': return n.n;
    case 'var': {
      let name = n.n[0] === '\\' ? n.n.slice(1) : n.n;
      const am = /^(\w+)\{(.+)\}$/.exec(name);
      if (am) name = am[2].replace(/\\/g, '') + '_' + (am[1] === 'overline' ? 'bar' : am[1]);
      if (n.sub != null) name += '_' + n.sub;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) fail("'" + name + "' is not a Python variable name");
      return name;
    }
    case 'neg': return '-' + P(n.a);
    case 'grp': return P(n.a);
    case 'add': return P(n.a) + ' + ' + P(n.b);
    case 'sub': return P(n.a) + ' - ' + P(n.b);
    case 'mul': return P(n.a) + ' * ' + P(n.b);
    case 'div': return P(n.a) + ' / ' + P(n.b);
    case 'pow': return P(n.a) + ' ** ' + P(n.b);
    case 'fact': return 'factorial' + P(n.a);
    case 'pct': return P(n.a) + ' / 100';
    case 'binom': return 'comb(' + toPy(n.a) + ', ' + toPy(n.b) + ')';
    case 'root': return 'nthroot(' + toPy(n.a) + ', ' + toPy(n.n) + ')';
    case 'rat': return n.r[0] + ' / ' + n.r[1];
    case 'fn': {
      if (n.n === 'log') {
        const a = P(n.a);
        return n.base ? 'log(' + a + ', ' + toPy(n.base) + ')' : 'log10' + a;
      }
      return (PYN[n.n] || n.n) + P(n.a);
    }
  }
  fail('cannot translate ' + n.t);
}

// ---- value display ("auto simplification")
function fmt(x) {
  if (!isFinite(x)) return isNaN(x) ? 'undefined' : x > 0 ? '∞' : '-∞';
  if (x === 0) return '0';
  const ax = Math.abs(x);
  if (ax >= 1e6 || ax < 1e-4) { const [m, e] = x.toExponential(4).split('e'); return String(+m) + 'e' + (+e); }
  return String(+x.toPrecision(6));
}
const fmtTex = x => (!isFinite(x) ? (isNaN(x) ? '\\text{undefined}' : x > 0 ? '\\infty' : '-\\infty') : numTex(fmt(x)));
function terminates(q) { while (q % 2 === 0) q /= 2; while (q % 5 === 0) q /= 5; return q === 1; }
function valueTex(val, skipFrac) {
  if (!isFinite(val.v)) return '= ' + fmtTex(val.v);
  if (val.r) {
    const [p, q] = val.r;
    if (q === 1) return '= ' + fmtTex(p);
    const dec = String(p / q);
    const tail = terminates(q) && dec.length <= 12 ? '= ' + dec : '\\approx ' + fmtTex(p / q);
    return skipFrac ? tail : '= ' + (p < 0 ? '-' : '') + '\\frac{' + Math.abs(p) + '}{' + q + '} ' + tail;
  }
  const r = Math.round(val.v);
  if (Math.abs(val.v - r) < 1e-10 * Math.max(1, Math.abs(val.v))) return '= ' + fmtTex(r);
  return '\\approx ' + fmtTex(val.v);
}
const isLiteral = n => n.t === 'num' || (n.t === 'neg' && isLiteral(n.a)) || (n.t === 'grp' && isLiteral(n.a));
const isSimpleFrac = n => (n = strip(n), n.t === 'div' && strip(n.a).t === 'num' && strip(n.b).t === 'num') ||
  (n.t === 'neg' && isSimpleFrac(n.a));
const baseOf = s => (s === '2' || s === 2 ? 2 : s === '10' || s === 10 ? 10 : Math.E);
const guard = f => { try { return f(); } catch (e) { if (e instanceof MathError) return {error: e.message}; throw e; } };

function describe(src, log) {
  const lb = baseOf(log);
  return guard(() => {
    const ast = parse(src), vars = varsOf(ast), t = tex(ast, lb);
    if (vars.length) return {tex: t, vars, rhs: ''};
    const val = evaluate(ast, {}, lb);
    return {tex: t, vars, rhs: isLiteral(ast) ? '' : valueTex(val, isSimpleFrac(ast)), value: val.v};
  });
}

// ---- grading
const norm = s => String(s).toLowerCase().replace(/\s+/g, ' ').replace(/[.!]+$/, '').trim();
const TEXT_KEY = /^\s*(["'])(.*)\1\s*$/;
const cache = new Map();
function keys(q) {
  const id = q.id + '|' + q.log;
  if (!cache.has(id)) {
    const lb = baseOf(q.log);
    cache.set(id, q.answers.map(src => {
      const m = TEXT_KEY.exec(src);
      if (m) return {src: m[2], text: norm(m[2])};
      const r = guard(() => {
        const ast = parse(src), vars = varsOf(ast);
        return {ast, vars, value: vars.length ? null : evaluate(ast, {}, lb).v};
      });
      if (!r.error && !r.vars.length && !isFinite(r.value)) r.error = 'evaluates to ' + fmt(r.value);
      return Object.assign({src}, r);
    }));
  }
  return cache.get(id);
}
function roundingSlack(raw) {
  const m = /^\s*[-+]?\s*(\d*)\.(\d+)\s*$/.exec(raw);
  if (!m || (m[1] + m[2]).replace(/^0+/, '').length < 2) return 0;
  return 0.5 * 10 ** -m[2].length;
}
function closeTo(u, k, tol, slack) {
  const d = Math.abs(u - k), scale = Math.max(1, Math.abs(k));
  if (d <= 1e-9 * scale) return 'exact';
  if (tol) return d <= (tol.abs != null ? tol.abs : tol.rel * Math.abs(k)) * (1 + 1e-9) + 1e-12 * scale ? 'approx' : false;
  return d <= 0.01 * Math.abs(k) || (slack && d <= slack * (1 + 1e-9)) ? 'approx' : false;
}
function sameFunction(ast, k, lb, tol) {
  let seed = 0x9e3779b9, valid = 0;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  for (let i = 0; i < 12 && valid < 6; i++) {
    const env = {};
    k.vars.forEach(v => { env[v] = 0.3 + 2.7 * rnd(); });
    const kv = evaluate(k.ast, env, lb).v;
    if (!isFinite(kv)) continue;
    const uv = evaluate(ast, env, lb).v;
    if (!isFinite(uv)) return false;
    const c = closeTo(uv, kv, tol || {rel: 1e-6}, 0);
    if (!c) return false;
    valid++;
  }
  return valid >= 3 ? 'exact' : false;
}
// -> {ok, exact, error?: input parse error, msg?}
function grade(q, input) {
  const raw = String(input || '').trim();
  if (!raw) return {ok: false, empty: true};
  const ks = keys(q), lb = baseOf(q.log);
  let parsed = null;
  const best = {ok: false, exact: false};
  for (const k of ks) {
    if (k.text != null) { if (norm(raw) === k.text) return {ok: true, exact: true}; continue; }
    if (k.error) continue;
    if (!parsed) parsed = guard(() => ({ast: parse(raw)}));
    if (parsed.error) { best.error = parsed.error; continue; }
    const extra = varsOf(parsed.ast).filter(v => !k.vars.includes(v));
    if (extra.length) { best.msg = 'unknown variable ' + extra.join(', '); continue; }
    const r = guard(() => ({c: k.vars.length ? sameFunction(parsed.ast, k, lb, q.tolerance)
      : closeTo(evaluate(parsed.ast, {}, lb).v, k.value, q.tolerance, roundingSlack(raw))}));
    if (r.error) { best.msg = r.error; continue; }
    if (r.c === 'exact') return {ok: true, exact: true};
    if (r.c === 'approx') best.ok = true;
  }
  if (best.ok) delete best.error;
  return best;
}
function keyTex(k, log) {
  const lb = baseOf(log);
  return tex(k.ast, lb) + (k.vars.length || isLiteral(k.ast) ? '' : ' ' + valueTex(evaluate(k.ast, {}, lb), isSimpleFrac(k.ast)));
}
function checkKey(src, log) {
  const k = keys({id: src, log, answers: [src]})[0];
  if (k.text != null) return k.text ? null : 'empty text answer';
  return k.error || null;
}
const logName = log => (baseOf(log) === 2 ? 'log₂' : baseOf(log) === 10 ? 'log₁₀' : 'ln');
return {parse, describe, grade, keys, keyTex, checkKey, logName, evaluate, tex, toPy, valueTex, MathError};
})();
export default MQ;
