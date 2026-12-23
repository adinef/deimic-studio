"""A small parser of older JavaScript (var and function, no classes or arrows).

Statements and expressions are plain tuples whose first item says what they are;
a statement ends with the numbers of its first token and of the one after its last.
"""
from studio.i18n import tr
from studio.minify import _REGEX, _TOKEN, _BEFORE_REGEX

_MODERN = {"let", "const", "class", "import", "export", "async", "await", "yield"}
_RESERVED = _MODERN | {"var", "function", "if", "else", "for", "while", "do", "return", "break", "continue", "switch",
                       "case", "default", "try", "catch", "finally", "throw", "new", "delete", "typeof", "void", "in",
                       "instanceof", "with", "debugger"}
_BINARY = {"||": 1, "&&": 2, "|": 3, "^": 4, "&": 5, "==": 6, "!=": 6, "===": 6, "!==": 6, "<": 7, ">": 7, "<=": 7,
           ">=": 7, "instanceof": 7, "in": 7, "<<": 8, ">>": 8, ">>>": 8, "+": 9, "-": 9, "*": 10, "/": 10, "%": 10}
_ASSIGN = {"=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<=", ">>=", ">>>="}
_PREFIX = {"!", "-", "+", "~", "typeof", "void", "delete"}
_DEEPEST = 60


class CodeError(ValueError):
    """The code is not correct; the message says where."""

    def __init__(self, message, line):
        super().__init__(tr("Linia {0}: {1}", line, message))
        self.line = line


class Token:
    __slots__ = ("kind", "text", "newline", "start", "end")

    def __init__(self, kind, text, newline, start, end):
        self.kind, self.text, self.newline, self.start, self.end = kind, text, newline, start, end


def tokens_of(code):
    """Tokens with their places in the code, without comments and spaces."""
    found, position, newline = [], 0, False
    while position < len(code):
        match, kind = None, "regex"
        last = found[-1] if found else None
        if code[position] == "/" and (last is None or (last.kind == "punct" and last.text not in (")", "]"))
                                      or last.text in _BEFORE_REGEX):
            match = _REGEX.match(code, position)
        if not match:
            match = _TOKEN.match(code, position)
            if not match or (match.lastgroup == "punct" and code.startswith("/*", position)):
                raise CodeError(tr("niezamknięty napis lub komentarz albo nieznany znak"),
                                code.count("\n", 0, position) + 1)
            kind = match.lastgroup
        text, start, position = match.group(), position, match.end()
        if kind in ("space", "comment"):
            newline = newline or "\n" in text
            continue
        found.append(Token(kind, text, newline, start, position))
        newline = False
    return found


class Parser:
    def __init__(self, code):
        self.code = code
        self.tokens = tokens_of(code)
        self.at = 0
        self.depth = 0

    def line(self, index=None):
        index = self.at if index is None else index
        place = self.tokens[index].start if index < len(self.tokens) else len(self.code.rstrip())
        return self.code.count("\n", 0, place) + 1

    def fail(self, message=None):
        if message is None:
            message = tr("nie spodziewam się tu „{0}”", self.peek()) if self.peek() else tr("kod urywa się w połowie")
        raise CodeError(message, self.line())

    def peek(self, ahead=0):
        index = self.at + ahead
        if index >= len(self.tokens):
            return ""
        token = self.tokens[index]
        return token.text if token.kind != "string" else '"'

    def take(self, text):
        if self.peek() != text:
            return False
        self.at += 1
        return True

    def need(self, text):
        if not self.take(text):
            found = tr("jest „{0}”", self.peek()) if self.peek() else tr("kod się kończy")
            self.fail(tr("brakuje „{0}”, a {1}", text, found))

    def word(self):
        text = self.peek()
        if not text or self.tokens[self.at].kind != "word" or text[0].isdigit() or text[0] == "." or text in _RESERVED:
            self.fail(tr("tu powinna być nazwa, a {0}", tr("jest „{0}”", text) if text else tr("kod się kończy")))
        self.at += 1
        return text

    def end(self):
        """A semicolon, or a place where JavaScript adds one by itself."""
        if self.take(";") or self.peek() in ("", "}") or self.tokens[self.at].newline:
            return
        self.fail(tr("brakuje średnika lub operatora przed „{0}”", self.peek()))

    # -- statements

    def program(self):
        body = []
        while self.peek():
            body.append(self.statement())
        return [s for s in body if s[0] != "empty"]

    def block(self):
        self.need("{")
        body = []
        while not self.take("}"):
            if not self.peek():
                self.fail(tr("brakuje „}” na końcu bloku"))
            body.append(self.statement())
        return [s for s in body if s[0] != "empty"]

    def body(self):
        """The body of if or a loop, always as a list."""
        return self.block() if self.peek() == "{" else [s for s in [self.statement()] if s[0] != "empty"]

    def statement(self):
        self.depth += 1
        if self.depth > _DEEPEST:
            self.fail(tr("za dużo zagnieżdżeń"))
        start = self.at
        parts = self._statement()
        self.depth -= 1
        return (*parts, start, self.at)

    def _statement(self):
        text = self.peek()
        if text in _MODERN:
            self.fail(tr("„{0}” to nowszy JavaScript, a studio zna starszy: użyj var i function", text))
        if self.take(";"):
            return ("empty",)
        if text == "{":
            return ("block", self.block())
        if text == "var":
            self.at += 1
            names = self.variables()
            self.end()
            return ("var", names)
        if text == "if":
            self.at += 1
            test = self.parens()
            then = self.body()
            return ("if", test, then, self.body() if self.take("else") else [])
        if text == "while":
            self.at += 1
            return ("while", self.parens(), self.body())
        if text == "for":
            return self.loop()
        if text == "return":
            self.at += 1
            value = None
            if self.peek() not in ("", ";", "}") and not self.tokens[self.at].newline:
                value = self.expression()
            self.end()
            return ("return", value)
        handler = getattr(self, "other_" + text, None) if text.isalpha() and text in _RESERVED else None
        if handler:
            self.at += 1
            handler()
            return ("other",)
        value = self.expression()
        self.end()
        return ("do", value)

    def parens(self):
        self.need("(")
        value = self.expression()
        self.need(")")
        return value

    def variables(self):
        names = []
        while True:
            name = self.word()
            names.append((name, self.assignment() if self.take("=") else None))
            if not self.take(","):
                return names

    def loop(self):
        self.at += 1
        self.need("(")
        first = test = step = None
        if self.take("var"):
            first = ("var", self.variables())
        elif self.peek() != ";":
            first = ("do", self.expression())
        if self.take(")"):  # for (name in object) was read as an expression
            self.body()
            return ("other",)
        if self.take("in"):
            self.expression()
            self.need(")")
            self.body()
            return ("other",)
        self.need(";")
        if self.peek() != ";":
            test = self.expression()
        self.need(";")
        if self.peek() != ")":
            step = self.expression()
        self.need(")")
        return ("for", first, test, step, self.body())

    def other_function(self):
        self.word()
        self.function()

    def other_do(self):
        self.body()
        self.need("while")
        self.parens()
        self.take(";")

    def other_break(self):
        self.end()

    other_continue = other_break
    other_debugger = other_break

    def other_throw(self):
        self.expression()
        self.end()

    def other_try(self):
        self.block()
        caught = self.take("catch")
        if caught:
            self.need("(")
            self.word()
            self.need(")")
            self.block()
        if self.take("finally"):
            self.block()
        elif not caught:
            self.fail("po try brakuje catch")

    def other_switch(self):
        self.parens()
        self.need("{")
        while not self.take("}"):
            if self.take("case"):
                self.expression()
                self.need(":")
            elif self.take("default"):
                self.need(":")
            elif not self.peek():
                self.fail(tr("brakuje „}” na końcu switch"))
            else:
                self.statement()

    def function(self):
        self.need("(")
        if not self.take(")"):
            while True:
                self.word()
                if not self.take(","):
                    break
            self.need(")")
        self.block()

    # -- expressions

    def expression(self):
        value = self.assignment()
        while self.take(","):
            value = ("comma", value, self.assignment())
        return value

    def assignment(self):
        self.depth += 1
        if self.depth > _DEEPEST:
            self.fail(tr("za dużo zagnieżdżeń"))
        left = self.binary(1)
        if self.take("?"):
            yes = self.assignment()
            self.need(":")
            left = ("?", left, yes, self.assignment())
        elif self.peek() in _ASSIGN and self.tokens[self.at].kind == "punct":
            if left[0] not in ("name", "get", "index"):
                self.fail(tr("tu nie można nic przypisać"))
            operator = self.peek()
            self.at += 1
            left = ("set", operator, left, self.assignment())
        self.depth -= 1
        return left

    def binary(self, lowest):
        left = self.unary()
        while True:
            operator = self.peek()
            power = _BINARY.get(operator, 0)
            if power < lowest:
                return left
            self.at += 1
            left = (operator[:2] if operator in ("===", "!==") else operator, left, self.binary(power + 1))

    def unary(self):
        operator = self.peek()
        if operator in _PREFIX:
            self.at += 1
            value = self.unary()
            if operator == "-" and value[0] == "number":
                return ("number", -value[1])
            return ("not" if operator == "!" else "unary " + operator, value)
        if operator in ("++", "--"):
            self.at += 1
            return ("step", operator, self.unary())
        value = self.postfix(self.primary())
        if self.peek() in ("++", "--") and not self.tokens[self.at].newline:
            operator = self.peek()
            self.at += 1
            return ("step", operator, value)
        return value

    def arguments(self):
        found = []
        if self.take(")"):
            return tuple(found)
        while True:
            found.append(self.assignment())
            if not self.take(","):
                break
        if self.peek() != ")":
            self.fail(f"brakuje „,” lub „)” przed „{self.peek()}”" if self.peek() else "brakuje „)”")
        self.at += 1
        return tuple(found)

    def postfix(self, value):
        while True:
            if self.take("("):
                value = ("call", value, self.arguments())
            elif self.take("["):
                value = ("index", value, self.expression())
                self.need("]")
            elif self.take("."):
                if self.at >= len(self.tokens) or self.tokens[self.at].kind != "word":
                    self.fail(tr("po kropce powinna być nazwa"))
                value = ("get", value, self.peek())
                self.at += 1
            else:
                return value

    def primary(self):
        if self.at >= len(self.tokens):
            self.fail()
        token = self.tokens[self.at]
        if token.kind == "string":
            self.at += 1
            if token.text[0] == "`":
                self.at -= 1
                self.fail(tr("napis w odwrotnych apostrofach to nowszy JavaScript, użyj cudzysłowu"))
            return ("string", unquote(token.text))
        if token.kind == "regex":
            self.at += 1
            return ("regex", token.text)
        if self.take("("):
            value = self.expression()
            self.need(")")
            if self.peek() == "=>":
                self.fail(tr("„=>” to nowszy JavaScript, użyj function"))
            return ("()", value) if value[0] in ("&&", "||") else value
        if self.take("["):
            while not self.take("]"):
                self.assignment()
                if self.peek() != "]":
                    self.need(",")
            return ("array", token.start)
        if self.take("{"):
            while not self.take("}"):
                self.at += 1  # a name, a number or a string
                self.need(":")
                self.assignment()
                if self.peek() != "}":
                    self.need(",")
            return ("object", token.start)
        if self.take("function"):
            if self.peek() != "(":
                self.word()
            self.function()
            return ("function", token.start)
        if self.take("new"):
            value = self.primary()
            while self.take("."):
                value = ("get", value, self.word())
            return ("new", value, self.arguments() if self.take("(") else ())
        if token.kind == "word" and (token.text[0].isdigit() or token.text[0] == "."):
            try:
                value = int(token.text, 16) if token.text[:2].lower() == "0x" else float(token.text)
            except ValueError:
                self.fail(tr("„{0}” nie jest liczbą ani nazwą", token.text))
            self.at += 1
            return ("number", int(value) if float(value).is_integer() else value)
        if token.kind == "word" and token.text not in _RESERVED:
            self.at += 1
            return ("name", token.text)
        self.fail()


_ESCAPES = {"n": "\n", "t": "\t", "r": "\r", "b": "\b", "f": "\f", "v": "\v", "0": "\0", "\n": ""}


def unquote(text):
    result, at, inside = [], 0, text[1:-1]
    while at < len(inside):
        char = inside[at]
        at += 1
        if char != "\\":
            result.append(char)
            continue
        char = inside[at]
        at += 1
        size = {"u": 4, "x": 2}.get(char, 0)
        try:
            code = int(inside[at:at + size], 16) if size and len(inside) >= at + size else None
        except ValueError:
            code = None
        if code is None:
            result.append(_ESCAPES.get(char, char))
        else:
            result.append(chr(code))
            at += size
    # Two halves of one character, as written by older tools.
    return "".join(result).encode("utf-16", "surrogatepass").decode("utf-16", "replace")
