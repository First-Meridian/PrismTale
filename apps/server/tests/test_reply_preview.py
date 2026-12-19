import json

import pytest

from loom_server.services.reply_preview import ReplyPreview


@pytest.mark.parametrize("simulated", [False, True])
@pytest.mark.parametrize("ensure_ascii", [False, True])
def test_stream_decodes_every_split_boundary_without_exposing_json(simulated, ensure_ascii):
    content = '中文 🌱\n```py\nprint("\\path")\n```\t\r\b\f\x00 / {"content":"nested"}'
    obj = {"content": content}
    if simulated:
        obj = {"name": "submit_reply", "args": obj}
    encoded = json.dumps(obj, ensure_ascii=ensure_ascii)
    if simulated:
        encoded = "\n```tool\n" + encoded + "\n```"
    for split in range(len(encoded) + 1):
        preview = ReplyPreview(simulated)
        first = preview.feed(encoded[:split])
        assert content.startswith(first)
        assert first + preview.feed(encoded[split:]) == content
        assert preview.feed(' extra "content":"LEAK"') == ""
    preview = ReplyPreview(simulated)
    assert "".join(preview.feed(char) for char in encoded) == content


def test_escaped_surrogate_pair_is_emitted_only_when_both_halves_arrive():
    preview = ReplyPreview()
    assert preview.feed('{"content":"before\\ud83c') == "before"
    assert preview.feed('\\u') == ""
    assert preview.feed('df31after"}') == "🌱after"


@pytest.mark.parametrize("payload", ['{"other":{"content":"HIDDEN"}}',
                                     'prefix {"content":"HIDDEN"}',
                                     '```tool\n{"name":"other","args":{"content":"HIDDEN"}}\n```'])
def test_non_reply_layout_is_not_exposed(payload):
    for simulated in (False, True):
        preview = ReplyPreview(simulated)
        assert "".join(preview.feed(char) for char in payload) == ""


@pytest.mark.parametrize("suffix", ['\\qLEAK', '\\uXXXXLEAK', '\\udc00LEAK', '\\ud800\\u0041LEAK', '\nLEAK'])
def test_malformed_escape_stops_preview_and_never_emits_surrogates(suffix):
    preview = ReplyPreview()
    text = preview.feed('{"content":"safe' + suffix + '"}')
    assert text == "safe" and preview.feed("more") == ""
    text.encode("utf-8")


def test_large_content_is_decoded_incrementally_without_reparsing_the_prefix():
    preview = ReplyPreview()
    assert preview.feed('{"content":"') == ""
    piece = "a" * 8192
    for _ in range(128):
        assert preview.feed(piece) == piece
        assert preview.pending == ""
    assert preview.feed('"}') == ""
    fallback = ReplyPreview()
    assert fallback.feed("other " * 1000) == ""
    assert fallback.pending == "" and fallback.finished
