"""Offline English-to-Mongolian speech spelling, used only at synthesis time."""
from functools import lru_cache
from pathlib import Path
import re

if __package__:
    from .mn_numbers import cardinal, expand
else:
    from mn_numbers import cardinal, expand

LETTERS = dict(zip("abcdefghijklmnopqrstuvwxyz",
    "эй би си ди и эф жи эйч ай жэй кэй эл эм эн оу пи кью ар эс ти ю ви даблью экс уай зэд".split()))
PHONES = dict(zip(
    "AA AE AH AO AW AY B CH D DH EH ER EY F G HH IH IY JH K L M N NG OW OY P R S SH T TH UH UW V W Y Z ZH".split(),
    "а э а о ау ай б ч д д э эр эй ф г х и ий ж к л м н нг оу ой п р с ш т с у үү в у й з ж".split()))
COMMON = {
    "youtube":"ютүб","youtuber":"ютүбэр","youtubers":"ютүбэрс","facebook":"фэйсбүүк",
    "tiktok":"тикток","instagram":"инстаграм","google":"гүүгл","netflix":"нэтфликс",
    "twitter":"твиттер","discord":"дискорд","telegram":"телеграм","apple":"эппл",
    "iphone":"айфон","ipad":"айпад","windows":"виндоус","microsoft":"майкрософт",
    "chatgpt":"чат жи пи ти","openai":"оупэн эй ай","elevenlabs":"илэвэн лабс",
    "mytoon":"майтүүн","omnivoice":"омни войс","capcut":"кэпкат","cutline":"катлайн",
    "voice":"войс","studio":"студио","editor":"эдитор","anime":"анимэ",
    "manga":"манга","manhwa":"манхва","manhua":"манхуа","webtoon":"вэбтүүн",
    "solo":"соло","leveling":"лэвэлинг","one":"уан","piece":"пийс","world":"уорлд",
    "john":"жон","smith":"смит","michael":"майкл","james":"жэймс","david":"дэйвид",
    "jack":"жэк","robert":"роберт","peter":"питер","thomas":"томас","mark":"марк",
    "attack":"атак","titan":"тайтан","academia":"академиа","on":"он","lock":"лок",
    "blue":"блүү","stop":"стоп","short":"шорт","computer":"компьютер","phone":"фоун",
    "english":"инглиш","my":"май","channel":"чэнэл","power":"пауэр","magic":"мэжик",
    "hello":"хэллоу","hero":"хиро","hunter":"хантер","dragon":"дрэгон","shadow":"шэдоу",
    "level":"лэвэл","system":"систем","game":"гэйм","online":"онлайн","video":"видео",
    "like":"лайк","share":"шэйр","subscribe":"сабскрайб","live":"лайв","shorts":"шортс",
    "the":"дэ","of":"ов","and":"энд","to":"ту","you":"юү","is":"из","i":"ай",
    "ok":"оу кэй","wifi":"вай фай","nasa":"наса","nvidia":"энвидиа","samsung":"самсунг",
    "mp3":"эм пи гурав","mp4":"эм пи дөрөв","3d":"гурван ди","2d":"хоёр ди","4k":"дөрвөн кэй",
}
INITIALS = set("ai api cpu gpu rtx gtx gpt tts npc rpg fps pc usb hd uhd url pdf vip bbc cnn usa uk eu dna ufc nba dc dj tv mvz".split())
TOKEN = re.compile(r"(?<!\w)(?:[a-z]\.){2,}|(?<!\w)(?=[a-z0-9]*[a-z])[a-z0-9]+(?:['’][a-z]+)*(?!\w)", re.I|re.ASCII)
ADDRESS = re.compile(r"(?:https?://|www\.)[^\s]+|[\w.+-]+@[\w.-]+\.\w+|(?:[a-z0-9-]+\.)+(?:com|org|mn|net|io|ai)(?:/\S*)?\b",re.I)
CAMEL = re.compile(r"[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|[0-9]+")
FALLBACK = dict(zip("abcdefghijklmnopqrstuvwxyz","а б к д э ф г х и ж к л м н о п к р с т у в в кс й з".split()))
FALLBACK.update({"sh":"ш","ch":"ч","ph":"ф","ck":"к","th":"т","ng":"нг","ee":"ий",
                 "oo":"үү","ai":"ай","ay":"эй","ou":"ау","qu":"кв","oy":"ой","zh":"ж"})
SPELL = re.compile("|".join(sorted(FALLBACK,key=len,reverse=True)))

@lru_cache(maxsize=1)
def lexicon():
    words={}
    with Path(__file__).with_name('cmudict').joinpath('cmudict.dict').open(encoding='utf8') as f:
        for line in f:
            values=line.partition('#')[0].split()
            if len(values)>1 and '(' not in values[0]:
                words.setdefault(values[0]," ".join(values[1:]))
    return words

def phonetic(seq):
    sounds=[]
    for phone in seq.split():
        code=phone.rstrip('012')
        sound=PHONES[code]
        if phone=='AH0': sound='э'
        if sounds and sounds[-1]=='й' and code in ('UW','UH','AA','AE','AO','AH','OW'):
            sounds[-1]={'UW':'юү','UH':'ю','AA':'я','AE':'я','AO':'ё','AH':'я','OW':'ёо'}[code]
        elif sounds and sounds[-1]=='у' and code=='ER':
            sounds[-1]='өр'
        else:
            sounds.append(sound)
    return ''.join(sounds).replace('нгг','нг').replace('ийий','ий')

def spell(word):
    return ' '.join(LETTERS[c] for c in word if c in LETTERS)

@lru_cache(maxsize=4096)
def word(raw):
    key=raw.lower().replace('’',"'")
    if key in COMMON:return COMMON[key]
    if '.' in key:return spell(key)
    if key in INITIALS or (len(key)==1 and key!='a'):return spell(key)
    if key=='a':return 'эй' if raw=='A' else 'э'
    if key.isdigit():
        return cardinal(int(key)) if len(key)<=15 and not key.startswith('0') else ' '.join(cardinal(int(d)) for d in key)
    if "'" not in key:
        parts=CAMEL.findall(raw)
        if len(parts)>1 and len(parts)<=32:
            return ' '.join(word(p) for p in parts)
    seq=lexicon().get(key)
    if raw.isupper() and len(key)<=5 and (not seq or not re.search('[aeiouy]',key)):
        return spell(key)
    if seq:return phonetic(seq)
    if key.endswith("'s"):return word(raw[:-2])+'з'
    return ''.join(FALLBACK[m[0]] for m in SPELL.finditer(key))

def _read(m):
    raw=m[0]
    value=word(raw)
    if raw[0].isupper() and value:
        value=value[0].upper()+value[1:]
    if raw.endswith('.') and m.string[m.end():].strip()=='':
        value+='.'
    return value

def spoken_text(text):
    chunks=[]
    pos=0
    for address in ADDRESS.finditer(text):
        chunks.append(TOKEN.sub(_read,expand(text[pos:address.start()])))
        chunks.append(address[0])
        pos=address.end()
    chunks.append(TOKEN.sub(_read,expand(text[pos:])))
    return ''.join(chunks)
