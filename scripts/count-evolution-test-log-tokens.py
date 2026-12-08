"""Count exact tool text payloads with the pinned, already downloaded tokenizer."""

import gzip
import hashlib
import json
import sys
from functools import lru_cache
from pathlib import Path

asset_dir = Path(sys.argv[1]).resolve()
tokenizer_path = asset_dir / "deepseek-v32-tokenizer.json"
asset_sha = hashlib.sha256(tokenizer_path.read_bytes()).hexdigest()
if asset_sha != "cd050be35cae877f8f0aa847f45aa87e23835a56ca32b29b28545597852784e5":
    raise ValueError("Unexpected DeepSeek-V3.2 tokenizer SHA-256")

sys.path.insert(0, str(asset_dir / "vendor"))
import tokenizers

if tokenizers.__version__ != "0.22.1":
    raise ValueError("Expected tokenizers 0.22.1")
tokenizer = tokenizers.Tokenizer.from_file(str(tokenizer_path))


@lru_cache(maxsize=256)
def count(text):
    return len(tokenizer.encode(text, add_special_tokens=False).ids)


samples = []
for path in sys.argv[2:]:
    with gzip.open(path, "rt", encoding="utf-8") as file:
        sample = json.load(file)
    samples.append({
        "inlineTokens": count(sample["inline"]),
        "rawPageTokens": sum(count(page) for page in sample["pages"]),
    })

print(json.dumps({"tokenizerSha256": asset_sha, "tokenizers": tokenizers.__version__, "samples": samples}))
