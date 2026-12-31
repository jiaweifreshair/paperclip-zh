"""One authorized PostgreSQL snapshot per line. Only identifiers leave the worker."""
import json
import logging
import os
import re
import sys
import tempfile
import unicodedata
import warnings


MAX_LINE = 192 * 1024
UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
OWNER = re.compile(r"[0-9a-f]{64}")


def offline(event, args):
    # Defense in depth for SDK defaults (including setup_config on import).
    # Also run under a nonprivileged account with no egress and a read-only FS.
    if event == "open":
        if args[2] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND):
            raise PermissionError()
    elif event.startswith("socket.") or event in {
        "subprocess.Popen", "os.system", "os.posix_spawn", "os.mkdir",
        "os.remove", "os.rename", "os.rmdir", "sqlite3.connect",
    }:
        raise PermissionError()


def load_runtime():
    logging.disable(logging.CRITICAL)
    warnings.simplefilter("ignore")
    os.environ.update(MEM0_TELEMETRY="false", MEM0_DIR=os.path.dirname(os.path.abspath(__file__)),
                      OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1")
    tempfile.tempdir = os.environ["MEM0_DIR"]
    sys.addaudithook(offline)
    # Disable optional automatic model downloads even if present in the environment.
    sys.modules["spacy"] = sys.modules["fastembed"] = None
    from mem0 import Memory
    from mem0.vector_stores.qdrant import Qdrant
    from qdrant_client import QdrantClient

    class NoHistory:
        def add_history(self, *args, **kwargs):
            pass

    class LocalMemory(Memory):
        # The pinned SDK constructs hosted model clients and SQLite even when
        # infer=False. Replace only initialization, retaining Mem0 add/search.
        def __init__(self, config):
            self.config = config
            self.api_version = config.version
            self.llm = self.reranker = self._entity_store = None
            self.db = NoHistory()
            self.vector_store = Qdrant(**config.vector_store.config.model_dump())

    return LocalMemory, QdrantClient


def terms(text):
    """Lexical similarity only. Chinese character pairs and whole Latin words."""
    normalized = unicodedata.normalize("NFKC", text).casefold()
    normalized = re.sub(r"请帮我|我希望|帮我|我的|根据|关于|一下", " ", normalized)
    for word in re.findall(r"[\u3400-\u9fff]+|[a-z0-9]+", normalized):
        if word.isascii() or len(word) == 1:
            yield word
        else:
            for i in range(len(word) - 1):
                yield word[i:i + 2]


class LocalEmbedding:
    def __init__(self, records):
        # Build a collision-free vocabulary just for this request.
        self.vocab = {term for text in records.values() for term in terms(text)}

    def embed(self, text, memory_action):
        present = set(terms(text))
        return [1.0 if token in present else 0.0 for token in self.vocab]


def check_text(value, limit):
    if not isinstance(value, str) or not value.strip() or len(value) > limit or "\x00" in value:
        raise ValueError()
    value.encode("utf-8")  # Reject unpaired surrogates in JSON escape sequences.
    return value


def recall(runtime, request):
    if not isinstance(request, dict) or request.keys() != {"owner", "query", "memories"}:
        raise ValueError()
    owner, rows = request["owner"], request["memories"]
    query = check_text(request["query"], 4000)
    if not OWNER.fullmatch(owner) or not isinstance(rows, list) or len(rows) > 50:
        raise ValueError()
    records = {}
    for row in rows:
        if row.keys() != {"id", "text"} or not UUID.fullmatch(row["id"]) or row["id"] in records:
            raise ValueError()
        records[row["id"]] = check_text(row["text"], 180)

    embedding = LocalEmbedding(records)
    if embedding.vocab.isdisjoint(terms(query)):
        return []
    LocalMemory, QdrantClient = runtime
    # QdrantClient(path=":memory:") would create files. Pass a real in-memory
    # client, since the Mem0 Qdrant adapter normally interprets path literally.
    client = QdrantClient(location=":memory:")
    try:
        index = LocalMemory.from_config({
            "history_db_path": ":memory:",
            "vector_store": {
                "provider": "qdrant",
                "config": {"client": client, "path": ":memory:", "embedding_model_dims": len(embedding.vocab)},
            },
        })
        index.embedding_model = embedding
        for key, text in records.items():
            index.add(text, user_id=owner, metadata={"record_id": key}, infer=False)
        # Resolve score ties by stable PostgreSQL ID, not Mem0's random point ID.
        hits = index.search(query, filters={"user_id": owner}, top_k=len(records), threshold=0.1, rerank=False)
        ids = []
        for hit in sorted(hits["results"], key=lambda row: (-round(row["score"], 6), row["metadata"]["record_id"])):
            key = hit["metadata"]["record_id"]
            if hit["user_id"] != owner or key not in records or hit["memory"] != records[key]:
                raise ValueError()
            if key not in ids:
                ids.append(key)
        return ids[:5]
    finally:
        client.close()


def serve():
    # Keep SDK output, warnings and tracebacks off the private JSON channel.
    output = os.fdopen(os.dup(1), "wb", buffering=0)
    with open(os.devnull, "wb") as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)
    try:
        runtime = load_runtime()
    except Exception:
        runtime = None
    stream = sys.stdin.buffer
    while line := stream.readline(MAX_LINE + 1):
        try:
            if len(line) > MAX_LINE:
                while line and not line.endswith(b"\n"):
                    line = stream.readline(MAX_LINE + 1)
                raise ValueError()
            if runtime is None:
                raise RuntimeError()
            result = {"ids": recall(runtime, json.loads(line.decode("utf-8")))}
        except Exception:
            result = {"error": True}
        del line
        output.write(json.dumps(result, separators=(",", ":")).encode() + b"\n")


if __name__ == "__main__":
    serve()
