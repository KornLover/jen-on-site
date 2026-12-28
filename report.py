import re
LINE = re.compile(
    r'(?P<ip>\S+) \S+ \S+ \[(?P<time>.*?)\] '
    r'"(?P<method>\S+) (?P<path>\S+)[^"]*" '
    r'(?P<status>\d{3}) (?P<bytes>\S+)'
)

records = []
with open(LOG_PATH) as f:
    for line in f:
        m = LINE.match(line)
        if m:
            records.append(m.groupdict())

from collections import Counter

ips     = Counter(r["ip"] for r in records)
paths   = Counter(r["path"] for r in records)
statuses= Counter(r["status"] for r in records)
errors  = sum(n for s, n in statuses.items() if s.startswith("4") or s.startswith("5"))

from datetime import date

yesterday = date.today().strftime("%Y-%m-%d")   # adjust if you run at midnight
report = f"""Visitor report for {yesterday}
{'='*40}
Total requests : {len(records)}
Unique IPs     : {len(ips)}
Errors (4xx/5x): {errors}

Top 10 visitor IPs:
{chr(10).join(f'  {n:>5}  {ip}' for ip, n in ips.most_common(10))}

Top 5 requested paths:
{chr(10).join(f'  {n:>5}  {p}' for p, n in paths.most_common(5))}
"""

import tarfile

archive_name = f"/home/jen/site-reports/report-{yesterday}.tar.gz"
with tarfile.open(archive_name, "w:gz") as tar:
    tar.add(log_file, arcname=f"access-{yesterday}.log")   # arcname = name inside the archive
    tar.add(report_file, arcname=f"report-{yesterday}.txt")

