"""Local number expansion for spoken Mongolian. Never change displayed text."""
import re
from datetime import date

BASE = 'тэг нэг хоёр гурав дөрөв тав зургаа долоо найм ес'.split()
COUNT = 'тэг нэг хоёр гурван дөрвөн таван зургаан долоон найман есөн'.split()
TENS = 'тэг арав хорь гуч дөч тавь жар дал ная ер'.split()
LINK = 'тэг арван хорин гучин дөчин тавин жаран далан наян ерэн'.split()
SCALES = ('','мянга','сая','тэрбум','их наяд')
NOUNS = set("""он оны онд оноос онтой оныг ондоо өдөр өдрийн шөнө хоног хоногийн долоо
сар сарын сард жил жилийн жилд нас настай насны хүн хүний хүмүүс хүүхэд сурагч оюутан
ном хуудас бүлэг анги хэсэг ширхэг удаа дахин өдөрт жилээр жилээс минут минутын
цаг цагийн цагт секунд секундын төгрөг төгрөгийн төгрөгөөр доллар долларын юань евро
мянга мянган сая тэрбум зуун зуу ихнаяд хувь хувийн хувиар метр километр килограмм
грамм литр тонн градус гишүүн оноо алхам давхар машин цуврал үзэлт үзэлттэй саяын
тэрбумын амьтан морь айл улс хот хүнтэй охин хүү залуу эмэгтэй эрэгтэй найз""".split())
SYMBOLS={'%':'хувь','₮':'төгрөг','$':'доллар','€':'евро','кг':'килограмм','км':'километр','см':'сантиметр','мм':'миллиметр'}
NUMBER=re.compile(
    r'(?<![\w])(?:[$₮€]|[-−])?(?:[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?|'
    r'(?:[0-9]{1,3}(?:[, \u00a0\u202f][0-9]{3})+|[0-9]+)(?:\.[0-9]+)?)'
    r'(?:-р|[ \t]?(?:[%₮€$]|км|см|мм|кг))?(?!\w)',re.I)

def under1000(n, count):
    words=[]
    h,n=divmod(n,100)
    if h:
        words.extend([COUNT[h], 'зуун' if n or count else 'зуу'])
    t,u=divmod(n,10)
    if t:
        words.append((LINK if u or count else TENS)[t])
    if u or not words:
        words.append((COUNT if count else BASE)[u])
    return ' '.join(words)

def cardinal(n,count=False):
    if not 0<=n<10**15:
        raise ValueError('number outside supported range')
    if n<1000:
        return under1000(n,count)
    words=[]
    for k in range(4,-1,-1):
        value,n=divmod(n,1000**k)
        if not value: continue
        words.append(under1000(value,bool(k) or count))
        if k:
            words.append('мянган' if k==1 and count and not n else SCALES[k])
    return ' '.join(words)

def ordinal(n):
    word=cardinal(n)
    last=word.split()[-1]
    return word+('дүгээр' if last in ('нэг','дөрөв','ес','дөч','ер') else 'дугаар')

def spoken(m):
    raw=m[0]
    before=m.string[max(0,m.start()-2):m.start()]
    after=m.string[m.end():m.end()+48]
    # Leave versions, fractions, identifiers and unsupported inflections intact.
    if (re.search(r'\d[./:,-]$',before) or re.match(r'[./:,]\d|-\w',after)
        or (raw.startswith('-') and before and before[-1].isalnum())):
        return raw
    if ':' in raw:
        if not re.fullmatch(r'[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?',raw):return raw
        fields=list(map(int,raw.split(':')))
        if fields[0]>23 or any(x>59 for x in fields[1:]):return raw
        clock=' '.join(cardinal(v,True)+' '+unit for i,(v,unit) in enumerate(zip(fields,['цаг','минут','секунд'])) if i==0 or v)
        if re.match(r'[ \t]+цаг\b',after) and clock.endswith(' цаг'):
            return clock[:-4]
        return clock
    token=raw.lower()
    prefix='хасах ' if token[0] in '-−' else ''
    unit=SYMBOLS.get(token[0],'')
    token=token.lstrip('-−$₮€')
    for suffix,label in SYMBOLS.items():
        if token.endswith(suffix):
            unit=label
            token=token[:-len(suffix)].rstrip()
            break
    is_ord=token.endswith('-р')
    token=token.removesuffix('-р')
    digits,_,frac=re.sub(r'[,\s]','',token).partition('.')
    if len(digits)>15:return raw
    if len(digits)>1 and digits.startswith('0'):
        if frac or is_ord or unit:return raw
        return ' '.join(BASE[int(d)] for d in digits)
    n=int(digits)
    if is_ord:return ordinal(n)
    following=re.match(r'[ \t]+(\w+)',after)
    count=bool(unit or (following and following[1].lower() in NOUNS))
    result=cardinal(n,count and not frac)
    if frac:
        if len(frac)<=3:
            result+=' бүхэл '+['','аравны','зууны','мянганы'][len(frac)]+' '+cardinal(int(frac),count)
        else:
            result+=' цэг '+' '.join(BASE[int(d)] for d in frac)
    return prefix+result+(' '+unit if unit else '')

_DATE=re.compile(r"(?<![\w./-])([0-9]{4})([./-])([0-9]{1,2})\2([0-9]{1,2})(?!\w)")
def _date_words(m):
    year,month,day=map(int,m.group(1,3,4))
    try:
        date(year,month,day)
    except ValueError:
        return m[0]
    return cardinal(year,True)+' оны '+ordinal(month)+' сарын '+cardinal(day)

def expand(text):
    return NUMBER.sub(spoken,_DATE.sub(_date_words,text))

def standard_rule(key,rule):
    return (not rule.get('transfer') and key.isascii() and key.isdigit() and
            len(key)<=15 and rule['say'].strip()==expand(key))
