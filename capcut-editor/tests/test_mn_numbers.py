from pathlib import Path
import sys, unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'electron'))
from mn_numbers import expand,cardinal
from pronunciation import parts

class NumberTests(unittest.TestCase):
    def test_context(self):
        for src,expect in [('0','тэг'),('8','найм'),('800','найман зуу'),('800 хүн','найман зуун хүн'),
            ('800 гаруй','найман зуу гаруй'),('1,800 төгрөг','нэг мянга найман зуун төгрөг'),
            ('3 000 000 000','гурван тэрбум'),('3 тэрбум','гурван тэрбум'),('1000000000000','нэг их наяд'),
            ('25%','хорин таван хувь'),('-5','хасах тав'),('3.5','гурав бүхэл аравны тав'),
            ('3-р анги','гуравдугаар анги'),('2-р','хоёрдугаар'),('3:00 цаг','гурван цаг'),
            ('2026-12-13','хоёр мянга хорин зургаан оны арван хоёрдугаар сарын арван гурав'),
            ('08:30','найман цаг гучин минут'),('10 кг','арван килограмм'),('007','тэг тэг долоо')]:
            self.assertEqual(expand(src),expect,src)
    def test_exceptions(self):
        for src in ['A123','abc','1.2.3','2026-02-30','12/34','1-2','23:65','1000000000000000']:
            self.assertEqual(expand(src),src)
    def test_rules(self):
        r=[dict(key='800',say='найман зуу'),dict(key='1',say='нэг')]
        self.assertEqual(parts('1,800 хүн',r)[0][0].replace('-',' '),'нэг мянга найман зуун хүн')
        self.assertEqual(parts('800 хүн',r)[0][0].replace('-',' '),'найман зуун хүн')
        self.assertEqual(parts('800',[dict(key='800',say='өөрөөр')]),[('өөрөөр',None)])
    def test_range(self):
        for n in range(10000):
            self.assertEqual(expand(str(n)),cardinal(n))
            self.assertEqual(expand(str(n)+' хүн'),cardinal(n,True)+' хүн')
            self.assertFalse(any(ch.isdigit() for ch in cardinal(n)))
if __name__=='__main__': unittest.main()
