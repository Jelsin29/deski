"""Server-sent event assembly, independent of any provider."""

import asyncio

from app.llm.common import data_events


class TextResponse:
    """The one method of an HTTP response that ``data_events`` reads."""

    def __init__(self, *chunks):
        self.chunks = chunks

    async def aiter_text(self):
        for chunk in self.chunks:
            yield chunk


def events_of(*chunks):
    async def collect():
        return [event async for event in data_events(TextResponse(*chunks))]

    return asyncio.run(collect())


def test_a_blank_line_ends_an_event():
    assert events_of("data: one\n\ndata: two\n\n") == ["one", "two"]


def test_data_lines_of_one_event_are_joined_with_newlines():
    assert events_of("data: first\ndata: second\n\n") == ["first\nsecond"]


def test_only_one_leading_space_of_the_value_is_dropped():
    assert events_of("data:  padded\n\ndata:tight\n\n") == [" padded", "tight"]


def test_comments_and_other_fields_are_ignored():
    assert events_of(": keepalive\n\nevent: ping\nid: 7\ndata: kept\n\n") == ["kept"]


def test_a_crlf_split_across_chunks_is_one_line_break():
    assert events_of("data: one\r", "\n\r", "\ndata: two\n\n") == ["one", "two"]


def test_an_empty_chunk_changes_nothing():
    assert events_of("data: on", "", "e\n\n") == ["one"]


def test_a_final_event_without_a_blank_line_is_not_delivered():
    assert events_of("data: one\n\ndata: unfinished") == ["one"]
