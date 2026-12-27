"""Read-only validation of tracked public website source. No external requests or secret values in output."""
import json, re, subprocess, sys, xml.etree.ElementTree as ET
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit, unquote

ROOT = Path(sys.argv[1] if len(sys.argv)>1 else '.').resolve()
HOSTS = {'isccredit.com','www.isccredit.com'}
errors=[]; refs=0; scripts=0
class Page(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True); self.ids=[];self.links=[];self.canon=[];self.robots=[];self.scripts=[];self.cur=None
    def handle_starttag(self,tag,attrs):
        a=dict(attrs)
        if a.get('id'): self.ids.append(a['id'])
        if tag=='a' and a.get('name'): self.ids.append(a['name'])
        for k in ('href','src','action'):
            if a.get(k):self.links.append(a[k])
        if tag=='link' and 'canonical' in a.get('rel','').lower().split(): self.canon.append(a.get('href'))
        if tag=='meta' and a.get('name','').lower()=='robots':self.robots.append(a.get('content',''))
        if tag=='script' and not a.get('src'):self.cur=[a.get('type','').lower(),[]]
    def handle_data(self,data):
        if self.cur is not None:self.cur[1].append(data)
    def handle_endtag(self,tag):
        if tag=='script' and self.cur is not None:self.scripts.append((self.cur[0],''.join(self.cur[1])));self.cur=None

def check_js(src,f,kind='script'):
    global scripts
    scripts+=1
    args=['node','--check','-'] if kind!='module' else ['node','--input-type=module','--check','-']
    if subprocess.run(args,input=src,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE).returncode:errors.append(f'{f}: invalid JavaScript syntax (details withheld)')

pages={}
for f in sorted(ROOT.rglob('*.html')):
    if any(p.startswith('.') for p in f.relative_to(ROOT).parts):continue
    rel=f.relative_to(ROOT).as_posix();p=Page();p.feed(f.read_text());pages[rel]=p
    if len(p.ids)!=len(set(p.ids)):errors.append(f'{rel}: duplicate anchor or ID')
    for typ,script in p.scripts:
        if typ=='application/ld+json':
            try:json.loads(script)
            except ValueError:errors.append(f'{rel}: invalid JSON-LD')
        elif typ in ('','application/javascript','text/javascript','module') and script.strip():check_js(script,rel,typ)
try: urls={x.text for x in ET.parse(ROOT/'sitemap.xml').getroot().findall('.//{*}loc')}
except (OSError,ET.ParseError):urls=set();errors.append('sitemap.xml: missing or malformed')
for rel,p in pages.items():
    canonical='https://www.isccredit.com/'+rel.removesuffix('index.html')
    noindex=any('noindex' in x.lower() for x in p.robots)
    if rel!='404.html' and p.canon!=[canonical]:errors.append(f'{rel}: canonical missing or different')
    if rel!='404.html' and (canonical in urls)==noindex:errors.append(f'{rel}: sitemap/indexing mismatch')
    for raw in p.links:
        try:u=urlsplit(raw)
        except ValueError:errors.append(f'{rel}: invalid link');continue
        if u.scheme and u.scheme not in ('http','https'):continue
        if u.netloc and u.hostname not in HOSTS:continue
        if u.path.startswith('/api/'):continue
        loc=unquote(u.path);target=(ROOT/rel if not loc else (ROOT/loc.lstrip('/') if loc.startswith('/') else ROOT/Path(rel).parent/loc)).resolve()
        if target.is_dir():target=target/'index.html'
        refs+=1
        if not target.is_relative_to(ROOT) or not target.is_file():errors.append(f'{rel}: broken local reference');continue
        if u.fragment and target.suffix=='.html' and u.fragment!='top':
            dst=pages.get(target.relative_to(ROOT).as_posix())
            if dst is not None and unquote(u.fragment) not in dst.ids:errors.append(f'{rel}: missing local anchor')
for f in sorted(ROOT.rglob('*.js')):
    if any(x.startswith('.') for x in f.relative_to(ROOT).parts):continue
    check_js(f.read_text(),f.relative_to(ROOT), 'module' if 'functions' in f.relative_to(ROOT).parts else 'script')
# Narrow credential signature check. It does not prove absence of all secrets.
patterns={
 'private key':r'-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----',
 'GitHub token':r'\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b',
 'AWS key':r'\b(?:AKIA|ASIA)[A-Z0-9]{16}\b',
 'OpenAI-like secret':r'\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b',
 'Google API key':r'\bAIza[0-9A-Za-z_-]{35}\b',
 'Resend-like key':r'\bre_[A-Za-z0-9]{24,}\b',
 'Mailchimp-like key':r'\b[a-f0-9]{32}-us\d{1,2}\b',
 'Slack-like token':r'\bxox[baprs]-[A-Za-z0-9-]{15,}\b',
 'credential literal':r'''(?i)\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|password|client[_-]?secret)\s*[:=]\s*['\"][A-Za-z0-9_\-./+=]{18,}['\"]''',
}
textfiles=0
for f in sorted(ROOT.rglob('*')):
    if not f.is_file():continue
    if any(x.startswith('.') and x!='.github' for x in f.relative_to(ROOT).parts):continue
    if '.github' in f.relative_to(ROOT).parts and f.name!='CODEOWNERS':continue
    if f.suffix.lower() not in ('.html','.js','.json','.txt','.xml','.toml') and f.name not in ('CODEOWNERS','_headers'):continue
    t=f.read_text(errors='replace');textfiles+=1
    for name,pat in patterns.items():
        for m in re.finditer(pat,t): errors.append(f'{f.relative_to(ROOT)}:{t.count(chr(10),0,m.start())+1}: possible {name} (value withheld)')
print(f'{len(pages)} HTML pages; {len(urls)} sitemap URLs; {refs} local references; {scripts} JavaScript syntax checks; {textfiles} source files checked for credential signatures')
for e in errors:print(e)
print(f'{len(errors)} failures');sys.exit(bool(errors))
