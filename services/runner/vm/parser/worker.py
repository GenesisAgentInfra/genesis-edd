"""Process only bounded in-memory documents with the official partitioners."""
import base64
import io
import json
import sys
from importlib.metadata import version
from pathlib import PurePath

from unstructured.partition.csv import partition_csv
from unstructured.partition.tsv import partition_tsv
from unstructured.partition.html import partition_html
from unstructured.partition.text import partition_text

TYPES = {".txt":partition_text, ".html":partition_html, ".htm":partition_html,
         ".csv":partition_csv, ".tsv":partition_tsv}


def partition(source):
    name = source["name"]
    kind = PurePath(name).suffix.lower()
    if not name or len(name)>160 or PurePath(name).name != name or kind not in TYPES:
        raise ValueError()
    data = base64.b64decode(source["content_base64"],validate=True)
    if not 0 < len(data) <= 32768:
        raise ValueError()
    data.decode("utf-8")
    result = TYPES[kind](file=io.BytesIO(data), metadata_filename=name, languages=["eng"], encoding="utf-8")
    elements = [element.to_dict() for element in result]
    if len(elements)>200 or len(json.dumps(elements).encode())>48000:
        raise ValueError()
    return elements


if __name__=="__main__":
    try:
        doc=json.loads(sys.stdin.buffer.read(49000))
        print(json.dumps(dict(version=version("unstructured"),elements=partition(doc))))
    except Exception:
        print(json.dumps(dict(error="document rejected")))
