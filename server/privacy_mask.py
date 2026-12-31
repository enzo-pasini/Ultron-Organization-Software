"""Ultron privacy mask: hides sensitive data before a message goes to a cloud LLM.

  mask("Call Maria, 11 98765-4321")  ->  "Call [NAME_1], [PHONE_1]"
  unmask("[NAME_1] is waiting")      ->  "Maria is waiting"

- The swap table is saved in data/privacy_table.json. It stays on this PC (Git ignores data/).
- The same value always gets the same code, so the LLM can follow the conversation.
- Passwords and API keys become [SECRET]. They are never saved and cannot be restored.
- When in doubt it masks: hiding a normal word is safer than leaking a name.
- You can edit two lists in the table: "always_mask" and "never_mask".
- Limits: it can miss an unusual name in lowercase or as the first word of a sentence,
  and it does not hide dates or the subject of the message.

Try it:  python server/privacy_mask.py "your message"   (add --dry-run to save nothing)
Uses only Python's standard library: nothing to install.
"""
import argparse
import json
import re
import sys
import threading
import unicodedata
from pathlib import Path

TABLE_FILE = Path(__file__).resolve().parent.parent / "data" / "privacy_table.json"
TABLE_LOCK = threading.RLock()
SECRET = "[SECRET]"


def fold(text):
    """Lowercase without accents, keeping the same length so positions still match."""
    out = []
    for ch in text:
        low = unicodedata.normalize("NFD", ch)[0].lower()
        out.append(low if len(low) == 1 else ch)
    return "".join(out)


def words(text):
    return set(fold(text).split())


# ---------- 1. Data with a fixed format (first rule wins when two overlap) ----------
CAP = r"[A-ZÀ-ÖØ-Þ][\wÀ-ÿ'’]*"
RULES = [
    ("SECRET", re.compile(r"\b(?:sk-|nvapi-|AIza|gh[pousr]_|github_pat_|xox[abp]-|AKIA)[\w-]{8,}")),
    ("SECRET", re.compile(r"(?i)\b(?:senha|password|passcode|api[ _-]?key|token|secret)\b"
                          r"\s*(?:é|is|:|=)\s*(\S+)")),
    ("EMAIL", re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")),
    ("LINK", re.compile(r"(?i)\b(?:https?://|www\.)[^\s<>\"')\]]+")),
    ("PATH", re.compile(r"(?i)\b[a-z]:[\\/]users[\\/][^\s\"']+")),
    ("ID", re.compile(r"(?<!\d)\d{3}\.?\d{3}\.?\d{3}-\d{2}(?!\d)")),               # CPF
    ("ID", re.compile(r"(?<!\d)\d{2}\.?\d{3}\.?\d{3}/\d{4}-?\d{2}(?!\d)")),        # CNPJ
    ("ID", re.compile(r"(?<!\d)\d{1,2}\.\d{3}\.\d{3}-[\dxX](?!\w)")),              # RG
    ("CARD", re.compile(r"(?<!\d)\d{4}([ -]?)\d{4}\1\d{4}\1\d{1,4}(?!\d)")),
    ("PHONE", re.compile(r"\+\d[\d\s().-]{7,}\d")),
    ("PHONE", re.compile(r"(?<!\d)\(?\d{2}\)?[\s-]?9?\d{4}[\s-]?\d{4}(?!\d)")),
    ("PHONE", re.compile(r"(?<!\d)9?\d{4}-\d{4}(?!\d)")),
    ("POSTCODE", re.compile(r"(?<!\d)\d{5}-\d{3}(?!\d)")),
    ("MONEY", re.compile(r"(?i)(?:R\$|US\$|\$|€|£)\s?\d[\d.,]*\d?(?:\s?(?:mil|k|milh(?:ão|ões)|million)\b)?")),
    ("MONEY", re.compile(r"(?i)\b\d[\d.,]*(?:\s?mil)?\s(?:reais|d[óo]lar(?:es)?|dollars?|euros?)\b")),
    ("ADDRESS", re.compile(r"\b(?i:rua|avenida|av\.?|travessa|alameda|rodovia|praça)\s+"
                           rf"(?:(?:d[aeo]s?)\s+)?{CAP}(?:\s+(?:(?:d[aeo]s?)\s+)?{CAP})*"
                           r"(?:,?\s*(?:n[º°o.]?\s*)?\d+)?")),
    ("HANDLE", re.compile(r"(?<![\w@])@\w[\w.]{1,}\w")),
    ("ID", re.compile(r"(?<!\d)\d{7,}(?!\d)")),                                    # other long numbers
]

# ---------- 2. Names and places ----------
# Hidden in any position, even in lowercase (voice messages often lose capitals).
FIRST_NAMES = words("""
adriana adriano alessandra alexandre alice aline amanda ana anderson andre andrea andreia antonio
arthur artur augusto barbara beatriz bernardo bianca brenda bruna bruno caio camila carla carlos
carolina caroline cecilia cesar claudia claudio cristiane cristina daniel daniela danilo davi david
debora denise diego diogo douglas edson eduarda eduardo elaine eliane elias emanuel enzo erica erick
fabiana fabio fabricio felipe fernanda fernando flavia flavio francisca francisco gabriel gabriela
geovana giovana giovanna gisele giulia guilherme gustavo heitor helena henrique heloisa hugo igor
isabel isabela isabella isadora ivan jaqueline jefferson jessica joao joaquim jonathan jorge jose
joana julia juliana juliano julio karina kaua larissa laura leandro leonardo leticia lorena luan
lucas lucia luciana luciano luis luiz luiza manuela marcela marcelo marcia marcio marcos maria mariana
marina mario mateus matheus mauricio mauro melissa michele miguel milena monica murilo natalia
nathalia nicolas nicole otavio pablo patricia paula paulo pedro pietro priscila rafael rafaela raissa
raquel regina renan renata renato ricardo roberta roberto rodrigo rogerio samuel sandra sara sergio
silvia simone sofia sophia tatiana thais thiago tiago valentina valeria vanessa vinicius vitor victor
vivian wagner wellington wesley william yasmin yuri
james john michael sarah emily emma jennifer jessica joshua kevin robert thomas
silva souza oliveira pereira ferreira rodrigues almeida nascimento carvalho araujo ribeiro gomes
martins barbosa cardoso teixeira cavalcanti
""")
PLACES = [
    "São Paulo", "Rio de Janeiro", "Belo Horizonte", "Brasília", "Salvador", "Fortaleza", "Curitiba",
    "Recife", "Porto Alegre", "Manaus", "Belém", "Goiânia", "Campinas", "Guarulhos", "São Luís",
    "Maceió", "Natal", "Teresina", "João Pessoa", "Aracaju", "Cuiabá", "Campo Grande", "Florianópolis",
    "Vitória", "Porto Velho", "Macapá", "Rio Branco", "Boa Vista", "Palmas", "Santos", "Osasco",
    "Santo André", "Sorocaba", "Ribeirão Preto", "Uberlândia", "Niterói", "Joinville", "Londrina",
    "Minas Gerais", "Espírito Santo", "Bahia", "Pernambuco", "Ceará", "Paraná", "Santa Catarina",
    "Rio Grande do Sul", "Rio Grande do Norte", "Goiás", "Mato Grosso do Sul", "Mato Grosso",
    "Amazonas", "Maranhão", "Piauí", "Paraíba", "Alagoas", "Sergipe", "Tocantins", "Rondônia", "Roraima",
    "Lisboa", "New York", "London",
]
# These are also normal words, so they count as places only with a capital letter.
PLACE_IS_ALSO_WORD = words("salvador natal vitoria palmas santos fortaleza recife")

# Capitalized words that are not personal data. Add your own in "never_mask".
COMMON = words("""
a o as os um uma uns umas de da do das dos e ou em no na nos nas por para pra pro com sem que se
ao aos eu ele ela eles elas nos voce voces meu minha meus minhas seu sua seus suas esse essa este
esta isso isto aquele aquela quando onde como porque qual quais quem mas mais menos muito muita ja
nao sim ate depois antes agora hoje ontem amanha entao tambem so todo toda todos todas cada
the an and or in on at to for from with without of by is are was were be i you he she it we they my
your his her our their this that these those when where how why what which who but not yes no then
now today tomorrow yesterday also all each some if so do does did can could will would should
segunda terca quarta quinta sexta sabado domingo monday tuesday wednesday thursday friday saturday
sunday janeiro fevereiro marco abril maio junho julho agosto setembro outubro novembro dezembro
january february march april may june july august september october november december
manha tarde noite dia semana mes ano morning afternoon evening night day week month year
fazer criar postar melhorar estudar treinar revisar enviar ligar comprar pagar marcar terminar
adicionar editar ver ler escrever planejar implementar testar corrigir falar conversar pedir
make create post improve study train review send call buy pay finish add edit see read write plan
implement test fix talk ask work show tell give help start stop update delete move
tarefa tarefas projeto projetos objetivo objetivos meta metas ideia ideias video videos conteudo
canal reuniao aula treino estudo codigo sistema banco dados arquivo pasta texto imagem semanal diario
task tasks project projects goal goals objective objectives idea ideas content channel meeting class
training code system data file folder text image weekly daily sprint dashboard backlog roadmap
brainstorm feedback briefing notes topic topics subtopic subtopics feature features version app chat
ultron claude chatgpt openai anthropic nvidia gemini google youtube instagram tiktok whatsapp discord
github git python javascript java html css sql json fastapi postgresql postgres docker linux windows
excel word chrome android iphone notion pinterest photoshop premiere api apis llm llms rag ia ai
portugues ingles espanhol portuguese english spanish brasil brazil muay thai
celular computador notebook editor good bad other others edit edits animation docs doc fiz faltou
cenario referencia feedbacks reutilizar vou approve footage audio audios look description base clip
clips beat beats efeito efeitos remove bloat working execution compact reset token tokens real fake
new old gostaria preciso dor muscular caseiro chego durmo desculpa lembre nunca sempre onda already
decide way probably consolidate before after keep learning maths math themes theme love exercises
exercise later amigo secreto trofeu basica basicas basico basicos pergunta perguntas rapida rapidas
rapido algo modo voz parei log logs historico tanto canto superior completed ordem cima baixo primeiro
primeira segundo terceiro terceira topico topicos lapis icone icones caixa caixas importante
importantes devem deve concluded concluido concluida concluidos concluidas session often sub there
here falta conceito conceitos chave opcao opcoes agilizar link links chamar soluciona fine tuning
generate images names name faster centro comeco blur aumenta trazer marca marcas lixo principal
principais enquanto aprendo pegar ficou foto fotos olhar nota notas explore i'm i've i'll it's don't
abrir responder decidir versao atividade atividades estagio credito creditos mecanica mecanicas etapa
passo parte problema problemas solucao exemplo exemplos lista tempo hora horas minuto minutos vida
trabalho casa mente corpo saude dinheiro livro musica jogo jogos curso cursos prova faculdade escola
nova novo novos novas bom boa melhor pior grande pequeno alta media baixa prioridade high medium low
priority first second third next last important done todo step steps part problem solution example list
technology tecnologia health education educacao exercicio exercicios time hour life home mind body health money book music game games course exam college school big small
best better quick note warning ok oi ola obrigado obrigada hello hi thanks please yeah
estou esta estao tenho tem temos posso pode podemos quero quer sou somos foi era vai vamos fica
plano planos seguranca ponto pontos destaque repetir fortalecer acho sei devo faz fez teve have has had need want think know let get got go going
""")
# Word endings that are almost never part of a name ("Montagem", "Organização", "Animation").
COMMON_ENDING = re.compile(r"(?:cao|coes|mento|mentos|mente|dade|dades|agem|agens|tion|tions|ados|adas|idos|idas"
                           r"|.{3}ar)$")
WORD = re.compile(r"[^\W\d_][\w'’]*")
CODE = re.compile(r"\[?\b([A-Z]+_\d+)\b\]?")


def is_common(word):
    word = fold(word).replace("’", "'")
    return word in COMMON or bool(COMMON_ENDING.search(word))


def is_capitalized(word):
    return word[0].isupper() and any(c.islower() for c in word)


def find_term(term, text, folded):
    """Every whole-word match of a term, ignoring capitals and accents."""
    pattern = r"(?<!\w)" + r"\s+".join(map(re.escape, fold(term).split())) + r"(?!\w)"
    return [m.span() for m in re.finditer(pattern, folded)]


def find_names(text, never):
    """First names anywhere, plus groups of capitalized words that are not common words."""
    found = list(WORD.finditer(text))
    hits = []
    for i, m in enumerate(found):
        word = fold(m.group())
        if word in never:
            hits.append(False)
        elif word in FIRST_NAMES:
            hits.append(True)
        elif is_common(word) or not is_capitalized(m.group()):
            hits.append(False)
        else:
            before = text[:m.start()].rstrip(" \t\"'“‘(*>-•")
            starts_sentence = not before or before[-1] in ".!?\n\r"
            nxt = found[i + 1] if i + 1 < len(found) else None
            name_follows = (nxt is not None and text[m.end():nxt.start()] == " "
                            and is_capitalized(nxt.group()) and not is_common(nxt.group())
                            and fold(nxt.group()) not in never)
            hits.append(not starts_sentence or name_follows)

    spans, i = [], 0
    while i < len(found):
        if not hits[i]:
            i += 1
            continue
        end = i
        while end + 1 < len(found):  # join "Maria Silva" and "Maria da Silva" into one name
            nxt = end + 1
            if (fold(found[nxt].group()) in {"de", "da", "do", "dos", "das"}
                    and nxt + 1 < len(found) and is_capitalized(found[nxt + 1].group())):
                nxt += 1
            gap = text[found[end].end():found[nxt].start()]
            if not hits[nxt] or not re.fullmatch(r" (?:d[aeo]s? )?", gap, re.I):
                break
            end = nxt
        spans.append((found[i].start(), found[end].end()))
        i = end + 1
    return spans


# ---------- 3. The swap table ----------
def load_table(path=TABLE_FILE):
    """A damaged table raises an error: starting a new one would mix up the old codes."""
    path = Path(path)
    if path.exists():
        table = json.loads(path.read_text("utf-8"))
    else:
        table = {}
    table.setdefault("always_mask", [])
    table.setdefault("never_mask", [])
    table.setdefault("entries", {})
    return table


def save_table(table, path=TABLE_FILE):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(table, ensure_ascii=False, indent=2), "utf-8")
    tmp.replace(path)  # replace in one step, so the file is never half-written


def code_for(kind, value, table):
    """The existing code for this value, or a new one."""
    entries = table["entries"]
    key = " ".join(fold(value).split())
    for code, entry in entries.items():
        if " ".join(fold(entry["value"]).split()) == key:
            return code
    numbers = [int(c.rsplit("_", 1)[1]) for c in entries if c.startswith(kind + "_")]
    code = f"{kind}_{max(numbers, default=0) + 1}"
    entries[code] = {"type": kind, "value": value}
    return code


# ---------- 4. Mask and unmask ----------
def find_sensitive(text, table):
    """List of (start, end, kind) without overlaps, in text order."""
    folded = fold(text)
    never = {fold(w) for w in table["never_mask"]}
    candidates = []
    for term in table["always_mask"]:
        if term.strip():
            candidates += [(s, e, "TERM") for s, e in find_term(term, text, folded)]
    for kind, rule in RULES:
        for m in rule.finditer(text):
            group = 1 if kind == "SECRET" and rule.groups else 0
            candidates.append((*m.span(group), kind))
    for place in PLACES:
        for s, e in find_term(place, text, folded):
            if fold(place) not in PLACE_IS_ALSO_WORD or is_capitalized(text[s:e]):
                candidates.append((s, e, "PLACE"))
    candidates += [(s, e, "NAME") for s, e in find_names(text, never)]
    # Names already in the table are hidden even when written in lowercase.
    known = [e["value"] for e in table["entries"].values() if e["type"] == "NAME"]
    for value in sorted(known, key=len, reverse=True):
        candidates += [(s, e, "NAME") for s, e in find_term(value, text, folded)]

    # Secrets come first so they can never be saved in the table.
    candidates.sort(key=lambda c: c[2] != "SECRET")
    chosen = []
    for s, e, kind in candidates:
        if kind != "SECRET" and fold(text[s:e]) in never:
            continue
        # Cut away parts already chosen, but keep the rest: it may still be sensitive.
        pieces = [(s, e)]
        for cs, ce, _ in chosen:
            pieces = [p for a, b in pieces
                      for p in ((a, min(b, cs)), (max(a, ce), b)) if p[0] < p[1]]
        for a, b in pieces:
            piece = text[a:b]
            a += len(piece) - len(piece.lstrip())
            b -= len(piece) - len(piece.rstrip())
            if any(c.isalnum() for c in text[a:b]):
                chosen.append((a, b, kind))
    return sorted(chosen)


def mask(text, path=TABLE_FILE, save=True):
    """Return the text with sensitive data swapped for codes, and update the table."""
    with TABLE_LOCK:
        table = load_table(path)
        before = len(table["entries"])
        out, last = [], 0
        for s, e, kind in find_sensitive(text, table):
            out.append(text[last:s])
            out.append(SECRET if kind == "SECRET" else f"[{code_for(kind, text[s:e], table)}]")
            last = e
        out.append(text[last:])
        if save and (len(table["entries"]) != before or not Path(path).exists()):
            save_table(table, path)
        return "".join(out)


def unmask(text, path=TABLE_FILE):
    """Put the real values back in the LLM's answer. Unknown codes stay as they are."""
    with TABLE_LOCK:
        entries = load_table(path)["entries"]
    return CODE.sub(lambda m: entries[m[1]]["value"] if m[1] in entries else m[0], text)


def main():
    parser = argparse.ArgumentParser(description="Show what the cloud LLM would receive")
    parser.add_argument("message")
    parser.add_argument("--dry-run", action="store_true", help="do not save the table")
    args = parser.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    print(mask(args.message, save=not args.dry_run))


if __name__ == "__main__":
    main()
