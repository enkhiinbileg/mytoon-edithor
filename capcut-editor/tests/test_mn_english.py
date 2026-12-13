import sys, unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'electron'))
from mn_english import spoken_text, lexicon, phonetic
from pronunciation import parts

class EnglishTests(unittest.TestCase):
    def test_titles(self):
        self.assertEqual(spoken_text('YouTube дээр Solo Leveling үзлээ.'),'Ютүб дээр Соло Лэвэлинг үзлээ.')
        self.assertEqual(spoken_text('John Smith, AI, GPU, 3D, MP3'),'Жон Смит, Эй ай, Жи пи ю, гурван ди, Эм пи гурав')
        self.assertEqual(spoken_text('YouTube-д 800 хүн'),'Ютүб-д найман зуун хүн')
    def test_dictionary(self):
        words=lexicon()
        self.assertGreater(len(words),100000)
        for seq in set(words.values()):
            self.assertTrue(phonetic(seq))
        self.assertEqual(spoken_text('Knight'),'Найт')
        self.assertNotRegex(spoken_text("Don't forget MyToonTV and Qwizzor!"),'[a-zA-Z]')
    def test_preserve(self):
        self.assertEqual(spoken_text('Энэ бол монгол өгүүлбэр.'),'Энэ бол монгол өгүүлбэр.')
        self.assertEqual(spoken_text('https://example.com/a12 test@test.com'),'https://example.com/a12 test@test.com')
        self.assertEqual(spoken_text('12.5%'), 'арван хоёр бүхэл аравны таван хувь')
    def test_rule_priority(self):
        rules=[dict(key='Solo Leveling',say='Миний дуудлага')]
        self.assertEqual(parts('SOLO LEVELING, AI',rules),[('Миний дуудлага, Эй ай',None)])
        rule=dict(key='Knight',say='',transfer=True)
        self.assertEqual(parts('Knight',[rule]),[('',rule)])
if __name__=='__main__':unittest.main()
