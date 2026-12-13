"""Keep common Mongolian phrases intact at chunk boundaries and during synthesis."""
import re

_ONES = "тэг нэг хоёр гурван дөрвөн таван зургаан долоон найман есөн".split()
_TENS = "тэг арван хорин гучин дөчин тавин жаран далан наян ерэн".split()
_SMALL = set(_ONES + _TENS + "нэгэн хоёрхон хэдэн олон хэдхэн олонхон хагас бүтэн".split())
_SCALE = set("зуу зуун мянга мянган сая тэрбум ихнаяд".split())
_UNITS = set("""жил жилийн жилд жилээр жилийг жилээс жилтэй сарын сар сард сараас сардаа
хоног хоногийн хоногт өдөр өдрийн өдөрт өдрөөс шөнө шөнийн долоо хоногтой
цаг цагийн цагт минут минутын минутад минутанд секунд секундын секундэд
төгрөг төгрөгийн төгрөгөөр төгрөгтэй доллар долларын хувь хувийн хувиар
метр метрийн километр километрийн килограмм грамм литр нас настай насны удаа
удаагийн ширхэг дугаар дүгээр дахин хүн хүний хэсэг бүлэг анги жилүүдэд""".split())
_FIXED = """гэр бүл|гэр бүлийн|гэр бүлээ|гэр бүлтэй|гэр бүлд|гэр бүлээс|гэр бүлээрээ|
номын сан|номын санд|номын сангийн|номын сангаас|эх орон|эх орондоо|эх орны|
эх дэлхий|эх хэл|эх хэлээрээ|эцэг эх|аав ээж|ах дүү|ах дүүс|найз нөхөд|
эрүүл мэнд|эрүүл мэндийн|оюун ухаан|оюун ухааны|хиймэл оюун ухаан|хиймэл оюун ухааны|
хиймэл оюун|их сургууль|их сургуулийн|их сургуульд|дунд сургууль|дунд сургуулийн|
гар утас|гар утсаа|гар утасны|төмөр зам|төмөр замын|авто зам|авто замын|
орон сууц|орон сууцны|хотын төв|хотын төвд|монгол улс|монгол улсын|монгол улсад|
монгол хэл|монгол хэлний|монгол хэлээр|улаанбаатар хот|улаанбаатар хотод|улаанбаатар хотын|
долоо хоног|долоо хоногийн|долоо хоногт|амралтын өдөр|амралтын өдрөөр|
цаг хугацаа|цаг хугацааны|өдөр бүр|нэг удаа|нэг өдөр|хэд хэдэн|аль хэдийн|
үйл явдал|үйл явдлын|үйл явдлыг|дуу хоолой|дуу хоолойн|дуу хоолойг|дэлхий даяар|
маш их|маш сайн|тун сайн|хамгийн их|хамгийн сайн|хамгийн том|ямар ч|хэзээ ч|хэн ч|
юу ч|огтхон ч|ямар нэгэн|тэгсэн ч|тийм ч|болж байна|байсан юм|байгаа юм|
гэсэн үг|гэсэн юм|гэсэн ч|учир нь|тийм болохоор|сайн байна уу""".replace("\n","").split("|")
_FIXED = {tuple(x.split()) for x in _FIXED if " " in x}
_MATCH = re.compile(r"\w+")
_SCALE_END = re.compile(r"(зуу|мянг|сая|тэрбум|ихнаяд)(ын|ийн|ыг|ийг|аас|ээс|аар|ээр|тай|тэй|д|т|ан)$")
def _scale(word):
    return word in _SCALE or bool(_SCALE_END.fullmatch(word))

def _count(word):
    return word in _SMALL or word in _SCALE or bool(re.fullmatch("[1-9][0-9]{0,2}", word))

def _digits(n):
    if n>=100:
        return _ONES[n//100]+"-зуун"+("-"+_digits(n%100) if n%100 else "")
    if n>=10:
        return _TENS[n//10]+("-"+_ONES[n%10] if n%10 else "")
    return _ONES[n]

def phrases(text):
    """Yield non-overlapping spans. Punctuation and newlines are hard stops."""
    words=list(_MATCH.finditer(text))
    stop=0
    for i,m in enumerate(words):
        if m.start()<stop:
            continue
        stop=m.end()
        group=[m[0].lower()]
        for nxt in words[i+1:i+6]:
            gap=text[words[i+len(group)-1].end():nxt.start()]
            if not re.fullmatch(r"[ \t]+",gap):
                break
            group.append(nxt[0].lower())
        if len(group)<2:
            continue
        size=next((k for k in range(min(3,len(group)),1,-1) if tuple(group[:k]) in _FIXED),1)
        if _count(group[0]) and not (m.start() and text[m.start()-1] in ".,:/-0123456789" and group[0].isdigit()):
            n=1
            while n<len(group):
                a,b=group[n-1:n+1]
                if _scale(b) or (a in _TENS and b in _ONES) or (a in _SCALE and b in _SMALL):
                    n+=1
                elif b in _UNITS:
                    n+=1
                    if b=="долоо" and n<len(group) and group[n] in ("хоног","хоногийн","хоногт"):
                        n+=1
                    break
                else:
                    break
            size=max(size,n)
        if size>1:
            stop=words[i+size-1].end()
            yield m.start(),stop

def grouped_words(text):
    # Suppress only whitespace inside a phrase, preserving adjacent punctuation.
    protected=set()
    for start,end in phrases(text):
        protected.update(range(start,end))
    pos=0
    for gap in re.finditer(r"\s+",text):
        if gap.start() not in protected:
            if pos<gap.start():
                yield text[pos:gap.start()]
            pos=gap.end()
    if pos<len(text):
        yield text[pos:]

def link_text(text):
    pieces=[]
    pos=0
    for start,end in phrases(text):
        pieces.append(text[pos:start])
        tokens=text[start:end].split()
        if re.fullmatch("[1-9][0-9]{0,2}",tokens[0]):
            tokens[0]=_digits(int(tokens[0]))
        pieces.append("-".join(tokens))
        pos=end
    pieces.append(text[pos:])
    return "".join(pieces)
