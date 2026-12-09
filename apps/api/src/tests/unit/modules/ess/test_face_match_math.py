"""Pure math tests for face match helpers (no InsightFace models required)."""

from modules.ess.face_match import compare_embeddings, cosine_similarity


def test_cosine_identical_vectors():
    v = [0.1, 0.2, 0.3, 0.4] * 128  # 512-d
    assert cosine_similarity(v, v) > 0.999


def test_compare_embeddings_threshold():
    v = [1.0] + [0.0] * 511
    w = [0.9] + [0.0] * 511
    result = compare_embeddings(v, w, threshold=0.5)
    assert result.matched is True
    assert result.similarity > 0.5

    fail = compare_embeddings(v, [0.0, 1.0] + [0.0] * 510, threshold=0.8)
    assert fail.matched is False
