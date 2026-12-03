"""Translate English RSS titles locally; preserve every original title and URL.

Only public headlines are processed. The snapshot remains usable if the
translation dependency or model is temporarily unavailable.
"""
import argparse
import json
import os
import re
import shutil
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

MODEL_VERSION = "argos-en-zh-1.9"
MODEL_URL = "https://data.argosopentech.com/argospm/v1/translate-en_zh-1_9.argosmodel"
MAX_DOWNLOAD = 120_000_000
MAX_EXTRACT = 350_000_000
HAN = re.compile(r"[\u3400-\u9fff]")
LATIN = re.compile(r"[A-Za-z]")

def is_english(title):
    return isinstance(title,str) and bool(LATIN.search(title)) and not HAN.search(title)

def good_translation(value):
    return isinstance(value,str) and bool(HAN.search(value)) and 0<len(value.strip())<=500

def prepare_model(root):
    root=Path(root)
    if (root/"model"/"model.bin").is_file() and (root/"sentencepiece.model").is_file():
        return root
    root.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root.parent) as temp:
        dest=Path(temp)/"data"
        dest.mkdir()
        archive=Path(temp)/"model.zip"
        request=urllib.request.Request(MODEL_URL,headers={"User-Agent":"CyberlawResearch headline translator/1.0"})
        with urllib.request.urlopen(request,timeout=45) as response,archive.open("wb") as out:
            total=0
            while True:
                chunk=response.read(1024*1024)
                if not chunk:break
                total+=len(chunk)
                if total>MAX_DOWNLOAD:raise ValueError("Model archive exceeds size limit")
                out.write(chunk)
        with zipfile.ZipFile(archive) as z:
            metadata=[n for n in z.namelist() if n.endswith("/metadata.json") or n=="metadata.json"]
            if len(metadata)!=1:raise ValueError("Unexpected model archive layout")
            prefix=metadata[0][:-len("metadata.json")]
            meta=json.loads(z.read(metadata[0]))
            if meta.get("from_code")!="en" or meta.get("to_code")!="zh":raise ValueError("Wrong language model")
            total=0
            for info in z.infolist():
                if info.is_dir() or not info.filename.startswith(prefix):continue
                rel=info.filename[len(prefix):]
                p=Path(rel)
                if p.is_absolute() or ".." in p.parts or not (rel.startswith("model/") or rel in ("metadata.json","sentencepiece.model")):continue
                total+=info.file_size
                if total>MAX_EXTRACT:raise ValueError("Extracted model too large")
                target=dest/p;target.parent.mkdir(parents=True,exist_ok=True)
                with z.open(info) as src,target.open("wb") as out:shutil.copyfileobj(src,out)
        if not (dest/"model"/"model.bin").is_file() or not (dest/"sentencepiece.model").is_file():raise ValueError("Missing model files")
        if root.exists():shutil.rmtree(root)
        dest.rename(root)
    return root

def translate_batch(titles,root):
    import ctranslate2
    import sentencepiece
    root=prepare_model(root)
    metadata=json.loads((root/"metadata.json").read_text(encoding="utf-8"))
    sp=sentencepiece.SentencePieceProcessor(model_file=str(root/"sentencepiece.model"))
    model=ctranslate2.Translator(str(root/"model"),device="cpu",compute_type="int8",inter_threads=1,intra_threads=2)
    inputs=[sp.encode(x,out_type=str) for x in titles]
    prefix=metadata.get("target_prefix","")
    target_prefix=[[prefix] for _ in inputs] if prefix else None
    results=model.translate_batch(inputs,target_prefix=target_prefix,beam_size=4,max_decoding_length=220,max_batch_size=8)
    texts=[]
    for result in results:
        tokens=result.hypotheses[0]
        if prefix and tokens and tokens[0]==prefix:tokens=tokens[1:]
        texts.append(sp.decode(tokens).strip())
    return texts

def annotate(record,previous,translate):
    old={(x.get("url"),x.get("title")):(x.get("title_zh"),x.get("translation_model")) for x in previous.get("items",[]) if x.get("translation_model") in (MODEL_VERSION,"assistant-zh-v1") and good_translation(x.get("title_zh"))}
    pending=[]
    for x in record.get("items",[]):
        if not is_english(x.get("title","")):continue
        cached=old.get((x.get("url"),x.get("title")))
        if cached:
            x["title_zh"],x["translation_model"]=cached
        else:
            pending.append(x)
    error=None
    if pending:
        try:
            results=translate([x["title"] for x in pending])
            if len(results)!=len(pending):raise ValueError("Translation batch length mismatch")
            for x,value in zip(pending,results):
                if good_translation(value):
                    x["title_zh"]=value.strip();x["translation_model"]=MODEL_VERSION
        except Exception as exc:
            error=type(exc).__name__+": "+str(exc)[:180]
            print("::warning::Headline translation unavailable: "+error,flush=True)
    english=[x for x in record.get("items",[]) if is_english(x.get("title",""))]
    translated=sum(good_translation(x.get("title_zh")) for x in english)
    record["translation"]={"model":MODEL_VERSION,"english":len(english),"translated":translated,"pending":len(english)-translated,"error":error}
    print("Headline translations: "+str(translated)+"/"+str(len(english)),flush=True)
    return record

def tests():
    a={"title":"AI data protection law","url":"https://example.org/a"}
    b={"title":"人工智能监管","url":"https://example.org/b"}
    c={"title":"AI chip rules","url":"https://example.org/c"}
    old={"items":[{**a,"title_zh":"人工智能数据保护法","translation_model":MODEL_VERSION}]}
    result=annotate({"items":[a,b,c]},old,lambda xs:["人工智能芯片规则"] if xs==["AI chip rules"] else [])
    assert result["translation"]["translated"]==2 and result["translation"]["pending"]==0
    assert a["title"]=="AI data protection law" and b.get("title_zh") is None and c["title_zh"]=="人工智能芯片规则"
    fresh={"items":[{"title":"AI law","url":"https://example.org/new"}]}
    assert annotate(fresh,{},lambda xs:["not translated"])["translation"]["pending"]==1
    print("Translation cache and fallback tests passed.")

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--input")
    parser.add_argument("--previous")
    parser.add_argument("--model-cache",default=os.path.expanduser("~/.cache/cyberlaw-live-en-zh"))
    parser.add_argument("--self-test",action="store_true")
    args=parser.parse_args()
    if args.self_test:
        tests();sys.exit(0)
    if not args.input:parser.error("--input required")
    path=Path(args.input);record=json.loads(path.read_text(encoding="utf-8"))
    previous={}
    if args.previous and Path(args.previous).is_file():
        try:previous=json.loads(Path(args.previous).read_text(encoding="utf-8"))
        except (ValueError,OSError):pass
    annotate(record,previous,lambda titles:translate_batch(titles,args.model_cache))
    path.write_text(json.dumps(record,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
