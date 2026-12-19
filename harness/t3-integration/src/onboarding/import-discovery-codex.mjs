// Read Codex's data-only TOML without invoking a user's CLI. Keep table context
// even for unrelated settings: e.g. a model inside a profile isn't a global.
// Never mistake a table-looking line inside a multiline instruction for config.
export function codexConfig(text) {
  const root = Object.create(null);
  let table = root;
  let i = 0;
  const invalid = () => { throw new SyntaxError('Unsupported Codex configuration'); };
  const consume = (s) => text.startsWith(s, i) && !!(i += s.length);
  function space(lines = false) {
    while (i < text.length) {
      if (text[i] === '#') {
        const end = text.indexOf('\n', i);
        i = end < 0 ? text.length : end;
      } else if (/[ \t\r]/.test(text[i]) || (lines && text[i] === '\n')) i++;
      else break;
    }
  }
  function string() {
    const q = text[i++];
    const multi = consume(q + q);
    if (multi) consume('\r\n') || consume('\n');
    let s = '';
    while (i < text.length) {
      if (consume(multi ? q.repeat(3) : q)) {
        if (multi) for (let n = 0; n < 2 && consume(q); n++) s += q;
        return s;
      }
      if (q === '"' && consume('\\')) {
        if (multi && /\s/.test(text[i])) {
          while (/\s/.test(text[i])) i++;
        } else if (consume('U')) {
          s += String.fromCodePoint(Number('0x' + text.slice(i, i + 8)));
          i += 8;
        } else {
          const len = text[i] === 'u' ? 5 : 1;
          s += JSON.parse(`"\\${text.slice(i, i + len)}"`);
          i += len;
        }
      } else {
        if (!multi && text[i] === '\n') invalid();
        s += text[i++];
      }
    }
    invalid();
  }
  function key() {
    space();
    const start = i;
    if (text[i] === '"' || text[i] === "'") return string();
    while (i < text.length && /[\w-]/.test(text[i])) i++;
    if (i === start) invalid();
    return text.slice(start, i);
  }
  function field(obj) {
    if (!obj || Object.getPrototypeOf(obj) !== null) invalid();
    let name = key();
    space();
    while (consume('.')) {
      obj = obj[name] ??= Object.create(null);
      if (Array.isArray(obj)) obj = obj.at(-1);
      if (!obj || Object.getPrototypeOf(obj) !== null) invalid();
      name = key();
      space();
    }
    return [obj, name];
  }
  function assign(obj, depth) {
    const [target, name] = field(obj);
    if (!consume('=')) invalid();
    target[name] = value(depth);
  }
  function value(depth) {
    if (depth > 32) invalid();
    space();
    if (text[i] === '"' || text[i] === "'") return string();
    if (text[i] === '[' || text[i] === '{') {
      const array = text[i++] === '[';
      const result = array ? [] : Object.create(null);
      const end = array ? ']' : '}';
      space(true);
      while (!consume(end)) {
        if (array) result.push(value(depth + 1));
        else assign(result, depth + 1);
        space(true);
        if (consume(end)) break;
        if (!consume(',')) invalid();
        space(true);
      }
      return result;
    }
    const start = i;
    while (i < text.length && !/[#,\n\]}]/.test(text[i])) i++;
    const scalar = text.slice(start, i).trim();
    if (!scalar) invalid();
    if (scalar === 'true' || scalar === 'false') return scalar === 'true';
    const n = Number(scalar.replaceAll('_', ''));
    return Number.isFinite(n) ? n : scalar;
  }
  space(true);
  while (i < text.length) {
    if (consume('[')) {
      const array = consume('[');
      const [obj, name] = field(root);
      if (!consume(array ? ']]' : ']')) invalid();
      if (array) {
        table = Object.create(null);
        (obj[name] ??= []).push(table);
      } else table = obj[name] ??= Object.create(null);
    } else assign(table, 0);
    space();
    if (i < text.length && !consume('\n')) invalid();
    space(true);
  }
  return root;
}
