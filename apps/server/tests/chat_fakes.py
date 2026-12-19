import json

from httpx import ASGITransport, AsyncClient

from loom_server.db import session as dbsession, store
from loom_server.main import create_app
from loom_server.providers.base import Event, ToolCall


def client():
    return AsyncClient(transport=ASGITransport(app=create_app()), base_url="http://test")


async def setup(http, kind="openai", **options):
    async with dbsession.connected() as conn:
        provider = await store.insert_provider(conn, name=kind, kind=kind, base_url=None, api_key_enc=None)
    response = await http.post("/api/sessions", json={"provider_id": provider["id"], "model": "test", **options})
    assert response.status_code == 201, response.text
    return response.json()


def tool(name, args):
    return Event(type="tool_call", tool_calls=[ToolCall("id_" + name, name, json.dumps(args, ensure_ascii=False))])


def frames(raw):
    return [(name[7:], json.loads(data[6:])) for block in raw.strip().split("\n\n")
            for name, data in [block.splitlines()[-2:]]]


def records(text):
    parsed = json.loads(text)
    return parsed["messages"]


def context_of(messages):
    result = next(message for message in messages if message["role"] == "tool"
                  or message.get("content", "").startswith("conversation_context 工具结果\n"))
    text = result["content"] if result["role"] == "tool" else result["content"].split("\n", 1)[1]
    return json.loads(text)


async def document(http, sid):
    response = await http.get(f"/api/sessions/{sid}/export?format=jsonl")
    assert response.status_code == 200
    return [json.loads(line) for line in response.content.splitlines()]


class Model:
    def __init__(self, reply="完整回复\n```go\nfunc main() {}\n```"):
        self.reply, self.calls, self.contexts = reply, [], []

    async def stream(self, **request):
        self.calls.append(request)
        self.contexts.append(context_of(request["messages"])["messages"])
        if request.get("tools"):
            assert request["tool_choice"] == {"type": "function", "function": {"name": "submit_reply"}}
            assert [tool["function"]["name"] for tool in request["tools"]] == ["submit_reply"]
            yield Event(type="text", text="UNCOMMITTED PREAMBLE")
            yield tool("submit_reply", {"content": self.reply})
        else:
            yield Event(type="text", text='```tool\n' + json.dumps({"name": "submit_reply", "args": {"content": self.reply}}, ensure_ascii=False) + '\n```')
