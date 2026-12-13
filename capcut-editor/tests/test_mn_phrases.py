from pathlib import Path
import sys, unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'electron'))
from mn_phrases import link_text,grouped_words
from pronunciation import parts

class PhraseTests(unittest.TestCase):
    def test_numbers(self):
        for original,target in [
            ('гурван тэрбум','гурван-тэрбум'),('25 минут','хорин-таван-минут'),
            ('хоёр сая төгрөг','хоёр-сая-төгрөг'),('арван таван жил','арван-таван-жил'),
            ('3 сая','гурван-сая'),('хоёр долоо хоног','хоёр-долоо-хоног')]:
            self.assertEqual(link_text(original),target)
    def test_boundaries(self):
        for text in ['гурван, тэрбум','гурван\nтэрбум','гурван… тэрбум','3.5 сая','10:25 минут','3,500 хүн','гурван-тэрбум','манай гэрт','гэр. Бүлэг']:
            self.assertEqual(link_text(text),text)
    def test_chunks(self):
        self.assertEqual(list(grouped_words('Бид “номын сан” руу хоёр цагийн дараа.')),['Бид','“номын сан”','руу','хоёр цагийн','дараа.'])
        self.assertEqual(list(grouped_words('гэр бүл,номын сан.')),['гэр бүл,номын сан.'])
    def test_user_rule(self):
        r=dict(key='гэр бүл',say='өөр дуудлага',transfer=False)
        self.assertEqual(parts('Гэр бүл номын санд',[r]),[('өөр дуудлага номын-санд',None)])
        self.assertEqual(parts('Гэр бүл номын санд',[]),[('Гэр-бүл номын-санд',None)])

if __name__=='__main__':
    unittest.main()
