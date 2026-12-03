"""Preserve reviewed Chinese headlines, never publish unchecked literal MT.

Hourly editorial task reads original news and prepares natural Chinese titles.
The RSS workflow keeps original headlines available pending editorial review.
"""
import argparse
import json
import re
from pathlib import Path

MODEL_VERSION="assistant-zh-v1"
HAN=re.compile(r"[\u3400-\u9fff]")
LATIN=re.compile(r"[A-Za-z]")

def is_english(title):
    return isinstance(title,str) and bool(LATIN.search(title)) and not HAN.search(title)

def good_translation(value):
    return isinstance(value,str) and bool(HAN.search(value)) and 0<len(value.strip())<=500

def approved(item):
    return item.get("translation_model")==MODEL_VERSION and good_translation(item.get("title_zh"))

def annotate(record,previous,translate=None):
    # The source title and URL must both be identical before reusing a review.
    # Never reclassify unchecked model output as an approved headline.
    old={(x.get("url"),x.get("title")):x["title_zh"] for x in previous.get("items",[]) if approved(x)}
    english=[]
    for item in record.get("items",[]):
        if not is_english(item.get("title","")):
            continue
        english.append(item)
        if approved(item):
            continue
        item.pop("title_zh",None)
        item.pop("translation_model",None)
        value=old.get((item.get("url"),item.get("title")))
        if value:
            item["title_zh"]=value
            item["translation_model"]=MODEL_VERSION
    count=sum(approved(x) for x in english)
    record["translation"]={"model":MODEL_VERSION,"english":len(english),"translated":count,"pending":len(english)-count,"error":None}
    print(f"Reviewed Chinese headlines: {count}/{len(english)}; pending contextual review: {len(english)-count}",flush=True)
    return record

def tests():
    source={"title":"UK announces ransomware payment ban for public sector orgs","url":"https://example.org/uk"}
    wrong={**source,"title_zh":"英国宣布禁止向公共部门收取赎金","translation_model":"argos-en-zh-1.9"}
    good={**source,"title_zh":"英国拟禁止公共部门向勒索软件攻击者支付赎金","translation_model":MODEL_VERSION}
    local={"title":"人工智能监管","url":"https://example.org/china"}
    def no_mt(_):
        raise AssertionError("Unreviewed machine translation must not run")
    rec=annotate({"items":[dict(wrong),dict(local)]},{"items":[wrong]},no_mt)
    assert rec["translation"]["pending"]==1 and "title_zh" not in rec["items"][0]
    rec=annotate({"items":[dict(source),dict(local)]},{"items":[good]},no_mt)
    assert rec["translation"]["translated"]==1 and rec["items"][0]["title_zh"]==good["title_zh"]
    assert rec["items"][0]["title"]==source["title"] and rec["items"][0]["url"]==source["url"]
    changed={**source,"title":"UK ransomware payment ban takes effect"}
    assert annotate({"items":[changed]},{"items":[good]},no_mt)["translation"]["pending"]==1
    print("Reviewed translation reuse, rejection of wrong raw MT, and changed-original tests passed.")

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--input")
    parser.add_argument("--previous")
    parser.add_argument("--model-cache",help="Deprecated; retained for compatibility")
    parser.add_argument("--self-test",action="store_true")
    args=parser.parse_args()
    if args.self_test:
        tests()
    else:
        if not args.input:parser.error("--input required")
        path=Path(args.input);record=json.loads(path.read_text(encoding="utf-8"))
        previous={}
        if args.previous and Path(args.previous).is_file():
            try:previous=json.loads(Path(args.previous).read_text(encoding="utf-8"))
            except (ValueError,OSError):pass
        annotate(record,previous)
        path.write_text(json.dumps(record,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
