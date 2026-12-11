# Simulate: same CTC with er 3000 vs 3250 → special allowance delta
from decimal import Decimal, ROUND_HALF_UP
def rupee(v):
  return Decimal(str(v)).quantize(Decimal('1'), rounding=ROUND_HALF_UP)
def split(ctc, er):
  monthly=rupee(ctc); basic=rupee(monthly*Decimal('0.6')); hra=rupee(basic*Decimal('0.5')); er=rupee(er)
  special=rupee(monthly-basic-hra-er)
  return dict(basic=basic,hra=hra,special=special,er=er,ctc=rupee(basic+hra+special+er))
for ctc in [130000, 92000, 150000]:
  a=split(ctc,3000); b=split(ctc,3250)
  print(f'CTC {ctc}: special@3000={a["special"]} special@3250={b["special"]} delta={a["special"]-b["special"]}')
print('25k*0.13=', round(25000*0.13), '25k*0.12=', round(25000*0.12), 'EDLI+Admin=', round(25000*0.005)+round(25000*0.005))
