import asyncio
import json

import pytest
from cryptography.fernet import Fernet
from loom_engine import Fragment, Layer, Pipeline

from loom_server.db import documents, session as dbsession, store
from loom_server.security import crypto
from loom_server.services import chat
from chat_fakes import Model, client, frames, setup


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "session-replace.db"))
    monkeypatch.setenv("LOOM_SECRET", Fernet.generate_key().decode())
    crypto.reset_cache()
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


def test_session_replace_preview_and_silent_in_place_apply_across_variants_revisions_summary_and_preset():
    async def scenario():
        pipeline = Pipeline(
            id="replace_preset",
            name="异世界预设",
            layers=[
                Layer(
                    id="main",
                    name="核心层",
                    fragments=[
                        Fragment(id="sys", name="固定设定", content="同行者名叫塞西莉亚。", order=0),
                        Fragment(id="role", name="参与角色", fill_field="character_profiles", order=1),
                        Fragment(id="ctx", name="对话上下文", fill_field="conversation_context", order=2),
                        Fragment(id="guide", name="提交引导", fill_field="reply_instruction", content="SUBMIT", order=3),
                    ],
                )
            ],
        )
        async with dbsession.connected() as conn:
            preset_row = await store.insert_preset(
                conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="lin_rep", version=1
            )

        replies = [
            "塞西莉亚微笑着递来水壶，塞西莉亚的目光很温和。",
            "（旧版本）塞西莉亚站在林间。",
            "第二轮：塞西莉亚拔出了长剑。",
        ]
        idx = 0

        class SeqModel(Model):
            async def stream(self, **request):
                nonlocal idx
                self.reply = replies[idx]
                idx += 1
                async for ev in super().stream(**request):
                    yield ev

        model = SeqModel()
        chat.set_provider_factory(lambda *_: model)

        async with client() as http:
            hero_card = (
                await http.post(
                    "/api/materials",
                    json={"kind": "character", "name": "塞西莉亚", "content": "{{char}}是擅长风系魔法的精灵"},
                )
            ).json()
            session = await setup(http, preset_id=preset_row["id"], character_ids=[hero_card["id"]])
            sid = session["id"]
            path = f"/api/sessions/{sid}"

            # Turn 1 + regenerate so we have BOTH an unselected variant and a selected variant:
            assert frames((await http.post(path + "/chat", json={"text": "向塞西莉亚打招呼"})).text)[-1][0] == "done"
            msgs_v1 = (await http.get(path + "/messages")).json()["items"]
            first_reply_id = next(m["id"] for m in msgs_v1 if m["role"] == "assistant")
            assert frames((await http.post(path + "/regenerate", json={"message_id": first_reply_id})).text)[-1][0] == "done"

            # Turn 2 + manual edit on Turn 2 assistant reply so document_message_revisions also exists:
            assert frames((await http.post(path + "/chat", json={"text": "继续前进"})).text)[-1][0] == "done"
            all_msgs = (await http.get(path + "/messages")).json()["items"]
            turn2_reply = all_msgs[-1]
            edit_res = await http.patch(
                f"{path}/context/messages/{turn2_reply['id']}",
                json={
                    "expected_content": turn2_reply["content"],
                    "content": "手动润色：塞西莉亚拔出了银白长剑。\\1",
                },
            )
            assert edit_res.status_code == 200
            assert edit_res.json()["revision"] == 1

            # Inject a compressed history summary containing 塞西莉亚:
            patch_sum = await http.patch(
                path,
                json={"context": {"summary": "前情摘要：主角在森林遇见了塞西莉亚。", "summary_through_seq": 1}},
            )
            assert patch_sum.status_code == 200

            # 1. Preview WITHOUT include_preset:
            prev1 = (await http.post(path + "/replace/preview", json={"find_text": "塞西莉亚"})).json()
            assert len(prev1["message_matches"]) == 4  # u1 + a1(unselected) + a1_v2(selected) + a2(revised)
            assert any(not m["selected"] for m in prev1["message_matches"])
            assert prev1["summary_occurrences"] == 1
            assert prev1["preset_matches"] == []
            assert prev1["total_occurrences"] == 6  # 1 + 2 + 1 + 1 in messages + 1 in summary

            # 2. Preview WITH include_preset=True:
            prev2 = (
                await http.post(path + "/replace/preview", json={"find_text": "塞西莉亚", "include_preset": True})
            ).json()
            assert len(prev2["preset_matches"]) >= 2  # sys fragment + role fragment + participant card snapshot
            assert prev2["total_occurrences"] > prev1["total_occurrences"]

            # 3. Selective apply: deselect user message #1 (exclude its ID), include summary + preset,
            # and test literal backslash safety in replace_text ("黛莉拉"):
            u1_id = all_msgs[0]["id"]
            target_ids = [m["message_id"] for m in prev2["message_matches"] if m["message_id"] != u1_id]
            apply_res = await http.post(
                path + "/replace",
                json={
                    "find_text": "塞西莉亚",
                    "replace_text": "黛莉拉",
                    "message_ids": target_ids,
                    "include_summary": True,
                    "include_preset": True,
                },
            )
            assert apply_res.status_code == 200, apply_res.text
            out = apply_res.json()
            assert out["replaced_messages"] == 3
            assert out["message_occurrences"] == 4
            assert out["summary_occurrences"] == 1
            assert out["preset_occurrences"] >= 3

            # Verify deselected u1 kept "塞西莉亚", while all 3 assistant messages silently became "黛莉拉"
            # WITHOUT adding context_revision badges to unedited messages!
            updated_msgs = (await http.get(path + "/messages")).json()["items"]
            by_id = {m["id"]: m for m in updated_msgs}
            assert by_id[u1_id]["content"] == "向塞西莉亚打招呼"
            assert by_id[u1_id]["context_revision"] == 0

            assert "黛莉拉微笑着递来水壶，黛莉拉的目光很温和。" == by_id[first_reply_id]["content"]
            assert by_id[first_reply_id]["context_revision"] == 0  # Silent! No "已编辑" badge added!

            assert by_id[turn2_reply["id"]]["content"] == "手动润色：黛莉拉拔出了银白长剑。\\1"
            assert by_id[turn2_reply["id"]]["context_revision"] == 1  # Existing revision preserved, not incremented to 2!

            # Verify summary and frozen preset were updated:
            updated_session = (await http.get(path)).json()
            assert updated_session["context"]["summary"] == "前情摘要：主角在森林遇见了黛莉拉。"
            preset_snap = (await http.get(path + "/preset")).json()
            assert "黛莉拉" in json.dumps(preset_snap["pipeline"], ensure_ascii=False)
            assert "塞西莉亚" not in json.dumps(preset_snap["pipeline"], ensure_ascii=False)
            assert preset_snap["materials"]["participants"][0]["name"] == "黛莉拉"

            # 4. Guard against replacing an entire message into empty whitespace:
            empty_guard = await http.post(
                path + "/replace",
                json={"find_text": "向塞西莉亚打招呼", "replace_text": "   ", "message_ids": [u1_id]},
            )
            assert empty_guard.status_code == 422
            assert (await http.get(path + "/messages")).json()["items"][0]["content"] == "向塞西莉亚打招呼"
    asyncio.run(scenario())
