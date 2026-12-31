"""Patch only the two known deployment entry points. Never replace other changes."""
import hashlib, json, os, pathlib, re, sys
root=pathlib.Path(sys.argv[1])
work=pathlib.Path(sys.argv[2])
member=sys.argv[3]
assert re.fullmatch('[a-zA-Z0-9_-]{1,80}',member)
script=(root/'server/src/jeecg/server.mjs').read_text()
assert hashlib.sha256(script.encode()).hexdigest() in (
 'c7f8d299d310b08f10813ceca9a9add6bef321b40bbacaca93f56839ae5e0198',
 'be2ed63a44f95aa69616b843d60c8cfef2ccace01e11454b30279fcd06bf2693')
index=(root/'ui/dist-organization/index.html').read_text()
assert index.count('</body>')==1 and 'assistant-v1.js' not in index
native='const native = await nativeBoard(port, origin);'
call='    const result = await collaborate(sql, d, issuer, op, {'
for k,v in [
 (native,native+'''
const assistant = (await import("./assistant-v1/assistant-gateway.mjs")).setupAssistant({
  env: JSON.parse(readFileSync(new URL("./assistant-v1/pilot.json", import.meta.url), "utf8")),
  sql, issuer, tenant, origin, port,
});'''),
 ('        "organization-profile",','        "assistant",\n        "organization-profile",'),
 (call,'    if (op === "assistant") return res.json(await assistant.handle({req,session,directory:d,input:b}));\n'+call),
 ('      await sql.end();','      assistant.close();\n      await sql.end();')]:
    assert script.count(k)==1,k
    script=script.replace(k,v)
(work/'server.pilot.mjs').write_text(script)
(work/'index.pilot.html').write_text(index.replace('</body>','<script defer src="/assets/assistant-v1.js"></script></body>'))
cfg=json.loads(pathlib.Path('/etc/zhimai-downloads.json').read_text())
assert cfg['prefix']=='ZM' and cfg['tenant']==1001
(work/'pilot.json').write_text(json.dumps(dict(ZM_COMPANY_ID=cfg['companyId'],ZM_ASSISTANT_MEMBER=member,
        ZM_ASSISTANT_PYTHON='/opt/zhimai-memory-v1/bin/python',ZM_ASSISTANT_DISPATCH='1')))
