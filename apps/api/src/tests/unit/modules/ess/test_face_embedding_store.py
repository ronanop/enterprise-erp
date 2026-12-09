"""Multi-template face embedding store helpers."""

from modules.ess.face_match import (
    EMBEDDING_DIM,
    build_embedding_store,
    normalize_embedding_store,
)


def test_legacy_sface_vector_dropped_for_auraface_dim():
    vec = [0.1] * 128
    assert normalize_embedding_store(vec) == []


def test_auraface_vector_kept():
    vec = [0.1] * EMBEDDING_DIM
    assert len(normalize_embedding_store(vec)) == 1


def test_build_store_caps_templates():
    store = None
    for i in range(5):
        store = build_embedding_store(
            store,
            [float(i)] * EMBEDDING_DIM,
            fingerprint=f"fp{i}",
            max_templates=3,
        )
    templates = normalize_embedding_store(store)
    assert len(templates) == 3
    assert templates[0][0] == 4.0  # newest first
    assert store["version"] == 2
    assert store["engine"] == "yunet-auraface-v1"
