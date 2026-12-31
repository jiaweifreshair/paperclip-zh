#!/usr/bin/env python3
"""Publish immutable releases or change the recommended version. Operator only."""
import argparse, datetime, fcntl, hashlib, json, os, re, shutil, tempfile, uuid
from pathlib import Path

def check(ok, why):
    if not ok:
        raise SystemExit(why)

def verify(path, sha):
    check(path.is_file() and not path.is_symlink(), "安装包不存在或不是普通文件")
    h=hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda:f.read(1048576),b""): h.update(block)
    check(path.stat().st_size > 0 and h.hexdigest()==sha, "安装包为空或校验失败")

def save(root, index):
    fd, name=tempfile.mkstemp(prefix=".index-",dir=root)
    try:
        with os.fdopen(fd,"w",encoding="utf-8") as output:
            json.dump(index,output,ensure_ascii=False,indent=2)
            output.flush()
            os.fsync(output.fileno())
            os.fchmod(output.fileno(),0o640)
        check(os.stat(name).st_size<=1048576,"版本索引过大")
        os.replace(name,root/"index.json")
    finally: Path(name).unlink(missing_ok=True)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--config",type=Path,default=Path("/etc/zhimai-downloads.json"))
    subs=parser.add_subparsers(dest="action",required=True)
    subs.add_parser("list")
    for verb in ["publish","current","withdraw","restore"]:
        p=subs.add_parser(verb)
        p.add_argument("version")
        if verb=="publish":
            p.add_argument("file",type=Path)
            p.add_argument("--sha256",required=True)
            p.add_argument("--notes",required=True)
            p.add_argument("--channel",choices=["internal","beta","stable"],default="internal")
            p.add_argument("--developer-id-signed",action="store_true")
            p.add_argument("--notarized",action="store_true")
    args=parser.parse_args()
    conf=json.loads(args.config.read_text())
    company=str(uuid.UUID(conf["companyId"]))
    root=Path(conf["root"])
    check(root.is_absolute() and root.is_dir() and not root.is_symlink(),"请配置独立的发布目录")
    with (root/".publish.lock").open("a") as lock:
        fcntl.flock(lock.fileno(),fcntl.LOCK_EX)
        catalog=root/"index.json"
        check(not catalog.is_symlink(),"禁止链接索引")
        data=json.loads(catalog.read_text()) if catalog.exists() else {"companyId":company,"current":None,"releases":[]}
        check(company==data["companyId"],"发布目录属于另一个组织")
        if args.action=="list":
            print(json.dumps(data,ensure_ascii=False,indent=2))
            return
        version=args.version
        check(len(version)<=80 and re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?",version,re.ASCII),"版本号应形如 0.177.1")
        item=next((x for x in data["releases"] if x["version"]==version),None)
        folder=root/version
        if args.action=="publish":
            check(not item and not folder.exists() and not folder.is_symlink(),"同版本不能覆盖，请提升版本号")
            check(0<len(args.notes.strip())<=4000 and args.file.name=="Zhimai-"+version+"-macos-arm64.zip","请核对更新说明、文件名与版本")
            check(not args.notarized or args.developer_id_signed,"请先核对开发者签名")
            check(args.channel!="stable" or args.notarized,"正式版须先通过公证核验")
            check(not args.file.is_symlink() and args.file.is_file(),"请提供普通安装包")
            stage=Path(tempfile.mkdtemp(prefix=".release-",dir=root))
            try:
                dest=stage/args.file.name
                shutil.copyfile(args.file,dest)
                verify(dest,args.sha256)
                dest.chmod(0o440)
                stage.chmod(0o2750)
                item=dict(version=version,channel=args.channel,platform="macos",arch="arm64",size=dest.stat().st_size,
                  publishedAt=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z"),
                  notes=args.notes.strip(),developerIdSigned=args.developer_id_signed,notarized=args.notarized,
                  sha256=args.sha256,filename=dest.name,published=True)
                data["releases"].insert(0,item)
                data["current"]=version
                stage.rename(folder)
            finally:
                if stage.exists(): shutil.rmtree(stage)
        else:
            check(item and Path(item["filename"]).name==item["filename"] and not folder.is_symlink(),"无法识别该版本")
            if args.action=="withdraw":
                check(data["current"]!=version,"请先指定其他推荐版本")
                item["published"]=False
            else:
                verify(folder/item["filename"],item["sha256"])
                if args.action=="restore":item["published"]=True
                else:
                    check(item["published"],"该版本已撤回")
                    data["current"]=version
        save(root,data)
        print(args.action,version,"current",data["current"],item["sha256"])
if __name__=="__main__":main()
