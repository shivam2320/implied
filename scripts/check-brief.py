"""Independently invert exported quote IVs using Python's erfc, not app numerics.
Usage: python3 scripts/check-brief.py /path/to/implied-options-brief.json
Verifies numerical agreement only, not pricing-model or market validity.
"""
import json
import math
import sys
from pathlib import Path

brief = json.loads(Path(sys.argv[1]).read_text())
errors = []
normal = lambda x: 0.5 * math.erfc(-x / math.sqrt(2))
for row in brief['rows']:
    if not row['metrics']:
        continue
    years = row['metrics']['days_to_expiry'] / 365
    forward, discount = row['forward'], row['discount_factor']
    for quote in row['metrics']['points']:
        strike, put = quote['strike'], quote['type'] == 'put'
        def price(vol):
            s = vol * math.sqrt(years)
            d1 = math.log(forward / strike) / s + s / 2
            d2 = d1 - s
            return discount * (strike * normal(-d2) - forward * normal(-d1) if put else forward * normal(d1) - strike * normal(d2))
        lo, hi = 1e-10, 8
        for _ in range(100):
            mid = (lo + hi) / 2
            if price(mid) < quote['mid_usd']:
                lo = mid
            else:
                hi = mid
        errors.append(abs((lo + hi) / 2 - quote['iv']))
result = {'source': brief['source'], 'as_of': brief['as_of'], 'quotes_checked': len(errors),
          'maximum_iv_absolute_error': max(errors) if errors else None,
          'pass': bool(errors) and max(errors) < 1e-4}
print(json.dumps(result, indent=2))
if not result['pass']:
    sys.exit(1)
