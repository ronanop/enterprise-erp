import httpx
urls = [
  ('ERP_WH_POST', 'https://erp.iconnectplus.in/api/v1/hrms/webhooks/events', 'POST'),
  ('ERP_WH_GET', 'https://erp.iconnectplus.in/api/v1/hrms/webhooks/events', 'GET'),
  ('ERP_HEALTH', 'https://erp.iconnectplus.in/api/v1/health', 'GET'),
  ('HRMS_HEALTH', 'https://hrms-prod.172.16.200.157.sslip.io/api/v1/health', 'GET'),
  ('HRMS_API_HEALTH', 'https://hrms-prod.172.16.200.157.sslip.io/health', 'GET'),
]
for name, url, method in urls:
  try:
    with httpx.Client(timeout=15.0, verify=False, follow_redirects=True) as c:
      if method == 'POST':
        r = c.post(url, json={"ping": True})
      else:
        r = c.get(url)
      body = (r.text or '')[:250].replace('\n',' ')
      print(f'{name}: {r.status_code} {body}')
  except Exception as e:
    print(f'{name}: ERR {type(e).__name__}: {e}')
