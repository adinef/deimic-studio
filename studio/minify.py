"""A careful JavaScript minifier: drops comments, indentation and needless line breaks.

It never renames anything. A line break survives wherever removing it could
change the meaning (automatic semicolon insertion).
"""
import re

from studio.i18n import tr

_TOKEN = re.compile(r"""
    (?P<comment>//[^\n]*|/\*.*?\*/)
  | (?P<space>\s+)
  | (?P<string>"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)
  | (?P<word>(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?|[\w$]+)
  | (?P<punct>>>>=|===|!==|>>>|<<=|>>=|\*\*=|&&|\|\||\+\+|--|==|!=|<=|>=|=>|<<|>>|[-+*/%&|^]=|\*\*
             |[{}()\[\];,.<>+\-*/%&|^!~?:=])
""", re.VERBOSE | re.DOTALL)
_REGEX = re.compile(r"/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n\[])+/[a-z]*")
_BEFORE_REGEX = {"return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw"}
_CLOSERS = {")": "(", "]": "[", "}": "{"}
# A line break after or before these is never needed.
_NEVER_ENDS = {";", "{", "(", "[", ",", ".", "=", "+", "-", "*", "/", "%", "&&", "||", "==", "!=", "===",
               "!==", "<", ">", "<=", ">=", "?", ":", "!", "&", "|", "^", "+=", "-=", "*=", "/="}
_NEVER_STARTS = {")", "]", "}", ";", ",", ".", "=", "==", "!=", "===", "!==", "&&", "||", "<", ">",
                 "<=", ">=", "?", ":", "*", "%", "+=", "-=", "*=", "/="}


class TokenError(ValueError):
    """An unterminated string or comment, or a character JavaScript does not know."""


def tokenize(code):
    """Returns (kind, text, newline_before) tuples; comments are reported too."""
    tokens = []
    position = 0
    newline = False
    previous = None
    while position < len(code):
        match = None
        if code[position] == "/" and (previous is None
                                      or (previous[0] == "punct" and previous[1] not in (")", "]"))
                                      or previous[1] in _BEFORE_REGEX):
            match = _REGEX.match(code, position)
        kind = "regex" if match else None
        if not match:
            match = _TOKEN.match(code, position)
            if not match or (match.lastgroup == "punct" and code.startswith("/*", position)):
                raise TokenError(tr("Niezamknięty napis, komentarz albo nieznany znak"))
            kind = match.lastgroup
        text = match.group()
        position = match.end()
        if kind == "space":
            newline = newline or "\n" in text
            continue
        tokens.append((kind, text, newline))
        if kind == "comment":
            newline = newline or "\n" in text
        else:
            newline = False
            previous = (kind, text)
    return tokens


def is_balanced(tokens):
    open_brackets = []
    for kind, text, _ in tokens:
        if kind != "punct":
            continue
        if text in "([{":
            open_brackets.append(text)
        elif text in _CLOSERS:
            if not open_brackets or open_brackets.pop() != _CLOSERS[text]:
                return False
    return not open_brackets


def _wordish(char):
    return char.isalnum() or char in "_$"


def _glue(left, right):
    """Would writing the two tokens together change them?"""
    return ((_wordish(left[-1]) and _wordish(right[0]))
            or (left[-1] in "+-" and right[0] == left[-1])
            or (left[-1] == "/" and right[0] in "/*"))


def minify(code):
    """Returns shorter code with the same meaning; code it cannot read comes back unchanged."""
    try:
        tokens = [t for t in tokenize(code) if t[0] != "comment"]
    except TokenError:
        return code
    has_functions = any(text in ("function", "=>") for _, text, _ in tokens)

    output = []
    previous = ""
    braces = []        # True for a brace that opens a block of statements
    parens = []        # True for the parenthesis of if/for/while
    closed_block = False
    closed_control = False
    for index, (kind, text, newline) in enumerate(tokens):
        following = tokens[index + 1][1] if index + 1 < len(tokens) else ""
        # ";" before "}" is optional, unless it is the whole body of if/for/while.
        if (text == ";" and following == "}" and previous not in ("", ";", "(", "{", "else", "do")
                and not (previous == ")" and closed_control)):
            continue

        separator = ""
        if previous:
            needed = newline and previous not in _NEVER_ENDS and text not in _NEVER_STARTS
            if needed and previous == "}" and (text in ("else", "catch", "finally") or closed_block):
                needed = False
            if needed:
                separator = "\n"
            elif _glue(previous, text):
                separator = " "
        output.append(separator + text)

        if kind == "punct":
            if text == "{":
                braces.append(previous in ("", ")", "else", "do", "try", "finally", ";", "{", "}"))
            elif text == "}":
                closed_block = bool(braces) and braces.pop() and not has_functions
            elif text == "(":
                parens.append(previous in ("if", "for", "while"))
            elif text == ")":
                closed_control = bool(parens) and parens.pop()
        previous = text
    return "".join(output)
