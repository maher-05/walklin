"""Provision the pinned Sherpa-ONNX files for local Android builds."""
import argparse
import hashlib
from pathlib import Path
import subprocess
import tarfile
from zipfile import ZipFile


MODULE = Path(__file__).resolve().parent
DEFAULT_CACHE = MODULE.parents[1] / ".expo" / "wake-inspect"
RELEASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download"
MODEL = "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01"
ENGINE_URL = f"{RELEASE}/v1.12.34/sherpa-onnx-1.12.34.aar"
MODEL_URL = f"{RELEASE}/kws-models/{MODEL}.tar.bz2"
ENGINE_SHA = "9042637b206ef2dd98ea3a2fe28ffaa7e8767557848d94b5e25c268db188535b"
MODEL_SHA = "f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a"
ABIS = ("arm64-v8a", "armeabi-v7a", "x86_64", "x86")
LIBS = ("libonnxruntime.so", "libsherpa-onnx-c-api.so", "libsherpa-onnx-cxx-api.so", "libsherpa-onnx-jni.so")
# Generated with SentencePiece 0.2.1 using the pinned archive's bpe.model.
KEYWORD_TOKENS = "\u2581HE Y \u2581W AL K LI N"


def digest(path):
    with path.open("rb") as artifact:
        return hashlib.file_digest(artifact, "sha256").hexdigest()


def fetch(path, url, sha):
    if path.is_file() and digest(path) == sha:
        return
    partial = path.with_suffix(path.suffix + ".partial")
    subprocess.run(
        ["curl", "--fail", "--location", "--silent", "--show-error",
         "--retry", "2", "--max-time", "600", url, "--output", str(partial)],
        check=True,
    )
    if digest(partial) != sha:
        raise ValueError(f"Unexpected SHA-256 for {path.name}")
    partial.replace(path)


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def provision(cache):
    cache.mkdir(parents=True, exist_ok=True)
    engine = cache / "engine.aar"
    model = cache / "model.tar.bz2"
    fetch(engine, ENGINE_URL, ENGINE_SHA)
    fetch(model, MODEL_URL, MODEL_SHA)
    output = MODULE / "android" / "generated"
    marker = output / "prepared"
    marker.unlink(missing_ok=True)

    with ZipFile(engine) as archive:
        write(output / "classes.jar", archive.read("classes.jar"))
        for abi in ABIS:
            for lib in LIBS:
                name = f"jni/{abi}/{lib}"
                write(output / name, archive.read(name))

    with tarfile.open(model, "r:bz2") as archive:
        def asset(name):
            with archive.extractfile(f"{MODEL}/{name}") as member:
                return member.read()

        assets = output / "assets" / "walklin-kws"
        card = asset("README.md")
        if b"license: Apache License 2.0" not in card:
            raise ValueError("Unexpected model license declaration")
        tokens = asset("tokens.txt")
        vocabulary = {line.rsplit(" ", 1)[0] for line in tokens.decode().splitlines()}
        if not set(KEYWORD_TOKENS.split()) <= vocabulary:
            raise ValueError("Wake phrase tokens do not match the pinned model")
        write(assets / "MODEL-README.md", card)
        write(assets / "tokens.txt", tokens)
        write(assets / "keywords.txt", f"{KEYWORD_TOKENS} @HEY_WALKLIN\n".encode())
        for part in ("encoder", "decoder", "joiner"):
            write(assets / f"{part}.onnx", asset(f"{part}-epoch-12-avg-2-chunk-16-left-64.onnx"))

    marker.write_text("Sherpa-ONNX 1.12.34\n", encoding="utf-8")
    print("Prepared Sherpa-ONNX 1.12.34 and Hey Walklin assets for local Android builds.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=DEFAULT_CACHE)
    provision(parser.parse_args().cache)
