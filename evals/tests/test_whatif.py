"""The what-if tool's local ranking must match the real search, or its before-and-after
results mean nothing. Free: one product read and cached query embeddings."""

import re

import pytest

from harness import retrieval, settings, whatif
from harness.cases import load_cases, query_text

CASES = [c for c in load_cases() if c["retrieval"] != "skip"]
EMBED_TEMPLATE = (settings.REPO_ROOT / "scripts" / "embed-refresh.ts").read_text()
EMBED_SCRIPT = (settings.REPO_ROOT / "scripts" / "embed-missing.ts").read_text()


@pytest.fixture(scope="module")
def products(http, supabase):
    supabase_url, service_key = supabase
    return whatif.fetch_products(http, supabase_url, service_key)


@pytest.mark.live
@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_local_ranking_matches_real_search(case, http, supabase, products, embedding_cache):
    embedding = embedding_cache.get(settings.QUERY_PREFIX + query_text(case))
    if embedding is None:
        pytest.skip("query embedding not cached; run npm run eval -- --embed")
    supabase_url, service_key = supabase
    real = [row["id"] for row in retrieval.search(http, supabase_url, service_key, embedding)]
    local = [row["id"] for row in whatif.local_search(embedding, products)]
    assert local == real


def test_embed_script_uses_the_template_the_tool_copies():
    """Fails if scripts/embed-refresh.ts changes how product text is built, or
    scripts/embed-missing.ts stops embedding it as a document."""
    template = EMBED_TEMPLATE.split("function buildToolText", 1)[1].split("\n}\n", 1)[0]
    labels = re.findall(r"`([A-Z][A-Za-z ]+): \$\{", template)
    assert labels == [
        "Name", "Tagline", "Description", "Category", "Best for", "Key features",
        "Experience level", "Pricing", "Pricing model", "Available in Canada",
    ]
    assert 'inputType: "document"' in EMBED_SCRIPT
    assert f'model: "{settings.VOYAGE_MODEL}"' in EMBED_SCRIPT


def test_whatif_flags_a_forbidden_product_replacing_another():
    """The count stays at one, but the forbidden product is a new one. Offline."""
    case = {"retrieval": "match", "ideal": []}
    before = {"a": {"hit": False, "returned": ["Old"], "forbidden_returned": ["Old"]}}
    after = {"a": {"hit": False, "returned": ["New"], "forbidden_returned": ["New"]}}
    assert whatif._regressions({"a": case}, before, after) == ["a: now returns forbidden ['New']"]
    assert whatif._regressions({"a": case}, before, before) == []
