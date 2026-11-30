export const COMMON_CODE_LANGS: readonly string[] = [
  "java",
  "javascript",
  "typescript",
  "python",
  "go",
  "rust",
  "c",
  "cpp",
  "csharp",
  "swift",
  "kotlin",
  "sql",
  "bash",
  "shell",
  "json",
  "yaml",
  "toml",
  "html",
  "xml",
  "css",
  "markdown",
  "mermaid",
  "dockerfile",
  "plaintext",
];

export type HighlightTokenKind =
  | "comment"
  | "string"
  | "keyword"
  | "type"
  | "number"
  | "func";

export interface HighlightToken {
  kind: HighlightTokenKind;
  start: number;
  end: number;
}

export type HighlightRegistry = {
  set(name: string, h: unknown): void;
  delete(name: string): void;
};

export type HighlightCtor = new (...ranges: AbstractRange[]) => unknown;

export type StaticRangeCtor = new (init: {
  startContainer: Node;
  startOffset: number;
  endContainer: Node;
  endOffset: number;
}) => AbstractRange;

type LangFamily = "c-like" | "hash" | "sql" | "json" | "markup" | "stylesheet";

interface LangSpec {
  family: LangFamily;
  keywords: ReadonlySet<string>;
  types?: ReadonlySet<string>;
  caseInsensitiveKeywords?: boolean;
  backtick?: boolean;
  backtickEscape?: boolean;
  tripleDouble?: boolean;
  tripleSingle?: boolean;
  singleQuoteEscape?: boolean;
  singleQuoteDoubleEscape?: boolean;
  atAnnotation?: boolean;
  preprocessorHash?: boolean;
  rustChar?: boolean;
  csharpVerbatim?: boolean;
  pythonStringPrefix?: boolean;
  shellVars?: boolean;
  hashNeedsBoundary?: boolean;
  hyphenatedIdentifiers?: boolean;
  yamlKeys?: boolean;
  tomlHeadersAndKeys?: boolean;
  lineCommentSlash?: boolean;
}

const MAX_TOKENIZE_CHARS = 40_000;
const MAX_RANGES_PER_KIND = 4000;
const HL_KINDS: readonly HighlightTokenKind[] = [
  "comment",
  "string",
  "keyword",
  "type",
  "number",
  "func",
];
const UNSUPPORTED_LANGS = new Set(["", "text", "plain", "plaintext", "txt", "markdown", "md", "mermaid"]);

const C_LIKE_TYPE_DECL_KEYWORDS = new Set([
  "class",
  "struct",
  "interface",
  "enum",
  "trait",
  "type",
  "new",
  "extends",
  "implements",
  "record",
  "protocol",
  "actor",
  "object",
]);

function wordSet(words: string): ReadonlySet<string> {
  return new Set(words.trim().split(/\s+/));
}

const JS_KEYWORDS =
  "async await break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var while with yield true false null undefined NaN Infinity";

const JAVA_SPEC: LangSpec = {
  family: "c-like",
  keywords: wordSet(
    "abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface module native new non-sealed open opens package permits private protected public provides record requires return sealed static strictfp super switch synchronized this throw throws to transient transitive try uses var volatile while with yield true false null"
  ),
  types: wordSet("boolean byte char double float int long short void"),
  tripleDouble: true,
  atAnnotation: true,
};

const JS_SPEC: LangSpec = {
  family: "c-like",
  keywords: wordSet(`${JS_KEYWORDS} void`),
  backtick: true,
  backtickEscape: true,
  atAnnotation: true,
};

const TS_SPEC: LangSpec = {
  family: "c-like",
  keywords: wordSet(
    `${JS_KEYWORDS} abstract as asserts declare enum implements infer interface is keyof module namespace override private protected public readonly satisfies type`
  ),
  types: wordSet("any boolean never number object string symbol unknown bigint void"),
  backtick: true,
  backtickEscape: true,
  atAnnotation: true,
};

const GO_SPEC: LangSpec = {
  family: "c-like",
  keywords: wordSet(
    "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil iota"
  ),
  types: wordSet(
    "any bool byte comparable complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr"
  ),
  backtick: true,
  backtickEscape: false,
};

const RUST_SPEC: LangSpec = {
  family: "c-like",
  keywords: wordSet(
    "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while"
  ),
  types: wordSet("bool char f32 f64 i8 i16 i32 i64 i128 isize str u8 u16 u32 u64 u128 usize"),
  rustChar: true,
};

const C_SPEC: LangSpec = {
  family: "c-like",
  keywords: wordSet(
    "auto break case const continue default do else enum extern for goto if inline register restrict return sizeof static struct switch typedef union volatile while _Alignas _Alignof _Atomic _Generic _Noreturn _Static_assert _Thread_local true false NULL"
  ),
  types: wordSet(
    "bool char double float int long short signed unsigned void _Bool _Complex _Imaginary size_t ssize_t ptrdiff_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t intptr_t uintptr_t FILE"
  ),
  preprocessorHash: true,
};

const CPP_SPEC: LangSpec = {
  family: "c-like",
  keywords: wordSet(
    "alignas alignof and and_eq asm auto bitand bitor break case catch class compl concept const consteval constexpr constinit const_cast continue co_await co_return co_yield decltype default delete do dynamic_cast else enum explicit export extern false for friend goto if inline mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public register reinterpret_cast requires return sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename union using virtual volatile while xor xor_eq NULL"
  ),
  types: wordSet(
    "bool char char8_t char16_t char32_t double float int long short signed unsigned void wchar_t size_t ssize_t ptrdiff_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t string string_view vector map unordered_map set unordered_set optional variant span unique_ptr shared_ptr weak_ptr"
  ),
  preprocessorHash: true,
};

const CSHARP_SPEC: LangSpec = {
  family: "c-like",
  keywords: wordSet(
    "abstract as async await base break case catch checked class const continue default delegate do else enum event explicit extern false finally fixed for foreach goto if implicit in interface internal is lock namespace new null operator out override params private protected public readonly record ref return sealed sizeof stackalloc static struct switch this throw true try typeof unchecked unsafe using virtual volatile when where while yield var get set init value global required"
  ),
  types: wordSet(
    "bool byte char decimal double float int long nint nuint object sbyte short string uint ulong ushort void dynamic"
  ),
  csharpVerbatim: true,
  tripleDouble: true,
  atAnnotation: true,
};

const SWIFT_SPEC: LangSpec = {
  family: "c-like",
  keywords: wordSet(
    "actor any as associatedtype async await break case catch class continue default defer deinit do else enum extension fallthrough false fileprivate final for func guard if import in indirect infix init inout internal is lazy let mutating nil nonisolated open operator optional override postfix prefix private protocol public repeat required rethrows return self Self some static struct subscript super switch throw throws true try typealias unowned var weak where while"
  ),
  types: wordSet(
    "Bool Character Double Float Float16 Float32 Float64 Int Int8 Int16 Int32 Int64 String Substring UInt UInt8 UInt16 UInt32 UInt64 Void Never Any AnyObject"
  ),
  tripleDouble: true,
  atAnnotation: true,
};

const KOTLIN_SPEC: LangSpec = {
  family: "c-like",
  keywords: wordSet(
    "abstract actual annotation as break by catch class companion const constructor continue crossinline data delegate do dynamic else enum expect external false final finally for fun get if import in infix init inline inner interface internal is lateinit noinline null object open operator out override package private protected public reified return sealed set super suspend tailrec this throw true try typealias typeof val var vararg when where while"
  ),
  types: wordSet(
    "Any Boolean Byte Char Double Float Int Long Nothing Short String Unit Array List MutableList Map MutableMap Set MutableSet"
  ),
  tripleDouble: true,
  atAnnotation: true,
};

const PYTHON_SPEC: LangSpec = {
  family: "hash",
  keywords: wordSet(
    "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case self cls"
  ),
  types: wordSet("bool bytes bytearray complex dict float frozenset int list object set str tuple type"),
  tripleDouble: true,
  tripleSingle: true,
  singleQuoteEscape: true,
  pythonStringPrefix: true,
  atAnnotation: true,
};

const SHELL_SPEC: LangSpec = {
  family: "hash",
  keywords: wordSet(
    "if then else elif fi case esac for while until do done in function select time coproc return exit break continue local export readonly declare typeset unset shift source eval exec trap true false"
  ),
  singleQuoteEscape: false,
  backtick: true,
  shellVars: true,
  hashNeedsBoundary: true,
  hyphenatedIdentifiers: true,
};

const YAML_SPEC: LangSpec = {
  family: "hash",
  keywords: wordSet("true false null True False Null TRUE FALSE NULL"),
  singleQuoteEscape: false,
  singleQuoteDoubleEscape: true,
  hashNeedsBoundary: true,
  hyphenatedIdentifiers: true,
  yamlKeys: true,
};

const TOML_SPEC: LangSpec = {
  family: "hash",
  keywords: wordSet("true false"),
  tripleDouble: true,
  tripleSingle: true,
  singleQuoteEscape: false,
  hyphenatedIdentifiers: true,
  tomlHeadersAndKeys: true,
};

const DOCKERFILE_SPEC: LangSpec = {
  family: "hash",
  keywords: wordSet(
    "FROM AS RUN CMD LABEL MAINTAINER EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL"
  ),
  caseInsensitiveKeywords: true,
  singleQuoteEscape: false,
  shellVars: true,
  hashNeedsBoundary: true,
  hyphenatedIdentifiers: true,
};

const SQL_SPEC: LangSpec = {
  family: "sql",
  keywords: wordSet(
    "ADD ALL ALTER AND ANY AS ASC AUTO_INCREMENT BEGIN BETWEEN BY CASCADE CASE CHECK COALESCE CONSTRAINT CREATE CROSS DATABASE DEFAULT DELETE DESC DISTINCT DROP ELSE END EXCEPT EXISTS EXPLAIN FALSE FIRST FOREIGN FROM FULL FUNCTION GRANT GROUP HAVING IF ILIKE IN INDEX INNER INSERT INTERSECT INTO IS JOIN KEY LAST LEFT LIKE LIMIT NATURAL NOT NULL NULLS OFFSET ON OR ORDER OUTER OVER PARTITION PRIMARY PROCEDURE RANGE RECURSIVE REFERENCES REPLACE RESTRICT RETURN RETURNS REVOKE RIGHT ROLLBACK ROWS SCHEMA SELECT SERIAL SET SIMILAR TABLE THEN TO TOP TRANSACTION TRIGGER TRUNCATE TRUE UNION UNIQUE UPDATE USING VALUES VIEW WHEN WHERE WINDOW WITH"
  ),
  types: wordSet(
    "BIGINT BIGSERIAL BLOB BOOL BOOLEAN BYTEA CHAR CLOB DATE DATETIME DECIMAL DOUBLE FLOAT INT INTEGER JSON JSONB NCHAR NUMERIC NVARCHAR REAL SMALLINT TEXT TIME TIMESTAMP TIMESTAMPTZ TINYINT UUID VARCHAR"
  ),
  caseInsensitiveKeywords: true,
};

const JSON_SPEC: LangSpec = {
  family: "json",
  keywords: wordSet("true false null"),
};

const MARKUP_SPEC: LangSpec = {
  family: "markup",
  keywords: new Set(),
};

const CSS_SPEC: LangSpec = {
  family: "stylesheet",
  keywords: new Set(),
  lineCommentSlash: false,
};

const SCSS_SPEC: LangSpec = {
  family: "stylesheet",
  keywords: new Set(),
  lineCommentSlash: true,
};

const LANG_SPECS: Record<string, LangSpec> = {};

function registerLang(names: readonly string[], spec: LangSpec): void {
  for (const name of names) {
    LANG_SPECS[name] = spec;
  }
}

registerLang(["java"], JAVA_SPEC);
registerLang(["javascript", "js", "jsx", "mjs", "cjs"], JS_SPEC);
registerLang(["typescript", "ts", "tsx", "mts", "cts"], TS_SPEC);
registerLang(["go", "golang"], GO_SPEC);
registerLang(["rust", "rs"], RUST_SPEC);
registerLang(["c", "h"], C_SPEC);
registerLang(["cpp", "c++", "cc", "cxx", "hpp", "hh"], CPP_SPEC);
registerLang(["csharp", "cs", "c#"], CSHARP_SPEC);
registerLang(["swift"], SWIFT_SPEC);
registerLang(["kotlin", "kt", "kts"], KOTLIN_SPEC);
registerLang(["python", "py"], PYTHON_SPEC);
registerLang(["bash", "sh", "zsh", "shell"], SHELL_SPEC);
registerLang(["yaml", "yml"], YAML_SPEC);
registerLang(["toml"], TOML_SPEC);
registerLang(["dockerfile", "docker"], DOCKERFILE_SPEC);
registerLang(["sql"], SQL_SPEC);
registerLang(["json", "jsonc"], JSON_SPEC);
registerLang(["html", "htm", "xml", "svg"], MARKUP_SPEC);
registerLang(["css"], CSS_SPEC);
registerLang(["scss", "less"], SCSS_SPEC);

function isDigit(ch: number): boolean {
  return ch >= 48 && ch <= 57;
}

function isHexDigit(ch: number): boolean {
  return (
    (ch >= 48 && ch <= 57) ||
    (ch >= 65 && ch <= 70) ||
    (ch >= 97 && ch <= 102)
  );
}

function isOctalDigit(ch: number): boolean {
  return ch >= 48 && ch <= 55;
}

function isBinaryDigit(ch: number): boolean {
  return ch === 48 || ch === 49;
}

function isUpperAscii(ch: number): boolean {
  return ch >= 65 && ch <= 90;
}

function isLowerAscii(ch: number): boolean {
  return ch >= 97 && ch <= 122;
}

function isIdentStart(ch: number): boolean {
  return isUpperAscii(ch) || isLowerAscii(ch) || ch === 95 || ch === 36;
}

function isIdentChar(ch: number): boolean {
  return isIdentStart(ch) || isDigit(ch);
}

function isAlphaStart(ch: number): boolean {
  return isUpperAscii(ch) || isLowerAscii(ch) || ch === 95;
}

function isAlphaNumChar(ch: number): boolean {
  return isAlphaStart(ch) || isDigit(ch);
}

function isHorizontalSpace(ch: number): boolean {
  return ch === 32 || ch === 9;
}

function isWhitespace(ch: number): boolean {
  return ch === 32 || ch === 9 || ch === 10 || ch === 13;
}

function isUpperStartTypeName(word: string): boolean {
  if (word.length === 0) return false;
  const first = word.charCodeAt(0);
  if (!isUpperAscii(first)) return false;
  if (word.length === 1) return true;
  for (let i = 1; i < word.length; i++) {
    if (isLowerAscii(word.charCodeAt(i))) return true;
  }
  return false;
}

function skipHorizontalSpaces(code: string, i: number): number {
  const n = code.length;
  while (i < n && isHorizontalSpace(code.charCodeAt(i))) {
    i++;
  }
  return i;
}

function isAtLineStart(code: string, pos: number): boolean {
  let i = pos - 1;
  while (i >= 0) {
    const ch = code.charCodeAt(i);
    if (ch === 10 || ch === 13) return true;
    if (!isHorizontalSpace(ch)) return false;
    i--;
  }
  return true;
}

function scanLineComment(code: string, posAfterPrefix: number): number {
  const nl = code.indexOf("\n", posAfterPrefix);
  return nl === -1 ? code.length : nl;
}

function scanBlockComment(code: string, posAfterOpen: number, closeDelim: string): number {
  const idx = code.indexOf(closeDelim, posAfterOpen);
  return idx === -1 ? code.length : idx + closeDelim.length;
}

function scanQuotedString(
  code: string,
  start: number,
  quoteCode: number,
  allowEscape: boolean,
  allowMultiline: boolean,
  doubleQuoteEscape = false
): number {
  const n = code.length;
  let i = start + 1;
  while (i < n) {
    const ch = code.charCodeAt(i);
    if (!allowMultiline && (ch === 10 || ch === 13)) {
      return i;
    }
    if (allowEscape && ch === 92 /* \ */) {
      i += 2;
      continue;
    }
    if (doubleQuoteEscape && ch === quoteCode && code.charCodeAt(i + 1) === quoteCode) {
      i += 2;
      continue;
    }
    if (ch === quoteCode) {
      return i + 1;
    }
    i++;
  }
  return n;
}

function scanTripleString(code: string, start: number, triple: string): number {
  const n = code.length;
  let i = start + 3;
  while (i < n) {
    if (code.charCodeAt(i) === 92 /* \ */) {
      i += 2;
      continue;
    }
    if (code.startsWith(triple, i)) {
      return i + 3;
    }
    i++;
  }
  return n;
}

function scanNumber(code: string, start: number, allowPercentSuffix = false): number {
  const n = code.length;
  let i = start;

  if (code.charCodeAt(i) === 48 /* 0 */ && i + 1 < n) {
    const next = code.charCodeAt(i + 1);
    if (next === 120 || next === 88) {
      i += 2;
      while (i < n && (isHexDigit(code.charCodeAt(i)) || code.charCodeAt(i) === 95)) i++;
      while (i < n && isAlphaNumChar(code.charCodeAt(i))) i++;
      return i;
    }
    if (next === 98 || next === 66) {
      i += 2;
      while (i < n && (isBinaryDigit(code.charCodeAt(i)) || code.charCodeAt(i) === 95)) i++;
      while (i < n && isAlphaNumChar(code.charCodeAt(i))) i++;
      return i;
    }
    if (next === 111 || next === 79) {
      i += 2;
      while (i < n && (isOctalDigit(code.charCodeAt(i)) || code.charCodeAt(i) === 95)) i++;
      while (i < n && isAlphaNumChar(code.charCodeAt(i))) i++;
      return i;
    }
  }

  while (i < n && (isDigit(code.charCodeAt(i)) || code.charCodeAt(i) === 95)) {
    i++;
  }

  if (i < n && code.charCodeAt(i) === 46 /* . */ && isDigit(code.charCodeAt(i + 1))) {
    i++;
    while (i < n && (isDigit(code.charCodeAt(i)) || code.charCodeAt(i) === 95)) {
      i++;
    }
  }

  if (i < n && (code.charCodeAt(i) === 101 || code.charCodeAt(i) === 69)) {
    const afterE = code.charCodeAt(i + 1);
    const hasSign = afterE === 43 || afterE === 45;
    const expDigitPos = hasSign ? i + 2 : i + 1;
    if (isDigit(code.charCodeAt(expDigitPos))) {
      i = expDigitPos;
      while (i < n && (isDigit(code.charCodeAt(i)) || code.charCodeAt(i) === 95)) {
        i++;
      }
    }
  }

  while (i < n && isAlphaNumChar(code.charCodeAt(i))) {
    i++;
  }
  if (allowPercentSuffix && i < n && code.charCodeAt(i) === 37 /* % */) {
    i++;
  }
  return i;
}

function scanRustRawString(code: string, start: number): number | null {
  const n = code.length;
  let hashes = 0;
  let i = start + 1;
  while (i < n && code.charCodeAt(i) === 35 /* # */) {
    hashes++;
    i++;
  }
  if (i >= n || code.charCodeAt(i) !== 34 /* " */) return null;
  i++;
  while (i < n) {
    if (code.charCodeAt(i) === 34 /* " */) {
      let matched = 0;
      while (matched < hashes && code.charCodeAt(i + 1 + matched) === 35) {
        matched++;
      }
      if (matched === hashes) {
        return i + 1 + hashes;
      }
    }
    i++;
  }
  return n;
}

function scanRustSingleQuote(code: string, start: number): { kind: HighlightTokenKind | null; end: number } {
  const n = code.length;
  if (start + 1 >= n) return { kind: null, end: start + 1 };
  const next = code.charCodeAt(start + 1);

  if (next === 92 /* \ */) {
    let i = start + 3;
    const limit = Math.min(n, start + 14);
    while (i < limit) {
      const ch = code.charCodeAt(i);
      if (ch === 10 || ch === 13) break;
      if (ch === 39 /* ' */) return { kind: "string", end: i + 1 };
      i++;
    }
    return { kind: null, end: start + 1 };
  }

  if (start + 2 < n && next !== 10 && next !== 13 && code.charCodeAt(start + 2) === 39) {
    return { kind: "string", end: start + 3 };
  }

  if (isAlphaStart(next)) {
    let i = start + 2;
    while (i < n && isAlphaNumChar(code.charCodeAt(i))) i++;
    return { kind: null, end: i };
  }

  return { kind: null, end: start + 1 };
}

function isFollowedByParen(code: string, pos: number): boolean {
  const afterWs = skipHorizontalSpaces(code, pos);
  return code.charCodeAt(afterWs) === 40; /* ( */
}

function scanCStyle(code: string, spec: LangSpec): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const n = code.length;
  let i = 0;
  let prevKeyword = "";

  while (i < n) {
    const ch = code.charCodeAt(i);

    if (isWhitespace(ch)) {
      i++;
      continue;
    }

    // Comments
    if (ch === 47 /* / */) {
      const next = code.charCodeAt(i + 1);
      if (next === 47 /* // */) {
        const end = scanLineComment(code, i + 2);
        tokens.push({ kind: "comment", start: i, end });
        i = end;
        continue;
      }
      if (next === 42 /* /* */) {
        const end = scanBlockComment(code, i + 2, "*/");
        tokens.push({ kind: "comment", start: i, end });
        i = end;
        continue;
      }
    }

    // C/C++ preprocessor directives (#include, #define, ...)
    if (spec.preprocessorHash && ch === 35 /* # */ && isAtLineStart(code, i)) {
      const identStart = skipHorizontalSpaces(code, i + 1);
      if (identStart < n && isAlphaStart(code.charCodeAt(identStart))) {
        let end = identStart + 1;
        while (end < n && isAlphaNumChar(code.charCodeAt(end))) end++;
        tokens.push({ kind: "keyword", start: i, end });
        prevKeyword = "";
        i = end;
        continue;
      }
    }

    // C# verbatim strings @"..."
    if (spec.csharpVerbatim && ch === 64 /* @ */ && code.charCodeAt(i + 1) === 34 /* " */) {
      const end = scanQuotedString(code, i + 1, 34, false, true, true);
      tokens.push({ kind: "string", start: i, end });
      prevKeyword = "";
      i = end;
      continue;
    }

    // Annotations / decorators
    if (spec.atAnnotation && ch === 64 /* @ */ && isAlphaStart(code.charCodeAt(i + 1))) {
      let end = i + 2;
      while (end < n && isAlphaNumChar(code.charCodeAt(end))) end++;
      tokens.push({ kind: "type", start: i, end });
      prevKeyword = "";
      i = end;
      continue;
    }

    // Rust raw strings r"...", r#"..."#
    if (spec.rustChar && ch === 114 /* r */) {
      const rawEnd = scanRustRawString(code, i);
      if (rawEnd !== null) {
        tokens.push({ kind: "string", start: i, end: rawEnd });
        prevKeyword = "";
        i = rawEnd;
        continue;
      }
    }

    // Rust char literals vs lifetimes
    if (spec.rustChar && ch === 39 /* ' */) {
      const res = scanRustSingleQuote(code, i);
      if (res.kind) {
        tokens.push({ kind: res.kind, start: i, end: res.end });
      }
      prevKeyword = "";
      i = res.end;
      continue;
    }

    // Triple-quoted double strings (Java, C#, Swift, Kotlin)
    if (spec.tripleDouble && code.startsWith('"""', i)) {
      const end = scanTripleString(code, i, '"""');
      tokens.push({ kind: "string", start: i, end });
      prevKeyword = "";
      i = end;
      continue;
    }

    // Standard strings
    if (ch === 34 /* " */ || ch === 39 /* ' */) {
      const end = scanQuotedString(code, i, ch, true, false);
      tokens.push({ kind: "string", start: i, end });
      prevKeyword = "";
      i = end;
      continue;
    }

    // Backtick strings (JS/TS template literals, Go raw strings)
    if (spec.backtick && ch === 96 /* ` */) {
      const end = scanQuotedString(code, i, 96, spec.backtickEscape ?? false, true);
      tokens.push({ kind: "string", start: i, end });
      prevKeyword = "";
      i = end;
      continue;
    }

    // Numbers
    if (isDigit(ch)) {
      const end = scanNumber(code, i);
      tokens.push({ kind: "number", start: i, end });
      prevKeyword = "";
      i = end;
      continue;
    }

    // Identifiers
    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < n && isIdentChar(code.charCodeAt(end))) end++;
      const word = code.slice(i, end);

      if (spec.keywords.has(word)) {
        tokens.push({ kind: "keyword", start: i, end });
        prevKeyword = word;
      } else if (spec.types?.has(word)) {
        tokens.push({ kind: "type", start: i, end });
        prevKeyword = "";
      } else if (C_LIKE_TYPE_DECL_KEYWORDS.has(prevKeyword) && isAlphaStart(ch)) {
        tokens.push({ kind: "type", start: i, end });
        prevKeyword = "";
      } else if (isFollowedByParen(code, end)) {
        tokens.push({ kind: "func", start: i, end });
        prevKeyword = "";
      } else if (isUpperStartTypeName(word)) {
        tokens.push({ kind: "type", start: i, end });
        prevKeyword = "";
      } else {
        prevKeyword = "";
      }
      i = end;
      continue;
    }

    if (ch !== 46 /* . */) {
      prevKeyword = "";
    }
    i++;
  }

  return tokens;
}

function scanPythonStringPrefix(code: string, start: number): number {
  const n = code.length;
  const isPrefixChar = (c: number): boolean =>
    c === 102 || c === 70 || c === 114 || c === 82 || c === 98 || c === 66 || c === 117 || c === 85;
  if (!isPrefixChar(code.charCodeAt(start))) return -1;
  if (start + 1 < n && (code.charCodeAt(start + 1) === 34 || code.charCodeAt(start + 1) === 39)) {
    return start + 1;
  }
  if (
    start + 2 < n &&
    isPrefixChar(code.charCodeAt(start + 1)) &&
    (code.charCodeAt(start + 2) === 34 || code.charCodeAt(start + 2) === 39)
  ) {
    return start + 2;
  }
  return -1;
}

function scanShellVar(code: string, start: number): number {
  const n = code.length;
  if (start + 1 >= n) return -1;
  const next = code.charCodeAt(start + 1);

  if (next === 123 /* { */) {
    let i = start + 2;
    while (i < n) {
      const ch = code.charCodeAt(i);
      if (ch === 10 || ch === 13) return -1;
      if (ch === 125 /* } */) return i + 1;
      i++;
    }
    return -1;
  }

  if (isAlphaStart(next) || isDigit(next)) {
    let i = start + 2;
    while (i < n && isAlphaNumChar(code.charCodeAt(i))) i++;
    return i;
  }

  // Special shell parameters ($?, $@, $*, $#, $$, $!, $-)
  if (
    next === 63 ||
    next === 64 ||
    next === 42 ||
    next === 35 ||
    next === 36 ||
    next === 33 ||
    next === 45
  ) {
    return start + 2;
  }

  return -1;
}

function isYamlKeyBoundary(code: string, pos: number): boolean {
  let i = pos - 1;
  while (i >= 0) {
    const ch = code.charCodeAt(i);
    if (ch === 10 || ch === 13 || ch === 123 /* { */ || ch === 44 /* , */) return true;
    if (isHorizontalSpace(ch)) {
      i--;
      continue;
    }
    if (ch === 45 /* - */ && (i === 0 || isWhitespace(code.charCodeAt(i - 1)))) {
      i--;
      continue;
    }
    return false;
  }
  return true;
}

function scanHashStyle(code: string, spec: LangSpec): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const n = code.length;
  let i = 0;

  while (i < n) {
    const ch = code.charCodeAt(i);

    if (isWhitespace(ch)) {
      i++;
      continue;
    }

    // Comments (# ...)
    if (ch === 35 /* # */) {
      const needsBoundary = spec.hashNeedsBoundary ?? false;
      if (!needsBoundary || i === 0 || isWhitespace(code.charCodeAt(i - 1))) {
        const end = scanLineComment(code, i + 1);
        tokens.push({ kind: "comment", start: i, end });
        i = end;
        continue;
      }
    }

    // TOML section headers [table] or [[array_of_tables]]
    if (spec.tomlHeadersAndKeys && ch === 91 /* [ */ && isAtLineStart(code, i)) {
      const doubleBracket = code.charCodeAt(i + 1) === 91;
      let j = i + (doubleBracket ? 2 : 1);
      let inQuote = 0;
      let closedAt = -1;
      while (j < n) {
        const c = code.charCodeAt(j);
        if (c === 10 || c === 13) break;
        if (inQuote !== 0) {
          if (inQuote === 34 && c === 92) {
            j += 2;
            continue;
          }
          if (c === inQuote) inQuote = 0;
        } else if (c === 34 || c === 39) {
          inQuote = c;
        } else if (c === 35 /* # */) {
          break;
        } else if (c === 93 /* ] */) {
          if (doubleBracket) {
            if (code.charCodeAt(j + 1) === 93) {
              closedAt = j + 2;
              break;
            }
          } else {
            closedAt = j + 1;
            break;
          }
        }
        j++;
      }
      if (closedAt !== -1) {
        tokens.push({ kind: "type", start: i, end: closedAt });
        i = closedAt;
        continue;
      }
    }

    // Python prefixed strings (f"...", r'...', fr"""...""")
    if (spec.pythonStringPrefix) {
      const quotePos = scanPythonStringPrefix(code, i);
      if (quotePos !== -1) {
        const q = code.charCodeAt(quotePos);
        let end: number;
        if (q === 34 && spec.tripleDouble && code.startsWith('"""', quotePos)) {
          end = scanTripleString(code, quotePos, '"""');
        } else if (q === 39 && spec.tripleSingle && code.startsWith("'''", quotePos)) {
          end = scanTripleString(code, quotePos, "'''");
        } else {
          end = scanQuotedString(code, quotePos, q, true, false);
        }
        tokens.push({ kind: "string", start: i, end });
        i = end;
        continue;
      }
    }

    // Triple-quoted strings
    if (spec.tripleDouble && code.startsWith('"""', i)) {
      const end = scanTripleString(code, i, '"""');
      tokens.push({ kind: "string", start: i, end });
      i = end;
      continue;
    }
    if (spec.tripleSingle && code.startsWith("'''", i)) {
      const end = scanTripleString(code, i, "'''");
      tokens.push({ kind: "string", start: i, end });
      i = end;
      continue;
    }

    // Quoted strings
    if (ch === 34 /* " */) {
      const end = scanQuotedString(code, i, 34, true, !spec.tripleDouble);
      tokens.push({ kind: "string", start: i, end });
      i = end;
      continue;
    }
    if (ch === 39 /* ' */) {
      const allowEsc = spec.singleQuoteEscape ?? false;
      const dblEsc = spec.singleQuoteDoubleEscape ?? false;
      const end = scanQuotedString(code, i, 39, allowEsc, !spec.tripleSingle && allowEsc, dblEsc);
      tokens.push({ kind: "string", start: i, end });
      i = end;
      continue;
    }
    if (spec.backtick && ch === 96 /* ` */) {
      const end = scanQuotedString(code, i, 96, true, true);
      tokens.push({ kind: "string", start: i, end });
      i = end;
      continue;
    }

    // Shell variables ($VAR, ${VAR})
    if (spec.shellVars && ch === 36 /* $ */) {
      const end = scanShellVar(code, i);
      if (end !== -1) {
        tokens.push({ kind: "type", start: i, end });
        i = end;
        continue;
      }
    }

    // Decorators (@decorator)
    if (spec.atAnnotation && ch === 64 /* @ */ && isAlphaStart(code.charCodeAt(i + 1))) {
      let end = i + 2;
      while (end < n && isAlphaNumChar(code.charCodeAt(end))) end++;
      tokens.push({ kind: "type", start: i, end });
      i = end;
      continue;
    }

    // Numbers
    if (isDigit(ch)) {
      const prev = i > 0 ? code.charCodeAt(i - 1) : 32;
      const end = scanNumber(code, i);
      const next = code.charCodeAt(end);
      const standalone =
        !(spec.hyphenatedIdentifiers && (prev === 45 || next === 45 || next === 46));
      if (standalone) {
        tokens.push({ kind: "number", start: i, end });
      }
      i = end;
      continue;
    }

    // YAML unquoted mapping key
    if (spec.yamlKeys && isAlphaStart(ch) && isYamlKeyBoundary(code, i)) {
      let end = i + 1;
      while (
        end < n &&
        (isAlphaNumChar(code.charCodeAt(end)) ||
          code.charCodeAt(end) === 45 /* - */ ||
          code.charCodeAt(end) === 46 /* . */)
      ) {
        end++;
      }
      const colonPos = skipHorizontalSpaces(code, end);
      const afterColon = code.charCodeAt(colonPos + 1);
      if (
        code.charCodeAt(colonPos) === 58 /* : */ &&
        (colonPos + 1 >= n || isWhitespace(afterColon))
      ) {
        tokens.push({ kind: "keyword", start: i, end });
        i = colonPos + 1;
        continue;
      }
    }

    // TOML unquoted key before `=`
    if (spec.tomlHeadersAndKeys && isAlphaStart(ch)) {
      const prev = i > 0 ? code.charCodeAt(i - 1) : 10;
      if (isAtLineStart(code, i) || prev === 123 || prev === 44 || isHorizontalSpace(prev)) {
        let end = i + 1;
        while (
          end < n &&
          (isAlphaNumChar(code.charCodeAt(end)) ||
            code.charCodeAt(end) === 45 /* - */ ||
            code.charCodeAt(end) === 46 /* . */)
        ) {
          end++;
        }
        const eqPos = skipHorizontalSpaces(code, end);
        if (code.charCodeAt(eqPos) === 61 /* = */ && code.charCodeAt(eqPos + 1) !== 61) {
          tokens.push({ kind: "keyword", start: i, end });
          i = eqPos + 1;
          continue;
        }
      }
    }

    // Identifiers, keywords, types, func calls
    if (isAlphaStart(ch)) {
      let end = i + 1;
      while (end < n && isAlphaNumChar(code.charCodeAt(end))) end++;
      const word = code.slice(i, end);
      const lookup = spec.caseInsensitiveKeywords ? word.toUpperCase() : word;
      const prev = i > 0 ? code.charCodeAt(i - 1) : 32;
      const next = code.charCodeAt(end);
      const hyphenBlocked =
        spec.hyphenatedIdentifiers === true && (prev === 45 /* - */ || next === 45 /* - */);

      if (!hyphenBlocked) {
        if (spec.keywords.has(lookup)) {
          tokens.push({ kind: "keyword", start: i, end });
        } else if (spec.types?.has(word)) {
          tokens.push({ kind: "type", start: i, end });
        } else if (isFollowedByParen(code, end)) {
          tokens.push({ kind: "func", start: i, end });
        } else if (!spec.yamlKeys && !spec.tomlHeadersAndKeys && isUpperStartTypeName(word)) {
          tokens.push({ kind: "type", start: i, end });
        }
      }
      i = end;
      continue;
    }

    i++;
  }

  return tokens;
}

function scanSql(code: string, spec: LangSpec): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const n = code.length;
  let i = 0;

  while (i < n) {
    const ch = code.charCodeAt(i);

    if (isWhitespace(ch)) {
      i++;
      continue;
    }

    if (ch === 45 /* - */ && code.charCodeAt(i + 1) === 45) {
      const end = scanLineComment(code, i + 2);
      tokens.push({ kind: "comment", start: i, end });
      i = end;
      continue;
    }

    if (ch === 47 /* / */ && code.charCodeAt(i + 1) === 42) {
      const end = scanBlockComment(code, i + 2, "*/");
      tokens.push({ kind: "comment", start: i, end });
      i = end;
      continue;
    }

    if (ch === 39 /* ' */) {
      const end = scanQuotedString(code, i, 39, true, true, true);
      tokens.push({ kind: "string", start: i, end });
      i = end;
      continue;
    }

    // Quoted SQL identifiers ("col" or `col`) — skip without highlighting contents as keywords
    if (ch === 34 /* " */ || ch === 96 /* ` */) {
      i = scanQuotedString(code, i, ch, false, false, true);
      continue;
    }

    if (isDigit(ch)) {
      const end = scanNumber(code, i);
      tokens.push({ kind: "number", start: i, end });
      i = end;
      continue;
    }

    if (isAlphaStart(ch)) {
      let end = i + 1;
      while (end < n && isAlphaNumChar(code.charCodeAt(end))) end++;
      const upper = code.slice(i, end).toUpperCase();
      if (spec.keywords.has(upper)) {
        tokens.push({ kind: "keyword", start: i, end });
      } else if (spec.types?.has(upper)) {
        tokens.push({ kind: "type", start: i, end });
      } else if (isFollowedByParen(code, end)) {
        tokens.push({ kind: "func", start: i, end });
      }
      i = end;
      continue;
    }

    i++;
  }

  return tokens;
}

function scanJson(code: string, spec: LangSpec): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const n = code.length;
  let i = 0;

  while (i < n) {
    const ch = code.charCodeAt(i);

    if (isWhitespace(ch)) {
      i++;
      continue;
    }

    if (ch === 47 /* / */) {
      const next = code.charCodeAt(i + 1);
      if (next === 47) {
        const end = scanLineComment(code, i + 2);
        tokens.push({ kind: "comment", start: i, end });
        i = end;
        continue;
      }
      if (next === 42) {
        const end = scanBlockComment(code, i + 2, "*/");
        tokens.push({ kind: "comment", start: i, end });
        i = end;
        continue;
      }
    }

    if (ch === 34 /* " */) {
      const end = scanQuotedString(code, i, 34, true, false);
      let after = end;
      while (after < n && isWhitespace(code.charCodeAt(after))) after++;
      const kind: HighlightTokenKind = code.charCodeAt(after) === 58 /* : */ ? "type" : "string";
      tokens.push({ kind, start: i, end });
      i = end;
      continue;
    }

    if ((ch === 45 /* - */ && isDigit(code.charCodeAt(i + 1))) || isDigit(ch)) {
      const numStart = ch === 45 ? i + 1 : i;
      const end = scanNumber(code, numStart);
      tokens.push({ kind: "number", start: i, end });
      i = end;
      continue;
    }

    if (isAlphaStart(ch)) {
      let end = i + 1;
      while (end < n && isAlphaNumChar(code.charCodeAt(end))) end++;
      if (spec.keywords.has(code.slice(i, end))) {
        tokens.push({ kind: "keyword", start: i, end });
      }
      i = end;
      continue;
    }

    i++;
  }

  return tokens;
}

function isMarkupNameChar(ch: number): boolean {
  return isAlphaNumChar(ch) || ch === 45 /* - */ || ch === 58 /* : */ || ch === 46 /* . */;
}

function scanMarkup(code: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const n = code.length;
  let i = 0;
  let inTag = false;

  while (i < n) {
    const ch = code.charCodeAt(i);

    if (!inTag) {
      if (ch === 60 /* < */) {
        if (code.startsWith("<!--", i)) {
          const end = scanBlockComment(code, i + 4, "-->");
          tokens.push({ kind: "comment", start: i, end });
          i = end;
          continue;
        }
        if (code.startsWith("<![CDATA[", i)) {
          i = scanBlockComment(code, i + 9, "]]>");
          continue;
        }
        let nameStart = i + 1;
        if (code.charCodeAt(nameStart) === 47 /* / */) nameStart++;
        if (code.charCodeAt(nameStart) === 33 /* ! */ || code.charCodeAt(nameStart) === 63 /* ? */) {
          nameStart++;
        }
        if (nameStart < n && isAlphaStart(code.charCodeAt(nameStart))) {
          let end = nameStart + 1;
          while (end < n && isMarkupNameChar(code.charCodeAt(end))) end++;
          const tokStart = code.charCodeAt(i + 1) === 33 || code.charCodeAt(i + 1) === 63 ? i + 1 : nameStart;
          tokens.push({ kind: "keyword", start: tokStart, end });
          inTag = true;
          i = end;
          continue;
        }
      }
      i++;
      continue;
    }

    // Inside <tag ...>
    if (isWhitespace(ch)) {
      i++;
      continue;
    }
    if (ch === 62 /* > */) {
      inTag = false;
      i++;
      continue;
    }
    if (ch === 47 /* / */ && code.charCodeAt(i + 1) === 62 /* > */) {
      inTag = false;
      i += 2;
      continue;
    }
    if (ch === 34 /* " */ || ch === 39 /* ' */) {
      const end = scanQuotedString(code, i, ch, false, true);
      tokens.push({ kind: "string", start: i, end });
      i = end;
      continue;
    }
    if (ch === 60 /* < */) {
      inTag = false;
      i++;
      continue;
    }
    if (isAlphaStart(ch) || ch === 58 /* : */ || ch === 64 /* @ */) {
      let end = i + 1;
      while (end < n && (isMarkupNameChar(code.charCodeAt(end)) || code.charCodeAt(end) === 64)) {
        end++;
      }
      tokens.push({ kind: "type", start: i, end });
      i = end;
      continue;
    }

    i++;
  }

  return tokens;
}

function isCssIdentChar(ch: number): boolean {
  return isAlphaNumChar(ch) || ch === 45 /* - */;
}

function scanStylesheet(code: string, spec: LangSpec): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const n = code.length;
  let i = 0;
  let nextDelimPos = -1;
  let parenChunkStart = -1;
  let parenChunkEnd = -1;
  let parenHasUnmatchedClose: Uint8Array | null = null;

  const isCssPropertyFast = (start: number, end: number, prev: number): boolean => {
    if (prev === 46 /* . */ || prev === 35 /* # */ || prev === 58 /* : */) return false;
    const colonPos = skipHorizontalSpaces(code, end);
    if (code.charCodeAt(colonPos) !== 58 /* : */) return false;
    if (code.charCodeAt(colonPos + 1) === 58 /* :: */) return false;

    if (nextDelimPos <= colonPos) {
      let d = colonPos + 1;
      while (d < n) {
        const ch = code.charCodeAt(d);
        if (ch === 10 || ch === 13 || ch === 59 /* ; */ || ch === 125 /* } */ || ch === 123 /* { */) {
          break;
        }
        d++;
      }
      nextDelimPos = d;
      parenHasUnmatchedClose = null;
    }

    // Only `{` before `;`, `}`, `\n`, `\r`, or EOF can return `false`; everything else returns `true` even if `)` comes first.
    if (nextDelimPos >= n || code.charCodeAt(nextDelimPos) !== 123 /* { */) {
      return true;
    }

    const scanStart = colonPos + 1;
    if (parenHasUnmatchedClose !== null && scanStart >= parenChunkStart && scanStart <= parenChunkEnd) {
      return (parenHasUnmatchedClose[scanStart - parenChunkStart] ?? 0) === 1;
    }

    if (nextDelimPos - scanStart <= 64) {
      let localParen = 0;
      for (let j = scanStart; j < nextDelimPos; j++) {
        const ch = code.charCodeAt(j);
        if (ch === 40 /* ( */) {
          localParen++;
        } else if (ch === 41 /* ) */) {
          if (localParen === 0) return true;
          localParen--;
        }
      }
      return false;
    }

    parenChunkStart = scanStart;
    parenChunkEnd = nextDelimPos;
    const len = parenChunkEnd - parenChunkStart;
    const arr = new Uint8Array(len + 1);
    let availClose = 0;
    for (let k = parenChunkEnd - 1; k >= parenChunkStart; k--) {
      const ch = code.charCodeAt(k);
      if (ch === 41 /* ) */) {
        availClose++;
      } else if (ch === 40 /* ( */) {
        if (availClose > 0) availClose--;
      }
      arr[k - parenChunkStart] = availClose > 0 ? 1 : 0;
    }
    parenHasUnmatchedClose = arr;
    return (arr[0] ?? 0) === 1;
  };

  while (i < n) {
    const ch = code.charCodeAt(i);

    if (isWhitespace(ch)) {
      i++;
      continue;
    }

    if (ch === 47 /* / */) {
      const next = code.charCodeAt(i + 1);
      if (next === 42 /* /* */) {
        const end = scanBlockComment(code, i + 2, "*/");
        tokens.push({ kind: "comment", start: i, end });
        i = end;
        continue;
      }
      if (spec.lineCommentSlash && next === 47 /* // */) {
        const end = scanLineComment(code, i + 2);
        tokens.push({ kind: "comment", start: i, end });
        i = end;
        continue;
      }
    }

    if (ch === 34 /* " */ || ch === 39 /* ' */) {
      const end = scanQuotedString(code, i, ch, true, false);
      tokens.push({ kind: "string", start: i, end });
      i = end;
      continue;
    }

    // @rules (@media, @keyframes, @import, ...)
    if (ch === 64 /* @ */ && isAlphaStart(code.charCodeAt(i + 1))) {
      let end = i + 2;
      while (end < n && isCssIdentChar(code.charCodeAt(end))) end++;
      tokens.push({ kind: "keyword", start: i, end });
      i = end;
      continue;
    }

    // SCSS/LESS $variables
    if (spec.lineCommentSlash && ch === 36 /* $ */ && isAlphaStart(code.charCodeAt(i + 1))) {
      let end = i + 2;
      while (end < n && isCssIdentChar(code.charCodeAt(end))) end++;
      tokens.push({ kind: "type", start: i, end });
      i = end;
      continue;
    }

    // #hex colors (#fff, #7f2cdd, #00000080)
    if (ch === 35 /* # */ && isHexDigit(code.charCodeAt(i + 1))) {
      let end = i + 2;
      while (end < n && isHexDigit(code.charCodeAt(end))) end++;
      const hexLen = end - (i + 1);
      const next = code.charCodeAt(end);
      const validHexLen = hexLen === 3 || hexLen === 4 || hexLen === 6 || hexLen === 8;
      if (validHexLen && !isCssIdentChar(next)) {
        const restLine = skipHorizontalSpaces(code, end);
        if (code.charCodeAt(restLine) !== 123 /* { */) {
          tokens.push({ kind: "number", start: i, end });
          i = end;
          continue;
        }
      }
    }

    // Numbers with optional leading sign/decimal and CSS units (12px, -0.5em, 50%, .5rem)
    const prev = i > 0 ? code.charCodeAt(i - 1) : 32;
    const isSignedNum =
      ch === 45 /* - */ &&
      !isCssIdentChar(prev) &&
      (isDigit(code.charCodeAt(i + 1)) ||
        (code.charCodeAt(i + 1) === 46 && isDigit(code.charCodeAt(i + 2))));
    const isLeadingDotNum =
      ch === 46 /* . */ && !isCssIdentChar(prev) && isDigit(code.charCodeAt(i + 1));

    if (isDigit(ch) || isSignedNum || isLeadingDotNum) {
      let end: number;
      if (isLeadingDotNum || (isSignedNum && code.charCodeAt(i + 1) === 46)) {
        let j = isSignedNum ? i + 2 : i + 1;
        while (j < n && isDigit(code.charCodeAt(j))) j++;
        while (j < n && isAlphaNumChar(code.charCodeAt(j))) j++;
        if (j < n && code.charCodeAt(j) === 37) j++;
        end = j;
      } else {
        end = scanNumber(code, isSignedNum ? i + 1 : i, true);
      }
      tokens.push({ kind: "number", start: i, end });
      i = end;
      continue;
    }

    // CSS property names, custom properties (--foo), and functions (calc(, var(, url()
    if (isAlphaStart(ch) || (ch === 45 && code.charCodeAt(i + 1) === 45)) {
      let end = i + 1;
      while (end < n && isCssIdentChar(code.charCodeAt(end))) end++;
      if (isCssPropertyFast(i, end, prev)) {
        tokens.push({ kind: "keyword", start: i, end });
      } else if (code.charCodeAt(end) === 40 /* ( */ && prev !== 58 /* : */) {
        tokens.push({ kind: "func", start: i, end });
      }
      i = end;
      continue;
    }

    i++;
  }

  return tokens;
}

export function tokenizeCode(code: string, lang: string): HighlightToken[] {
  if (code.length === 0 || code.length > MAX_TOKENIZE_CHARS) return [];
  const norm = lang.trim().toLowerCase();
  if (UNSUPPORTED_LANGS.has(norm)) return [];

  const spec = LANG_SPECS[norm];
  if (!spec) return [];

  switch (spec.family) {
    case "c-like":
      return scanCStyle(code, spec);
    case "hash":
      return scanHashStyle(code, spec);
    case "sql":
      return scanSql(code, spec);
    case "json":
      return scanJson(code, spec);
    case "markup":
      return scanMarkup(code);
    case "stylesheet":
      return scanStylesheet(code, spec);
  }
}

interface TextSegment {
  node: Text;
  start: number;
  end: number;
  raw: string;
  hasZwsp: boolean;
  domOffsets: Int32Array | null;
}

function collectCodeBodySegments(codeBody: Element): { text: string; segments: TextSegment[] } {
  let out = "";
  const segments: TextSegment[] = [];

  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.nodeValue ?? "";
      if (raw.length === 0) return;
      const hasZwsp = raw.indexOf("\u200B") !== -1;
      const cleaned = hasZwsp ? raw.replace(/\u200B/g, "") : raw;
      if (cleaned.length === 0) return;
      const start = out.length;
      out += cleaned;
      segments.push({
        node: node as Text,
        start,
        end: out.length,
        raw,
        hasZwsp,
        domOffsets: null,
      });
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.tagName === "BR") {
      if (el.dataset.mdTrailing !== "1") out += "\n";
      return;
    }
    if ((el.tagName === "DIV" || el.tagName === "P") && out !== "" && !out.endsWith("\n")) {
      out += "\n";
    }
    for (const ch of Array.from(el.childNodes)) {
      walk(ch);
    }
  };

  for (const ch of Array.from(codeBody.childNodes)) {
    walk(ch);
  }
  return { text: out, segments };
}

function findSegment(
  segments: readonly TextSegment[],
  offset: number,
  isEnd: boolean
): TextSegment | null {
  let lo = 0;
  let hi = segments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const seg = segments[mid];
    if (!seg) return null;
    if (isEnd) {
      if (offset <= seg.start) {
        hi = mid - 1;
      } else if (offset > seg.end) {
        lo = mid + 1;
      } else {
        return seg;
      }
    } else {
      if (offset < seg.start) {
        hi = mid - 1;
      } else if (offset >= seg.end) {
        lo = mid + 1;
      } else {
        return seg;
      }
    }
  }
  return null;
}

function resolveDomOffset(seg: TextSegment, cleanOffset: number): number {
  const rel = cleanOffset - seg.start;
  if (!seg.hasZwsp) return rel;
  let map = seg.domOffsets;
  if (!map) {
    const cleanLen = seg.end - seg.start;
    map = new Int32Array(cleanLen + 1);
    map[0] = 0;
    let seen = 0;
    for (let i = 0; i < seg.raw.length; i++) {
      if (seg.raw.charCodeAt(i) !== 0x200b) {
        seen++;
        map[seen] = i + 1;
      }
    }
    seg.domOffsets = map;
  }
  return map[rel] ?? seg.raw.length;
}

export function getHighlightApi(): {
  registry: HighlightRegistry;
  HighlightCtor: HighlightCtor;
  StaticRangeCtor: StaticRangeCtor | null;
} | null {
  const g = globalThis as unknown as {
    CSS?: { highlights?: HighlightRegistry };
    Highlight?: HighlightCtor;
    StaticRange?: StaticRangeCtor;
  };
  const registry = g.CSS?.highlights;
  const HighlightCtor = g.Highlight;
  if (
    !registry ||
    typeof registry.set !== "function" ||
    typeof registry.delete !== "function" ||
    typeof HighlightCtor !== "function"
  ) {
    return null;
  }
  const StaticRangeCtor = typeof g.StaticRange === "function" ? g.StaticRange : null;
  return { registry, HighlightCtor, StaticRangeCtor };
}

type HighlightBuckets = Record<HighlightTokenKind, AbstractRange[]>;

interface CachedCodeBlock {
  lang: string;
  text: string;
  codeBody: Element;
  childCount: number;
  firstChild: Node | null;
  segmentNodes: Text[];
  buckets: HighlightBuckets;
}

function createEmptyBuckets(): HighlightBuckets {
  return {
    comment: [],
    string: [],
    keyword: [],
    type: [],
    number: [],
    func: [],
  };
}

function segmentsMatchNodes(segments: readonly TextSegment[], cachedNodes: readonly Text[]): boolean {
  if (segments.length !== cachedNodes.length) return false;
  for (let i = 0; i < segments.length; i++) {
    if (segments[i]!.node !== cachedNodes[i]) return false;
  }
  return true;
}

function appendBlockBuckets(globalBuckets: HighlightBuckets, blockBuckets: HighlightBuckets): boolean {
  let fullKinds = 0;
  for (const kind of HL_KINDS) {
    const dest = globalBuckets[kind];
    const remaining = MAX_RANGES_PER_KIND - dest.length;
    if (remaining <= 0) {
      fullKinds++;
      continue;
    }
    const src = blockBuckets[kind];
    const take = src.length < remaining ? src.length : remaining;
    for (let i = 0; i < take; i++) {
      dest.push(src[i]!);
    }
    if (dest.length >= MAX_RANGES_PER_KIND) {
      fullKinds++;
    }
  }
  return fullKinds === HL_KINDS.length;
}

const roots = new Set<HTMLElement>();
const blockCache = new WeakMap<HTMLElement, CachedCodeBlock>();
const dirtyBlocks = new Set<HTMLElement>();
let fullResyncNeeded = true;
let scheduledHandle: { kind: "raf" | "timer"; id: number } | null = null;

function flushCodeHighlights(): void {
  const api = getHighlightApi();
  if (!api || typeof document === "undefined") return;

  const buckets = createEmptyBuckets();
  let allBucketsFull = false;

  for (const root of Array.from(roots)) {
    if (allBucketsFull) break;
    if (!root.isConnected) {
      roots.delete(root);
      continue;
    }
    if (root.closest(".hidden")) continue;

    const blocks = root.querySelectorAll(".md-code-block");
    for (const cb of Array.from(blocks)) {
      if (allBucketsFull) break;
      if (!(cb instanceof HTMLElement)) continue;

      const lang = cb.dataset.lang ?? "";
      const isDirty = dirtyBlocks.has(cb);
      const cached = blockCache.get(cb);

      if (
        !fullResyncNeeded &&
        !isDirty &&
        cached !== undefined &&
        cached.lang === lang &&
        cached.codeBody.isConnected &&
        cached.codeBody.childNodes.length === cached.childCount &&
        cached.codeBody.firstChild === cached.firstChild
      ) {
        allBucketsFull = appendBlockBuckets(buckets, cached.buckets);
        continue;
      }

      const codeBody = cb.querySelector("code.md-code-body");
      if (!codeBody) {
        blockCache.delete(cb);
        continue;
      }

      const { text, segments } = collectCodeBodySegments(codeBody);
      if (text.length === 0 || segments.length === 0) {
        const emptyBuckets = createEmptyBuckets();
        blockCache.set(cb, {
          lang,
          text,
          codeBody,
          childCount: codeBody.childNodes.length,
          firstChild: codeBody.firstChild,
          segmentNodes: [],
          buckets: emptyBuckets,
        });
        continue;
      }

      if (
        !isDirty &&
        cached !== undefined &&
        cached.lang === lang &&
        cached.text === text &&
        cached.codeBody === codeBody &&
        cached.childCount === codeBody.childNodes.length &&
        cached.firstChild === codeBody.firstChild &&
        segmentsMatchNodes(segments, cached.segmentNodes)
      ) {
        allBucketsFull = appendBlockBuckets(buckets, cached.buckets);
        continue;
      }

      const blockBuckets = createEmptyBuckets();
      const tokens = tokenizeCode(text, lang);
      const StaticRangeCtor = api.StaticRangeCtor;

      for (const tok of tokens) {
        const blockBucket = blockBuckets[tok.kind];
        if (blockBucket.length >= MAX_RANGES_PER_KIND) continue;

        const startSeg = findSegment(segments, tok.start, false);
        const endSeg = findSegment(segments, tok.end, true);
        if (!startSeg || !endSeg) continue;

        const startOffset = resolveDomOffset(startSeg, tok.start);
        const endOffset = resolveDomOffset(endSeg, tok.end);
        let range: AbstractRange;
        if (StaticRangeCtor) {
          range = new StaticRangeCtor({
            startContainer: startSeg.node,
            startOffset,
            endContainer: endSeg.node,
            endOffset,
          });
        } else {
          const liveRange = document.createRange();
          liveRange.setStart(startSeg.node, startOffset);
          liveRange.setEnd(endSeg.node, endOffset);
          range = liveRange;
        }
        blockBucket.push(range);
      }

      blockCache.set(cb, {
        lang,
        text,
        codeBody,
        childCount: codeBody.childNodes.length,
        firstChild: codeBody.firstChild,
        segmentNodes: segments.map((s) => s.node),
        buckets: blockBuckets,
      });
      allBucketsFull = appendBlockBuckets(buckets, blockBuckets);
    }
  }

  dirtyBlocks.clear();
  fullResyncNeeded = false;

  for (const kind of HL_KINDS) {
    const name = `md-hl-${kind}`;
    const ranges = buckets[kind];
    if (ranges.length > 0) {
      api.registry.set(name, new api.HighlightCtor(...ranges));
    } else {
      api.registry.delete(name);
    }
  }
}

export function scheduleCodeHighlight(dirtyCodeBlock?: HTMLElement): void {
  if (dirtyCodeBlock !== undefined) {
    blockCache.delete(dirtyCodeBlock);
    dirtyBlocks.add(dirtyCodeBlock);
  } else {
    fullResyncNeeded = true;
  }

  if (scheduledHandle !== null) return;
  if (!getHighlightApi()) return;

  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(() => {
      scheduledHandle = null;
      flushCodeHighlights();
    });
    scheduledHandle = { kind: "raf", id };
  } else {
    const id = setTimeout(() => {
      scheduledHandle = null;
      flushCodeHighlights();
    }, 16) as unknown as number;
    scheduledHandle = { kind: "timer", id };
  }
}

export function registerCodeHighlightRoot(paper: HTMLElement): void {
  roots.add(paper);
  scheduleCodeHighlight();
}

export function unregisterCodeHighlightRoot(paper: HTMLElement): void {
  roots.delete(paper);
  scheduleCodeHighlight();
}
