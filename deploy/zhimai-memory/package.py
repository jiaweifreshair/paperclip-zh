"""Assemble the pilot from named runtime files only. Refuse stale outputs."""
import argparse, pathlib, tarfile, tempfile, shutil, hashlib
P = pathlib.Path
here = P(__file__).resolve().parent
repo = here.parents[1]
args = argparse.ArgumentParser()
args.add_argument('widget',type=P)
args.add_argument('destination',type=P)
opts = args.parse_args()
with tempfile.TemporaryDirectory() as t:
    root=P(t)
    dest=root/'payload'
    dest.mkdir()
    for f in ['activate.sh','patch-entry.py','check-install.mjs']:
        shutil.copyfile(here/f,root/f)
    shutil.copyfile(opts.widget,root/'assistant-v1.js')
    router='packages/plugins/plugin-zhimai-org/src/flows/rd-skills.mjs'
    shutil.copyfile(repo/router,dest/'rd-skills.mjs')
    shutil.copyfile(repo/'server/src/services/collaboration/instruction-role.mjs', dest/'instruction-role.mjs')
    for file in (repo/'server/src/jeecg').glob('assistant*.mjs'):
        if file.stem.endswith('.test'):
            continue
        code=(file.read_text()
              .replace('../../../deploy/','./deploy/')
              .replace('../../../'+router,'./rd-skills.mjs')
              .replace('../services/collaboration/instruction-role.mjs','./instruction-role.mjs')
              .replace('../services/collaboration/', '../../services/collaboration/')
              .replace('../../../packages/', '../../../../packages/'))
        (dest/file.name).write_text(code)
    for f in ['validate-org-flow-pack.mjs',*['zhimai-iteration/'+x for x in ('team.json','routine.json','workflow.mjs','dev-schema.mjs','stdio.mjs')],
              *['zhimai-memory/'+x for x in ('worker.py','requirements.txt','schema.sql')]]:
        target=dest/'deploy'/f
        target.parent.mkdir(exist_ok=True,parents=True)
        shutil.copyfile(repo/'deploy'/f,target)
    with tarfile.open(opts.destination,'x:gz') as tar:
        for f in sorted(root.rglob('*')):
            if f.is_file():
                tar.add(f,arcname=str(f.relative_to(root)),recursive=False)
print(hashlib.sha256(opts.destination.read_bytes()).hexdigest(),opts.destination.stat().st_size)
