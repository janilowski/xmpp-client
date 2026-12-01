// RFC 2822 §§3.2–3.4.1: sender syntax only. RFC 4505 §3 excludes all
// controls, so folding whitespace here can contain only ordinary spaces.
const ATOM = "[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+";
const DOT_ATOM = new RegExp(ATOM + "(?:\\." + ATOM + ")*", "y");
const QUOTED_STRING = /"(?:[^"\\]|\\.)*"/y;
const DOMAIN_LITERAL = /\[(?:[^[\]\\]|\\.)*\]/y;

function skipCommentsAndSpaces(value: string, index: number) {
  let depth = 0;
  for (; index < value.length; index++) {
    const char = value[index];
    if (char === "(") {
      depth++;
    } else if (depth === 0) {
      if (char !== " ") {
        break;
      }
    } else if (char === ")") {
      depth--;
    } else if (char === "\\") {
      index++;
    }
  }
  return depth === 0 ? index : -1;
}

export default function isAddrSpec(value: string) {
  if (/[^\x20-\x7e]/.test(value)) {
    return false;
  }
  let index = skipCommentsAndSpaces(value, 0);
  const local = value[index] === '"' ? QUOTED_STRING : DOT_ATOM;
  local.lastIndex = index;
  if (index < 0 || !local.test(value)) {
    return false;
  }

  index = skipCommentsAndSpaces(value, local.lastIndex);
  if (value[index] !== "@") {
    return false;
  }
  index = skipCommentsAndSpaces(value, index + 1);
  const domain = value[index] === "[" ? DOMAIN_LITERAL : DOT_ATOM;
  domain.lastIndex = index;
  return (
    index >= 0 &&
    domain.test(value) &&
    skipCommentsAndSpaces(value, domain.lastIndex) === value.length
  );
}
